/**
 * v0.2 bots (Phase C12). Adapted from `bots.ts`'s v0.1 precedent, not
 * copied verbatim — v0.1-only mechanics (Leverage tokens, City Pulse) have
 * no engine-v2 counterpart and are dropped rather than ported. See the C12
 * final report for the full list of adaptations.
 *
 * Each bot sees only its own `PlayerView` (never raw `GameState`) and the
 * engine's own `legalCommands()` output — a bot never constructs a command
 * that wasn't already offered as legal by engine-v2 itself (§9 of the C12
 * task: "the simulator must only issue commands accepted by engine-v2. It
 * must not implement its own game rules."). A bot's own randomness comes
 * from its own seeded RNG (`createRng`/`nextInt`, reused unchanged from
 * engine-v2), entirely independent of `GameState.rng` — bot decision-making
 * never reads or advances the match's own RNG stream.
 *
 * **Auction bid-decision restoration (Network Audit follow-up):**
 * engine-v2's `legalCommands()` only ever offers a single representative
 * `SUBMIT_BID` at exactly `minimumBid` — a genuine engine-v2 constraint,
 * confirmed and left untouched here. `applyCommand`'s own `auctionCommand`
 * handler already accepts any integer bid in `[minimumBid, cash]`, so the
 * restriction to the minimum was only ever a decision-layer artifact, not
 * a game rule. The optional `Bot.bid()` method below restores genuine bid
 * freedom at the simulator boundary only, reproducing v0.1's proven
 * `bot.bid()` architecture (`packages/simulator/src/bots.ts`) rather than
 * reinventing it — see `runner-v2.ts`'s auction branch for the call site.
 * A bot that doesn't implement `bid()` falls back to the original
 * `decide()`/`legalCommands()` minimum-bid-or-pass path unchanged.
 *
 * **Trading restoration (Network Audit follow-up, isolated experiment):**
 * `PROPOSE_TRADE` exists and is fully validated/handled by `applyCommand`
 * (`trade.ts`), but `legalCommands()` never offers it — only `ACCEPT_TRADE`/
 * `CANCEL_TRADE`, for an already-pending trade, are ever offered (§25.7's
 * open-ended counterparty/districts/cash parameter space genuinely can't be
 * enumerated there). The optional `Bot.proposeTrade()` method restores
 * reachability at the simulator boundary only, from a small, bounded,
 * pre-validated candidate list `runner-v2.ts` generates and filters through
 * the engine's own unchanged `validateTradeOffer()` — never a raw, bot-
 * constructed offer. `ACCEPT_TRADE`/`CANCEL_TRADE` need no new bot method:
 * they're already ordinary legal commands once a trade is pending, picked
 * via the existing `decide()`/`legalCommands()` path exactly as before.
 *
 * **Trade-response correction (contamination fix):** that last claim was a
 * real bug, not a neutral default: none of `RandomBot`/`PassiveBot`/
 * `GreedyBot`'s `decide()` priority chains mention `ACCEPT_TRADE` or
 * `CANCEL_TRADE`, so every one of them fell through to `legal[0]` — and
 * `legalCommands()` always lists `ACCEPT_TRADE` before `CANCEL_TRADE` for a
 * counterparty. In practice this meant every bot auto-accepted every trade
 * proposed to it, regardless of content, which silently inflated a measured
 * network-completion experiment (an all-GreedyBot match went from ~0.09 to
 * ~1.04 completed networks/match purely from this unconditional-accept
 * artifact, not from any genuine trading strategy). The optional
 * `Bot.respondToTrade()` method below gives each bot an explicit,
 * deliberate accept/reject decision instead, evaluated from the
 * responder's own perspective. A bot that omits it keeps the old
 * `decide()`-driven fallback — a disclosed, pre-existing characteristic of
 * this architecture, not reintroduced here as a hidden default for any bot
 * this package actually ships.
 *
 * No `TimeoutBot` equivalent: v0.1's `TimeoutBot` exercises `TURN_TIMED_OUT`,
 * which has no engine-v2 counterpart — AFK/timeout is explicitly OPEN
 * (§15, confirmed unresolved by the C11 planning audit). A bot returning
 * `null` here has no engine-side fallback to convert it to, so `runMatch`
 * (runner-v2.ts) treats a `null` decision as a hard error rather than
 * inventing a default action.
 */

import { createRng, nextInt } from './engine-v2.ts';
import type { Command, Credits, GameState, PlayerId, PlayerView, RngState, TileIndex, TradeOffer } from './engine-v2.ts';
import { EVEN_TRADE_TOLERANCE, LIQUIDITY_FLOOR_MAX, MAX_ESCALATIONS, acceptsTrade, acceptsTradeAsHuman, acquisitionWorth, offerGroupKey, telegraphPremium, proposalHistory, termsForCounterparty, worsensPositionFor, expectedFinalWorth, liquidityFloor, networksCompletedBy, offerKey, stateFromBotView, tradeGainFor, worthAfter } from './strategy-v2.ts';

/**
 * S9c: what a bot is allowed to see — a player's own projection with the match RNG (`rng`) and seed
 * (`config.seed`) REMOVED, from which future dice could otherwise be predicted. Structurally identical to the
 * server's client projection (`projectForClient`), so a live bot receives exactly what a human client receives.
 * engine-v2's own `PlayerView` (which still carries both) remains assignable to this type, so the headless
 * simulator is unchanged — but no bot can read either field without a type error.
 */
export interface BotView {
  readonly viewer: PlayerId;
  readonly state: Omit<PlayerView['state'], 'rng' | 'config'> & { readonly config: Omit<PlayerView['state']['config'], 'seed'> };
}

/** Enough context for `Bot.bid()` to choose a legal amount — deliberately narrow (no raw `GameState`, no list price) rather than exposing unnecessary engine internals. */
export interface AuctionBidContext {
  readonly tileIndex: TileIndex;
  /** S18b: the smallest legal bid right now — the opening bid, or one more than the current high bid. */
  readonly minimumBid: Credits;
  /** The bidder's own available cash — the upper bound of a legal bid. */
  readonly cash: Credits;
  /** S18b: the current high bid (someone else's — a bot is never asked while holding it), or null/absent before anyone has bid. */
  readonly currentHigh?: Credits | null;
}

/**
 * One fully-formed, already-`validateTradeOffer()`-checked trade offer a
 * bot may choose to propose as-is — never partially specified, never
 * constructed by the bot itself. `completesNetwork` is precomputed by the
 * generator (`runner-v2.ts`) so a bot can prefer a network-completing trade
 * without needing raw `GameState` to work that out itself.
 */
export interface TradeCandidate {
  readonly counterparty: PlayerId;
  readonly give: TradeOffer;
  readonly receive: TradeOffer;
  /** Would accepting `receive` complete one of the proposer's networks? Precomputed, not re-derivable from this narrow context alone. */
  readonly completesNetwork: boolean;
}

/** Enough context for `Bot.proposeTrade()` to choose among a small, bounded set of already-valid candidates — never raw `GameState`, never an open-ended offer space. */
export interface TradeProposalContext {
  /** Every currently valid, bounded candidate for this proposer — one owned district for cash, cash for one other-player district, or a straight one-for-one district swap (see runner-v2.ts's generator). May be empty. */
  readonly candidates: readonly TradeCandidate[];
  /** S16: counterparties known to be human (the live server knows its seats). Their acceptance is predicted with the stricter human threshold (strategy-v2.ts `acceptsTradeAsHuman`). */
  readonly humanCounterparties?: readonly PlayerId[];
}

/**
 * Enough context for `Bot.respondToTrade()` to decide whether accepting is
 * worthwhile — entirely from the RESPONDER's own perspective (`give`/
 * `receive` describe what the responder itself would give up/receive, the
 * reverse of the proposer-relative `PendingTrade.give`/`receive`).
 * `completesNetwork` and the two value totals are precomputed by
 * `runner-v2.ts` so a bot can evaluate the offer without raw `GameState`.
 */
export interface TradeResponseContext {
  readonly proposer: PlayerId;
  /** What the responder would give up if it accepts. */
  readonly give: TradeOffer;
  /** What the responder would receive if it accepts. */
  readonly receive: TradeOffer;
  /** Would accepting complete one of the RESPONDER's own networks? */
  readonly completesNetwork: boolean;
  /** Total value (summed district tier price + cash) of `give`. */
  readonly givingValue: Credits;
  /** Total value (summed district tier price + cash) of `receive`. */
  readonly receivingValue: Credits;
}

export interface Bot {
  readonly name: string;
  /**
   * Chooses one of `legal` — already the engine's own authoritative list
   * of legal commands for this actor in this state — or `null` if
   * genuinely undecided. Never called with an empty `legal` array (the
   * runner only ever asks a bot to decide when at least one option
   * exists).
   */
  decide(view: BotView, legal: readonly Command[]): Command | null;
  /**
   * Optional: chooses a genuine bid amount during an auction, bypassing
   * `legalCommands()`'s single fixed-minimum `SUBMIT_BID` entry. Return
   * `null` to pass. A returned number must be an integer in
   * `[context.minimumBid, context.cash]` — `runner-v2.ts` validates this
   * before ever constructing a command, so an out-of-range or non-integer
   * result fails loudly as a bot bug rather than reaching `applyCommand`.
   * Bots that omit this method keep today's minimum-bid-or-pass behavior,
   * driven entirely by `decide()`/`legalCommands()` as before.
   */
  bid?(view: BotView, context: AuctionBidContext): number | null;
  /**
   * Optional: chooses one of `context.candidates` to propose, verbatim, or
   * `null` to decline — trading is never mandatory. Every candidate is
   * already validated (`validateTradeOffer()`, at generation time in
   * `runner-v2.ts`), so a bot only ever picks from a pre-approved list; it
   * never assembles its own `TradeOffer`. Called at most once per the
   * proposer's own turn, the first time that turn reaches the `'actions'`
   * step — see `runner-v2.ts`'s main loop for the exact bound. Bots that
   * omit this method never propose a trade.
   */
  proposeTrade?(view: BotView, context: TradeProposalContext): TradeCandidate | null;
  /**
   * Optional: decides whether to accept (`true`) or reject (`false`) a
   * trade currently pending with this bot as counterparty. `runner-v2.ts`
   * constructs `ACCEPT_TRADE`/`CANCEL_TRADE` directly from the result,
   * bypassing `decide()`/`legalCommands()` for this one decision. A bot
   * that omits this method falls back to the original `decide()`-driven
   * path (see this file's header for why that fallback is not itself
   * recommended as a hidden default — it auto-accepts, via `legal[0]`).
   */
  respondToTrade?(view: BotView, context: TradeResponseContext): boolean;
  /** S14: ask the candidate generator to also offer swaps balanced with a cash tier (runner-v2.ts `CandidateOptions`). */
  readonly tradeCashSweeteners?: boolean;
}

/**
 * S14: 'strong-greedy' is StrongGreedyBot — the improved greedy heuristic, and what live rooms seat (apps/server maps
 * its 'greedy' seats to it). 'greedy' stays GreedyBot, unchanged since S13b — the baseline the improvement is
 * measured against, and what every existing simulator test pins.
 */
export type BotKind = 'random' | 'passive' | 'greedy' | 'strong-greedy';

export function createBot(kind: BotKind, playerId: PlayerId, seed: number): Bot {
  switch (kind) {
    case 'random':
      return new RandomBot(seed);
    case 'passive':
      return new PassiveBot();
    case 'greedy':
      return new GreedyBot(playerId);
    case 'strong-greedy':
      return new StrongGreedyBot(playerId);
  }
}

/** Uniform over whatever legalCommands() currently offers — proves the simulator can drive engine-v2 through every reachable phase without any strategic logic at all. */
export class RandomBot implements Bot {
  readonly name = 'random';
  #rng: RngState;

  constructor(seed: number) {
    this.#rng = createRng(seed);
  }

  decide(_view: BotView, legal: readonly Command[]): Command | null {
    if (legal.length === 0) return null;
    const r = nextInt(this.#rng, legal.length);
    this.#rng = r.rng;
    return legal[r.value] ?? null;
  }

  /** A uniform random integer in [minimumBid, cash], drawn from this bot's own seeded RNG — reproducible for a given bot seed, never `Math.random()`. */
  bid(_view: BotView, context: AuctionBidContext): number | null {
    const { minimumBid, cash } = context;
    if (cash < minimumBid) return null;
    const r = nextInt(this.#rng, cash - minimumBid + 1);
    this.#rng = r.rng;
    return minimumBid + r.value;
  }

  /** Uniform choice among the bounded candidates, plus one extra "decline" slot — drawn from this bot's own seeded RNG, same discipline as `decide()`/`bid()`. */
  proposeTrade(_view: BotView, context: TradeProposalContext): TradeCandidate | null {
    const { candidates } = context;
    if (candidates.length === 0) return null;
    const r = nextInt(this.#rng, candidates.length + 1); // +1: one slot reserved for declining
    this.#rng = r.rng;
    return r.value < candidates.length ? candidates[r.value]! : null;
  }

  /** A fair coin flip, drawn from this bot's own seeded RNG — accepts or rejects with no evaluation of the offer's content, same "no strategic logic at all" spirit as the rest of this bot. */
  respondToTrade(_view: BotView, _context: TradeResponseContext): boolean {
    const r = nextInt(this.#rng, 2);
    this.#rng = r.rng;
    return r.value === 0;
  }
}

/**
 * Always the most passive legal option: never buys, never develops, never
 * bids, never recovers a pledge — advances/declines/passes/ends its turn
 * as soon as one of those is legal. Inside an 'obligation' phase, this
 * still resolves the rescue sequence (there is no "do nothing" option
 * there — §25.6's sequence is mandatory once an obligation is open), by
 * falling through to whatever legalCommands() offers first, which is
 * always the engine's own strict rescue-priority order, never a choice
 * this bot invents. Deliberately has no `bid()`: its `decide()` chain
 * already checks `PASS_BID` before `legal[0]`, so it always passes in an
 * auction today — adding `bid()` here would make it bid, which is exactly
 * the artificial aggressiveness this bot must not gain. Deliberately has no
 * `proposeTrade()` either, for the same reason: this bot must remain
 * completely passive, never initiating a trade. It does, however,
 * implement `respondToTrade()` — unconditionally rejecting — specifically
 * so it does NOT fall back to `decide()`'s `legal[0]` auto-accept (see this
 * file's header); passivity means never trading at all, as proposer or
 * counterparty, not "never proposes but accepts anything offered."
 */
export class PassiveBot implements Bot {
  readonly name = 'passive';

  decide(_view: BotView, legal: readonly Command[]): Command | null {
    return (
      legal.find((c) => c.type === 'ADVANCE') ??
      legal.find((c) => c.type === 'DECLINE_DISTRICT') ??
      legal.find((c) => c.type === 'PASS_BID') ??
      legal.find((c) => c.type === 'END_TURN') ??
      legal[0] ??
      null
    );
  }

  /** Always rejects — passivity means never trading at all, not auto-accepting whatever's proposed. */
  respondToTrade(_view: BotView, _context: TradeResponseContext): boolean {
    return false;
  }
}

/**
 * Buys, develops, recovers pledges, and bids whenever legal. The
 * 'obligation' phase is handled the same way as every other bot: whatever
 * legalCommands() offers first — since the engine itself only ever
 * enumerates the single current highest-priority rescue step (§25.6:
 * liquidate → pledge → credit), picking the first offered option always
 * follows the engine's own mandated order, not a strategy this bot
 * invents. There is no bot decision once credit is exhausted: engine-v2
 * has no elimination and no DECLARE_BANKRUPTCY command — the engine itself
 * (closeOrContinueObligation, internal.ts) automatically converts the
 * remainder to persistent debt and returns the player to their own
 * 'actions' step, with no command for any bot to issue.
 */
/** S13b tolerance — now defined in strategy-v2.ts beside the accept rule; re-exported here unchanged. */
export { EVEN_TRADE_TOLERANCE } from './strategy-v2.ts';

/**
 * S13b: would accepting this trade worsen the responder's own position? Yes if it would give away
 * (a) a district from a network in which the responder owns two or more districts — it never breaks a completed
 *     network, nor a pair one district short of completion; or
 * (b) more development levels than it receives (development travels with a district).
 * Read only from the responder's own stripped view (public ownership/development), never raw GameState.
 */
export function worsensOwnPosition(view: BotView, context: TradeResponseContext): boolean {
  return worsensPositionFor(view.state, view.viewer, context.give, context.receive);
}

export class GreedyBot implements Bot {
  readonly name: string = 'greedy';
  /** Retained for interface parity with createBot's signature and future strategies; this minimal bot's logic doesn't need its own id, since legalCommands(state, actor) is already scoped to the actor. */
  readonly #id: PlayerId;

  constructor(id: PlayerId) {
    this.#id = id;
  }

  decide(_view: BotView, legal: readonly Command[]): Command | null {
    void this.#id;
    return (
      legal.find((c) => c.type === 'ADVANCE') ??
      legal.find((c) => c.type === 'BUY_DISTRICT') ??
      legal.find((c) => c.type === 'DEVELOP_DISTRICT') ??
      legal.find((c) => c.type === 'RECOVER_PLEDGE') ??
      legal.find((c) => c.type === 'SUBMIT_BID') ??
      legal.find((c) => c.type === 'DECLINE_DISTRICT') ??
      legal.find((c) => c.type === 'PASS_BID') ??
      legal.find((c) => c.type === 'LIQUIDATE_DEVELOPMENT') ??
      legal.find((c) => c.type === 'PLEDGE_DISTRICT') ??
      legal.find((c) => c.type === 'DRAW_EMERGENCY_CREDIT') ??
      legal.find((c) => c.type === 'END_TURN') ??
      legal[0] ??
      null
    );
  }

  /**
   * Deterministic, no new game rule: a quarter of current cash, floored at
   * the legal minimum, capped at available cash — the same conceptual
   * shape as v0.1's `GreedyBot.bid` (`packages/simulator/src/bots.ts`),
   * adapted since this context carries no list price field to cap against
   * directly (deliberately narrow, see `AuctionBidContext`). The cap is
   * instead derived from `minimumBid` itself: §25.8's LOCKED minimum-bid
   * rule is exactly half the list price (`AUCTION_MIN_BID_MULTIPLIER`,
   * constants.ts), so `minimumBid * 2` recovers the list price from data
   * already in context, without adding a new field — this keeps the bid
   * "economically justified" (never above list price) exactly as v0.1's
   * `a.listPrice` cap did, rather than letting a flush bot overpay for a
   * cheap tile just because a quarter of its cash happens to be large.
   */
  bid(view: BotView, context: AuctionBidContext): number | null {
    const { minimumBid, cash } = context;
    if (cash < minimumBid) return null;
    const tile = view.state?.board?.[context.tileIndex];
    if (!tile || tile.kind !== 'district') {
      // No board to read (a bare context): the original sealed-bid arithmetic — a quarter of cash, floored at the
      // minimum, capped at an implied list price and at cash.
      const impliedListPrice = minimumBid * 2;
      return Math.min(Math.max(minimumBid, Math.floor(cash / 4)), impliedListPrice, cash);
    }
    // S18b ascending: willing to pay up to list price (and its cash); opens at the opening bid, then raises in steps.
    return ascendingBid(context, Math.min(tile.price, cash), tile.price);
  }

  /**
   * A simple deterministic rule, not an optimizer: prefer any candidate
   * that completes one of this bot's networks; failing that, prefer
   * acquiring a district (buying or swapping in) over merely selling one
   * for cash, matching this bot's generally acquisitive `decide()`
   * personality; failing that, take the first bounded candidate. Never
   * declines when at least one candidate exists — matching this bot's
   * "take whatever's offered" style elsewhere (`decide()`'s own `legal[0]`
   * fallback).
   */
  proposeTrade(_view: BotView, context: TradeProposalContext): TradeCandidate | null {
    const { candidates } = context;
    if (candidates.length === 0) return null;
    return candidates.find((c) => c.completesNetwork) ?? candidates.find((c) => c.receive.districts.length > 0) ?? candidates[0]!;
  }

  /**
   * A simple deterministic rule, not an optimizer: accept if accepting
   * would complete one of this bot's own networks (a concrete, unambiguous
   * benefit); or if what it would receive is worth strictly more than what
   * it would give up; or (S13b) if the trade is of roughly equal value —
   * within EVEN_TRADE_TOLERANCE of what it gives — AND does not worsen its
   * own position (`worsensOwnPosition`). Anything else is rejected.
   *
   * S14c: "worth" is no longer list price. Each district counts as list
   * price + development invested + income value, and the change in network
   * standing (2-of-3 progress, completed networks) is added — see
   * strategy-v2.ts `acceptsTrade`. Under list price a bot sold a fully
   * developed district for ₡400 cash (S14b).
   *
   * Why S13b added the even-trade branch: before it, an even swap that
   * completes the PROPOSER's network was always declined (equal value is
   * not "strictly more"), so bots could only complete networks through
   * trades the responder profited from.
   */
  respondToTrade(view: BotView, context: TradeResponseContext): boolean {
    if (context.completesNetwork) return true;
    // S14c: districts are valued at list price + development invested + income value, plus network progress
    // (strategy-v2.ts `acceptsTrade`) — no longer list price alone (context.givingValue/receivingValue), which let a
    // bot sell a fully developed district for ₡400. A cash-only exchange needs no board data.
    if (context.give.districts.length === 0 && context.receive.districts.length === 0) {
      if (context.receive.cash > context.give.cash) return true;
      return context.give.cash - context.receive.cash <= EVEN_TRADE_TOLERANCE * context.give.cash;
    }
    return acceptsTrade(stateFromBotView(view), view.viewer, context.give, context.receive);
  }
}

/**
 * S14 — the improved greedy heuristic ('strong-greedy'). Every choice is judged by EXPECTED FINAL NET WORTH (strategy-v2.ts:
 * the engine's own net worth now, plus expected landing income and passive network yield over the rounds left),
 * so a district that completes a network is worth its list price plus the network bonus, not just its price.
 *
 *   - Buying: buy when the purchase keeps cash at or above the LIQUIDITY FLOOR (4× the biggest rent an opponent can
 *     currently charge, clamped to ₡150–₡450 — the engine's 25% payment cap means a landing above that opens an
 *     obligation whose only moves are value-destroying rescues). A network-completing purchase may dip to half the
 *     floor. Otherwise decline — the auction that follows lets it bid below list price.
 *   - Developing / recovering a pledge: the option with the biggest expected-worth gain, only if cash stays at or
 *     above the floor; otherwise end the turn.
 *   - Auctions: bid up to 85% of the district's computed worth to this bot (net-worth value + income change,
 *     network completion included — no longer capped at list price), never below the floor (half the floor for a
 *     network-completing district); pass if that is under the minimum bid.
 *   - Forced rescues (obligation): of the legal rescue moves, the one that costs the least expected worth.
 *   - Trading: proposes to whoever owns the district it wants — candidates are ranked by this bot's expected-worth
 *     gain, preferring ones the counterparty is predicted to accept (S14c: the same accept rule bots answer with,
 *     `acceptsTrade`, from the counterparty's side) — never by seat order (the S14
 *     targeting bug); can balance a swap with a cash tier. Proposes nothing unless it gains at least MIN_PROPOSAL_GAIN.
 *   - S16 negotiation: never replaces its own offer while it awaits an answer; never sends the same offer twice in a
 *     match; after a player passes on a district, may come back with strictly better terms for them, at most
 *     MAX_ESCALATIONS (2) times per player per district — and such a follow-up ranks ahead of other likely offers.
 *     Human counterparties (when the host says who they are) are predicted with `acceptsTradeAsHuman`.
 *   - Answering trades: GreedyBot's rule (S14c: development and network standing priced in).
 *   - S14c: expected final net worth includes network progress (strategy-v2.ts `networkProgressValue`), so holding
 *     2 of 3 is worth more than two unrelated districts — the bot assembles sets instead of buying expensive tiles.
 */
export const MIN_PROPOSAL_GAIN = 15;

/** S18b: a bot raises by this share of the district's list price each time it is outbid (₡12 / ₡25 / ₡37). */
export const AUCTION_RAISE_FRACTION = 0.1;

/**
 * S18b: one ascending-auction decision — open at the opening bid, or raise the current high bid by one step, never
 * past `willing`; null (pass) once even the minimum legal bid is beyond it.
 */
export function ascendingBid(context: AuctionBidContext, willing: number, listPrice: number): number | null {
  const { minimumBid } = context;
  if (minimumBid > willing) return null;
  const step = Math.max(1, Math.ceil(listPrice * AUCTION_RAISE_FRACTION));
  const target = context.currentHigh !== null && context.currentHigh !== undefined ? context.currentHigh + step : minimumBid;
  return Math.max(minimumBid, Math.min(willing, target));
}
export const AUCTION_BID_FRACTION = 0.85;

export class StrongGreedyBot extends GreedyBot {
  override readonly name: string = 'strong-greedy';
  readonly tradeCashSweeteners = true;
  readonly #me: PlayerId;
  /** S14b: the liquidity floor's cap (strategy-v2.ts `liquidityFloor`) — a tuning knob; defaults to LIQUIDITY_FLOOR_MAX. */
  readonly #floorMax: number;
  /**
   * S27e: how far BUY and AUCTION decisions consult the City Pulse telegraph — 0 (the default: telegraph-blind, the
   * behaviour before S27e) or a weight on `telegraphPremium`. Measurement knob; off unless a caller sets it.
   */
  readonly #telegraphWeight: number;

  constructor(id: PlayerId, options: { readonly liquidityFloorMax?: number; readonly telegraphWeight?: number } = {}) {
    super(id);
    this.#me = id;
    this.#floorMax = options.liquidityFloorMax ?? LIQUIDITY_FLOOR_MAX;
    this.#telegraphWeight = options.telegraphWeight ?? 0;
  }

  /** S27e: what the announced next event adds to (or, suppressed, takes from) this district's worth to me, × the weight. */
  #telegraph(state: GameState, me: PlayerId, tileIndex: TileIndex): number {
    return this.#telegraphWeight === 0 ? 0 : this.#telegraphWeight * telegraphPremium(state, me, tileIndex);
  }

  #floor(state: GameState, me: PlayerId): number {
    return liquidityFloor(state, me, this.#floorMax);
  }

  override decide(view: BotView, legal: readonly Command[]): Command | null {
    const advance = legal.find((c) => c.type === 'ADVANCE');
    if (advance) return advance;
    const me = view.viewer ?? this.#me;
    const state = stateFromBotView(view);
    const cash = state.players.find((p) => p.id === me)?.cash ?? 0;
    const floor = this.#floor(state, me);
    const now = expectedFinalWorth(state, me);

    // Buy or decline.
    const buy = legal.find((c): c is Extract<Command, { type: 'BUY_DISTRICT' }> => c.type === 'BUY_DISTRICT');
    if (buy) {
      const tile = state.board[buy.tileIndex];
      const price = tile && tile.kind === 'district' ? tile.price : Infinity;
      const completes = networksCompletedBy(state, me, [buy.tileIndex]).length > 0;
      // S27e: a telegraph-aware bot counts the announced event's premium against the reserve (0 when blind).
      if (cash - price + this.#telegraph(state, me, buy.tileIndex) >= (completes ? floor / 2 : floor)) return buy;
    }
    const decline = legal.find((c) => c.type === 'DECLINE_DISTRICT');
    if (decline) return decline;

    // Forced rescue: the least costly legal move.
    const rescues = legal.filter((c) => c.type === 'LIQUIDATE_DEVELOPMENT' || c.type === 'PLEDGE_DISTRICT' || c.type === 'DRAW_EMERGENCY_CREDIT');
    if (rescues.length > 0) return bestBy(rescues, (c) => worthAfter(state, me, c)?.worth ?? -Infinity) ?? rescues[0]!;

    // Optional spends on the action step: the best gain that keeps the floor.
    const spends = legal.filter((c) => c.type === 'DEVELOP_DISTRICT' || c.type === 'RECOVER_PLEDGE');
    let best: Command | null = null;
    let bestGain = 0;
    for (const c of spends) {
      const after = worthAfter(state, me, c);
      if (!after || after.cash < floor) continue;
      const gain = after.worth - now;
      if (gain > bestGain) {
        best = c;
        bestGain = gain;
      }
    }
    if (best) return best;

    return legal.find((c) => c.type === 'END_TURN') ?? legal.find((c) => c.type === 'PASS_BID') ?? legal[0] ?? null;
  }

  override bid(view: BotView, context: AuctionBidContext): number | null {
    const { tileIndex, cash } = context;
    const me = view.viewer ?? this.#me;
    const state = stateFromBotView(view);
    const tile = state.board[tileIndex];
    const listPrice = tile && tile.kind === 'district' ? tile.price : 0;
    const completes = networksCompletedBy(state, me, [tileIndex]).length > 0;
    const keep = completes ? this.#floor(state, me) / 2 : this.#floor(state, me);
    // S18b ascending: willing to go up to the district's full worth to this bot (network completion included — no
    // shading needed when you only ever pay a step over the last bid), never into the liquidity floor; raises in
    // steps as the price climbs and passes once it passes that worth.
    // S27e: a telegraph-aware bot also lets the announced event's premium into the reserve (0 when blind).
    const willing = Math.floor(Math.min(acquisitionWorth(state, me, tileIndex), cash - keep + this.#telegraph(state, me, tileIndex), cash));
    return ascendingBid(context, willing, listPrice);
  }


  override proposeTrade(view: BotView, context: TradeProposalContext): TradeCandidate | null {
    const me = view.viewer ?? this.#me;
    const state = stateFromBotView(view);
    const history = proposalHistory(state, me);
    // S16: never replace an offer still waiting for an answer — re-proposing while a human hadn't answered is what
    // put the same offer in front of them again and again.
    if (history.pending) return null;
    const humans = new Set(context.humanCounterparties ?? []);
    let best: TradeCandidate | null = null;
    let bestScore = -Infinity;
    for (const c of context.candidates) {
      // S16: never the same offer twice in a match (whatever became of the first), and for a player who already
      // passed on this district: only strictly better terms for them, at most MAX_ESCALATIONS times.
      if (history.sent.has(offerKey(c.counterparty, c.give, c.receive))) continue;
      const previous = history.groups.get(offerGroupKey(c.counterparty, c.give, c.receive));
      if (previous && (previous.count > MAX_ESCALATIONS || termsForCounterparty(state, c.give, c.receive) <= previous.bestTerms)) continue;
      const gain = tradeGainFor(state, me, me, c.counterparty, c.give, c.receive);
      if (gain < MIN_PROPOSAL_GAIN) continue;
      // Would the counterparty accept? Bots: the accept rule bots answer with (S14c). Humans: the stricter human
      // threshold (S16). Likely offers rank first; among them, a better offer to someone who passed (a negotiation,
      // not an abandonment) ranks ahead of the rest.
      const plausible = humans.has(c.counterparty) ? acceptsTradeAsHuman(state, c.counterparty, c.receive, c.give) : acceptsTrade(state, c.counterparty, c.receive, c.give);
      const score = (plausible ? 1e6 : 0) + (plausible && previous ? 1e5 : 0) + gain;
      if (score > bestScore) {
        best = c;
        bestScore = score;
      }
    }
    return best;
  }
}

function bestBy<T>(items: readonly T[], score: (t: T) => number): T | null {
  let best: T | null = null;
  let bestScore = -Infinity;
  for (const t of items) {
    const s = score(t);
    if (s > bestScore) {
      best = t;
      bestScore = s;
    }
  }
  return best;
}
