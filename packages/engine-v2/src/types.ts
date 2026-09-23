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
   * "bankrupt" flag. Starts `true`; `DECLARE_BANKRUPTCY` (Phase C6) sets it
   * `false`, permanently, for the rest of the match — the player becomes an
   * observer (§25.9): their seat/identity is preserved, they are simply
   * skipped by turn progression and can never become the active player
   * again.
   */
  readonly active: boolean;
  /**
   * Outstanding emergency-credit repayment balance (§25.6, §25.10) — the
   * only debt-like ledger in v0.2. Increased by `DRAW_EMERGENCY_CREDIT`
   * (Phase C5, §25.6 step 4). There is no repayment mechanism in this
   * slice — see README.md — so once non-zero, `debt` only ever grows until
   * `DECLARE_BANKRUPTCY` (Phase C6) discharges it to `0` (§25.9: discharged,
   * never transferred to another player).
   */
  readonly debt: Credits;
}

// ---------------------------------------------------------------------------
// Turn sub-steps / phase machine
// ---------------------------------------------------------------------------

/**
 * How play resumes once an auction (or queued cascade of auctions) finishes
 * (§25.8, Phase C7/C10). Two distinct origins now reach the `'auction'`
 * phase, and each resumes differently:
 *
 * - A **bankruptcy release** (§25.9, Phase C7) ends the bankrupt player's
 *   turn entirely — once the cascade finishes, the next active seat begins
 *   a genuinely new turn (`startTurn`: a fresh roll).
 * - A **declined district** (§25.2, Phase C10) happens mid-turn, before
 *   that player has reached their `'actions'` step at all — the SAME
 *   player's own still-open turn must resume exactly where it left off
 *   (their `'actions'` step, no new roll), not start over.
 *
 * This discriminator is a **PROVISIONAL implementation detail**, not a new
 * gameplay rule: §25.2/§25.8 require both resume behaviors described above,
 * but the design says nothing about how an engine should represent "resume
 * here" internally — this is the minimal shape needed to keep the two
 * already-required behaviors distinct.
 */
export type AuctionReturn =
  | { readonly kind: 'startTurn'; readonly player: PlayerId }
  | { readonly kind: 'resumeActions'; readonly player: PlayerId; readonly developmentsThisTurn: number };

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
 * `'obligation'` (§25.6): entered when a landing payment exceeds the payer's
 * cash. The turn does not proceed to the action window until the shortfall
 * is covered by the rescue sequence — `LIQUIDATE_DEVELOPMENT` (Phase C2,
 * step 2), `PLEDGE_DISTRICT` (Phase C3, step 3), `DRAW_EMERGENCY_CREDIT`
 * (Phase C5, step 4), and `DECLARE_BANKRUPTCY` (Phase C6, step 5), offered
 * in that strict priority order (see `legalCommands` in engine.ts —
 * liquidation while any remains, else pledge while any remains, else
 * emergency credit once, else bankruptcy). This is the true last resort:
 * once reached, the payer has no other legal command.
 *
 * `'auction'` (§25.8, §11, Phase C7/C10): a district — released by
 * bankruptcy, or declined by the player who landed on it (§25.2) — is up
 * for immediate sealed-bid auction — reusing packages/engine's existing
 * auction mechanic (hidden simultaneous bids, revealed together at
 * resolution) rather than inventing a new format, restricted to `active`
 * players. Resolves automatically once every eligible player has either
 * bid or passed (no host-issued close command and no real-time timer, since
 * this engine has neither wall-clock time nor a distinguished "host" actor
 * mid-match) — see `auction.ts`.
 *
 * `'ended'` (§2, §3, §25.9, Phase C6): exactly one financially active
 * player remains. The match is over — no further command is legal (every
 * other phase's handlers reject anything issued once `kind` is `'ended'`).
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
      /** ₡ still owed after cash and any liquidation/pledging/credit so far. Always > 0 while this phase is active. */
      readonly amountRemaining: Credits;
      /**
       * §25.6 step 4, Phase C5. Whether `DRAW_EMERGENCY_CREDIT` has already
       * been used for THIS crisis (obligation instance) — reset to `false`
       * every time a fresh obligation opens (`OBLIGATION_OPENED`). Emergency
       * credit may be drawn at most once per crisis, independent of any
       * pre-existing `PlayerState.debt` carried over from an earlier one.
       */
      readonly emergencyCreditUsed: boolean;
    }
  | {
      readonly kind: 'auction';
      /** §25.8/§25.9, Phase C7. The district currently up for sealed bid — always unowned for the lifetime of this phase. */
      readonly tileIndex: TileIndex;
      /**
       * Active players eligible to bid, fixed for the lifetime of this
       * auction (§25.8: "everyone is eligible", restricted to `active`
       * players for v0.2's bankruptcy/elimination model — §4, §25.9).
       */
      readonly eligible: readonly PlayerId[];
      /** ₡ minimum legal bid — half the district's fixed tier price (§25.8, `AUCTION_MIN_BID_MULTIPLIER`). */
      readonly minimumBid: Credits;
      /** Sealed bids received so far, keyed by bidder. Revealed together in `AUCTION_RESOLVED`. */
      readonly bids: Readonly<Record<PlayerId, Credits>>;
      /** Eligible players who have explicitly declined to bid this auction. */
      readonly passed: readonly PlayerId[];
      /** Further districts still awaiting their own auction after this one resolves (a single bankruptcy can release several at once). */
      readonly queue: readonly TileIndex[];
      /** How and for whom play resumes once every queued auction has resolved. See `AuctionReturn`. */
      readonly returnTo: AuctionReturn;
    }
  | {
      readonly kind: 'ended';
      /** The last remaining financially active player (§25.9, §3's table: "Winner: Last financially active player remaining"). */
      readonly winner: PlayerId;
    };

// ---------------------------------------------------------------------------
// Trading (§25.7, §12, Phase C8)
// ---------------------------------------------------------------------------

/** One side of a trade: whole districts (must be owned, unpledged) plus an optional ₡ amount. Either or both may be empty/zero, but not both at once (§25.7: "property ↔ cash, property ↔ property, property + cash ↔ property, multiple assets ↔ multiple assets"). */
export interface TradeOffer {
  readonly districts: readonly TileIndex[];
  readonly cash: Credits;
}

/**
 * A single pending trade (§25.7, Phase C8). Lives alongside `phase`, not
 * inside it: trading is an optional interaction within the active player's
 * own `'actions'` step, not a phase of its own — `phase.kind` stays
 * `'turn'` throughout a trade's entire proposed → accepted/cancelled
 * lifecycle (this part — mutual confirmation, active player's own action
 * step — is §25.7, **LOCKED**). `id` is the `TRADE_PROPOSED` event's own
 * `seq` — a free, already-monotonic, already-unique source, reused rather
 * than adding a second counter. Required by `ACCEPT_TRADE`/`CANCEL_TRADE`
 * so a stale reference (an offer that has since changed or been cancelled)
 * can never resolve the wrong trade.
 *
 * **PROVISIONAL/TEMPORARY, not locked:** §12 explicitly leaves "exact trade
 * proposal/acceptance flow" **OPEN**, and the current v0.2 design says
 * nothing about whether a trade can survive across turns, whether more than
 * one can be pending at once, or whether offers expire. This slice makes
 * the smallest-state choice available — **at most one** pending trade,
 * **cleared when the proposer's turn ends** (see `endTurn` in turn.ts) —
 * because it's the minimum needed to satisfy the LOCKED mutual-confirmation
 * requirement, not because either choice is mandated by the design. A
 * future slice could legitimately decide differently (multiple concurrent
 * trades, cross-turn persistence, explicit expiry) without this being a bug
 * fix — see README.md.
 */
export interface PendingTrade {
  readonly id: number;
  /** The active player who proposed it — always whoever was active when `PROPOSE_TRADE` was issued (§25.7: trades happen only in a turn's own action step). */
  readonly proposer: PlayerId;
  readonly counterparty: PlayerId;
  /** What the proposer offers (proposer's districts/cash → counterparty). */
  readonly give: TradeOffer;
  /** What the proposer wants in return (counterparty's districts/cash → proposer). */
  readonly receive: TradeOffer;
}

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
  /** §25.7, Phase C8. The single in-flight trade proposal, if any — `null` whenever none is pending (the common case). See `PendingTrade`. */
  readonly pendingTrade: PendingTrade | null;
  /** Append-only. */
  readonly eventLog: readonly GameEvent[];
  /** Next event sequence number. */
  readonly nextSeq: number;
}

// ---------------------------------------------------------------------------
// Player view (§25.8, Phase C11)
// ---------------------------------------------------------------------------

/**
 * The `'auction'` phase, as seen by one specific viewer: identical to
 * `Phase`'s `'auction'` variant except `bids` (every bidder's amount) is
 * replaced by `myBid` (only the viewer's own amount, or `null` if they
 * haven't bid — whether or not they're even eligible to). This is the only
 * redaction `PlayerView` performs anywhere in v0.2: §25.8 is the one
 * **LOCKED** requirement in the whole design calling for hidden information
 * ("simultaneous hidden bids, revealed together at resolution") — see
 * `view.ts`.
 */
export type ViewedAuctionPhase = Omit<Extract<Phase, { readonly kind: 'auction' }>, 'bids'> & { readonly myBid: Credits | null };

/** `Phase`, as seen by one specific viewer — identical to `Phase` except during an auction, where `ViewedAuctionPhase` replaces the `'auction'` variant. */
export type ViewedPhase = Exclude<Phase, { readonly kind: 'auction' }> | ViewedAuctionPhase;

/**
 * A read-only, per-viewer projection of `GameState` (§25.8, Phase C11) —
 * see `projectForPlayer` in `view.ts`. This type, and the exact shape it
 * redacts down to, is a **PROVISIONAL implementation-level projection, not
 * a new gameplay rule**: §25.8 locks *that* bids must stay hidden until
 * resolution, not *how* an engine should represent "a state with some
 * fields removed" internally. Outside the `'auction'` phase, `state` is
 * `GameState` completely unchanged — v0.2 has no other hidden information
 * anywhere (trades, for instance, are fully public on both sides), so
 * nothing else is redacted, by design, not by omission.
 */
export interface PlayerView {
  readonly viewer: PlayerId;
  readonly state: Omit<GameState, 'phase'> & { readonly phase: ViewedPhase };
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
  | (BaseCommand & { readonly type: 'RECOVER_PLEDGE'; readonly tileIndex: TileIndex })
  /**
   * §25.6 step 4, Phase C5. Only legal while `phase.kind === 'obligation'`,
   * and only once the payer has no legal `LIQUIDATE_DEVELOPMENT` or
   * `PLEDGE_DISTRICT` option left AND this crisis hasn't already drawn
   * emergency credit — the final rescue step before bankruptcy (§25.6 step
   * 5, Phase C6). No `tileIndex` and no player-chosen
   * amount: the engine draws exactly `min(EMERGENCY_CREDIT_MAX_DRAWN,
   * amountRemaining)` and adds 110% of that as debt.
   */
  | (BaseCommand & { readonly type: 'DRAW_EMERGENCY_CREDIT' })
  /**
   * §25.6 step 5, §25.9, Phase C6. Only legal while `phase.kind ===
   * 'obligation'`, and only once the payer has no legal
   * `LIQUIDATE_DEVELOPMENT` or `PLEDGE_DISTRICT` option AND has already
   * drawn this crisis's one `DRAW_EMERGENCY_CREDIT` — the true last resort.
   * Releases every district the payer owns (outright or pledged) back to
   * unowned, discharges their debt, marks them permanently inactive, and
   * closes the obligation (the remainder goes unpaid — there is nothing
   * left to collect it from).
   */
  | (BaseCommand & { readonly type: 'DECLARE_BANKRUPTCY' })
  /**
   * §25.8, Phase C7. Only legal while `phase.kind === 'auction'`, for an
   * eligible (active) player who hasn't yet bid or passed this auction, for
   * the currently-open `tileIndex`. `amount` must be an integer, at least
   * `phase.minimumBid`, and no more than the bidder's own cash (§25.8:
   * "a bid can never exceed the bidder's current cash").
   */
  | (BaseCommand & { readonly type: 'SUBMIT_BID'; readonly tileIndex: TileIndex; readonly amount: Credits })
  /**
   * §25.8, Phase C7. Only legal while `phase.kind === 'auction'`, for an
   * eligible (active) player who hasn't yet bid or passed this auction, for
   * the currently-open `tileIndex`. Declines to bid — the structural
   * substitute for v0.1's real-time bid-window timeout, which this
   * headless, wall-clock-free engine doesn't have.
   */
  | (BaseCommand & { readonly type: 'PASS_BID'; readonly tileIndex: TileIndex })
  /**
   * §25.7, Phase C8. **LOCKED:** only legal for the active player, during
   * their own `'actions'` step (§25.7: "only in a turn's optional
   * trade/action step — after that turn's landing payment... has already
   * fully resolved"). **PROVISIONAL** (§12 leaves the proposal/acceptance
   * flow OPEN — this is this slice's own minimum-state choice, not a locked
   * rule; see `PendingTrade`): if a trade is already pending, this replaces
   * it (the old one is implicitly cancelled — `TRADE_CANCELLED` fires for
   * it first) rather than being rejected; this is always the SAME proposer
   * updating their own offer, since only the active player may propose and
   * the active player never changes mid-`'actions'`-step. Validated fully
   * again at `ACCEPT_TRADE` time — this is only a first-pass check.
   */
  | (BaseCommand & { readonly type: 'PROPOSE_TRADE'; readonly counterparty: PlayerId; readonly give: TradeOffer; readonly receive: TradeOffer })
  /**
   * §25.7, Phase C8. **LOCKED:** only legal for `pendingTrade.counterparty`
   * — mutual confirmation, never one-sided. Re-validates everything
   * (ownership, pledged status, both players still active, both cash
   * amounts still affordable) before mutating anything — either the whole
   * trade happens or nothing does. **PROVISIONAL:** requires `tradeId` to
   * match `pendingTrade`'s current `id` (a stale reference — the offer
   * changed or was cancelled — is rejected, never silently resolves
   * something else) — this staleness check is this slice's own choice, a
   * consequence of the single-pending-trade design in `PendingTrade`, not a
   * locked rule in itself.
   */
  | (BaseCommand & { readonly type: 'ACCEPT_TRADE'; readonly tradeId: number })
  /**
   * §25.7, Phase C8. **PROVISIONAL, not locked** (§12/§17 don't say whether
   * or when a trade may be withdrawn — see `PendingTrade`): only legal for
   * `pendingTrade.proposer` or `pendingTrade.counterparty`, with a matching
   * `tradeId`. This slice allows either party to cancel at any time while
   * it's pending — the minimum needed for "mutual confirmation" (LOCKED) to
   * mean the counterparty can actually decline, not a rule the design
   * itself specifies.
   */
  | (BaseCommand & { readonly type: 'CANCEL_TRADE'; readonly tradeId: number });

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
  | (BaseEvent & { readonly type: 'PLEDGE_RECOVERED'; readonly player: PlayerId; readonly tileIndex: TileIndex; readonly cost: Credits })
  /**
   * §25.6 step 4, Phase C5. `amountDrawn` is however much cash was actually
   * disbursed (never more than `EMERGENCY_CREDIT_MAX_DRAWN`, never more
   * than the obligation owed); `debtIncurred` is 110% of `amountDrawn`,
   * added to `PlayerState.debt`; `appliedToObligation` is always equal to
   * `amountDrawn` (the draw is capped to what's owed, so there is never a
   * credit-draw overshoot, unlike liquidation/pledge). Emitted at most once
   * per obligation/crisis.
   */
  | (BaseEvent & {
      readonly type: 'EMERGENCY_CREDIT_DRAWN';
      readonly player: PlayerId;
      readonly amountDrawn: Credits;
      readonly debtIncurred: Credits;
      readonly appliedToObligation: Credits;
    })
  /**
   * §25.6 step 5, §25.9, Phase C6. The rescue sequence (cash, liquidation,
   * pledging, emergency credit) is fully exhausted; `amountRemaining` is
   * however much of the obligation opened at `tileIndex` (owed to `owedTo`)
   * goes permanently unpaid — there is nothing left to collect it from.
   * `debtDischarged` is however much pre-existing `PlayerState.debt` (this
   * crisis's draw, plus anything carried over from an earlier one) was
   * wiped to `0`, not transferred to `owedTo` or anyone else.
   */
  | (BaseEvent & {
      readonly type: 'PLAYER_BANKRUPT';
      readonly player: PlayerId;
      readonly owedTo: PlayerId;
      readonly tileIndex: TileIndex;
      readonly amountRemaining: Credits;
      readonly debtDischarged: Credits;
    })
  /** §2, §3, §25.9, Phase C6. Exactly one financially active player remains — the match is over. */
  | (BaseEvent & { readonly type: 'MATCH_ENDED'; readonly winner: PlayerId })
  /** §25.8, Phase C7. A sealed-bid auction has opened for `tileIndex` — reused unchanged from packages/engine's existing auction mechanic. */
  | (BaseEvent & { readonly type: 'AUCTION_OPENED'; readonly tileIndex: TileIndex; readonly eligible: readonly PlayerId[]; readonly minimumBid: Credits })
  /**
   * §25.8, Phase C7. A sealed bid was received — no `amount` here, matching
   * packages/engine's existing convention of keeping bid amounts out of the
   * public event stream (revealed together only in `AUCTION_RESOLVED`).
   * Note: this engine has no player-view/redaction layer of its own yet
   * (unlike packages/engine's `PlayerView`) — the true amount is still
   * visible in `GameState.phase.bids` to anyone holding the full state.
   */
  | (BaseEvent & { readonly type: 'BID_SUBMITTED'; readonly bidder: PlayerId; readonly tileIndex: TileIndex })
  /** §25.8, Phase C7. An eligible player explicitly declined to bid. */
  | (BaseEvent & { readonly type: 'BID_PASSED'; readonly bidder: PlayerId; readonly tileIndex: TileIndex })
  /**
   * §25.8, Phase C7. `winner`/`winningBid` are `null` when no bids were
   * received — the district simply stays unowned (§25.8: "no bids →
   * unowned"). `revealedBids` is the full sealed-bid set, now public.
   * `tieBroken` is `true` when two or more equal top bids were resolved via
   * the existing tie-break (furthest forward distance to the District Hub,
   * then lowest seat) — reused unchanged from packages/engine's auction.ts.
   */
  | (BaseEvent & {
      readonly type: 'AUCTION_RESOLVED';
      readonly tileIndex: TileIndex;
      readonly winner: PlayerId | null;
      readonly winningBid: Credits | null;
      readonly revealedBids: Readonly<Record<PlayerId, Credits>>;
      readonly tieBroken: boolean;
    })
  /** §25.7, Phase C8. A trade offer was proposed (or replaced an existing one — see `TRADE_CANCELLED` immediately before, if so). */
  | (BaseEvent & {
      readonly type: 'TRADE_PROPOSED';
      readonly tradeId: number;
      readonly proposer: PlayerId;
      readonly counterparty: PlayerId;
      readonly give: TradeOffer;
      readonly receive: TradeOffer;
    })
  /**
   * §25.7, Phase C8. A pending trade was withdrawn — explicitly by a party
   * (`CANCEL_TRADE`) or implicitly superseded by the same proposer's new
   * `PROPOSE_TRADE`. Note: a trade left pending when its proposer's own
   * turn ends is also cleared, but silently — no event, since nothing a
   * player did caused it; see `endTurn` in turn.ts.
   */
  | (BaseEvent & { readonly type: 'TRADE_CANCELLED'; readonly tradeId: number; readonly cancelledBy: PlayerId })
  /** §25.7, Phase C8. Both parties confirmed — the trade resolved atomically: `give` moved from `proposer` to `counterparty`, `receive` moved the other way. */
  | (BaseEvent & {
      readonly type: 'TRADE_RESOLVED';
      readonly tradeId: number;
      readonly proposer: PlayerId;
      readonly counterparty: PlayerId;
      readonly give: TradeOffer;
      readonly receive: TradeOffer;
    });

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
  | 'EMERGENCY_CREDIT_NOT_ALLOWED'
  | 'BANKRUPTCY_NOT_ALLOWED'
  | 'NOT_ELIGIBLE_TO_BID'
  | 'INVALID_BID'
  | 'TRADE_NOT_ALLOWED'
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
