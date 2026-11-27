/**
 * S9c: bot seats are always labelled. Presence carries `bot: true` for a server-played seat; the client passes it
 * through unchanged and shows a "BOT" marker wherever a player list names that seat (lobby roster, players panel,
 * final results). Source-level for the React part (no DOM under node:test), like the other UI guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';
import type { Envelope } from '../src/protocol.ts';

test('S9c: the presence bot flag reaches SessionDisplay unchanged (and humans carry none)', () => {
  const envelope: Envelope = {
    playerView: null,
    presence: { phase: 'playing', creator: 'p1', players: { p1: { displayName: 'Maya', connected: true, ready: true }, p2: { displayName: 'Bot 1', connected: true, ready: true, bot: true } } },
    deadline: null,
  };
  const d = deriveSessionDisplay({ connectionState: 'connected', playerId: 'p1', envelope, lastRejected: null });
  assert.equal(d.players?.['p2']?.bot, true);
  assert.equal(d.players?.['p1']?.bot, undefined);
});

test('S9c: every player list labels a bot seat with the BOT marker', () => {
  const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
  assert.match(app, /\{p\.bot && <BotMarker \/>\}/, 'lobby roster');
  assert.match(app, /isBot=\{players\[id\]\?\.bot === true\}/, 'players panel');
  assert.match(app, /isBot=\{display\.players\?\.\[entry\.player\]\?\.bot === true\}/, 'final results');
  assert.equal((app.match(/\{isBot && <BotMarker \/>\}/g) ?? []).length, 2, 'PlayerCard and ResultEntry render it');
});
