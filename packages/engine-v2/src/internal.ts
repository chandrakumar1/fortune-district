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
  PULSE_BOOST,
  PULSE_SUPPRESS,
  UNIT_FRACTION,
} from './constants.ts';
import type { DevelopmentLevel, Fraction } from './constants.ts';
import { fraction } from './money.ts';
import type { Board, CityPulseState, Command, Credits, DistrictTile, GameEvent, GameState, NetworkId, PendingTrade, Phase, PlayerId, RngState, TileIndex } from './types.ts';

// ---------------------------------------------------------------------------
// Draft (mutable working copy)
// ---------------------------------------------------------------------------

export interface MutablePlayer {
  id: PlayerId;
  seat: number;
  displayName: string;
  cash: Credits;
  position: TileIndex;
  /** See types.ts's PlayerState.debt. */
  debt: Credits;
  /** See types.ts's PlayerState.emergencyCreditUsedThisMatch. */
  emergencyCreditUsedThisMatch: boolean;
}

export interface Draft {
  matchId: string;
  config: GameState['config'];
  rng: RngState;
  /** Restored founding pillar (product decision, v0.2 restoration pass) — see types.ts's GameState.round. */
  round: number;
  turnInRound: number;
  phase: Phase;
  board: Board;
  players: MutablePlayer[];
  ownership: Record<TileIndex, PlayerId>;
  development: Record<TileIndex, DevelopmentLevel>;
  developmentSpend: Record<TileIndex, Credits>;
  /** PROPOSED/TEMPORARY foundational state (Phase C1) — see types.ts's GameState.pledged. */
  pledged: Record<TileIndex, boolean>;
  /** §25.7, Phase C8 — see types.ts's GameState.pendingTrades. */
  pendingTrades: Record<PlayerId, PendingTrade>;
  /** S27b — see types.ts's GameState.cityPulse (immutable values; replaced wholesale). */
  cityPulse: CityPulseState;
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
    round: state.round,
    turnInRound: state.turnInRound,
    phase: state.phase,
    board: state.board,
    players: state.players.map((p) => ({ ...p })),
    ownership: { ...state.ownership },
    development: { ...state.development },
    developmentSpend: { ...state.developmentSpend },
    pledged: { ...state.pledged },
    pendingTrades: { ...state.pendingTrades },
    cityPulse: state.cityPulse,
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
    round: d.round,
    turnInRound: d.turnInRound,
    phase: d.phase,
    board: d.board,
    players: d.players,
    ownership: d.ownership,
    development: d.development,
    developmentSpend: d.developmentSpend,
    pledged: d.pledged,
    pendingTrades: d.pendingTrades,
    cityPulse: d.cityPulse,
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
 * S27b — the City Pulse `EventModifier` for a district in `network` (head of §25, LOCKED): ×3/2 if the active event
 * boosts it, ×3/5 if it suppresses it, else 1. No active event (before round 4, or no City Pulse state at all) → 1.
 */
export function pulseModifierFor(cityPulse: CityPulseState | undefined, network: NetworkId): Fraction {
  const active = cityPulse?.active ?? null;
  if (active?.boosted === network) return PULSE_BOOST;
  if (active?.suppressed === network) return PULSE_SUPPRESS;
  return UNIT_FRACTION;
}

/**
 * §25.3: floor( BaseIncome × DevelopmentMultiplier × NetworkBonusMultiplier ×
 * EventModifier ). S27b: EventModifier is City Pulse's (`pulseModifierFor`), joining the one round-down at the end.
 * No cap here — `resolveLanding` (turn.ts) applies the 25% payment cap to this amount, then the rescue sequence, so
 * City Pulse lands BEFORE both (head of §25, point 8). `cityPulse` is optional so partial-state callers still work
 * (absent → no event). A pledged district earns 0 whatever the event (point 10).
 *
 * §25.6 (Phase C1 extension): a pledged district produces no income at all,
 * regardless of development or network status.
 */
export function incomeFor(s: Pick<GameState, 'board' | 'ownership' | 'development' | 'pledged'> & { readonly cityPulse?: CityPulseState }, tileIndex: TileIndex): Credits {
  const tile = districtAt(s.board, tileIndex);
  const owner = s.ownership[tileIndex];
  if (owner === undefined) return 0;
  if (s.pledged[tileIndex]) return 0;
  const level = s.development[tileIndex] ?? 0;
  const dev = DEVELOPMENT_INCOME_MULTIPLIER[level];
  const net = ownsFullNetwork(s, owner, tile.network) ? NETWORK_BONUS_MULTIPLIER : UNIT_FRACTION;
  const event = pulseModifierFor(s.cityPulse, tile.network); // S27b: City Pulse's EventModifier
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
// Financial rescue sequence (§25.6) — restored founding pillars (product
// decision, v0.2 restoration pass): no terminal "player is out" step.
// Shared by turn.ts (where an obligation opens) and engine.ts (each
// voluntary rescue-step command), so there is exactly one definition of
// "what rescue options remain" and "what happens once none do."
// ---------------------------------------------------------------------------

/**
 * Every currently-legal LIQUIDATE_DEVELOPMENT / PLEDGE_DISTRICT command for
 * `payer` — the same district scan `legalCommands` needs for its strict
 * rescue-order listing (§25.6: liquidate → pledge → credit → persistent
 * debt), and that DRAW_EMERGENCY_CREDIT's own validation needs to confirm
 * both are genuinely exhausted before credit is offered. Takes a
 * Draft-or-GameState-shaped pick so callers can use it both before building
 * a Draft (engine.ts's pre-mutation checks) and after mutating one
 * (closeOrContinueObligation below, re-checking post-mutation) without a cast.
 */
export function rescueDistrictOptions(
  state: Pick<GameState, 'board' | 'ownership' | 'development' | 'pledged'>,
  payer: PlayerId,
): { liquidations: Extract<Command, { type: 'LIQUIDATE_DEVELOPMENT' }>[]; pledges: Extract<Command, { type: 'PLEDGE_DISTRICT' }>[] } {
  const liquidations: Extract<Command, { type: 'LIQUIDATE_DEVELOPMENT' }>[] = [];
  const pledges: Extract<Command, { type: 'PLEDGE_DISTRICT' }>[] = [];
  for (const tile of state.board) {
    if (tile.kind !== 'district' || state.ownership[tile.index] !== payer) continue;
    const level = (state.development[tile.index] ?? 0) as DevelopmentLevel;
    if (level > 0) liquidations.push({ type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: tile.index });
    if (!state.pledged[tile.index]) pledges.push({ type: 'PLEDGE_DISTRICT', by: payer, tileIndex: tile.index });
  }
  return { liquidations, pledges };
}

/**
 * Refunds `refund` ₡ to the payer's cash, then immediately re-applies as
 * much of it as possible toward the outstanding obligation — mirrors §25.6
 * step 1 ("cash") being re-checked after every rescue step, whichever step
 * produced the refund. Any amount beyond what's still owed stays as the
 * payer's ordinary free cash. Shared by LIQUIDATE_DEVELOPMENT and
 * PLEDGE_DISTRICT (which is itself made of a variable number of these
 * steps: zero or more auto-liquidations, then the pledge proceeds).
 */
export function applyRescueCash(payerMut: MutablePlayer, owedToMut: MutablePlayer, refund: Credits, amountRemaining: Credits): { applied: Credits; remaining: Credits } {
  payerMut.cash += refund;
  const applied = Math.min(payerMut.cash, amountRemaining);
  payerMut.cash -= applied;
  owedToMut.cash += applied;
  return { applied, remaining: amountRemaining - applied };
}

/**
 * The one place an obligation's phase is decided, every time it might
 * change: right when it opens (turn.ts's `resolveLanding`) and after every
 * voluntary rescue-step command (engine.ts's `obligationCommand` /
 * `pledgeCommand` / `emergencyCreditCommand`). Restored founding pillars
 * (product decision, v0.2 restoration pass): there is no mandatory terminal
 * step. Three outcomes, checked in order:
 *
 * 1. `amountRemaining <= 0` — fully covered by cash/rescue proceeds; emits
 *    `OBLIGATION_SETTLED` (unchanged from the prior v0.2 slice).
 * 2. A rescue option still exists (a legal liquidation/pledge, or emergency
 *    credit not yet used this match) — the phase stays `'obligation'`,
 *    waiting for the payer's choice, exactly as before.
 * 3. No rescue option remains — the shortfall becomes persistent
 *    `PlayerState.debt` automatically, `DEBT_RECORDED` is emitted, and the
 *    obligation closes. Never a player command, never an elimination path:
 *    there is nothing left to decide once every voluntary option is gone.
 *
 * Either way the obligation always resolves atomically, in the same
 * applyCommand call that triggered this check — never left open across a
 * command boundary with nothing legal to do about it.
 */
export function closeOrContinueObligation(d: Draft, payer: PlayerId, owedTo: PlayerId, originTileIndex: TileIndex, amountRemaining: Credits, emergencyCreditUsed: boolean): void {
  if (amountRemaining <= 0) {
    emit(d, { type: 'OBLIGATION_SETTLED', payer, owedTo, tileIndex: originTileIndex });
    d.phase = { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } };
    return;
  }

  const { liquidations, pledges } = rescueDistrictOptions(d, payer);
  if (liquidations.length > 0 || pledges.length > 0 || !emergencyCreditUsed) {
    d.phase = { kind: 'obligation', payer, owedTo, tileIndex: originTileIndex, amountRemaining, emergencyCreditUsed };
    return;
  }

  recordShortfallAsDebt(d, payer, owedTo, originTileIndex, amountRemaining);
}

/**
 * Outcome 3 of `closeOrContinueObligation` (above): the unpaid remainder becomes persistent `PlayerState.debt`,
 * `DEBT_RECORDED` and `OBLIGATION_SETTLED` are emitted, and play continues at the payer's own action step. No
 * liquidation, pledge, credit, purchase or trade — the shortfall is simply left unpaid. Also the whole effect of
 * the host-only `LAPSE_OBLIGATION` command (engine.ts), which the server submits when an ABSENT payer's obligation
 * window expires (S9b; the locked Timeout Policy covers the four rescue steps only, not leaving a shortfall unpaid).
 */
export function recordShortfallAsDebt(d: Draft, payer: PlayerId, owedTo: PlayerId, originTileIndex: TileIndex, amountRemaining: Credits): void {
  const payerMut = playerOf(d, payer);
  payerMut.debt += amountRemaining;
  emit(d, { type: 'DEBT_RECORDED', player: payer, owedTo, tileIndex: originTileIndex, amount: amountRemaining });
  emit(d, { type: 'OBLIGATION_SETTLED', payer, owedTo, tileIndex: originTileIndex });
  d.phase = { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } };
}

// ---------------------------------------------------------------------------
// Auctions (§25.8, §11, Phase C7)
// ---------------------------------------------------------------------------

/**
 * ₡ opening bid of an ascending auction: 75% of the district's FIXED tier
 * price (§25.8, S18b — it was half, under the superseded sealed-bid rule).
 * Uses AUCTION_MIN_BID_MULTIPLIER — the one place that constant is read.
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
