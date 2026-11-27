/**
 * category — presentation-only glyph/CSS-variable mapping for the six
 * district networks (docs visual direction, Session 2; network terminology
 * per docs/GAME_DESIGN_V0.2.md §25.0). Pure lookup, no game logic: the
 * network itself always comes from real board/state data
 * (DistrictTile.network / OwnedProperty.network), never invented here.
 * Network color is never the only identifier — every caller pairs this
 * glyph with the network's text name.
 *
 * Stage 4 (engine-v2 migration): v0.1's six categories (Residential, Tech,
 * Leisure, Industry, Energy, Transit) are renamed to engine-v2's six
 * NetworkIds (Living, Technology, Culture, Industry, Energy, Transit) —
 * Industry/Energy/Transit are unchanged in name; Residential→Living,
 * Tech→Technology, Leisure→Culture are genuine renames, not the same
 * concept under a new label (NetworkId is the real, authoritative grouping
 * key in engine-v2; it is not reinterpreted here). Glyphs/colors are kept
 * exactly as before, just retargeted to the new keys — no visual redesign.
 */

import type { NetworkId } from '../engine.ts';

const GLYPH: Readonly<Record<NetworkId, string>> = {
  Living: '◉',
  Technology: '◆',
  Culture: '✦',
  Industry: '▰',
  Energy: '⚡',
  Transit: '⇄',
};

const CSS_VAR: Readonly<Record<NetworkId, string>> = {
  Living: '--cat-residential',
  Technology: '--cat-tech',
  Culture: '--cat-leisure',
  Industry: '--cat-industry',
  Energy: '--cat-energy',
  Transit: '--cat-transit',
};

export function categoryGlyph(network: NetworkId): string {
  return GLYPH[network];
}

/** The CSS custom property (declared in theme.css) carrying this network's accent color. CSS variable names themselves are unchanged (still `--cat-*`) — purely a stylesheet detail, not user-visible, and renaming them is not required by the engine-v2 migration. */
export function categoryColorVar(network: NetworkId): string {
  return `var(${CSS_VAR[network]})`;
}
