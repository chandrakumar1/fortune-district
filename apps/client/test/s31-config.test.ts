/**
 * S31 — the server endpoint is build-time configuration (src/config.ts): localhost by default in development; a
 * production build requires VITE_SERVER_URL and it must be wss:// (vite.config.ts fails the build otherwise).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { DEV_SERVER_URL, SERVER_URL, resolveServerUrl } from '../src/config.ts';

test('S31 endpoint: development defaults to localhost; an explicit ws:// or wss:// URL is used as given', () => {
  assert.equal(DEV_SERVER_URL, 'ws://localhost:2567');
  assert.equal(resolveServerUrl({}, DEV_SERVER_URL), 'ws://localhost:2567');
  assert.equal(resolveServerUrl({ VITE_SERVER_URL: 'ws://192.168.1.20:2567' }, DEV_SERVER_URL), 'ws://192.168.1.20:2567');
  assert.equal(resolveServerUrl({ VITE_SERVER_URL: ' wss://fd.example.fly.dev/ ' }, DEV_SERVER_URL), 'wss://fd.example.fly.dev');
  assert.equal(SERVER_URL, DEV_SERVER_URL, 'outside Vite (tests), nothing connects; the default stands');
});

test('S31 endpoint: a production build requires a wss:// URL — never localhost by default, never ws://', () => {
  assert.throws(() => resolveServerUrl({ PROD: true }, DEV_SERVER_URL), /VITE_SERVER_URL is required/);
  assert.throws(() => resolveServerUrl({ PROD: true, VITE_SERVER_URL: 'ws://fd.example.com' }, DEV_SERVER_URL), /must use wss:\/\//);
  assert.throws(() => resolveServerUrl({ PROD: true, VITE_SERVER_URL: 'https://fd.example.com' }, DEV_SERVER_URL), /ws:\/\/ or wss:\/\//);
  assert.throws(() => resolveServerUrl({ VITE_SERVER_URL: 'wss://fd.example.com/?x=1' }, DEV_SERVER_URL), /query/);
  assert.equal(resolveServerUrl({ PROD: true, VITE_SERVER_URL: 'wss://fd.example.fly.dev' }, ''), 'wss://fd.example.fly.dev');
});

test('S31 wiring: App connects to SERVER_URL (no hardcoded endpoint); the build runs the same check', () => {
  const src = resolve(import.meta.dirname, '..');
  const app = readFileSync(resolve(src, 'src', 'App.tsx'), 'utf8');
  assert.match(app, /createColyseusClient\(SERVER_URL\)/);
  assert.ok(!app.includes('localhost:2567'));
  const vite = readFileSync(resolve(src, 'vite.config.ts'), 'utf8');
  assert.match(vite, /if \(command === 'build'\)[\s\S]*resolveServerUrl\(\{ PROD: mode === 'production'/);
});
