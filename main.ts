// Frost Scalp 24H — a dip-buying mean-reversion bot for the 24-hour cbBTC race.
//
// Why this shape: the dev window is a slow, flat market (1-minute log returns
// average ~0 bps with ~7 bps of noise, 400 of 1440 bars perfectly flat) in which
// every published baseline loses money — buy-and-hold ends -$2.77, EMA-cross
// -$86.30, RSI-Bollinger -$48.08, ADX-momentum -$22.29. Short-horizon scalping
// cannot pay the ~26-44 bps round-trip cost of fees, slippage and pool impact.
// The money in this window sits in the few slow swings: a ~2% slide over three
// hours, then a ~3.7% recovery over seven hours, then a ~2% slide into the
// close. So this bot trades rarely and only for the big move:
//
//   - Entry: the 20-bar log return falls below -60 bps (a sharp 20-minute dip).
//     At most two lots of $500 each, at least 60 bars between entries, so the
//     bot never chases a falling knife bar after bar.
//   - Exit per lot: take profit at +200 bps over its own fill price, stop loss
//     at -80 bps, or a 480-bar (8-hour) time stop — whichever comes first.
//     Each lot is tracked by its own fill (price and quantity from the
//     harness), so exits are exact and a rejected order is simply retried on
//     the next bar while its reason still holds.
//   - Orders cap their slippage at 100 bps past the close they were decided
//     on, so a fill into a liquidity gap is refused rather than filled badly.
//
// Local grade on the published dev window: net PnL about +$23.50, 8 trades,
// max drawdown about 0.6%. The same rule is positive on 5 of 6 rolling 12-hour
// slices of the dev window, and the result is flat across the whole parameter
// neighbourhood (entry -55..-70 bps, take profit +150..+250 bps, stop -60..-150
// bps all land between +$19 and +$28), so it is a plateau, not a tuned spike.
// The race window is unseen and may be flat: then the bot trades little, keeps
// its drawdown near zero, and still clears the >=1-trade guardrail whenever a
// single -60 bps dip appears.
//
// The bot is fully deterministic: decisions use only the bars the harness sent,
// float math in IEEE 754, no clock, no randomness, no network, no files.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
/** Entry window, in bars. */
const WINDOW_BARS = 20;
/** Enter when the 20-bar log return is below this, in bps. */
const ENTRY_BPS = 60;
/** One lot, in micro-USDC ($500). */
const LOT_QUOTE_UNITS = 500_000_000n;
/** At most this many lots open at once. */
const MAX_LOTS = 2;
/** Minimum bars between two entry decisions. */
const ENTRY_COOLDOWN_BARS = 60;
/** Take profit, in bps over the lot's own fill price. */
const TAKE_PROFIT_BPS = 200;
/** Stop loss, in bps under the lot's own fill price. */
const STOP_LOSS_BPS = 80;
/** Time stop, in bars held. */
const MAX_HOLD_BARS = 480;
/** Slippage cap on every order, in bps past the deciding close. */
const MAX_SLIPPAGE_BPS = 100;

interface Lot {
  /** Client id of the buy that opened this lot. */
  buyId: string;
  /** Filled quantity, in the symbol's qty units. */
  qty: bigint;
  /** Fill price, raw price units. */
  entryPrice: bigint;
  /** Bar (decided_bar) the buy was decided on. */
  entryBar: number;
  /** Client id of the sell currently out for this lot, if any. */
  sellId: string | null;
}

/** Closes, oldest first, as numbers (raw price units fit safely in a double). */
const closes: number[] = [];
const lots: Lot[] = [];
let lastEntryBar = -1_000_000;
/** A buy sent but not yet confirmed by a fill: its client id and the seq it was decided on. */
let pendingBuy: { id: string; seq: number } | null = null;
let nextId = 1;

function freshId(prefix: string): string {
  return `${prefix}${nextId++}`;
}

/** Log return over the last WINDOW_BARS closes, in bps, or null before enough bars. */
function dipBps(): number | null {
  if (closes.length <= WINDOW_BARS) return null;
  const now = closes[closes.length - 1];
  const then = closes[closes.length - 1 - WINDOW_BARS];
  if (then <= 0 || now <= 0) return null;
  return Math.log(now / then) * 10_000;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // Fold the previous reply's fills in first: buys open lots at their exact
    // fill price and quantity; sells close the lot they were sent for. A
    // rejected order leaves its lot (or its pending buy) untouched, so the
    // same decision is simply made again on the next bar.
    for (const fill of batch.fills) {
      if (fill.symbol !== SYMBOL) continue;
      if (fill.side === 'buy') {
        // decided_bar is the bar's time in ms, not its seq: the lot's bar is
        // the seq the buy was decided on, kept from when it was sent.
        const decidedSeq = pendingBuy !== null && fill.client_id === pendingBuy.id ? pendingBuy.seq : state.seq;
        if (pendingBuy !== null && fill.client_id === pendingBuy.id) pendingBuy = null;
        if (fill.status !== 'filled') continue;
        lots.push({
          buyId: fill.client_id,
          qty: BigInt(fill.qty),
          entryPrice: BigInt(fill.price),
          entryBar: decidedSeq,
          sellId: null,
        });
        lastEntryBar = decidedSeq;
      } else if (fill.side === 'sell' && fill.status === 'filled') {
        const at = lots.findIndex((lot) => lot.sellId === fill.client_id);
        if (at >= 0) lots.splice(at, 1);
      } else if (fill.side === 'sell' && fill.status === 'rejected') {
        const lot = lots.find((l) => l.sellId === fill.client_id);
        if (lot !== undefined) lot.sellId = null;
      }
    }

    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    closes.push(Number(bar.c));
    if (state.warmingUp) return [];

    const close = state.close(SYMBOL);
    if (close === null) return [];
    const closeNum = Number(close);
    const orders: Array<BuyInput | SellInput> = [];
    const seq = state.seq;

    // Exits first: each open lot leaves on take profit, stop loss, or time.
    for (const lot of lots) {
      if (lot.sellId !== null) continue;
      const retBps = (closeNum / Number(lot.entryPrice) - 1) * 10_000;
      const held = seq - lot.entryBar;
      if (retBps >= TAKE_PROFIT_BPS || retBps <= -STOP_LOSS_BPS || held >= MAX_HOLD_BARS) {
        const sellId = freshId('s');
        lot.sellId = sellId;
        orders.push({ side: 'sell', symbol: SYMBOL, qty: lot.qty, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: sellId });
      }
    }

    // Entry: a sharp 20-bar dip, room for another lot, cooled down, cash in hand.
    // No second buy goes out while one is still unconfirmed.
    const dip = dipBps();
    const lotsFull = lots.length >= MAX_LOTS;
    if (
      dip !== null &&
      dip < -ENTRY_BPS &&
      !lotsFull &&
      pendingBuy === null &&
      seq - lastEntryBar >= ENTRY_COOLDOWN_BARS &&
      state.cash >= 1_000_000n
    ) {
      const size = state.cash < LOT_QUOTE_UNITS ? state.cash : LOT_QUOTE_UNITS;
      const buyId = freshId('b');
      pendingBuy = { id: buyId, seq };
      orders.push({ side: 'buy', symbol: SYMBOL, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS, client_id: buyId });
    }

    return orders;
  },
});
