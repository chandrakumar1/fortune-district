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
 */
import { mock, test } from 'node:test';
import assert from 'node:assert/strict';

import { matchMaker } from '@colyseus/core';

import { readServerConfig } from '../src/config.ts';
import type { ServerConfig } from '../src/config.ts';
import { MAX_CLIENT_IP_LENGTH, MISSING_IP_HEADER_WARN_INTERVAL_MS, MissingIpHeaderWarner, RoomCreationLimiter, clientIpDebugLine, limiterKey, resolveClientIp } from '../src/limits.ts';
import { MATCHMAKE_REFUSAL, prepareRematch } from '../src/match-room.ts';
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
