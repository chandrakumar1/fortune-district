/** Unit tests for pure board geometry (Phase B1). No Phaser, no canvas — plain math only. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeBoardLayout, hexPoints, ringPath, roundedHexPoints, TILE_COUNT } from '../src/game/boardGeometry.ts';

test('hexPoints: returns exactly 6 points, all at the given radius from the center', () => {
  const points = hexPoints(10, 20, 5);
  assert.equal(points.length, 6);
  for (const p of points) {
    const dist = Math.hypot(p.x - 10, p.y - 20);
    assert.ok(Math.abs(dist - 5) < 1e-9, `point ${JSON.stringify(p)} should sit at radius 5`);
  }
});

test('computeBoardLayout: produces exactly TILE_COUNT tile positions, all within ringRadius of center (B1.7: a hexagon perimeter, not a circular ring)', () => {
  const layout = computeBoardLayout(1440, 900);
  assert.equal(layout.tiles.length, TILE_COUNT);
  for (const tile of layout.tiles) {
    const dist = Math.hypot(tile.x - layout.centerX, tile.y - layout.centerY);
    assert.ok(dist <= layout.ringRadius + 1e-6, `tile ${tile.index} should never sit further out than the hexagon's own circumradius`);
  }
});

test('computeBoardLayout: the 6 special-tile indices (0,4,8,12,16,20) sit exactly at ringRadius — they are the hexagon\'s own corners', () => {
  const layout = computeBoardLayout(1440, 900);
  for (const cornerIndex of [0, 4, 8, 12, 16, 20]) {
    const tile = layout.tiles[cornerIndex]!;
    const dist = Math.hypot(tile.x - layout.centerX, tile.y - layout.centerY);
    assert.ok(Math.abs(dist - layout.ringRadius) < 1e-6, `tile ${cornerIndex} (a corner) should sit exactly on the hexagon's circumradius`);
  }
});

test('computeBoardLayout: all 24 tile positions are unique — corners are never duplicated between adjacent sides', () => {
  const layout = computeBoardLayout(1440, 900);
  const keys = layout.tiles.map((t) => `${t.x.toFixed(6)},${t.y.toFixed(6)}`);
  assert.equal(new Set(keys).size, TILE_COUNT, 'every tile center should be a distinct point');
});

test('computeBoardLayout: each 4-tile side is a straight line (true hexagon perimeter, not a curve)', () => {
  const layout = computeBoardLayout(1440, 900);
  for (let side = 0; side < 6; side++) {
    const points = [0, 1, 2, 3].map((j) => layout.tiles[side * 4 + j]!);
    const [a, b, c, d] = [points[0]!, points[1]!, points[2]!, points[3]!];
    // Cross product of (b-a) and (c-a), and of (b-a) and (d-a), should be ~0 — b, c, d all lie on the same line through a.
    const cross = (p: { x: number; y: number }, q: { x: number; y: number }) => p.x * q.y - p.y * q.x;
    const ab = { x: b.x - a.x, y: b.y - a.y };
    const ac = { x: c.x - a.x, y: c.y - a.y };
    const ad = { x: d.x - a.x, y: d.y - a.y };
    assert.ok(Math.abs(cross(ab, ac)) < 1e-6, `side ${side}: tile 2 is not collinear with tiles 0/1`);
    assert.ok(Math.abs(cross(ab, ad)) < 1e-6, `side ${side}: tile 3 is not collinear with tiles 0/1`);
  }
});

test('computeBoardLayout: traversal 0..23 is a single consistent rotational direction (clockwise, matching the original ring)', () => {
  const layout = computeBoardLayout(1440, 900);
  const tiles = layout.tiles;
  const cross = (o: { x: number; y: number }, p: { x: number; y: number }, q: { x: number; y: number }) => (p.x - o.x) * (q.y - o.y) - (p.y - o.y) * (q.x - o.x);
  const turns: number[] = [];
  for (let i = 0; i < TILE_COUNT; i++) {
    const o = tiles[i]!;
    const p = tiles[(i + 1) % TILE_COUNT]!;
    const q = tiles[(i + 2) % TILE_COUNT]!;
    turns.push(cross(o, p, q));
  }
  const signs = new Set(turns.map((t) => Math.sign(Math.round(t * 1e6))).filter((s) => s !== 0));
  assert.equal(signs.size, 1, 'every turn around the perimeter should bend the same rotational way (a simple convex hexagon walk)');
  // tile 0 sits due north; tile 1 (early into side 0, corner 0 -> corner 1) should move toward the right —
  // the same clockwise sense (12 o'clock toward ~2 o'clock) the original circular ring used.
  assert.ok(tiles[1]!.x > tiles[0]!.x, 'tile 1 should sit to the right of tile 0 — clockwise, not counter-clockwise');
});

test('computeBoardLayout: tile 0 sits due north of center (angleDeg 0), tiles are evenly spaced', () => {
  const layout = computeBoardLayout(1440, 900);
  const tile0 = layout.tiles[0]!;
  assert.ok(Math.abs(tile0.x - layout.centerX) < 1e-6, 'tile 0 is horizontally centered');
  assert.ok(tile0.y < layout.centerY, 'tile 0 sits above center (due north)');
  for (let i = 0; i < TILE_COUNT; i++) assert.equal(layout.tiles[i]!.angleDeg, (360 / TILE_COUNT) * i);
});

test('computeBoardLayout: scales proportionally — a larger box produces a larger ring radius, never a fixed pixel value', () => {
  const small = computeBoardLayout(600, 600);
  const large = computeBoardLayout(1200, 1200);
  assert.ok(large.ringRadius > small.ringRadius);
  assert.ok(large.hexRadius > small.hexRadius);
});

test('computeBoardLayout: hex tiles never overlap their ring neighbors (hexRadius stays under half the chord distance)', () => {
  const layout = computeBoardLayout(1280, 720);
  const chord = Math.hypot(layout.tiles[1]!.x - layout.tiles[0]!.x, layout.tiles[1]!.y - layout.tiles[0]!.y);
  assert.ok(layout.hexRadius * 2 <= chord + 1e-6, 'adjacent hexes must not overlap');
});

test('ringPath: steps forward one tile at a time between two ordinary indices, inclusive of both ends', () => {
  assert.deepEqual(ringPath(2, 6), [2, 3, 4, 5, 6]);
});

test('ringPath: wraps forward past 23 back to 0 rather than going backward', () => {
  assert.deepEqual(ringPath(22, 2), [22, 23, 0, 1, 2]);
});

test('ringPath: a near-full lap (23 forward steps) visits every tile exactly once, never revisiting one mid-path', () => {
  const path = ringPath(5, (5 + TILE_COUNT - 1) % TILE_COUNT); // one tile short of a full lap
  assert.equal(path[0], 5);
  assert.equal(path[path.length - 1], 4);
  assert.equal(path.length, TILE_COUNT);
  assert.equal(new Set(path).size, path.length, 'never revisits a tile mid-path');
});

test('ringPath: from === to (no real movement) is just the single starting tile', () => {
  assert.deepEqual(ringPath(9, 9), [9]);
});

test('roundedHexPoints: produces a closed polygon (segmentsPerCorner+1 points per corner, 6 corners), centered the same as hexPoints', () => {
  const segments = 5;
  const points = roundedHexPoints(10, 20, 8, 0.1, segments);
  assert.equal(points.length, 6 * (segments + 1));
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  assert.ok(Math.abs(cx - 10) < 0.5, 'polygon centroid stays near the requested center (x)');
  assert.ok(Math.abs(cy - 20) < 0.5, 'polygon centroid stays near the requested center (y)');
});

test('roundedHexPoints: every point sits at or inside the sharp hexagon\'s own radius — rounding never bulges outward', () => {
  const radius = 40;
  const rounded = roundedHexPoints(0, 0, radius, 0.12);
  for (const p of rounded) {
    const dist = Math.hypot(p.x, p.y);
    assert.ok(dist <= radius + 1e-6, `rounded point ${JSON.stringify(p)} should never sit further out than the sharp hex's own radius`);
  }
});

test('roundedHexPoints: a larger cornerRatio rounds corners further inward than a smaller one', () => {
  const radius = 40;
  const barelyRounded = roundedHexPoints(0, 0, radius, 0.02);
  const stronglyRounded = roundedHexPoints(0, 0, radius, 0.25);
  // The first sampled point of each corner sits partway back from the sharp vertex along an edge — a larger
  // cornerRatio pulls it further from the ring's own circumscribing radius.
  const distBarely = Math.hypot(barelyRounded[0]!.x, barelyRounded[0]!.y);
  const distStrongly = Math.hypot(stronglyRounded[0]!.x, stronglyRounded[0]!.y);
  assert.ok(distStrongly <= distBarely + 1e-6);
});
