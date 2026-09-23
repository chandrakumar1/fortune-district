/**
 * Sealed-bid auctions (§25.8, §11, Phase C7). Structurally mirrors
 * packages/engine/src/auction.ts's shape (open → sealed bids → resolve,
 * same tie-break) — rewritten independently, adapted for v0.2's
 * active-only eligibility and the lack of a real-time bid window: this
 * engine has no wall-clock and no distinguished "host" actor mid-match, so
 * resolution is a deterministic consequence of every eligible player
 * having responded (bid or passed), not a timer or a host-issued close.
 *
 * Two origins reach this phase: bankruptcy's asset release (§25.9, Phase
 * C7) and a declined district (§25.2, Phase C10) — engine.ts's
 * `bankruptcyCommand`/`DECLINE_DISTRICT` handler respectively. Both share
 * every mechanic below unchanged; only how play resumes once the auction
 * (or cascade) finishes differs — see `AuctionReturn` in types.ts.
 */

import { emit, forwardDistanceToHub, minimumBidFor, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import { startTurn } from './turn.ts';
import type { AuctionReturn, Credits, PlayerId, TileIndex } from './types.ts';

/**
 * Opens a sealed-bid auction for `tileIndex` (always unowned — released by
 * bankruptcy or just declined). Every currently ACTIVE player is eligible
 * (§25.8: "everyone is eligible", restricted to `active` for v0.2 — §4,
 * §25.9) — this naturally includes a declining player themselves, exactly
 * as §25.8 requires ("including the player who declined"), with no special
 * casing needed. `queue` holds any further districts still awaiting their
 * own auction once this one resolves; `returnTo` says how and for whom play
 * resumes once the whole cascade is done.
 */
export function openAuction(d: Draft, tileIndex: TileIndex, queue: readonly TileIndex[], returnTo: AuctionReturn): void {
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
 * already left that way by bankruptcy's release, or was never owned at all
 * for a decline — this just confirms it, the same way BUY_DISTRICT always
 * sets a fresh purchase to Level 0). If more districts are queued,
 * immediately opens the next auction; otherwise resumes play per
 * `returnTo` — either a genuinely new turn (bankruptcy) or the SAME
 * player's still-open turn continuing directly at `'actions'` (a decline,
 * Phase C10 — no new roll, no new turn). Either way the cascade resolves
 * atomically, never spread across turns, mirroring §25.9's own bankruptcy
 * atomicity.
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
  } else if (returnTo.kind === 'startTurn') {
    startTurn(d, returnTo.player);
  } else {
    // Phase C10: a declined district's auction resumes the SAME player's
    // own still-open turn directly at 'actions' — no TURN_STARTED, no new
    // roll, no position change. Mirrors exactly where DECLINE_DISTRICT
    // would have gone before this auction existed.
    d.phase = { kind: 'turn', activePlayer: returnTo.player, step: { kind: 'actions', developmentsThisTurn: returnTo.developmentsThisTurn } };
  }
}
