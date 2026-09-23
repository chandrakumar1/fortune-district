/**
 * Phase C11 — Player View / Auction Bid Secrecy (docs/GAME_DESIGN_V0.2.md
 * §25.8, LOCKED: "simultaneous hidden bids, revealed together at
 * resolution"). `projectForPlayer` is a pure, read-only projection —
 * nothing here changes `GameState`, auction transitions, or event
 * semantics; it only redacts what a specific viewer is handed.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { apply, eventsOf, inAuction, patchPlayer, started } from './helpers.ts';
import { projectForPlayer } from '../src/index.ts';
import type { GameState } from '../src/index.ts';

// ---------------------------------------------------------------------------
// Outside an auction: no redaction at all
// ---------------------------------------------------------------------------

test('view: outside an auction phase, the projected state is unchanged', () => {
  const s = started(3);
  const id = s.players[0]!.id;
  const view = projectForPlayer(s, id);
  assert.equal(view.viewer, id);
  assert.deepEqual(view.state, s);
});

// ---------------------------------------------------------------------------
// During an auction: bid secrecy
// ---------------------------------------------------------------------------

test('view: the viewer sees their own submitted bid', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });

  const view = projectForPlayer(r.state, p1!);
  assert.equal(view.state.phase.kind, 'auction');
  assert.equal(view.state.phase.kind === 'auction' && view.state.phase.myBid, 100);
});

test('view: the viewer cannot see another player\'s submitted bid amount', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });

  const view = projectForPlayer(r.state, p2!);
  assert.equal(view.state.phase.kind === 'auction' && view.state.phase.myBid, null, 'p2 has not bid — sees no bid of their own');
  assert.ok(view.state.phase.kind === 'auction' && !('bids' in view.state.phase), 'the raw bids record is not present at all in the viewed phase — p1\'s amount is nowhere in p2\'s view');
});

test('view: an eligible player who has not submitted a bid sees no hidden bid amount (myBid is null, not undefined or leaked)', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  // Neither has bid yet.
  const view = projectForPlayer(s, p1!);
  assert.equal(view.state.phase.kind === 'auction' && view.state.phase.myBid, null);
});

test('view: an inactive/non-eligible viewer cannot see other players\' hidden bid amounts', () => {
  let s = started(3);
  const [p1, p2, p3] = s.players.map((p) => p.id);
  s = patchPlayer(s, p3!, { active: false }); // p3 is inactive — not eligible for this auction
  s = inAuction(s, 5, [p1!, p2!], 62);
  // Only p1 responds — leaving p2 unanswered keeps the auction open so this
  // test can inspect an in-progress state (both responding would resolve it
  // automatically, per C7's no-timer design).
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  assert.equal(r.state.phase.kind, 'auction', 'sanity: the auction is still open (p2 has not responded)');

  const view = projectForPlayer(r.state, p3!);
  assert.equal(view.state.phase.kind === 'auction' && view.state.phase.myBid, null, 'ineligible viewer never bid — sees null, not any real amount');
  assert.ok(view.state.phase.kind === 'auction' && !('bids' in view.state.phase));
});

test('view: eligibility, minimumBid, tileIndex, passed, and queue remain visible unredacted — only bid amounts are hidden', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'PASS_BID', by: p2!, tileIndex: 5 });
  const view = projectForPlayer(r.state, p1!);
  if (view.state.phase.kind === 'auction') {
    assert.equal(view.state.phase.tileIndex, 5);
    assert.equal(view.state.phase.minimumBid, 62);
    assert.deepEqual([...view.state.phase.eligible].sort(), [p1, p2].sort());
    assert.deepEqual(view.state.phase.passed, [p2]);
  } else {
    assert.fail('expected auction phase');
  }
});

// ---------------------------------------------------------------------------
// After resolution: no leakage remains
// ---------------------------------------------------------------------------

test('view: after auction resolution, no pre-resolution bid data remains reachable through the projected view', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  let r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 }, { type: 'PASS_BID', by: p2!, tileIndex: 5 });
  assert.equal(eventsOf(r.events, 'AUCTION_RESOLVED').length, 1);

  const view = projectForPlayer(r.state, p2!);
  assert.notEqual(view.state.phase.kind, 'auction', 'the auction has resolved — no auction phase, no bids/myBid field of any kind');
  assert.ok(!('myBid' in view.state.phase));
  assert.ok(!('bids' in view.state.phase));
});

// ---------------------------------------------------------------------------
// Purity: no mutation, determinism, JSON-safety
// ---------------------------------------------------------------------------

test('view: projection does not mutate GameState', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  const before = JSON.stringify(r.state);
  projectForPlayer(r.state, p2!);
  assert.equal(JSON.stringify(r.state), before, 'projectForPlayer must not mutate the state it reads');
});

test('view: deterministic — repeated calls with the same state and viewer return equal results', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  const first = projectForPlayer(r.state, p2!);
  const second = projectForPlayer(r.state, p2!);
  assert.deepEqual(first, second);
});

test('view: JSON serialization of the projected view is lossless', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  const view = projectForPlayer(r.state, p1!);
  assert.deepEqual(JSON.parse(JSON.stringify(view)) as unknown, view);
});

// ---------------------------------------------------------------------------
// Existing behavior preserved: raw GameState (as produced by applyCommand)
// is completely untouched by this feature.
// ---------------------------------------------------------------------------

test('view: raw GameState from applyCommand still carries the full bids record — projection is opt-in, GameState itself is unchanged', () => {
  let s = started(3);
  const [p1, p2] = s.players.map((p) => p.id);
  s = inAuction(s, 5, [p1!, p2!], 62);
  const r = apply(s, { type: 'SUBMIT_BID', by: p1!, tileIndex: 5, amount: 100 });
  const state: GameState = r.state;
  assert.equal(state.phase.kind === 'auction' && state.phase.bids[p1!], 100, 'authoritative state is never redacted — only a projected PlayerView is');
});
