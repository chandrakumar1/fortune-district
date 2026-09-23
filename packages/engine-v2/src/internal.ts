/**
 * Internal helpers shared by the rule modules. Not exported wholesale from
 * the package (a few pure functions are re-exported individually by
 * index.ts, mirroring packages/engine's convention).
 *
 * Pattern: applyCommand deep-copies the incoming state into a mutable Draft,
 * rule functions mutate the draft and push events, and the draft is returned
 * as the new state. Inputs are never mutated.
 */

import { BOARD, districtsOf } from './board.ts';
import {
  AUCTION_MIN_BID_MULTIPLIER,
  BOARD_TILE_COUNT,
  DEVELOPMENT_COST,
  DEVELOPMENT_INCOME_MULTIPLIER,
  DEVELOPMENT_LIQUIDATION_REFUND_RATIO,
  EMERGENCY_CREDIT_COST_MULTIPLIER,
  MAX_DEVELOPMENT_LEVEL,
  NETWORK_BONUS_MULTIPLIER,
  PLEDGE_RECOVERY_MULTIPLIER,
  PLEDGE_VALUE_MULTIPLIER,
  UNIT_FRACTION,
} from './constants.ts';
import type { DevelopmentLevel } from './constants.ts';
import { fraction } from './money.ts';
import type { Board, Credits, DistrictTile, GameEvent, GameState, NetworkId, PendingTrade, Phase, PlayerId, RngState, TileIndex } from './types.ts';

// ---------------------------------------------------------------------------
// Draft (mutable working copy)
// ---------------------------------------------------------------------------

export interface MutablePlayer {
  id: PlayerId;
  seat: number;
  displayName: string;
  cash: Credits;
  position: TileIndex;
  /** PROPOSED/TEMPORARY foundational state (Phase C1) — see types.ts's PlayerState.active. */
  active: boolean;
  /** PROPOSED/TEMPORARY foundational state (Phase C1) — see types.ts's PlayerState.debt. */
  debt: Credits;
}

export interface Draft {
  matchId: string;
  config: GameState['config'];
  rng: RngState;
  phase: Phase;
  board: Board;
  players: MutablePlayer[];
  ownership: Record<TileIndex, PlayerId>;
  development: Record<TileIndex, DevelopmentLevel>;
  developmentSpend: Record<TileIndex, Credits>;
  /** PROPOSED/TEMPORARY foundational state (Phase C1) — see types.ts's GameState.pledged. */
  pledged: Record<TileIndex, boolean>;
  /** §25.7, Phase C8 — see types.ts's GameState.pendingTrade. */
  pendingTrade: PendingTrade | null;
  eventLog: GameEvent[];
  nextSeq: number;
  /** Events produced by the current applyCommand call. */
  newEvents: GameEvent[];
}

export function toDraft(state: GameState): Draft {
  return {
    matchId: state.matchId,
    config: state.config,
    rng: state.rng,
    phase: state.phase,
    board: state.board,
    players: state.players.map((p) => ({ ...p })),
    ownership: { ...state.ownership },
    development: { ...state.development },
    developmentSpend: { ...state.developmentSpend },
    pledged: { ...state.pledged },
    pendingTrade: state.pendingTrade,
    eventLog: state.eventLog.slice(),
    nextSeq: state.nextSeq,
    newEvents: [],
  };
}

export function fromDraft(d: Draft): GameState {
  // Key order is fixed by construction so JSON.stringify is stable (hashState).
  return {
    matchId: d.matchId,
    config: d.config,
    rng: d.rng,
    phase: d.phase,
    board: d.board,
    players: d.players,
    ownership: d.ownership,
    development: d.development,
    developmentSpend: d.developmentSpend,
    pledged: d.pledged,
    pendingTrade: d.pendingTrade,
    eventLog: d.eventLog,
    nextSeq: d.nextSeq,
  };
}

type EventBody = GameEvent extends infer E ? (E extends GameEvent ? Omit<E, 'seq'> : never) : never;

export function emit(d: Draft, body: EventBody): void {
  const event = { seq: d.nextSeq, ...body } as GameEvent;
  d.nextSeq += 1;
  d.eventLog.push(event);
  d.newEvents.push(event);
}

export function playerOf(d: Pick<Draft, 'players'>, id: PlayerId): MutablePlayer {
  const p = d.players.find((x) => x.id === id);
  if (!p) throw new Error(`unknown player ${id}`);
  return p;
}

export function districtAt(board: Board, index: TileIndex): DistrictTile {
  const t = board[index];
  if (!t || t.kind !== 'district') throw new Error(`tile ${index} is not a district`);
  return t;
}

// ---------------------------------------------------------------------------
// Networks / income (§25.3, §25.5)
// ---------------------------------------------------------------------------

/**
 * §25.5: a network is complete only when the owner holds all three districts
 * AND none of the three is currently pledged — a pledged member suspends the
 * bonus for the whole network, not just itself (Phase C1 extension).
 */
export function ownsFullNetwork(s: Pick<GameState, 'ownership' | 'pledged'>, owner: PlayerId, network: NetworkId): boolean {
  return districtsOf(network).every((i) => s.ownership[i] === owner && !s.pledged[i]);
}

/**
 * §25.3: floor( BaseIncome × DevelopmentMultiplier × NetworkBonusMultiplier ×
 * EventModifier ). EventModifier is always 1 in this slice (no economic
 * events yet, OQ-15) — folded in as the unit fraction so the formula's shape
 * already has a place for it later. No cap.
 *
 * §25.6 (Phase C1 extension): a pledged district produces no income at all,
 * regardless of development or network status.
 */
export function incomeFor(s: Pick<GameState, 'board' | 'ownership' | 'development' | 'pledged'>, tileIndex: TileIndex): Credits {
  const tile = districtAt(s.board, tileIndex);
  const owner = s.ownership[tileIndex];
  if (owner === undefined) return 0;
  if (s.pledged[tileIndex]) return 0;
  const level = s.development[tileIndex] ?? 0;
  const dev = DEVELOPMENT_INCOME_MULTIPLIER[level];
  const net = ownsFullNetwork(s, owner, tile.network) ? NETWORK_BONUS_MULTIPLIER : UNIT_FRACTION;
  const event = UNIT_FRACTION; // EventModifier = 1 for this slice.
  return fraction(tile.baseIncome, dev.numerator * net.numerator * event.numerator, dev.denominator * net.denominator * event.denominator);
}

// ---------------------------------------------------------------------------
// Development (§25.4)
// ---------------------------------------------------------------------------

/** ₡ cost to advance from `currentLevel` to the next one. Throws at the cap — callers check the cap first. */
export function developmentCostFor(currentLevel: DevelopmentLevel): Credits {
  switch (currentLevel) {
    case 0:
      return DEVELOPMENT_COST[1];
    case 1:
      return DEVELOPMENT_COST[2];
    case 2:
      return DEVELOPMENT_COST[3];
    case 3:
      throw new Error('already at max development level');
  }
}

export function canDevelop(level: DevelopmentLevel): boolean {
  return level < MAX_DEVELOPMENT_LEVEL;
}

// ---------------------------------------------------------------------------
// Development liquidation (§25.6 step 2, Phase C2)
// ---------------------------------------------------------------------------

/**
 * ₡ refunded for removing one development level, landing at `levelAfter`
 * (the level *after* the removal — 0, 1, or 2). §25.6: ~50% of the ₡
 * originally spent to reach the level being removed — i.e. exactly
 * `developmentCostFor(levelAfter)`, the same lookup `DEVELOP_DISTRICT` uses,
 * read in reverse. Uses DEVELOPMENT_LIQUIDATION_REFUND_RATIO — the one
 * place that constant is read.
 */
export function liquidationRefundFor(levelAfter: Exclude<DevelopmentLevel, 3>): Credits {
  const originalCost = developmentCostFor(levelAfter);
  return fraction(originalCost, DEVELOPMENT_LIQUIDATION_REFUND_RATIO.numerator, DEVELOPMENT_LIQUIDATION_REFUND_RATIO.denominator);
}

// ---------------------------------------------------------------------------
// Pledging (§25.6 step 3, Phase C3)
// ---------------------------------------------------------------------------

/**
 * ₡ received for pledging a district: ~50% of its FIXED tier price (§25.1)
 * — never a fluctuating "current value," to keep this deterministic and
 * non-exploitable (§25.10). Uses PLEDGE_VALUE_MULTIPLIER — the one place
 * that constant is read.
 */
export function pledgeValueFor(price: Credits): Credits {
  return fraction(price, PLEDGE_VALUE_MULTIPLIER.numerator, PLEDGE_VALUE_MULTIPLIER.denominator);
}

// ---------------------------------------------------------------------------
// Pledge recovery (§25.6 "Recovering a pledge", Phase C4)
// ---------------------------------------------------------------------------

/**
 * ₡ cost to recover a pledged district: 110% of the pledge value it would
 * currently produce (itself derived from the FIXED tier price, never a
 * fluctuating "current value" or the development level — §25.6, §25.10).
 * Uses PLEDGE_RECOVERY_MULTIPLIER — the one place that constant is read.
 */
export function pledgeRecoveryCostFor(price: Credits): Credits {
  const pledgeValue = pledgeValueFor(price);
  return fraction(pledgeValue, PLEDGE_RECOVERY_MULTIPLIER.numerator, PLEDGE_RECOVERY_MULTIPLIER.denominator);
}

// ---------------------------------------------------------------------------
// Emergency credit (§25.6 step 4, Phase C5)
// ---------------------------------------------------------------------------

/**
 * ₡ debt incurred for drawing `amountDrawn` of emergency credit: 110% of
 * whatever was actually drawn (proportional, not the flat EMERGENCY_CREDIT_OWED
 * — that constant only describes the FULL ₡500 case). Uses
 * EMERGENCY_CREDIT_COST_MULTIPLIER — the one place that constant is read.
 */
export function emergencyCreditDebtFor(amountDrawn: Credits): Credits {
  return fraction(amountDrawn, EMERGENCY_CREDIT_COST_MULTIPLIER.numerator, EMERGENCY_CREDIT_COST_MULTIPLIER.denominator);
}

// ---------------------------------------------------------------------------
// Auctions (§25.8, §11, Phase C7)
// ---------------------------------------------------------------------------

/**
 * ₡ minimum legal auction bid: half the district's FIXED tier price (§25.8)
 * — reused unchanged from packages/engine's existing auction mechanism, not
 * a new v0.2 number (§25.2: bidding rules "remain deferred where not
 * already defined by the existing auction phase"). Uses
 * AUCTION_MIN_BID_MULTIPLIER — the one place that constant is read.
 */
export function minimumBidFor(price: Credits): Credits {
  return fraction(price, AUCTION_MIN_BID_MULTIPLIER.numerator, AUCTION_MIN_BID_MULTIPLIER.denominator);
}

const DISTRICT_HUB_INDEX = BOARD.findIndex((t) => t.kind === 'special' && t.name === 'District Hub');

/**
 * Forward distance from `position` to the District Hub on the one-way
 * 24-tile loop (0 when standing on it) — the existing auction tie-break's
 * geometry (packages/engine/src/auction.ts's `forwardDistanceToHub`),
 * reused unchanged for v0.2's board.
 */
export function forwardDistanceToHub(position: TileIndex): number {
  return (DISTRICT_HUB_INDEX - position + BOARD_TILE_COUNT) % BOARD_TILE_COUNT;
}
