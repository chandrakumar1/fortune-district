/** Unit tests for the eventsSince adapter (Phase 4 Slice 2, adapter B). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { GameEvent } from '../src/engine.ts';
import { eventsSince } from '../src/adapters/index.ts';

function ev(seq: number): GameEvent {
  return { seq, round: 1, type: 'TURN_ENDED', player: 'p1' };
}

test('eventsSince: normal range returns only events after the given seq, in order', () => {
  const events = [ev(0), ev(1), ev(2), ev(3), ev(4)];
  const result = eventsSince(events, 1);
  assert.deepEqual(result.map((e) => e.seq), [2, 3, 4]);
});

test('eventsSince: empty history returns an empty array, for any cursor', () => {
  assert.deepEqual(eventsSince([], -1), []);
  assert.deepEqual(eventsSince([], 0), []);
  assert.deepEqual(eventsSince([], 100), []);
});

test('eventsSince: default cursor (omitted) returns the whole history, since real seq starts at 0', () => {
  const events = [ev(0), ev(1), ev(2)];
  assert.deepEqual(eventsSince(events).map((e) => e.seq), [0, 1, 2]);
});

test('eventsSince: cursor at or beyond the newest event returns nothing', () => {
  const events = [ev(0), ev(1), ev(2)];
  assert.deepEqual(eventsSince(events, 2), []);
  assert.deepEqual(eventsSince(events, 99), []);
});

test('eventsSince: does not mutate its input array or elements', () => {
  const events = Object.freeze([ev(0), ev(1), ev(2)]);
  const before = JSON.parse(JSON.stringify(events)) as unknown;
  assert.doesNotThrow(() => eventsSince(events, 0));
  assert.deepEqual(JSON.parse(JSON.stringify(events)), before);
});
