/**
 * Fortune District v0.2 — engine-v2 type contracts (Phase A + minimal Phase B).
 *
 * Mirrors packages/engine's discipline (ADR-0001): everything in GameState is
 * plain, JSON-serialisable data — no classes, `Date`, `Map`/`Set`, functions.
 * No `enum`/`namespace`/parameter properties (erasable syntax only).
 *
 * Scope: only what docs/GAME_DESIGN_V0.2.md §25.0–§25.5 locks/proposes for
 * board, movement, purchase, income and development. No auctions, trading,
 * pledging, emergency credit, bankruptcy, Market Pressure, or round concept —
 * see README.md for the exact boundary.
 */

// ---------------------------------------------------------------------------
// Primitives
// ---------------------------------------------------------------------------

/** Integer Fortune Credits (₡). */
export type Credits = number;

export type PlayerId = string;
export type MatchId = string;

/** 0-based position on the 24-tile loop. */
export type TileIndex = number;

/** Seat order index, 0-based. Assigned by seeded shuffle at START_MATCH. */
export type Seat = number;

/** Who issued a command. `'host'` starts the match; no other host-only command exists in this slice. */
export type Actor = PlayerId | 'host';

/** The six locked networks (docs/GAME_DESIGN_V0.2.md §25.0). */
export type NetworkId = 'Living' | 'Technology' | 'Culture' | 'Industry' | 'Energy' | 'Transit';

// ---------------------------------------------------------------------------
// Board
// ---------------------------------------------------------------------------

/**
 * A special tile exists and is positioned, per §25.0 — its effect is
 * deliberately not implemented here (OQ-30). Landing on one is a no-op.
 */
export interface SpecialTile {
  readonly kind: 'special';
  readonly index: TileIndex;
  readonly name: string;
}

export interface DistrictTile {
  readonly kind: 'district';
  readonly index: TileIndex;
  readonly name: string;
  readonly network: NetworkId;
  readonly tier: import('./constants.ts').Tier;
  readonly price: Credits;
  readonly baseIncome: Credits;
}

export type Tile = SpecialTile | DistrictTile;

/** Exactly 24 tiles, index === array position. */
export type Board = readonly Tile[];

// ---------------------------------------------------------------------------
// Players
// ---------------------------------------------------------------------------

export interface PlayerState {
  readonly id: PlayerId;
  readonly seat: Seat;
  readonly displayName: string;
  readonly cash: Credits;
  readonly position: TileIndex;
}

// ---------------------------------------------------------------------------
// Turn sub-steps / phase machine
// ---------------------------------------------------------------------------

export type TurnStep =
  /** Dice already rolled at turn start; ADVANCE consumes them. */
  | { readonly kind: 'roll'; readonly dice: readonly [number, number] }
  /** Landed on an unowned district; waiting for buy / decline. */
  | { readonly kind: 'buy_or_decline'; readonly tileIndex: TileIndex }
  /** Post-move action window: up to DEVELOPMENTS_PER_TURN development actions (constants.ts), then END_TURN. */
  | { readonly kind: 'actions'; readonly developmentsThisTurn: number };

/**
 * No `'ended'` variant in this slice: nothing here can end a match. v0.2's
 * actual end condition (one financially active player remains) depends on
 * bankruptcy, which is not implemented yet — see README.md.
 */
export type Phase = { readonly kind: 'lobby' } | { readonly kind: 'turn'; readonly activePlayer: PlayerId; readonly step: TurnStep };

// ---------------------------------------------------------------------------
// Randomness — same design as packages/engine (ADR-0001), written independently
// ---------------------------------------------------------------------------

export interface RngState {
  readonly seed: number;
  readonly counter: number;
}

// ---------------------------------------------------------------------------
// Match configuration / state
// ---------------------------------------------------------------------------

export interface MatchConfig {
  readonly matchId: MatchId;
  readonly seed: number;
  /** 2–4 entries. Seat order is assigned by seeded shuffle at START_MATCH. */
  readonly players: readonly { readonly id: PlayerId; readonly displayName: string }[];
}

export interface GameState {
  readonly matchId: MatchId;
  readonly config: MatchConfig;
  readonly rng: RngState;
  readonly phase: Phase;
  readonly board: Board;
  /** In seat order once the match has started. */
  readonly players: readonly PlayerState[];
  /** tileIndex → owner. Absent key = unowned. */
  readonly ownership: Readonly<Record<TileIndex, PlayerId>>;
  /** tileIndex → development level 0–3. Absent = 0. */
  readonly development: Readonly<Record<TileIndex, import('./constants.ts').DevelopmentLevel>>;
  /** tileIndex → cumulative ₡ spent developing it (still standing). Absent = 0. */
  readonly developmentSpend: Readonly<Record<TileIndex, Credits>>;
  /** Append-only. */
  readonly eventLog: readonly GameEvent[];
  /** Next event sequence number. */
  readonly nextSeq: number;
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

interface BaseCommand {
  readonly by: Actor;
}

export type Command =
  | (BaseCommand & { readonly type: 'START_MATCH' })
  | (BaseCommand & { readonly type: 'ADVANCE' })
  | (BaseCommand & { readonly type: 'BUY_DISTRICT'; readonly tileIndex: TileIndex })
  | (BaseCommand & { readonly type: 'DECLINE_DISTRICT'; readonly tileIndex: TileIndex })
  | (BaseCommand & { readonly type: 'DEVELOP_DISTRICT'; readonly tileIndex: TileIndex })
  | (BaseCommand & { readonly type: 'END_TURN' });

export type CommandType = Command['type'];

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

interface BaseEvent {
  readonly seq: number;
}

export type GameEvent =
  | (BaseEvent & { readonly type: 'MATCH_STARTED'; readonly seatOrder: readonly PlayerId[] })
  | (BaseEvent & { readonly type: 'TURN_STARTED'; readonly player: PlayerId })
  | (BaseEvent & { readonly type: 'DICE_ROLLED'; readonly player: PlayerId; readonly dice: readonly [number, number] })
  | (BaseEvent & {
      readonly type: 'PLAYER_MOVED';
      readonly player: PlayerId;
      readonly from: TileIndex;
      readonly to: TileIndex;
      readonly steps: number;
      readonly dice: readonly [number, number];
    })
  /** A no-op landing — special tiles are inert in this slice (OQ-30). */
  | (BaseEvent & { readonly type: 'LANDED_ON_SPECIAL'; readonly player: PlayerId; readonly tileIndex: TileIndex })
  | (BaseEvent & { readonly type: 'DISTRICT_OFFERED'; readonly player: PlayerId; readonly tileIndex: TileIndex })
  | (BaseEvent & { readonly type: 'DISTRICT_PURCHASED'; readonly player: PlayerId; readonly tileIndex: TileIndex; readonly price: Credits })
  | (BaseEvent & { readonly type: 'DISTRICT_DECLINED'; readonly player: PlayerId; readonly tileIndex: TileIndex })
  | (BaseEvent & {
      readonly type: 'INCOME_PAID';
      readonly payer: PlayerId;
      readonly owner: PlayerId;
      readonly tileIndex: TileIndex;
      readonly amount: Credits;
    })
  | (BaseEvent & {
      readonly type: 'DISTRICT_DEVELOPED';
      readonly player: PlayerId;
      readonly tileIndex: TileIndex;
      readonly level: import('./constants.ts').DevelopmentLevel;
      readonly cost: Credits;
    })
  | (BaseEvent & { readonly type: 'TURN_ENDED'; readonly player: PlayerId });

export type GameEventType = GameEvent['type'];

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export type RuleViolationCode =
  | 'NOT_YOUR_TURN'
  | 'WRONG_PHASE'
  | 'UNKNOWN_COMMAND'
  | 'INSUFFICIENT_FUNDS'
  | 'DISTRICT_NOT_AVAILABLE'
  | 'DEVELOPMENT_NOT_ALLOWED'
  | 'INVALID_PLAYER_COUNT'
  | 'MATCH_ALREADY_STARTED';

export interface RuleViolation {
  readonly code: RuleViolationCode;
  readonly message: string;
  readonly command: Command;
}

export type ApplyResult =
  | { readonly ok: true; readonly state: GameState; readonly events: readonly GameEvent[] }
  | { readonly ok: false; readonly error: RuleViolation };
