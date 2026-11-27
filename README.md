# FreshMint Momentum Scalper — Pump.fun Paper Trading Bot

[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/quintana111/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/quintana111/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

**Bounty:** [u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed) — "Pump.fun Bot Sprint: Make Bot And Win". $2 pot, top 2 paid. Entry fee $0.

A paper trading bot for pump.fun-style Solana markets. It reads the replay's
market events as they arrive and trades fresh mints on early momentum:
enter a mint under 10 minutes old once its price is up 8% from the curve
start with strong buy dominance, then exit on take-profit (+30%),
stop-loss (-15%), a 10–20 minute time exit, a trailing exit, or dead
momentum. One entry per mint, max 5 open positions, 0.35 SOL per buy —
sized to clear the 20-distinct-mint guardrail while keeping drawdown low.

## Run it

`main.ts` runs on Node 22 (TypeScript stripped natively) and speaks the
`agent-fun/replay/v2` protocol over stdin/stdout: a `hello` message, then
one `batch` of chain events per slot, then `done`. It answers each batch
with its `orders`. No network, no secrets, no environment reads — everything
it runs is in this repository.

```sh
node main.ts   # reads hello/batch lines on stdin, writes order lines on stdout
```

Grade it locally against the competition kit (dev window + stress copies):

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --stress 20
```

## Dev result (kit dev window)

Net PnL −0.390 SOL over 92 round trips (win rate 28.3%, max drawdown
4.86%, 92 distinct mints, guardrails met). Momentum-chasing after the move
loses to latency + fees on the dev window; the entry is a lottery ticket on
the fresh 6-hour final replay, where no dev tuning applies.

## License

MIT — see [LICENSE](LICENSE).
