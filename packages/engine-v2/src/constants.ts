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
// Restored founding pillars (product decision, v0.2 restoration pass):
// fixed 12-round match, no elimination, 25% payment cap — LOCKED, not
// PROPOSED/simulation-candidate numbers like the rest of this file. Any
// future change requires explicit design-owner sign-off, per the same
// product decision that restored them.
// ---------------------------------------------------------------------------

/** LOCKED. The match is exactly this many rounds — restored from v0.1 (packages/engine/src/constants.ts's own ROUND_COUNT), not a v0.2 invention. One round = one lap of turns through every seated player. */
export const ROUND_COUNT = 12;

/** LOCKED. A landing payment may take at most this fraction of the payer's current cash in one immediate payment — restored from v0.1's PAYMENT_CAP_NUMERATOR/DENOMINATOR (packages/engine/src/constants.ts). Any shortfall becomes persistent debt (turn.ts) rather than opening a path toward elimination. */
export const PAYMENT_CAP_MULTIPLIER: Fraction = { numerator: 1, denominator: 4 };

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

// ---------------------------------------------------------------------------
// Financial rescue sequence (§25.6 — PROPOSED/TEMPORARY numbers). Phase C1
// centralized these here so C2–C5 wouldn't scatter them; all are now used:
// liquidation (C2), pledging/recovery (C3/C4), emergency credit (C5).
// ---------------------------------------------------------------------------

/** PROPOSED/TEMPORARY — refund fraction when liquidating one development level (§25.6 step 2; Phase C2). */
export const DEVELOPMENT_LIQUIDATION_REFUND_RATIO: Fraction = { numerator: 1, denominator: 2 };

/** PROPOSED/TEMPORARY — pledge value as a fraction of the district's fixed tier price (§25.1, §25.6 step 3; Phase C3). */
export const PLEDGE_VALUE_MULTIPLIER: Fraction = { numerator: 1, denominator: 2 };

/** PROPOSED/TEMPORARY — cost to recover a pledged district, as a fraction of the amount received when pledging it (§25.6; Phase C4). */
export const PLEDGE_RECOVERY_MULTIPLIER: Fraction = { numerator: 11, denominator: 10 };

/** PROPOSED/TEMPORARY — maximum emergency credit drawn in one crisis (§25.6 step 4; Phase C5). At most one draw per obligation — see PlayerState.debt / Phase's `emergencyCreditUsed`. */
export const EMERGENCY_CREDIT_MAX_DRAWN = 500;

/** PROPOSED/TEMPORARY — total repayment obligation for a FULL (₡500) emergency-credit draw (§25.6 step 4; Phase C5) — i.e. EMERGENCY_CREDIT_MAX_DRAWN × EMERGENCY_CREDIT_COST_MULTIPLIER. A partial draw owes proportionally less; see `emergencyCreditDebtFor` in internal.ts, the only place EMERGENCY_CREDIT_COST_MULTIPLIER is read. */
export const EMERGENCY_CREDIT_OWED = 550;

/** PROPOSED/TEMPORARY — the ~10% liquidity cost of emergency credit, as an exact fraction (matches EMERGENCY_CREDIT_OWED / EMERGENCY_CREDIT_MAX_DRAWN = 550/500 = 11/10). Kept as its own constant, not reused from PLEDGE_RECOVERY_MULTIPLIER, even though the two currently share the same ~10% figure — they are independently tunable design numbers that happen to match, not one number wearing two names. */
export const EMERGENCY_CREDIT_COST_MULTIPLIER: Fraction = { numerator: 11, denominator: 10 };

// ---------------------------------------------------------------------------
// Auctions (§25.8, §11 — Phase C7; ascending since S18b). The opening-bid
// ratio below is the owner's S18c number; the auction clock (8 s, reset to
// 5 s by each bid) lives in the server, since this engine has no wall clock.
// ---------------------------------------------------------------------------

/**
 * The OPENING bid of an ascending auction, as a fraction of the district's fixed tier price (§25.8). S18c (owner
 * decision): 1/2. S18b had raised it to 3/4; measured over 1,000 matches, the higher opening priced bidders out
 * before bidding started (more zero-bid auctions, more districts left unowned).
 */
export const AUCTION_MIN_BID_MULTIPLIER: Fraction = { numerator: 1, denominator: 2 };

// ---------------------------------------------------------------------------
// Trading (§25.7 — LOCKED human-facing bounded trade design, product
// decision): each side is at most one district, optionally with a fixed cash
// tier alongside it (S13b), or a fixed cash tier alone. No bundles, no
// arbitrary cash.
// ---------------------------------------------------------------------------

/**
 * LOCKED. The only non-zero cash amounts either side of a trade may use —
 * alone, or alongside a district (S13b)
 * (docs/GAME_DESIGN_V0.2.md §25.7 trade-tier table — product decision,
 * Stage 5 contract reconciliation). Deliberately NOT derived from
 * `TIER_PRICE` above: the Entry/Growth trade tiers happen to equal the
 * matching district list price (₡125/₡250), but the top trade tier is its
 * own independently-locked value (₡400) — distinct from the Premium
 * district list price (₡375, `TIER_PRICE.premium`, unchanged). The two
 * scales coincide at the bottom two tiers and diverge at the top one; do
 * not reintroduce the `TIER_PRICE`-derived form, and do not change
 * `TIER_PRICE.premium` to "fix" this — district list pricing and the trade
 * cash-tier contract are two independently-locked numbers that happen to
 * partially overlap. A ₡0 side is handled separately (it means "one
 * district, no cash," not "cash tier ₡0") — see `validateTradeOffer` in
 * trade.ts.
 */
export const TRADE_CASH_TIERS: readonly number[] = [125, 250, 400];

// ---------------------------------------------------------------------------
// Passive network yield (§25.5 extension — LOCKED, product decision): a
// completed network pays its owner a flat credit at ROUND_ENDED, based on
// the network's combined BASE income — independent of the existing +25%
// landing-income bonus (NETWORK_BONUS_MULTIPLIER above), list price, and
// development level.
// ---------------------------------------------------------------------------

/** LOCKED. 25% of a completed network's combined BASE income (§25.1 TIER_BASE_INCOME — currently 20+40+65=125 for every network), floored — see passive.ts's `passiveYieldFor`. Not list price, not developed/current income, not a flat amount unrelated to the three base incomes. */
export const PASSIVE_NETWORK_YIELD_MULTIPLIER: Fraction = { numerator: 1, denominator: 4 };

// ---------------------------------------------------------------------------
// City Pulse / Economic Events (head of §25 — LOCKED; S27b, owner-approved engine change)
// ---------------------------------------------------------------------------

/** LOCKED. The three rounds at which a City Pulse event becomes active. */
export const CITY_PULSE_ROUNDS: readonly number[] = [4, 7, 10];
/** LOCKED. Each event is revealed (telegraphed) this many rounds before it activates. */
export const CITY_PULSE_TELEGRAPH_LEAD_ROUNDS = 1;
/** LOCKED. The boosted network's landing income multiplier: ×1.5. */
export const PULSE_BOOST: Fraction = { numerator: 3, denominator: 2 };
/** LOCKED. The suppressed network's landing income multiplier: ×0.6. */
export const PULSE_SUPPRESS: Fraction = { numerator: 3, denominator: 5 };
/**
 * S27b: City Pulse draws from the match's own seeded generator (rng.ts `rawDraw(seed, counter)`), but from a RESERVED
 * counter range far above anything the dice or the seat shuffle reach — so the main counter (`GameState.rng.counter`)
 * is never advanced by a Pulse draw and every dice sequence is unchanged. Event k (0, 1, 2) draws from
 * `PULSE_RNG_COUNTER_BASE + k × PULSE_RNG_COUNTER_STRIDE` onward.
 */
export const PULSE_RNG_COUNTER_BASE = 0x4000_0000;
export const PULSE_RNG_COUNTER_STRIDE = 0x100;
