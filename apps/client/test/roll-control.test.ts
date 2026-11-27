/**
 * S1 roll-control consolidation guard: the right ActionPanel's Roll Dice
 * button is the ONLY roll control. The centre board panel (Phaser
 * BoardScene) must render no roll button and expose no roll-request hook,
 * while still presenting the dice tumble via `beginRollPresentation()`.
 *
 * BoardScene needs a real Phaser/canvas runtime that node:test can't
 * provide, so (like no-server-import.test.ts) these are source-level checks.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');
/** Source with block and line comments removed, so prose mentioning the ActionPanel's Roll Dice button can't trip the checks. */
const code = (rel: string): string => read(rel).replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

test('S1: the centre board panel (BoardScene) renders no roll button', () => {
  const scene = code('game/BoardScene.ts');
  assert.ok(!/roll dice|rolling…/i.test(scene), 'BoardScene must not render a roll-button label');
  assert.ok(!/rollButton/i.test(scene), 'BoardScene must not build a roll button object');
  assert.ok(!/onRollRequest/i.test(scene), 'BoardScene must not be able to request a roll');
});

test('S1: the board has no roll-request wiring from React (BoardGame / BoardHost)', () => {
  for (const rel of ['game/BoardGame.ts', 'game/BoardHost.tsx']) {
    assert.ok(!/onRollRequest/i.test(read(rel)), `${rel} must not wire a board roll request`);
  }
});

test('S1: the centre dice still tumble — the presentation hook stays wired end to end', () => {
  assert.match(read('game/BoardScene.ts'), /beginRollPresentation\(\): void \{[\s\S]*?this\.#startTumble\(\);/);
  assert.match(read('game/BoardGame.ts'), /beginRollPresentation: \(\) => scene\.beginRollPresentation\(\)/);
  assert.match(read('game/BoardHost.tsx'), /if \(rollRequested\) handleRef\.current\?\.beginRollPresentation\(\);/);
});

test('S1: App.tsx has exactly one Roll Dice button, and handleRollRequest is reached only through it', () => {
  const app = read('App.tsx');
  assert.equal((app.match(/roll-dice-button/g) ?? []).length, 1, 'exactly one roll-dice-button element');
  assert.equal((app.match(/onClick=\{onRoll\}/g) ?? []).length, 1, 'exactly one onClick={onRoll}');
  assert.equal((app.match(/=\{handleRollRequest\}/g) ?? []).length, 1, 'handleRollRequest is passed to exactly one place (ActionPanel onRoll)');
  assert.match(app, /onRoll=\{handleRollRequest\}/);
});
