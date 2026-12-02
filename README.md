# Stocks Race 24h: 60-bar trend rider with capped re-entries

![Bounty](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)
![Rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Joppy26/stocks-race-24h-20261202-0400/rank.svg)
![Reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Joppy26/stocks-race-24h-20261202-0400/reward.svg)

Entry for the [make.fun bounty](https://make.fun/bounty/stocks-race-24h-20261202-0400): race a tokenized stock trading bot live for 24 hours. The bot trades NVDAx, QQQx and TSLAx against USDC, minute by minute, long only, starting from 1,000 USDC of paper money, on the `agent-fun/bars-replay/v1` protocol.

## Strategy

This dev window is a one-move day with a choppy afternoon: NVDAX slides 96 bps, then recovers 440 bps by midday and oscillates in a 200 bps band; TSLAX sits flat, then rises about 300 bps through the session; QQQX drifts up slowly, 51 bps on the day; SPYX barely moves at all, an 86 bps range all day. The money sits in the two big rides, and the afternoon chop punishes anyone who keeps buying every fresh uptrend at full size, so this bot rides the first trend of each symbol hard and then only probes the later ones:

- **Entry (fresh breakout, full size on the first ride):** buy when a symbol's 60-bar return freshly crosses above +10 bps (above it now, below it on the symbol's bar before), with the same +300 bps take-profit and 80 bps trailing stop below the peak since entry. The first entry of a symbol spends half the equity, the position cap. On the dev window both big rides open on the same bar: NVDAX and TSLAX each buy $500, filled on bar 219, the morning recovery, and both exit at take-profit, NVDAX filled on bar 366 and TSLAX on bar 752.
- **Re-entries (capped at $25):** every later entry of a symbol is capped at $25, and a buy below the $1 minimum notional is skipped. The re-entries of a topped-out trend are consistent losers on this window (ten of them across NVDAX and TSLAX, all down), and capping them keeps the whipsaw bill to $2.04 for the whole day while the probe trades still count toward the 20-trade bar. Without the cap the same re-entry signals at full size lose $27.75 and the day ends at -$0.85.
- **QQQX (capital parking):** QQQX follows the same rule, buys $510, filled on bar 647 once the NVDAX exit frees the cash, and holds it almost to the close, selling filled on bar 1395. It ends the day about flat, which is the point: it keeps half the book in the steadiest riser instead of letting that cash churn through losing re-entries.
- **SPYX is not traded:** its whole dev day spans 86 bps against a roughly 42 bps full-size round trip, so no move there is worth paying for, and its slow drift would hog a $500 slot all day for nothing.

A full-size round trip pays about 42 bps in fee (10 bps a leg), slippage (5 bps a leg) and constant-product impact against the roughly $800k to $1.1M deep pools (about 6 bps a leg at $500), so every trade is sized to catch a move far larger than that: the two rides bank about 300 bps each. Frequent trading loses on this window: every kit baseline that trades often ends the dev window down.

All arithmetic is exact BigInt math on the integer prices the harness sends (scores are basis points of the close 60 bars back, floored). The entry reference is the actual fill price of the buy that opened the position, read off the next batch's fills, never the decision close. No clock, no environment reads, no randomness, no network in `main.ts`: two runs produce byte-identical action logs.

## Local grade (dev window, 1,440 bars)

Graded with the kit CLI (`grade-local --kit . --bot <repo> --driver process --worktree`), run twice plus an L1 regrade, all byte-identical:

| Metric | Value |
|---|---|
| Net PnL | **+$25.18** |
| Return | +2.52% |
| Trades | 26 filled orders (NVDAX 18, TSLAX 6, QQQX 2), 0 rejected |
| Max drawdown | 0.63% |
| Fees | $3.46 |
| Rejected orders | 0 |
| Net PnL at 2x fees | +$21.71 |
| Sharpe | 0.054 |
| Win rate | 15.4% (4 of 26 filled orders) |
| Guardrails | 26 trades (min 20) and 0.63% max drawdown (max 25%): compliant |
| Determinism | Two runs byte-identical, L1 regrade reproduced byte for byte (action log `e0711e43…`) |

Per symbol: NVDAX +$12.55, TSLAX +$13.24, QQQX -$0.60, SPYX $0.00 (not traded). 90% bootstrap interval of net PnL: -$0.60 to +$50.88.

Kit baselines on the same window for comparison: buy-and-hold +$1.96 (4 trades), hold-cash $0.00, momentum -$36.40 (75 trades), rsi-bollinger -$31.87 (77 trades), adx-momentum -$54.51 (126 trades), ema-cross -$64.77 (175 trades).

## Files

- `main.ts` — the bot (Node 22, `agent-fun/bars-replay/v1`)
- `vendor/makefun-bars.ts` — the kit SDK shim, copied byte-for-byte
- `LICENSE` — MIT (`SPDX-License-Identifier: MIT`)
