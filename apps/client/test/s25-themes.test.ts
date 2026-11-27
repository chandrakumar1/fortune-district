/**
 * S25 — light and dark themes. The choice (Light / Dark / System) persists like mute and survives an unreadable store;
 * System follows prefers-color-scheme. The board's colour tables are live and refilled per theme, while the identity
 * colours (six categories, four seat fills) stay the same. The repaint and the switch are checked at source level.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { THEME_PREFS, THEME_STORAGE_KEY, readThemePref, resolveTheme, writeThemePref } from '../src/ui/controls.ts';
import { CATEGORY_COLOR, COLOR, SEAT_COLOR, SEAT_LINE, TEXT, applyBoardTheme, seatColorHex, seatFillHex } from '../src/game/boardStyles.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');

test('S25 preference: Light / Dark / System, default System, persisted like mute; an unreadable or unwritable store falls back safely', () => {
  assert.deepEqual([...THEME_PREFS], ['light', 'dark', 'system']);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(readThemePref(storage), 'system', 'nothing stored: System');
  writeThemePref('dark', storage);
  assert.equal(store.get(THEME_STORAGE_KEY), 'dark');
  assert.equal(readThemePref(storage), 'dark');
  store.set(THEME_STORAGE_KEY, 'neon');
  assert.equal(readThemePref(storage), 'system', 'an unknown value: System');
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.equal(readThemePref(broken), 'system');
  assert.doesNotThrow(() => writeThemePref('light', broken));
  assert.equal(readThemePref(null), 'system');
});

test('S25 System follows prefers-color-scheme; an explicit choice wins', () => {
  assert.equal(resolveTheme('system', true), 'dark');
  assert.equal(resolveTheme('system', false), 'light');
  assert.equal(resolveTheme('light', true), 'light');
  assert.equal(resolveTheme('dark', false), 'dark');
});

test('S25 board: the live tables flip between themes; category colours and seat FILLS never change; only seat 4 strokes in grey on dark', () => {
  const categories = { ...CATEGORY_COLOR };
  const fills = [...SEAT_COLOR];
  try {
    applyBoardTheme('light');
    const light = { felt: COLOR.boardSurface, card: COLOR.panel, ink: TEXT.ink, line: [...SEAT_LINE], hex: seatColorHex('p4') };
    applyBoardTheme('dark');
    assert.notEqual(COLOR.boardSurface, light.felt, 'a darker felt');
    assert.notEqual(COLOR.panel, light.card, 'deeper cards');
    assert.notEqual(TEXT.ink, light.ink, 'light ink');
    assert.equal(COLOR.pip, 0x262019, 'pips stay dark — the dice stay light');
    assert.deepEqual({ ...CATEGORY_COLOR }, categories);
    assert.deepEqual([...SEAT_COLOR], fills);
    assert.deepEqual(SEAT_LINE.slice(0, 3), fills.slice(0, 3), 'seats 1–3 stroke in their own colour in both themes');
    assert.notEqual(SEAT_LINE[3], fills[3], 'seat 4 (charcoal) strokes in grey on dark');
    assert.equal(seatFillHex('p4'), '#33363d', 'its fill (badges, chips) is still charcoal');
    assert.notEqual(seatColorHex('p4'), light.hex);
    assert.ok(COLOR.ringEdgeAlpha > 0, 'owner rings get a light edge on dark cards');
    applyBoardTheme('light');
    assert.equal(COLOR.boardSurface, light.felt);
    assert.deepEqual([...SEAT_LINE], light.line);
    assert.equal(COLOR.ringEdgeAlpha, 0);
  } finally {
    applyBoardTheme('light');
  }
});

test('S25 board repaint: swap the tables, then the existing redraws — tiles, pawn visuals, the hub; walks and tumbles untouched', () => {
  const game = read('game/BoardGame.ts');
  assert.match(game, /setTheme: \(theme\) => \{\s*applyBoardTheme\(theme\);\s*scene\.applyTheme\(\);\s*\}/);
  const scene = read('game/BoardScene.ts');
  const body = scene.slice(scene.indexOf('  applyTheme(): void {'), scene.indexOf('  /** S12: highlight one district'));
  for (const call of ['this.cameras.main.setBackgroundColor(COLOR.boardSurface);', 'this.#redrawTiles();', 'this.#renderTokenVisual(container, token);', 'this.#positionCenterHud();', 'this.#updateCenterHud();']) assert.ok(body.includes(call), call);
  assert.ok(!/setPosition|tweens\.add|#gate\./.test(body), 'never moves a pawn, starts a tween or touches the movement gate');
  assert.match(read('game/BoardHost.tsx'), /useEffect\(\(\) => \{\s*handleRef\.current\?\.setTheme\(theme\);\s*\}, \[theme\]\);/);
});

test('S25 switch: three options in the top bar beside mute; the theme applies before the first render; dark tokens exist', () => {
  const app = read('App.tsx');
  assert.match(app, /\{themePref && onThemeChange && <ThemeSwitch pref=\{themePref\} onChange=\{onThemeChange\} \/>\}\s*\{onToggleMute && \(/);
  assert.match(app, /role="radiogroup" aria-label="Colour theme"/);
  assert.match(app, /theme=\{theme\.resolved\}/);
  assert.match(read('main.tsx'), /initTheme\(\);[\s\S]*createRoot\(root\)/);
  const css = read('theme.css');
  const dark = css.slice(css.indexOf(":root[data-theme='dark'] {"), css.indexOf('}', css.indexOf(":root[data-theme='dark'] {")));
  for (const token of ['--bg', '--surface', '--surface-raised', '--surface-sunk', '--border', '--text', '--text-dim', '--accent', '--danger', '--gold-ink', '--low-time', '--table-glow', '--ink-tint']) assert.match(dark, new RegExp(`\\n\\s*${token}:`), token);
  assert.match(dark, /color-scheme: dark;/);
});
