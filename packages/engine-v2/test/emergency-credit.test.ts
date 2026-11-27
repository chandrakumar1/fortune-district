/**
 * Phase C5/C13 — Emergency Credit (docs/GAME_DESIGN_V0.2.md §25.6 step 4).
 * The final rescue action before bankruptcy (§25.6 step 5, Phase C6).
 * Strict rescue order: liquidation, then pledging, then emergency credit —
 * DRAW_EMERGENCY_CREDIT is legal only once neither of the first two remains
 * AND it hasn't already been used — which, since Phase C13, means at most
 * once per player per match, not once per crisis/obligation (see this
 * file's own "Once per match" section below, and OQ-25). No repayment
 * mechanism exists in this slice — see README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, emergencyCreditDebtFor, hashState, legalCommands } from '../src/index.ts';
import { actionsStep, active, apply, eventsOf, inObligation, moveBy, mustFail, own, patchPlayer, pledge, player, started } from './helpers.ts';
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

test('emergency credit: obligation ₡700, propertyless payer -> draws only the ₡500 cap -> ₡550 debt from the draw -> the remaining ₡200 is ALSO automatically recorded as debt (restored founding pillars, product decision, v0.2 restoration pass: no rescue option remains, so there is nothing left to wait for)', () => {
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
  const recorded = eventsOf(r.events, 'DEBT_RECORDED')[0]!;
  assert.deepEqual({ player: recorded.player, owedTo: recorded.owedTo, tileIndex: recorded.tileIndex, amount: recorded.amount }, { player: payer, owedTo, tileIndex: 9, amount: 200 });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1, 'settled via debt, not left open');
  assert.notEqual(r.state.phase.kind, 'obligation');
  assert.equal(player(r.state, payer).debt, 550 + 200, 'the 110% credit-draw debt plus the separately-recorded uncovered remainder');
  assert.equal(player(r.state, payer).cash, 0, 'the full 500 drawn was applied to the obligation, none left over');
});

// ---------------------------------------------------------------------------
// Once per crisis
// ---------------------------------------------------------------------------

test('emergency credit: at most one draw per crisis — rejected on a direct second attempt against an already-drawn crisis', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  // Directly constructed with emergencyCreditUsed already true — the real-play
  // equivalent (drawing once, then trying again) is structurally impossible
  // to observe for a propertyless payer, since the strict rescue order means
  // credit is only ever legal once liquidation/pledge are exhausted, and
  // once credit too is exhausted, closeOrContinueObligation (internal.ts)
  // immediately auto-converts the remainder to debt rather than leaving the
  // obligation open for a second attempt to be rejected against.
  s = inObligation(s, payer, owedTo, 9, 700, 0, true);
  const code = mustFail(applyCommand(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }));
  assert.equal(code, 'EMERGENCY_CREDIT_NOT_ALLOWED');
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

// ---------------------------------------------------------------------------
// Once per match, not once per crisis (resolves OQ-25) — Phase C13.
//
// See docs/GAME_DESIGN_V0.2.md §25.6 step 4 and the OQ-1 simulation
// investigation: under the previous per-crisis reset, a single obligation
// can never exceed EMERGENCY_CREDIT_MAX_DRAWN (₡500) — the maximum possible
// single landing payment is only ₡243 (floor(65 × 3.0 × 1.25), premium
// tier, Level 3, full network bonus) — so DECLARE_BANKRUPTCY was
// mathematically unreachable via ordinary play. `PlayerState.
// emergencyCreditUsedThisMatch` closes that gap: a player may draw
// emergency credit at most once across the whole match, not once per
// crisis. The phase-local `emergencyCreditUsed` field and its existing
// legality check are otherwise completely unchanged — these tests exercise
// the new seeding path (`resolveLanding` in turn.ts), not the pre-existing
// per-crisis mechanics already covered above.
// ---------------------------------------------------------------------------

test("emergency credit: a successful draw sets the player's persistent emergencyCreditUsedThisMatch flag", () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 80);
  assert.equal(player(s, payer).emergencyCreditUsedThisMatch, false, 'sanity: starts false');
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.equal(player(r.state, payer).emergencyCreditUsedThisMatch, true);
});

test('emergency credit: a second obligation for the same player, later in the match, cannot draw emergency credit again', () => {
  let s = started();
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0); // Foundry (entry, ₡125/₡20) — the obligation source
  s = own(s, payer, 1); // payer's own unpledged district — keeps the obligation genuinely open below
  s = patchPlayer(s, payer, { cash: 0, emergencyCreditUsedThisMatch: true }); // already used earlier this match
  const r = moveBy(s, 0, 5); // real landing, through turn.ts's resolveLanding — not a direct phase construction
  assert.equal(r.state.phase.kind, 'obligation');
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer, owedTo: owner, tileIndex: 5, amountRemaining: 20, emergencyCreditUsed: true });

  const code = mustFail(applyCommand(r.state, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }));
  assert.equal(code, 'EMERGENCY_CREDIT_NOT_ALLOWED');
  // Restored founding pillars (product decision, v0.2 restoration pass): the only remaining legal step is the pledge, never bankruptcy.
  assert.deepEqual(legalCommands(r.state, payer), [{ type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 1 }]);
});

test("emergency credit: one player's usage does not affect a different player's own allowance", () => {
  let s = started();
  const [a, b, c] = s.players.map((p) => p.id);
  s = patchPlayer(s, a!, { emergencyCreditUsedThisMatch: true });
  s = inObligation(s, b!, c!, 9, 80); // b is a fresh payer — a's usage must not leak over
  assert.deepEqual(legalCommands(s, b!), [{ type: 'DRAW_EMERGENCY_CREDIT', by: b! }]);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: b! });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
  assert.equal(player(r.state, b!).emergencyCreditUsedThisMatch, true);
  assert.equal(player(r.state, a!).emergencyCreditUsedThisMatch, true, 'a is untouched by b drawing — still true from setup, not re-derived');
});

test('emergency credit: the persistent flag survives an intervening, fully-resolved obligation and a full turn cycle', () => {
  let s = started(2);
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0); // Foundry — the obligation source, reused for both crises below
  s = patchPlayer(s, payer, { cash: 0 });

  // First crisis: draws and fully settles within the same turn.
  let r = moveBy(s, 0, 5);
  assert.equal(r.state.phase.kind, 'obligation');
  r = apply(r.state, { type: 'DRAW_EMERGENCY_CREDIT', by: payer }); // 20 <= 500, fully covers it
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1, 'the first obligation is fully resolved, not left half-open');
  assert.equal(player(r.state, payer).emergencyCreditUsedThisMatch, true);
  assert.equal(r.state.phase.kind === 'turn' && r.state.phase.step.kind, 'actions');

  // End the payer's turn, then fast-forward through the other player's own
  // turn (its mechanics are irrelevant to this test) straight to its own
  // END_TURN, cycling play back to the payer.
  r = apply(r.state, { type: 'END_TURN', by: payer });
  assert.equal(r.state.phase.kind === 'turn' && r.state.phase.activePlayer, owner);
  const skipped = actionsStep(r.state, 0);
  r = apply(skipped, { type: 'END_TURN', by: owner });
  assert.equal(r.state.phase.kind === 'turn' && r.state.phase.activePlayer, payer, 'cycled back to the payer');

  // Second, separate obligation for the same payer, later in the match. The
  // persistent flag means credit is never re-offered, and — restored
  // founding pillars (product decision, v0.2 restoration pass) — a
  // propertyless payer with nothing left to offer has the shortfall
  // automatically recorded as debt in the same step, rather than the
  // obligation lingering open for a (now-impossible) second draw attempt.
  const s2 = patchPlayer(r.state, payer, { cash: 0 });
  const r2 = moveBy(s2, 0, 5);
  const recorded = eventsOf(r2.events, 'DEBT_RECORDED')[0]!;
  assert.deepEqual({ player: recorded.player, amount: recorded.amount }, { player: payer, amount: 20 }, "the second, later obligation inherits credit already marked used — not a leftover from the first obligation's own phase instance — and auto-resolves to debt immediately");
  assert.notEqual(r2.state.phase.kind, 'obligation');
  assert.equal(player(r2.state, payer).debt, 22 + 20, "22 (110% of the first crisis's ₡20 credit draw) plus this second crisis's ₡20 recorded directly — debt accumulates across both, never discharged");
});

test('emergency credit: emergencyCreditUsedThisMatch defaults to false for every player at match start', () => {
  const s = started();
  for (const p of s.players) assert.equal(p.emergencyCreditUsedThisMatch, false);
});

test('no elimination (restored founding pillars, product decision, v0.2 restoration pass): once-per-match credit already used AND every district already pledged — via a real landing (moveBy), the obligation auto-resolves to debt; the already-pledged district is untouched, not released', () => {
  let s = started();
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0); // Foundry — the obligation source
  s = own(s, payer, 1, 0, 0); // Haven — payer's own district, already pledged
  s = pledge(s, 1, true);
  s = patchPlayer(s, payer, { cash: 0, emergencyCreditUsedThisMatch: true });
  const r = moveBy(s, 0, 5);
  const recorded = eventsOf(r.events, 'DEBT_RECORDED')[0]!;
  assert.deepEqual({ player: recorded.player, amount: recorded.amount }, { player: payer, amount: 20 });
  assert.notEqual(r.state.phase.kind, 'obligation', 'auto-resolved — never left stuck with nothing legal to do');
  assert.equal(player(r.state, payer).debt, 20);
  assert.equal(r.state.ownership[1], payer, 'still owned — pledged districts are never released; there is no elimination path to release them through');
  assert.equal(r.state.pledged[1], true, 'still pledged — untouched');
});

test('emergency credit: JSON round-trip is lossless with emergencyCreditUsedThisMatch set', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 9, 80);
  const r = apply(s, { type: 'DRAW_EMERGENCY_CREDIT', by: payer });
  assert.equal(player(r.state, payer).emergencyCreditUsedThisMatch, true);
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});
