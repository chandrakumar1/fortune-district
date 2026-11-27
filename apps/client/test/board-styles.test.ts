/** Unit tests for the pure seat-color helpers (B2.2 — centralized here from what was previously App.tsx's private `seatColorOf`, now shared by the history rail and the new owner-badge/turn-accent code). No Phaser, no canvas. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { seatColorHex, seatIndexOf, SEAT_COLOR } from '../src/game/boardStyles.ts';

test('seatIndexOf: p1..p4 map to 0..3, matching the fixed seat-id scheme', () => {
  assert.equal(seatIndexOf('p1'), 0);
  assert.equal(seatIndexOf('p2'), 1);
  assert.equal(seatIndexOf('p3'), 2);
  assert.equal(seatIndexOf('p4'), 3);
});

test('seatIndexOf: falls back to 0 for an unexpected id shape rather than throwing', () => {
  assert.equal(seatIndexOf('not-a-seat-id'), 0);
  assert.equal(seatIndexOf('p0'), 0);
});

test('seatColorHex: returns a real 6-digit hex string matching the numeric SEAT_COLOR palette at the same index', () => {
  for (let i = 0; i < SEAT_COLOR.length; i++) {
    const expected = `#${SEAT_COLOR[i]!.toString(16).padStart(6, '0')}`;
    assert.equal(seatColorHex(`p${i + 1}`), expected);
  }
});

test('seatColorHex: every seat has a visually distinct color', () => {
  const colors = SEAT_COLOR.map((_, i) => seatColorHex(`p${i + 1}`));
  assert.equal(new Set(colors).size, colors.length);
});
