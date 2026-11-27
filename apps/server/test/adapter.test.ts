/**
 * Focused adapter tests (Stage C-1): MatchRoom driven directly with fake
 * Colyseus clients — no transport, no matchmaker. Everything the adapter is
 * responsible for is checked at its boundary: seat mapping, forwarding,
 * per-client delivery, rejection routing, token/rejoin handling, and that
 * nothing authoritative ever reaches a client.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Client } from '@colyseus/core';

import { FakeClock } from '../src/clock.ts';
import { applyCommand, createInitialState, legalCommands } from '../src/engine.ts';
import { projectForClient } from '../src/envelope.ts';
import type { Command, GameState, PlayerId } from '../src/engine.ts';
import { FINISHED_GRACE_MS, JOIN_ERROR, MAX_DISPLAY_NAME_LENGTH, MAX_MESSAGES_PER_SECOND, MatchRoom, sanitizeDisplayName } from '../src/match-room.ts';
import type { Envelope } from '../src/protocol.ts';

interface Sent {
  readonly type: string;
  readonly message: unknown;
}

interface FakeClient extends Client {
  readonly outbox: Sent[];
}

function fakeClient(sessionId: string): FakeClient {
  const outbox: Sent[] = [];
  return { sessionId, outbox, send: (type: string | number, message?: unknown) => outbox.push({ type: String(type), message }) } as unknown as FakeClient;
}

/** Test room: FakeClock injected, seeds allowed, disconnect() recorded instead of executed. */
class TestRoom extends MatchRoom {
  // Named `fake`, not `clock`: Room has its own `clock` (ClockTimer) used for auto-dispose, which must not be shadowed.
  readonly fake = new FakeClock(5_000_000);
  disconnected = 0;
  protected override createClock() {
    return this.fake;
  }
  override disconnect(): Promise<void> {
    this.disconnected++;
    return Promise.resolve();
  }
}

function room(seed = 4242): TestRoom {
  const r = new TestRoom();
  // Standalone rooms have no matchmaker listing; give setPrivate() a minimal one so its effect is observable.
  (r as unknown as { _listing: { private: boolean } })._listing = { private: false };
  r.onCreate({ seed });
  return r;
}
const isPrivate = (r: TestRoom) => (r as unknown as { _listing: { private: boolean } })._listing.private;

function lastOf(c: FakeClient, type: string): Sent | undefined {
  return [...c.outbox].reverse().find((s) => s.type === type);
}
function envelope(c: FakeClient): Envelope {
  return (lastOf(c, 'VIEW')!.message as { envelope: Envelope }).envelope;
}
function welcome(c: FakeClient): { playerId: PlayerId; rejoinToken: string } {
  return lastOf(c, 'WELCOME')!.message as { playerId: PlayerId; rejoinToken: string };
}

function seatAll(r: TestRoom, names: string[]): FakeClient[] {
  return names.map((n, i) => {
    const c = fakeClient(`s${i + 1}`);
    r.onJoin(c, { displayName: n });
    return c;
  });
}

function startMatch(r: TestRoom, clients: FakeClient[]): void {
  for (const c of clients) r.handleClientMessage(c, 'READY', { ready: true });
  r.handleClientMessage(clients[0]!, 'START', {});
  assert.equal(r.session.roomPhase, 'playing');
}

/** The authoritative state, reachable in tests only through the engine's own projection of what the room sent plus legality queries. */
function activePlayer(env: Envelope): PlayerId {
  const p = env.playerView!.state.phase;
  assert.equal(p.kind, 'turn');
  return p.kind === 'turn' ? p.activePlayer : '';
}

test('adapter: room creation, joins seat players through MatchSession, WELCOME (with token) goes only to the joiner, VIEW envelopes are per-client', () => {
  const r = room();
  assert.equal(r.maxClients, 4);
  assert.equal(r.session.roomPhase, 'lobby');
  const [a, b, c] = seatAll(r, ['Maya', 'Ravi', 'Lee']);
  assert.deepEqual([welcome(a!).playerId, welcome(b!).playerId, welcome(c!).playerId], ['p1', 'p2', 'p3']);
  assert.equal(r.session.creator, 'p1');
  // Tokens: only in each client's own WELCOME, nowhere else.
  for (const cl of [a!, b!, c!]) {
    const mine = welcome(cl).rejoinToken;
    assert.ok(mine.length >= 40);
    for (const other of [a!, b!, c!]) {
      const text = JSON.stringify(other.outbox.filter((s) => s.type !== 'WELCOME'));
      assert.ok(!text.includes(mine), 'token appears only in WELCOME');
      if (other !== cl) assert.ok(!JSON.stringify(other.outbox).includes(mine), 'token never sent to another client');
    }
  }
  // Every client received a lobby VIEW naming all three; playerView null before start.
  for (const cl of [a!, b!, c!]) {
    const env = envelope(cl);
    assert.equal(env.playerView, null);
    assert.deepEqual(Object.keys(env.presence.players), ['p1', 'p2', 'p3']);
    assert.equal(env.deadline, null);
  }
  // A fifth join is refused by MatchSession → ServerError; nothing is registered.
  seatAll(r, ['Ana']);
  assert.throws(() => r.onJoin(fakeClient('s9'), { displayName: 'Zed' }), (e: { code: number; message: string }) => e.code === JOIN_ERROR.ROOM_FULL && /Room is full/.test(e.message));
});

test('adapter: creator/ready/start flow; envelopes carry each recipient\'s own projection; the room never sets Colyseus state', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi', 'Lee']);
  r.handleClientMessage(clients[1]!, 'START', {});
  assert.equal((lastOf(clients[1]!, 'REJECTED')!.message as { code: string }).code, 'NOT_CREATOR');
  assert.equal(lastOf(clients[0]!, 'REJECTED'), undefined, 'rejection went to the sender only');
  startMatch(r, clients);
  assert.equal(r.state, undefined, 'no Colyseus state — nothing is broadcast as shared state');
  for (const [i, cl] of clients.entries()) {
    const env = envelope(cl);
    assert.equal(env.playerView!.viewer, `p${i + 1}`);
    assert.equal(env.presence.phase, 'playing');
    assert.equal(env.deadline!.kind, 'turn');
    assert.equal(env.deadline!.totalMs, 20_000);
    assert.ok(!('rng' in env.playerView!.state), 'rng never leaves the session');
  }
});

test('adapter: client messages are forwarded to MatchSession; REJECTED reaches only the requester; no VIEW is emitted for a refused command', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi']);
  startMatch(r, clients);
  const active = activePlayer(envelope(clients[0]!));
  const idle = active === 'p1' ? clients[1]! : clients[0]!;
  const actor = active === 'p1' ? clients[0]! : clients[1]!;
  const before = clients.map((c) => c.outbox.length);
  r.handleClientMessage(idle, 'COMMAND', { command: { type: 'ADVANCE' } });
  assert.equal((lastOf(idle, 'REJECTED')!.message as { code: string }).code, 'NOT_YOUR_TURN');
  assert.equal(actor.outbox.length, before[clients.indexOf(actor)], 'the other client received nothing');
  assert.equal(idle.outbox.length - before[clients.indexOf(idle)]!, 1);
  // Host-only and malformed messages via the adapter. START_MATCH is the only host-only command engine-v2 has at all.
  r.handleClientMessage(actor, 'COMMAND', { command: { type: 'START_MATCH', by: 'host' } });
  assert.equal((lastOf(actor, 'REJECTED')!.message as { code: string }).code, 'HOST_ONLY');
  r.handleClientMessage(actor, 'BOGUS', { anything: 1 });
  assert.equal((lastOf(actor, 'REJECTED')!.message as { code: string }).code, 'MALFORMED');
  // A legal command is accepted and produces one VIEW per connected client.
  const counts = clients.map((c) => c.outbox.filter((s) => s.type === 'VIEW').length);
  r.handleClientMessage(actor, 'COMMAND', { command: { type: 'ADVANCE' } });
  for (const [i, cl] of clients.entries()) assert.equal(cl.outbox.filter((s) => s.type === 'VIEW').length, counts[i]! + 1);
  assert.equal(r.session.commandCount, 2, 'START_MATCH + ADVANCE');
});

test('adapter: S18b open bids — after every bid each client sees the same live bids, the new high bid and its holder; the next bid offered must beat it; each VIEW equals projectForClient for that recipient', () => {
  const r = room(77);
  const clients = seatAll(r, ['Maya', 'Ravi', 'Lee', 'Ana']);
  startMatch(r, clients);
  const byId: Record<PlayerId, FakeClient> = { p1: clients[0]!, p2: clients[1]!, p3: clients[2]!, p4: clients[3]! };
  // A counting reducer is not available through the adapter; we drive with legal commands read from each recipient's
  // projection (a real client can do no more) and check every recipient's view after each bid.
  let checked = 0;
  for (let i = 0; i < 3000 && r.session.roomPhase === 'playing'; i++) {
    const env = envelope(clients[0]!);
    const st = env.playerView!.state;
    if (st.phase.kind === 'auction') {
      // Each player who has not bid in this auction yet raises once, one at a time, from its own projection.
      const eligible = st.phase.eligible;
      const pending = eligible.find((id) => {
        const mine = envelope(byId[id]!).playerView!.state.phase;
        return mine.kind === 'auction' && mine.myBid === null && legalFor(byId[id]!, id).some((c) => c.type === 'SUBMIT_BID');
      });
      if (!pending) {
        r.fake.advance(8_000); // the auction clock runs out: the server closes it
        continue;
      }
      const bid = legalFor(byId[pending]!, pending).find((c) => c.type === 'SUBMIT_BID')!;
      const amount = (bid as { amount: number }).amount;
      r.handleClientMessage(byId[pending]!, 'COMMAND', { command: strip(bid) });
      const after = envelope(byId[pending]!).playerView!.state;
      if (after.phase.kind === 'auction') {
        for (const id of after.phase.eligible) {
          const other: Envelope['playerView'] = envelope(byId[id]!).playerView;
          assert.ok(other);
          if (other.state.phase.kind !== 'auction') continue;
          const phase = other.state.phase;
          assert.deepEqual(phase.bids, after.phase.bids, `${id} sees the same live bids`);
          assert.equal(phase.bids[pending], amount, `${id} sees ${pending}'s bid`);
          assert.equal(Math.max(...Object.values(phase.bids)), amount, 'the new bid is the high bid');
          assert.equal(phase.myBid, phase.bids[id] ?? null);
          const next = legalFor(byId[id]!, id).find((c) => c.type === 'SUBMIT_BID');
          if (id === pending) assert.equal(next, undefined, 'the high bidder is not offered a bid');
          else if (next) assert.ok((next as { amount: number }).amount > amount, 'the next bid offered beats the high bid');
          checked++;
        }
      }
      continue;
    }
    if (st.phase.kind === 'obligation') {
      const payer = st.phase.payer;
      r.handleClientMessage(byId[payer]!, 'COMMAND', { command: strip(legalFor(byId[payer]!, payer)[0]!) });
      continue;
    }
    if (st.phase.kind !== 'turn') break;
    const p = st.phase.activePlayer;
    const legal = legalFor(byId[p]!, p);
    const pick = legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!;
    r.handleClientMessage(byId[p]!, 'COMMAND', { command: strip(pick) });
  }
  assert.ok(checked > 20, `open-bid checks performed: ${checked}`);
  assert.equal(r.session.roomPhase, 'finished');
  // Cross-check: the last VIEW of every client is exactly the engine projection of the final state (replay-recovered).
  const rec = r.session.record()!;
  let s: GameState = createInitialState({ matchId: rec.matchId, seed: rec.seed, players: rec.players });
  for (const c of rec.commands) {
    const res = applyCommand(s, c);
    assert.ok(res.ok);
    s = res.state;
  }
  for (const [id, cl] of Object.entries(byId)) assert.deepEqual(envelope(cl).playerView, projectForClient(s, id));
});

test('adapter: drop reserves the seat, nothing is sent to the absent client, rejoin with the token rebinds a new client and delivers view + deadline; bad tokens are refused', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi', 'Lee']);
  startMatch(r, clients);
  const gone = clients[2]!;
  const token = welcome(gone).rejoinToken;
  r.onDrop(gone);
  assert.equal(r.session.seats.length, 3, 'seat reserved');
  assert.equal(envelope(clients[0]!).presence.players['p3']!.connected, false);
  const goneCount = gone.outbox.length;
  r.fake.advance(20_000); // the active player's turn times out; envelopes flow to connected clients only
  assert.equal(gone.outbox.length, goneCount);
  assert.ok(r.session.commandCount >= 2);

  assert.throws(() => r.onJoin(fakeClient('s9'), { rejoinToken: 'nope' }), (e: { code: number }) => e.code === JOIN_ERROR.REJOIN_REFUSED);
  assert.throws(() => r.onJoin(fakeClient('s9'), { displayName: 'Late' }), (e: { code: number }) => e.code === JOIN_ERROR.MATCH_STARTED);
  const back = fakeClient('s7');
  r.onJoin(back, { rejoinToken: token });
  assert.equal(r.session.playerOf('s7'), 'p3');
  assert.equal(lastOf(back, 'WELCOME'), undefined, 'no new token on rejoin');
  const env = envelope(back);
  assert.equal(env.playerView!.viewer, 'p3');
  assert.equal(env.presence.players['p3']!.connected, true);
  assert.ok(env.deadline && env.deadline.endsAt > r.fake.now(), 'live deadline delivered');
  assert.equal(env.deadline!.serverNow, r.session.deadline!.serverNow);
  // The old client id no longer maps to anything; the same token cannot be used by a second client concurrently.
  assert.throws(() => r.onJoin(fakeClient('s8'), { rejoinToken: token }), (e: { code: number }) => e.code === JOIN_ERROR.REJOIN_REFUSED);
  r.handleClientMessage(gone, 'COMMAND', { command: { type: 'ADVANCE' } });
  assert.equal(gone.outbox.length, goneCount, 'messages from a dropped client id are ignored');
});

test('adapter: consented leave in the lobby frees the seat and reassigns the creator', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi']);
  r.onLeave(clients[0]!);
  assert.equal(r.session.creator, 'p2');
  assert.deepEqual(r.session.seats.map((s) => s.playerId), ['p2']);
  const again = fakeClient('s3');
  r.onJoin(again, { displayName: 'Maya2' });
  assert.equal(welcome(again).playerId, 'p1');
});

test('adapter: after the match finishes, the grace disposal is scheduled on the game clock and onDispose stops the session', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi']);
  startMatch(r, clients);
  for (let i = 0; i < 400 && r.session.roomPhase === 'playing'; i++) r.fake.advance(20_000);
  assert.equal(r.session.roomPhase, 'finished');
  assert.equal(envelope(clients[0]!).presence.phase, 'finished');
  assert.equal(r.disconnected, 0);
  // The grace timer was armed at the finish broadcast, at most one 20 s step before the loop ended.
  r.fake.advance(FINISHED_GRACE_MS - 20_000 - 1);
  assert.equal(r.disconnected, 0);
  r.fake.advance(20_001);
  assert.equal(r.disconnected, 1, 'room closes 60 s after the match ends');
  r.onDispose();
  const count = r.session.commandCount;
  r.fake.advance(100_000);
  assert.equal(r.session.commandCount, count, 'nothing runs after dispose');
});

// ---------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------

function strip(c: Command): Omit<Command, 'by'> {
  const { by: _by, ...rest } = c as Command & { by: unknown };
  void _by;
  return rest as Omit<Command, 'by'>;
}

/**
 * Legal commands for a player, computed from that player's own projection —
 * but the engine needs a GameState; reconstruct a patched one. The
 * projection lacks `rng` (stripped at the protocol boundary); legality never
 * depends on it, so a patched state suffices. (S18b: auction bids are public,
 * so the projected phase already carries the full `bids` map.)
 * Also filters out an unaffordable `SUBMIT_BID` — see harness.ts's own
 * `legalFor` for why this genuine, documented engine-v2 quirk needs a
 * manual filter here too (the simulator's `runner-v2.ts` applies the same
 * one at its own boundary).
 */
function legalFor(cl: FakeClient, id: PlayerId): Command[] {
  const st = envelope(cl).playerView!.state;
  const phase = st.phase;
  const patched = { ...st, rng: { seed: 0, counter: 0 }, phase } as unknown as GameState;
  const legal = legalCommands(patched, id);
  if (phase.kind !== 'auction') return [...legal];
  const cash = st.players.find((p) => p.id === id)?.cash ?? 0;
  return legal.filter((c) => c.type !== 'SUBMIT_BID' || c.amount <= cash);
}

test('adapter (C-2): START makes the room private and non-auto-disposing without locking; GET_REPLAY is refused until finished; error codes are application-level', () => {
  const r = room();
  assert.equal(r.autoDispose, true);
  assert.equal(isPrivate(r), false);
  const clients = seatAll(r, ['Maya', 'Ravi']);
  // Lobby: replay refused (nothing to replay yet), to the requester only.
  r.handleClientMessage(clients[1]!, 'GET_REPLAY', {});
  assert.equal((lastOf(clients[1]!, 'REJECTED')!.message as { code: string; commandType: string }).commandType, 'GET_REPLAY');
  assert.equal(lastOf(clients[0]!, 'REJECTED'), undefined);
  startMatch(r, clients);
  assert.equal(r.autoDispose, false, 'K-1: Colyseus must not dispose an empty running match');
  assert.equal(isPrivate(r), true, 'hidden from joinOrCreate/join');
  assert.equal(r.locked, false, 'never locked: joinById must keep working for rejoin');
  // Playing: replay refused; no REPLAY message ever emitted.
  r.handleClientMessage(clients[0]!, 'GET_REPLAY', {});
  assert.equal((lastOf(clients[0]!, 'REJECTED')!.message as { code: string }).code, 'WRONG_ROOM_PHASE');
  assert.ok(!clients.some((c) => c.outbox.some((m) => m.type === 'REPLAY')));
  assert.ok(JOIN_ERROR.REJOIN_REFUSED > 4999 && JOIN_ERROR.ROOM_FULL > 4999 && JOIN_ERROR.MATCH_STARTED > 4999, 'codes sit above Colyseus CloseCode (4xxx) and ErrorCode (5xx) ranges');
});

test('adapter (C-2): a match that finishes with nobody connected still schedules the grace disposal', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi']);
  startMatch(r, clients);
  for (const c of clients) r.onDrop(c);
  assert.equal(r.session.seats.length, 2, 'seats reserved');
  for (let i = 0; i < 400 && r.session.roomPhase === 'playing'; i++) r.fake.advance(20_000);
  assert.equal(r.session.roomPhase, 'finished');
  assert.equal(r.disconnected, 0);
  r.fake.advance(FINISHED_GRACE_MS);
  assert.equal(r.disconnected, 1, 'grace disposal armed even though no envelope could be delivered');
});

test('adapter (C-2): WELCOME is always the first message a joining client receives, then its lobby VIEW', () => {
  const r = room();
  const clients = seatAll(r, ['Maya', 'Ravi', 'Lee']);
  for (const c of clients) {
    assert.equal(c.outbox[0]!.type, 'WELCOME');
    assert.equal(c.outbox[1]!.type, 'VIEW');
    assert.equal(c.outbox.filter((m) => m.type === 'WELCOME').length, 1);
  }
});

test('adapter (C-3): displayName is sanitised at the boundary — trim, strip control characters, cap at 24 UTF-16 code units, "Player" fallback', () => {
  assert.equal(MAX_DISPLAY_NAME_LENGTH, 24);
  assert.equal(sanitizeDisplayName('  Maya  '), 'Maya');
  assert.equal(sanitizeDisplayName('Ma\u0000y\u001Fa\u007F\u0085'), 'Maya', 'C0/C1 control characters removed');
  assert.equal(sanitizeDisplayName('   '), 'Player');
  assert.equal(sanitizeDisplayName('\t\n\u0000'), 'Player');
  assert.equal(sanitizeDisplayName(''), 'Player');
  assert.equal(sanitizeDisplayName(undefined), 'Player');
  assert.equal(sanitizeDisplayName(42), 'Player');
  const long = 'x'.repeat(5000);
  assert.equal(sanitizeDisplayName(long), 'x'.repeat(24));
  assert.equal(sanitizeDisplayName('abcdefghijklmnopqrstuvw xyz'), 'abcdefghijklmnopqrstuvw', 'trimmed again after truncation');
  assert.equal(sanitizeDisplayName('Zoë 🚀 rocket ship name!!'), 'Zoë 🚀 rocket ship name!', '24 UTF-16 code units, emoji kept (no policy beyond the lock)');
  assert.equal(sanitizeDisplayName('Zoë 🚀 rocket ship name!!').length, 24);
});

test('adapter (C-3): oversized / control / blank names never reach presence, MatchConfig (GameState) or the replay record; rate limit is 30/s', () => {
  const r = room();
  assert.equal(r.maxMessagesPerSecond, MAX_MESSAGES_PER_SECOND);
  assert.equal(r.maxMessagesPerSecond, 30);
  const raw = 'A'.repeat(5000);
  const clients = [fakeClient('s1'), fakeClient('s2'), fakeClient('s3')];
  r.onJoin(clients[0]!, { displayName: raw });
  r.onJoin(clients[1]!, { displayName: 'Ra\u0000vi\u001F' });
  r.onJoin(clients[2]!, { displayName: '   ' });
  const presence = envelope(clients[2]!).presence.players;
  assert.equal(presence['p1']!.displayName, 'A'.repeat(24));
  assert.equal(presence['p2']!.displayName, 'Ravi');
  assert.equal(presence['p3']!.displayName, 'Player');
  startMatch(r, clients);
  const cfg = envelope(clients[0]!).playerView!.state.config.players;
  assert.deepEqual(cfg.map((p) => p.displayName), ['A'.repeat(24), 'Ravi', 'Player'], 'sanitised names are what entered GameState');
  for (const c of clients) assert.ok(!JSON.stringify(c.outbox).includes(raw), 'the raw oversized name never crossed the boundary');
  // Finish and check the replay record too.
  for (let i = 0; i < 400 && r.session.roomPhase === 'playing'; i++) r.fake.advance(20_000);
  const record = JSON.stringify(r.session.record());
  assert.ok(!record.includes(raw) && record.includes('A'.repeat(24)) && record.includes('"Ravi"') && record.includes('"Player"'));
});
