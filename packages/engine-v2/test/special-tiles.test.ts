/** Special tiles are inert in this slice (docs/GAME_DESIGN_V0.2.md OQ-30 — effects not yet designed). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOARD } from '../src/index.ts';
import { active, eventsOf, moveBy, player, started } from './helpers.ts';

test('special tiles: every special index (0, 4, 7, 11, 15, 18) has no effect when landed on', () => {
  for (const index of [0, 4, 7, 11, 15, 18]) {
    const s = started();
    const id = active(s);
    const before = player(s, id).cash;
    const from = (index - 1 + 24) % 24; // one step short, so a single die-1 move lands exactly on it
    const r = moveBy(s, from, 1);
    assert.equal(player(r.state, id).position, index);
    assert.equal(player(r.state, id).cash, before, `${BOARD[index]!.name}: cash must be unchanged`);
    assert.deepEqual(r.state.ownership, {}, `${BOARD[index]!.name}: ownership must be unchanged`);
    assert.equal(eventsOf(r.events, 'LANDED_ON_SPECIAL').length, 1, `${BOARD[index]!.name}: emits the inert marker event`);
    assert.equal(r.state.phase.kind === 'turn' && r.state.phase.step.kind, 'actions', `${BOARD[index]!.name}: proceeds straight to the action window`);
  }
});

test('special tiles: no DISTRICT_OFFERED, DISTRICT_PURCHASED or INCOME_PAID event is ever emitted for a special tile', () => {
  const s = started();
  const r = moveBy(s, 23, 1); // -> tile 0, District Hub
  for (const type of ['DISTRICT_OFFERED', 'DISTRICT_PURCHASED', 'INCOME_PAID'] as const) {
    assert.equal(eventsOf(r.events, type).length, 0, type);
  }
});
