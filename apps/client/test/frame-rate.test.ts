/**
 * S17a — board timings run on elapsed wall-clock time, not frame count: Phaser's delta smoothing (which caps each
 * frame's step at 16.7 ms when unfocused / after a start, and replaces long frames) is off, and the pawn walk is one
 * time-driven tween instead of a chain of per-hop tweens that each lost up to a frame. Measured in a real browser at
 * ~28, ~16 and ~9 fps; here, the pure walk timeline is sampled at several frame rates, and the wiring is checked at
 * source level (no Phaser under node:test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { walkPose, walkTotalMs } from '../src/game/walkTimeline.ts';
import type { WalkPlan } from '../src/game/walkTimeline.ts';
import { MOVE_STEP_MS } from '../src/game/movementGate.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');
const plan: WalkPlan = { hops: 7, stepMs: MOVE_STEP_MS, squashMs: 220 };

/** Drive the timeline the way a frame loop would: one sample per frame of `frameMs`, recording when each hop completes. */
function run(frameMs: number): { readonly endMs: number; readonly hopDoneAt: number[] } {
  const hopDoneAt: number[] = [];
  let t = 0;
  let done = 0;
  for (;;) {
    t = Math.min(t + frameMs, walkTotalMs(plan));
    const pose = walkPose(plan, t);
    while (done < pose.hopsDone) hopDoneAt[done++] = t;
    if (t >= walkTotalMs(plan)) return { endMs: t, hopDoneAt };
  }
}

test('S17a walk: a 7-tile walk lasts exactly squash + 7 × 120 ms, whatever the frame rate', () => {
  assert.equal(walkTotalMs(plan), 220 + 7 * 120);
  for (const fps of [144, 60, 17, 8]) {
    const r = run(1000 / fps);
    assert.equal(r.endMs, walkTotalMs(plan), `${fps} fps`);
    assert.equal(r.hopDoneAt.length, 7, `${fps} fps: every hop completes`);
    // Each hop is observed no later than one frame after its true completion time — never accumulating.
    r.hopDoneAt.forEach((at, k) => assert.ok(at - (220 + (k + 1) * 120) < 1000 / fps + 1e-6, `${fps} fps hop ${k + 1} at ${at}`));
  }
});

test('S17a walk: the pose is a function of elapsed time only — squash, then each hop eased across its own 120 ms', () => {
  assert.equal(walkPose(plan, 110).squash, 1, 'squash peaks half-way through');
  assert.equal(walkPose(plan, 0).squash, 0);
  const mid = walkPose(plan, 220 + 60);
  assert.equal(mid.hop, 0);
  assert.ok(Math.abs(mid.eased - 0.5) < 1e-9, 'half-way through the first hop');
  const third = walkPose(plan, 220 + 2 * 120 + 30);
  assert.deepEqual([third.hop, third.hopsDone], [2, 2]);
  assert.equal(walkPose(plan, walkTotalMs(plan)).hopsDone, 7);
  assert.equal(walkPose(plan, 99_999).hopsDone, 7, 'clamped at the end');
});

test('S17a Phaser clock: delta smoothing is off, so tweens and scene timers advance by real elapsed time', () => {
  const game = read('game/BoardGame.ts');
  assert.match(game, /export const BOARD_FPS_CONFIG = \{ smoothStep: false \} as const;/);
  assert.match(game, /fps: BOARD_FPS_CONFIG,/);
});

test('S17a walk wiring: one time-driven tween per walk (not a per-hop chain), started against the dice hold\'s wall-clock anchor, stopped on interrupt', () => {
  const scene = read('game/BoardScene.ts');
  const start = scene.indexOf('  #animatePlayerMovement(playerId: string, from: number, to: number): void {');
  const walk = scene.slice(start, scene.indexOf('\n  /**', start));
  assert.equal((walk.match(/this\.tweens\.addCounter\(/g) ?? []).length, 1, 'one counter tween drives the whole walk');
  assert.ok(!/onComplete: \(\) => \{[\s\S]*?step\(\);/.test(walk), 'no hop-by-hop chaining any more');
  assert.match(walk, /const pose = walkPose\(plan, t\);/);
  assert.match(walk, /const lateBy = anchor !== null \? performance\.now\(\) - anchor : 0;/);
  assert.match(scene, /this\.#walkAnchor = performance\.now\(\) \+ DICE_SETTLE_WOBBLE_MS \+ DICE_SETTLE_HOLD_MS;/);
  assert.match(scene, /this\.#walkTweens\.get\(playerId\)\?\.stop\(\);\s*this\.#walkTweens\.delete\(playerId\);\s*this\.#movingTokens\.delete\(playerId\);\s*this\.#snapTokenToLatest\(playerId\);/, 'S3 interruption still snaps a mid-walk pawn');
  assert.match(scene, /const DICE_SETTLE_WOBBLE_MS = 260;/);
  assert.match(scene, /const WALK_SQUASH_MS = 110;/);
});

test('S17a dice tumble: already wall-clock — face cycling, the 600 ms minimum, the deferred settle and the 3 s safety stop use timers and performance.now', () => {
  const scene = read('game/BoardScene.ts');
  assert.match(scene, /this\.#tumbleTimer = setInterval\(/);
  assert.match(scene, /this\.#tumbleStartedAt = this\.#reducedMotion \? null : performance\.now\(\);/);
  assert.match(scene, /this\.#deferredSettleTimer = setTimeout\(/);
  assert.match(scene, /this\.#tumbleSafetyTimer = setTimeout\(/);
});
