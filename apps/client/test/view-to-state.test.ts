/** Unit tests for the viewToState adapter (Phase 4 Slice 2, adapter A). Rewritten for Stage 4 (engine-v2 migration) against the real v2 ClientPlayerView. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, legalCommands, projectForPlayer } from '../src/engine.ts';
import type { GameState, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView } from '../src/protocol.ts';
import { viewToState } from '../src/adapters/index.ts';

const REAL_SEED = 424_242;

/** What the server's projectForClient actually does (Stage 3): strip `rng` AND `config.seed`. Reimplemented locally so this test never imports apps/server. */
function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

function startedState(): GameState {
  const initial = createInitialState({
    matchId: 'm1',
    seed: REAL_SEED,
    players: [
      { id: 'p1', displayName: 'Maya' },
      { id: 'p2', displayName: 'Ravi' },
    ],
  });
  const result = applyCommand(initial, { type: 'START_MATCH', by: 'host' });
  assert.ok(result.ok, 'START_MATCH must be accepted for this fixture');
  return result.ok ? result.state : initial;
}

test('viewToState: normal projection produces a GameState-shaped object usable by legalCommands', () => {
  const state = startedState();
  const viewer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const view = toClientView(projectForPlayer(state, viewer));

  const result = viewToState(view);

  assert.equal(result.viewer, viewer);
  assert.equal(result.state.matchId, view.state.matchId);
  assert.deepEqual(result.state.round, view.state.round);
  assert.deepEqual(result.state.players, view.state.players);
  assert.deepEqual(result.state.board, view.state.board);
  assert.deepEqual(result.state.ownership, view.state.ownership);
  assert.deepEqual(result.state.pendingTrades, view.state.pendingTrades);
  assert.deepEqual(result.state.eventLog, view.state.eventLog);
  // Structurally usable by an engine helper requiring a full GameState.
  assert.doesNotThrow(() => legalCommands(result.state, viewer));
});

test('viewToState: never exposes the real seed, and marks both rng and config.seed as fabricated', () => {
  const state = startedState();
  const view = toClientView(projectForPlayer(state, 'p1'));

  assert.ok(!('seed' in view.state.config), 'the fixture itself must not carry the seed (sanity check on toClientView)');
  assert.ok(!('rng' in view.state), 'the fixture itself must not carry rng (sanity check on toClientView)');

  const result = viewToState(view);
  assert.equal(result.state.config.seed, 0, 'the placeholder seed is used');
  assert.notEqual(result.state.config.seed, REAL_SEED);
  assert.deepEqual(result.state.rng, { seed: 0, counter: 0 }, 'the placeholder rng is used');
  assert.ok(result.fabricated.includes('rng'));
  assert.ok(result.fabricated.includes('config.seed'));
  assert.ok(!JSON.stringify(result).includes(String(REAL_SEED)), 'the real seed value never appears anywhere in the output');
});

test('viewToState: S18b — an auction phase keeps the real, public bids map unchanged (nothing fabricated) and drops myBid', () => {
  const state = startedState();
  const base = toClientView(projectForPlayer(state, 'p1'));
  const withBids: ClientPlayerView = {
    ...base,
    state: {
      ...base.state,
      phase: { kind: 'auction', tileIndex: 3, eligible: ['p1', 'p2'], minimumBid: 50, bids: { p1: 75, p2: 90 }, passed: [], queue: [], returnTo: { kind: 'resumeActions', player: 'p1', developmentsThisTurn: 0 }, myBid: 75 },
    },
  };

  const result = viewToState(withBids);
  assert.ok(result.state.phase.kind === 'auction');
  if (result.state.phase.kind === 'auction') {
    assert.deepEqual(result.state.phase.bids, { p1: 75, p2: 90 }, 'every player\'s bid is public');
    assert.equal(result.state.phase.tileIndex, 3);
    assert.equal(result.state.phase.minimumBid, 50);
    assert.ok(!('myBid' in result.state.phase));
  }
  assert.deepEqual([...result.fabricated].sort(), ['config.seed', 'rng']);
});

test('viewToState: a non-auction phase is passed through unchanged', () => {
  const state = startedState();
  const view = toClientView(projectForPlayer(state, 'p1'));
  assert.equal(view.state.phase.kind, 'turn');

  const result = viewToState(view);
  assert.equal(result.state.phase.kind, 'turn');
  assert.deepEqual([...result.fabricated].sort(), ['config.seed', 'rng']);
});

test('viewToState: does not mutate its input', () => {
  const state = startedState();
  const view = toClientView(projectForPlayer(state, 'p1'));
  const before = JSON.parse(JSON.stringify(view)) as unknown;

  const frozen = deepFreeze(structuredClone(view));
  assert.doesNotThrow(() => viewToState(frozen), 'must not attempt to write through a frozen input');
  assert.deepEqual(JSON.parse(JSON.stringify(frozen)), before, 'the (frozen) input is byte-for-byte unchanged after the call');
});

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}
