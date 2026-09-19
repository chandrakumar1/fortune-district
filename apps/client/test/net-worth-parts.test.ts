/** Unit tests for the netWorthParts adapter (Phase 4 Slice 2, adapter C). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { STARTING_CASH, applyCommand, computeNetWorth, createInitialState } from '../src/engine.ts';
import type { GameState } from '../src/engine.ts';
import { netWorthParts } from '../src/adapters/index.ts';
import type { NetWorthSource } from '../src/adapters/index.ts';

function startedState(): GameState {
  const initial = createInitialState({
    matchId: 'm1',
    seed: 7,
    players: [
      { id: 'p1', displayName: 'Maya' },
      { id: 'p2', displayName: 'Ravi' },
    ],
  });
  const result = applyCommand(initial, { type: 'START_MATCH', by: 'host' });
  assert.ok(result.ok);
  return result.ok ? result.state : initial;
}

test('netWorthParts: at match start (no properties, no debt), total equals starting cash and matches computeNetWorth', () => {
  const state = startedState();
  const p1 = state.players[0]!.id;
  const parts = netWorthParts(state, p1);

  assert.equal(parts.cash, STARTING_CASH);
  assert.equal(parts.propertyPrices, 0);
  assert.equal(parts.upgradeCosts, 0);
  assert.equal(parts.debt, 0);
  assert.equal(parts.creditLine, 0);
  assert.equal(parts.total, STARTING_CASH);
  assert.equal(parts.total, computeNetWorth(state, p1));
});

test('netWorthParts: reflects the authoritative formula exactly — cash + prices paid + upgrades paid − debt − credit line', () => {
  const source: NetWorthSource = {
    ownership: { 1: 'p1', 5: 'p1', 9: 'p2' },
    pricePaid: { 1: 200, 5: 140, 9: 999 },
    upgradeSpend: { 1: 60, 5: 0, 9: 999 },
    players: [
      { id: 'p1', cash: 300, debt: 50, creditLine: 20 },
      { id: 'p2', cash: 1000, debt: 0, creditLine: 0 },
    ],
  };

  const parts = netWorthParts(source, 'p1');
  assert.equal(parts.cash, 300);
  assert.equal(parts.propertyPrices, 200 + 140);
  assert.equal(parts.upgradeCosts, 60);
  assert.equal(parts.debt, 50, 'ordinary debt is represented on its own');
  assert.equal(parts.creditLine, 20, 'the credit line is represented on its own, distinct from ordinary debt');
  const expectedTotal = 300 + (200 + 140) + 60 - 50 - 20;
  assert.equal(parts.total, expectedTotal);
  // p1's parts must not be polluted by p2's tiles.
  assert.ok(parts.propertyPrices !== 200 + 140 + 999);
});

test('netWorthParts: total matches computeNetWorth exactly for a synthetic multi-property, in-debt state', () => {
  const source: NetWorthSource = {
    ownership: { 2: 'p1', 3: 'p1' },
    pricePaid: { 2: 180, 3: 220 },
    upgradeSpend: { 2: 90, 3: 0 },
    players: [{ id: 'p1', cash: 40, debt: 100, creditLine: 60 }],
  };
  const parts = netWorthParts(source, 'p1');
  // computeNetWorth requires a full GameState; reproduce its formula's inputs directly (packages/engine/src/internal.ts netWorthOf) to compare.
  const manual = source.players[0]!.cash - source.players[0]!.debt - source.players[0]!.creditLine + 180 + 220 + 90;
  assert.equal(parts.total, manual);
});

test('netWorthParts: unknown player throws (matches netWorthOf behaviour)', () => {
  const source: NetWorthSource = { ownership: {}, pricePaid: {}, upgradeSpend: {}, players: [] };
  assert.throws(() => netWorthParts(source, 'nobody'));
});

test('netWorthParts: does not mutate its input', () => {
  const source: NetWorthSource = {
    ownership: { 1: 'p1' },
    pricePaid: { 1: 200 },
    upgradeSpend: { 1: 0 },
    players: [{ id: 'p1', cash: 300, debt: 0, creditLine: 0 }],
  };
  const before = JSON.parse(JSON.stringify(source)) as unknown;
  netWorthParts(source, 'p1');
  assert.deepEqual(JSON.parse(JSON.stringify(source)), before);
});
