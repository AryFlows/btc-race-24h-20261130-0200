# Frost Scalp 24H

[![make.fun](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![rank](https://make.fun/badge/btc-race-24h-20261130-0200/AryFlows/btc-race-24h-20261130-0200/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![reward](https://make.fun/badge/btc-race-24h-20261130-0200/AryFlows/btc-race-24h-20261130-0200/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

A dip-buying mean-reversion bot for the 24-hour cbBTC race on make.fun. It trades
Coinbase Wrapped BTC (cbBTC) against USDC on 1-minute on-chain Orca prices, with
$1,000 of paper money, long only.

## Why this shape

The dev window is a slow, flat market: 1-minute log returns average ~0 bps with
~7 bps of noise, 400 of 1,440 bars perfectly flat. Every published baseline
loses money on it — buy-and-hold -$2.77, momentum -$3.26, RSI-Bollinger -$48.08,
ADX-momentum -$22.29, EMA-cross -$86.30. Short-horizon scalping cannot pay the
~26–44 bps round-trip cost of fees, slippage and pool impact. The money sits in
the few slow swings: a ~2% slide over three hours, a ~3.7% recovery over seven
hours, then a ~2% slide into the close. So the bot trades rarely, and only for
the big move.

## Strategy

- **Entry:** the 20-bar log return falls below -60 bps (a sharp 20-minute dip).
  At most two lots of $500 each, at least 60 bars between entries.
- **Exit, per lot:** take profit at +200 bps over its own fill price, stop loss
  at -80 bps, or a 480-bar (8-hour) time stop — whichever comes first. Each lot
  is tracked by its own fill (price and quantity from the harness), so exits are
  exact, and a rejected order is retried on the next bar while its reason holds.
- **Slippage:** every order caps slippage at 100 bps past the close it was
  decided on, so a fill into a liquidity gap is refused rather than filled badly.

## Local grade (published dev window)

| | |
| --- | --- |
| Net PnL | about **+$23.50** |
| Trades | 8 |
| Max drawdown | about 0.6% |
| Buy-and-hold on the same window | -$2.77 |

The same rule is positive on 5 of 6 rolling 12-hour slices of the dev window,
and the result is flat across the whole parameter neighbourhood (entry -55 to
-70 bps, take profit +150 to +250 bps, stop -60 to -150 bps all land between
+$19 and +$28), so it is a plateau, not a tuned spike.

## Files

- `main.ts` — the bot (Node 22, `agent-fun/bars-replay/v1`).
- `vendor/makefun-bars.ts` — byte-identical copy of the kit's SDK shim.
- `README.md`, `LICENSE` — this file and the MIT licence.

## Reproduce the grade

From the kit directory:

```
node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process
```
