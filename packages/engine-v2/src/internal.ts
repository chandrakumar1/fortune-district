/**
 * Internal helpers shared by the rule modules. Not exported wholesale from
 * the package (a few pure functions are re-exported individually by
 * index.ts, mirroring packages/engine's convention).
 *
 * Pattern: applyCommand deep-copies the incoming state into a mutable Draft,
 * rule functions mutate the draft and push events, and the draft is returned
 * as the new state. Inputs are never mutated.
 */

import { districtsOf } from './board.ts';
import { DEVELOPMENT_COST, DEVELOPMENT_INCOME_MULTIPLIER, MAX_DEVELOPMENT_LEVEL, NETWORK_BONUS_MULTIPLIER, UNIT_FRACTION } from './constants.ts';
import type { DevelopmentLevel } from './constants.ts';
import { fraction } from './money.ts';
import type { Board, Credits, DistrictTile, GameEvent, GameState, NetworkId, Phase, PlayerId, RngState, TileIndex } from './types.ts';

// ---------------------------------------------------------------------------
// Draft (mutable working copy)
// ---------------------------------------------------------------------------

export interface MutablePlayer {
  id: PlayerId;
  seat: number;
  displayName: string;
  cash: Credits;
  position: TileIndex;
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

export function ownsFullNetwork(s: Pick<GameState, 'ownership'>, owner: PlayerId, network: NetworkId): boolean {
  return districtsOf(network).every((i) => s.ownership[i] === owner);
}

/**
 * §25.3: floor( BaseIncome × DevelopmentMultiplier × NetworkBonusMultiplier ×
 * EventModifier ). EventModifier is always 1 in this slice (no economic
 * events yet, OQ-15) — folded in as the unit fraction so the formula's shape
 * already has a place for it later. No cap.
 */
export function incomeFor(s: Pick<GameState, 'board' | 'ownership' | 'development'>, tileIndex: TileIndex): Credits {
  const tile = districtAt(s.board, tileIndex);
  const owner = s.ownership[tileIndex];
  if (owner === undefined) return 0;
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
