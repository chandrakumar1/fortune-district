/**
 * S31 — production readiness: configuration from the environment (port, origin allowlist — required in production),
 * the origin rules, the per-address room-creation limiter, and a real server: /health, the matchmaking gate (origin,
 * body size), CORS that names only allowed origins, the WebSocket upgrade's origin check, and the room cap.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { request } from 'node:http';

import { isOriginAllowed, normalizeOrigin, readServerConfig } from '../src/config.ts';
import type { ServerConfig } from '../src/config.ts';
import { MAX_HTTP_BODY_BYTES, MAX_MESSAGE_BYTES, ROOM_CREATION_LIMIT, RoomCreationLimiter } from '../src/limits.ts';
import { MATCHMAKE_REFUSAL } from '../src/match-room.ts';
import { boundPort, createMatchServer } from '../src/server.ts';

test('S31 config: PORT from the environment; development needs nothing; production requires https ALLOWED_ORIGINS', () => {
  assert.deepEqual(readServerConfig({}), { port: 2567, production: false, allowedOrigins: [] });
  assert.equal(readServerConfig({ PORT: '8080' }).port, 8080);
  assert.throws(() => readServerConfig({ PORT: 'eighty' }), /PORT/);
  assert.throws(() => readServerConfig({ NODE_ENV: 'production' }), /ALLOWED_ORIGINS is required/);
  assert.throws(() => readServerConfig({ NODE_ENV: 'production', ALLOWED_ORIGINS: 'http://play.example.com' }), /must be https/);
  assert.throws(() => readServerConfig({ ALLOWED_ORIGINS: 'https://play.example.com/game' }), /not an origin/);
  const prod = readServerConfig({ NODE_ENV: 'production', PORT: '3000', ALLOWED_ORIGINS: ' https://Play.Example.com/ , https://fd.pages.dev ' });
  assert.deepEqual(prod, { port: 3000, production: true, allowedOrigins: ['https://play.example.com', 'https://fd.pages.dev'] });
  assert.equal(normalizeOrigin('ftp://x.example'), null);
});

test('S31 origins: development allows localhost and no-Origin requests; production only the listed origins', () => {
  const dev: ServerConfig = readServerConfig({});
  for (const o of ['http://localhost:5173', 'http://127.0.0.1:4173', 'https://localhost', null, undefined]) assert.equal(isOriginAllowed(o, dev), true, String(o));
  assert.equal(isOriginAllowed('https://evil.example', dev), false);
  const prod = readServerConfig({ NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://play.example.com' });
  assert.equal(isOriginAllowed('https://play.example.com', prod), true);
  assert.equal(isOriginAllowed('https://PLAY.example.com/', prod), true, 'normalised');
  for (const o of ['http://play.example.com', 'https://evil.example', 'http://localhost:5173', null, '', 'null']) assert.equal(isOriginAllowed(o, prod), false, String(o));
});

test('S31 limits: the chosen values; the room-creation limiter is a sliding window per address', () => {
  assert.equal(MAX_MESSAGE_BYTES, 4096);
  assert.equal(MAX_HTTP_BODY_BYTES, 8192);
  assert.deepEqual(ROOM_CREATION_LIMIT, { max: 30, windowMs: 600_000 });
  let now = 0;
  const limiter = new RoomCreationLimiter({ max: 3, windowMs: 1000 }, () => now);
  assert.deepEqual([1, 2, 3, 4].map(() => limiter.tryCreate('a')), [true, true, true, false]);
  assert.equal(limiter.tryCreate('b'), true, 'another address is unaffected');
  now = 999;
  assert.equal(limiter.tryCreate('a'), false);
  now = 1000;
  assert.equal(limiter.tryCreate('a'), true, 'the oldest creation has left the window');
});

function upgrade(port: number, origin: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path: '/', headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==', 'Sec-WebSocket-Version': '13', Origin: origin } });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 0);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}

test('S31 server: /health; the gate refuses foreign origins and oversized bodies; CORS names only allowed origins; WebSocket origin check; room cap → 429', async () => {
  const config: ServerConfig = { port: 0, production: true, allowedOrigins: ['https://play.example.com'] };
  const server = createMatchServer({ gracefullyShutdown: false, config, roomLimiter: new RoomCreationLimiter({ max: 2, windowMs: 60_000 }) });
  await server.listen(0);
  const port = boundPort(server)!;
  const base = `http://127.0.0.1:${port}`;
  const ok = 'https://play.example.com';
  const post = (path: string, origin: string | null, body = '{}') => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) }, body });
  try {
    const health = await fetch(`${base}/health`);
    assert.equal(health.status, 200);
    assert.equal(((await health.json()) as { status: string }).status, 'ok');
    assert.equal((await fetch(`${base}/health`, { method: 'HEAD' })).status, 200);
    assert.equal((await fetch(`${base}/__healthcheck`)).status, 200, 'Colyseus’s own check still answers');

    assert.equal((await post('/matchmake/joinOrCreate/match', 'https://evil.example')).status, 403);
    assert.equal((await post('/matchmake/joinOrCreate/match', null)).status, 403, 'production: no Origin, no entry');
    assert.equal((await post('/matchmake/joinOrCreate/match', ok, JSON.stringify({ displayName: 'x'.repeat(MAX_HTTP_BODY_BYTES) }))).status, 413);

    const first = await post('/matchmake/create/match', ok, JSON.stringify({ displayName: 'Ana' }));
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('access-control-allow-origin'), ok);
    assert.equal((await post('/matchmake/create/match', ok)).status, 200);
    const third = await post('/matchmake/create/match', ok);
    assert.equal(third.status, MATCHMAKE_REFUSAL.ROOM_LIMIT, 'the third room from this address in the window is refused');
    assert.match(await third.text(), /Too many new rooms/);

    const preflight = await fetch(`${base}/matchmake/create/match`, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } });
    assert.equal(preflight.headers.get('access-control-allow-origin'), null, 'never * and never a foreign origin');

    assert.equal(await upgrade(port, 'https://evil.example'), 401, 'WebSocket from a foreign origin refused at the handshake');
    assert.equal(await upgrade(port, ok), 101, 'an allowed origin completes the handshake');
  } finally {
    await server.gracefullyShutdown(false).catch(() => undefined);
  }
});
