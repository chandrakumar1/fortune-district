/**
 * Fortune District v0.2 — engine-v2 rule constants (Phase A + minimal Phase B).
 *
 * Every tunable economic number for this slice lives here, per instruction:
 * nothing below is scattered elsewhere in the engine. All values mirror
 * docs/GAME_DESIGN_V0.2.md §25.1/§25.4/§25.5 and are marked PROPOSED there —
 * expected to move once a v0.2 simulator exists. Structural values (player
 * count, tile counts, dice) are LOCKED. If a number here changes, the design
 * document changes first (same discipline as packages/engine/src/constants.ts).
 */

export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 4;

export const BOARD_TILE_COUNT = 24;
export const DISTRICT_TILE_COUNT = 18;
export const SPECIAL_TILE_COUNT = 6;

/** §25: two independent 1–6 dice; the player moves exactly their sum. */
export const DIE_SIDES = 6;

/** §24 — PROPOSED starting cash. */
export const STARTING_CASH = 1500;

// ---------------------------------------------------------------------------
// Property tiers (§25.1 — LOCKED mechanic: one Entry/Growth/Premium per
// network; PROPOSED numbers)
// ---------------------------------------------------------------------------

export type Tier = 'entry' | 'growth' | 'premium';

export const TIER_PRICE: Readonly<Record<Tier, number>> = { entry: 125, growth: 250, premium: 375 };
export const TIER_BASE_INCOME: Readonly<Record<Tier, number>> = { entry: 20, growth: 40, premium: 65 };

// ---------------------------------------------------------------------------
// Development (§25.4 — LOCKED structure: 4 sequential levels, one action per
// turn, hard cap at 3; PROPOSED costs/multipliers)
// ---------------------------------------------------------------------------

export type DevelopmentLevel = 0 | 1 | 2 | 3;
export const MAX_DEVELOPMENT_LEVEL: DevelopmentLevel = 3;
export const DEVELOPMENTS_PER_TURN = 1;

/** A plain numerator/denominator pair — no floating point in money math (mirrors packages/engine/src/money.ts's convention). */
export interface Fraction {
  readonly numerator: number;
  readonly denominator: number;
}

/** PROPOSED cost to reach each level from the previous one (Level 0 has no cost — it's the undeveloped starting state). */
export const DEVELOPMENT_COST: Readonly<Record<1 | 2 | 3, number>> = { 1: 90, 2: 175, 3: 300 };

/** PROPOSED income multiplier per level (1.0× / 1.5× / 2.0× / 3.0×), expressed as exact fractions. */
export const DEVELOPMENT_INCOME_MULTIPLIER: Readonly<Record<DevelopmentLevel, Fraction>> = {
  0: { numerator: 1, denominator: 1 },
  1: { numerator: 3, denominator: 2 },
  2: { numerator: 2, denominator: 1 },
  3: { numerator: 3, denominator: 1 },
};

// ---------------------------------------------------------------------------
// Network completion (§25.5 — LOCKED mechanic: full simultaneous ownership,
// applies only to that network's own income; PROPOSED magnitude)
// ---------------------------------------------------------------------------

/** PROPOSED +25% network-completion bonus, as an exact fraction. */
export const NETWORK_BONUS_MULTIPLIER: Fraction = { numerator: 5, denominator: 4 };

/** The identity fraction — used when a modifier does not apply. */
export const UNIT_FRACTION: Fraction = { numerator: 1, denominator: 1 };
