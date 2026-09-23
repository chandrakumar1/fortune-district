/**
 * Phase C10 — Decline-Triggered Auctions (docs/GAME_DESIGN_V0.2.md §25.2,
 * §25.8, both LOCKED). Declining an available district — explicit, or
 * because it's unaffordable, both funnel through DECLINE_DISTRICT — now
 * opens the exact same sealed-bid auction mechanism bankruptcy's release
 * already uses (Phase C7): same eligibility, same minimum bid, same
 * tie-break, same atomic resolution. The only new behavior is HOW play
 * resumes once it resolves: unlike bankruptcy's release (which ends the
 * payer's own engagement and starts a genuinely new turn for the next
 * active seat), a decline happens mid-turn — the SAME player's own
 * still-open turn resumes directly at `'actions'`, with no new roll and no
 * new turn. See `AuctionReturn` in types.ts, `closeAuction` in auction.ts.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState } from '../src/index.ts';
import { active, apply, eventsOf, inObligation, moveBy, mustFail, own, patchPlayer, pledge, player, started } from './helpers.ts';
import type { GameState } from '../src/index.ts';

/** Land the active player on tile 1 (Haven, Living, entry, ₡125), 3 active players. */
function land(seed = 42): GameState {
  return moveBy(started(3, seed), 0, 1).state;
}

// ---------------------------------------------------------------------------
// Opening the auction
// ---------------------------------------------------------------------------

test('decline-auction: declining an available district opens an immediate sealed-bid auction for it', () => {
  const s = land();
  const id = active(s);
  const r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  assert.equal(r.state.phase.kind, 'auction');
  if (r.state.phase.kind === 'auction') {
    assert.equal(r.state.phase.tileIndex, 1, 'the auction is for the declined district');
    assert.equal(r.state.phase.minimumBid, 62, 'half the fixed tier price, floored — the existing C7 ratio, unchanged');
    assert.deepEqual(r.state.phase.bids, {});
    assert.deepEqual(r.state.phase.passed, []);
    assert.deepEqual(r.state.phase.queue, [], 'a decline only ever offers the one district just landed on');
  }
  assert.equal(eventsOf(r.events, 'AUCTION_OPENED').length, 1);
  assert.equal(eventsOf(r.events, 'DISTRICT_DECLINED').length, 1);
});

test('decline-auction: eligible active players — including the declining player — are exactly the C7 eligibility rule', () => {
  const s = land();
  const id = active(s);
  const r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  assert.ok(r.state.phase.kind === 'auction');
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  assert.deepEqual([...eligible].sort(), s.players.map((p) => p.id).sort(), 'every active player is eligible, with no special-casing to exclude the decliner (§25.8)');
});

test('decline-auction: an inactive player is excluded from eligibility, exactly as in a bankruptcy-triggered auction', () => {
  let s = land();
  const id = active(s);
  const bystander = s.players.find((p) => p.id !== id)!.id;
  s = patchPlayer(s, bystander, { active: false });
  const r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  assert.ok(r.state.phase.kind === 'auction');
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  assert.ok(!eligible.includes(bystander));
});

// ---------------------------------------------------------------------------
// Cannot bypass the auction
// ---------------------------------------------------------------------------

test('decline-auction: the declining player cannot bypass the auction — no turn command is legal until it resolves', () => {
  const s = land();
  const id = active(s);
  const r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  assert.equal(mustFail(applyCommand(r.state, { type: 'END_TURN', by: id })), 'WRONG_PHASE');
  assert.equal(mustFail(applyCommand(r.state, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 6 })), 'WRONG_PHASE');
});

test('decline-auction: eligible players can bid or pass, exactly like any other auction', () => {
  const s = land();
  const id = active(s);
  let r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  const [bidder, ...rest] = eligible;
  r = apply(r.state, { type: 'SUBMIT_BID', by: bidder!, tileIndex: 1, amount: 62 });
  assert.equal(r.state.phase.kind === 'auction' && r.state.phase.bids[bidder!], 62);
  for (const p of rest) r = apply(r.state, { type: 'PASS_BID', by: p, tileIndex: 1 });
  assert.equal(r.state.ownership[1], bidder);
});

// ---------------------------------------------------------------------------
// Resolution: winner
// ---------------------------------------------------------------------------

test('decline-auction: the auction winner receives the declined district and pays their own bid', () => {
  const s = land();
  const id = active(s);
  let r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  const eligible = (r.state.phase.kind === 'auction' ? r.state.phase.eligible : []).filter((p) => p !== id);
  const [winner, loser] = eligible;
  const cashBefore = player(r.state, winner!).cash;
  r = apply(r.state, { type: 'SUBMIT_BID', by: winner!, tileIndex: 1, amount: 70 }, { type: 'PASS_BID', by: loser!, tileIndex: 1 }, { type: 'PASS_BID', by: id, tileIndex: 1 });
  assert.equal(r.state.ownership[1], winner);
  assert.equal(r.state.development[1], 0);
  assert.equal(player(r.state, winner!).cash, cashBefore - 70, 'the winner pays exactly their own bid');
  const resolved = eventsOf(r.events, 'AUCTION_RESOLVED')[0]!;
  assert.deepEqual({ tileIndex: resolved.tileIndex, winner: resolved.winner, winningBid: resolved.winningBid }, { tileIndex: 1, winner, winningBid: 70 });
});

// ---------------------------------------------------------------------------
// Resolution: no bids
// ---------------------------------------------------------------------------

test('decline-auction: if no one bids, the district stays unowned', () => {
  const s = land();
  const id = active(s);
  let r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  for (const p of eligible) r = apply(r.state, { type: 'PASS_BID', by: p, tileIndex: 1 });
  assert.equal(r.state.ownership[1], undefined);
});

// ---------------------------------------------------------------------------
// Turn-flow: the declining player resumes their OWN turn, not a new one
// ---------------------------------------------------------------------------

function resolveWithNoBids(s: GameState, id: string, tileIndex: number): { state: GameState; events: ReturnType<typeof apply>['events'] } {
  let r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex });
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  const events = [...r.events];
  for (const p of eligible) {
    r = apply(r.state, { type: 'PASS_BID', by: p, tileIndex });
    events.push(...r.events);
  }
  return { state: r.state, events };
}

test('decline-auction: once resolved, the SAME declining player resumes — not a different player', () => {
  const s = land();
  const id = active(s);
  const { state } = resolveWithNoBids(s, id, 1);
  assert.equal(state.phase.kind === 'turn' && state.phase.activePlayer, id);
});

test('decline-auction: once resolved, the declining player resumes at the \'actions\' step', () => {
  const s = land();
  const id = active(s);
  const { state } = resolveWithNoBids(s, id, 1);
  assert.equal(state.phase.kind === 'turn' && state.phase.step.kind, 'actions');
  assert.equal(state.phase.kind === 'turn' && state.phase.step.kind === 'actions' && state.phase.step.developmentsThisTurn, 0);
});

test('decline-auction: resuming does NOT roll again — no second TURN_STARTED/DICE_ROLLED for the declining player', () => {
  const s = land();
  const id = active(s);
  const { events } = resolveWithNoBids(s, id, 1);
  assert.equal(eventsOf(events, 'TURN_STARTED').length, 0, 'no fresh turn begins for anyone once a decline-triggered auction resolves');
  assert.equal(eventsOf(events, 'DICE_ROLLED').length, 0, 'no new roll happens');
});

test('decline-auction: the declining player\'s board position is unchanged by the auction', () => {
  const s = land();
  const id = active(s);
  const positionBefore = player(s, id).position;
  const { state } = resolveWithNoBids(s, id, 1);
  assert.equal(player(state, id).position, positionBefore);
});

test('decline-auction: after resuming, the player can still act normally (e.g. develop an owned district) before ending their turn', () => {
  let s = land();
  const id = active(s);
  s = own(s, id, 6, 0, 0); // Robotics, already owned, undeveloped
  const { state } = resolveWithNoBids(s, id, 1);
  const r = apply(state, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 6 });
  assert.equal(r.state.development[6], 1);
});

test('decline-auction: the declining player can END_TURN after the auction resolves, and the next active player begins a fresh turn', () => {
  const s = land();
  const id = active(s);
  const { state } = resolveWithNoBids(s, id, 1);
  const r = apply(state, { type: 'END_TURN', by: id });
  assert.notEqual(r.state.phase.kind === 'turn' && r.state.phase.activePlayer, id, 'a different player is now active');
  assert.equal(eventsOf(r.events, 'TURN_STARTED').length, 1, 'the NEXT player does get a fresh turn');
  assert.equal(eventsOf(r.events, 'DICE_ROLLED').length, 1);
});

// ---------------------------------------------------------------------------
// Bankruptcy's auction behavior is unaffected by this change
// ---------------------------------------------------------------------------

test('decline-auction: bankruptcy-released auctions still start a genuinely NEW turn for the next active player once resolved (unchanged from Phase C7)', () => {
  let s = started(3);
  const [a, b, c] = s.players.map((p) => p.id);
  s = own(s, a!, 5, 0, 0); // Foundry — fully liquidated already
  s = pledge(s, 5, true);
  s = inObligation(s, a!, b!, 9, 50, 0, true);
  let r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a! });
  assert.equal(r.state.phase.kind, 'auction');
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  assert.deepEqual([...eligible].sort(), [b, c].sort(), 'the bankrupt player is not eligible');

  r = apply(r.state, { type: 'PASS_BID', by: b!, tileIndex: 5 }, { type: 'PASS_BID', by: c!, tileIndex: 5 });
  assert.equal(r.state.phase.kind, 'turn');
  assert.notEqual(r.state.phase.kind === 'turn' && r.state.phase.activePlayer, a, 'the bankrupt player never resumes');
  assert.equal(eventsOf(r.events, 'TURN_STARTED').length, 1, 'a genuinely new turn begins — unlike a decline\'s resume');
  assert.equal(eventsOf(r.events, 'DICE_ROLLED').length, 1);
});

test('decline-auction: multiple bankruptcy-released districts still cascade one at a time, unaffected by the new resume-mode discriminator', () => {
  let s = started(3);
  const [a, b, c] = s.players.map((p) => p.id);
  s = own(s, a!, 1, 0, 0); // Haven
  s = pledge(s, 1, true);
  s = own(s, a!, 5, 0, 0); // Foundry
  s = pledge(s, 5, true);
  s = inObligation(s, a!, b!, 9, 50, 0, true);
  let r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a! });
  assert.equal(r.state.phase.kind === 'auction' && r.state.phase.tileIndex, 1);
  assert.deepEqual(r.state.phase.kind === 'auction' ? r.state.phase.queue : null, [5]);

  r = apply(r.state, { type: 'PASS_BID', by: b!, tileIndex: 1 }, { type: 'PASS_BID', by: c!, tileIndex: 1 });
  assert.equal(r.state.phase.kind === 'auction' && r.state.phase.tileIndex, 5, 'second queued district auctions automatically');

  r = apply(r.state, { type: 'PASS_BID', by: b!, tileIndex: 5 }, { type: 'PASS_BID', by: c!, tileIndex: 5 });
  assert.equal(r.state.phase.kind, 'turn');
  assert.notEqual(r.state.phase.kind === 'turn' && r.state.phase.activePlayer, a);
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('decline-auction: deterministic — identical starting states and identical commands produce identical resulting hashes', () => {
  const run = (): string => {
    const s = land(7);
    const id = active(s);
    const { state } = resolveWithNoBids(s, id, 1);
    return hashState(state);
  };
  assert.equal(run(), run());
});

test('decline-auction: JSON round-trip is lossless, both mid-auction and after resolution back to \'actions\'', () => {
  const s = land();
  const id = active(s);
  const opened = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 }).state;
  assert.deepEqual(JSON.parse(JSON.stringify(opened)), opened);

  const { state: resumed } = resolveWithNoBids(s, id, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(resumed)), resumed);
});
