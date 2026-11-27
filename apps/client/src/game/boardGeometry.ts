/**
 * boardGeometry — pure position/shape/path math for the Phaser board.
 *
 * No Phaser import: this file is plain, framework-free geometry (testable
 * without a canvas), consumed by BoardScene.ts which turns the plain
 * `{x,y}` points into the Vector2s Phaser's Graphics API expects.
 *
 * B1.7: tile centers sit on a true regular HEXAGONAL PERIMETER (6 straight
 * sides, 4 tile centers per side), not a circular ring — the board's own
 * silhouette is now visibly a hexagon, not "hexagons arranged around a
 * circle". A side's own first point is the shared corner it starts from, so
 * each of the hexagon's 6 corners is the FIRST tile of its side and is never
 * duplicated as a separate tile center — which conveniently lands the real
 * board's 6 special tiles (index 0, 4, 8, 12, 16, 20) exactly on the 6
 * hexagon corners, the most visually prominent positions on the board.
 */

import { TILE } from './boardStyles.ts';

export const TILE_COUNT = 24;
/** The board's outer silhouette has exactly 6 straight sides. */
const SIDES = 6;

export interface Point {
  readonly x: number;
  readonly y: number;
}

export interface TileLayout extends Point {
  readonly index: number;
  /** Degrees, 0 = due north, clockwise — the tile's angle around the ring, also used to orient its outward-facing number. */
  readonly angleDeg: number;
}

/** Six points of a flat-top hexagon centered at (cx, cy). Pure. */
export function hexPoints(cx: number, cy: number, radius: number): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < 6; i++) {
    const angle = (Math.PI / 180) * (60 * i); // flat-top: first vertex at 0°
    points.push({ x: cx + radius * Math.cos(angle), y: cy + radius * Math.sin(angle) });
  }
  return points;
}

/**
 * A flat-top hexagon with subtly rounded corners (B1.6, PART 2), centered at
 * (cx, cy) — a closed polygon approximating each corner with a quadratic
 * Bezier curve (control point = the sharp vertex, endpoints inset along each
 * adjacent edge by `radius * cornerRatio`). Pure math, no Phaser dependency —
 * Phaser's Graphics API has no native rounded-polygon primitive, so this is
 * consumed by BoardScene the same way `hexPoints` is: fed straight into
 * `fillPoints`/`strokePoints`/the tile's interactive hit-polygon, so fill,
 * stroke and click hit-testing all share one identical rounded outline.
 */
export function roundedHexPoints(cx: number, cy: number, radius: number, cornerRatio: number, segmentsPerCorner = 5): Point[] {
  const verts = hexPoints(cx, cy, radius);
  const n = verts.length;
  const cornerRadius = radius * cornerRatio;
  const result: Point[] = [];

  for (let i = 0; i < n; i++) {
    const prev = verts[(i - 1 + n) % n]!;
    const curr = verts[i]!;
    const next = verts[(i + 1) % n]!;

    const toPrevLen = Math.hypot(prev.x - curr.x, prev.y - curr.y) || 1;
    const toNextLen = Math.hypot(next.x - curr.x, next.y - curr.y) || 1;
    const p1 = { x: curr.x + ((prev.x - curr.x) / toPrevLen) * cornerRadius, y: curr.y + ((prev.y - curr.y) / toPrevLen) * cornerRadius };
    const p2 = { x: curr.x + ((next.x - curr.x) / toNextLen) * cornerRadius, y: curr.y + ((next.y - curr.y) / toNextLen) * cornerRadius };

    for (let s = 0; s <= segmentsPerCorner; s++) {
      const t = s / segmentsPerCorner;
      const mt = 1 - t;
      result.push({
        x: mt * mt * p1.x + 2 * mt * t * curr.x + t * t * p2.x,
        y: mt * mt * p1.y + 2 * mt * t * curr.y + t * t * p2.y,
      });
    }
  }
  return result;
}

/**
 * S7: the part of a convex polygon lying at or above the horizontal line `y = yCut` (screen coordinates, so
 * "above" means smaller y) — one Sutherland–Hodgman pass against a single half-plane. Used to draw a district
 * tile's category band as exactly the top slice of its own rounded outline, so the band never pokes outside the
 * tile's rounded corners. Pure.
 */
export function clipPolygonAboveY(points: readonly Point[], yCut: number): Point[] {
  const out: Point[] = [];
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % n]!;
    const aIn = a.y <= yCut;
    const bIn = b.y <= yCut;
    if (aIn) out.push(a);
    if (aIn !== bIn) {
      const t = (yCut - a.y) / (b.y - a.y);
      out.push({ x: a.x + (b.x - a.x) * t, y: yCut });
    }
  }
  return out;
}

/**
 * Board-relative layout: given the available box (width × height), returns
 * the hexagon's own circumradius (`ringRadius` — kept as the field name so
 * every existing caller, which uses it purely as "the board's own radius"
 * for center-HUD sizing and ambient spread, needs no change), each of the
 * 24 tiles' centers along the hexagon's 6-sided perimeter, and a hex radius
 * sized to leave a small, intentional, non-overlapping gap between
 * neighbors. Pure — scales proportionally, never hard-coded to one
 * viewport, and centered in whichever of width/height is smaller.
 */
export function computeBoardLayout(width: number, height: number, tileCount: number = TILE_COUNT): { readonly centerX: number; readonly centerY: number; readonly ringRadius: number; readonly hexRadius: number; readonly tiles: readonly TileLayout[] } {
  const perSide = tileCount / SIDES; // 4 for the real 24-tile board
  // S7: fit the board to the box. Tile size is tied to the ring (hexRadius = hexRadiusOfChord × side / perSide, and
  // a regular hexagon's side equals its circumradius), so the ring is made as large as the box allows once the
  // content that reaches past the outermost tile centres is accounted for: tokens resting above the top corner
  // tile, the bottom corner tile's own lower edge, and the side tiles' half-widths.
  const rOverR = TILE.hexRadiusOfChord / perSide;
  const extentAbove = TILE.tokenYOffset + TILE.tokenReach;
  const pad = Math.max(6, Math.min(width, height) * TILE.edgePadRatio);
  const halfWidthOfRing = Math.sqrt(3) / 2; // pointy-top hexagon: the vertical sides sit at ±(√3/2)·R
  const byHeight = (height - 2 * pad) / (2 + (extentAbove + TILE.extentBelow) * rOverR);
  const byWidth = (width - 2 * pad) / (2 * (halfWidthOfRing + TILE.extentSide * rOverR));
  const ringRadius = Math.max(1, Math.min(byHeight, byWidth));
  const hexRadius = ringRadius * rOverR;
  const centerX = width / 2;
  // Tokens overhang the top more than tiles reach below, so the ring's centre sits slightly below the box's middle:
  // both outermost extents end up the same `pad` from their edges, with any leftover height split evenly.
  const usedHeight = 2 * ringRadius + (extentAbove + TILE.extentBelow) * hexRadius;
  const slack = Math.max(0, height - 2 * pad - usedHeight);
  const centerY = pad + slack / 2 + ringRadius + extentAbove * hexRadius;

  // The 6 corners of a large regular hexagon, index 0's corner due north (matching the previous circular
  // layout's orientation), proceeding clockwise — the same `(angleDeg - 90)` convention used for every tile below.
  const corners: Point[] = [];
  for (let k = 0; k < SIDES; k++) {
    const angleDeg = (360 / SIDES) * k;
    const angleRad = (Math.PI / 180) * (angleDeg - 90);
    corners.push({ x: centerX + ringRadius * Math.cos(angleRad), y: centerY + ringRadius * Math.sin(angleRad) });
  }

  // Each side is subdivided into `perSide` equal steps; a side's own first point (t=0) IS the shared corner it
  // starts from, so corners are never duplicated as separate tile centers — that shared first point simply
  // becomes tile 0, 4, 8, 12, 16, 20 (the first tile of each side), exactly where the real board's 6 special
  // tiles already sit. A regular hexagon's side length equals its own circumradius, so every consecutive pair of
  // tile centers — including across a corner seam — is exactly `ringRadius / perSide` apart, uniformly.
  const tiles: TileLayout[] = [];
  let index = 0;
  for (let k = 0; k < SIDES; k++) {
    const a = corners[k]!;
    const b = corners[(k + 1) % SIDES]!;
    for (let j = 0; j < perSide; j++) {
      const t = j / perSide;
      const angleDeg = (360 / tileCount) * index; // metadata only (kept for orientation/labeling) — actual position comes from the perimeter walk below
      tiles.push({ index, angleDeg, x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      index++;
    }
  }

  return { centerX, centerY, ringRadius, hexRadius, tiles };
}

/**
 * The sequence of tile indices a token visits moving forward (clockwise,
 * increasing index, wrapping past 23 → 0) from `from` to `to`, inclusive of
 * both ends. Movement in this game is always forward-only (ADVANCE moves by
 * the dice sum, never backward), so direction is never ambiguous. Used only
 * to drive the *presentation* of movement — the destination itself always
 * comes from real server state, never computed here.
 */
export function ringPath(from: number, to: number, tileCount: number = TILE_COUNT): number[] {
  const path: number[] = [from];
  let current = from;
  // Bounded by tileCount so a bad (from === to with no real movement, or corrupt) input can never loop forever.
  for (let i = 0; i < tileCount && current !== to; i++) {
    current = (current + 1) % tileCount;
    path.push(current);
  }
  return path;
}
