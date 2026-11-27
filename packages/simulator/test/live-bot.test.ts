/** S9c: one live bot decision from a STRIPPED view only (no rng, no seed) — what the server's bot seats run. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, legalCommands, projectForPlayer } from '../src/engine-v2.ts';
import type { GameState, PlayerId } from '../src/engine-v2.ts';
import { createBot, decideFromView, stateFromBotView } from '../src/v2.ts';
import type { BotView } from '../src/v2.ts';

function strip(state: GameState, viewer: PlayerId): BotView {
  const view = projectForPlayer(state, viewer);
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { viewer, state: { ...rest, config: safeConfig } };
}

function started(): GameState {
  const lobby = createInitialState({ matchId: 'live', seed: 7, players: [{ id: 'p1', displayName: 'A' }, { id: 'p2', displayName: 'B' }] });
  const r = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(r.ok);
  return r.state;
}

test('S9c live-bot: the stripped view really has no rng or seed, and the reshaped state uses placeholders, never the real ones', () => {
  const s = started();
  const view = strip(s, 'p1');
  assert.ok(!('rng' in view.state) && !('seed' in view.state.config));
  const reshaped = stateFromBotView(view);
  assert.notDeepEqual(reshaped.rng, s.rng);
  assert.notEqual(reshaped.config.seed, s.config.seed);
});

test('S9c live-bot: the active bot gets a legal command from its stripped view; a bot that owes nothing gets null', () => {
  const s = started();
  const active = s.phase.kind === 'turn' ? s.phase.activePlayer : 'p1';
  const idle = active === 'p1' ? 'p2' : 'p1';
  const cmd = decideFromView(createBot('greedy', active, 1), strip(s, active), { mayProposeTrade: true });
  assert.deepEqual(cmd, { type: 'ADVANCE', by: active });
  assert.ok(legalCommands(s, active).some((c) => JSON.stringify(c) === JSON.stringify(cmd)), 'legal in the real state');
  assert.equal(decideFromView(createBot('greedy', idle, 2), strip(s, idle), { mayProposeTrade: true }), null);
});
