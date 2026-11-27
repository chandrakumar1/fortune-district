/**
 * auctionStatus — S18b: where the viewer stands in the live, ascending auction, from the public auction view and the
 * viewer's own legal commands. Pure: no React, no timers.
 */

import type { PlayerId } from '../engine.ts';
import type { AuctionView } from './sessionDisplay.ts';

/**
 * - `winning`: the viewer holds the high bid (nothing to do but hold on).
 * - `outbid`: the viewer bid, and someone has since bid higher.
 * - `open`: the viewer can bid and hasn't yet (or nobody has bid at all).
 * - `cannot-afford`: still in, but the next bid is more than the viewer's cash.
 * - `dropped`: the viewer passed — out of this auction for good.
 * - `watching`: not a bidder in this auction (or no seat).
 */
export type AuctionStanding = 'winning' | 'outbid' | 'open' | 'cannot-afford' | 'dropped' | 'watching';

export function auctionStanding(auction: AuctionView, viewer: PlayerId | null, canBid: boolean): AuctionStanding {
  if (viewer === null || !auction.eligible.includes(viewer)) return 'watching';
  if (auction.passed.includes(viewer)) return 'dropped';
  if (auction.highBid?.bidder === viewer) return 'winning';
  if (!canBid) return 'cannot-afford';
  return auction.myBid !== null ? 'outbid' : 'open';
}

/** Bidders who have not dropped out, in seat order. */
export function stillBidding(auction: AuctionView): PlayerId[] {
  return auction.eligible.filter((id) => !auction.passed.includes(id));
}
