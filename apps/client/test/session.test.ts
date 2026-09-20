/** Unit tests for ClientSession and join/rejoin orchestration (Phase 4 Slice 3). Uses RoomLike/ClientLike test doubles — no live server. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, projectForPlayer } from '../src/engine.ts';
import type { PlayerView } from '../src/engine.ts';
import { joinMatch, rejoinMatch } from '../src/net/connect.ts';
import { createMemoryTokenStore } from '../src/net/tokenStore.ts';
import { ClientSession } from '../src/net/session.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import type { ClientLike, RoomLike } from '../src/net/transport.ts';
import type { ClientPlayerView, Deadline, Envelope, Presence, RejectedMessage, WelcomeMessage } from '../src/protocol.ts';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function toClientView(view: PlayerView): ClientPlayerView {
  const { seed: _seed, ...config } = view.state.config;
  void _seed;
  return { ...view, state: { ...view.state, config } };
}

function realPlayerView(): ClientPlayerView {
  const initial = createInitialState({ matchId: 'm1', seed: 1, players: [{ id: 'p1', displayName: 'Maya' }, { id: 'p2', displayName: 'Ravi' }] });
  const started = applyCommand(initial, { type: 'START_MATCH', by: 'host' });
  assert.ok(started.ok);
  return toClientView(projectForPlayer(started.ok ? started.state : initial, 'p1'));
}

function presence(overrides: Partial<Presence> = {}): Presence {
  return { phase: 'lobby', creator: 'p1', players: { p1: { displayName: 'Maya', connected: true, ready: false } }, ...overrides };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

// ---------------------------------------------------------------------------
// Fake RoomLike / ClientLike
// ---------------------------------------------------------------------------

interface FakeRoom {
  readonly room: RoomLike;
  emit(type: string, payload: unknown): void;
  drop(code: number): void;
}

function fakeRoom(id = 'room-1'): FakeRoom {
  let onMsg: ((type: string | number, payload: unknown) => void) | null = null;
  let onLeaveCb: ((code: number, reason?: string) => void) | null = null;
  const room: RoomLike = {
    roomId: id,
    sessionId: 'sess-1',
    reconnection: { enabled: true },
    send: () => {},
    onMessage: (_type, cb) => {
      onMsg = cb;
      return () => {
        onMsg = null;
      };
    },
    onLeave: (cb) => {
      onLeaveCb = cb;
    },
    leave: async () => 1000,
  };
  return {
    room,
    emit: (type, payload) => onMsg?.(type, payload),
    drop: (code) => onLeaveCb?.(code),
  };
}

function fakeClient(rooms: { joinOrCreate?: RoomLike | Error; joinById?: RoomLike | Error } = {}): ClientLike & { calls: { method: string; args: unknown[] }[] } {
  const calls: { method: string; args: unknown[] }[] = [];
  return {
    calls,
    joinOrCreate: async (roomName, options) => {
      calls.push({ method: 'joinOrCreate', args: [roomName, options] });
      if (rooms.joinOrCreate instanceof Error) throw rooms.joinOrCreate;
      return rooms.joinOrCreate ?? fakeRoom().room;
    },
    joinById: async (roomId, options) => {
      calls.push({ method: 'joinById', args: [roomId, options] });
      if (rooms.joinById instanceof Error) throw rooms.joinById;
      return rooms.joinById ?? fakeRoom().room;
    },
  };
}

const welcome = (playerId = 'p1', rejoinToken = 'tok-123'): WelcomeMessage => ({ type: 'WELCOME', playerId, rejoinToken });

// ---------------------------------------------------------------------------
// WELCOME
// ---------------------------------------------------------------------------

test('WELCOME stores the expected session/rejoin information', () => {
  const tokenStore = createMemoryTokenStore();
  const session = new ClientSession({ tokenStore });
  session.handleMessage('WELCOME', welcome('p2', 'my-token'));

  assert.equal(session.snapshot.playerId, 'p2');
  assert.equal(session.snapshot.connectionState, 'connected');
  assert.equal(tokenStore.get(), 'my-token', 'the token was written to the store');
  assert.equal(session.rejoinToken, 'my-token');
});

// ---------------------------------------------------------------------------
// VIEW
// ---------------------------------------------------------------------------

test('VIEW replaces latestEnvelope wholesale rather than merging with previous state', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const envelopeA: Envelope = { playerView: null, presence: presence({ players: { p1: { displayName: 'Maya', connected: true, ready: false }, p2: { displayName: 'Ravi', connected: true, ready: false } } }), deadline: null };
  const envelopeB: Envelope = { playerView: null, presence: presence({ phase: 'playing', players: { p1: { displayName: 'Maya', connected: false, ready: false } } }), deadline: { kind: 'turn', actor: 'p1', endsAt: 1000, totalMs: 20_000, serverNow: 500 } };

  session.handleMessage('VIEW', { type: 'VIEW', envelope: envelopeA });
  assert.deepEqual(session.snapshot.envelope, envelopeA);

  session.handleMessage('VIEW', { type: 'VIEW', envelope: envelopeB });
  assert.deepEqual(session.snapshot.envelope, envelopeB, 'the new envelope entirely replaces the old one');
  assert.equal(Object.keys(session.snapshot.envelope!.presence.players).length, 1, 'p2 from envelopeA does not linger — no merge');
  assert.equal(session.snapshot.envelope!.presence.phase, 'playing');
});

test('VIEW preserves the exact received playerView/presence/deadline projection (same object, unmodified)', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const view = realPlayerView();
  const envelope: Envelope = { playerView: view, presence: presence({ phase: 'playing' }), deadline: { kind: 'turn', actor: 'p1', endsAt: 999, totalMs: 20_000, serverNow: 1 } };

  session.handleMessage('VIEW', { type: 'VIEW', envelope });

  assert.equal(session.snapshot.envelope, envelope, 'the whole envelope is stored by reference, not copied');
  assert.equal(session.snapshot.envelope!.playerView, envelope.playerView);
  assert.equal(session.snapshot.envelope!.presence, envelope.presence);
  assert.equal(session.snapshot.envelope!.deadline, envelope.deadline);
});

test('VIEW at presence.phase === "finished" clears the stored rejoin token (server-revoked, docs/SERVER_PROTOCOL.md §6)', () => {
  const tokenStore = createMemoryTokenStore();
  tokenStore.set('will-be-revoked');
  const session = new ClientSession({ tokenStore });
  const envelope: Envelope = { playerView: null, presence: presence({ phase: 'finished' }), deadline: null };

  session.handleMessage('VIEW', { type: 'VIEW', envelope });
  assert.equal(tokenStore.get(), null, 'token cleared once the match is finished');
});

test('VIEW does not mutate the received envelope', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const envelope = deepFreeze({ playerView: realPlayerView(), presence: presence(), deadline: { kind: 'turn', actor: 'p1', endsAt: 100, totalMs: 20_000, serverNow: 0 } }) as Envelope;
  const before = JSON.parse(JSON.stringify(envelope)) as unknown;

  assert.doesNotThrow(() => session.handleMessage('VIEW', { type: 'VIEW', envelope }));
  assert.deepEqual(JSON.parse(JSON.stringify(envelope)), before, 'the (frozen) envelope is byte-for-byte unchanged');
});

// ---------------------------------------------------------------------------
// Clock offset / deadline, through the session
// ---------------------------------------------------------------------------

test('clock offset calculation is deterministic through the session', () => {
  let clock = 900_000;
  const session = new ClientSession({ tokenStore: createMemoryTokenStore(), now: () => clock });
  const deadline: Deadline = { kind: 'turn', actor: 'p1', endsAt: 1_020_000, totalMs: 20_000, serverNow: 1_000_000 };
  session.handleMessage('VIEW', { type: 'VIEW', envelope: { playerView: null, presence: presence(), deadline } });

  assert.equal(session.clockOffsetMs(), 100_000, 'serverNow (1_000_000) - clientNow (900_000)');

  clock = 910_000;
  assert.equal(session.remainingMs(), 10_000, 'uses the established serverNow/endsAt to derive remaining time');
});

test('deadline calculation uses the established server timing information and clamps at 0', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore(), now: () => 1_000_000 });
  const deadline: Deadline = { kind: 'auction', actor: null, endsAt: 1_010_000, totalMs: 10_000, serverNow: 1_000_000 };
  session.handleMessage('VIEW', { type: 'VIEW', envelope: { playerView: null, presence: presence(), deadline } });
  assert.equal(session.remainingMs(1_005_000), 5_000);
  assert.equal(session.remainingMs(1_050_000), 0, 'clamped, never negative');
});

test('remainingMs is null before any VIEW with a deadline has been received', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  assert.equal(session.remainingMs(123), null);
});

// ---------------------------------------------------------------------------
// REJECTED
// ---------------------------------------------------------------------------

test('REJECTED is surfaced through the session API', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const rejected: RejectedMessage = { type: 'REJECTED', commandType: 'ADVANCE', code: 'NOT_YOUR_TURN', message: 'Not your turn.' };
  session.handleMessage('REJECTED', rejected);
  assert.deepEqual(session.snapshot.lastRejected, rejected);
});

test('unknown message types (e.g. REPLAY) are ignored without error and do not disturb other state', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const envelope: Envelope = { playerView: null, presence: presence(), deadline: null };
  session.handleMessage('VIEW', { type: 'VIEW', envelope });
  assert.doesNotThrow(() => session.handleMessage('REPLAY', { type: 'REPLAY', record: { anything: true } }));
  assert.equal(session.snapshot.envelope, envelope, 'unrelated to the ignored message');
});

// ---------------------------------------------------------------------------
// attach() / connectionState / onChange
// ---------------------------------------------------------------------------

test('attach(): disables native reconnection, wires messages, and updates connectionState', () => {
  const { room, emit, drop } = fakeRoom();
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  const snapshots: SessionSnapshot[] = [];
  session.onChange((s) => snapshots.push(s));

  session.attach(room);
  assert.equal(room.reconnection.enabled, false, 'native SDK reconnection is disabled (ADR-0005 D3)');
  assert.equal(session.snapshot.connectionState, 'connected');

  emit('WELCOME', welcome());
  assert.equal(session.snapshot.playerId, 'p1');

  drop(1000);
  assert.equal(session.snapshot.connectionState, 'disconnected');
  assert.equal(session.snapshot.playerId, 'p1', 'a disconnect does not discard already-known session state');
  assert.ok(snapshots.length >= 2, 'onChange listeners were notified');
});

test('onChange returns a working unsubscribe function', () => {
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  let calls = 0;
  const off = session.onChange(() => {
    calls++;
  });
  session.handleMessage('WELCOME', welcome());
  off();
  session.handleMessage('WELCOME', welcome('p2', 'other-token'));
  assert.equal(calls, 1, 'no further notifications after unsubscribing');
});

// ---------------------------------------------------------------------------
// joinMatch / rejoinMatch
// ---------------------------------------------------------------------------

test('joinMatch: joins fresh and attaches the session', () => {
  const { room } = fakeRoom();
  const client = fakeClient({ joinOrCreate: room });
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });

  return joinMatch(client, session, { displayName: 'Maya' }).then((got) => {
    assert.equal(got, room);
    assert.deepEqual(client.calls, [{ method: 'joinOrCreate', args: ['match', { displayName: 'Maya' }] }]);
    assert.equal(room.reconnection.enabled, false, 'attach() ran');
    assert.equal(session.snapshot.connectionState, 'connected');
  });
});

test('rejoinMatch: reuses the stored rejoin token correctly, and attaches the session', async () => {
  const { room } = fakeRoom('room-42');
  const tokenStore = createMemoryTokenStore();
  tokenStore.set('stored-token');
  const client = fakeClient({ joinById: room });
  const session = new ClientSession({ tokenStore });

  const got = await rejoinMatch(client, session, 'room-42');
  assert.equal(got, room);
  assert.deepEqual(client.calls, [{ method: 'joinById', args: ['room-42', { rejoinToken: 'stored-token' }] }]);
  assert.equal(room.reconnection.enabled, false);
  assert.equal(session.snapshot.connectionState, 'connected');
});

test('rejoinMatch: returns null and never contacts the server when no token is stored', async () => {
  const client = fakeClient();
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });

  const got = await rejoinMatch(client, session, 'room-1');
  assert.equal(got, null);
  assert.deepEqual(client.calls, [], 'joinById was never called');
});

test('rejoinMatch: on failure, clears the stored token and rethrows (the existing protocol only refuses an unusable token)', async () => {
  const tokenStore = createMemoryTokenStore();
  tokenStore.set('bad-token');
  const client = fakeClient({ joinById: new Error('REJOIN_REFUSED') });
  const session = new ClientSession({ tokenStore });

  await assert.rejects(rejoinMatch(client, session, 'room-1'), /REJOIN_REFUSED/);
  assert.equal(tokenStore.get(), null, 'the unusable token is discarded');
});
