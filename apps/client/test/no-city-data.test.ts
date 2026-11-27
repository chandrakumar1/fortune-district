/**
 * S6 guard: engine names are the single display name for a district. The
 * client-only city/country/flag layer (boardLocations.ts) was removed; this
 * asserts no city data, and no code path for it, remains anywhere in the
 * client source.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const src = resolve(root, 'src');

function files(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...files(p));
    else if (/\.(tsx?|css|html)$/.test(entry.name)) out.push(p);
  }
  return out;
}

const sources = [...files(src), resolve(root, 'index.html')].map((f) => ({ f, text: readFileSync(f, 'utf8') }));

// The 18 cities and their countries the removed layer painted over the board.
const CITIES = ['Copenhagen', 'Singapore', 'Tokyo', 'Pittsburgh', 'Reykjavik', 'Zurich', 'Vancouver', 'Tel Aviv', 'Rio de Janeiro', 'Essen', 'Nairobi', 'Seoul', 'Auckland', 'San Francisco', 'Dubai', 'Rotterdam', 'Oslo', 'Toulouse'];
const COUNTRIES = ['Denmark', 'Japan', 'Iceland', 'Switzerland', 'Canada', 'Israel', 'Brazil', 'Germany', 'Kenya', 'South Korea', 'New Zealand', 'UAE', 'Netherlands', 'Norway', 'France'];

test('S6: the city table module is gone', () => {
  assert.equal(existsSync(resolve(src, 'game', 'boardLocations.ts')), false);
});

test('S6: no client source file imports or calls the city layer', () => {
  for (const { f, text } of sources) {
    assert.ok(!/boardLocations|locationFor|TileLocation/.test(text), `${f} still references the city layer`);
    assert.ok(!/\.location\?\.|tile\.location\b|location\.city|location\.country|location\.flag/.test(text), `${f} still reads location data`);
    assert.ok(!/context-card-country/.test(text), `${f} still has the context card country line`);
  }
});

test('S6: no city or country name appears anywhere in the client source', () => {
  for (const { f, text } of sources) {
    for (const name of [...CITIES, ...COUNTRIES]) {
      assert.ok(!new RegExp(`\\b${name}\\b`).test(text), `${f} still contains "${name}"`);
    }
  }
});

test('S6: no flag emoji (regional-indicator pairs) remains in the client source', () => {
  for (const { f, text } of sources) {
    assert.ok(!/[\u{1F1E6}-\u{1F1FF}]{2}/u.test(text), `${f} still contains a flag emoji`);
  }
});
