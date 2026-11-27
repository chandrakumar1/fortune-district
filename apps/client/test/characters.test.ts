/** Unit tests for the pure character-definition data (B2.1). No Phaser, no canvas — plain data checks only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { CHARACTER_DEFS, CHARACTER_IDS, CHARACTER_ORDER, HEAD_COLOR } from '../src/game/characters.ts';

test('CHARACTER_IDS: exactly the four required Fortune District identities, in seat order', () => {
  assert.deepEqual(CHARACTER_IDS, ['founder', 'runner', 'engineer', 'explorer']);
  assert.deepEqual(CHARACTER_ORDER, CHARACTER_IDS);
});

test('CHARACTER_DEFS: every character id has a definition, and its own id/name match', () => {
  for (const id of CHARACTER_IDS) {
    const def = CHARACTER_DEFS[id];
    assert.ok(def, `missing definition for ${id}`);
    assert.equal(def.id, id);
    assert.ok(def.name.length > 0);
  }
});

test('CHARACTER_DEFS: each character has at least a head and a body part, plus exactly one seat-colored accent detail', () => {
  for (const id of CHARACTER_IDS) {
    const def = CHARACTER_DEFS[id];
    const roles = def.parts.map((p) => p.role);
    assert.ok(roles.includes('head'), `${id} should have a head part`);
    assert.ok(roles.includes('body'), `${id} should have a body part`);
    // Seat identity must show through exactly one small accent detail — never the whole body (that stays character-fixed).
    assert.equal(roles.filter((r) => r === 'accent').length, 1, `${id} should have exactly one accent-role part`);
  }
});

test('CHARACTER_DEFS: body/shade colors are fixed per character and never equal to HEAD_COLOR (seat-independent identity, never mixed up with the shared head tone)', () => {
  for (const id of CHARACTER_IDS) {
    const def = CHARACTER_DEFS[id];
    assert.notEqual(def.bodyColor, HEAD_COLOR);
    assert.notEqual(def.shadeColor, HEAD_COLOR);
  }
});

test('CHARACTER_DEFS: every character has a visually distinct bodyColor from every other character (differentiation, not just silhouette)', () => {
  const colors = CHARACTER_IDS.map((id) => CHARACTER_DEFS[id].bodyColor);
  assert.equal(new Set(colors).size, colors.length);
});

test('CHARACTER_DEFS: no shape coordinate strays far outside the normalized unit box (stays within real board-token scale, never a giant/runaway shape)', () => {
  for (const id of CHARACTER_IDS) {
    const def = CHARACTER_DEFS[id];
    for (const part of def.parts) {
      if (part.kind === 'circle') {
        assert.ok(Math.abs(part.cx) <= 1 && Math.abs(part.cy) <= 1 && part.r <= 1, `${id} circle part exceeds the unit box`);
      } else if (part.kind === 'rect') {
        assert.ok(Math.abs(part.x) <= 1 && Math.abs(part.y) <= 1 && part.w <= 1.2 && part.h <= 1.2, `${id} rect part exceeds the unit box`);
      } else {
        for (const [x, y] of part.points) assert.ok(Math.abs(x) <= 1 && Math.abs(y) <= 1, `${id} polygon point exceeds the unit box`);
      }
    }
  }
});
