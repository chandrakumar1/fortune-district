/**
 * characters — B2.1: centralized, seat-independent character identity
 * definitions for the four Fortune District players.
 *
 * Pure data, no Phaser import — this file is plain, testable geometry (a
 * character is just a small list of primitive shapes in a normalized
 * `[-1, 1]`-ish unit box, back-to-front draw order), consumed by
 * BoardScene.ts's generic `#drawCharacter` interpreter. No image assets: the
 * repo has no existing sprite/atlas convention (confirmed by inspection —
 * the only asset on disk is the favicon), so a vector/primitive treatment,
 * consistent with how tiles/tokens/dice are already drawn, is the right fit
 * here — local, deterministic, no new dependency, no external/copyrighted
 * art.
 *
 * Character identity is deliberately SEAT-INDEPENDENT: `bodyColor`/
 * `shadeColor`/the shared `HEAD_COLOR` are fixed per character, never per
 * seat, so "who this character is" and "which seat/color owns it" stay
 * separate concepts. The one role that IS seat-colored is `'accent'` (the
 * character's small glowing detail — tablet, visor, tool, emblem) — the
 * identity ring/glow drawn around the whole token (BoardScene.ts) is the
 * other place seat color shows through.
 */

export const CHARACTER_IDS = ['founder', 'runner', 'engineer', 'explorer'] as const;
export type CharacterId = (typeof CHARACTER_IDS)[number];

/** Seat 1→founder, seat 2→runner, seat 3→engineer, seat 4→explorer — same fixed seat-order convention as the old TOKEN_SHAPES table it replaces. */
export const CHARACTER_ORDER: readonly CharacterId[] = CHARACTER_IDS;

type ShapeRole = 'body' | 'head' | 'shade' | 'accent';

interface PolygonPart {
  readonly kind: 'polygon';
  readonly role: ShapeRole;
  /** [x, y] fractions of the character's own render `size`, origin at the character's center, +y down (screen/Phaser space). */
  readonly points: readonly (readonly [number, number])[];
}
interface CirclePart {
  readonly kind: 'circle';
  readonly role: ShapeRole;
  readonly cx: number;
  readonly cy: number;
  readonly r: number;
}
interface RectPart {
  readonly kind: 'rect';
  readonly role: ShapeRole;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** Fraction of `size`, for a rounded rect — omitted/0 for a sharp corner. */
  readonly radius?: number;
}
export type CharacterPart = PolygonPart | CirclePart | RectPart;

export interface CharacterDef {
  readonly id: CharacterId;
  readonly name: string;
  /** The character's own signature "material" tone — fixed, never seat-colored (identity stays coherent regardless of who's playing them). */
  readonly bodyColor: number;
  /** A darker secondary-detail tone (pouch, backpack, hood, collar) — also fixed per character. */
  readonly shadeColor: number;
  /** Back-to-front draw order. */
  readonly parts: readonly CharacterPart[];
}

/** Shared neutral "visor/face" tone across all four characters — a light, cool, futuristic gray, never seat-colored. */
export const HEAD_COLOR = 0xaeb8cc;

const FOUNDER: CharacterDef = {
  id: 'founder',
  name: 'The Founder',
  bodyColor: 0x2e3a52, // deep slate-navy "sleek jacket"
  shadeColor: 0x202a3d,
  parts: [
    // Upright, angular shoulders tapering to the waist — the most symmetric/formal silhouette of the four.
    { kind: 'polygon', role: 'body', points: [[-0.48, -0.28], [0.48, -0.28], [0.34, 0.58], [-0.34, 0.58]] },
    { kind: 'circle', role: 'head', cx: 0, cy: -0.6, r: 0.24 },
    // A small collar wedge — a quiet "sleek jacket" detail.
    { kind: 'polygon', role: 'shade', points: [[-0.16, -0.3], [0.16, -0.3], [0.1, -0.16], [-0.1, -0.16]] },
    // Small glowing tablet/device, held to the side — seat-colored.
    { kind: 'rect', role: 'accent', x: 0.2, y: 0.02, w: 0.2, h: 0.15, radius: 0.03 },
  ],
};

const RUNNER: CharacterDef = {
  id: 'runner',
  name: 'The Runner',
  bodyColor: 0x33363f, // charcoal "hoodie"
  shadeColor: 0x24262d,
  parts: [
    // A hood silhouette (drawn first, behind the head) plus a forward-leaning, asymmetric body — the narrowest, most energetic silhouette.
    { kind: 'circle', role: 'shade', cx: 0.04, cy: -0.64, r: 0.3 },
    { kind: 'polygon', role: 'body', points: [[-0.32, -0.22], [0.46, -0.28], [0.38, 0.56], [-0.2, 0.58]] },
    { kind: 'circle', role: 'head', cx: 0.06, cy: -0.58, r: 0.21 },
    // A glowing visor bar across the head — seat-colored.
    { kind: 'rect', role: 'accent', x: -0.12, y: -0.64, w: 0.3, h: 0.09, radius: 0.04 },
  ],
};

const ENGINEER: CharacterDef = {
  id: 'engineer',
  name: 'The Engineer',
  bodyColor: 0x3a4a3d, // utility olive-slate jacket
  shadeColor: 0x283530,
  parts: [
    // A straight-sided rectangular torso — the broadest, most "built" silhouette, no taper.
    { kind: 'rect', role: 'body', x: -0.5, y: -0.24, w: 1.0, h: 0.8, radius: 0.08 },
    { kind: 'circle', role: 'head', cx: 0, cy: -0.56, r: 0.24 },
    // A small utility pouch.
    { kind: 'rect', role: 'shade', x: -0.44, y: 0.12, w: 0.2, h: 0.2, radius: 0.04 },
    // A compact holographic tool/device (diamond) — seat-colored.
    { kind: 'polygon', role: 'accent', points: [[0.4, 0.04], [0.52, 0.18], [0.4, 0.32], [0.28, 0.18]] },
  ],
};

const EXPLORER: CharacterDef = {
  id: 'explorer',
  name: 'The Explorer',
  bodyColor: 0x4a3a2e, // warm brown-slate travel coat
  shadeColor: 0x342a21,
  parts: [
    // A backpack bump (behind, offset left) plus a coat that flares OUTWARD toward the bottom — the opposite taper of the Founder, and the only asymmetric-at-the-base silhouette.
    { kind: 'rect', role: 'shade', x: -0.52, y: -0.08, w: 0.22, h: 0.38, radius: 0.06 },
    { kind: 'polygon', role: 'body', points: [[-0.36, -0.26], [0.36, -0.26], [0.54, 0.58], [-0.54, 0.58]] },
    { kind: 'circle', role: 'head', cx: 0, cy: -0.58, r: 0.23 },
    // A small chest emblem/compass — seat-colored.
    { kind: 'circle', role: 'accent', cx: 0, cy: 0.18, r: 0.1 },
  ],
};

export const CHARACTER_DEFS: Readonly<Record<CharacterId, CharacterDef>> = {
  founder: FOUNDER,
  runner: RUNNER,
  engineer: ENGINEER,
  explorer: EXPLORER,
};
