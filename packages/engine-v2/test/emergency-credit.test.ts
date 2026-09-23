/**
 * Phase C5 — Emergency Credit (docs/GAME_DESIGN_V0.2.md §25.6 step 4). The
 * final rescue action before the (not yet implemented) bankruptcy step.
 * Strict rescue order: liquidation, then pledging, then emergency credit —
 * DRAW_EMERGENCY_CREDIT is legal only once neither of the first two remains,
 * and at most once per obligation/crisis. No repayment mechanism exists in
 * this slice — see README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, emergencyCreditDebtFor, hashState, legalCommands } from '../src/index.ts';
import { apply, eventsOf, inObligation, mustFail, own, patchPlayer, pledge, player, started } from './helpers.ts';
import type { GameState, PlayerId } from '../src/index.ts';

function otherOf(s: GameState, id: PlayerId): PlayerId {
  return s.players.find((p) => p.id !== id)!.id;
}

// ---------------------------------------------------------------------------
// The debt formula itself (§25.6: 110% of whatever was actually drawn)
// ---------------------------------------------------------------------------

test('emergencyCreditDebtFor: exactly 110% (floored) of the amount drawn, proportional — not a flat 550', () => {
  assert.equal(emergencyCreditDebtFor(80), 88);
  assert.equal(emergencyCreditDebtFor(200), 220);
  assert.equal(emergencyCreditDebtFor(500), 550);
});

// ---------------------------------------------------------------------------
// Draw amounts / debt incurred, per the locked examples
// ---------------------------------------------------------------------------

test('emergency credit: obligation ₡80 -> draws ₡80 -> ₡88 debt -> obligation settles', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 80); // propertyless payer: no liquidation/pledge options
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });

  const drawn = eventsOf(r.events, 'EMERGENCY_CREDIT_DRAWN')[0]!;
  assert.deepEqual(
    { player: drawn.player, amountDrawn: drawn.amountDrawn, debtIncurred: drawn.debtIncurred, appliedToObligation: drawn.appliedToObligation },
    { player: payer, amountDrawn: 80, debtIncurred: 88, appliedToObligation: 80 },
  );
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
  assert.equal(player(r.state, payer).debt, 88);
  assert.equal(player(r.state, payer).cash, 0);
  assert.equal(player(r.state, owedTo).cash, 1500 + 80);
});

test('emergency credit: obligation ₡200 -> draws ₡200 -> ₡220 debt -> obligation settles', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 200);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  const drawn = eventsOf(r.events, 'EMERGENCY_CREDIT_DRAWN')[0]!;
  assert.deepEqual({ amountDrawn: drawn.amountDrawn, debtIncurred: drawn.debtIncurred }, { amountDrawn: 200, debtIncurred: 220 });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
});

test('emergency credit: obligation ₡500 -> draws ₡500 -> ₡550 debt -> obligation settles', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 500);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  const drawn = eventsOf(r.events, 'EMERGENCY_CREDIT_DRAWN')[0]!;
  assert.deepEqual({ amountDrawn: drawn.amountDrawn, debtIncurred: drawn.debtIncurred }, { amountDrawn: 500, debtIncurred: 550 });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
});

test('emergency credit: obligation ₡700 -> draws only the ₡500 cap -> ₡550 debt -> ₡200 obligation remains open', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 700);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  const drawn = eventsOf(r.events, 'EMERGENCY_CREDIT_DRAWN')[0]!;
  assert.deepEqual(
    { amountDrawn: drawn.amountDrawn, debtIncurred: drawn.debtIncurred, appliedToObligation: drawn.appliedToObligation },
    { amountDrawn: 500, debtIncurred: 550, appliedToObligation: 500 },
  );
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 0);
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer, owedTo, tileIndex: 9, amountRemaining: 200, emergencyCreditUsed: true });
  assert.equal(player(r.state, payer).debt, 550);
  assert.equal(player(r.state, payer).cash, 0, 'the full 500 drawn was applied to the obligation, none left over');
});

// ---------------------------------------------------------------------------
// Once per crisis
// ---------------------------------------------------------------------------

test('emergency credit: at most one draw per crisis — a second attempt after an insufficient draw is rejected', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 700);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  const code = mustFail(applyCommand(r.state, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }));
  assert.equal(code, 'EMERGENCY_CREDIT_NOT_ALLOWED');
  // Phase C6: bankruptcy is the next (and now only) rescue step once credit is exhausted.
  assert.deepEqual(legalCommands(r.state, payer), [{ type: 'DECLARE_BANKRUPTCY', by: payer }]);
});

test('emergency credit: pre-existing debt from an earlier crisis does not prevent a draw in a fresh crisis', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = patchPlayer(s, payer, { debt: 300 }); // carried over from a prior, already-resolved crisis
  s = inObligation(s, payer, owedTo, 9, 80); // emergencyCreditUsed defaults to false — a fresh crisis
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.equal(player(r.state, payer).debt, 300 + 88, 'debt accumulates across crises, draw is not blocked by pre-existing debt');
});

// ---------------------------------------------------------------------------
// Strict rescue order: liquidation and pledge must be exhausted first
// ---------------------------------------------------------------------------

test('emergency credit: blocked while any liquidation option remains', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 1, 90); // developed — a liquidation option exists
  s = inObligation(s, payer, owedTo, 9, 80);
  const code = mustFail(applyCommand(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }));
  assert.equal(code, 'EMERGENCY_CREDIT_NOT_ALLOWED');
  assert.equal(legalCommands(s, payer).some((c) => c.type === 'DRAW_EMERGENCY_CREDIT'), false);
});

test('emergency credit: blocked while any pledge option remains, even with no liquidation left', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5); // undeveloped (nothing to liquidate) but unpledged (can be pledged)
  s = inObligation(s, payer, owedTo, 9, 80);
  const code = mustFail(applyCommand(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }));
  assert.equal(code, 'EMERGENCY_CREDIT_NOT_ALLOWED');
  assert.equal(legalCommands(s, payer).some((c) => c.type === 'DRAW_EMERGENCY_CREDIT'), false);
});

test('emergency credit: becomes legal once every owned district is either at Level 0 or already pledged (both rescue steps exhausted)', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 0); // owned, undeveloped, but...
  s = pledge(s, 5, true); // ...already pledged, so PLEDGE_DISTRICT is not offered for it either
  s = inObligation(s, payer, owedTo, 9, 80);
  assert.deepEqual(legalCommands(s, payer), [{ type: 'DRAW_EMERGENCY_CREDIT', by: payer }]);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
});

test('emergency credit: a propertyless payer has it available immediately (nothing to liquidate or pledge in the first place)', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 80);
  assert.deepEqual(legalCommands(s, payer), [{ type: 'DRAW_EMERGENCY_CREDIT', by: payer }]);
});

// ---------------------------------------------------------------------------
// Rejections
// ---------------------------------------------------------------------------

test('emergency credit: rejected when issued by anyone other than the payer', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  const bystander = s.players.find((p) => p.id !== payer && p.id !== owedTo)?.id ?? owedTo;
  s = inObligation(s, payer, owedTo, 9, 80);
  const code = mustFail(applyCommand(s, { type: 'DRAW_EMERGENCY_CREDIT', by: bystander }));
  assert.equal(code, 'NOT_YOUR_TURN');
});

test('emergency credit: rejected outside the obligation phase', () => {
  const s = started();
  const payer = s.players[0]!.id;
  const code = mustFail(applyCommand(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }));
  assert.equal(code, 'WRONG_PHASE');
});

// ---------------------------------------------------------------------------
// Preserved invariants
// ---------------------------------------------------------------------------

test('emergency credit: cash never goes negative, even when the full 500 is drawn against a larger obligation', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 5000);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.equal(player(r.state, payer).cash, 0);
  assert.ok(player(r.state, payer).cash >= 0);
});

test('emergency credit: touches no district — ownership, development, and pledged flags are all unchanged', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 0); // owned, undeveloped, but already pledged below — no rescue-district option
  s = pledge(s, 5, true);
  s = pledge(s, 3, true); // owned by nobody — proves an unrelated pledge flag is untouched too
  s = inObligation(s, payer, owedTo, 9, 80);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.equal(r.state.ownership[5], payer);
  assert.equal(r.state.development[5], 0);
  assert.equal(r.state.pledged[5], true);
  assert.equal(r.state.pledged[3], true);
  assert.equal(r.state.ownership[3], undefined);
});

test('emergency credit: once exhausted (nothing left to liquidate or pledge, credit already drawn this crisis), bankruptcy is the only remaining step (Phase C6)', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 700); // propertyless, will need two rescue steps to notice this
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }); // draws the 500 cap, 200 remains, emergencyCreditUsed becomes true
  assert.deepEqual(legalCommands(r.state, payer), [{ type: 'DECLARE_BANKRUPTCY', by: payer }]);
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('emergency credit: JSON round-trip is lossless with non-zero debt', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 80);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.ok(player(r.state, payer).debt > 0);
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

test('emergency credit: deterministic — identical starting states produce identical resulting hashes', () => {
  function scenario(): GameState {
    let s = started();
    const payer = otherOf(s, s.players[0]!.id);
    const owedTo = otherOf(s, payer);
    s = inObligation(s, payer, owedTo, 9, 700);
    return apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});
