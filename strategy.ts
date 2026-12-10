// Snipe-and-ride: a selective early-entry bot for the pump.fun bonding-curve replay
// (agent-fun/replay/v2).
//
// Why this shape: on the dev window almost every coin dies — the median coin never gets 1.1x
// its create price and the median end price is ~0.9x entry — while ~6% of coins 2x within 500
// slots and the 35 coins that complete (migrate) peak at a median 14.7x their create price.
// So the edge is not in holding or in chasing momentum: it is in buying many small, early,
// filtered tickets, cutting every loser fast, and letting the rare runner ride on a trailing
// stop instead of capping it with a fixed take-profit.
//
// Entry: a coin is watched from its CreateEvent and bought only once it has proven
// demand — many distinct buyers, real SOL bought, and a price that has already moved up
// from its create price without running away. On the dev window the coins that eventually
// 2x show a median 23.6 SOL bought by 18 distinct buyers in their first 30 slots, against
// 0.97 SOL / 1 buyer for the rest, so the entry filters on exactly that gap. The first buy
// is small; adds are off by default (adding into strength cost more than it earned in
// sweeps) and can be re-enabled with maxAdds.
//
// Exits: a hard stop under cost, a trailing stop once the position is up (arms at trailArm,
// sells on a trail-sized fall from the best value), a partial take-profit at tp1 (half the
// tokens, so a runner banks its cost and the rest rides free), an immediate exit when the
// creator sells, and stale / max-hold exits for dead coins. A curve that completes is closed
// by the replay at its final reserves, which is where the big multiples live.
//
// Everything is a pure function of the batches the harness sends: no clock, no randomness,
// no I/O, no environment reads. Iteration is over insertion-ordered maps fed by the batch
// stream, so the two graded executions produce byte-identical action logs.

import type { Batch, BotState, Mark, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Youngest / oldest age (slots since CreateEvent) at which a first buy may be decided. */
  minAge: number;
  maxAge: number;
  /** Real SOL reserve window at decision time (lamports). */
  minRealSol: bigint;
  maxRealSol: bigint;
  /** Creator's own buys: at most this (lamports). A big dev buy is a dump in waiting. */
  maxDevBuy: bigint;
  /** Skip the coin when the creator has sold before entry. */
  skipDevSold: boolean;
  /** Distinct non-creator buyers and trades seen before entry. */
  minBuyers: number;
  minTrades: number;
  /** Cumulative SOL bought on the curve since its CreateEvent (lamports): proven demand. */
  cumBuyLamports: bigint;
  /** Price now over the create price, at least (the launch has proven it can move). */
  runupMinBps: number;
  /** Price now over the create price, at most (do not chase a launch that already ran). */
  maxRunupBps: number;
  /** Net-flow window (slots) for the entry/add flow checks. Set to the coin's whole life:
   * entry needs lifetime net flow >= 0 (more SOL bought than sold since creation), which
   * sweeps showed filters far better than a 10-slot window. */
  flowWindow: number;
  minFlowLamports: bigint;
  /** First buy (lamports), smallest buy worth the tx fee, most per position, most adds. */
  stakeLamports: bigint;
  minBuyLamports: bigint;
  maxPositionLamports: bigint;
  maxAdds: number;
  /** Each add (lamports) and the price step over the last buy's decision price (bps). */
  addLamports: bigint;
  addStepBps: number;
  /** An add needs recent net flow at least this (lamports). */
  addMinFlowLamports: bigint;
  /** Slippage allowed on buys and sells (bps). */
  buySlippageBps: number;
  sellSlippageBps: number;
  /** Exit when liquidation value falls to this share under cost (bps). */
  stopLossBps: number;
  /** Trailing stop: arms once value is this far over cost (bps), exits on a fall of this (bps). */
  trailArmBps: number;
  trailBps: number;
  /** Partial take-profit: at this much over cost (bps) sell this share of the tokens (bps). */
  tp1Bps: number;
  tp1PartBps: number;
  /** Exit after holding this many slots (only while not up tp1Bps over cost). */
  maxHoldSlots: number;
  /** Exit when no trade has hit the coin for this many slots. */
  staleSlots: number;
  /** Exit at once when the creator sells while held. */
  exitOnDevSell: boolean;
  /** Slots to wait after an exit before the same coin may be bought again. */
  cooldownSlots: number;
  /** Most first buys of one coin over the run. */
  maxEntries: number;
  /** Cash to keep unspent (lamports) so exits and later entries always have room. */
  cashReserveLamports: bigint;
}

export const DEFAULT_PARAMS: Params = {
  minAge: 0,
  maxAge: 300,
  minRealSol: 2_000_000_000n,
  maxRealSol: 40_000_000_000n,
  maxDevBuy: 2_500_000_000n,
  skipDevSold: true,
  minBuyers: 12,
  minTrades: 10,
  cumBuyLamports: 10_000_000_000n,
  runupMinBps: 11_500,
  maxRunupBps: 15_000,
  flowWindow: 1_000_000_000,
  minFlowLamports: 0n,
  stakeLamports: 80_000_000n,
  minBuyLamports: 10_000_000n,
  maxPositionLamports: 120_000_000n,
  maxAdds: 0,
  addLamports: 30_000_000n,
  addStepBps: 3_500,
  addMinFlowLamports: 0n,
  buySlippageBps: 10_000,
  sellSlippageBps: 10_000,
  stopLossBps: 2_500,
  trailArmBps: 3_000,
  trailBps: 3_000,
  /** Effectively off (a +1000% partial would never arm): winners ride the trailing stop
   * whole instead of banking half early — sweeps showed the partial cost net PnL. */
  tp1Bps: 100_000,
  tp1PartBps: 5_000,
  maxHoldSlots: 4_000,
  staleSlots: 150,
  exitOnDevSell: true,
  cooldownSlots: 300,
  maxEntries: 1,
  cashReserveLamports: 300_000_000n,
};

const FEE_BPS = 125n;
const BPS = 10_000n;
const LAMPORTS = 1_000_000_000n;

interface Tick {
  slot: number;
  isBuy: boolean;
  sol: bigint;
  user: Pubkey;
}

interface Coin {
  mint: Pubkey;
  createSlot: number;
  creator: Pubkey;
  /** Create-time price (vq/vt as a pair) for the run-up filter. */
  vq0: bigint;
  vt0: bigint;
  devBuy: bigint;
  devSold: boolean;
  buyers: Set<Pubkey>;
  /** Cumulative SOL bought on the curve since its CreateEvent. */
  buySol: bigint;
  trades: number;
  lastTradeSlot: number;
  recent: Tick[];
  entries: number;
  lastExitSlot: number;
  /** Never buy it again (exited for good, filtered out, or completed). */
  done: boolean;
  complete: boolean;
  /** Decision price (vq/vt) of the last buy sent. */
  lastBuyVq: bigint;
  lastBuyVt: bigint;
  adds: number;
  /** Lamports committed to buys on the current position (sent). */
  committed: bigint;
}

interface Held {
  openedSlot: number;
  /** Best liquidation value seen (lamports, after curve fees and one tx fee). */
  best: bigint;
  /** Tx fees paid on this position's filled buys (lamports). */
  txPaid: bigint;
  tookTp1: boolean;
  exiting: boolean;
}

/** What selling `tokens` against (vq, vt) would pay after curve fees (95 + 30 bps). */
function sellValue(tokens: bigint, vq: bigint, vt: bigint): bigint {
  if (tokens <= 0n || vt <= 0n) return 0n;
  const q = (tokens * vq) / (vt + tokens);
  return q - (q * FEE_BPS + BPS - 1n) / BPS;
}

/** The per-reply buy cap with a margin: the harness checks it against reserves shifted by our
 * own earlier flow on the coin, which can sit a little below the recorded ones the SDK keeps. */
function buyCap(state: BotState, mint: Pubkey): bigint {
  return (state.maxBuyLamports(mint) * 97n) / 100n;
}

/** Net lamports bought minus sold over the last `window` slots, and distinct recent buyers. */
function flow(c: Coin, slot: number, window: number): { net: bigint; buyers: number } {
  const from = slot - window;
  let drop = 0;
  while (drop < c.recent.length && c.recent[drop]!.slot <= from) drop++;
  if (drop > 0) c.recent.splice(0, drop);
  let net = 0n;
  const buyers = new Set<Pubkey>();
  for (const t of c.recent) {
    if (t.isBuy) {
      net += t.sol;
      buyers.add(t.user);
    } else {
      net -= t.sol;
    }
  }
  return { net, buyers: buyers.size };
}

export function createStrategy(p: Params = DEFAULT_PARAMS) {
  const coins = new Map<Pubkey, Coin>();
  const held = new Map<Pubkey, Held>();
  /** Mints with a sell in flight. */
  const selling = new Set<Pubkey>();

  const coinOf = (mint: Pubkey): Coin => {
    let c = coins.get(mint);
    if (c === undefined) {
      c = {
        mint,
        createSlot: -1,
        creator: '',
        vq0: 0n,
        vt0: 1n,
        devBuy: 0n,
        devSold: false,
        buyers: new Set(),
        buySol: 0n,
        trades: 0,
        lastTradeSlot: -1,
        recent: [],
        entries: 0,
        lastExitSlot: -1_000_000_000,
        done: false,
        complete: false,
        lastBuyVq: 0n,
        lastBuyVt: 1n,
        adds: 0,
        committed: 0n,
      };
      coins.set(mint, c);
    }
    return c;
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const slot = batch.slot;
      const traded = new Set<Pubkey>();
      for (const e of batch.events) {
        if (e.event === 'CreateEvent') {
          const c = coinOf(e.mint);
          c.createSlot = e.slot;
          c.creator = e.creator;
          c.vq0 = BigInt(e.virtual_quote_reserves);
          c.vt0 = BigInt(e.virtual_token_reserves);
          c.lastTradeSlot = e.slot;
        } else if (e.event === 'TradeEvent') {
          const c = coinOf(e.mint);
          const sol = BigInt(e.sol_amount);
          c.trades += 1;
          c.lastTradeSlot = e.slot;
          c.recent.push({ slot: e.slot, isBuy: e.is_buy, sol, user: e.user });
          if (e.is_buy) {
            c.buySol += sol;
            if (e.user === c.creator && e.slot === c.createSlot) c.devBuy += sol;
            else if (e.user !== c.creator) c.buyers.add(e.user);
          } else if (e.user === c.creator) {
            c.devSold = true;
          }
          traded.add(e.mint);
        } else {
          const c = coins.get(e.mint);
          if (c !== undefined) {
            c.complete = true;
            c.done = true;
          }
        }
      }

      // Fold fills in: track tx fees paid per position and clear exits that resolved.
      for (const f of batch.fills) {
        if (f.client_id.startsWith('_')) {
          held.delete(f.mint);
          selling.delete(f.mint);
          const c = coins.get(f.mint);
          if (c !== undefined) c.committed = 0n;
          continue;
        }
        if (f.status === 'filled') {
          const h = held.get(f.mint);
          if (f.side === 'buy') {
            if (h === undefined) {
              held.set(f.mint, { openedSlot: f.slot, best: 0n, txPaid: BigInt(f.tx_fee_lamports), tookTp1: false, exiting: false });
            } else {
              h.txPaid += BigInt(f.tx_fee_lamports);
            }
          }
        }
        if (f.side === 'sell' && f.status !== 'rejected') {
          const h = held.get(f.mint);
          if (h !== undefined) h.exiting = false;
          if (!state.positions.has(f.mint)) {
            const c = coins.get(f.mint);
            if (c !== undefined) {
              c.committed = 0n;
              c.adds = 0;
              c.lastExitSlot = slot;
            }
          }
        }
        if (f.side === 'buy' && f.status !== 'filled' && !state.positions.has(f.mint)) {
          // Opening buy never filled: forget the entry so the coin can be tried again.
          const c = coins.get(f.mint);
          let stillPending = false;
          for (const o of state.pending.values()) if (o.order.mint === f.mint) stillPending = true;
          if (c !== undefined && !stillPending) {
            c.committed = 0n;
            c.adds = 0;
          }
        }
      }
      for (const mint of [...selling]) {
        let pending = false;
        for (const o of state.pending.values()) if (o.order.mint === mint && o.order.side === 'sell') pending = true;
        if (!pending) selling.delete(mint);
      }
      for (const mint of [...held.keys()]) {
        if (!state.positions.has(mint) && !selling.has(mint)) {
          let pendingBuy = false;
          for (const o of state.pending.values()) if (o.order.mint === mint && o.order.side === 'buy') pendingBuy = true;
          if (!pendingBuy) held.delete(mint);
        }
      }

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = state.txFeeLamports();
      const marks = new Map<Pubkey, Mark>();
      for (const m of batch.marks) marks.set(m.mint, m);
      const pendingMints = new Set<Pubkey>();
      for (const o of state.pending.values()) pendingMints.add(o.order.mint);

      const reservesOf = (mint: Pubkey): { vq: bigint; vt: bigint } | undefined => {
        const mk = marks.get(mint);
        if (mk !== undefined) return { vq: BigInt(mk.virtual_quote_reserves), vt: BigInt(mk.virtual_token_reserves) };
        const cv = state.curves.get(mint);
        if (cv === undefined) return undefined;
        return { vq: cv.virtual_quote_reserves, vt: cv.virtual_token_reserves };
      };

      // 1. Exits first, in mint order (deterministic).
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const pos = state.positions.get(mint)!;
        const c = coins.get(mint);
        const r = reservesOf(mint);
        if (r === undefined) continue;
        let h = held.get(mint);
        if (h === undefined) {
          h = { openedSlot: slot, best: 0n, txPaid: tx, tookTp1: false, exiting: false };
          held.set(mint, h);
        }
        if (h.exiting) continue;
        const value = sellValue(pos.token_amount, r.vq, r.vt) - tx;
        const basis = pos.cost_lamports + h.txPaid;
        if (value > h.best) h.best = value;
        let exit = false;
        let partial = false;
        if (basis > 0n) {
          if (value * BPS <= basis * (BPS - BigInt(p.stopLossBps))) exit = true;
          if (!exit && h.best * BPS >= basis * (BPS + BigInt(p.trailArmBps)) && value * BPS <= h.best * (BPS - BigInt(p.trailBps))) exit = true;
          if (!exit && !h.tookTp1 && value * BPS >= basis * (BPS + BigInt(p.tp1Bps))) partial = true;
        }
        if (!exit && slot - h.openedSlot >= p.maxHoldSlots && (basis <= 0n || value * BPS < basis * (BPS + BigInt(p.tp1Bps)))) exit = true;
        if (!exit && c !== undefined) {
          if (p.exitOnDevSell && c.devSold) exit = true;
          if (slot - c.lastTradeSlot >= p.staleSlots) exit = true;
        }
        if (partial) {
          if (pendingMints.has(mint)) continue;
          const part = (pos.token_amount * BigInt(p.tp1PartBps)) / BPS;
          if (part > 0n && part < pos.token_amount) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: p.sellSlippageBps });
            selling.add(mint);
            h.tookTp1 = true;
            // The remaining position's best value restarts from what is left.
            const rest = pos.token_amount - part;
            h.best = sellValue(rest, r.vq, r.vt) - tx;
            continue;
          }
          // Part too small to split: treat reaching tp1 as a full exit only via the trail.
        }
        if (!exit) continue;
        if (pendingMints.has(mint)) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: p.sellSlippageBps });
        selling.add(mint);
        h.exiting = true;
        if (c !== undefined) c.done = true;
      }

      // 2. Adds to held positions that keep stepping up.
      let free = state.freeCashLamports();
      let open = state.committedPositionCount();
      for (const mint of [...state.positions.keys()].sort()) {
        if (orders.length >= cap) break;
        if (selling.has(mint)) continue;
        const c = coins.get(mint);
        const pos = state.positions.get(mint);
        if (c === undefined || pos === undefined || c.done || c.complete) continue;
        if (pendingMints.has(mint)) continue;
        const h = held.get(mint);
        if (h === undefined || h.exiting || c.adds >= p.maxAdds) continue;
        if (c.committed >= p.maxPositionLamports) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        // Price stepped up from the last buy's decision price.
        const vq = curve.virtual_quote_reserves;
        const vt = curve.virtual_token_reserves;
        if (vq * c.lastBuyVt * BPS < c.lastBuyVq * vt * BigInt(10_000 + p.addStepBps)) continue;
        if (flow(c, slot, p.flowWindow).net < p.addMinFlowLamports) continue;
        const room = p.maxPositionLamports - c.committed;
        let amount = room < p.addLamports ? room : p.addLamports;
        const sizeCap = buyCap(state, mint);
        if (amount > sizeCap) amount = sizeCap;
        if (amount < p.minBuyLamports) continue;
        if (free - amount - tx < p.cashReserveLamports) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        c.committed += amount;
        c.adds += 1;
        c.lastBuyVq = vq;
        c.lastBuyVt = vt;
        pendingMints.add(mint);
      }

      // 3. New entries on coins that traded this batch, in batch order (deterministic).
      for (const mint of traded) {
        if (orders.length >= cap) break;
        if (open >= state.hello.caps.max_open_positions) break;
        if (state.positions.has(mint) || pendingMints.has(mint)) continue;
        const c = coins.get(mint)!;
        if (c.done || c.complete) continue;
        if (c.createSlot < 0) continue;
        const age = slot - c.createSlot;
        if (age < p.minAge || age > p.maxAge) continue;
        if (c.entries >= p.maxEntries) continue;
        if (slot - c.lastExitSlot < p.cooldownSlots) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const rq = curve.real_quote_reserves;
        if (rq < p.minRealSol || rq > p.maxRealSol) continue;
        if (c.devBuy > p.maxDevBuy) continue;
        if (p.skipDevSold && c.devSold) {
          c.done = true;
          continue;
        }
        if (c.buyers.size < p.minBuyers || c.trades < p.minTrades) continue;
        if (c.buySol < p.cumBuyLamports) continue;
        // Run-up filter: price now over the create price, inside the window.
        const runup = (curve.virtual_quote_reserves * c.vt0 * BPS) / (curve.virtual_token_reserves * c.vq0);
        if (runup < BigInt(p.runupMinBps) || runup > BigInt(p.maxRunupBps)) continue;
        if (flow(c, slot, p.flowWindow).net < p.minFlowLamports) continue;
        let amount = p.stakeLamports;
        const sizeCap = buyCap(state, mint);
        if (amount > sizeCap) amount = sizeCap;
        if (amount < p.minBuyLamports) continue;
        if (free - amount - tx < p.cashReserveLamports) continue;
        orders.push({ side: 'buy', mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps });
        free -= amount + tx;
        c.committed = amount;
        c.entries += 1;
        c.lastBuyVq = curve.virtual_quote_reserves;
        c.lastBuyVt = curve.virtual_token_reserves;
        pendingMints.add(mint);
        open += 1;
      }
      return orders;
    },
  };
}
