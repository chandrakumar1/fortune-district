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
  /**
   * Whether the player is still part of active economic play
   * (docs/GAME_DESIGN_V0.2.md §4, §25.9) — positive framing, not a
   * "bankrupt" flag. PROPOSED/TEMPORARY foundational state (Phase C1):
   * always `true` in this slice — nothing can set it `false` yet, since
   * bankruptcy itself is a later Phase C slice.
   */
  readonly active: boolean;
  /**
   * Outstanding emergency-credit repayment balance (§25.6, §25.10) — the
   * only debt-like ledger in v0.2. PROPOSED/TEMPORARY foundational state
   * (Phase C1): always `0` in this slice — nothing can draw emergency
   * credit or incur debt yet.
   */
  readonly debt: Credits;
}

// ---------------------------------------------------------------------------
// Turn sub-steps / phase machine
// ---------------------------------------------------------------------------

export type TurnStep =
  /** Dice already rolled at turn start; ADVANCE consumes them. */
  | { readonly kind: 'roll'; readonly dice: readonly [number, number] }
  /** Landed on an unowned district; waiting for buy / decline. */
  | { readonly kind: 'buy_or_decline'; readonly tileIndex: TileIndex }
  /**
   * Post-move action window: up to DEVELOPMENTS_PER_TURN development actions
   * (constants.ts), any number of pledge recoveries (§25.6, "Recovering a
   * pledge" — Phase C4; no per-turn cap specified), then END_TURN.
   */
  | { readonly kind: 'actions'; readonly developmentsThisTurn: number };

/**
 * No `'ended'` variant in this slice: nothing here can end a match. v0.2's
 * actual end condition (one financially active player remains) depends on
 * bankruptcy, which is not implemented yet — see README.md.
 *
 * `'obligation'` (§25.6): entered when a landing payment exceeds the payer's
 * cash. The turn does not proceed to the action window until the shortfall
 * is covered by the rescue sequence — so far, `LIQUIDATE_DEVELOPMENT`
 * (Phase C2, step 2) and `PLEDGE_DISTRICT` (Phase C3, step 3). Emergency
 * credit/bankruptcy (§25.6 steps 4–5) do not exist yet, so if a player owns
 * nothing left to liquidate or pledge and still owes something, the match
 * deterministically stays in this phase with no legal command available — a
 * known, documented boundary of this slice, not a bug (see README.md).
 */
export type Phase =
  | { readonly kind: 'lobby' }
  | { readonly kind: 'turn'; readonly activePlayer: PlayerId; readonly step: TurnStep }
  | {
      readonly kind: 'obligation';
      /** The player who owes the remainder — always whoever was already the active player. */
      readonly payer: PlayerId;
      /** The district owner still owed the remainder. */
      readonly owedTo: PlayerId;
      /** The district whose landing payment created this obligation (for reference/telegraphing). */
      readonly tileIndex: TileIndex;
      /** ₡ still owed after cash and any liquidation so far. Always > 0 while this phase is active. */
      readonly amountRemaining: Credits;
    };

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
  /**
   * tileIndex → whether the district is currently pledged (§25.6). Ownership
   * is unaffected by pledging: a pledged district's owner does not change,
   * only this flag. PROPOSED/TEMPORARY foundational state (Phase C1):
   * populated `false` for every district at match creation; nothing can set
   * it `true` yet, since pledging itself is a later Phase C slice.
   */
  readonly pledged: Readonly<Record<TileIndex, boolean>>;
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
  | (BaseCommand & { readonly type: 'END_TURN' })
  /** §25.6 step 2, Phase C2. Only legal while `phase.kind === 'obligation'`; removes one development level from an owned district. */
  | (BaseCommand & { readonly type: 'LIQUIDATE_DEVELOPMENT'; readonly tileIndex: TileIndex })
  /**
   * §25.6 step 3, Phase C3. Only legal while `phase.kind === 'obligation'`;
   * pledges an owned, unpledged district for ~50% of its fixed tier price
   * (`PLEDGE_VALUE_MULTIPLIER`). If the district still holds development,
   * it is auto-liquidated first, one level at a time, at the same rate as
   * `LIQUIDATE_DEVELOPMENT` — no district is ever pledged while developed.
   */
  | (BaseCommand & { readonly type: 'PLEDGE_DISTRICT'; readonly tileIndex: TileIndex })
  /**
   * §25.6 ("Recovering a pledge"), Phase C4. Only legal during the payer's
   * own action window (`phase.kind === 'turn'`, `step.kind === 'actions'`)
   * — NOT the 'obligation' phase; recovery is an ordinary turn action, not
   * a rescue step. Pays back 110% of the district's pledge value
   * (`PLEDGE_RECOVERY_MULTIPLIER`) in full from cash to un-pledge an owned,
   * currently-pledged district. The district returns at Level 0 (unchanged
   * — pledging already left it there) and immediately resumes normal income
   * and network eligibility.
   */
  | (BaseCommand & { readonly type: 'RECOVER_PLEDGE'; readonly tileIndex: TileIndex });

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
  /**
   * `amount` is however much was actually transferred right now — it may be
   * less than the district's full computed income (§25.3) if the payer's
   * cash didn't cover it (Phase C2: the remainder becomes an obligation,
   * `OBLIGATION_OPENED`). Emitted only when `amount > 0`.
   */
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
  | (BaseEvent & { readonly type: 'TURN_ENDED'; readonly player: PlayerId })
  /** §25.6, Phase C2. A landing payment exceeded the payer's cash; `amountRemaining` is the shortfall entering the rescue sequence. */
  | (BaseEvent & {
      readonly type: 'OBLIGATION_OPENED';
      readonly payer: PlayerId;
      readonly owedTo: PlayerId;
      readonly tileIndex: TileIndex;
      readonly amountRemaining: Credits;
    })
  /** §25.6 step 2, Phase C2. `level` is the resulting level after removal; `refund` is the full ~50% refund; `appliedToObligation` is however much of it went toward the debt (the rest becomes ordinary free cash if the refund overshoots what's owed). */
  | (BaseEvent & {
      readonly type: 'DEVELOPMENT_LIQUIDATED';
      readonly player: PlayerId;
      readonly tileIndex: TileIndex;
      readonly level: import('./constants.ts').DevelopmentLevel;
      readonly refund: Credits;
      readonly appliedToObligation: Credits;
    })
  /** §25.6, Phase C2. The obligation opened at `tileIndex` has been fully covered; the turn resumes normally. */
  | (BaseEvent & { readonly type: 'OBLIGATION_SETTLED'; readonly payer: PlayerId; readonly owedTo: PlayerId; readonly tileIndex: TileIndex })
  /**
   * §25.6 step 3, Phase C3. `pledgeValue` is the fixed ~50% of the
   * district's tier price; `appliedToObligation` is however much of it went
   * toward the debt (the rest becomes ordinary free cash if it overshoots
   * what's owed). If the district held development, this is preceded by one
   * `DEVELOPMENT_LIQUIDATED` event per level auto-removed first.
   */
  | (BaseEvent & {
      readonly type: 'DISTRICT_PLEDGED';
      readonly player: PlayerId;
      readonly tileIndex: TileIndex;
      readonly pledgeValue: Credits;
      readonly appliedToObligation: Credits;
    })
  /**
   * §25.6, Phase C4. `cost` is the fixed 110% of the district's pledge
   * value (`PLEDGE_RECOVERY_MULTIPLIER`), charged from the payer's cash in
   * full — never partial, never negative cash (the command is illegal if
   * cash doesn't cover it).
   */
  | (BaseEvent & { readonly type: 'PLEDGE_RECOVERED'; readonly player: PlayerId; readonly tileIndex: TileIndex; readonly cost: Credits });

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
  | 'LIQUIDATION_NOT_ALLOWED'
  | 'PLEDGE_NOT_ALLOWED'
  | 'RECOVERY_NOT_ALLOWED'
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
