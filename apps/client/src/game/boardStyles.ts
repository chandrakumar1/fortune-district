/**
 * boardStyles — visual constants for the Phaser board.
 *
 * Numeric mirrors of the palette already established in ../theme.css — kept
 * as plain hex numbers here because Phaser's Canvas/WebGL renderer draws
 * from numbers, not CSS custom properties, and cannot read them at draw
 * time. These values are the same colors, not a second palette: if the
 * approved palette ever changes, both files change together.
 */

import type { NetworkId } from '../engine.ts';

/**
 * S25: two board themes — the warm tabletop by day (S23a) and the same tabletop at night: a darker felt, deeper
 * slate cards, light ink. `COLOR` and `TEXT` are LIVE tables: `applyBoardTheme` refills them in place, and the scene's
 * `applyTheme()` repaints from them (the same redraws a resize or a state update already does). Everything reads these
 * tables at draw time, never a copy.
 */
export type BoardTheme = 'light' | 'dark';

const LIGHT_COLOR = {
  background: 0x20483d, // the forest-green table
  boardSurface: 0x20483d, // the felt the tiles rest on
  panel: 0xf4e9d5, // warm ivory — district cards and the centre stage
  surfaceRaised: 0xfbf6ec, // a lighter ivory
  dice: 0xfbf6ec, // the dice (S25: separate, so they stay light in both themes)
  pip: 0x262019, // dice pips — dark on the light dice in both themes
  halo: 0xfbf6ec, // S24: the light disc behind every pawn
  border: 0xc4ad85, // a card's edge (darker than theme.css's in-panel line, so a card reads against the felt)
  text: 0x262019, // ink, on a card
  textDim: 0x615849, // dimmer ink, on a card
  accent: 0xd96d4f, // terracotta — highlights, the active player
  accentDim: 0xe2b09f,
  danger: 0xa33a2b,
  gold: 0xe6b84c, // money, rewards, network completion
  forestDeep: 0x183a31, // the frame / overlays
  specialPlate: 0x2b5a4c, // a special tile: a quiet, slightly raised patch of felt
  onTable: 0xf4e9d5, // text on the felt
  onTableDim: 0xc3cdbb,
  cardHighlight: 0xffffff, // S24: the faint light line just inside an unowned card's edge
  cardHighlightAlpha: 0.55,
  ringEdge: 0xffffff, // S25: a light edge outside an owner ring — only drawn where ringEdgeAlpha > 0
  ringEdgeAlpha: 0,
  ownerTint: 0.18, // S17: owner tint over a card (completed network: ownerTintComplete)
  ownerTintComplete: 0.28,
  pulseDown: 0x4d5d74, // S27d: City Pulse "suppressed" (a cool slate — white ▼ on it ≥ 4.5:1); "boosted" uses gold
};
export type BoardColorTable = typeof LIGHT_COLOR;

const DARK_COLOR: BoardColorTable = {
  background: 0x142a23, // the felt at night
  boardSurface: 0x142a23,
  panel: 0x394037, // deeper slate cards and centre stage
  surfaceRaised: 0x454c43,
  dice: 0xe6dcc7, // the dice stay light (a slightly dimmer ivory)
  pip: 0x262019,
  halo: 0xd9d0bc, // the pawn halo stays light so a dark pawn reads on dark felt and dark cards
  border: 0x5a6455, // card edge
  text: 0xede4d1, // light ink on a dark card
  textDim: 0xc9c0ad,
  accent: 0xd96d4f, // terracotta fill unchanged
  accentDim: 0x8a4a38,
  danger: 0xf39a8b, // S26: matches theme.css (lighter, ≥ 4.5:1 on tinted dark surfaces)
  gold: 0xe6b84c,
  forestDeep: 0x0c1a15,
  specialPlate: 0x1d3a30,
  onTable: 0xede4d1,
  onTableDim: 0xa8b4a3,
  cardHighlight: 0xffffff,
  cardHighlightAlpha: 0.1, // only a whisper of light on a dark card
  ringEdge: 0xede4d1, // an owner ring on a dark card gets a light edge so it reads (≥ 3:1 against the card)
  ringEdgeAlpha: 0.85,
  ownerTint: 0.3, // deep seat colours need more tint to show on a dark card (it darkens the card: text gets MORE contrast)
  ownerTintComplete: 0.42,
  pulseDown: 0x4d5d74,
};

/** Phaser text colours (CSS strings) per theme. */
const LIGHT_TEXT = { ink: '#262019', inkDim: '#615849', accentInk: '#9e4428', onSeat: '#ffffff', onFill: '#1f1a14' };
export type BoardTextTable = typeof LIGHT_TEXT;
const DARK_TEXT: BoardTextTable = { ink: '#ede4d1', inkDim: '#c9c0ad', accentInk: '#f09a7f', onSeat: '#ffffff', onFill: '#1f1a14' };

/** The live colour table the board draws from (light until `applyBoardTheme` says otherwise). */
export const COLOR: BoardColorTable = { ...LIGHT_COLOR };
/** S23a/S25: the live Phaser text colours — `TEXT.ink`, `TEXT.accentInk`, … */
export const TEXT: BoardTextTable = { ...LIGHT_TEXT };

/**
 * Same six networks/colors as ../ui/category.ts's CSS-variable version —
 * numeric here for Phaser's draw calls. Stage 4: retargeted from v0.1's
 * Category keys to engine-v2's NetworkId keys (Residential→Living,
 * Tech→Technology, Leisure→Culture; Industry/Energy/Transit unchanged) —
 * same colors, no visual redesign.
 */
export const CATEGORY_COLOR: Readonly<Record<NetworkId, number>> = {
  // S23a: re-picked for the warm palette (theme.css --cat-*). Closest pairs (CIEDE2000): Technology/Culture 18.3,
  // Living/Transit 18.7; against the seat colours ≥ 18.3; against the roles: Industry/terracotta 15.5, Energy/gold 15.9.
  Living: 0x79b7c7, // sky blue
  Technology: 0xa68ac7, // soft violet
  Culture: 0xe08aa4, // rose
  Industry: 0xb58a62, // clay
  Energy: 0xb9c552, // lime — no longer yellow, which now means money
  Transit: 0x6fb193, // sage
};

/**
 * S7: a short, fixed three-letter code per network, printed in the tile's category band (the band's colour is the
 * primary category cue; the code backs it up for colour-blind players). Display-only.
 */
export const CATEGORY_CODE: Readonly<Record<NetworkId, string>> = {
  Living: 'LIV',
  Technology: 'TEC',
  Culture: 'CUL',
  Industry: 'IND',
  Energy: 'NRG',
  Transit: 'TRN',
};

/** Same glyphs as ../ui/category.ts (kept in sync manually — both are small, fixed six-entry tables). */
export const CATEGORY_GLYPH: Readonly<Record<NetworkId, string>> = {
  Living: '◉',
  Technology: '◆',
  Culture: '✦',
  Industry: '▰',
  Energy: '⚡',
  Transit: '⇄',
};

/**
 * B1.7: a small glyph per special tile, keyed by the real tile's own `name`
 * field (packages/engine-v2/src/board.ts — 'District Hub', 'Exchange',
 * 'Event', 'Market', 'Junction', 'Pulse', a fixed, stable set) — so the 6
 * hexagon-corner special tiles read as intentionally designed landmarks
 * rather than blank holes in the board. Purely decorative.
 *
 * Stage 4 (engine-v2 migration): v0.1's special-tile names/positions
 * (District Hub, Pulse Relay, Audit, Exchange, Windfall, every 4th tile)
 * do not match engine-v2's (District Hub, Exchange, Event, Market, Junction,
 * Pulse, at tiles 0/4/7/11/15/18 — NOT evenly spaced). Only "District Hub"
 * and "Exchange" carry over by name; the other four are genuinely new
 * special-tile identities, not renames of the old ones. None of engine-v2's
 * special tiles have a defined gameplay effect yet (landing on one is a
 * no-op, per its own `SpecialTile` doc comment) — these glyphs remain purely
 * decorative landmark art, same as before.
 */
export const SPECIAL_GLYPH: Readonly<Record<string, string>> = {
  'District Hub': '⌂',
  Exchange: '⇅',
  Event: '◈',
  Market: '⚖',
  Junction: '◇',
  Pulse: '✦',
};

/** Player seat → a distinct, always-visible seat color (S23a: its own family — deep blue, plum, teal, charcoal). Seat order is always p1..p4 (docs/SERVER_PROTOCOL.md §2), so index = seat - 1. B2.1: this is now the ONE seat-tied visual element on a token's character (see characters.ts) — the character identity itself (founder/runner/engineer/explorer) is seat-independent. */
// S23a: seat colours are no longer borrowed from the category palette (seats 2–4 were IDENTICAL to Industry, Living and
// Culture). Deep, saturated pawn colours instead — clear of the pastel category strips, of each other, and of
// terracotta (the active-player highlight) and gold; white text on each (≥ 4.9:1).
// Each is also ≥ 4.9:1 as TEXT on ivory (the auction panel names the high bidder in their seat colour).
// S25: IDENTICAL in both themes — a player's colour never changes with the theme. Used for every fill (pawn accents,
// badges, owner symbols, bidder chips — all carrying white text).
export const SEAT_COLOR: readonly number[] = [0x2f5fb0, 0x8a3d86, 0x0b6e77, 0x33363d];

/**
 * S25: the seat colour used for STROKES, tints, borders and dots — the same as SEAT_COLOR, except where legibility
 * demands otherwise: in the dark theme seat 4's charcoal cannot read on dark surfaces, so it strokes in a neutral
 * grey. Seats 1–3 stroke in their own colour in both themes (an owner ring on a dark card gets a light edge instead).
 */
export const SEAT_LINE: number[] = [...SEAT_COLOR];
const DARK_SEAT_LINE: readonly number[] = [0x2f5fb0, 0x8a3d86, 0x0b6e77, 0x8e939b];

let currentTheme: BoardTheme = 'light';

/** S25: refill the live tables for `theme`. Idempotent. The scene repaints separately (BoardScene.applyTheme). */
export function applyBoardTheme(theme: BoardTheme): void {
  currentTheme = theme;
  Object.assign(COLOR, theme === 'dark' ? DARK_COLOR : LIGHT_COLOR);
  Object.assign(TEXT, theme === 'dark' ? DARK_TEXT : LIGHT_TEXT);
  SEAT_LINE.splice(0, SEAT_LINE.length, ...(theme === 'dark' ? DARK_SEAT_LINE : SEAT_COLOR));
}

export function boardTheme(): BoardTheme {
  return currentTheme;
}

/** p1..p4 → 0..3, matching docs/SERVER_PROTOCOL.md §2's fixed seat-id scheme. Falls back to 0 for any unexpected id shape rather than throwing — a rendering concern only, never a legality check. Pure; shared by boardData.ts and the seat-color lookups below. */
export function seatIndexOf(id: string): number {
  const n = Number(id.slice(1));
  return Number.isInteger(n) && n >= 1 ? (n - 1) % SEAT_COLOR.length : 0;
}

/** B2.2: the CSS-hex-string form of a player's seat color, for React/CSS consumers (roster edges, history dots, owner badges' accents). S25: the theme's STROKE colour (SEAT_LINE) — use seatFillHex for a fill carrying white text. */
export function seatColorHex(id: string): string {
  const idx = seatIndexOf(id);
  return `#${(SEAT_LINE[idx] ?? SEAT_LINE[0]!).toString(16).padStart(6, '0')}`;
}

/** S25: a player's seat colour as a FILL (identical in both themes; white text on it is ≥ 4.9:1). */
export function seatFillHex(id: string): string {
  const idx = seatIndexOf(id);
  return `#${(SEAT_COLOR[idx] ?? SEAT_COLOR[0]!).toString(16).padStart(6, '0')}`;
}

export const FONT_HEADING = 'Nunito, sans-serif'; // S23a (SIL OFL 1.1)
export const FONT_MONO = 'IBM Plex Mono, monospace';

export const TILE = {
  /**
   * S7: the board is now sized to FIT its box rather than by a flat 10% margin. These are how far beyond a tile's
   * centre the board's content actually reaches, in hexRadii: above — a token resting on a top tile
   * (`tokenYOffset + tokenReach`); `extentBelow` — a bottom tile's own lower edge plus
   * its offset shadow; `extentSide` — a side tile's own half-width plus its stroke.
   */
  /** How far above a tile's centre a resting token sits (S7: raised from 0.98 so its seat badge clears the district name). */
  tokenYOffset: 1.2,
  /** How far a token's own visuals (ring, active-player pulse) reach above the token's centre. */
  tokenReach: 0.68,
  extentBelow: 0.95,
  extentSide: 1.05,
  /** S7: breathing room between the board's outermost content and the canvas edge, as a fraction of min(width, height) (never under 6px). */
  edgePadRatio: 0.01,
  /** Hex radius as a fraction of the chord distance between adjacent tile centers — the primary size driver. S7: raised from 0.49 to 0.5, the non-overlap limit (`hexRadius * 2 <= chord`). Along every side of the pointy-top board the flat-top tiles meet edge-to-edge, so this still leaves a visible gap of ~13% of the chord between neighbours. */
  hexRadiusOfChord: 0.5,
  /** Token size relative to hexRadius — larger than B1's so tokens are immediately visible, not lost against tile art (PART D). B1.6: nudged up again for stronger visual hierarchy against the tile. B1.7: nudged once more for maximum readability against the new tile content. */
  tokenSizeRatio: 0.47,
  /** B1.6: rounded-hex corner radius as a fraction of hexRadius — subtle/premium, never pill-shaped. */
  cornerRadiusRatio: 0.1,
} as const;

/** Compact "building" upgrade markers (PART H) — small enough to read at normal board scale, never Monopoly-style houses. */
export const UPGRADE_MARKER = {
  widthOfHex: 0.16,
  heightPerLevel: 0.22,
} as const;
