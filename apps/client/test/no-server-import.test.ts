/**
 * Dependency-direction guard (R6 / Phase 4 Slice 1 requirement 10): the
 * client consumes the wire contract only through @fortune-district/protocol
 * and must never import apps/server or @fortune-district/server.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const here = resolve(import.meta.dirname);
const src = resolve(here, '..', 'src');

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(p));
    else if (/\.tsx?$/.test(entry.name)) out.push(p);
  }
  return out;
}

test('guard: apps/client/src never imports apps/server or @fortune-district/server', () => {
  for (const f of files(src)) {
    const text = readFileSync(f, 'utf8');
    assert.ok(!text.includes('@fortune-district/server'), `${f} imports @fortune-district/server`);
    assert.ok(!/apps\/server/.test(text), `${f} references apps/server`);
  }
});

test('guard: apps/client/package.json does not depend on @fortune-district/server', () => {
  const pkg = JSON.parse(readFileSync(resolve(here, '..', 'package.json'), 'utf8')) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
  assert.ok(!('@fortune-district/server' in (pkg.dependencies ?? {})), 'package.json dependencies must not include @fortune-district/server');
  assert.ok(!('@fortune-district/server' in (pkg.devDependencies ?? {})), 'package.json devDependencies must not include @fortune-district/server');
});
