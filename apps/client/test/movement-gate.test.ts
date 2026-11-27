/**
 * S3: pawn movement is gated on dice-settle completion. These test the pure
 * decision logic in movementGate.ts (no Phaser, no canvas) plus a few
 * source-level checks that BoardScene is wired to it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { DICE_SETTLE_HOLD_MS, HELD_MOVEMENT_WATCHDOG_MS, MOVE_STEP_MS, MovementGate } from '../src/game/movementGate.ts';

const idleOpts = { isMoving: false, newRollArriving: false } as const;
const lookup = (tiles: Record<string, number>) => (id: string): number | undefined => tiles[id];

// --- hold ---------------------------------------------------------------------

test('S3 hold: a position change while the tumble is in flight is held, parked on the old tile', () => {
  const gate = new MovementGate();
  gate.beginTumble();
  assert.equal(gate.phase, 'tumbling');
  assert.deepEqual(gate.observe('p1', 5, 9, idleOpts), { kind: 'hold' });
  assert.equal(gate.heldFrom('p1'), 5);
  assert.equal(gate.hasHeld, true);
});

test('S3 hold: an update carrying a new roll holds movement even with no local tumble (e.g. an opponent\'s roll)', () => {
  const gate = new MovementGate();
  assert.deepEqual(gate.observe('p2', 3, 8, { isMoving: false, newRollArriving: true }), { kind: 'hold' });
  assert.equal(gate.heldFrom('p2'), 3);
});

test('S3 hold: with no dice presentation in flight, movement animates immediately (from → to)', () => {
  const gate = new MovementGate();
  assert.deepEqual(gate.observe('p1', 5, 9, idleOpts), { kind: 'animate', from: 5, to: 9 });
  assert.equal(gate.hasHeld, false);
});

test('S3 hold: the movement stays held through settling and the post-settle hold, until released', () => {
  const gate = new MovementGate();
  gate.beginTumble();
  gate.observe('p1', 5, 9, idleOpts);
  const gen = gate.beginSettle();
  assert.equal(gate.phase, 'settling');
  assert.equal(gate.heldFrom('p1'), 5);
  assert.equal(gate.settleComplete(gen), true);
  assert.equal(gate.phase, 'holding');
  assert.equal(gate.heldFrom('p1'), 5, 'still held during the read-the-number pause');
});

// --- release ------------------------------------------------------------------

test('S3 release: after settle completion + hold, the held pawn walks from its parked tile to the latest tile', () => {
  const gate = new MovementGate();
  gate.beginTumble();
  gate.observe('p1', 5, 9, idleOpts);
  const gen = gate.beginSettle();
  gate.settleComplete(gen);
  assert.deepEqual(gate.release(gen, lookup({ p1: 9 })), [{ playerId: 'p1', kind: 'animate', from: 5, to: 9 }]);
  assert.equal(gate.phase, 'idle');
  assert.equal(gate.hasHeld, false);
});

test('S3 release: cannot release before the settle has completed (no premature movement)', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  const gen = gate.beginSettle();
  assert.equal(gate.release(gen, lookup({ p1: 9 })), null);
  assert.equal(gate.heldFrom('p1'), 5, 'still held');
});

test('S3 release: a stale settle-complete / release callback from an earlier roll is ignored', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  const oldGen = gate.beginSettle();
  const newGen = gate.beginSettle(); // a newer roll arrived before the first settle finished
  assert.equal(gate.settleComplete(oldGen), false);
  assert.equal(gate.settleComplete(newGen), true);
  assert.equal(gate.release(oldGen, lookup({ p1: 9 })), null);
  assert.notEqual(gate.release(newGen, lookup({ p1: 9 })), null);
});

test('S3 release: once released, the next movement with nothing in flight animates immediately again', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  const gen = gate.beginSettle();
  gate.settleComplete(gen);
  gate.release(gen, lookup({ p1: 9 }));
  assert.deepEqual(gate.observe('p1', 9, 11, idleOpts), { kind: 'animate', from: 9, to: 11 });
});

test('S3 release: a held pawn whose token disappeared is skipped, not placed', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  const gen = gate.beginSettle();
  gate.settleComplete(gen);
  assert.deepEqual(gate.release(gen, lookup({})), []);
});

// --- stale-data reconciliation ------------------------------------------------

test('S3 stale data: newer data while held keeps the parked tile and releases to the LATEST position, never the stale one', () => {
  const gate = new MovementGate();
  gate.beginTumble();
  gate.observe('p1', 5, 9, idleOpts); // first authoritative move: 5 → 9 (held)
  assert.deepEqual(gate.observe('p1', 9, 12, idleOpts), { kind: 'hold' }); // newer data: now at 12
  assert.equal(gate.heldFrom('p1'), 5, 'pawn is still visibly parked on 5');
  const gen = gate.beginSettle();
  gate.settleComplete(gen);
  assert.deepEqual(gate.release(gen, lookup({ p1: 12 })), [{ playerId: 'p1', kind: 'animate', from: 5, to: 12 }], 'walks to 12; 9 is never replayed as a destination');
});

test('S3 stale data: if the latest position is back on the parked tile, the release snaps instead of walking a stale path', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  gate.observe('p1', 9, 5, idleOpts); // authoritative correction back to 5
  const gen = gate.beginSettle();
  gate.settleComplete(gen);
  assert.deepEqual(gate.release(gen, lookup({ p1: 5 })), [{ playerId: 'p1', kind: 'snap', tile: 5 }]);
});

test('S3 stale data: the destination is read at release time, not when the hold began', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  const gen = gate.beginSettle();
  gate.settleComplete(gen);
  const tiles: Record<string, number> = { p1: 9 };
  tiles.p1 = 14; // latest data changed after the hold began, with no further observe() call
  assert.deepEqual(gate.release(gen, lookup(tiles)), [{ playerId: 'p1', kind: 'animate', from: 5, to: 14 }]);
});

test('S3 stale data: newer data while a pawn is mid-walk does not start a second walk (the walk reconciles to latest when it ends)', () => {
  const gate = new MovementGate();
  assert.deepEqual(gate.observe('p1', 9, 12, { isMoving: true, newRollArriving: false }), { kind: 'none' });
});

test('S3 stale data: a walk ending while a newer roll is presenting is parked (holdAt) and released to the latest tile', () => {
  const gate = new MovementGate();
  const gen = gate.beginSettle(); // newer roll presenting
  gate.holdAt('p1', 9); // the walk just ended on 9; latest is already further on
  assert.equal(gate.heldFrom('p1'), 9);
  gate.settleComplete(gen);
  assert.deepEqual(gate.release(gen, lookup({ p1: 15 })), [{ playerId: 'p1', kind: 'animate', from: 9, to: 15 }]);
});

// --- duplicate updates --------------------------------------------------------

test('S3 duplicate: an update with an unchanged position never triggers movement, idle or in flight', () => {
  const gate = new MovementGate();
  assert.deepEqual(gate.observe('p1', 7, 7, idleOpts), { kind: 'none' });
  gate.beginTumble();
  assert.deepEqual(gate.observe('p1', 7, 7, idleOpts), { kind: 'none' });
  assert.equal(gate.hasHeld, false);
});

test('S3 duplicate: a duplicate update while held neither re-triggers nor drops the held movement', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  assert.deepEqual(gate.observe('p1', 9, 9, idleOpts), { kind: 'none' });
  assert.equal(gate.heldFrom('p1'), 5);
});

test('S3 duplicate: a new token (no previous tile) never animates', () => {
  const gate = new MovementGate();
  assert.deepEqual(gate.observe('p1', undefined, 4, idleOpts), { kind: 'none' });
});

// --- interruption -------------------------------------------------------------

test('S3 interrupt: tab hidden / watchdog / data cleared — every held pawn snaps to its latest tile and nothing stays held', () => {
  const gate = new MovementGate();
  gate.beginTumble();
  gate.observe('p1', 5, 9, idleOpts);
  gate.observe('p2', 2, 4, idleOpts);
  assert.deepEqual(gate.interrupt(lookup({ p1: 9, p2: 6 })), [
    { playerId: 'p1', kind: 'snap', tile: 9 },
    { playerId: 'p2', kind: 'snap', tile: 6 },
  ]);
  assert.equal(gate.phase, 'idle');
  assert.equal(gate.hasHeld, false);
});

test('S3 interrupt: a settle or release callback arriving after an interrupt is ignored', () => {
  const gate = new MovementGate();
  gate.observe('p1', 5, 9, { isMoving: false, newRollArriving: true });
  const gen = gate.beginSettle();
  gate.interrupt(lookup({ p1: 9 }));
  assert.equal(gate.settleComplete(gen), false);
  assert.equal(gate.release(gen, lookup({ p1: 9 })), null);
});

test('S3 interrupt: the tumble timing out with no result snaps held movement; after a settle began it is not an interruption', () => {
  const stuck = new MovementGate();
  stuck.beginTumble();
  stuck.observe('p1', 5, 9, idleOpts);
  assert.deepEqual(stuck.tumbleTimedOut(lookup({ p1: 9 })), [{ playerId: 'p1', kind: 'snap', tile: 9 }]);
  assert.equal(stuck.phase, 'idle');

  const settled = new MovementGate();
  settled.beginTumble();
  settled.observe('p1', 5, 9, idleOpts);
  settled.beginSettle();
  assert.equal(settled.tumbleTimedOut(lookup({ p1: 9 })), null);
  assert.equal(settled.heldFrom('p1'), 5);
});

test('S3 interrupt: reset (scene teardown) drops all holds and returns to idle', () => {
  const gate = new MovementGate();
  gate.beginTumble();
  gate.observe('p1', 5, 9, idleOpts);
  gate.reset();
  assert.equal(gate.phase, 'idle');
  assert.equal(gate.hasHeld, false);
});

test('S3: timing constants — read-the-number hold (S16: 250ms, was 400), ~120ms per tile, watchdog longer than the 3s tumble safety stop', () => {
  assert.equal(DICE_SETTLE_HOLD_MS, 250);
  assert.equal(MOVE_STEP_MS, 120);
  assert.ok(HELD_MOVEMENT_WATCHDOG_MS > 3000);
});

// --- BoardScene wiring (source-level; Phaser can't run under node:test) -------

const scene = readFileSync(resolve(import.meta.dirname, '..', 'src', 'game', 'BoardScene.ts'), 'utf8');

test('S3 wiring: BoardScene releases held movement from the dice-settle completion callback, after DICE_SETTLE_HOLD_MS', () => {
  assert.match(scene, /rotation: \{[^}]*\}, duration: 260, ease: 'Sine\.easeOut', onComplete \}/);
  assert.match(scene, /\(\): void => this\.#onDiceSettled\(generation\)/);
  assert.match(scene, /this\.time\.delayedCall\(DICE_SETTLE_HOLD_MS, \(\) => this\.#releaseHeldMovement\(generation\)\)/);
});

test('S3 wiring: BoardScene steps the pawn at MOVE_STEP_MS per tile and resolves interruptions (hidden tab, watchdog, teardown)', () => {
  assert.match(scene, /const perTileMs = MOVE_STEP_MS;/);
  assert.match(scene, /Phaser\.Core\.Events\.HIDDEN, this\.#handleHidden/);
  assert.match(scene, /HELD_MOVEMENT_WATCHDOG_MS/);
  assert.match(scene, /this\.#gate\.reset\(\);/);
  assert.match(scene, /this\.#gate\.tumbleTimedOut\(/);
});
