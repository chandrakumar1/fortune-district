/**
 * moments — S17: the pure facts behind the game's feedback moments (network completion, rent, the match-end
 * reveal), derived from real events and board data only. No React, no Phaser, no timers.
 */

import type { GameEvent, NetworkId, PlayerId, TileIndex } from '../engine.ts';

/**
 * One landing payment, from the moment it was charged: what was paid on the spot, what the 25% payment cap left owed
 * (OBLIGATION_OPENED), and how much of that ended up as persistent debt (DEBT_RECORDED). Keyed by the first event of
 * the landing (`seq`), so it is "new" exactly once.
 */
export interface PaymentMoment {
  readonly seq: number;
  readonly payer: PlayerId;
  readonly owner: PlayerId;
  readonly tileIndex: TileIndex;
  /** Paid immediately (INCOME_PAID — absent when the payer had no cash: 0). */
  readonly paid: number;
  /** Left over by the 25% cap at landing (OBLIGATION_OPENED.amountRemaining; 0 if none). */
  readonly owed: number;
  /** How much of `owed` became persistent debt (DEBT_RECORDED; 0 while the payer is still resolving it, or if rescues covered it). */
  readonly toDebt: number;
}

/** The most recent landing payment in `events` (any players), or null. */
export function latestPaymentMoment(events: readonly GameEvent[]): PaymentMoment | null {
  let anchor = -1;
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'INCOME_PAID' || e.type === 'OBLIGATION_OPENED') {
      anchor = i;
      // A landing that both paid and opened an obligation emits INCOME_PAID first: step back to it.
      const prev = events[i - 1];
      if (e.type === 'OBLIGATION_OPENED' && prev?.type === 'INCOME_PAID' && prev.payer === e.payer && prev.tileIndex === e.tileIndex) anchor = i - 1;
      break;
    }
  }
  if (anchor < 0) return null;
  const first = events[anchor]!;
  if (first.type !== 'INCOME_PAID' && first.type !== 'OBLIGATION_OPENED') return null;
  const payer = first.payer;
  const owner = first.type === 'INCOME_PAID' ? first.owner : first.owedTo;
  const tileIndex = first.tileIndex;
  let paid = 0;
  let owed = 0;
  let toDebt = 0;
  for (let i = anchor; i < events.length; i++) {
    const e = events[i]!;
    if (e.type === 'INCOME_PAID' && i === anchor) paid = e.amount;
    else if (e.type === 'OBLIGATION_OPENED' && e.payer === payer && e.tileIndex === tileIndex && owed === 0) owed = e.amountRemaining;
    else if (e.type === 'DEBT_RECORDED' && e.player === payer && e.tileIndex === tileIndex) toDebt += e.amount;
    else if (i > anchor && (e.type === 'INCOME_PAID' || (e.type === 'OBLIGATION_OPENED' && owed > 0))) break; // a later, different landing
  }
  return { seq: first.seq, payer, owner, tileIndex, paid, owed, toDebt };
}

/** "Paid ₡80 · ₡163 to debt" — the split the 25% cap creates, spelled out; just "Paid ₡80" when nothing was left over. */
export function paymentSplitText(m: Pick<PaymentMoment, 'paid' | 'owed' | 'toDebt'>, currency = '₡'): string {
  const paid = `Paid ${currency}${m.paid.toLocaleString('en-US')}`;
  if (m.owed <= 0) return paid;
  if (m.toDebt > 0) return `${paid} · ${currency}${m.toDebt.toLocaleString('en-US')} to debt`;
  return `${paid} · ${currency}${m.owed.toLocaleString('en-US')} still owed`;
}

/** The minimal per-tile facts network detection needs (BoardTileRenderData satisfies it). */
export interface NetworkTileFacts {
  readonly tileIndex: TileIndex;
  readonly network: NetworkId | null;
  readonly ownerId: PlayerId | null;
  readonly completedNetwork: boolean;
}

/** Networks that became complete between two board states — each with its owner and its three tiles. A network that was already complete (even if it changed hands) is reported only if its owner changed. */
export function newlyCompletedNetworks(prev: readonly NetworkTileFacts[], next: readonly NetworkTileFacts[]): { readonly network: NetworkId; readonly owner: PlayerId; readonly tiles: readonly TileIndex[] }[] {
  const completeOwner = (tiles: readonly NetworkTileFacts[]): Map<NetworkId, PlayerId> => {
    const out = new Map<NetworkId, PlayerId>();
    for (const t of tiles) if (t.network && t.completedNetwork && t.ownerId) out.set(t.network, t.ownerId);
    return out;
  };
  const before = completeOwner(prev);
  const result: { network: NetworkId; owner: PlayerId; tiles: TileIndex[] }[] = [];
  for (const [network, owner] of completeOwner(next)) {
    if (before.get(network) === owner) continue;
    result.push({ network, owner, tiles: next.filter((t) => t.network === network).map((t) => t.tileIndex) });
  }
  return result;
}

/** S17 match end: places are revealed last-to-first (4th, 3rd, 2nd, then the winner), this far apart. */
export const REVEAL_STEP_MS = 400;

/** How many ranking entries (counted from the BOTTOM of the ranking) are visible `elapsedMs` into the reveal. */
export function revealedCount(total: number, elapsedMs: number): number {
  if (total <= 0) return 0;
  return Math.min(total, 1 + Math.floor(Math.max(0, elapsedMs) / REVEAL_STEP_MS));
}

/**
 * S18: one transfer of money between two players — rent, cash in a trade, or a rescue payment toward rent owed (the
 * part of a liquidation / pledge / emergency credit applied to an obligation goes to the player owed). Payments to
 * or from the bank (purchases, auctions, development, passive yield) are not between players and are not listed.
 */
export interface MoneyMove {
  readonly seq: number;
  readonly from: PlayerId;
  readonly to: PlayerId;
  readonly amount: number;
  readonly reason: 'rent' | 'trade' | 'owed';
  readonly tileIndex: TileIndex | null;
}

/** Every player-to-player transfer in `events`, in order. */
export function moneyMoves(events: readonly GameEvent[]): MoneyMove[] {
  const owedTo = new Map<PlayerId, { readonly owedTo: PlayerId; readonly tileIndex: TileIndex }>();
  const out: MoneyMove[] = [];
  for (const e of events) {
    if (e.type === 'INCOME_PAID') {
      if (e.amount > 0) out.push({ seq: e.seq, from: e.payer, to: e.owner, amount: e.amount, reason: 'rent', tileIndex: e.tileIndex });
    } else if (e.type === 'OBLIGATION_OPENED') {
      owedTo.set(e.payer, { owedTo: e.owedTo, tileIndex: e.tileIndex });
    } else if (e.type === 'TRADE_RESOLVED') {
      if (e.give.cash > 0) out.push({ seq: e.seq, from: e.proposer, to: e.counterparty, amount: e.give.cash, reason: 'trade', tileIndex: null });
      if (e.receive.cash > 0) out.push({ seq: e.seq, from: e.counterparty, to: e.proposer, amount: e.receive.cash, reason: 'trade', tileIndex: null });
    } else if (e.type === 'DEVELOPMENT_LIQUIDATED' || e.type === 'DISTRICT_PLEDGED' || e.type === 'EMERGENCY_CREDIT_DRAWN') {
      const o = owedTo.get(e.player);
      if (o && e.appliedToObligation > 0) out.push({ seq: e.seq, from: e.player, to: o.owedTo, amount: e.appliedToObligation, reason: 'owed', tileIndex: o.tileIndex });
    }
  }
  return out;
}

/** "Bot 2 paid you ₡80" / "You paid Bot 2 ₡80" — from the viewer's side; null if the viewer wasn't party to it. */
export function moneyMoveText(m: MoneyMove, viewer: PlayerId | null, nameOf: (id: PlayerId) => string, tileName: (i: TileIndex) => string | null, currency = '₡'): { readonly text: string; readonly detail: string; readonly gain: boolean } | null {
  if (viewer === null || (m.from !== viewer && m.to !== viewer)) return null;
  const amount = `${currency}${m.amount.toLocaleString('en-US')}`;
  const tile = m.tileIndex !== null ? tileName(m.tileIndex) : null;
  const detail = m.reason === 'trade' ? 'trade' : m.reason === 'owed' ? `toward rent owed${tile ? ` · ${tile}` : ''}` : `rent${tile ? ` · ${tile}` : ''}`;
  return m.to === viewer ? { text: `${nameOf(m.from)} paid you ${amount}`, detail, gain: true } : { text: `You paid ${nameOf(m.to)} ${amount}`, detail, gain: false };
}
