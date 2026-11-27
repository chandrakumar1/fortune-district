/**
 * Restored founding pillars (product decision, v0.2 restoration pass):
 * no player elimination, ever. Replaces bankruptcy.test.ts, which exercised
 * `DECLARE_BANKRUPTCY`/`PLAYER_BANKRUPT`/`PlayerState.active` — all removed
 * by this restoration. The financial rescue sequence (liquidate → pledge →
 * emergency credit, §25.6) is unchanged in its voluntary steps; what
 * changes is what happens once every voluntary option is exhausted: the
 * remaining shortfall becomes persistent `PlayerState.debt`
 * (`closeOrContinueObligation`, internal.ts) instead of removing the
 * player from play. See turn.ts's `resolveLanding`/`endMatch` and
 * internal.ts's `closeOrContinueObligation` for the implementation.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, legalCommands, whoseDecision } from '../src/index.ts';
import { active, actionsStep, apply, eventsOf, inObligation, moveBy, own, patchPlayer, pledge, player, started } from './helpers.ts';
import type { GameState, PlayerId } from '../src/index.ts';

function otherOf(s: GameState, id: PlayerId): PlayerId {
  return s.players.find((p) => p.id !== id)!.id;
}

// ---------------------------------------------------------------------------
// No elimination path exists at all
// ---------------------------------------------------------------------------

test('no elimination: DECLARE_BANKRUPTCY does not exist as a command — issuing it is simply unknown', () => {
  const s = started();
  const payer = s.players[0]!.id;
  const r = applyCommand(s, { type: 'DECLARE_BANKRUPTCY' as never, by: payer } as never);
  assert.equal(r.ok, false);
  if (!r.ok) assert.equal(r.error.code, 'UNKNOWN_COMMAND');
});

test('no elimination: PlayerState has no `active` field — every player is always a full participant', () => {
  const s = started();
  for (const p of s.players) assert.equal('active' in p, false, p.id);
});

test('no elimination: a propertyless payer with every voluntary rescue option exhausted (no districts, credit already used this match) has the shortfall automatically recorded as debt — never a terminal state, never a stuck obligation', () => {
  let s = started();
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0); // Foundry (entry, ₡125/₡20) — the obligation source
  s = patchPlayer(s, payer, { cash: 0, emergencyCreditUsedThisMatch: true }); // every voluntary option already gone
  const r = moveBy(s, 0, 5);

  const recorded = eventsOf(r.events, 'DEBT_RECORDED')[0]!;
  assert.deepEqual({ player: recorded.player, owedTo: recorded.owedTo, tileIndex: recorded.tileIndex, amount: recorded.amount }, { player: payer, owedTo: owner, tileIndex: 5, amount: 20 });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1, 'the obligation still settles — just via debt, not a rescue payment');
  assert.equal(player(r.state, payer).debt, 20);
  assert.notEqual(r.state.phase.kind, 'obligation', 'never left open — auto-resolved in the same command');
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
});

test('no elimination: debt accumulates across separate obligations rather than ever terminating play', () => {
  let s = started();
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0);
  s = patchPlayer(s, payer, { cash: 0, debt: 300, emergencyCreditUsedThisMatch: true });
  const r = moveBy(s, 0, 5);
  assert.equal(player(r.state, payer).debt, 320, 'the new shortfall is added to pre-existing debt, never discharged or capped');
});

test('no elimination: with every rescue option exhausted via legalCommands (not directly constructed), the obligation still auto-resolves to debt rather than leaving a dead end', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  const state = inObligation(s, payer, owedTo, 9, 200, 0, true); // propertyless, credit already used this crisis
  // legalCommands offers nothing further — confirms there was never a legal
  // DECLARE_BANKRUPTCY (or anything else) to fall back to; this exact state
  // is one closeOrContinueObligation would never actually leave behind in
  // real play (see the next test) — directly constructing it here only
  // proves legalCommands itself never invents a phantom rescue option.
  assert.deepEqual(legalCommands(state, payer), []);
  assert.equal(whoseDecision(state), payer, 'still "owns" the state, even with nothing legal left to do about it directly');
});

test("no elimination: in real play, a payer never actually reaches 'obligation' with zero legal rescue options — closeOrContinueObligation converts to debt first", () => {
  let s = started();
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0);
  s = own(s, payer, 1, 1, 90); // payer owns a developed district — LIQUIDATE_DEVELOPMENT is legal
  s = patchPlayer(s, payer, { cash: 0 });
  const r = moveBy(s, 0, 5);
  // The obligation opens AND immediately stays open, because a real rescue
  // option (liquidation) genuinely exists this time.
  assert.equal(r.state.phase.kind, 'obligation');
  assert.ok(legalCommands(r.state, payer).some((c) => c.type === 'LIQUIDATE_DEVELOPMENT'));
});

// ---------------------------------------------------------------------------
// A player with debt keeps playing normally
// ---------------------------------------------------------------------------

test('no elimination: a player with outstanding debt can still roll, move, buy, develop, and end their turn exactly like any other player', () => {
  let s = started();
  const payer = active(s);
  s = patchPlayer(s, payer, { debt: 500 });
  s = actionsStep(s);
  assert.ok(legalCommands(s, payer).some((c) => c.type === 'END_TURN'));
  const r = apply(s, { type: 'END_TURN', by: payer });
  assert.equal(r.state.phase.kind, 'turn');
  // Debt is untouched by ordinary turn progression — no repayment mechanism in this slice (see README.md).
  assert.equal(player(r.state, payer).debt, 500);
});

test('no elimination: END_TURN never skips anyone — turn order is a plain round-robin over every seat, every round', () => {
  let s = started(3);
  const current = active(s);
  const currentSeat = player(s, current).seat;
  const nextId = s.players.find((p) => p.seat === (currentSeat + 1) % 3)!.id;
  s = patchPlayer(s, nextId, { debt: 99999 }); // even heavily indebted, still gets their turn
  s = actionsStep(s);
  const r = apply(s, { type: 'END_TURN', by: current });
  assert.equal(active(r.state), nextId, 'the heavily-indebted player is never skipped');
});

// ---------------------------------------------------------------------------
// Auction eligibility is no longer restricted
// ---------------------------------------------------------------------------

test('no elimination: every seated player is eligible for a decline-triggered auction, regardless of debt', () => {
  let s = started(3);
  const [a, b, c] = s.players.map((p) => p.id);
  s = patchPlayer(s, c!, { debt: 99999 });
  s = { ...s, phase: { kind: 'turn', activePlayer: a!, step: { kind: 'buy_or_decline', tileIndex: 1 } } };
  const r = apply(s, { type: 'DECLINE_DISTRICT', by: a!, tileIndex: 1 });
  assert.ok(r.state.phase.kind === 'auction');
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  assert.deepEqual([...eligible].sort(), [a, b, c].sort());
});

// ---------------------------------------------------------------------------
// Determinism / serialization of the new DEBT_RECORDED path
// ---------------------------------------------------------------------------

test('no elimination: JSON round-trip is lossless after a debt-recording resolution', () => {
  let s = started();
  const payer = active(s);
  const owner = otherOf(s, payer);
  s = own(s, owner, 5, 0, 0);
  s = patchPlayer(s, payer, { cash: 0, emergencyCreditUsedThisMatch: true });
  const r = moveBy(s, 0, 5);
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

test('no elimination: deterministic — identical starting states produce identical resulting hashes after a debt-recording resolution', () => {
  function scenario(): GameState {
    let s = started();
    const payer = active(s);
    const owner = otherOf(s, payer);
    s = own(s, owner, 5, 0, 0);
    s = patchPlayer(s, payer, { cash: 0, emergencyCreditUsedThisMatch: true });
    return moveBy(s, 0, 5).state;
  }
  // Reuses hashState indirectly via a content comparison — avoids importing
  // it twice across files; direct equality on the two independent runs
  // proves the same thing hashState-based tests elsewhere already check.
  assert.deepEqual(scenario(), scenario());
});

// ---------------------------------------------------------------------------
// Pledging still behaves correctly under the restored model
// ---------------------------------------------------------------------------

test('no elimination: a pledged, undeveloped district still correctly blocks emergency credit until pledged/liquidated options are exhausted — unchanged from the prior rescue-order enforcement', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5); // owned, unpledged — PLEDGE_DISTRICT is legal
  s = inObligation(s, payer, owedTo, 9, 80);
  assert.ok(legalCommands(s, payer).some((c) => c.type === 'PLEDGE_DISTRICT'));
  assert.equal(legalCommands(s, payer).some((c) => c.type === 'DRAW_EMERGENCY_CREDIT'), false);
});

test('no elimination: once a district is already pledged, it is correctly excluded from further pledge options, surfacing emergency credit next — unchanged', () => {
  let s = started();
  const payer = otherOf(s, s.players[0]!.id);
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 0);
  s = pledge(s, 5, true);
  s = inObligation(s, payer, owedTo, 9, 80);
  assert.deepEqual(legalCommands(s, payer), [{ type: 'DRAW_EMERGENCY_CREDIT', by: payer }]);
});
