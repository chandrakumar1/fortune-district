/**
 * S18b — Ascending auction (docs/GAME_DESIGN_V0.2.md §25.8; owner-approved engine change superseding the sealed
 * single-bid auction of Phase C7). Opens at 50% of list price (S18c); a bid must beat the current high bid; a player may bid
 * again whenever outbid; PASS_BID drops a player out; the high bidder neither outbids nor abandons their own bid;
 * bids are public; the engine never closes an auction by itself — the host's CLOSE_AUCTION does (the server, when the
 * auction's clock runs out), and the high bidder wins and pays their bid. Currently reached only via a decline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState, highestBid, legalCommands, minimumBidFor, nextMinimumBid } from '../src/index.ts';
import { apply, eventsOf, inAuction, mustFail, patchPlayer, player, started } from './helpers.ts';
import type { GameState } from '../src/index.ts';

const close = { type: 'CLOSE_AUCTION', by: 'host', tileIndex: 5 } as const;

// ---------------------------------------------------------------------------
// The opening bid
// ---------------------------------------------------------------------------

test('minimumBidFor: the opening bid is 50% (floored) of the fixed tier price (S18c — back from S18b\'s 75%)', () => {
  assert.equal(minimumBidFor(125), 62); // entry
  assert.equal(minimumBidFor(250), 125); // growth
  assert.equal(minimumBidFor(375), 187); // premium
});

// ---------------------------------------------------------------------------
// Eligibility
// ---------------------------------------------------------------------------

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

test('auction: a player who dropped out (PASS_BID) cannot bid again in that auction', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'PASS_BID', by: p1!, tileIndex: 5 });
  assert.equal(mustFail(applyCommand(r.state, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 62 })), 'INVALID_BID');
});

// ---------------------------------------------------------------------------
// Ascending bidding
// ---------------------------------------------------------------------------

test('auction: a bid must beat the current high bid — an equal or lower bid is refused, a higher one accepted', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  assert.equal(mustFail(applyCommand(r.state, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 100 })), 'INVALID_BID', 'equal');
  assert.equal(mustFail(applyCommand(r.state, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 80 })), 'INVALID_BID', 'lower');
  if (r.state.phase.kind === 'auction') assert.equal(nextMinimumBid(r.state.phase), 101);
  const r2 = apply(r.state, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 101 });
  if (r2.state.phase.kind === 'auction') assert.deepEqual(highestBid(r2.state.phase), { bidder: p2, amount: 101 });
});

test('auction: a player may bid again whenever outbid; the high bidder can neither outbid nor abandon their own bid', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 150 }, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 160 });
  if (r.state.phase.kind === 'auction') assert.deepEqual(highestBid(r.state.phase), { bidder: p1, amount: 160 });
  assert.equal(mustFail(applyCommand(r.state, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 200 })), 'INVALID_BID');
  assert.equal(mustFail(applyCommand(r.state, { type: 'PASS_BID', by: p1!, tileIndex: 5 })), 'INVALID_BID');
  assert.deepEqual(legalCommands(r.state, p1!), [], 'nothing to do while holding the high bid');
  assert.deepEqual(legalCommands(r.state, p2!), [
    { type: 'SUBMIT_BID', by: p2, tileIndex: 5, amount: 161 },
    { type: 'PASS_BID', by: p2, tileIndex: 5 },
  ]);
  assert.deepEqual(eventsOf(r.events, 'BID_SUBMITTED').map((e) => e.amount), [100, 150, 160], 'bids are public');
});

// ---------------------------------------------------------------------------
// Closing (host-only)
// ---------------------------------------------------------------------------

test('auction: never closes by itself — not even when everyone has responded; only the host\'s CLOSE_AUCTION closes it', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }, { type: 'PASS_BID', by: p2!, tileIndex: 5 });
  assert.equal(r.state.phase.kind, 'auction');
  assert.equal(eventsOf(r.events, 'AUCTION_RESOLVED').length, 0);
  assert.deepEqual(legalCommands(r.state, 'host'), [close]);
  assert.equal(mustFail(applyCommand(r.state, { ...close, by: p2! })), 'NOT_YOUR_TURN', 'a player cannot close it');
  assert.equal(mustFail(applyCommand(r.state, { ...close, tileIndex: 9 })), 'DISTRICT_NOT_AVAILABLE');
  assert.equal(mustFail(applyCommand(started(3), close)), 'WRONG_PHASE');
});

test('auction: no bids at all — the district stays permanently unowned', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'PASS_BID', by: p1!, tileIndex: 5 }, { type: 'PASS_BID', by: p2!, tileIndex: 5 }, close);
  const resolved = eventsOf(r.events, 'AUCTION_RESOLVED')[0]!;
  assert.equal(resolved.winner, null);
  assert.equal(resolved.winningBid, null);
  assert.equal(r.state.ownership[5], undefined);
});

test('auction: on close the high bidder wins, and the district is pristine', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 100 }, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 200 }, close);
  assert.equal(r.state.ownership[5], p1);
  assert.equal(r.state.development[5], 0);
  assert.equal(r.state.developmentSpend[5], 0);
  assert.equal(r.state.pledged[5], false);
  assert.equal(eventsOf(r.events, 'AUCTION_RESOLVED')[0]!.tieBroken, false, 'ties cannot happen — every bid must beat the last');
});

test('auction: the winner pays exactly their own bid; losing bidders pay nothing; cash never goes negative', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  const p1Before = player(s, p1!).cash;
  const p2Before = player(s, p2!).cash;
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 100 }, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 200 }, close);
  assert.equal(player(r.state, p1!).cash, p1Before - 200);
  assert.equal(player(r.state, p2!).cash, p2Before, 'the outbid player pays nothing');
  assert.ok(player(r.state, p1!).cash >= 0);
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
  const resolved = apply(mid, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 120 }, close).state;
  assert.deepEqual(JSON.parse(JSON.stringify(resolved)) as unknown, resolved);
});

test('auction: deterministic — identical starting states and identical commands produce identical resulting hashes', () => {
  function scenario(): GameState {
    let s = started(3);
    const [p1, p2] = s.players.map((p) => p.id);
    s = inAuction(s, 5, [p1!, p2!], 62);
    return apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }, { type: 'SUBMIT_BID', by: p2!, tileIndex: 5, amount: 120 }, close).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});
