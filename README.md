[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Baron0224/makefun-pumpfun-free-e919cc81/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Baron0224/makefun-pumpfun-free-e919cc81/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

# Snipe-and-Ride: a deterministic paper-trading bot for the Pump.fun 6h Paper Sprint

A deterministic bot for make.fun's `pumpfun-replay` template (`pumpfun-forward-6h`,
ranked by `net_pnl`). It trades 10 SOL of paper money on pump.fun bonding curves:
no real funds, no network, no clock, no randomness — every decision is a pure
function of the batches the harness sends, so the two graded executions produce
byte-identical action logs.

## Why this shape

On the dev window almost every coin dies — the median coin never reaches 1.1x its
create price and the median end price is ~0.9x entry — while ~6% of coins 2x within
500 slots and the 35 coins that complete (migrate) peak at a median 14.7x their
create price. So the edge is not in holding or in chasing momentum: it is in buying
many small, early, filtered tickets, cutting every loser fast, and letting the rare
runner ride on a trailing stop instead of capping it with a fixed take-profit.

The entry filters on exactly the gap the data shows: coins that eventually 2x have
a median 23.6 SOL bought by 18 distinct buyers in their first 30 slots, against
0.97 SOL / 1 buyer for the rest. A coin is bought only once it has proven demand —
at least 12 distinct buyers, at least 10 SOL bought in total, lifetime net flow
non-negative, no creator sell, a modest creator buy, and a price that has moved up
1.15–1.5x from its create price without running away.

## Rules

- **Entry:** 0.08 SOL per coin (capped at 97% of the 1%-of-real-reserve size cap),
  at most 5 open positions, only while at least 0.3 SOL of cash stays in reserve.
  No pyramiding by default — sweeps showed adding into strength cost more than it
  earned.
- **Exits:** a 25% stop under cost, a trailing stop that arms at +30% and sells on
  a 30% fall from the best value, an immediate exit when the creator sells, a stale
  exit after 150 slots with no trade, and a 4,000-slot max hold while the position
  is not up big. No partial take-profit: winners ride the trail whole.
- **Guardrails:** every buy is at least 0.01 SOL, so each coin's round trip counts;
  the bot trades 100+ coins on the dev window with a max drawdown around 4%.

## Layout

- `main.ts` — entrypoint, run by the grader as `node /bot/main.ts`.
- `strategy.ts` — the strategy (parameters in `DEFAULT_PARAMS`, tuned on the dev
  window with the kit's local simulator; the trail width was picked from the middle
  of a flat region, not the single best cell).
- `vendor/makefun-bot.ts` — the kit's `sdk/ts/makefun-bot.ts`, vendored byte for byte.
- `LICENSE` — MIT.

## Local grade

From the unpacked kit directory:

```sh
node cli/makefun.mjs grade-local --kit . --bot <path to this repository> --driver process
```

On the kit dev window this bot scores about **+0.94 SOL** net PnL (220 fills over
111 coins, 21 winning round trips, max drawdown 0.037), against 0 SOL for
hold-cash, −0.02 SOL for equal-weight, and −9.61 SOL for the momentum pilot.

Built for [make.fun](https://make.fun).
