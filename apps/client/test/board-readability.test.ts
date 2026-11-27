/** S7: board tile readability — the fit-to-box layout, the category-band clipping, and the category codes. Pure, no Phaser. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { clipPolygonAboveY, computeBoardLayout, roundedHexPoints } from '../src/game/boardGeometry.ts';
import { CATEGORY_CODE, CATEGORY_COLOR, TILE } from '../src/game/boardStyles.ts';

// Real board-host sizes measured in the running app (CSS px) at 1280×800, 1440×900 and 1920×1080 viewports.
const BOXES: readonly (readonly [number, number])[] = [[666, 646], [826, 746], [1306, 926], [600, 600], [1200, 700]];

test('S7 layout: everything the board draws stays inside its box — tokens over the top tile, the bottom tile, the side tiles', () => {
  for (const [w, h] of BOXES) {
    const L = computeBoardLayout(w, h);
    const top = Math.min(...L.tiles.map((t) => t.y)) - (TILE.tokenYOffset + TILE.tokenReach) * L.hexRadius;
    const bottom = Math.max(...L.tiles.map((t) => t.y)) + TILE.extentBelow * L.hexRadius;
    const left = Math.min(...L.tiles.map((t) => t.x)) - TILE.extentSide * L.hexRadius;
    const right = Math.max(...L.tiles.map((t) => t.x)) + TILE.extentSide * L.hexRadius;
    assert.ok(top >= 0 && bottom <= h + 1e-6, `${w}×${h}: vertical extent ${top.toFixed(1)}..${bottom.toFixed(1)} fits`);
    assert.ok(left >= 0 && right <= w + 1e-6, `${w}×${h}: horizontal extent ${left.toFixed(1)}..${right.toFixed(1)} fits`);
  }
});

test('S7 layout: tiles are larger than the pre-S7 fixed-margin layout at every measured board size', () => {
  for (const [w, h] of BOXES.slice(0, 3)) {
    const oldHexRadius = (0.49 * (Math.min(w, h) * 0.4)) / 4; // pre-S7: ring = 40% of min(w,h), hex = 0.49 of the chord
    const L = computeBoardLayout(w, h);
    assert.ok(L.hexRadius > oldHexRadius * 1.05, `${w}×${h}: ${L.hexRadius.toFixed(1)} vs ${oldHexRadius.toFixed(1)}`);
  }
});

test('S7 band: clipping a tile outline keeps only the slice above the cut, ending exactly on the cut line', () => {
  const outline = roundedHexPoints(0, 0, 40, TILE.cornerRadiusRatio);
  const cut = -40 * (Math.sqrt(3) / 2) + 10;
  const band = clipPolygonAboveY(outline, cut);
  assert.ok(band.length >= 4);
  for (const p of band) assert.ok(p.y <= cut + 1e-9, 'no band point below the cut');
  assert.equal(band.filter((p) => Math.abs(p.y - cut) < 1e-9).length, 2, 'exactly two points on the cut line (the band\'s bottom edge)');
  assert.deepEqual(clipPolygonAboveY(outline, -100), [], 'a cut above the whole tile leaves nothing');
});

test('S7 category: every network has a distinct three-letter code', () => {
  const networks = Object.keys(CATEGORY_COLOR);
  const codes = networks.map((n) => CATEGORY_CODE[n as keyof typeof CATEGORY_CODE]);
  for (const code of codes) assert.match(code, /^[A-Z]{3}$/);
  assert.equal(new Set(codes).size, networks.length);
});
