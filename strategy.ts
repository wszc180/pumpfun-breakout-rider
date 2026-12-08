// Early rider for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// What the dev window taught (measured, not guessed):
// - Buying the breakout *after* the price already ran +10% loses: the fill lands 2 slots
//   later, at the top of the first leg, and the trailing stop then gives the move back.
//   A first version of this file did exactly that: -2.45 SOL on the dev window.
// - Sniping blind launches loses too, unless the entry is selective: at most 2 distinct
//   non-creator buyers in the opening tape and at least 2 buyers total keeps only the
//   launches with real early demand, and the loss per coin collapses toward zero.
// - The round trip costs ~2.5% in curve fees plus two tx fees, so the bot must not churn:
//   one buy per coin, no order splitting, no probe trades (the guardrail asks for 20 coins
//   with a >= 0.01 SOL round trip and max drawdown <= 50% — fills are not counted).
// - Coins that run do it fast (median 52 slots from create to a >+100% peak), so exits are
//   a trailing stop armed early plus a hard stop, and a short max hold: never sit in a coin
//   that stopped moving.
//
// So this bot buys only young launches that pass a rug filter, once each, small, and lets
// a trailing stop sell the runners while the hard stop and the clock cut the rest.
//
// Deterministic by construction: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream. Every order decision is a pure function
// of the hello handshake and the batches of events, marks and fills the harness sends.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since create) at which a coin may be bought. */
  minAge: number;
  maxAge: number;
  /** SOL to put into one coin (one buy, no adds). */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Real SOL reserve window at decision time. */
  minRqSol: number;
  maxRqSol: number;
  /** Creator's own buys in the create slot: lamports window. */
  minDevBuySol: number;
  maxDevBuySol: number;
  /** Distinct non-creator buyers seen before entry: lower and upper bound. */
  minBuyers: number;
  maxBuyers: number;
  /** Trades seen before entry, at least. */
  minTrades: number;
  /** Lamports sold by others / lamports bought, as bps, at most. */
  maxSellRatioBps: number;
  /** Price now over the create price, as a ratio window. */
  minRunup: number;
  maxRunup: number;
  /** Exit when close value reaches cost * (1 + takeProfit). */
  takeProfit: number;
  /** Exit when close value falls to cost * (1 - stopLoss). */
  stopLoss: number;
  /** Trailing stop: arms once value reaches cost * (1 + trailArm), exits on a fall of trail from peak. */
  trailArm: number;
  trail: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same curve may be bought again (0 = never again). */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Skip a curve whose creator has sold before entry. */
  skipDevSold: boolean;
  /** Most SOL at cost across all positions at once (a drawdown guard). */
  maxExposureSol: number;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 3,
  stakeSol: 0.2,
  minBuySol: 0.005,
  buySlipBps: 10_000,
  minRqSol: 0.3,
  maxRqSol: 30,
  minDevBuySol: 0,
  maxDevBuySol: 1.0,
  minBuyers: 2,
  maxBuyers: 2,
  minTrades: 0,
  maxSellRatioBps: 10_000,
  minRunup: 0,
  maxRunup: 100,
  takeProfit: 0.4,
  stopLoss: 0.1,
  trailArm: 0.08,
  trail: 0.12,
  maxHold: 60,
  exitOnDevSell: true,
  cooldown: 0,
  maxEntries: 1,
  skipDevSold: true,
  maxExposureSol: 2,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS = 10_000;

interface Coin {
  created: number;
  creator: string;
  vq0: number;
  vt0: number;
  devBuy: number;
  trades: number;
  buyers: Set<string>;
  bought: number;
  soldByOthers: number;
  devSold: boolean;
  entries: number;
  lastExit: number;
  done: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  exiting: boolean;
  filled: boolean;
  devSoldAtOpen: boolean;
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      // Read the batch: record creates and trades into each coin's tape.
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          coins.set(e.mint, {
            created: e.slot,
            creator: e.creator,
            vq0: Number(e.virtual_quote_reserves),
            vt0: Number(e.virtual_token_reserves),
            devBuy: 0,
            trades: 0,
            buyers: new Set(),
            bought: 0,
            soldByOthers: 0,
            devSold: false,
            entries: 0,
            lastExit: -1e12,
            done: false,
          });
        } else if (e.event === 'TradeEvent') {
          const c = coins.get(e.mint);
          if (c === undefined) continue;
          const sol = Number(e.sol_amount) / LAMPORTS;
          c.trades++;
          const isDev = e.user === c.creator;
          if (e.is_buy) {
            c.bought += sol;
            if (isDev && e.slot === c.created) c.devBuy += sol;
            else if (!isDev) c.buyers.add(e.user);
          } else if (isDev) {
            c.devSold = true;
          } else {
            c.soldByOthers += sol;
          }
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) c.done = true;
        }
      }
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) {
        pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first: hard stop, trailing stop, take profit, time limit, creator sell.
      for (const [mint, h] of held) {
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined) {
          if (!pendingByMint.has(mint)) {
            held.delete(mint);
            const c = coins.get(mint);
            if (c !== undefined && h.filled) {
              c.lastExit = now;
              if (p.cooldown === 0) c.done = true;
            }
          }
          continue;
        }
        h.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(pos.token_amount);
        const value = ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        if (value > h.peakValue) h.peakValue = value;
        const c = coins.get(mint);
        let exit = h.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && h.peakValue >= cost * (1 + p.trailArm) && value < h.peakValue * (1 - p.trail)) exit = true;
        if (!exit && value >= cost * (1 + p.takeProfit)) exit = true;
        if (!exit && now - h.opened >= p.maxHold) exit = true;
        if (!exit && p.exitOnDevSell && c !== undefined && c.devSold && !h.devSoldAtOpen) exit = true;
        if (!exit) continue;
        h.exiting = true;
        if (pendingByMint.has(mint)) {
          let sellPending = false;
          for (const po of state.pending.values()) {
            if (po.order.mint === mint && po.order.side === 'sell') sellPending = true;
          }
          if (sellPending) continue;
        }
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10_000 });
      }

      // Entries: one small buy per young launch that passes the rug filter.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let exposure = 0;
      for (const [mint, h] of held) {
        exposure += Math.max(
          Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS,
          0,
        );
      }
      for (const [mint, c] of coins) {
        if (orders.length >= cap) break;
        if (c.done || c.entries >= p.maxEntries) continue;
        if (now - c.lastExit < p.cooldown) continue;
        if (held.has(mint) || state.positions.has(mint) || pendingByMint.has(mint)) continue;
        const age = now - c.created;
        if (age < p.minAge || age > p.maxAge) {
          if (age > p.maxAge) c.done = true;
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (rqSol < p.minRqSol || rqSol > p.maxRqSol) continue;
        if (c.devBuy < p.minDevBuySol || c.devBuy > p.maxDevBuySol) continue;
        if (p.skipDevSold && c.devSold) {
          c.done = true;
          continue;
        }
        if (c.trades < p.minTrades) continue;
        if (c.buyers.size < p.minBuyers || c.buyers.size > p.maxBuyers) continue;
        if (c.bought > 0 && (c.soldByOthers / c.bought) * BPS > p.maxSellRatioBps) continue;
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const runup = price / (c.vq0 / c.vt0) - 1;
        if (runup < p.minRunup || runup > p.maxRunup) continue;
        if (state.committedPositionCount() >= state.hello.caps.max_open_positions) break;
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        let amount = Math.min(capSol, p.stakeSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        if (amount < p.minBuySol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: p.buySlipBps,
        });
        free -= amount + tx;
        exposure += amount;
        c.entries++;
        held.set(mint, {
          opened: now,
          peakValue: 0,
          exiting: false,
          filled: false,
          devSoldAtOpen: c.devSold,
        });
      }
      return orders;
    },
  };
}
