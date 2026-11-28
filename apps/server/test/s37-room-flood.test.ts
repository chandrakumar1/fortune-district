/**
 * S37 — closing the room-flood vulnerability (S36 audit). Each item adds its test here.
 *
 * 1. In production, a client create whose options are not an object is refused (400): onAuth could not stamp the
 *    creator's address on it, so the per-address room count would never see it. A server-made rematch room (valid
 *    rematchKey, no address) is still created.
 * 2. The limiter counts by an address no client can choose: TRUSTED_IP_HEADER when configured, else the rightmost
 *    X-Forwarded-For entry. X-Real-IP and the leftmost X-Forwarded-For entry are never read. DEBUG_CLIENT_IP logs the
 *    resolution per matchmaking request. The key is the IPv4 address, or an IPv6 address's /64 — one customer holds a
 *    whole /64 and can rotate through it without forging anything. With TRUSTED_IP_HEADER set, a request without it
 *    logs a warning, at most once a minute (it would otherwise silently share the "unknown" bucket).
 * 3. At most MAX_ROOMS (100) rooms exist at once; past it a create gets 503, and a disposed room frees its slot. A
 *    rematch refused at the cap reopens the finished room's "Play again" choice (session.rematchFailed).
 * 4. A room still in its lobby LOBBY_TIMEOUT_MS (20 min) after creation is closed; a started match never is.
 * 5. The room-creation limiter tracks at most MAX_TRACKED_ADDRESSES addresses: expired ones go first, then the least
 *    recently seen.
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { matchMaker } from '@colyseus/core';
import { Client } from '@colyseus/sdk';

import { FakeClock } from '../src/clock.ts';

import { readServerConfig } from '../src/config.ts';
import type { ServerConfig } from '../src/config.ts';
import { LOBBY_TIMEOUT_MS, MAX_CLIENT_IP_LENGTH, MAX_ROOMS, MAX_TRACKED_ADDRESSES, MISSING_IP_HEADER_WARN_INTERVAL_MS, MissingIpHeaderWarner, RoomCreationLimiter, clientIpDebugLine, limiterKey, resolveClientIp } from '../src/limits.ts';
import { MATCHMAKE_REFUSAL, MatchRoom, liveRoomCount, prepareRematch } from '../src/match-room.ts';
import { boundPort, createMatchServer } from '../src/server.ts';

const OK_ORIGIN = 'https://play.example.com';
const PRODUCTION: ServerConfig = { port: 0, production: true, allowedOrigins: [OK_ORIGIN] };

test('S37.1 production: a create whose options are not an object is refused; object options and server-made rematch rooms are not', async () => {
  const server = createMatchServer({ gracefullyShutdown: false, config: PRODUCTION, roomLimiter: new RoomCreationLimiter({ max: 2, windowMs: 60_000 }) });
  await server.listen(0);
  const base = `http://127.0.0.1:${boundPort(server)!}`;
  const create = async (body: string, contentType = 'application/json') => {
    const res = await fetch(`${base}/matchmake/create/match`, { method: 'POST', headers: { origin: OK_ORIGIN, 'content-type': contentType, 'x-forwarded-for': '203.0.113.7' }, body });
    return { status: res.status, text: await res.text() };
  };
  try {
    // The S36 bypasses: none of these could be counted, so none may create a room.
    for (const [body, type] of [['{}', 'text/plain'], ['null', 'application/json'], ['"x"', 'application/json'], ['42', 'application/json'], ['true', 'application/json']] as const) {
      const r = await create(body, type);
      assert.equal(r.status, MATCHMAKE_REFUSAL.MALFORMED, `${type} ${body} → 400`);
      assert.match(r.text, /Malformed request/);
    }
    assert.equal(matchMaker.stats.local.roomCount, 0, 'no room was created by a refused request');

    // Object options are stamped and counted exactly as before: two allowed, the third from this address refused.
    assert.equal((await create('{"displayName":"Ana"}')).status, 200);
    assert.equal((await create('{}')).status, 200);
    assert.equal((await create('{}')).status, MATCHMAKE_REFUSAL.ROOM_LIMIT);

    // A server-made rematch room carries no address — allowed only with a valid (server-issued, single-use) key.
    const { key } = prepareRematch({ humans: [{ playerId: 'p1', displayName: 'Ana' }], botNames: [], seatCount: 2 });
    const rematch = await matchMaker.createRoom('match', { rematchKey: key });
    assert.equal(typeof rematch.roomId, 'string', 'the rematch room exists');
    await assert.rejects(matchMaker.createRoom('match', { rematchKey: key }), (e: { code?: number }) => e.code === MATCHMAKE_REFUSAL.MALFORMED, 'a used key is no longer valid');
    await assert.rejects(matchMaker.createRoom('match', { rematchKey: 'forged' }), (e: { code?: number }) => e.code === MATCHMAKE_REFUSAL.MALFORMED, 'an unknown key is refused');
    await assert.rejects(matchMaker.createRoom('match', {}), (e: { code?: number }) => e.code === MATCHMAKE_REFUSAL.MALFORMED, 'no address, no key → refused');
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
});

const headers = (h: Record<string, string>) => new Headers(h);

test('S37.2 resolveClientIp: rightmost X-Forwarded-For by default; TRUSTED_IP_HEADER when set; X-Real-IP never', () => {
  assert.deepEqual(resolveClientIp(headers({ 'x-forwarded-for': '198.51.100.9' })), { ip: '198.51.100.9', source: 'x-forwarded-for-rightmost' });
  assert.deepEqual(resolveClientIp(headers({ 'x-forwarded-for': '6.6.6.6, 7.7.7.7 ,198.51.100.9' })).ip, '198.51.100.9', 'forged entries on the left are ignored');
  assert.equal(resolveClientIp(headers({ 'x-real-ip': '6.6.6.6' })).ip, null, 'X-Real-IP alone gives no address');
  assert.equal(resolveClientIp(headers({ 'x-real-ip': '6.6.6.6', 'x-forwarded-for': '198.51.100.9' })).ip, '198.51.100.9', 'and never outranks X-Forwarded-For');
  assert.deepEqual(resolveClientIp(headers({})), { ip: null, source: 'none' });
  assert.equal(resolveClientIp(headers({ 'x-forwarded-for': ' , ' })).ip, null);

  // A configured header is the only source — X-Forwarded-For is not a fallback when it is missing.
  const cf = 'cf-connecting-ip';
  assert.deepEqual(resolveClientIp(headers({ [cf]: '203.0.113.5', 'x-forwarded-for': '6.6.6.6, 198.51.100.9' }), cf), { ip: '203.0.113.5', source: 'trusted-header' });
  assert.deepEqual(resolveClientIp(headers({ 'x-forwarded-for': '198.51.100.9' }), cf), { ip: null, source: 'none' });
  assert.equal(resolveClientIp(headers({ 'x-custom': '6.6.6.6, 203.0.113.5' }), 'x-custom').ip, '203.0.113.5', 'a listed value: its rightmost entry');
  assert.equal(resolveClientIp(headers({ 'x-forwarded-for': 'a'.repeat(500) })).ip!.length, MAX_CLIENT_IP_LENGTH, 'a key is never longer than 64');

  const line = clientIpDebugLine(headers({ 'x-forwarded-for': '6.6.6.6, 198.51.100.9', 'x-real-ip': '6.6.6.6' }), { ip: '198.51.100.9', source: 'x-forwarded-for-rightmost' });
  assert.equal(line, '[client-ip] resolved="198.51.100.9" source=x-forwarded-for-rightmost x-forwarded-for="6.6.6.6, 198.51.100.9" cf-connecting-ip=null true-client-ip=null x-real-ip="6.6.6.6"');
});

test('S37.2 config: TRUSTED_IP_HEADER (lower-cased, X-Real-IP refused) and DEBUG_CLIENT_IP; both absent by default', () => {
  assert.deepEqual(readServerConfig({}), { port: 2567, production: false, allowedOrigins: [] });
  assert.equal(readServerConfig({ TRUSTED_IP_HEADER: ' CF-Connecting-IP ' }).trustedIpHeader, 'cf-connecting-ip');
  assert.throws(() => readServerConfig({ TRUSTED_IP_HEADER: 'X-Real-IP' }), /never trusted/);
  assert.throws(() => readServerConfig({ TRUSTED_IP_HEADER: 'bad header' }), /not a header name/);
  assert.equal(readServerConfig({ DEBUG_CLIENT_IP: '1' }).debugClientIp, true);
  assert.equal(readServerConfig({ DEBUG_CLIENT_IP: 'TRUE' }).debugClientIp, true);
  assert.equal(readServerConfig({ DEBUG_CLIENT_IP: '0' }).debugClientIp, undefined);
});

test('S37.2 server: forged X-Real-IP and leftmost X-Forwarded-For entries do not escape the per-address room count', async (t) => {
  const run = async (config: ServerConfig, send: (i: number) => Record<string, string>) => {
    const server = createMatchServer({ gracefullyShutdown: false, config, roomLimiter: new RoomCreationLimiter({ max: 2, windowMs: 60_000 }) });
    await server.listen(0);
    const base = `http://127.0.0.1:${boundPort(server)!}`;
    try {
      const statuses: number[] = [];
      for (let i = 0; i < 5; i++) {
        const res = await fetch(`${base}/matchmake/create/match`, { method: 'POST', headers: { origin: OK_ORIGIN, 'content-type': 'application/json', ...send(i) }, body: '{}' });
        await res.text();
        statuses.push(res.status);
      }
      return statuses;
    } finally {
      await server.gracefullyShutdown(false).catch(() => undefined);
    }
  };
  const capped = [200, 200, 429, 429, 429];

  // Default: a fresh forged X-Real-IP and leftmost X-Forwarded-For each time — all counted against the proxy's hop.
  assert.deepEqual(await run(PRODUCTION, (i) => ({ 'x-real-ip': `10.0.0.${i}`, 'x-forwarded-for': `10.1.0.${i}, 198.51.100.9` })), capped);
  // Configured header: forged X-Forwarded-For is ignored entirely; the trusted header is what is counted.
  const trusted: ServerConfig = { ...PRODUCTION, trustedIpHeader: 'cf-connecting-ip' };
  assert.deepEqual(await run(trusted, (i) => ({ 'cf-connecting-ip': '203.0.113.5', 'x-forwarded-for': `10.1.0.${i}`, 'x-real-ip': `10.0.0.${i}` })), capped);
  // …while different real addresses are counted separately.
  assert.deepEqual(await run(trusted, (i) => ({ 'cf-connecting-ip': `203.0.113.${i}` })), [200, 200, 200, 200, 200]);

  // DEBUG_CLIENT_IP: one line per matchmaking request, showing the chain it was resolved from.
  const info = mock.method(console, 'info', () => undefined);
  t.after(() => info.mock.restore());
  await run({ ...PRODUCTION, debugClientIp: true }, () => ({ 'x-forwarded-for': '6.6.6.6, 198.51.100.9' }));
  const lines = info.mock.calls.map((c) => String(c.arguments[0])).filter((l) => l.startsWith('[client-ip]'));
  assert.equal(lines.length, 5);
  assert.match(lines[0]!, /^\[client-ip\] resolved="198\.51\.100\.9" source=x-forwarded-for-rightmost x-forwarded-for="6\.6\.6\.6, 198\.51\.100\.9"/);
});

test('S37.2 limiterKey: IPv4 as it is; IPv6 by its /64 — addresses inside one /64 share a key, different /64s do not', () => {
  // IPv4: unchanged (a port is dropped).
  assert.equal(limiterKey('198.51.100.9'), '198.51.100.9');
  assert.equal(limiterKey('198.51.100.9:51234'), '198.51.100.9');
  assert.notEqual(limiterKey('198.51.100.9'), limiterKey('198.51.100.10'));

  // IPv6: the first four hextets, however the address is written.
  const key = '2405:201:abcd:12::/64';
  for (const a of ['2405:201:abcd:12:1:2:3:4', '2405:0201:ABCD:0012:ffff:ffff:ffff:ffff', '2405:201:abcd:12::1', '2405:201:abcd:12::', '[2405:201:abcd:12::99]:443', '2405:201:abcd:12::5%eth0', '2405:201:abcd:12:0:0:1.2.3.4']) {
    assert.equal(limiterKey(a), key, a);
  }
  assert.notEqual(limiterKey('2405:201:abcd:13::1'), key, 'the next /64 is another key');
  assert.notEqual(limiterKey('2405:201:abce:12::1'), key);
  assert.equal(limiterKey('::1'), '0:0:0:0::/64');
  assert.equal(limiterKey('2405::1'), '2405:0:0:0::/64');
  assert.equal(limiterKey('::ffff:198.51.100.9'), '198.51.100.9', 'IPv4-mapped IPv6 is the IPv4 address');

  // Not an address: kept as it is (still one key per value), never thrown on.
  for (const junk of ['unknown', '2405:201::abcd::1', '1:2:3:4:5:6:7:8:9', '300.1.1.1', 'g::1']) assert.equal(limiterKey(junk), junk.toLowerCase(), junk);
  assert.equal(resolveClientIp(headers({ 'x-forwarded-for': '6.6.6.6, 2405:201:abcd:12:aaaa:bbbb:cccc:dddd' })).ip, key, 'resolveClientIp returns the key');
});

test('S37.2 server: rotating IPv6 addresses inside one /64 share one bucket; a different /64 has its own', async () => {
  const server = createMatchServer({ gracefullyShutdown: false, config: { ...PRODUCTION, trustedIpHeader: 'cf-connecting-ip' }, roomLimiter: new RoomCreationLimiter({ max: 2, windowMs: 60_000 }) });
  await server.listen(0);
  const base = `http://127.0.0.1:${boundPort(server)!}`;
  const create = async (address: string) => {
    const res = await fetch(`${base}/matchmake/create/match`, { method: 'POST', headers: { origin: OK_ORIGIN, 'content-type': 'application/json', 'cf-connecting-ip': address }, body: '{}' });
    await res.text();
    return res.status;
  };
  try {
    const sameSlash64 = [];
    for (let i = 1; i <= 4; i++) sameSlash64.push(await create(`2405:201:abcd:12:${i.toString(16)}:${(i * 7919).toString(16)}:0:${i}`));
    assert.deepEqual(sameSlash64, [200, 200, 429, 429], 'a fresh address each time, one /64 → one bucket');
    assert.deepEqual([await create('2405:201:abcd:13::1'), await create('2405:201:abcd:13::2')], [200, 200], 'another /64 is counted separately');
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
});

test('S37.2 MissingIpHeaderWarner: the first missing header warns at once, then at most once a minute, with a count', () => {
  assert.equal(MISSING_IP_HEADER_WARN_INTERVAL_MS, 60_000);
  let now = 0;
  const w = new MissingIpHeaderWarner(MISSING_IP_HEADER_WARN_INTERVAL_MS, () => now);
  const first = w.missing('cf-connecting-ip');
  assert.match(first!, /^\[client-ip\] WARNING: TRUSTED_IP_HEADER is "cf-connecting-ip" but a matchmaking request arrived without it/);
  assert.doesNotMatch(first!, /more such/, 'nothing suppressed yet');
  now = 10_000;
  assert.equal(w.missing('cf-connecting-ip'), null);
  now = 59_999;
  assert.equal(w.missing('cf-connecting-ip'), null, 'still inside the minute');
  now = 60_000;
  assert.match(w.missing('cf-connecting-ip')!, /\(2 more such requests since the last warning\.\)$/);
  now = 60_001;
  assert.equal(w.missing('cf-connecting-ip'), null);
  now = 125_000;
  assert.match(w.missing('cf-connecting-ip')!, /\(1 more such request since the last warning\.\)$/);
});

test('S37.2 server: TRUSTED_IP_HEADER set but missing from requests → one warning, not one per request; none when present or unset', async (t) => {
  const warn = mock.method(console, 'warn', () => undefined);
  t.after(() => warn.mock.restore());
  const warnings = () => warn.mock.calls.map((c) => String(c.arguments[0])).filter((l) => l.startsWith('[client-ip] WARNING'));
  const run = async (config: ServerConfig, send: Record<string, string>, n: number) => {
    const server = createMatchServer({ gracefullyShutdown: false, config, roomLimiter: new RoomCreationLimiter({ max: 100, windowMs: 60_000 }) });
    await server.listen(0);
    const base = `http://127.0.0.1:${boundPort(server)!}`;
    try {
      for (let i = 0; i < n; i++) {
        const res = await fetch(`${base}/matchmake/create/match`, { method: 'POST', headers: { origin: OK_ORIGIN, 'content-type': 'application/json', ...send }, body: '{}' });
        await res.text();
      }
    } finally {
      await server.gracefullyShutdown(false).catch(() => undefined);
    }
  };
  const trusted: ServerConfig = { ...PRODUCTION, trustedIpHeader: 'cf-connecting-ip' };
  await run(trusted, { 'cf-connecting-ip': '203.0.113.5' }, 3);
  assert.equal(warnings().length, 0, 'header present: no warning');
  await run(PRODUCTION, { 'x-forwarded-for': '198.51.100.9' }, 3);
  await run(PRODUCTION, {}, 3);
  assert.equal(warnings().length, 0, 'TRUSTED_IP_HEADER unset: no warning, even with no address');
  await run(trusted, { 'x-forwarded-for': '198.51.100.9', 'cf-connecting-ip': ' ' }, 5);
  assert.equal(warnings().length, 1, 'five requests without a usable value → one warning');
  assert.match(warnings()[0]!, /"cf-connecting-ip"/);
  assert.doesNotMatch(warnings()[0]!, /198\.51\.100\.9/, 'the warning carries no address');
});

test('S37.3 MAX_ROOMS: the 101st concurrent room gets 503 (charged to nobody); disposing one frees a slot; a rematch is refused the same way', async () => {
  assert.equal(MAX_ROOMS, 100);
  // Same address throughout, allowed exactly MAX_ROOMS + 1 creations: had the 503 been charged, the create after the
  // freed slot would be its 102nd and get 429 instead of 200.
  const server = createMatchServer({ gracefullyShutdown: false, config: PRODUCTION, roomLimiter: new RoomCreationLimiter({ max: MAX_ROOMS + 1, windowMs: 600_000 }) });
  await server.listen(0);
  const base = `http://127.0.0.1:${boundPort(server)!}`;
  const create = async () => {
    const res = await fetch(`${base}/matchmake/create/match`, { method: 'POST', headers: { origin: OK_ORIGIN, 'content-type': 'application/json', 'x-forwarded-for': '198.51.100.9' }, body: '{}' });
    const body = (await res.json().catch(() => ({}))) as { roomId?: string; room?: { roomId?: string }; error?: string };
    return { status: res.status, roomId: body.roomId ?? body.room?.roomId, error: body.error };
  };
  try {
    assert.equal(liveRoomCount(), 0, 'nothing left over from earlier tests');
    const ids: string[] = [];
    for (let i = 0; i < MAX_ROOMS; i++) {
      const r = await create();
      assert.equal(r.status, 200, `room ${i + 1}`);
      ids.push(r.roomId!);
    }
    assert.equal(liveRoomCount(), MAX_ROOMS);

    const refused = await create();
    assert.equal(refused.status, MATCHMAKE_REFUSAL.SERVER_FULL, 'the 101st → 503');
    assert.equal(refused.error, 'Server is full — try again shortly.');
    assert.equal(liveRoomCount(), MAX_ROOMS, 'a refused room never holds a slot');

    // A server-made rematch room is refused too (createRematch's catch → session.rematchFailed()).
    const { key } = prepareRematch({ humans: [{ playerId: 'p1', displayName: 'Ana' }], botNames: [], seatCount: 2 });
    await assert.rejects(matchMaker.createRoom('match', { rematchKey: key }), (e: { code?: number }) => e.code === MATCHMAKE_REFUSAL.SERVER_FULL);

    await matchMaker.getLocalRoomById(ids[0]!)!.disconnect();
    assert.equal(liveRoomCount(), MAX_ROOMS - 1, 'disposing a room frees its slot');
    assert.equal((await create()).status, 200, 'and the slot can be used again — the 503 cost the address nothing');
    assert.equal((await create()).status, MATCHMAKE_REFUSAL.SERVER_FULL, 'full again');
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
  assert.equal(liveRoomCount(), 0, 'shutdown disposes every room and frees every slot');
});

/** A real room on a FakeClock the test drives (so a whole match can be played out on timeouts in a moment). */
class FakeClockRoom extends MatchRoom {
  static readonly clocks = new Map<string, FakeClock>();
  protected override createClock(): FakeClock {
    const clock = new FakeClock(7_000_000);
    FakeClockRoom.clocks.set(this.roomId, clock);
    return clock;
  }
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function waitFor<T>(fn: () => T | undefined, what: string, timeoutMs = 4000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await sleep(5);
  }
}
type Presence = { phase: string; rematch?: { starting: boolean } };

test('S37.3 a rematch refused at the cap reaches session.rematchFailed(): the player gets the "Play again" choice back, and it works once a slot is free', async () => {
  const server = createMatchServer({ gracefullyShutdown: false, roomClass: FakeClockRoom, config: { port: 0, production: false, allowedOrigins: [] } });
  await server.listen(0);
  const port = boundPort(server)!;
  try {
    assert.equal(liveRoomCount(), 0);
    // Ana plays a match with bots to the end (every turn timing out on the room's fake clock).
    const room = await new Client(`ws://127.0.0.1:${port}`).create('match', { displayName: 'Ana' });
    room.reconnection.enabled = false;
    const inbox: { type: string; payload: unknown }[] = [];
    room.onMessage('*', (type: string | number, payload: unknown) => inbox.push({ type: String(type), payload }));
    const presences = () => inbox.filter((m) => m.type === 'VIEW').map((m) => (m.payload as { envelope: { presence: Presence } }).envelope.presence);
    await waitFor(() => (inbox.some((m) => m.type === 'WELCOME') ? true : undefined), 'WELCOME');
    room.send('READY', { ready: true });
    room.send('START', { fillWithBots: true });
    await waitFor(() => (presences().at(-1)?.phase === 'playing' ? true : undefined), 'match started');
    const live = matchMaker.getLocalRoomById(room.roomId) as unknown as MatchRoom;
    const clock = FakeClockRoom.clocks.get(room.roomId)!;
    for (let i = 0; i < 20_000 && live.session.roomPhase !== 'finished'; i++) clock.advance(20_000);
    assert.equal(live.session.roomPhase, 'finished');
    await waitFor(() => (presences().at(-1)?.phase === 'finished' ? true : undefined), 'finished view');

    // Fill the server to the cap with other rooms.
    const fillers: string[] = [];
    while (liveRoomCount() < MAX_ROOMS) {
      const res = await fetch(`http://127.0.0.1:${port}/matchmake/create/match`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      const body = (await res.json()) as { roomId?: string; room?: { roomId?: string } };
      assert.equal(res.status, 200);
      fillers.push((body.roomId ?? body.room?.roomId)!);
    }

    // "Play again" — Ana is the only human, so it resolves at once; the rematch room is refused (503).
    const before = presences().length;
    room.send('REMATCH', { accept: true });
    await waitFor(() => (presences().slice(before).some((p) => p.rematch?.starting) ? true : undefined), 'rematch starting');
    const back = await waitFor(() => {
      const after = presences().slice(before);
      const startingAt = after.findIndex((p) => p.rematch?.starting);
      return startingAt >= 0 && after.slice(startingAt + 1).some((p) => p.phase === 'finished' && p.rematch === undefined) ? after.at(-1) : undefined;
    }, 'the choice reopened');
    assert.equal(back!.phase, 'finished', 'still the finished match — its results and choice, not a dead end');
    assert.equal(back!.rematch, undefined, 'no rematch in progress: "Play again" is offered again');
    assert.equal(live.session.rematchEndsAt, null, 'session.rematchFailed() cleared the attempt');
    assert.equal(inbox.some((m) => m.type === 'REMATCH_READY'), false, 'no ticket to a room that does not exist');
    assert.equal(liveRoomCount(), MAX_ROOMS, 'the refused rematch room holds no slot');

    // Once a slot frees up, the same choice works.
    await matchMaker.getLocalRoomById(fillers[0]!)!.disconnect();
    room.send('REMATCH', { accept: true });
    const ready = await waitFor(() => inbox.find((m) => m.type === 'REMATCH_READY'), 'REMATCH_READY');
    assert.equal(typeof (ready.payload as { roomId: string }).roomId, 'string');
    await room.leave().catch(() => undefined);
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
});

test('S37.4 lobby timeout: a room still in its lobby 20 minutes after creation is closed (its player is disconnected, its slot freed); a started match is not', async () => {
  assert.equal(LOBBY_TIMEOUT_MS, 20 * 60_000);
  const server = createMatchServer({ gracefullyShutdown: false, roomClass: FakeClockRoom, config: { port: 0, production: false, allowedOrigins: [] } });
  await server.listen(0);
  const port = boundPort(server)!;
  const open = async (name: string) => {
    const room = await new Client(`ws://127.0.0.1:${port}`).create('match', { displayName: name });
    room.reconnection.enabled = false;
    const leaves: number[] = [];
    const inbox: string[] = [];
    room.onLeave((code: number) => leaves.push(code));
    room.onMessage('*', (type: string | number) => inbox.push(String(type)));
    await waitFor(() => (inbox.includes('WELCOME') ? true : undefined), 'WELCOME');
    return { room, leaves, inbox, clock: FakeClockRoom.clocks.get(room.roomId)!, live: () => matchMaker.getLocalRoomById(room.roomId) as unknown as MatchRoom | undefined };
  };
  try {
    // A lobby waiting on a friend who never comes.
    const lobby = await open('Ana');
    assert.equal(liveRoomCount(), 1);
    lobby.clock.advance(LOBBY_TIMEOUT_MS - 1);
    await sleep(50);
    assert.ok(lobby.live(), 'still open a moment before 20 minutes');
    assert.equal(lobby.leaves.length, 0);
    lobby.clock.advance(1);
    await waitFor(() => (lobby.live() === undefined ? true : undefined), 'lobby disposed at the timeout');
    await waitFor(() => (lobby.leaves.length > 0 ? true : undefined), 'its player told the room is gone');
    assert.equal(liveRoomCount(), 0, 'its slot is free');

    // A match that started inside the 20 minutes runs on past them.
    const match = await open('Ben');
    match.clock.advance(LOBBY_TIMEOUT_MS - 60_000); // starts at 19 minutes
    match.room.send('READY', { ready: true });
    match.room.send('START', { fillWithBots: true });
    await waitFor(() => (match.live()?.session.roomPhase === 'playing' ? true : undefined), 'match started');
    match.clock.advance(2 * 60_000); // 21 minutes after creation (too soon for the match itself to have ended)
    await sleep(50);
    assert.ok(match.live(), 'a started match is never closed by the lobby timeout');
    assert.equal(match.live()!.session.roomPhase, 'playing');
    assert.equal(match.leaves.length, 0);
    await match.room.leave().catch(() => undefined);
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
});

test('S37.5 the limiter map is bounded: expired addresses go first, then the least recently seen; the count itself is unchanged', () => {
  assert.equal(MAX_TRACKED_ADDRESSES, 10_000);
  let now = 0;
  const l = new RoomCreationLimiter({ max: 2, windowMs: 1000, maxKeys: 3 }, () => now);
  for (const k of ['a', 'b', 'c']) assert.equal(l.tryCreate(k), true);
  assert.equal(l.size, 3);
  assert.equal(l.tryCreate('a'), true, 'a is seen again — now the most recent');
  assert.equal(l.tryCreate('d'), true);
  assert.equal(l.size, 3, 'never past the cap');
  // b was the least recently seen (a was touched after it), so b went; a and c are still counted.
  assert.equal(l.tryCreate('a'), false, 'a kept its count: 2 of 2 used');
  assert.equal(l.tryCreate('c'), true, 'c kept its count: 2 of 2 now');
  assert.equal(l.tryCreate('c'), false);
  assert.equal(l.tryCreate('b'), true, 'b was forgotten — it starts afresh (never refused because of the cap)');

  // Expired addresses are dropped before any active one.
  now = 5_000;
  const m = new RoomCreationLimiter({ max: 1, windowMs: 1000, maxKeys: 3 }, () => now);
  m.tryCreate('old1');
  m.tryCreate('old2');
  now = 5_900;
  m.tryCreate('fresh');
  now = 6_500; // old1 and old2 have left the window; fresh has not
  m.tryCreate('new');
  assert.equal(m.size, 2, 'both expired addresses dropped, not the stalest active one');
  assert.equal(m.tryCreate('fresh'), false, 'fresh still counted');

  // A flood of distinct addresses, all inside the window, at the real cap.
  now = 0;
  const big = new RoomCreationLimiter(undefined, () => now);
  for (let i = 0; i < 50_000; i++) big.tryCreate(`2405:${(i >> 16).toString(16)}:${(i & 0xffff).toString(16)}:0::/64`);
  assert.equal(big.size, MAX_TRACKED_ADDRESSES);
  assert.equal(big.tryCreate('198.51.100.9'), true, 'a new address is still served');
});
