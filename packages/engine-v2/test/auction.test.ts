/**
 * Phase C7 — Post-Bankruptcy Asset Re-entry / Auction Foundation
 * (docs/GAME_DESIGN_V0.2.md §25.8, §11, §25.9). A district released by
 * bankruptcy immediately enters a sealed-bid auction restricted to active
 * players — reusing packages/engine's existing auction mechanic (same
 * minimum-bid ratio, same tie-break), adapted for this engine's lack of a
 * real-time bid window: resolution is automatic once every eligible player
 * has responded (bid or passed), not a timer or a host-issued close.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState, minimumBidFor } from '../src/index.ts';
import { apply, eventsOf, inAuction, inObligation, mustFail, own, patchPlayer, pledge, player, started } from './helpers.ts';
import type { GameState } from '../src/index.ts';

// ---------------------------------------------------------------------------
// minimumBidFor — the reused-from-v0.1 ratio itself
// ---------------------------------------------------------------------------

test('minimumBidFor: exactly half (floored) of the fixed tier price — reused unchanged from packages/engine', () => {
  assert.equal(minimumBidFor(125), 62); // entry
  assert.equal(minimumBidFor(250), 125); // growth
  assert.equal(minimumBidFor(375), 187); // premium
});

// ---------------------------------------------------------------------------
// Integration: bankruptcy's release feeds the auction directly
// ---------------------------------------------------------------------------

test('bankruptcy: a released district immediately opens a sealed-bid auction for the remaining active players', () => {
  let s = started(3);
  const [a, b, c] = s.players.map((p) => p.id);
  s = own(s, a, 5, 0, 0); // Foundry, entry, price 125 — already fully liquidated
  s = pledge(s, 5, true); // ...and already pledged, as required to legally reach bankruptcy
  s = inObligation(s, a, b!, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a! });

  assert.equal(r.state.phase.kind, 'auction');
  if (r.state.phase.kind === 'auction') {
    assert.equal(r.state.phase.tileIndex, 5);
    assert.deepEqual([...r.state.phase.eligible].sort(), [b, c].sort());
    assert.equal(r.state.phase.minimumBid, 62);
    assert.deepEqual(r.state.phase.queue, []);
    assert.deepEqual(r.state.phase.bids, {});
    assert.deepEqual(r.state.phase.passed, []);
  }
  const opened = eventsOf(r.events, 'AUCTION_OPENED')[0]!;
  assert.deepEqual({ tileIndex: opened.tileIndex, minimumBid: opened.minimumBid }, { tileIndex: 5, minimumBid: 62 });
});

test('bankruptcy: a released district enters its auction in pristine state — unowned, Level 0, no spend, unpledged', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = own(s, a, 5, 0, 0);
  s = pledge(s, 5, true);
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });
  assert.equal(r.state.ownership[5], undefined);
  assert.equal(r.state.development[5], undefined);
  assert.equal(r.state.developmentSpend[5], undefined);
  assert.equal(r.state.pledged[5], false);
});

test('bankruptcy: with nothing owned, no auction opens — behavior is unchanged from Phase C6', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 50, 0, true); // propertyless
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });
  assert.equal(r.state.phase.kind, 'turn');
  assert.equal(eventsOf(r.events, 'AUCTION_OPENED').length, 0);
});

test('bankruptcy: releasing multiple districts auctions them one at a time (board-index order), then resumes normal turn play', () => {
  let s = started(3);
  const [a, b, c] = s.players.map((p) => p.id);
  s = own(s, a, 1, 0, 0); // Haven
  s = pledge(s, 1, true);
  s = own(s, a, 5, 0, 0); // Foundry
  s = pledge(s, 5, true);
  s = inObligation(s, a!, b!, 9, 50, 0, true);
  let r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a! });

  assert.equal(r.state.phase.kind, 'auction');
  if (r.state.phase.kind === 'auction') {
    assert.equal(r.state.phase.tileIndex, 1, 'lower board index first');
    assert.deepEqual(r.state.phase.queue, [5]);
  }

  r = apply(r.state, { type: 'PASS_BID', by: b!, tileIndex: 1 }, { type: 'PASS_BID', by: c!, tileIndex: 1 });
  assert.equal(eventsOf(r.events, 'AUCTION_RESOLVED')[0]!.tileIndex, 1);
  assert.equal(r.state.ownership[1], undefined, 'no bids — stays unowned');
  assert.equal(r.state.phase.kind, 'auction');
  if (r.state.phase.kind === 'auction') {
    assert.equal(r.state.phase.tileIndex, 5, 'the queued district auctions next, automatically');
    assert.deepEqual(r.state.phase.queue, []);
  }

  r = apply(r.state, { type: 'PASS_BID', by: b!, tileIndex: 5 }, { type: 'PASS_BID', by: c!, tileIndex: 5 });
  assert.equal(eventsOf(r.events, 'AUCTION_RESOLVED')[0]!.tileIndex, 5);
  assert.equal(r.state.phase.kind, 'turn', 'cascade finished — ordinary turn play resumes');
  if (r.state.phase.kind === 'turn') {
    assert.notEqual(r.state.phase.activePlayer, a);
    assert.equal(player(r.state, r.state.phase.activePlayer).active, true);
  }
});

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

test('auction: an inactive (bankrupt) player is excluded from eligible and cannot bid or pass', () => {
  let s = started(3);
  const [p1, p2, p3] = s.players.map((p) => p.id);
  s = patchPlayer(s, p3!, { active: false });
  s = inAuction(s, 5, [p1!, p2!], 62); // p3 correctly excluded when constructing eligible
  assert.equal(mustFail(applyCommand(s, { type: 'SUBMIT_BID', by: p3!, tileIndex: 5, amount: 62 })), 'NOT_ELIGIBLE_TO_BID');
  assert.equal(mustFail(applyCommand(s, { type: 'PASS_BID', by: p3!, tileIndex: 5 })), 'NOT_ELIGIBLE_TO_BID');
});

test('auction: a player cannot bid or pass on behalf of another player — the actor must match the bidder', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  // p2 is genuinely eligible, but only p2 themselves may act as p2 — this
  // engine's whole command model is `by: Actor`, so "bidding on behalf of
  // someone else" isn't a distinct action to forge, only a different actor
  // to submit as. A third, ineligible actor cannot stand in for p2 either.
  const outsider = 'nobody';
  assert.equal(mustFail(applyCommand(s, { type: 'SUBMIT_BID', by: outsider, tileIndex: 5, amount: 62 })), 'NOT_ELIGIBLE_TO_BID');
});

// ---------------------------------------------------------------------------
// Bid validation
// ---------------------------------------------------------------------------

test('auction: an active eligible player can submit a valid bid', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  const bid = eventsOf(r.events, 'BID_SUBMITTED')[0]!;
  assert.deepEqual({ bidder: bid.bidder, tileIndex: bid.tileIndex }, { bidder: p1, tileIndex: 5 });
  assert.equal(r.state.phase.kind, 'auction');
  if (r.state.phase.kind === 'auction') assert.equal(r.state.phase.bids[p1!], 100);
});

test('auction: a bid exceeding the bidder\'s own cash is rejected', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = patchPlayer(s, p1!, { cash: 100 });
  s = inAuction(s, 5, [p1!, p2!], 62);
  const code = mustFail(applyCommand(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 101 }));
  assert.equal(code, 'INVALID_BID');
});

test('auction: a bid below the minimum is rejected', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const code = mustFail(applyCommand(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 61 }));
  assert.equal(code, 'INVALID_BID');
});

test('auction: SUBMIT_BID/PASS_BID are rejected outside the auction phase', () => {
  const s = started(3);
  const p1 = s.players[0]!.id;
  assert.equal(mustFail(applyCommand(s, { type: 'SUBMIT_BID', by: p1, tileIndex: 5, amount: 62 })), 'WRONG_PHASE');
  assert.equal(mustFail(applyCommand(s, { type: 'PASS_BID', by: p1, tileIndex: 5 })), 'WRONG_PHASE');
});

test('auction: a bid for a district other than the one currently open is rejected', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const code = mustFail(applyCommand(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 9, amount: 62 }));
  assert.equal(code, 'DISTRICT_NOT_AVAILABLE');
});

test('auction: a player cannot respond twice to the same auction', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'PASS_BID', by: p1!, tileIndex: 5 });
  assert.equal(mustFail(applyCommand(r.state, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 62 })), 'INVALID_BID');
});

// ---------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------

test('auction: does not resolve until every eligible player has responded — no separate close command exists', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  assert.equal(r.state.phase.kind, 'auction', 'still waiting on p2');
  assert.equal(eventsOf(r.events, 'AUCTION_RESOLVED').length, 0);
});

test('auction: no bids at all — the district stays permanently unowned', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'PASS_BID', by: p1!, tileIndex: 5 }, { type: 'PASS_BID', by: p2!, tileIndex: 5 });
  const resolved = eventsOf(r.events, 'AUCTION_RESOLVED')[0]!;
  assert.equal(resolved.winner, null);
  assert.equal(resolved.winningBid, null);
  assert.equal(r.state.ownership[5], undefined);
});

test('auction: resolution transfers ownership to the highest bidder and leaves the district pristine', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 200 }, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 100 });
  assert.equal(r.state.ownership[5], p1);
  assert.equal(r.state.development[5], 0);
  assert.equal(r.state.developmentSpend[5], 0);
  assert.equal(r.state.pledged[5], false);
});

test('auction: the winner pays exactly their own bid; losing bidders pay nothing; cash never goes negative', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  const p1Before = player(s, p1!).cash;
  const p2Before = player(s, p2!).cash;
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 200 }, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 100 });
  assert.equal(player(r.state, p1!).cash, p1Before - 200);
  assert.equal(player(r.state, p2!).cash, p2Before, 'the losing bidder pays nothing');
  assert.ok(player(r.state, p1!).cash >= 0);
});

test('auction: deterministic tie-break — equal top bids go to the bidder with the greatest forward distance to the District Hub, then lowest seat', () => {
  let s = started(3);
  const [p1, p2, p3] = s.players.map((p) => p.id);
  s = patchPlayer(s, p1!, { position: 1 }); // forwardDistanceToHub(1) = 23
  s = patchPlayer(s, p2!, { position: 12 }); // forwardDistanceToHub(12) = 12
  s = inAuction(s, 5, [p1!, p2!], 62, [], p3);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 100 });
  const resolved = eventsOf(r.events, 'AUCTION_RESOLVED')[0]!;
  assert.equal(resolved.winner, p1, 'p1 is further (forward) from the Hub');
  assert.equal(resolved.tieBroken, true);
  assert.equal(r.state.ownership[5], p1);
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('auction: JSON round-trip is lossless, both mid-auction and after resolution', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const mid = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }).state;
  assert.deepEqual(JSON.parse(JSON.stringify(mid)) as unknown, mid);
  const resolved = apply(mid, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 80 }).state;
  assert.deepEqual(JSON.parse(JSON.stringify(resolved)) as unknown, resolved);
});

test('auction: deterministic — identical starting states and identical commands produce identical resulting hashes', () => {
  function scenario(): GameState {
    let s = started(3);
    const [p1, p2] = s.players.map((p) => p.id);
    s = inAuction(s, 5, [p1!, p2!], 62);
    return apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 80 }).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});
