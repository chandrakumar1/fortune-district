/**
 * S4: minimum dice tumble duration. Tests the pure decisions in diceTumble.ts
 * (no Phaser, no canvas) plus source-level checks that BoardScene uses them and
 * keeps the S3 safety behaviour.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { authoritativeSettleDice, MIN_TUMBLE_MS, planSettle } from '../src/game/diceTumble.ts';
import type { AuthoritativeRoll } from '../src/game/diceTumble.ts';

test('S4: the minimum tumble is 600ms', () => {
  assert.equal(MIN_TUMBLE_MS, 600);
});

// --- result arrives before the minimum: tumble continues ---------------------

test('S4 before minimum: a result arriving 5ms after the click keeps tumbling for the remaining 595ms', () => {
  assert.deepEqual(planSettle(1000, 1005), { kind: 'defer', delayMs: 595 });
});

test('S4 before minimum: a result arriving 599ms after the click still waits the last 1ms', () => {
  assert.deepEqual(planSettle(1000, 1599), { kind: 'defer', delayMs: 1 });
});

test('S4 before minimum: the deferred settle lands exactly MIN_TUMBLE_MS after the click, whenever the result arrived', () => {
  for (const arrivedAfter of [0, 3, 120, 450, 599]) {
    const plan = planSettle(0, arrivedAfter);
    assert.equal(plan.kind, 'defer');
    if (plan.kind === 'defer') assert.equal(arrivedAfter + plan.delayMs, MIN_TUMBLE_MS);
  }
});

// --- result arrives at/after the minimum: settles immediately ----------------

test('S4 after minimum: a result arriving exactly at 600ms settles immediately', () => {
  assert.deepEqual(planSettle(1000, 1600), { kind: 'now' });
});

test('S4 after minimum: a result arriving after 600ms settles immediately, as before', () => {
  assert.deepEqual(planSettle(1000, 2400), { kind: 'now' });
});

test('S4: with no tumble showing (opponent roll, reduced motion) the result settles immediately', () => {
  assert.deepEqual(planSettle(null, 1005), { kind: 'now' });
});

// --- the displayed value is always the authoritative one ---------------------

const roll = (seq: number, a: number, b: number): AuthoritativeRoll => ({ seq, dice: [a, b] });

test('S4 authoritative value: the held result settles on its own authoritative dice when nothing newer arrived', () => {
  const held = roll(7, 3, 4);
  assert.deepEqual(authoritativeSettleDice(held, held), [3, 4]);
});

test('S4 authoritative value: if a newer authoritative roll arrived while waiting, the settle shows the newer one', () => {
  assert.deepEqual(authoritativeSettleDice(roll(8, 6, 2), roll(7, 3, 4)), [6, 2]);
});

test('S4 authoritative value: if the latest data has no roll (or an older one), the held authoritative result is used — never a placeholder', () => {
  assert.deepEqual(authoritativeSettleDice(null, roll(7, 3, 4)), [3, 4]);
  assert.deepEqual(authoritativeSettleDice(roll(6, 1, 1), roll(7, 3, 4)), [3, 4]);
});

/**
 * Simulates BoardScene's #syncDice/#settleDice sequencing with a manual clock: random tumble faces while spinning,
 * the result held until the minimum, then the settled face. Asserts the face left showing is always authoritative.
 */
function simulate(events: readonly { readonly at: number; readonly roll: AuthoritativeRoll }[], clickAt = 0): { settledAt: number; shown: readonly [number, number] } {
  let latest: AuthoritativeRoll | null = null;
  let held: AuthoritativeRoll | null = null;
  let deferUntil: number | null = null;
  let settled: { settledAt: number; shown: readonly [number, number] } | null = null;
  for (const e of events) {
    if (deferUntil !== null && e.at >= deferUntil && held) {
      settled = { settledAt: deferUntil, shown: authoritativeSettleDice(latest, held) };
      deferUntil = null;
    }
    latest = e.roll;
    if (settled || deferUntil !== null) continue; // already settled, or a held settle is pending (reads latest when it fires)
    const plan = planSettle(clickAt, e.at);
    if (plan.kind === 'now') settled = { settledAt: e.at, shown: e.roll.dice };
    else {
      held = e.roll;
      deferUntil = e.at + plan.delayMs;
    }
  }
  if (!settled && deferUntil !== null && held) settled = { settledAt: deferUntil, shown: authoritativeSettleDice(latest, held) };
  assert.ok(settled, 'the dice always settle');
  return settled;
}

test('S4 authoritative value: fast localhost result (5ms) — tumbles to 600ms, then shows exactly the server dice', () => {
  const result = simulate([{ at: 5, roll: roll(1, 5, 2) }]);
  assert.equal(result.settledAt, 600);
  assert.deepEqual(result.shown, [5, 2]);
});

test('S4 authoritative value: slow result (900ms) — settles immediately at arrival on the server dice', () => {
  const result = simulate([{ at: 900, roll: roll(1, 1, 6) }]);
  assert.equal(result.settledAt, 900);
  assert.deepEqual(result.shown, [1, 6]);
});

test('S4 authoritative value: a newer authoritative roll arriving during the hold is what gets shown', () => {
  const result = simulate([{ at: 5, roll: roll(1, 5, 2) }, { at: 300, roll: roll(2, 4, 4) }]);
  assert.equal(result.settledAt, 600);
  assert.deepEqual(result.shown, [4, 4]);
});

// --- BoardScene wiring (source-level; Phaser can't run under node:test) -------

const scene = readFileSync(resolve(import.meta.dirname, '..', 'src', 'game', 'BoardScene.ts'), 'utf8');

test('S4 wiring: #syncDice plans the settle from the click time and settles a held result on the latest authoritative roll', () => {
  assert.match(scene, /planSettle\(this\.#tumbling \? this\.#tumbleStartedAt : null, performance\.now\(\)\)/);
  assert.match(scene, /this\.#settleDice\(authoritativeSettleDice\(this\.#data\?\.lastDiceRoll \?\? null, roll\)\)/);
  assert.match(scene, /this\.#tumbleStartedAt = this\.#reducedMotion \? null : performance\.now\(\);/);
});

test('S4 wiring: a held result is cancelled by #stopTumble (hidden tab, teardown, interrupt) and the 3s safety stop is intact', () => {
  assert.match(scene, /#stopTumble\(\): void \{[\s\S]*?clearTimeout\(this\.#deferredSettleTimer\);[\s\S]*?\n  \}/);
  assert.match(scene, /this\.#tumbleSafetyTimer = setTimeout\([\s\S]*?\}, 3000\);/);
  assert.match(scene, /HELD_MOVEMENT_WATCHDOG_MS/);
});
