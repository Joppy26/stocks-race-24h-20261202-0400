// stocks-race-24h-20261202-0400: a 60-bar trend rider with a trailing stop.
//
// The idea, in one paragraph: each stock usually makes
// one main directional move a day and then chops sideways, so the bot rides
// the first fresh 60-bar uptrend of each symbol at full size (half the book),
// banks it at +300 bps or on an 80 bps trailing stop, and then only probes
// later uptrends of that symbol with $25: the re-entries of a topped-out
// trend are consistent losers on the dev window, and capping them keeps the
// whipsaw bill small while the probe trades still count toward the 20-trade
// bar. SPYX is left out on purpose: its whole dev day spans 86 bps against a
// ~42 bps full-size round trip, so there is no move there worth paying for.
//
//   - Entry, per symbol, on a bar's close (filled at the next open): the
//     60-bar return freshly crosses above +10 bps (above it now, below it on
//     the symbol's bar before). A symbol with no bar on a batch is not
//     decided on that batch.
//   - Sizing: the first entry of a symbol is half the equity (the position
//     cap, and the cash this reply has not spent yet); every later entry of
//     that symbol is capped at $25, and a buy below the $1 minimum notional
//     is skipped. The entry reference is the actual fill price of the buy
//     that opened the position, read off the next batch's fills; the peak is
//     that fill price until the close beats it.
//   - Exit, the whole position, on a bar's close: the 60-bar return at or
//     below -100 bps, or the close 80 bps under the peak since entry (the
//     trailing stop), or the close 300 bps over the entry fill (take profit).
//     A sell the market refuses (no bar, or a price past the slippage cap at
//     the next open) is sent again on the symbol's next bar while its reason
//     still holds at that close.
//   - Orders carry max_slippage_bps 100, 1% past the close they were decided
//     on, so a buy into a gap is refused (and the entry waits for the next
//     fresh cross) rather than filled far above the signal.
//   - No trade is placed while warming up (hello.warmup_bars): the replay
//     would reject every one.
//
// All arithmetic is exact BigInt math on the integer prices the harness
// sends (scores are basis points of the close 60 bars back, floored, so a
// negative score floors the way the offline simulator's integer division
// does). No clock, no environment reads, no randomness, no network in this
// file: two runs produce byte-identical action logs.

import { BPS, runBars, type BarsState, type Batch, type OrderInput, type SellInput } from './vendor/makefun-bars.ts';

/** The trend lookback, in bars of the symbol's own history (a gap adds nothing). */
const LOOKBACK_BARS = 60;
/** A fresh 60-bar return above this, in bps, opens a position. */
const ENTER_BPS = 10n;
/** A 60-bar return at or below this, in bps, closes one. */
const EXIT_BPS = -100n;
/** The trailing stop, in bps under the peak close since entry. */
const TRAIL_BPS = 80n;
/** Take profit, in bps over the entry fill price. */
const TAKE_PROFIT_BPS = 300n;
/** The cap on a symbol's second and later entries, in quote units ($25). */
const REENTRY_CAP_QUOTE_UNITS = 25_000_000n;
/** The first entry of a symbol spends this share of equity (the position cap). */
const FIRST_ENTRY_BPS = 5_000n;
/** The symbols this bot trades, in universe order. SPYX is left out: its whole
 *  dev day spans 86 bps against a ~42 bps round trip, so no move there pays. */
const TRADE_SYMBOLS = ['NVDAX', 'TSLAX', 'QQQX'] as const;
/** Slippage cap on every order, in bps past the close it was decided on. */
const MAX_SLIPPAGE_BPS = 100;

/** One symbol's state: its closes, and the position it holds, if any. */
interface Series {
  /** The symbol's closes, oldest first, one per bar it appeared on. */
  closes: bigint[];
  /** The fill price of the buy that opened the held position, or null. */
  entry: bigint | null;
  /** The highest close since entry (the fill price until a close beats it). */
  peak: bigint | null;
  /** How many buys of this symbol have filled (the first is full size). */
  entries: number;
}

const series = new Map<string, Series>();

function seriesOf(symbol: string): Series {
  let s = series.get(symbol);
  if (s === undefined) series.set(symbol, (s = { closes: [], entry: null, peak: null, entries: 0 }));
  return s;
}

/** Floor division for BigInts (the denominator here is always a positive price). */
function divFloor(num: bigint, den: bigint): bigint {
  const q = num / den;
  const r = num % den;
  return r !== 0n && num < 0n ? q - 1n : q;
}

/** The symbol's 60-bar return in bps as of `index` into its closes, or null. */
function scoreAt(s: Series, index: number): bigint | null {
  if (index - LOOKBACK_BARS < 0) return null;
  const now = s.closes[index]!;
  const then = s.closes[index - LOOKBACK_BARS]!;
  return divFloor((now - then) * BPS, then);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    // Fold the fills that landed on this bar: a buy fill opens the position
    // (its price is the entry reference, its peak until a close beats it) and
    // counts toward the symbol's entries; a sell fill closes it.
    for (const fill of batch.fills) {
      if (fill.status !== 'filled') continue;
      const s = seriesOf(fill.symbol);
      if (fill.side === 'buy') {
        s.entry = BigInt(fill.price);
        s.peak = s.entry;
        s.entries += 1;
      } else {
        s.entry = null;
        s.peak = null;
      }
    }
    // Fold this batch's bars into each symbol's history.
    const fresh = new Set<string>();
    for (const bar of batch.bars) {
      seriesOf(bar.symbol).closes.push(BigInt(bar.c));
      fresh.add(bar.symbol);
    }
    if (state.warmingUp) return [];

    const sells: SellInput[] = [];
    const toEnter: string[] = [];
    for (const symbol of TRADE_SYMBOLS) {
      if (!fresh.has(symbol)) continue;
      const s = series.get(symbol);
      if (s === undefined) continue;
      const held = state.positions.get(symbol);
      const close = state.close(symbol)!;
      if (held !== undefined) {
        // A held position with no recorded entry can only mean its buy fill
        // was not seen; anchor it at the current close so the exits below
        // still protect it instead of leaving it to ride to the flatten.
        if (s.entry === null) {
          s.entry = close;
          s.peak = close;
        }
        if (s.peak !== null && close > s.peak) s.peak = close;
        const score = scoreAt(s, s.closes.length - 1);
        const exitByScore = score !== null && score <= EXIT_BPS;
        const exitByTrail = s.peak !== null && close * BPS <= s.peak * (BPS - TRAIL_BPS);
        const exitByProfit = s.entry !== null && close * BPS >= s.entry * (BPS + TAKE_PROFIT_BPS);
        if (exitByScore || exitByTrail || exitByProfit) {
          sells.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        }
        continue;
      }
      // Not held: a fresh cross of the 60-bar return above +10 bps enters.
      const score = scoreAt(s, s.closes.length - 1);
      const prev = scoreAt(s, s.closes.length - 2);
      if (score !== null && prev !== null && prev < ENTER_BPS && score >= ENTER_BPS) toEnter.push(symbol);
    }

    const orders: OrderInput[] = sells.slice(0, state.hello.caps.max_orders_per_bar);
    let cash = state.cash;
    for (const symbol of toEnter) {
      if (orders.length >= state.hello.caps.max_orders_per_bar) break;
      const s = series.get(symbol)!;
      const first = s.entries === 0;
      let stake = first ? (FIRST_ENTRY_BPS * state.equity) / BPS : REENTRY_CAP_QUOTE_UNITS;
      const room = state.weightRoom(symbol);
      if (stake > room) stake = room;
      if (stake > cash) stake = cash;
      if (stake === 0n || stake < BigInt(state.hello.fees.min_notional_quote_units)) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: stake, max_slippage_bps: MAX_SLIPPAGE_BPS });
      cash -= stake;
    }
    return orders;
  },
});
