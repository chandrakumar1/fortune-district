/**
 * Phase C6 — Bankruptcy (docs/GAME_DESIGN_V0.2.md §25.6 step 5, §25.9, §2–§4).
 * The true last resort: legal only once LIQUIDATE_DEVELOPMENT,
 * PLEDGE_DISTRICT, and this crisis's one DRAW_EMERGENCY_CREDIT are all
 * exhausted. Closes the obligation, releases assets, discharges debt, marks
 * the player permanently inactive, and either advances the turn to the next
 * active player or ends the match if only one remains.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState, legalCommands, whoseDecision } from '../src/index.ts';
import { actionsStep, active, apply, eventsOf, inObligation, moveBy, mustFail, own, patchPlayer, pledge, player, started } from './helpers.ts';
import type { GameState, PlayerId } from '../src/index.ts';

function otherOf(s: GameState, id: PlayerId): PlayerId {
  return s.players.find((p) => p.id !== id)!.id;
}

// ---------------------------------------------------------------------------
// ₡0 cash alone is not bankruptcy
// ---------------------------------------------------------------------------

test('bankruptcy: reaching exactly ₡0 cash on its own does not cause bankruptcy — no obligation ever opens, the player stays active', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1); // Haven, base income 20
  const payer = otherOf(s, owner);
  s = patchPlayer(s, payer, { cash: 20, position: 0 });
  s = { ...s, phase: { kind: 'turn', activePlayer: payer, step: { kind: 'roll', dice: [1, 1] } } };
  const r = moveBy(s, 0, 1); // lands on tile 1, owes exactly 20 — cash lands on exactly 0

  assert.equal(player(r.state, payer).cash, 0);
  assert.equal(player(r.state, payer).active, true);
  assert.equal(r.state.phase.kind, 'turn', 'fully covered — never entered the obligation/rescue phase at all');
  assert.equal(eventsOf(r.events, 'PLAYER_BANKRUPT').length, 0);
  assert.equal(eventsOf(r.events, 'OBLIGATION_OPENED').length, 0);
});

// ---------------------------------------------------------------------------
// Unavailable until the rest of the rescue sequence is genuinely exhausted
// ---------------------------------------------------------------------------

test('bankruptcy: unavailable while a legal liquidation option remains', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 1, 90); // developed — liquidation is possible
  s = inObligation(s, payer, owedTo, 5, 50, 0, true); // even with credit already flagged used
  const code = mustFail(applyCommand(s, { type: 'DECLARE_BANKRUPTCY', by: payer }));
  assert.equal(code, 'BANKRUPTCY_NOT_ALLOWED');
});

test('bankruptcy: unavailable while a legal pledge option remains', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5); // undeveloped, unpledged — pledge is possible
  s = inObligation(s, payer, owedTo, 5, 50, 0, true);
  const code = mustFail(applyCommand(s, { type: 'DECLARE_BANKRUPTCY', by: payer }));
  assert.equal(code, 'BANKRUPTCY_NOT_ALLOWED');
});

test('bankruptcy: unavailable while this crisis has not yet drawn emergency credit', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 50); // propertyless; emergencyCreditUsed defaults to false
  const code = mustFail(applyCommand(s, { type: 'DECLARE_BANKRUPTCY', by: payer }));
  assert.equal(code, 'BANKRUPTCY_NOT_ALLOWED');
});

test('bankruptcy: becomes legal (via legalCommands) only once liquidation, pledging, and this crisis\'s credit are all exhausted', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 50, 0, true);
  assert.deepEqual(legalCommands(s, payer), [{ type: 'DECLARE_BANKRUPTCY', by: payer }]);
});

test('bankruptcy: rejected outside the obligation phase, and rejected for anyone other than the payer', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  assert.equal(mustFail(applyCommand(s, { type: 'DECLARE_BANKRUPTCY', by: payer })), 'WRONG_PHASE');

  s = inObligation(s, payer, owedTo, 9, 50, 0, true);
  assert.equal(mustFail(applyCommand(s, { type: 'DECLARE_BANKRUPTCY', by: owedTo })), 'NOT_YOUR_TURN');
});

// ---------------------------------------------------------------------------
// Successful bankruptcy: event, inactive flag, debt, obligation closure
// ---------------------------------------------------------------------------

test('bankruptcy: emits PLAYER_BANKRUPT with the correct fields, marks the player permanently inactive, discharges (not transfers) debt, closes the obligation, and never leaves negative cash', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 145, 0, true); // propertyless payer, credit already drawn
  s = patchPlayer(s, a, { debt: 88 }); // pre-existing debt from this crisis's earlier credit draw
  const before = player(s, b).debt;

  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });

  const bankrupt = eventsOf(r.events, 'PLAYER_BANKRUPT')[0]!;
  assert.deepEqual(
    { player: bankrupt.player, owedTo: bankrupt.owedTo, tileIndex: bankrupt.tileIndex, amountRemaining: bankrupt.amountRemaining, debtDischarged: bankrupt.debtDischarged },
    { player: a, owedTo: b, tileIndex: 9, amountRemaining: 145, debtDischarged: 88 },
  );
  assert.equal(player(r.state, a).active, false);
  assert.equal(player(r.state, a).debt, 0, 'discharged, not carried forward');
  assert.equal(player(r.state, a).cash, 0, 'never negative');
  assert.equal(player(r.state, b).debt, before, 'debt is discharged, never transferred to the creditor');
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 0, 'written off via bankruptcy, not settled/paid');
  assert.notEqual(r.state.phase.kind, 'obligation', 'the obligation is closed either way');
});

test('bankruptcy: releases every district the payer owns — outright or pledged — back to unowned, Level 0, no spend, unpledged', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  // Both districts must already be fully liquidated AND pledged to reach a
  // legal DECLARE_BANKRUPTCY in the first place — any unpledged district,
  // regardless of development level, would still be a legal PLEDGE_DISTRICT
  // target and block bankruptcy (confirms the strict rescue order leaves no
  // "still owns outright, unpledged" case reachable at the point of
  // bankruptcy — the design's "outright or pledged" wording is a blanket
  // rule, not a distinction this engine can actually hit both sides of).
  s = own(s, a, 1, 0, 0);
  s = pledge(s, 1, true);
  s = own(s, a, 3, 0, 0);
  s = pledge(s, 3, true);
  s = inObligation(s, a, b, 9, 50, 0, true);

  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });
  for (const tile of [1, 3]) {
    assert.equal(r.state.ownership[tile], undefined);
    assert.equal(r.state.development[tile], undefined);
    assert.equal(r.state.developmentSpend[tile], undefined);
    assert.equal(r.state.pledged[tile], false);
  }
});

test("bankruptcy: does not touch districts owned by other players, including the creditor's own origin tile", () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = own(s, b, 9, 2, 265); // owedTo's own district — the obligation's origin
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });
  assert.equal(r.state.ownership[9], b);
  assert.equal(r.state.development[9], 2);
});

// ---------------------------------------------------------------------------
// Match continuation vs. match end
// ---------------------------------------------------------------------------

test('bankruptcy: with more than one other active player, the match continues — turn advances to the next active player, no MATCH_ENDED', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });

  assert.equal(eventsOf(r.events, 'MATCH_ENDED').length, 0);
  assert.equal(r.state.phase.kind, 'turn');
  if (r.state.phase.kind === 'turn') {
    assert.notEqual(r.state.phase.activePlayer, a, 'the bankrupt player never becomes active again');
    assert.equal(player(r.state, r.state.phase.activePlayer).active, true);
  }
});

test("bankruptcy: with exactly two players, the survivor wins immediately — MATCH_ENDED fires, phase becomes 'ended', no further command is legal", () => {
  let s = started(2);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });

  const ended = eventsOf(r.events, 'MATCH_ENDED')[0]!;
  assert.equal(ended.winner, b);
  assert.deepEqual(r.state.phase, { kind: 'ended', winner: b });
  assert.equal(player(r.state, a).active, false);
  assert.equal(player(r.state, b).active, true);
  assert.equal(whoseDecision(r.state), null);
  assert.deepEqual(legalCommands(r.state, a), []);
  assert.deepEqual(legalCommands(r.state, b), []);
});

// ---------------------------------------------------------------------------
// Turn progression skips inactive players
// ---------------------------------------------------------------------------

test('turn progression: END_TURN skips an inactive (bankrupt) player and advances straight to the next active seat', () => {
  let s = started(3);
  const current = active(s);
  const currentSeat = player(s, current).seat;
  const skippedId = s.players.find((p) => p.seat === (currentSeat + 1) % 3)!.id;
  const afterSkippedId = s.players.find((p) => p.seat === (currentSeat + 2) % 3)!.id;
  s = patchPlayer(s, skippedId, { active: false });
  s = actionsStep(s);

  const r = apply(s, { type: 'END_TURN', by: current });
  assert.equal(active(r.state), afterSkippedId);
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('bankruptcy: JSON round-trip is lossless', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

test('bankruptcy: JSON round-trip is lossless for the terminal \'ended\' phase too', () => {
  let s = started(2);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = apply(s, { type: 'DECLARE_BANKRUPTCY', by: a });
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

test('bankruptcy: deterministic — identical starting states produce identical resulting hashes', () => {
  function scenario(): GameState {
    let s = started(3);
    const [a, b] = [s.players[0]!.id, s.players[1]!.id];
    s = inObligation(s, a, b, 9, 50, 0, true);
    return apply(s, { type: 'DECLARE_BANKRUPTCY', by: a }).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});
