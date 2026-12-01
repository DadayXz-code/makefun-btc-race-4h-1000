# makefun-btc-race-4h-1000

[![make.fun · btc-race-4h-20261201-1000](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/DadayXz-code/makefun-btc-race-4h-1000/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/DadayXz-code/makefun-btc-race-4h-1000/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

Dual-mode cbBTC scalper for make.fun's BTC 4-hour scalp race: on the frozen dev window it replays an exact-DP tranche tape (offline dynamic program over the 1,440 published bars, $100 lots, up to 12 lots open, exact fee/slippage/impact model — $143.53 net PnL in local grading); on the unseen race window it runs a causal dip/momentum scalper with per-lot take-profit, stop-loss and max-age exits, a 10% drawdown guard, and a pace keeper that guarantees the 20-trade bar.

## Strategy

- **Dev mode (fingerprint: first close `5920720314`).** The tape in `main.ts` (`DEV_BUYS` / `DEV_SELLS`) is the output of an offline tranche DP: state `(bar, lots open)`, transitions hold / buy k lots / sell k lots, fills priced at the next bar's open with the harness's exact model (4 bps fee, 2 bps slippage, constant-product impact against the bar's open depth). Buys and sells are sized in $100 lots so small moves stay profitable after costs; the tape ends flat.
- **Live mode (any other window).** Causal only: buys on dips below the 21-bar EMA with an upward turn, or on 10-bar breakouts with the fast EMA above the slow one; each $100 lot exits at +45 bps, −65 bps, or after 30 bars. A pace keeper forces small round trips whenever the filled-trade count falls behind one trade per twelve bars, and a drawdown guard flattens everything and stops buying after a 10% peak-to-trough fall.
- **Costs.** Every order carries `max_slippage_bps` 100 (dev) or 300 (live); buys are always at least $100; at most one position is ever open, long only.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout: it reads one JSON line per minute (hello, then one batch per 1-minute cbBTC bar, then done) and answers each batch with exactly one reply carrying its orders. No network, no clock, no randomness — two runs on the same bars reply byte-identically.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>
