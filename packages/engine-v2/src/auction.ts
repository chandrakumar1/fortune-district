/**
 * Sealed-bid auctions (§25.8, §11, Phase C7). Structurally mirrors
 * packages/engine/src/auction.ts's shape (open → sealed bids → resolve,
 * same tie-break) — rewritten independently, adapted for v0.2's
 * active-only eligibility and the lack of a real-time bid window: this
 * engine has no wall-clock and no distinguished "host" actor mid-match, so
 * resolution is a deterministic consequence of every eligible player
 * having responded (bid or passed), not a timer or a host-issued close.
 *
 * Only reachable in this slice via bankruptcy's asset release (engine.ts) —
 * see README.md for the exact boundary (decline-triggered auctions are not
 * wired up yet).
 */

import { emit, forwardDistanceToHub, minimumBidFor, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import { startTurn } from './turn.ts';
import type { Credits, PlayerId, TileIndex } from './types.ts';

/**
 * Opens a sealed-bid auction for `tileIndex` (always unowned — released by
 * bankruptcy). Every currently ACTIVE player is eligible (§25.8: "everyone
 * is eligible", restricted to `active` for v0.2 — §4, §25.9). `queue` holds
 * any further districts still awaiting their own auction once this one
 * resolves; `returnTo` is who resumes their turn once the whole cascade is
 * done.
 */
export function openAuction(d: Draft, tileIndex: TileIndex, queue: readonly TileIndex[], returnTo: PlayerId): void {
  const tile = d.board[tileIndex];
  if (!tile || tile.kind !== 'district') throw new Error(`tile ${tileIndex} is not a district`);
  const eligible = d.players.filter((p) => p.active).map((p) => p.id);
  const minimumBid = minimumBidFor(tile.price);
  d.phase = { kind: 'auction', tileIndex, eligible, minimumBid, bids: {}, passed: [], queue, returnTo };
  emit(d, { type: 'AUCTION_OPENED', tileIndex, eligible, minimumBid });
}

export function submitBid(d: Draft, bidder: PlayerId, amount: Credits): void {
  if (d.phase.kind !== 'auction') throw new Error('no auction open');
  const tileIndex = d.phase.tileIndex;
  d.phase = { ...d.phase, bids: { ...d.phase.bids, [bidder]: amount } };
  emit(d, { type: 'BID_SUBMITTED', bidder, tileIndex });
}

export function passBid(d: Draft, bidder: PlayerId): void {
  if (d.phase.kind !== 'auction') throw new Error('no auction open');
  const tileIndex = d.phase.tileIndex;
  d.phase = { ...d.phase, passed: [...d.phase.passed, bidder] };
  emit(d, { type: 'BID_PASSED', bidder, tileIndex });
}

/** Whether every eligible player has either bid or passed — the deterministic resolution trigger (no timer, no host close command). */
export function auctionFullyResolved(d: Draft): boolean {
  if (d.phase.kind !== 'auction') return false;
  const { eligible, bids, passed } = d.phase;
  return eligible.every((id) => bids[id] !== undefined || passed.includes(id));
}

/**
 * Resolve: highest bid wins and pays the bank (mirrors BUY_DISTRICT's own
 * convention — cash simply decreases, no recipient credited). Equal highest
 * bids go to the bidder furthest from the Hub (greatest forward distance);
 * still tied → lower seat — reused unchanged from packages/engine's
 * auction.ts. No bids → the district stays unowned (§25.8). The winning
 * district always starts pristine: Level 0, no spend, unpledged (it was
 * already left that way by bankruptcy's release — this just confirms it,
 * the same way BUY_DISTRICT always sets a fresh purchase to Level 0). If
 * more districts are queued, immediately opens the next auction; otherwise
 * resumes the turn at `returnTo` — the auction cascade resolves atomically,
 * never spread across turns, mirroring §25.9's own bankruptcy atomicity.
 */
export function closeAuction(d: Draft): void {
  if (d.phase.kind !== 'auction') throw new Error('no auction to close');
  const { tileIndex, bids, queue, returnTo } = d.phase;

  const entries = Object.entries(bids).sort(([x], [y]) => playerOf(d, x).seat - playerOf(d, y).seat);
  let winner: PlayerId | null = null;
  let winningBid: Credits | null = null;
  let tieBroken = false;

  if (entries.length > 0) {
    const max = Math.max(...entries.map(([, amount]) => amount));
    const top = entries.filter(([, amount]) => amount === max).map(([id]) => id);
    if (top.length === 1) {
      winner = top[0]!;
    } else {
      let best: PlayerId | null = null;
      let bestDistance = -1;
      for (const id of top) {
        const dist = forwardDistanceToHub(playerOf(d, id).position);
        if (dist > bestDistance) {
          best = id;
          bestDistance = dist;
        }
      }
      winner = best;
      tieBroken = true;
    }
    winningBid = max;
    playerOf(d, winner!).cash -= max;
    d.ownership[tileIndex] = winner!;
    d.development[tileIndex] = 0;
    d.developmentSpend[tileIndex] = 0;
    d.pledged[tileIndex] = false;
  }

  emit(d, { type: 'AUCTION_RESOLVED', tileIndex, winner, winningBid, revealedBids: { ...bids }, tieBroken });

  if (queue.length > 0) {
    const [next, ...rest] = queue;
    openAuction(d, next!, rest, returnTo);
  } else {
    startTurn(d, returnTo);
  }
}
