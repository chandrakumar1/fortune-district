/**
 * strategy-v2 — S14: the valuation model behind StrongGreedyBot (bots-v2.ts). Pure, deterministic, engine-v2 helpers
 * only (`netWorthFor`, `incomeFor`, `ownsFullNetwork`, `passiveYieldFor`, `validateTradeOffer`, `applyCommand`) — no
 * game rule is reimplemented, and nothing here is read from anything but the bot's own stripped view.
 *
 * The one number everything is judged by is EXPECTED FINAL NET WORTH: the engine's own `netWorthFor` today (the
 * match is won on it) plus the income the player's districts are expected to earn over the remaining rounds:
 *   - landing income: each unpledged district's `incomeFor` × the chance an opponent lands on it in a round
 *     ((players − 1) / 24 — one landing per opponent turn, spread over 24 tiles);
 *   - passive network yield: `passiveYieldFor(network)` once per round for every network owned complete.
 * So a district that completes a network is worth its list price PLUS the network bonus (×1.25 landing income on
 * all three districts, `NETWORK_BONUS_MULTIPLIER`) plus the per-round passive yield, for every round left.
 */

import { BOARD_TILE_COUNT, CITY_PULSE_ROUNDS, NETWORK_IDS, ROUND_COUNT, applyCommand, districtsOf, incomeFor, netWorthFor, ownsFullNetwork, passiveYieldFor, pulseModifierFor } from './engine-v2.ts';
import type { Command, GameState, NetworkId, PlayerId, RngState, TileIndex, TradeOffer } from './engine-v2.ts';
import type { BotView } from './bots-v2.ts';
import { yieldRateFor } from './pulse-yield.ts';
import type { PulseYieldModel } from './pulse-yield.ts';

/** Never real: a bot never receives the authoritative RNG state. */
const PLACEHOLDER_RNG: RngState = { seed: 0, counter: 0 };
/** Never real: a bot never receives the match seed. */
const PLACEHOLDER_SEED = 0;

/**
 * Reshape a stripped bot view into a GameState-shaped object for the engine helpers. `rng` and `config.seed` are
 * fixed placeholders (no helper used by a bot reads either); an auction's `phase.bids` holds only this bot's own
 * `myBid`. Everything else is real, public view data. (Moved here from live-bot.ts in S14, which re-exports it.)
 */
export function stateFromBotView(view: BotView): GameState {
  const { phase: viewedPhase, config, ...rest } = view.state;
  let phase: GameState['phase'];
  if (viewedPhase.kind === 'auction') {
    // S18b: bids are public in the view now — keep them; drop the `myBid` convenience field.
    const { myBid: _myBid, ...restOfPhase } = viewedPhase as typeof viewedPhase & { myBid: number | null };
    void _myBid;
    phase = restOfPhase as GameState['phase'];
  } else {
    phase = viewedPhase as GameState['phase'];
  }
  return { ...rest, phase, config: { ...config, seed: PLACEHOLDER_SEED }, rng: PLACEHOLDER_RNG } as GameState;
}

/**
 * S28 — MEASUREMENT ONLY: the match length the bots plan for (runner-v2 `rounds`). Default the engine's ROUND_COUNT;
 * process-wide, like `setPulseValuation`.
 */
let matchRounds: number = ROUND_COUNT;
export function setMatchRounds(rounds: number): void {
  matchRounds = rounds;
}
export function getMatchRounds(): number {
  return matchRounds;
}

/** Rounds of income still to come, counting the current round as half (part of it has already been played). */
export function remainingRounds(state: GameState): number {
  return Math.max(0.5, matchRounds - state.round + 0.5);
}

/**
 * S27c — how the bots price City Pulse (engine-v2 since S27b) in the income they expect over the rest of the match:
 *   - 'stretch' — the active event's multiplier, as `incomeFor` reports it now, over every remaining round (the
 *     behaviour before S27c: it never ends, and the telegraphed next event is ignored);
 *   - 'ignore'  — base income only: City Pulse plays no part in valuation;
 *   - 'horizon' — each remaining round at the event actually in force then: the active event until the round that
 *     replaces it, the telegraphed next event for its own window, neutral after (an event not yet announced is unknown).
 * The cash reserve (`liquidityFloor`) always uses the CURRENT rent (`incomeFor` now) — it guards the next landing.
 * S27c default: 'horizon'. Over 1,000 matches on seeds 1–1000 the three were within noise of one another on every
 * aggregate; 'horizon' is the only one that reads the telegraph the players see and stops valuing an event once it
 * is replaced. `setPulseValuation` exists for the measurement runs (process-wide; reset it after use).
 */
export type PulseValuation = 'stretch' | 'ignore' | 'horizon';
export const DEFAULT_PULSE_VALUATION: PulseValuation = 'horizon';
let pulseValuation: PulseValuation = DEFAULT_PULSE_VALUATION;
export function setPulseValuation(mode: PulseValuation): void {
  pulseValuation = mode;
}
export function getPulseValuation(): PulseValuation {
  return pulseValuation;
}

/** The round that replaces an event activating at `round` (the next City Pulse round), or one past the end. */
function replacementRound(round: number): number {
  return CITY_PULSE_ROUNDS.find((r) => r > round) ?? matchRounds + 1;
}

/** 'horizon': the City Pulse multiplier on `network`'s landing income in round `r`, as far as `state` can know it. */
export function pulseMultiplierAt(state: Pick<GameState, 'cityPulse'>, network: NetworkId, r: number, rates?: PulseYieldModel): number {
  const { active, next } = state.cityPulse ?? { active: null, next: null };
  const value = (f: { numerator: number; denominator: number }) => f.numerator / f.denominator;
  // S27f: `rates` prices an event at other rates than the engine's landing-income ones (the passive-yield model).
  const at = (event: NonNullable<typeof active>) => (rates ? value(yieldRateFor(rates, event, network) ?? { numerator: 1, denominator: 1 }) : value(pulseModifierFor({ active: event, next: null }, network)));
  if (next && r >= next.round && r < replacementRound(next.round)) return at(next);
  if (active && r < replacementRound(active.round)) return at(active);
  return 1;
}

/** 'horizon': the remaining rounds (the current one counted half, like `remainingRounds`), each weighted by its multiplier. */
export function pulseWeightedRounds(state: GameState, network: NetworkId, rates?: PulseYieldModel): number {
  if (state.round > matchRounds) return 0.5 * pulseMultiplierAt(state, network, state.round, rates);
  let total = 0;
  for (let r = state.round; r <= matchRounds; r++) total += (r === state.round ? 0.5 : 1) * pulseMultiplierAt(state, network, r, rates);
  return total;
}

/**
 * A district's landing income per remaining round, as the pulse valuation prices it: 'stretch' today's `incomeFor`;
 * 'ignore' base income; 'horizon' base income × (pulse-weighted rounds ÷ remaining rounds). With no event touching
 * the network all three are exactly base income, so every valuation below is then the pre-S27c arithmetic.
 */
export function valuedIncome(state: GameState, tileIndex: TileIndex): number {
  if (pulseValuation === 'stretch') return incomeFor(state, tileIndex);
  const { board, ownership, development, pledged } = state;
  const base = incomeFor({ board, ownership, development, pledged }, tileIndex); // no cityPulse: no event
  if (pulseValuation === 'ignore') return base;
  const tile = board[tileIndex];
  return tile && tile.kind === 'district' ? base * (pulseWeightedRounds(state, tile.network) / remainingRounds(state)) : 0;
}

/** A district's landing income summed over the remaining rounds (before the landing chance), per the pulse valuation. */
export function incomeOverRemaining(state: GameState, tileIndex: TileIndex): number {
  return valuedIncome(state, tileIndex) * remainingRounds(state);
}

/**
 * S27f — MEASUREMENT ONLY (pulse-yield.ts): when set, the bots price City Pulse on passive yield at this model's
 * rates, per the pulse valuation. Null (the default) — passive yield is never pulsed, exactly as the engine pays it.
 * Process-wide, like `setPulseValuation`; it must match the `pulseYield` the runner applies.
 */
let pulseYieldModel: PulseYieldModel | null = null;
export function setPulseYieldModel(model: PulseYieldModel | null): void {
  pulseYieldModel = model;
}
export function getPulseYieldModel(): PulseYieldModel | null {
  return pulseYieldModel;
}

/** A completed network's passive yield per remaining round, as the bots price it (exactly `passiveYieldFor` with no model). */
export function valuedYield(state: GameState, network: NetworkId): number {
  const base = passiveYieldFor(network);
  if (pulseYieldModel === null || pulseValuation === 'ignore') return base;
  if (pulseValuation === 'stretch') {
    const rate = yieldRateFor(pulseYieldModel, state.cityPulse?.active ?? null, network);
    return rate ? (base * rate.numerator) / rate.denominator : base;
  }
  return base * (pulseWeightedRounds(state, network, pulseYieldModel) / remainingRounds(state));
}

/** The chance an opponent lands on a given tile in one round: one landing per opponent turn, spread over the board. */
export function landingChance(state: Pick<GameState, 'players'>): number {
  return (state.players.length - 1) / BOARD_TILE_COUNT;
}

/** Expected landing-income + passive-yield per round for `me` in `state`. */
export function perRoundIncome(state: GameState, me: PlayerId, income: (state: GameState, tileIndex: TileIndex) => number = incomeFor): number {
  const chance = landingChance(state);
  let total = 0;
  for (const tile of state.board) {
    if (tile.kind !== 'district' || state.ownership[tile.index] !== me || state.pledged[tile.index]) continue;
    total += income(state, tile.index) * chance;
  }
  for (const network of NETWORK_IDS) if (ownsFullNetwork(state, me, network)) total += valuedYield(state, network); // S27f: passiveYieldFor unless modelled
  return total;
}

/**
 * S14c (B) — NETWORK PROGRESS. What completing `network` would add for `me` over the rounds left:
 *   completionPremium = remainingRounds × ( passiveYieldFor(network)
 *                                          + landingChance × Σ_{d ∈ network} incomeFor_complete(d) / 5 )
 * (the network bonus is ×5/4, so a fifth of each district's complete-network income is the bonus part).
 */
export function completionPremium(state: GameState, me: PlayerId, network: NetworkId): number {
  const ds = districtsOf(network);
  const ownership = { ...state.ownership };
  const pledged = { ...state.pledged };
  for (const d of ds) {
    ownership[d] = me;
    pledged[d] = false;
  }
  const complete = { ...state, ownership, pledged };
  const bonusIncome = ds.reduce((sum, d) => sum + valuedIncome(complete, d), 0) / 5; // S27c: per the pulse valuation
  return remainingRounds(state) * (valuedYield(state, network) + landingChance(state) * bonusIncome); // S27f: passiveYieldFor unless modelled
}

/** S14c (B): the share of a network's completion premium credited for holding 2 of its 3 districts. */
export const NETWORK_PROGRESS_SHARE = 0.5;

/**
 * S14c (B): for every network where `me` holds exactly 2 of 3 (both unpledged, and the missing one not pledged by
 * anyone — so it can still be bought, won or traded for), NETWORK_PROGRESS_SHARE × completionPremium. Holding 2 of 3
 * is therefore worth meaningfully more than two unrelated districts: acquiring the second piece gains it, acquiring
 * the third converts it into the full premium, and giving one away loses it.
 */
export function networkProgressValue(state: GameState, me: PlayerId): number {
  let total = 0;
  for (const network of NETWORK_IDS) {
    const ds = districtsOf(network);
    const mine = ds.filter((d) => state.ownership[d] === me);
    if (mine.length !== 2 || mine.some((d) => state.pledged[d])) continue;
    const missing = ds.find((d) => state.ownership[d] !== me)!;
    if (state.pledged[missing]) continue;
    total += NETWORK_PROGRESS_SHARE * completionPremium(state, me, network);
  }
  return total;
}

/**
 * S14c: a player's whole network standing — completionPremium for every network it owns complete, plus the 2-of-3
 * progress credit. Used by the accept rule so that a trade breaking a COMPLETED network is charged the full premium
 * it loses (giving one piece away leaves 2 of 3, which alone would look like a gain). Not added to
 * expectedFinalWorth, whose perRoundIncome already counts a completed network's bonus income and passive yield.
 */
export function networkStandingValue(state: GameState, me: PlayerId): number {
  let complete = 0;
  for (const network of NETWORK_IDS) if (ownsFullNetwork(state, me, network)) complete += completionPremium(state, me, network);
  return complete + networkProgressValue(state, me);
}

/** The engine's net worth now, plus expected income for the rest of the match, plus network progress (S14c). */
export function expectedFinalWorth(state: GameState, me: PlayerId): number {
  return netWorthFor(state, me).total + remainingRounds(state) * perRoundIncome(state, me, valuedIncome) + networkProgressValue(state, me);
}

/**
 * S14c (A) — what one district is worth in a trade: list price + the development invested in it
 * (`developmentSpend`, which travels with the district) + its income value (incomeFor × landingChance ×
 * remainingRounds; nothing while pledged).
 */
export function districtTradeValue(state: GameState, tileIndex: TileIndex): number {
  const tile = state.board[tileIndex];
  if (!tile || tile.kind !== 'district') return 0;
  const income = state.pledged[tileIndex] ? 0 : valuedIncome(state, tileIndex) * landingChance(state) * remainingRounds(state); // S27c: per the pulse valuation
  return tile.price + (state.developmentSpend[tileIndex] ?? 0) + income;
}

/** S13b: how far below what it gives a trade's received value may fall and still count as roughly equal (moved here from bots-v2.ts, which re-exports it). */
export const EVEN_TRADE_TOLERANCE = 0.1;

/**
 * S13b's "doesn't worsen its position" check, on state: giving away a district from a network where `me` owns 2+
 * (a pair or a completed network), or handing over more development levels than it receives.
 */
export function worsensPositionFor(state: Pick<GameState, 'board' | 'ownership' | 'development'>, me: PlayerId, give: TradeOffer, receive: TradeOffer): boolean {
  for (const idx of give.districts) {
    const tile = state.board[idx];
    if (!tile || tile.kind !== 'district') continue;
    const owned = state.board.filter((t) => t.kind === 'district' && t.network === tile.network && state.ownership[t.index] === me).length;
    if (owned >= 2) return true;
  }
  const levels = (ds: readonly TileIndex[]): number => ds.reduce((sum, idx) => sum + (state.development[idx] ?? 0), 0);
  return levels(give.districts) > levels(receive.districts);
}

/**
 * S14c — THE ACCEPT RULE (GreedyBot and StrongGreedyBot answer trades with it; StrongGreedyBot also uses it to predict
 * whether an offer would be accepted). `give`/`receive` are from the RESPONDER `me`'s side.
 *   giving    = give.cash    + Σ districtTradeValue(now, d)              for d ∈ give
 *   receiving = receive.cash + Σ districtTradeValue(after, d)            for d ∈ receive
 *               + networkStandingValue(after) − networkStandingValue(now)   (2-of-3 progress and completed networks)
 * Accept if the trade completes one of `me`'s networks; or receiving > giving; or (S13b, kept) receiving is within
 * EVEN_TRADE_TOLERANCE of giving AND the trade doesn't worsen `me`'s position. Development is priced in, so a bot
 * never hands over a developed district for list-price cash.
 */
export function acceptsTrade(state: GameState, me: PlayerId, give: TradeOffer, receive: TradeOffer): boolean {
  if (networksCompletedBy(state, me, receive.districts, give.districts).length > 0) return true;
  const ownership = { ...state.ownership };
  for (const d of give.districts) delete ownership[d];
  for (const d of receive.districts) ownership[d] = me;
  const after = { ...state, ownership };
  const giving = give.cash + give.districts.reduce((sum, d) => sum + districtTradeValue(state, d), 0);
  const receiving = receive.cash + receive.districts.reduce((sum, d) => sum + districtTradeValue(after, d), 0) + networkStandingValue(after, me) - networkStandingValue(state, me);
  if (receiving > giving) return true;
  return giving - receiving <= EVEN_TRADE_TOLERANCE * giving && !worsensPositionFor(state, me, give, receive);
}

/** The state after a trade resolves (mirrors trade.ts `resolveTrade`'s movements; no validation — callers validate). */
export function afterTrade(state: GameState, proposer: PlayerId, counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): GameState {
  const ownership = { ...state.ownership };
  for (const i of give.districts) ownership[i] = counterparty;
  for (const i of receive.districts) ownership[i] = proposer;
  const players = state.players.map((p) => {
    if (p.id === proposer) return { ...p, cash: p.cash - give.cash + receive.cash };
    if (p.id === counterparty) return { ...p, cash: p.cash - receive.cash + give.cash };
    return p;
  });
  return { ...state, ownership, players };
}

/** Change in `who`'s expected final net worth if this trade (proposer-relative give/receive) resolves. */
export function tradeGainFor(state: GameState, who: PlayerId, proposer: PlayerId, counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): number {
  return expectedFinalWorth(afterTrade(state, proposer, counterparty, give, receive), who) - expectedFinalWorth(state, who);
}

/** What owning `tileIndex` (at no cost) is worth to `me`: its net-worth value plus the income change, completion bonus included. */
export function acquisitionWorth(state: GameState, me: PlayerId, tileIndex: TileIndex): number {
  const after = { ...state, ownership: { ...state.ownership, [tileIndex]: me } };
  return expectedFinalWorth(after, me) - expectedFinalWorth(state, me);
}

/**
 * S27e: the City Pulse telegraph's share of a district's worth to `me` — acquisitionWorth under the horizon model
 * as `state` stands, minus the same with the announced next event withheld. Positive for a district in the network
 * announced to boost, negative for the one announced to be suppressed, 0 when nothing is announced. Always priced
 * with the 'horizon' model, whatever the process-wide pulse valuation.
 */
export function telegraphPremium(state: GameState, me: PlayerId, tileIndex: TileIndex): number {
  const next = state.cityPulse?.next ?? null;
  if (next === null) return 0;
  const before = pulseValuation;
  pulseValuation = 'horizon';
  try {
    const blind = { ...state, cityPulse: { active: state.cityPulse.active, next: null } };
    return acquisitionWorth(state, me, tileIndex) - acquisitionWorth(blind, me, tileIndex);
  } finally {
    pulseValuation = before;
  }
}

/** Networks `me` would newly own complete after gaining `gained` and giving up `given` (the engine's own rule). */
export function networksCompletedBy(state: Pick<GameState, 'board' | 'ownership' | 'pledged'>, me: PlayerId, gained: readonly TileIndex[], given: readonly TileIndex[] = []): NetworkId[] {
  const ownership = { ...state.ownership };
  for (const i of given) delete ownership[i];
  for (const i of gained) ownership[i] = me;
  const touched = new Set<NetworkId>();
  for (const i of gained) {
    const t = state.board[i];
    if (t && t.kind === 'district') touched.add(t.network);
  }
  return [...touched].filter((n) => ownsFullNetwork({ ownership, pledged: state.pledged }, me, n) && !ownsFullNetwork(state, me, n));
}

/**
 * LIQUIDITY FLOOR: the cash `me` should keep after any optional spend. engine-v2 caps a landing payment at 25% of
 * the payer's cash (`PAYMENT_CAP_MULTIPLIER`) and turns the rest into an obligation, during which the only legal
 * moves are forced rescues (liquidate development, pledge, emergency credit) — each one destroys value. Holding
 * 4× the biggest rent an opponent can currently charge keeps the worst single landing inside the cap. Clamped to
 * [LIQUIDITY_FLOOR_MIN, LIQUIDITY_FLOOR_MAX] so it never freezes the bot early nor demands a fortune late.
 */
export const LIQUIDITY_FLOOR_MIN = 150;
export const LIQUIDITY_FLOOR_MAX = 450;
export function liquidityFloor(state: GameState, me: PlayerId, max: number = LIQUIDITY_FLOOR_MAX): number {
  let maxRent = 0;
  for (const tile of state.board) {
    if (tile.kind !== 'district') continue;
    const owner = state.ownership[tile.index];
    if (owner === undefined || owner === me || state.pledged[tile.index]) continue;
    maxRent = Math.max(maxRent, incomeFor(state, tile.index));
  }
  return Math.min(max, Math.max(LIQUIDITY_FLOOR_MIN, 4 * maxRent));
}

/** One-step lookahead: `me`'s expected final net worth after a legal command, or null if the engine refuses it. */
export function worthAfter(state: GameState, me: PlayerId, command: Command): { readonly worth: number; readonly cash: number } | null {
  const r = applyCommand(state, command);
  if (!r.ok) return null;
  return { worth: expectedFinalWorth(r.state, me), cash: r.state.players.find((p) => p.id === me)?.cash ?? 0 };
}

/** A stable key for a proposal: counterparty + both sides (districts and cash). */
export function offerKey(counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): string {
  return `${counterparty}|${give.districts.join('+')}:${give.cash}|${receive.districts.join('+')}:${receive.cash}`;
}

/**
 * NO REPEATED OFFERS: every proposal `me` made that its counterparty explicitly DECLINED this match, read from the
 * bot's own public event log (TRADE_PROPOSED by `me`, then TRADE_CANCELLED for that trade id by the counterparty).
 * Derived from the log rather than held in bot memory, so it is the same in the simulator and in a live room, and
 * survives a bot being re-created. An offer that merely expired or that `me` withdrew is not a decline.
 */
export function declinedOffers(state: Pick<GameState, 'eventLog'>, me: PlayerId): ReadonlySet<string> {
  const mine = new Map<number, { readonly counterparty: PlayerId; readonly key: string }>();
  const declined = new Set<string>();
  for (const e of state.eventLog) {
    if (e.type === 'TRADE_PROPOSED' && e.proposer === me) mine.set(e.tradeId, { counterparty: e.counterparty, key: offerKey(e.counterparty, e.give, e.receive) });
    else if (e.type === 'TRADE_CANCELLED') {
      const p = mine.get(e.tradeId);
      if (p && e.cancelledBy === p.counterparty) declined.add(p.key);
    }
  }
  return declined;
}

// ---------------------------------------------------------------------------
// S16 — negotiation: escalate instead of abandoning, never repeat, model humans more strictly.
// ---------------------------------------------------------------------------

/**
 * S16 ESCALATION CAP: after a first offer to a player for a district, at most this many follow-ups — each strictly
 * better for that player — per (counterparty, district) per match. So a player sees at most 3 offers for any one
 * district from any one bot in a match.
 */
export const MAX_ESCALATIONS = 2;

/** What a human can see a district is worth: its list price plus the development invested in it (no projected income). */
export function visibleDistrictValue(state: GameState, tileIndex: TileIndex): number {
  const tile = state.board[tileIndex];
  if (!tile || tile.kind !== 'district') return 0;
  return tile.price + (state.developmentSpend[tileIndex] ?? 0);
}

/** How good an offer's terms are FOR THE COUNTERPARTY, in visible value: what they receive (the proposer's `give`) minus what they hand over (`receive`). */
export function termsForCounterparty(state: GameState, give: TradeOffer, receive: TradeOffer): number {
  const side = (o: TradeOffer): number => o.cash + o.districts.reduce((sum, d) => sum + visibleDistrictValue(state, d), 0);
  return side(give) - side(receive);
}

/** Offers for "the same district" from the same counterparty: the district asked for, or — for a sale — the district offered. */
export function offerGroupKey(counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): string {
  return receive.districts.length > 0 ? `${counterparty}|want:${[...receive.districts].sort((a, b) => a - b).join('+')}` : `${counterparty}|sell:${[...give.districts].sort((a, b) => a - b).join('+')}`;
}

export interface ProposalHistory {
  /** Every offer `me` has sent this match (offerKey), whatever became of it — none is ever sent twice. */
  readonly sent: ReadonlySet<string>;
  /** Per offerGroupKey: how many offers that were NOT accepted (declined, expired or replaced), and the best terms among them for the counterparty. */
  readonly groups: ReadonlyMap<string, { readonly count: number; readonly bestTerms: number }>;
  /** `me` has an offer still waiting for an answer (the same lifecycle the client derives — S13c). */
  readonly pending: boolean;
}

/**
 * S16: `me`'s own proposals this match, read from its public event log. An offer is closed by TRADE_RESOLVED
 * (accepted) or TRADE_CANCELLED (declined, withdrawn or replaced) for its trade id, by the proposer's second
 * TURN_ENDED after it (the engine's silent expiry), or by MATCH_ENDED.
 */
export function proposalHistory(state: GameState, me: PlayerId): ProposalHistory {
  type Entry = { readonly key: string; readonly group: string; readonly give: TradeOffer; readonly receive: TradeOffer; status: 'pending' | 'accepted' | 'closed'; turnEnds: number };
  const byId = new Map<number, Entry>();
  const sent = new Set<string>();
  for (const e of state.eventLog) {
    if (e.type === 'TRADE_PROPOSED' && e.proposer === me) {
      const entry: Entry = { key: offerKey(e.counterparty, e.give, e.receive), group: offerGroupKey(e.counterparty, e.give, e.receive), give: e.give, receive: e.receive, status: 'pending', turnEnds: 0 };
      byId.set(e.tradeId, entry);
      sent.add(entry.key);
    } else if (e.type === 'TRADE_RESOLVED' || e.type === 'TRADE_CANCELLED') {
      const entry = byId.get(e.tradeId);
      if (entry && entry.status === 'pending') entry.status = e.type === 'TRADE_RESOLVED' ? 'accepted' : 'closed';
    } else if (e.type === 'TURN_ENDED' && e.player === me) {
      for (const entry of byId.values()) if (entry.status === 'pending' && ++entry.turnEnds >= 2) entry.status = 'closed';
    } else if (e.type === 'MATCH_ENDED') {
      for (const entry of byId.values()) if (entry.status === 'pending') entry.status = 'closed';
    }
  }
  const groups = new Map<string, { count: number; bestTerms: number }>();
  let pending = false;
  for (const entry of byId.values()) {
    if (entry.status === 'pending') pending = true;
    if (entry.status === 'accepted') continue;
    const g = groups.get(entry.group) ?? { count: 0, bestTerms: -Infinity };
    g.count++;
    g.bestTerms = Math.max(g.bestTerms, termsForCounterparty(state, entry.give, entry.receive));
    groups.set(entry.group, g);
  }
  return { sent, groups, pending };
}

/**
 * S16 HUMAN THRESHOLD (an assumption about people, not a rule): a human judges a trade by what they can SEE — list
 * price, the development invested, and cash — not by projected income or partial-network credit, and wants
 * VISIBLY more than they give: at least HUMAN_PREMIUM (20%) more. Two exceptions, both from what a player can see:
 * a trade that completes one of their networks is acceptable at roughly even value (within EVEN_TRADE_TOLERANCE), and
 * a trade that breaks one of their pairs or completed networks is never acceptable.
 */
export const HUMAN_PREMIUM = 0.2;

export function acceptsTradeAsHuman(state: GameState, human: PlayerId, give: TradeOffer, receive: TradeOffer): boolean {
  if (worsensPositionFor(state, human, give, receive)) return false;
  const giving = give.cash + give.districts.reduce((sum, d) => sum + visibleDistrictValue(state, d), 0);
  const receiving = receive.cash + receive.districts.reduce((sum, d) => sum + visibleDistrictValue(state, d), 0);
  if (networksCompletedBy(state, human, receive.districts, give.districts).length > 0) return receiving >= giving * (1 - EVEN_TRADE_TOLERANCE);
  return receiving >= giving * (1 + HUMAN_PREMIUM);
}
