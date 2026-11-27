/**
 * Phase C2 — Obligation Foundation: Liquidation Only (docs/GAME_DESIGN_V0.2.md
 * §25.6 step 2). Only development liquidation is implemented; pledging,
 * emergency credit, and bankruptcy (§25.6 steps 3–5) do not exist yet.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState, legalCommands, liquidationRefundFor, whoseDecision } from '../src/index.ts';
import { apply, eventsOf, inObligation, mustFail, own, pledge, started } from './helpers.ts';

function setup() {
  const s = started();
  const [payer, owedTo] = s.players.map((p) => p.id);
  return { s, payer: payer!, owedTo: owedTo! };
}

// ---------------------------------------------------------------------------
// The refund formula itself (§25.6: ~50%, DEVELOPMENT_LIQUIDATION_REFUND_RATIO)
// ---------------------------------------------------------------------------

test('liquidationRefundFor: exactly 50% (floored) of the original cost of the level being removed', () => {
  assert.equal(liquidationRefundFor(0), 45); // floor(90 / 2)  — refund for dropping to Level 0 (removing Level 1)
  assert.equal(liquidationRefundFor(1), 87); // floor(175 / 2) — refund for dropping to Level 1 (removing Level 2)
  assert.equal(liquidationRefundFor(2), 150); // floor(300 / 2) — refund for dropping to Level 2 (removing Level 3)
});

// ---------------------------------------------------------------------------
// Level transitions
// ---------------------------------------------------------------------------

test('liquidation: Level 3 -> 2 removes the top level and refunds 150', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 3, 90 + 175 + 300);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.equal(r.state.development[5], 2);
  const e = eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED')[0]!;
  assert.deepEqual({ level: e.level, refund: e.refund }, { level: 2, refund: 150 });
});

test('liquidation: Level 2 -> 1 removes the top level and refunds 87', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 2, 90 + 175);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.equal(r.state.development[5], 1);
  const e = eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED')[0]!;
  assert.deepEqual({ level: e.level, refund: e.refund }, { level: 1, refund: 87 });
});

test('liquidation: Level 1 -> 0 removes the top level and refunds 45', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 1, 90);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.equal(r.state.development[5], 0);
  const e = eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED')[0]!;
  assert.deepEqual({ level: e.level, refund: e.refund }, { level: 0, refund: 45 });
});

test('liquidation: cannot liquidate a district already at Level 0', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 0);
  assert.equal(mustFail(applyCommand(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 })), 'LIQUIDATION_NOT_ALLOWED');
  assert.ok(!legalCommands(state, payer).some((c) => c.type === 'LIQUIDATE_DEVELOPMENT' && c.tileIndex === 5));
});

// ---------------------------------------------------------------------------
// developmentSpend tracks the ORIGINAL cost removed, not the discounted refund
// ---------------------------------------------------------------------------

test('liquidation: developmentSpend decreases by the original cost of the removed level (not the refund)', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 2, 90 + 175);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.equal(r.state.developmentSpend[5], 90, 'only Level 1s cost (90) remains standing; Level 2s cost (175) was removed, not its 87 refund');
});

// ---------------------------------------------------------------------------
// Preserved invariants
// ---------------------------------------------------------------------------

test('liquidation: ownership is unchanged', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 3, 565);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.equal(r.state.ownership[5], payer);
});

test('liquidation: the district\'s pledged flag is unaffected', () => {
  const { s, payer, owedTo } = setup();
  let state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 3, 565);
  state = pledge(state, 9, true); // an unrelated district, pledged, to prove liquidation touches only its own target
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.equal(r.state.pledged[5], false, 'the liquidated district itself was never pledged and stays that way');
  assert.equal(r.state.pledged[9], true, 'an unrelated pledge is untouched');
});

test('liquidation does not consume DEVELOPMENTS_PER_TURN — a full turn\'s development allowance is still available once the obligation settles', () => {
  const { s, payer, owedTo } = setup();
  // Small obligation (10), one liquidation (refund 45) settles it with cash to spare.
  const state = own(inObligation(s, payer, owedTo, 5, 10), payer, 5, 1, 90);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('liquidation: deterministic — identical state and command produce identical resulting hashes', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 3, 565);
  const a = applyCommand(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  const b = applyCommand(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  if (!a.ok || !b.ok) throw new Error('expected both to succeed');
  assert.equal(hashState(a.state), hashState(b.state));
});

test('liquidation: state round-trips through JSON with no loss', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 3, 565);
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

// ---------------------------------------------------------------------------
// Obligation resolution: settles exactly, or stays open when still short
// ---------------------------------------------------------------------------

test('obligation: settles exactly once liquidation covers it — OBLIGATION_SETTLED fires and the turn resumes normally', () => {
  const { s, payer, owedTo } = setup();
  // 87 (2->1) + 45 (1->0) = 132 exactly.
  let state = own(inObligation(s, payer, owedTo, 5, 132), payer, 5, 2, 90 + 175);
  let r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer, owedTo, tileIndex: 5, amountRemaining: 45, emergencyCreditUsed: false }, 'still short after the first liquidation');
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 0);

  r = apply(r.state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
  const settled = eventsOf(r.events, 'OBLIGATION_SETTLED')[0]!;
  assert.deepEqual({ payer: settled.payer, owedTo: settled.owedTo, tileIndex: settled.tileIndex }, { payer, owedTo, tileIndex: 5 });
});

test('obligation: remains open (unresolved/rescue-required) when liquidation is insufficient — the amount owed shrinks but the phase does not advance', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 200), payer, 5, 1, 90); // only one level to liquidate here: refund 45
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer, owedTo, tileIndex: 5, amountRemaining: 155, emergencyCreditUsed: false });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 0);
  // Nothing left to liquidate on tile 5 (now Level 0), but the player still
  // owns it unpledged — Phase C3 offers PLEDGE_DISTRICT as the next rescue
  // step. Under Phase C5's strict rescue order, pledge is offered exactly
  // because liquidation is now exhausted (not simultaneously with it).
  assert.deepEqual(legalCommands(r.state, payer), [{ type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 5 }]);
  assert.equal(whoseDecision(r.state), payer, 'the payer still "owns" the (currently unresolvable) decision');
});

test('obligation: a propertyless payer — no liquidation, no pledge — still has emergency credit available (Phase C5); it is not the dead end it was before credit existed', () => {
  const { s, payer, owedTo } = setup();
  // The payer owns nothing at all in this scenario.
  const state = inObligation(s, payer, owedTo, 9, 200);
  assert.deepEqual(legalCommands(state, payer), [{ type: 'DRAW_EMERGENCY_CREDIT', by: payer }]);
  assert.equal(whoseDecision(state), payer);
});

test('obligation: no legal command remains once liquidation, pledging, AND this crisis\'s emergency credit are all exhausted — restored founding pillars (product decision, v0.2 restoration pass) mean there is no further step to offer; in real play this exact shape never persists, since closeOrContinueObligation (internal.ts) auto-converts the remainder to debt the instant it arises', () => {
  const { s, payer, owedTo } = setup();
  // Owns nothing (no liquidation/pledge options) and has already drawn
  // emergency credit once for this same crisis.
  const state = inObligation(s, payer, owedTo, 9, 200, 0, true);
  assert.deepEqual(legalCommands(state, payer), []);
  assert.equal(whoseDecision(state), payer, 'the payer still "owns" this directly-constructed state, even with nothing legal left in it');
});

test('obligation: a refund that overshoots the remaining amount pays it off exactly and the excess becomes ordinary free cash', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 10), payer, 5, 1, 90); // refund 45, only 10 owed
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  const e = eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED')[0]!;
  assert.deepEqual({ refund: e.refund, appliedToObligation: e.appliedToObligation }, { refund: 45, appliedToObligation: 10 });
  assert.equal(r.state.players.find((p) => p.id === payer)!.cash, 35, 'the 35 excess becomes free cash');
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
});

test('obligation: the player may choose a different district than the one that created the obligation', () => {
  const { s, payer, owedTo } = setup();
  let state = own(inObligation(s, payer, owedTo, 9, 45), payer, 9, 0); // the origin tile (9) has nothing to liquidate
  state = own(state, payer, 5, 1, 90); // but tile 5, also owned by the payer, does
  const r = apply(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 });
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
});

// ---------------------------------------------------------------------------
// Rejections
// ---------------------------------------------------------------------------

test('LIQUIDATE_DEVELOPMENT is only legal during an obligation, not during a normal turn', () => {
  const { s, payer } = setup();
  const state = own(s, payer, 5, 2, 265);
  assert.equal(mustFail(applyCommand(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 })), 'WRONG_PHASE');
});

test('while an obligation is open, ordinary turn commands are rejected, not silently allowed to skip the rescue', () => {
  const { s, payer, owedTo } = setup();
  const state = inObligation(s, payer, owedTo, 5, 500);
  assert.equal(mustFail(applyCommand(state, { type: 'END_TURN', by: payer })), 'WRONG_PHASE');
  assert.equal(mustFail(applyCommand(state, { type: 'ADVANCE', by: payer })), 'WRONG_PHASE');
});

test('only the payer may resolve their own obligation', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), payer, 5, 2, 265);
  assert.equal(mustFail(applyCommand(state, { type: 'LIQUIDATE_DEVELOPMENT', by: owedTo, tileIndex: 5 })), 'NOT_YOUR_TURN');
});

test('cannot liquidate a district the payer does not own', () => {
  const { s, payer, owedTo } = setup();
  const state = own(inObligation(s, payer, owedTo, 5, 500), owedTo, 5, 2, 265); // owned by owedTo, not payer
  assert.equal(mustFail(applyCommand(state, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 })), 'LIQUIDATION_NOT_ALLOWED');
});
