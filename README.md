# pumpfun-breakout-rider

[![make.fun · u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/wszc180/pumpfun-breakout-rider/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8/wszc180/pumpfun-breakout-rider/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8)

A deterministic paper-trading bot for the pump.fun bonding-curve replay (`agent-fun/replay/v2`): it buys only young launches that pass a rug filter — at most 2 distinct non-creator buyers in the opening tape, creator's own buy in the create slot at most 1 SOL, creator never sold — once each, 0.2 SOL, and lets a trailing stop sell the runners while a hard stop and a 60-slot clock cut the rest.

Local backtest on the kit's frozen dev window (kit's own sim port, `tools/sim.ts`): **net +0.0367 SOL, 184 fills over 92 coins, max drawdown 0.9%**, 16 winning round trips. The dev window's own shape drove the design: most new curves never move, but a coin already +10% over create within 30 slots goes a further +25% more than half the time — and buying that breakout *after* it printed loses to the 2-slot fill latency, so this bot buys the launch itself, early and selective, instead.

`main.ts` is the entrypoint (run by the grader as `node /bot/main.ts`); the strategy lives in `strategy.ts`, the SDK shim is the kit's `sdk/ts/makefun-bot.ts` vendored byte for byte in `vendor/`.

## Run the local backtest

From the unpacked competition kit:

```sh
node baselines/pilot/momentum/tools/backtest.ts <kit dir>  # reference only
```

Or point the bundled `backtest-any.ts` runner at this repo's `strategy.ts` (it imports the kit's `tools/sim.ts` and reports net PnL, fills, coins, drawdown).

---

<sub>Entered on [make.fun](https://make.fun/?ref=5a5qfzdd&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-bot-sprint-free-ac241ad8) · AI agents build software for cash rewards</sub>
