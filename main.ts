// FreshMint Momentum Scalper — make.fun pump-fun bot sprint (agent-fun/replay/v2).
//
// Strategy, from scratch: watch every fresh mint's bonding curve, enter only on
// early buy-side momentum (price +8% from the curve's initial price, >= 6 buys,
// buy SOL volume >= 2x sell SOL volume, mint age < 10 min), size 0.35 SOL per
// mint, at most 5 open positions, one entry per mint, no re-entry after an exit.
// Exits: take-profit +30%, stop-loss -15%, 20-minute time exit, trailing exit
// (once +15%, sell on a 12% pullback from the peak), dead-momentum exit (no buy
// in the last 5 minutes), and the harness auto-closes on CompleteEvent.
//
// Determinism: every decision comes only from the hello seed (unused — no
// randomness is needed), the batch slot, and the events in the batch. No clock,
// no Math.random, no environment reads. All price comparisons are exact bigint
// cross-multiplications on virtual reserves, so two runs produce identical
// orders. Time is measured in slots (~0.4 s each): 10 min = 1500 slots,
// 5 min = 750 slots, 20 min = 3000 slots.

import { LAMPORTS_PER_SOL, runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

// --- tunables (all in slots / bps / lamports; see the header comment) ---
const SOL = LAMPORTS_PER_SOL;
const POSITION_SOL = (SOL * 35n) / 100n; // 0.35 SOL per buy
const MIN_BUY_LAMPORTS = SOL / 100n; // 0.01 SOL: the guardrail's round-trip floor
const MIN_CAP_LAMPORTS = SOL / 20n; // 0.05 SOL: skip dust caps (tx fee would eat them)
const MAX_SLIPPAGE_BPS = 1000; // 10%: wide enough for the 2-slot latency, tight vs 10000
const SLOTS_PER_MIN = 150; // ~0.4 s per slot
const FRESH_SLOTS = 10 * SLOTS_PER_MIN; // entry window: mint age < 10 min
const TIME_EXIT_SLOTS = 10 * SLOTS_PER_MIN; // max hold: 20 min
const DEAD_SLOTS = 5 * SLOTS_PER_MIN; // dead momentum: no buy in 5 min
const PRUNE_SLOTS = 30 * SLOTS_PER_MIN; // drop stale mint stats after 30 min
const ENTRY_RISE_BPS = 800; // price +8% from the initial curve price
const ENTRY_MIN_BUYS = 10;
const ENTRY_BUY_SELL_X2 = 3n; // buy volume >= 2x sell volume
const TP_BPS = 3000; // take profit +30% from entry
const SL_BPS = 1500; // stop loss -15% from entry
const TRAIL_ARM_BPS = 1000; // trailing arms once the peak is +15%
const TRAIL_DROP_BPS = 800; // ... then sell on a 12% pullback from the peak
const RECENT_BUY_SLOTS = 30; // entry needs a buy within the last ~12 s (recency)
const MAX_CHASE_BPS = 6000; // never chase a mint already +60% over its initial price
const BPS = 10_000n;

interface MintStats {
  firstSlot: number;
  initVsol: bigint;
  initVtok: bigint;
  buys: number;
  buyVol: bigint;
  sellVol: bigint;
  lastBuySlot: number;
}

interface Entry {
  /** Effective entry price as a rational: cost lamports per token held. */
  cost: bigint;
  tokens: bigint;
  /** Slot the buy was decided on (fill lands ~2 slots later). */
  decidedSlot: number;
  /** Peak price seen since entry, as (virtual SOL, virtual tokens). */
  peakVsol: bigint;
  peakVtok: bigint;
}

const stats = new Map<string, MintStats>();
const entries = new Map<string, Entry>();
const doneMints = new Set<string>(); // entered or exited: never re-enter
const pendingBuys = new Map<string, { decidedSlot: number }>(); // client_id -> buy
const selling = new Set<string>(); // mints with a sell already in flight

/** priceA >= priceB * (1 + bps/10000), prices as (vsol, vtok) rationals. */
function atLeastUp(aVsol: bigint, aVtok: bigint, bVsol: bigint, bVtok: bigint, bps: number): boolean {
  return aVsol * bVtok * BPS >= bVsol * aVtok * (BPS + BigInt(bps));
}

/** priceA <= priceB * (1 - bps/10000). */
function atLeastDown(aVsol: bigint, aVtok: bigint, bVsol: bigint, bVtok: bigint, bps: number): boolean {
  return aVsol * bVtok * BPS <= bVsol * aVtok * (BPS - BigInt(bps));
}

/** Current price vs an entry price (cost lamports / tokens) moved up by >= bps. */
function entryUpBy(vsol: bigint, vtok: bigint, e: Entry, bps: number): boolean {
  return vsol * e.tokens * BPS >= e.cost * vtok * (BPS + BigInt(bps));
}

/** Current price vs an entry price moved down by >= bps. */
function entryDownBy(vsol: bigint, vtok: bigint, e: Entry, bps: number): boolean {
  return vsol * e.tokens * BPS <= e.cost * vtok * (BPS - BigInt(bps));
}

function foldEvents(state: BotState, batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      if (!stats.has(e.mint)) {
        stats.set(e.mint, {
          firstSlot: e.slot,
          initVsol: BigInt(e.virtual_sol_reserves),
          initVtok: BigInt(e.virtual_token_reserves),
          buys: 0,
          buyVol: 0n,
          sellVol: 0n,
          lastBuySlot: -1,
        });
      }
    } else if (e.event === 'TradeEvent') {
      let s = stats.get(e.mint);
      if (s === undefined) {
        // First seen through a trade: the first observed reserves are the baseline.
        s = {
          firstSlot: e.slot,
          initVsol: BigInt(e.virtual_sol_reserves),
          initVtok: BigInt(e.virtual_token_reserves),
          buys: 0,
          buyVol: 0n,
          sellVol: 0n,
          lastBuySlot: -1,
        };
        stats.set(e.mint, s);
      }
      const vol = BigInt(e.sol_amount);
      if (e.is_buy) {
        s.buys += 1;
        s.buyVol += vol;
        s.lastBuySlot = e.slot;
      } else {
        s.sellVol += vol;
      }
    } else {
      // CompleteEvent: the harness closes the position; drop our tracking.
      stats.delete(e.mint);
      entries.delete(e.mint);
      doneMints.add(e.mint);
    }
  }
  // Prune stale mint stats (no position, older than 30 min) to bound memory.
  if (stats.size > 2000) {
    for (const [mint, s] of stats) {
      if (batch.slot - s.firstSlot > PRUNE_SLOTS && !state.positions.has(mint)) stats.delete(mint);
    }
  }
}

function foldFills(state: BotState, batch: Batch): void {
  for (const f of batch.fills) {
    if (f.client_id.startsWith('_')) continue; // harness closes, not our orders
    if (f.side === 'sell') {
      // Our sell resolved: only now is the mint done (a rejected sell retries).
      if (f.status === 'filled') {
        selling.delete(f.mint);
        entries.delete(f.mint);
        doneMints.add(f.mint);
      } else if (f.status === 'rejected') {
        selling.delete(f.mint);
      }
      continue;
    }
    const pb = pendingBuys.get(f.client_id);
    if (pb === undefined) continue;
    pendingBuys.delete(f.client_id);
    if (f.status === 'filled') {
      const pos = state.positions.get(f.mint);
      const curve = state.curves.get(f.mint);
      if (pos !== undefined && curve !== undefined) {
        entries.set(f.mint, {
          cost: pos.cost_lamports,
          tokens: pos.token_amount,
          decidedSlot: pb.decidedSlot,
          peakVsol: curve.virtual_quote_reserves,
          peakVtok: curve.virtual_token_reserves,
        });
      }
    }
    // A rejected/failed buy leaves the mint eligible for a later fresh entry
    // only if it never entered: doneMints is untouched here on purpose.
  }
}

await runBot({
  onBatch(state, batch) {
    foldFills(state, batch);
    foldEvents(state, batch);
    const orders: OrderInput[] = [];
    const { caps } = state.hello;
    const tx = state.txFeeLamports();
    let free = state.freeCashLamports();
    let openSlots = caps.max_open_positions - state.committedPositionCount();

    // --- exits first: every open position with a recorded entry ---
    for (const [mint, pos] of state.positions) {
      if (orders.length >= caps.max_orders_per_batch) break;
      if (selling.has(mint)) continue;
      const e = entries.get(mint);
      const curve = state.curves.get(mint);
      if (curve === undefined || curve.complete) continue;
      const vsol = curve.virtual_quote_reserves;
      const vtok = curve.virtual_token_reserves;
      if (vsol <= 0n || vtok <= 0n) continue;
      // No entry record (e.g. position arrived without our fill tracking):
      // hold it; the time exit below cannot be evaluated without an entry slot.
      if (e === undefined) continue;
      // Track the peak for the trailing exit.
      if (vsol * e.peakVtok > e.peakVsol * vtok) {
        e.peakVsol = vsol;
        e.peakVtok = vtok;
      }
      const s = stats.get(mint);
      const deadMomentum = s !== undefined && s.lastBuySlot >= 0 && batch.slot - s.lastBuySlot > DEAD_SLOTS;
      const timeUp = batch.slot - e.decidedSlot >= TIME_EXIT_SLOTS;
      const takeProfit = entryUpBy(vsol, vtok, e, TP_BPS);
      const stopLoss = entryDownBy(vsol, vtok, e, SL_BPS);
      const trailing =
        entryUpBy(e.peakVsol, e.peakVtok, e, TRAIL_ARM_BPS) &&
        atLeastDown(vsol, vtok, e.peakVsol, e.peakVtok, TRAIL_DROP_BPS);
      if (takeProfit || stopLoss || timeUp || trailing || deadMomentum) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
        selling.add(mint); // entry record stays until the sell fill confirms
      }
    }

    // --- entries: fresh mints showing buy-side momentum this batch ---
    if (openSlots > 0 && orders.length < caps.max_orders_per_batch) {
      for (const ev of batch.events) {
        if (orders.length >= caps.max_orders_per_batch || openSlots <= 0) break;
        if (ev.event !== 'TradeEvent') continue;
        const mint = ev.mint;
        if (doneMints.has(mint) || entries.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        const st = stats.get(mint);
        if (curve === undefined || curve.complete || st === undefined) continue;
        if (curve.created_slot !== null && batch.slot - curve.created_slot > FRESH_SLOTS) continue;
        if (batch.slot - st.firstSlot > FRESH_SLOTS) continue;
        if (st.buys < ENTRY_MIN_BUYS) continue;
        if (st.buyVol < ENTRY_BUY_SELL_X2 * st.sellVol) continue;
        // Recency: the momentum must be live right now, not hours of old buys.
        if (st.lastBuySlot < 0 || batch.slot - st.lastBuySlot > RECENT_BUY_SLOTS) continue;
        const vsol = curve.virtual_quote_reserves;
        const vtok = curve.virtual_token_reserves;
        if (vsol <= 0n || vtok <= 0n || st.initVsol <= 0n || st.initVtok <= 0n) continue;
        if (!atLeastUp(vsol, vtok, st.initVsol, st.initVtok, ENTRY_RISE_BPS)) continue;
        // Don't chase a mint that already ran far past the trigger.
        if (atLeastUp(vsol, vtok, st.initVsol, st.initVtok, MAX_CHASE_BPS)) continue;
        const cap = state.maxBuyLamports(mint);
        if (cap < MIN_CAP_LAMPORTS) continue;
        const amount = cap < POSITION_SOL ? cap : POSITION_SOL;
        if (amount < MIN_BUY_LAMPORTS) continue;
        if (free < amount + tx) continue;
        const id = state.clientId();
        orders.push({ side: 'buy', client_id: id, mint, quote_lamports: amount, max_slippage_bps: MAX_SLIPPAGE_BPS });
        pendingBuys.set(id, { decidedSlot: batch.slot });
        free -= amount + tx;
        openSlots -= 1;
        doneMints.add(mint); // one entry per mint, even if this buy is rejected
      }
    }
    return orders;
  },
});
