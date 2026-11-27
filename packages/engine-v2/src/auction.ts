/**
 * Ascending auctions (§25.8; S18b — owner-approved engine change, superseding the sealed single-bid auction).
 * Opens at 75% of list price; any eligible player with enough cash may bid, and a bid must beat the current high
 * bid; a player may bid again whenever someone else holds the high bid; a player may drop out (PASS_BID) and then
 * cannot bid again. The engine never closes an auction by itself: it has no clock, so the host (the server, when the
 * auction's clock runs out) issues CLOSE_AUCTION, and the high bidder wins and pays their bid.
 *
 * Currently reached only via a declined district (§25.2, Phase C10) — engine.ts's `DECLINE_DISTRICT` handler.
 */
import { emit, forwardDistanceToHub, minimumBidFor, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import { startTurn } from './turn.ts';
import type { AuctionReturn, Credits, PlayerId, TileIndex } from './types.ts';

/**
 * Opens an ascending auction for `tileIndex` (always unowned — currently
 * only reached via a decline). Every seated player is eligible (§25.8:
 * "everyone is eligible" — restored founding pillars, product decision,
 * v0.2 restoration pass: the prior `active`-only restriction no longer
 * applies, since elimination was removed) — this naturally includes a
 * declining player themselves, exactly as §25.8 requires ("including the
 * player who declined"), with no special casing needed. `queue` holds any
 * further districts still awaiting their own auction once this one
 * resolves; `returnTo` says how and for whom play resumes once the whole
 * cascade is done.
 */
export function openAuction(d: Draft, tileIndex: TileIndex, queue: readonly TileIndex[], returnTo: AuctionReturn): void {
  const tile = d.board[tileIndex];
  if (!tile || tile.kind !== 'district') throw new Error(`tile ${tileIndex} is not a district`);
  const eligible = d.players.map((p) => p.id);
  const minimumBid = minimumBidFor(tile.price);
  d.phase = { kind: 'auction', tileIndex, eligible, minimumBid, bids: {}, passed: [], queue, returnTo };
  emit(d, { type: 'AUCTION_OPENED', tileIndex, eligible, minimumBid });
}

export function submitBid(d: Draft, bidder: PlayerId, amount: Credits): void {
  if (d.phase.kind !== 'auction') throw new Error('no auction open');
  const tileIndex = d.phase.tileIndex;
  d.phase = { ...d.phase, bids: { ...d.phase.bids, [bidder]: amount } };
  emit(d, { type: 'BID_SUBMITTED', bidder, tileIndex, amount });
}

/** S18b: the current high bid, or null before anyone has bid. Unique by construction (every bid must beat it). */
export function highestBid(phase: { readonly bids: Readonly<Record<PlayerId, Credits>> }): { readonly bidder: PlayerId; readonly amount: Credits } | null {
  let best: { bidder: PlayerId; amount: Credits } | null = null;
  for (const [bidder, amount] of Object.entries(phase.bids)) if (best === null || amount > best.amount) best = { bidder, amount };
  return best;
}

/** S18b: the smallest legal next bid — the opening bid, or one more than the current high bid. */
export function nextMinimumBid(phase: { readonly bids: Readonly<Record<PlayerId, Credits>>; readonly minimumBid: Credits }): Credits {
  const high = highestBid(phase);
  return high === null ? phase.minimumBid : Math.max(phase.minimumBid, high.amount + 1);
}

export function passBid(d: Draft, bidder: PlayerId): void {
  if (d.phase.kind !== 'auction') throw new Error('no auction open');
  const tileIndex = d.phase.tileIndex;
  d.phase = { ...d.phase, passed: [...d.phase.passed, bidder] };
  emit(d, { type: 'BID_PASSED', bidder, tileIndex });
}

/**
 * Resolve: highest bid wins and pays the bank (mirrors BUY_DISTRICT's own
 * convention — cash simply decreases, no recipient credited). Equal highest
 * bids go to the bidder furthest from the Hub (greatest forward distance);
 * still tied → lower seat — reused unchanged from packages/engine's
 * auction.ts. No bids → the district stays unowned (§25.8). The winning
 * district always starts pristine: Level 0, no spend, unpledged — it was
 * never owned in the first place for a decline, the only origin this phase
 * currently has (this just confirms it, the same way BUY_DISTRICT always
 * sets a fresh purchase to Level 0). If more districts are queued,
 * immediately opens the next auction; otherwise resumes play per
 * `returnTo` — currently always the SAME player's still-open turn
 * continuing directly at `'actions'` (a decline, Phase C10 — no new roll,
 * no new turn); see `AuctionReturn` in types.ts for why the `'startTurn'`
 * variant remains in the type but is unused. The cascade resolves
 * atomically, never spread across turns.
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
