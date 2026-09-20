/** Development (docs/GAME_DESIGN_V0.2.md §25.4): sequential 0-3, one action per turn, immediate after purchase. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { DEVELOPMENTS_PER_TURN, applyCommand, legalCommands } from '../src/index.ts';
import { active, actionsStep, apply, eventsOf, moveBy, mustFail, player, started } from './helpers.ts';

function boughtHaven() {
  const landed = moveBy(started(), 0, 1).state; // tile 1: Haven, entry, price 125
  const id = active(landed);
  return { state: apply(landed, { type: 'BUY_DISTRICT', by: id, tileIndex: 1 }).state, id };
}

test('development: a district may be developed immediately after purchase, in the same turn', () => {
  const { state, id } = boughtHaven();
  assert.equal(state.phase.kind === 'turn' && state.phase.step.kind, 'actions');
  assert.ok(legalCommands(state, id).some((c) => c.type === 'DEVELOP_DISTRICT' && c.tileIndex === 1));
});

test('development: level progresses 0 -> 1 -> 2 -> 3, each costing the expected amount and raising the multiplier', () => {
  const { state: s0, id } = boughtHaven();
  const cashAfterBuy = player(s0, id).cash; // 1500 - 125

  const r1 = apply(actionsStep(s0), { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 });
  const s1 = r1.state;
  assert.equal(s1.development[1], 1);
  assert.equal(player(s1, id).cash, cashAfterBuy - 90);
  const e1 = eventsOf(r1.events, 'DISTRICT_DEVELOPED')[0]!;
  assert.deepEqual({ level: e1.level, cost: e1.cost }, { level: 1, cost: 90 });

  const s2 = apply(actionsStep(s1), { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state;
  assert.equal(s2.development[1], 2);
  assert.equal(player(s2, id).cash, cashAfterBuy - 90 - 175);

  const s3 = apply(actionsStep(s2), { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state;
  assert.equal(s3.development[1], 3);
  assert.equal(player(s3, id).cash, cashAfterBuy - 90 - 175 - 300);
  assert.equal(s3.developmentSpend[1], 90 + 175 + 300);
});

test('development: cannot exceed level 3', () => {
  const { state: s0, id } = boughtHaven();
  let s = actionsStep(s0);
  s = apply(s, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state; // 1
  s = apply(actionsStep(s), { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state; // 2
  s = apply(actionsStep(s), { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state; // 3
  assert.equal(s.development[1], 3);
  assert.equal(mustFail(applyCommand(actionsStep(s), { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 })), 'DEVELOPMENT_NOT_ALLOWED');
  assert.ok(!legalCommands(actionsStep(s), id).some((c) => c.type === 'DEVELOP_DISTRICT'), 'no longer offered once at the cap');
});

test('development: with the current DEVELOPMENTS_PER_TURN = 1 configuration, a second development the same turn is rejected', () => {
  const { state: s0, id } = boughtHaven();
  let s = actionsStep(s0);
  s = apply(s, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state;
  assert.equal(s.phase.kind === 'turn' && s.phase.step.kind === 'actions' && s.phase.step.developmentsThisTurn, 1);
  assert.equal(mustFail(applyCommand(s, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 })), 'DEVELOPMENT_NOT_ALLOWED');
  assert.deepEqual(legalCommands(s, id), [{ type: 'END_TURN', by: id }]);
});

test('development: enforcement is governed by the DEVELOPMENTS_PER_TURN constant itself, not a hardcoded count', () => {
  const { state: s0, id } = boughtHaven();

  // One development short of the configured limit: still legal, and accepting it reaches exactly the limit.
  const oneBelowLimit = actionsStep(s0, DEVELOPMENTS_PER_TURN - 1);
  assert.ok(legalCommands(oneBelowLimit, id).some((c) => c.type === 'DEVELOP_DISTRICT'));
  const afterOneMore = apply(oneBelowLimit, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 }).state;
  assert.equal(
    afterOneMore.phase.kind === 'turn' && afterOneMore.phase.step.kind === 'actions' && afterOneMore.phase.step.developmentsThisTurn,
    DEVELOPMENTS_PER_TURN,
  );

  // Already at the configured limit: rejected by applyCommand, and not offered by legalCommands.
  const atLimit = actionsStep(s0, DEVELOPMENTS_PER_TURN);
  assert.equal(mustFail(applyCommand(atLimit, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 })), 'DEVELOPMENT_NOT_ALLOWED');
  assert.ok(!legalCommands(atLimit, id).some((c) => c.type === 'DEVELOP_DISTRICT'));
});

test('development: rejected when unaffordable, and not offered in legalCommands', () => {
  const { state: s0, id } = boughtHaven();
  const cashAfterBuy = player(s0, id).cash;
  const poor = { ...actionsStep(s0), players: s0.players.map((p) => (p.id === id ? { ...p, cash: 10 } : p)) };
  assert.equal(mustFail(applyCommand(poor, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: 1 })), 'INSUFFICIENT_FUNDS');
  assert.equal(player(poor, id).cash, 10);
  assert.notEqual(cashAfterBuy, 10);
  assert.ok(!legalCommands(poor, id).some((c) => c.type === 'DEVELOP_DISTRICT'));
});
