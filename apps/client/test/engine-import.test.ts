/** Scaffold check: the client's single engine import point resolves and exposes the public API (runs under node:test, no browser). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { ROUND_COUNT, STARTING_CASH, applyCommand, createInitialState, legalCommands, projectForPlayer } from '../src/engine.ts';

test('client engine import point exposes the public engine-v2 API', () => {
  assert.equal(ROUND_COUNT, 12);
  assert.equal(STARTING_CASH, 1500);
  for (const fn of [applyCommand, createInitialState, legalCommands, projectForPlayer]) assert.equal(typeof fn, 'function');
});
