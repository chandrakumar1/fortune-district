/**
 * Static guards (Stage B plan §10): dependency direction, no simulator/hot-seat
 * imports, Math.random absent, wall-clock and timers confined to clock.ts,
 * crypto randomness confined to session.ts, engine still dependency-free.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const src = resolve(here, '..', 'src');
const repo = resolve(here, '..', '..', '..');

function sources(): { name: string; text: string }[] {
  return readdirSync(src)
    .filter((f) => f.endsWith('.ts'))
    .map((f) => ({ name: f, text: readFileSync(join(src, f), 'utf8') }));
}

const IMPORT_RE = /^\s*(?:import|export)\s[^'"]*?from\s+['"]([^'"]+)['"]/gm;

test('guards: server imports only ./, node:*, @colyseus/core|ws-transport; never simulator (beyond the S9c bot surface), hotseat or the engine/protocol path directly', () => {
  for (const { name, text } of sources()) {
    for (const m of text.matchAll(IMPORT_RE)) {
      const spec = m[1]!;
      const ok =
        spec.startsWith('./') ||
        spec.startsWith('node:') ||
        spec === '@colyseus/core' ||
        spec === '@colyseus/ws-transport' ||
        (name === 'engine.ts' && spec === '@fortune-district/engine-v2') ||
        (name === 'protocol.ts' && spec === '@fortune-district/protocol') ||
        // S9c (owner-approved): live bots — ONLY bots.ts, ONLY the simulator's engine-v2 bot surface (`/v2`).
        (name === 'bots.ts' && spec === '@fortune-district/simulator/v2');
      assert.ok(ok, `${name} imports ${spec}`);
      const sanctionedBots = name === 'bots.ts' && spec === '@fortune-district/simulator/v2';
      assert.ok(sanctionedBots || !/simulator|hotseat|packages\/engine|packages\/protocol/.test(spec), `${name} must not import ${spec}`);
    }
    if (name !== 'bots.ts') assert.ok(!text.includes('@fortune-district/simulator'), `${name} bypasses bots.ts`);
    if (name !== 'engine.ts') assert.ok(!text.includes('@fortune-district/engine'), `${name} bypasses engine.ts`);
    if (name !== 'protocol.ts') assert.ok(!text.includes('@fortune-district/protocol'), `${name} bypasses protocol.ts`);
  }
});

test('guards: no Math.random anywhere in apps/server/src', () => {
  for (const { name, text } of sources()) assert.ok(!text.includes('Math.random'), `${name} uses Math.random`);
});

test('guards: Date.now / setTimeout / setInterval / performance.now only in clock.ts', () => {
  for (const { name, text } of sources()) {
    if (name === 'clock.ts') continue;
    for (const needle of ['Date.now', 'new Date', 'setTimeout(', 'setInterval(', 'performance.now']) {
      // Type references to the Clock interface method are fine; direct global calls are not.
      const direct = new RegExp(`(^|[^.\\w])${needle.replace('(', '\\(').replace('.', '\\.')}`, 'm');
      assert.ok(!direct.test(text), `${name} touches the wall clock via ${needle}`);
    }
  }
});

test('guards: node:crypto randomness only in session.ts', () => {
  for (const { name, text } of sources()) {
    if (name === 'session.ts') continue;
    assert.ok(!/randomBytes|randomInt|randomUUID|node:crypto/.test(text), `${name} uses crypto randomness`);
  }
});

test('guards: MatchSession has no Colyseus import; the live engine package still has zero runtime dependencies', () => {
  const ms = readFileSync(join(src, 'match-session.ts'), 'utf8');
  assert.ok(!ms.includes('colyseus'), 'match-session.ts must not import Colyseus');
  // Stage 3: the server now actually imports @fortune-district/engine-v2 (via engine.ts), so this guard's real
  // intent — "the live engine package has zero runtime dependencies" — now checks engine-v2, not the no-longer-live
  // v0.1 package. @fortune-district/engine itself is untouched and still has zero dependencies too, but it is no
  // longer what apps/server actually runs, so it is not what this guard needs to verify.
  const enginePkg = JSON.parse(readFileSync(join(repo, 'packages', 'engine-v2', 'package.json'), 'utf8')) as { dependencies?: unknown };
  assert.equal(enginePkg.dependencies, undefined);
  const serverPkg = JSON.parse(readFileSync(join(repo, 'apps', 'server', 'package.json'), 'utf8')) as { dependencies: Record<string, string> };
  // express@5.2.1 is present ONLY because @colyseus/ws-transport@0.18.2 imports it unconditionally at module load
  // (declared optional peer, eager import). Our bootstrap never passes `express` to Server; no code here imports it.
  // S9c (owner-approved): @fortune-district/simulator, for the live engine-v2 bots only (imported solely via bots.ts).
  // S32 (owner-approved): @fortune-district/protocol, the wire contract — always imported (solely via protocol.ts),
  // previously undeclared and resolved only through workspace hoisting, so a server-only install lacked it.
  assert.deepEqual(Object.keys(serverPkg.dependencies).sort(), ['@colyseus/core', '@colyseus/schema', '@colyseus/ws-transport', '@fortune-district/engine-v2', '@fortune-district/protocol', '@fortune-district/simulator', 'express']);
  assert.equal(serverPkg.dependencies['express'], '5.2.1');
  for (const { name, text } of sources()) assert.ok(!/from ['"]express['"]/.test(text), `${name} must not import express`);
});
