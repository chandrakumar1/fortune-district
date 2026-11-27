/**
 * S30 — Play again. The results screen's rematch view (who is coming, who is deciding, whose seat a bot takes), the
 * session's REMATCH_READY hand-off (the ticket never enters the snapshot), the ticket join, and the React wiring
 * (source-level, as elsewhere).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { rematchView } from '../src/adapters/rematch.ts';
import type { SessionDisplay } from '../src/adapters/sessionDisplay.ts';
import { joinRematch } from '../src/net/connect.ts';
import { ClientSession } from '../src/net/session.ts';
import type { RematchInvite } from '../src/net/session.ts';
import { createMemoryTokenStore } from '../src/net/tokenStore.ts';
import type { ClientLike, RoomLike } from '../src/net/transport.ts';

const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};

const players = {
  p1: { displayName: 'Ana', connected: true, ready: true },
  p2: { displayName: 'Ben', connected: true, ready: true },
  p3: { displayName: 'Cy', connected: false, ready: true },
  p4: { displayName: 'Bot 1', connected: true, ready: true, bot: true as const },
};
const display = (rematch: SessionDisplay['rematch'], me = 'p1') => ({ playerId: me, players, rematch }) as unknown as SessionDisplay;

test('S30 rematch view: nobody has asked — nothing open', () => {
  const v = rematchView(display(null));
  assert.equal(v.open, false);
  assert.equal(v.accepted, false);
});

test('S30 rematch view: someone else asked — who is coming, who is deciding, and a bot for whoever left', () => {
  const v = rematchView(display({ accepted: ['p2'], endsAt: 1_015_000, serverNow: 1_003_000, starting: false }));
  assert.equal(v.open, true);
  assert.equal(v.askedBy, 'Ben');
  assert.equal(v.accepted, false);
  assert.equal(v.msLeftAtReceipt, 12_000);
  assert.deepEqual(
    v.seats.map((s) => [s.name, s.status, s.note]),
    [
      ['You', 'deciding', 'deciding…'],
      ['Ben', 'coming', 'coming'],
      ['Cy', 'replaced', 'left — a bot will play'],
      ['Bot 1', 'coming', 'bot'],
    ],
  );
});

test('S30 rematch view: once it is starting, anyone who did not answer is replaced by a bot', () => {
  const v = rematchView(display({ accepted: ['p1'], endsAt: 1, serverNow: 1, starting: true }));
  assert.equal(v.accepted, true);
  assert.equal(v.starting, true);
  assert.equal(v.seats.find((s) => s.name === 'Ben')?.note, 'a bot will play');
});

test('S30 session: REMATCH_READY reaches the listener once; malformed ones are ignored; the ticket never enters the snapshot', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const got: RematchInvite[] = [];
  session.onRematchReady((invite) => got.push(invite));
  session.handleMessage('REMATCH_READY', { type: 'REMATCH_READY', roomId: 'r2', ticket: 'secret' });
  session.handleMessage('REMATCH_READY', { type: 'REMATCH_READY', roomId: 'r3' });
  assert.deepEqual(got, [{ roomId: 'r2', ticket: 'secret' }]);
  assert.ok(!JSON.stringify(session.snapshot).includes('secret'));
});

test('S30 joinRematch: joins the given room by id with the ticket, attached to the session', async () => {
  const calls: unknown[] = [];
  const room: RoomLike = { roomId: 'r2', sessionId: 's', reconnection: { enabled: true }, send: () => undefined, onMessage: () => undefined, onLeave: () => undefined, leave: async () => 0 };
  const client: ClientLike = { joinOrCreate: async () => room, joinById: async (id, options) => (calls.push([id, options]), room) };
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  assert.equal(await joinRematch(client, session, { roomId: 'r2', ticket: 't' }), room);
  assert.deepEqual(calls, [['r2', { rematchTicket: 't' }]]);
  assert.equal(room.reconnection.enabled, false);
});

test('S30 wiring: Play again beside Back on the results screen; the invite is followed; the new room shows "starting", never the lobby', () => {
  const panel = fn('MatchResultPanel');
  assert.match(panel, /\{winnerShown && onRematch && <RematchControls display=\{display\} onRematch=\{onRematch\} \/>\}/);
  assert.match(panel, /\{winnerShown && onBackToLobby && \(/, 'the S18 back button is still there');
  const controls = fn('RematchControls');
  assert.match(controls, /onRematch\(true\)/);
  assert.match(controls, /onRematch\(false\)/, 'withdraw: "Not this time"');
  assert.match(controls, /aria-label="Who is coming"/);
  const root = fn('App');
  assert.match(root, /session\.onRematchReady\(\(invite\) => \{[\s\S]*?rematchRef\.current = invite;[\s\S]*?setConnection\(\(c\) => c \+ 1\);/);
  assert.match(root, /rematch \? joinRematch\(client, session, rematch\)/);
  assert.match(root, /\{display\?\.roomPhase === 'lobby' && rematchJoining && <RematchStarting display=\{display\} \/>\}/);
  assert.match(root, /roomRef\.current\?\.send\('REMATCH', \{ accept \}\)/);
});
