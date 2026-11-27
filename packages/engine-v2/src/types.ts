/**
 * Fortune District v0.2 — engine-v2 type contracts (Phase A + minimal Phase B).
 *
 * Mirrors packages/engine's discipline (ADR-0001): everything in GameState is
 * plain, JSON-serialisable data — no classes, `Date`, `Map`/`Set`, functions.
 * No `enum`/`namespace`/parameter properties (erasable syntax only).
 *
 * Scope: §25.0–§25.5 (board/movement/purchase/income/development), plus
 * later Phase C slices for auctions/pledging/emergency credit/trading — see
 * README.md for the exact boundary. Restored founding pillars (product
 * decision, v0.2 restoration pass) reintroduced a round concept
 * (`GameState.round`/`turnInRound`, `ROUND_COUNT` in constants.ts) and
 * removed elimination/bankruptcy entirely — no `DECLARE_BANKRUPTCY`
 * command, no `active` player flag; see `Phase`'s own doc comment.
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

/** Who issued a command. `'host'` starts the match (`START_MATCH`) and lapses an absent payer's obligation (`LAPSE_OBLIGATION`); no other host-only command exists. */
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
   * Persistent, non-eliminating financial obligation (restored founding
   * pillar — product decision, v0.2 restoration pass; mirrors v0.1's debt
   * ledger, packages/engine/src/types.ts's `PlayerState.debt`). Grows from
   * two sources, both via the shared `closeOrContinueObligation` helper
   * (internal.ts): (1) a landing payment's shortfall beyond the 25% cash
   * cap once every voluntary rescue option (liquidate/pledge/emergency
   * credit) is exhausted or declined, and (2) emergency-credit interest
   * (unchanged from the prior v0.2 slice). There is no elimination path —
   * a player with debt keeps taking turns for the rest of the match; debt
   * only ever reduces their final net worth (wealth.ts). No repayment
   * mechanism exists in this slice (see README.md), matching the prior
   * v0.2 behavior for emergency-credit debt specifically.
   */
  readonly debt: Credits;
  /**
   * Whether this player has drawn emergency credit at any point this
   * match (§25.6 step 4). This resolves the emergency-credit usage limit
   * as "once per match." Starts false and becomes permanently true after
   * the first successful DRAW_EMERGENCY_CREDIT for this player.
   */
  readonly emergencyCreditUsedThisMatch: boolean;
}

// ---------------------------------------------------------------------------
// Turn sub-steps / phase machine
// ---------------------------------------------------------------------------

/**
 * How play resumes once an auction (or queued cascade of auctions) finishes
 * (§25.8, Phase C7/C10). Two distinct origins now reach the `'auction'`
 * phase, and each resumes differently:
 *
 * - A **declined district** (§25.2, Phase C10) happens mid-turn, before
 *   that player has reached their `'actions'` step at all — the SAME
 *   player's own still-open turn must resume exactly where it left off
 *   (their `'actions'` step, no new roll), not start over.
 * - The `'startTurn'` variant existed for a **bankruptcy release** (a
 *   removed player's assets re-entering play via auction, ending their
 *   turn entirely so the next seat could begin a genuinely new one). The
 *   restored founding pillars (product decision, v0.2 restoration pass)
 *   removed elimination/bankruptcy entirely — `DECLARE_BANKRUPTCY` no
 *   longer exists, so nothing in the engine constructs `'startTurn'`
 *   anymore. The variant is left in place rather than deleted (a larger,
 *   not-strictly-required type refactor — see the restoration's own final
 *   report for why), but it is presently unreachable through real play.
 *
 * This discriminator is a **PROVISIONAL implementation detail**, not a new
 * gameplay rule: §25.2/§25.8 require the decline-resume behavior described
 * above, but the design says nothing about how an engine should represent
 * "resume here" internally.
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
 * `'obligation'` (§25.6, adapted by the restored founding pillars — product
 * decision, v0.2 restoration pass): entered when a landing payment exceeds
 * the payer's 25% cash cap (`PAYMENT_CAP_MULTIPLIER`, turn.ts). The payer
 * may voluntarily reduce the shortfall via `LIQUIDATE_DEVELOPMENT` (step 2),
 * `PLEDGE_DISTRICT` (step 3), or `DRAW_EMERGENCY_CREDIT` (step 4, once per
 * match) — offered in that strict priority order (see `legalCommands` in
 * engine.ts) — but none of this is mandatory: the instant no further rescue
 * option exists, `closeOrContinueObligation` (internal.ts) automatically
 * converts whatever remains into persistent `PlayerState.debt` and closes
 * the phase. There is no terminal "player is out" step — this phase always
 * resolves, atomically, back into the payer's own `'turn'`/`'actions'` step.
 *
 * `'auction'` (§25.8, §11, Phase C10): a district declined by the player who
 * landed on it (§25.2) is up for immediate auction — since S18b an open,
 * ascending one (every bid public, each must beat the last, closed by the
 * host's CLOSE_AUCTION), superseding the sealed-bid format reused from
 * packages/engine.
 * Every seated player is eligible (§25.8: "everyone is eligible" — the prior
 * v0.2 slice's `active`-only restriction no longer applies, since
 * elimination was removed by the restored founding pillars). Resolves
 * automatically once every eligible player has either bid or passed (no
 * host-issued close command and no real-time timer, since this engine has
 * neither wall-clock time nor a distinguished "host" actor mid-match) — see
 * `auction.ts`.
 *
 * `'ended'` (§2, §3, restored founding pillars): the match has completed
 * its fixed `ROUND_COUNT` (constants.ts) rounds. `winner` is whoever has the
 * highest final net worth (`netWorthFor`, wealth.ts) — never an elimination
 * outcome. No further command is legal (every other phase's handlers reject
 * anything issued once `kind` is `'ended'`).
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
       * §25.6 step 4. Whether `DRAW_EMERGENCY_CREDIT` has already been used
       * for THIS crisis (obligation instance) — remains per-crisis
       * bookkeeping, independent of any pre-existing `PlayerState.debt`
       * carried over from an earlier one. As of the once-per-match usage
       * limit (resolving OQ-25), a *newly opened* obligation no longer
       * always starts this `false`: `turn.ts`'s `resolveLanding` seeds it
       * from `PlayerState.emergencyCreditUsedThisMatch` instead, so a
       * player who already drew credit earlier in the match starts their
       * next crisis with this already `true` — emergency credit is
       * therefore usable at most once per match, not once per crisis.
       */
      readonly emergencyCreditUsed: boolean;
    }
  | {
      readonly kind: 'auction';
      /** §25.8/§25.9, Phase C7. The district currently up for auction — always unowned for the lifetime of this phase. */
      readonly tileIndex: TileIndex;
      /**
       * Players eligible to bid, fixed for the lifetime of this auction
       * (§25.8: "everyone is eligible" — every seated player, since the
       * restored founding pillars removed the `active`-only elimination
       * restriction a prior v0.2 slice had here).
       */
      readonly eligible: readonly PlayerId[];
      /** ₡ OPENING bid — 75% of the district's fixed tier price (§25.8, `AUCTION_MIN_BID_MULTIPLIER`; S18b). Once someone has bid, the next bid must beat the current high bid instead (`nextMinimumBid`, auction.ts). */
      readonly minimumBid: Credits;
      /**
       * S18b ascending auction: each bidder's LATEST bid, public. The current high bid is the largest entry — always
       * unique, since every new bid must exceed it. A player may bid again whenever they are not the high bidder.
       */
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
      /** The player with the highest final net worth (`netWorthFor`, wealth.ts) after round `ROUND_COUNT` completes — restored founding pillar (product decision, v0.2 restoration pass). Never an elimination outcome. Ties keep seat order (stable sort) — see `endMatch` in turn.ts. */
      readonly winner: PlayerId;
    };

// ---------------------------------------------------------------------------
// Trading (§25.7, §12, Phase C8)
// ---------------------------------------------------------------------------

/**
 * One side of a trade: at most one district (owned by that side, unpledged;
 * developed districts are allowed and keep their development) plus an
 * optional ₡ amount. **LOCKED** (product decision, superseding §25.7's
 * original open-ended framing; S13b owner-approved change): a side is
 * (a) one district, no cash, (b) one district plus a cash amount from
 * `TRADE_CASH_TIERS` (constants.ts), or (c) no district, a cash tier alone —
 * never more than one district, never an arbitrary cash amount, and at least
 * one district across the two sides. See `validateTradeOffer` in trade.ts
 * for the enforced shape.
 */
export interface TradeOffer {
  readonly districts: readonly TileIndex[];
  readonly cash: Credits;
}

/**
 * A single pending trade offer (§25.7, Phase C8). Lives alongside `phase`,
 * not inside it: trading is an optional interaction within the active
 * player's own `'actions'` step, not a phase of its own. `id` is the
 * `TRADE_PROPOSED` event's own `seq` — a free, already-monotonic,
 * already-unique source, reused rather than adding a second counter.
 * Required by `ACCEPT_TRADE`/`CANCEL_TRADE` so a stale reference (an offer
 * that has since changed or been cancelled) can never resolve the wrong
 * trade.
 *
 * **LOCKED lifecycle** (product decision, superseding this field's earlier
 * PROVISIONAL single-slot design — see README.md for the history): a
 * proposer may have **at most one** pending offer at a time (held in
 * `GameState.pendingTrades`, keyed by proposer — multiple different
 * proposers may each have one outstanding simultaneously); posting a new
 * offer silently cancels that same proposer's previous one; the offer is
 * non-blocking (the recipient may accept or cancel during any later
 * player's turn, not only the proposer's own); and it expires at the end of
 * the proposer's **next** turn if neither party has acted on it by then —
 * see `survivedProposerTurnEnd` below and `endTurn` in turn.ts.
 */
export interface PendingTrade {
  readonly id: number;
  /** The player who proposed it — any player, at any step of a `'turn'` phase (S19; previously only the active player's own `'actions'` step). Also this trade's key in `GameState.pendingTrades`. */
  readonly proposer: PlayerId;
  readonly counterparty: PlayerId;
  /** What the proposer offers (proposer's district/cash → counterparty). */
  readonly give: TradeOffer;
  /** What the proposer wants in return (counterparty's district/cash → proposer). */
  readonly receive: TradeOffer;
  /**
   * Expiry bookkeeping (LOCKED: "void at the end of the proposer's next
   * turn"). Starts `false` when proposed on the proposer's own turn — that
   * turn is not yet the proposer's "next" turn, so it must survive that
   * turn's own `TURN_ENDED`. S19: starts `true` when proposed during another
   * player's turn — the proposer's upcoming turn IS their next turn. `endTurn` (turn.ts) flips this to `true` the first
   * time this proposer's turn ends after the offer exists; the SECOND time
   * (the proposer's own next turn) the offer is withdrawn instead. A single
   * boolean is sufficient — no separate turn-number counter is needed.
   */
  readonly survivedProposerTurnEnd: boolean;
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

/**
 * S27b — one City Pulse event (head of §25, LOCKED): from `round` on, `boosted`'s districts earn ×3/2 landing income
 * and `suppressed`'s ×3/5, until the next event replaces it (or the match ends). Two different networks, neither of
 * which appeared (in either role) in the event immediately before. Landing income only.
 */
export interface CityPulseEvent {
  readonly round: number;
  readonly boosted: NetworkId;
  readonly suppressed: NetworkId;
}

/** S27b — the City Pulse state: the active event (null before round 4) and the telegraphed next one (null when none is announced). */
export interface CityPulseState {
  readonly active: CityPulseEvent | null;
  readonly next: CityPulseEvent | null;
}

export interface GameState {
  readonly matchId: MatchId;
  readonly config: MatchConfig;
  readonly rng: RngState;
  /** Restored founding pillar (product decision, v0.2 restoration pass) — mirrors packages/engine/src/types.ts's GameState.round exactly: 1-based, incremented in turn.ts's `endRound` once every seat has had one turn, fixed at ROUND_COUNT (constants.ts). */
  readonly round: number;
  /** Index into seat order within the current round — mirrors packages/engine's `turnInRound`. */
  readonly turnInRound: number;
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
  /** §25.7, Phase C8. Every in-flight trade offer, keyed by its proposer — absent key = that player has no pending offer (the common case). At most one entry per proposer; multiple different proposers may each have one simultaneously. See `PendingTrade`. */
  readonly pendingTrades: Readonly<Record<PlayerId, PendingTrade>>;
  /** S27b — City Pulse (head of §25): the active event and the announced next one. Never holds an event before it is telegraphed. */
  readonly cityPulse: CityPulseState;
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
export type ViewedAuctionPhase = Extract<Phase, { readonly kind: 'auction' }> & { readonly myBid: Credits | null };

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
  /**
   * S9b. Host-only; legal only while `phase.kind === 'obligation'`. Leaves the outstanding remainder unpaid: it
   * becomes persistent debt, `DEBT_RECORDED` + `OBLIGATION_SETTLED` are emitted, and play continues at the payer's
   * action step — exactly the existing no-rescue-options-left outcome (`recordShortfallAsDebt`, internal.ts). Never
   * liquidates, pledges or draws credit. Submitted by the server only when an absent payer's obligation window expires.
   */
  | (BaseCommand & { readonly type: 'LAPSE_OBLIGATION' })
  /**
   * S18b, host-only: close the open ascending auction — the current high bidder (if any) wins and pays their bid;
   * with no bid the district stays unowned. Submitted by the server when the auction's clock runs out (8 s from
   * opening, reset to 5 s after every new bid) or once nobody but the high bidder can still act.
   */
  | (BaseCommand & { readonly type: 'CLOSE_AUCTION'; readonly tileIndex: TileIndex })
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
   * §25.6 step 4. Only legal while `phase.kind === 'obligation'`, and only
   * once the payer has no legal `LIQUIDATE_DEVELOPMENT` or `PLEDGE_DISTRICT`
   * option left AND `phase.emergencyCreditUsed` is still `false` — the final
   * VOLUNTARY rescue option (restored founding pillars, v0.2 restoration
   * pass: there is no longer a mandatory terminal step after this one —
   * once it too is unavailable, `closeOrContinueObligation` automatically
   * converts whatever remains into persistent debt; see `Phase`'s own
   * `'obligation'` doc comment). No `tileIndex` and no player-chosen amount:
   * the engine draws exactly `min(EMERGENCY_CREDIT_MAX_DRAWN,
   * amountRemaining)` and adds 110% of that as debt. Usable at most once per
   * match, not once per crisis: a successful draw also sets `PlayerState.
   * emergencyCreditUsedThisMatch` permanently `true`, which every
   * subsequently-opened obligation for this player then inherits into its
   * own `phase.emergencyCreditUsed` (see `resolveLanding` in turn.ts).
   */
  | (BaseCommand & { readonly type: 'DRAW_EMERGENCY_CREDIT' })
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
   * §25.7, Phase C8. **LOCKED, revised (S19):** legal for any player at any
   * step of a `'turn'` phase — never during an `'obligation'` (the §25.7
   * exploit guard) or an `'auction'`. If this proposer already has a pending
   * offer (`GameState.pendingTrades[by]`), this replaces it (the old one is
   * implicitly cancelled — `TRADE_CANCELLED` fires for it first). Validated
   * fully again at `ACCEPT_TRADE` time — this is only a first-pass check.
   */
  | (BaseCommand & { readonly type: 'PROPOSE_TRADE'; readonly counterparty: PlayerId; readonly give: TradeOffer; readonly receive: TradeOffer })
  /**
   * §25.7, Phase C8. **LOCKED, non-blocking:** legal for the matching
   * pending trade's counterparty at any time the match is in a `'turn'`
   * phase — not only during the proposer's own `'actions'` step, and not
   * only when the counterparty happens to be the active player. Re-validates
   * everything (ownership, pledged/development status, both cash amounts
   * still affordable) before mutating anything — either the whole trade
   * happens or nothing does. `tradeId` must match the pending offer's
   * current `id` (a stale reference — the offer changed, was cancelled, or
   * expired — is rejected, never silently resolves something else).
   */
  | (BaseCommand & { readonly type: 'ACCEPT_TRADE'; readonly tradeId: number })
  /**
   * §25.7, Phase C8. **LOCKED, non-blocking:** legal for either the
   * matching pending trade's proposer or its counterparty, at any time the
   * match is in a `'turn'` phase, with a matching `tradeId`.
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
   * per crisis — and, since Phase C13's once-per-match usage limit, at most
   * once per player for the whole match (see `PlayerState.
   * emergencyCreditUsedThisMatch`).
   */
  | (BaseEvent & {
      readonly type: 'EMERGENCY_CREDIT_DRAWN';
      readonly player: PlayerId;
      readonly amountDrawn: Credits;
      readonly debtIncurred: Credits;
      readonly appliedToObligation: Credits;
    })
  /**
   * Restored founding pillar (product decision, v0.2 restoration pass),
   * §25.6. The voluntary rescue sequence (liquidation, pledging, emergency
   * credit) is exhausted — or was never engaged with at all — and
   * `amountRemaining` of the obligation opened at `tileIndex` (owed to
   * `owedTo`) is recorded as persistent `PlayerState.debt` instead. The
   * player is never removed from play; their turn continues normally
   * immediately after. See `closeOrContinueObligation` in internal.ts, the
   * one place this event is emitted.
   */
  | (BaseEvent & {
      readonly type: 'DEBT_RECORDED';
      readonly player: PlayerId;
      readonly owedTo: PlayerId;
      readonly tileIndex: TileIndex;
      readonly amount: Credits;
    })
  /** Restored founding pillar (product decision, v0.2 restoration pass). Every seat has taken one turn this round — mirrors packages/engine/src/types.ts's ROUND_ENDED. Emitted by `endRound` in turn.ts immediately before either starting the next round or (at `ROUND_COUNT`) ending the match. */
  | (BaseEvent & { readonly type: 'ROUND_ENDED'; readonly round: number })
  /**
   * §25.5 extension — LOCKED, product decision, Phase C-trade. `player` owns
   * a complete network (`ownsFullNetwork`) at `ROUND_ENDED` and is credited
   * `amount` — 25% of that network's combined BASE income
   * (`PASSIVE_NETWORK_YIELD_MULTIPLIER`, passive.ts's `passiveYieldFor`),
   * independent of list price, development, or the existing +25%
   * landing-income bonus. Emitted once per fully-owned network per round,
   * by `applyPassiveNetworkYield` (passive.ts), called from `endRound`
   * (turn.ts) immediately after `ROUND_ENDED` and before any other
   * round-start processing (interest and Leverage are not implemented; City
   * Pulse is, since S27b — see endRound's own ordering comment).
   */
  | (BaseEvent & { readonly type: 'PASSIVE_YIELD_PAID'; readonly player: PlayerId; readonly network: NetworkId; readonly amount: Credits })
  /** S27b — City Pulse: the event that activates at `event.round` has been revealed (exactly one round ahead). */
  | (BaseEvent & { readonly type: 'CITY_PULSE_TELEGRAPHED'; readonly event: CityPulseEvent })
  /** S27b — City Pulse: `event` is now active, replacing `replaced` (null for the match's first event). */
  | (BaseEvent & { readonly type: 'CITY_PULSE_ACTIVATED'; readonly event: CityPulseEvent; readonly replaced: CityPulseEvent | null })
  /**
   * Restored founding pillar (product decision, v0.2 restoration pass), §2,
   * §3. The match has completed its fixed `ROUND_COUNT` rounds.
   * `ranking` is every seated player's final net worth (`netWorthFor`,
   * wealth.ts), sorted descending — equal values keep seat order (stable
   * sort), mirroring packages/engine's own R12 tie-break exactly.
   * `winner` is `ranking[0].player` — never an elimination outcome.
   */
  | (BaseEvent & { readonly type: 'MATCH_ENDED'; readonly winner: PlayerId; readonly ranking: readonly { readonly player: PlayerId; readonly netWorth: Credits }[] })
  /** §25.8, Phase C7. An auction has opened for `tileIndex`; `minimumBid` is the opening bid (S18b: ascending). */
  | (BaseEvent & { readonly type: 'AUCTION_OPENED'; readonly tileIndex: TileIndex; readonly eligible: readonly PlayerId[]; readonly minimumBid: Credits })
  /**
   * §25.8, Phase C7. A bid was accepted — the new high bid. S18b: bids are
   * public in an ascending auction, so the event carries its `amount`.
   */
  | (BaseEvent & { readonly type: 'BID_SUBMITTED'; readonly bidder: PlayerId; readonly tileIndex: TileIndex; /** S18b: public — the auction is ascending. */ readonly amount: Credits })
  /** §25.8, Phase C7. An eligible player explicitly declined to bid. */
  | (BaseEvent & { readonly type: 'BID_PASSED'; readonly bidder: PlayerId; readonly tileIndex: TileIndex })
  /**
   * §25.8, Phase C7. `winner`/`winningBid` are `null` when no bids were
   * received — the district simply stays unowned (§25.8: "no bids →
   * unowned"). `revealedBids` is every player's latest bid (public all along
   * since S18b). `tieBroken` is kept for the event's shape; an ascending
   * auction cannot tie (each bid must beat the last), so it is always `false`
   * in practice.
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
