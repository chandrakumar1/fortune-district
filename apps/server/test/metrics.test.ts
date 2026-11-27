/**
 * S32 — playtest counters (metrics.ts): what is counted, from where (the room adapter's own transitions), the
 * not-public endpoint (GET /internal/metrics with a bearer token; 404 otherwise), and that nothing personal is stored.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Client } from '@colyseus/core';

import { FakeClock } from '../src/clock.ts';
import { readServerConfig } from '../src/config.ts';
import type { ServerConfig } from '../src/config.ts';
import { RoomCreationLimiter } from '../src/limits.ts';
import { MatchRoom, configureRooms, prepareRematch } from '../src/match-room.ts';
import { DURATION_SAMPLES_KEPT, MatchMetrics } from '../src/metrics.ts';
import { boundPort, createMatchServer } from '../src/server.ts';

test('S32 counters: counts, invite conversion rate, and durations (mean / min / max all time; median / p90 over the kept samples)', () => {
  const clock = new FakeClock(1_000_000);
  const m = new MatchMetrics(clock);
  for (let i = 0; i < 4; i++) m.roomCreated('player');
  m.roomCreated('rematch');
  m.roomCreated('other');
  m.secondHumanJoined();
  m.matchStarted(false);
  m.matchStarted(true);
  m.matchEnded(300_000);
  m.matchEnded(420_000);
  m.matchEnded(Number.NaN); // an unmeasurable end still counts as ended, not as a duration
  m.rematchOffered();
  m.rematchAccepted();
  clock.advance(90_000);
  const s = m.snapshot();
  assert.deepEqual(s.rooms, { createdByPlayers: 4, createdForRematches: 1, joinedBySecondHuman: 1, secondHumanRate: 0.25 });
  assert.deepEqual(s.matches, { started: 2, reachedMatchEnded: 3, rematchesStarted: 1 });
  assert.deepEqual(s.rematches, { offered: 1, accepted: 1 });
  assert.deepEqual(s.durationSeconds, { count: 2, mean: 360, min: 300, max: 420, median: 420, p90: 420, basedOnLast: 2 });
  assert.equal(s.uptimeSeconds, 90);
  assert.match(s.storage, /In memory.*restart or deploy resets every number/);
  assert.equal(new MatchMetrics(clock).snapshot().rooms.secondHumanRate, null);
});

test('S32 counters: memory is bounded — only the last DURATION_SAMPLES_KEPT durations are kept; totals stay exact', () => {
  const m = new MatchMetrics(new FakeClock(0));
  for (let i = 1; i <= DURATION_SAMPLES_KEPT + 500; i++) m.matchEnded(i * 1000);
  const d = m.snapshot().durationSeconds;
  assert.equal(d.count, DURATION_SAMPLES_KEPT + 500);
  assert.equal(d.basedOnLast, DURATION_SAMPLES_KEPT);
  assert.equal(d.min, 1);
  assert.equal(d.max, DURATION_SAMPLES_KEPT + 500);
});

test('S32 config: METRICS_TOKEN is optional, and must be long when set', () => {
  assert.equal(readServerConfig({}).metricsToken, undefined);
  assert.throws(() => readServerConfig({ METRICS_TOKEN: 'short' }), /at least 24/);
  assert.equal(readServerConfig({ METRICS_TOKEN: 'x'.repeat(32) }).metricsToken, 'x'.repeat(32));
});

test('S32 endpoint: GET /internal/metrics only with the bearer token — otherwise 404, exactly like an unknown path', async () => {
  const token = 't0ken-for-tests-0123456789abcdef';
  const without = createMatchServer({ gracefullyShutdown: false, config: readServerConfig({ PORT: '0' }) });
  await without.listen(0);
  const plain = `http://127.0.0.1:${boundPort(without)}/internal/metrics`;
  assert.equal((await fetch(plain, { headers: { authorization: `Bearer ${token}` } })).status, 404, 'no METRICS_TOKEN configured: no endpoint');
  await without.gracefullyShutdown(false).catch(() => undefined);

  const server = createMatchServer({ gracefullyShutdown: false, config: readServerConfig({ PORT: '0', METRICS_TOKEN: token }) });
  await server.listen(0);
  const url = `http://127.0.0.1:${boundPort(server)}/internal/metrics`;
  try {
    assert.equal((await fetch(url)).status, 404, 'no token');
    assert.equal((await fetch(url, { headers: { authorization: 'Bearer wrong-token-wrong-token-wrong' } })).status, 404, 'wrong token');
    assert.equal((await fetch(`${url}?token=${token}`)).status, 404, 'never in the query string');
    assert.equal((await fetch(url, { method: 'POST', headers: { authorization: `Bearer ${token}` } })).status, 404);
    const ok = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('cache-control'), 'no-store');
    assert.equal(ok.headers.get('access-control-allow-origin'), null, 'not readable from a web page');
    const body = (await ok.json()) as Record<string, unknown>;
    assert.deepEqual(Object.keys(body).sort(), ['durationSeconds', 'matches', 'rematches', 'rooms', 'since', 'storage', 'uptimeSeconds']);
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
});

// --- counted at the room adapter's own transitions --------------------------------------------------------------------

type FakeClient = Client & { outbox: { type: string; message: unknown }[] };
function fakeClient(sessionId: string): FakeClient {
  const outbox: { type: string; message: unknown }[] = [];
  return { sessionId, outbox, send: (type: string | number, message?: unknown) => outbox.push({ type: String(type), message }) } as unknown as FakeClient;
}
class TestRoom extends MatchRoom {
  readonly fake = new FakeClock(5_000_000);
  protected override createClock() {
    return this.fake;
  }
  override disconnect(): Promise<void> {
    return Promise.resolve();
  }
  protected override async createRematchRoom(): Promise<{ readonly roomId: string }> {
    return { roomId: 'rematch-room' }; // stands in for the live matchmaker
  }
}
const dev: ServerConfig = readServerConfig({ PORT: '0' });
const flush = () => new Promise((r) => setImmediate(r));

test('S32 hooks: player room, second human, match start / end with its duration, rematch offered / accepted / started — and nothing personal', async () => {
  const metrics = new MatchMetrics(new FakeClock(0));
  configureRooms({ config: dev, limiter: new RoomCreationLimiter(), metrics });
  const room = new TestRoom();
  room.onCreate({ seed: 4242, __creatorAddress: '203.0.113.9' } as never); // stamped by onAuth for a player's request
  const a = fakeClient('a');
  const b = fakeClient('b');
  room.onJoin(a, { displayName: 'Ana' });
  assert.equal(metrics.snapshot().rooms.joinedBySecondHuman, 0);
  room.onJoin(b, { displayName: 'Ben' });
  const c3 = fakeClient('c');
  room.onJoin(c3, { displayName: 'Cy' });
  assert.deepEqual(metrics.snapshot().rooms, { createdByPlayers: 1, createdForRematches: 0, joinedBySecondHuman: 1, secondHumanRate: 1 });

  for (const c of [a, b]) room.handleClientMessage(c, 'READY', { ready: true });
  room.onLeave(c3); // Cy leaves the lobby (frees the seat)
  room.handleClientMessage(a, 'START', {});
  assert.equal(metrics.snapshot().matches.started, 1);
  const startedAt = room.fake.now();
  for (let i = 0; i < 5_000 && room.session.roomPhase !== 'finished'; i++) room.fake.advance(20_000); // every turn times out
  assert.equal(room.session.roomPhase, 'finished');
  const d = metrics.snapshot().durationSeconds;
  assert.equal(metrics.snapshot().matches.reachedMatchEnded, 1);
  assert.equal(d.count, 1);
  assert.ok(Math.abs(d.mean! - (room.fake.now() - startedAt) / 1000) <= 20, `duration ${d.mean}s`);

  room.handleClientMessage(a, 'REMATCH', { accept: true });
  assert.equal(metrics.snapshot().rematches.offered, 1);
  room.handleClientMessage(b, 'REMATCH', { accept: true });
  await flush();
  assert.deepEqual(metrics.snapshot().rematches, { offered: 1, accepted: 1 });
  assert.ok(a.outbox.some((x) => x.type === 'REMATCH_READY'));

  const { key, tickets } = prepareRematch({ humans: [{ playerId: 'p1', displayName: 'Ana' }], botNames: ['Bot 1'], seatCount: 2 });
  const rematch = new TestRoom();
  rematch.onCreate({ rematchKey: key });
  rematch.onJoin(fakeClient('a2'), { rematchTicket: tickets.get('p1')! });
  const s = metrics.snapshot();
  assert.equal(s.rooms.createdForRematches, 1);
  assert.equal(s.rooms.createdByPlayers, 1, 'a rematch room is not a player-made room');
  assert.deepEqual(s.matches, { started: 2, reachedMatchEnded: 1, rematchesStarted: 1 });
  const text = JSON.stringify(s);
  for (const personal of ['Ana', 'Ben', 'Cy', '203.0.113.9', 'p1', 'rematch-room']) assert.ok(!text.includes(personal), `no "${personal}" in the counters`);
});
