/** 2d6 movement, wraparound, and determinism. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, legalCommands } from '../src/index.ts';
import { active, apply, eventsOf, moveBy, mustFail, player, started, withDice } from './helpers.ts';

test('movement: the player moves forward by exactly the sum of the two dice', () => {
  const s = withDice(started(), [2, 5]);
  const id = active(s);
  const r = apply(s, { type: 'ADVANCE', by: id });
  assert.equal(player(r.state, id).position, 7);
  const mv = eventsOf(r.events, 'PLAYER_MOVED')[0]!;
  assert.deepEqual({ from: mv.from, to: mv.to, steps: mv.steps, dice: mv.dice }, { from: 0, to: 7, steps: 7, dice: [2, 5] });

  for (const dice of [[1, 1], [6, 6], [3, 4], [4, 3]] as const) {
    const t = apply(withDice(started(), dice), { type: 'ADVANCE', by: id });
    assert.equal(player(t.state, id).position, dice[0] + dice[1]);
  }
});

test('movement: 24-tile wraparound — landing past tile 23 wraps to the start of the loop', () => {
  const before = started();
  const id = active(before);
  const { state, events } = moveBy(before, 20, 6); // 20 + 6 = 26 -> wraps to 2
  assert.equal(player(state, id).position, 2);
  const mv = eventsOf(events, 'PLAYER_MOVED')[0]!;
  assert.deepEqual({ from: mv.from, to: mv.to, steps: mv.steps }, { from: 20, to: 2, steps: 6 });
});

test('movement: ADVANCE is rejected out of turn or out of step; the only legal move is the sum', () => {
  const s = withDice(started(), [3, 4]);
  const id = active(s);
  const other = s.players.find((p) => p.id !== id)!.id;
  assert.equal(mustFail(applyCommand(s, { type: 'ADVANCE', by: other })), 'NOT_YOUR_TURN');
  assert.deepEqual(legalCommands(s, id), [{ type: 'ADVANCE', by: id }]);
  const moved = apply(s, { type: 'ADVANCE', by: id }).state;
  assert.equal(mustFail(applyCommand(moved, { type: 'ADVANCE', by: id })), 'WRONG_PHASE');
});

test('determinism: identical seed and commands reproduce identical dice, positions and event log', () => {
  const a = started(3, 777);
  const b = started(3, 777);
  assert.deepEqual(a, b, 'same seed produces byte-for-byte identical initial state after START_MATCH');

  const ra = apply(a, { type: 'ADVANCE', by: active(a) });
  const rb = apply(b, { type: 'ADVANCE', by: active(b) });
  assert.deepEqual(ra.state, rb.state);
  assert.deepEqual(ra.events, rb.events);
});

test('determinism: a different seed produces a different dice sequence (sanity — not a tautology)', () => {
  const a = createInitialState({ matchId: 'x', seed: 1, players: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }] });
  const b = createInitialState({ matchId: 'x', seed: 2, players: [{ id: 'a', displayName: 'A' }, { id: 'b', displayName: 'B' }] });
  const ra = apply(a, { type: 'START_MATCH', by: 'host' });
  const rb = apply(b, { type: 'START_MATCH', by: 'host' });
  const diceA = eventsOf(ra.events, 'DICE_ROLLED')[0]!.dice;
  const diceB = eventsOf(rb.events, 'DICE_ROLLED')[0]!.dice;
  assert.notDeepEqual({ seatOrder: ra.state.players.map((p) => p.id), dice: diceA }, { seatOrder: rb.state.players.map((p) => p.id), dice: diceB });
});
