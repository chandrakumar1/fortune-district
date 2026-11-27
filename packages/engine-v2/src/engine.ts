/**
 * Public engine API: createInitialState, applyCommand, legalCommands,
 * whoseDecision, hashState.
 *
 * Pure and deterministic. Command validation lives here; rule effects live
 * in turn.ts / internal.ts. Scope: docs/GAME_DESIGN_V0.2.md §25.0–§25.5 only
 * — see README.md for exactly what is and is not implemented.
 */

import { closeAuction, highestBid, nextMinimumBid, openAuction, passBid, submitBid } from './auction.ts';
import { BOARD } from './board.ts';
import { cancelTrade, proposeTrade, resolveTrade, validateTradeOffer } from './trade.ts';
import { DEVELOPMENTS_PER_TURN, EMERGENCY_CREDIT_MAX_DRAWN, MAX_PLAYERS, MIN_PLAYERS, STARTING_CASH } from './constants.ts';
import type { DevelopmentLevel } from './constants.ts';
import {
  applyRescueCash,
  canDevelop,
  closeOrContinueObligation,
  developmentCostFor,
  districtAt,
  emergencyCreditDebtFor,
  emit,
  fromDraft,
  liquidationRefundFor,
  pledgeRecoveryCostFor,
  pledgeValueFor,
  playerOf,
  recordShortfallAsDebt,
  rescueDistrictOptions,
  toDraft,
} from './internal.ts';
import type { Draft } from './internal.ts';
import { createRng, shuffle } from './rng.ts';
import { endTurn, moveAndResolve, startTurn } from './turn.ts';
import type { Actor, ApplyResult, Command, GameState, MatchConfig, RuleViolationCode, TileIndex } from './types.ts';

// ---------------------------------------------------------------------------
// createInitialState
// ---------------------------------------------------------------------------

export function createInitialState(config: MatchConfig): GameState {
  // PROPOSED/TEMPORARY foundational state (Phase C1): every district starts unpledged.
  const pledged: Record<TileIndex, boolean> = {};
  for (const tile of BOARD) if (tile.kind === 'district') pledged[tile.index] = false;

  return {
    matchId: config.matchId,
    config,
    rng: createRng(config.seed),
    round: 1, // Restored founding pillar (product decision, v0.2 restoration pass) — see types.ts's GameState.round.
    turnInRound: 0,
    phase: { kind: 'lobby' },
    board: BOARD,
    players: config.players.map((p, i) => ({
      id: p.id,
      seat: i,
      displayName: p.displayName,
      cash: STARTING_CASH,
      position: 0,
      debt: 0,
      emergencyCreditUsedThisMatch: false,
    })),
    ownership: {},
    development: {},
    developmentSpend: {},
    pledged,
    pendingTrades: {},
    cityPulse: { active: null, next: null }, // S27b: nothing until the round-4 event is telegraphed at the start of round 3
    eventLog: [],
    nextSeq: 0,
  };
}

// ---------------------------------------------------------------------------
// applyCommand
// ---------------------------------------------------------------------------

function fail(code: RuleViolationCode, message: string, command: Command): ApplyResult {
  return { ok: false, error: { code, message, command } };
}

function ok(d: Draft): ApplyResult {
  return { ok: true, state: fromDraft(d), events: d.newEvents };
}

export function applyCommand(state: GameState, command: Command): ApplyResult {
  switch (command.type) {
    case 'START_MATCH':
      return startMatch(state, command);
    case 'ADVANCE':
    case 'BUY_DISTRICT':
    case 'DECLINE_DISTRICT':
    case 'DEVELOP_DISTRICT':
    case 'RECOVER_PLEDGE':
    case 'END_TURN':
      return turnCommand(state, command);
    case 'LIQUIDATE_DEVELOPMENT':
      return obligationCommand(state, command);
    case 'PLEDGE_DISTRICT':
      return pledgeCommand(state, command);
    case 'DRAW_EMERGENCY_CREDIT':
      return emergencyCreditCommand(state, command);
    case 'LAPSE_OBLIGATION':
      return lapseObligationCommand(state, command);
    case 'SUBMIT_BID':
    case 'PASS_BID':
      return auctionCommand(state, command);
    case 'CLOSE_AUCTION':
      return closeAuctionCommand(state, command);
    case 'PROPOSE_TRADE':
    case 'ACCEPT_TRADE':
    case 'CANCEL_TRADE':
      return tradeCommand(state, command);
    default:
      return fail('UNKNOWN_COMMAND', `Unknown command ${(command as { type: string }).type}.`, command);
  }
}

function startMatch(state: GameState, command: Command): ApplyResult {
  if (command.by !== 'host') return fail('NOT_YOUR_TURN', 'Only the host may start the match.', command);
  if (state.phase.kind !== 'lobby') return fail('MATCH_ALREADY_STARTED', 'The match has already started.', command);
  const n = state.players.length;
  if (n < MIN_PLAYERS || n > MAX_PLAYERS) {
    return fail('INVALID_PLAYER_COUNT', `Fortune District needs ${MIN_PLAYERS}–${MAX_PLAYERS} players, got ${n}.`, command);
  }
  const d = toDraft(state);
  const r = shuffle(d.rng, d.players);
  d.rng = r.rng;
  d.players = r.value.map((p, seat) => ({ ...p, seat }));
  emit(d, { type: 'MATCH_STARTED', seatOrder: d.players.map((p) => p.id) });
  startTurn(d, d.players[0]!.id);
  return ok(d);
}

function turnCommand(state: GameState, command: Command): ApplyResult {
  if (state.phase.kind !== 'turn') return fail('WRONG_PHASE', `Command ${command.type} is not valid outside a turn.`, command);
  const active = state.phase.activePlayer;
  if (command.by !== active) return fail('NOT_YOUR_TURN', `It is ${active}'s turn.`, command);
  const step = state.phase.step;

  switch (command.type) {
    case 'ADVANCE': {
      if (step.kind !== 'roll') return fail('WRONG_PHASE', 'Dice have already been used this turn.', command);
      const d = toDraft(state);
      moveAndResolve(d, active, step.dice);
      return ok(d);
    }

    case 'BUY_DISTRICT': {
      if (step.kind !== 'buy_or_decline' || step.tileIndex !== command.tileIndex) {
        return fail('DISTRICT_NOT_AVAILABLE', 'No purchase is pending for that tile.', command);
      }
      const tile = districtAt(state.board, command.tileIndex);
      const player = state.players.find((p) => p.id === active);
      if (!player || player.cash < tile.price) return fail('INSUFFICIENT_FUNDS', `Need ₡${tile.price}.`, command);
      const d = toDraft(state);
      playerOf(d, active).cash -= tile.price;
      d.ownership[tile.index] = active;
      d.development[tile.index] = 0;
      emit(d, { type: 'DISTRICT_PURCHASED', player: active, tileIndex: tile.index, price: tile.price });
      d.phase = { kind: 'turn', activePlayer: active, step: { kind: 'actions', developmentsThisTurn: 0 } };
      return ok(d);
    }

    case 'DECLINE_DISTRICT': {
      if (step.kind !== 'buy_or_decline' || step.tileIndex !== command.tileIndex) {
        return fail('DISTRICT_NOT_AVAILABLE', 'No purchase is pending for that tile.', command);
      }
      const d = toDraft(state);
      emit(d, { type: 'DISTRICT_DECLINED', player: active, tileIndex: command.tileIndex });
      // §25.2/§25.8, Phase C10: decline (explicit, or unaffordable — both
      // funnel through this one command) sends the district to an
      // IMMEDIATE ascending auction (S18b), reusing the exact same mechanism
      // bankruptcy's release already uses. Unlike bankruptcy, the
      // declining player's own turn is still open — it resumes directly at
      // 'actions' once the auction resolves, with no new roll and no new
      // turn (see AuctionReturn in types.ts, closeAuction in auction.ts).
      openAuction(d, command.tileIndex, [], { kind: 'resumeActions', player: active, developmentsThisTurn: 0 });
      return ok(d);
    }

    case 'DEVELOP_DISTRICT': {
      if (step.kind !== 'actions') return fail('WRONG_PHASE', 'Development is only allowed after moving.', command);
      if (step.developmentsThisTurn >= DEVELOPMENTS_PER_TURN) {
        return fail('DEVELOPMENT_NOT_ALLOWED', `Only ${DEVELOPMENTS_PER_TURN} development action(s) per turn.`, command);
      }
      if (state.ownership[command.tileIndex] !== active) return fail('DEVELOPMENT_NOT_ALLOWED', 'You can only develop a district you own.', command);
      const level = (state.development[command.tileIndex] ?? 0) as DevelopmentLevel;
      if (!canDevelop(level)) return fail('DEVELOPMENT_NOT_ALLOWED', 'Already at maximum development.', command);
      const cost = developmentCostFor(level);
      const player = state.players.find((p) => p.id === active);
      if (!player || player.cash < cost) return fail('INSUFFICIENT_FUNDS', `Need ₡${cost}.`, command);
      const d = toDraft(state);
      playerOf(d, active).cash -= cost;
      const newLevel = (level + 1) as DevelopmentLevel;
      d.development[command.tileIndex] = newLevel;
      d.developmentSpend[command.tileIndex] = (d.developmentSpend[command.tileIndex] ?? 0) + cost;
      emit(d, { type: 'DISTRICT_DEVELOPED', player: active, tileIndex: command.tileIndex, level: newLevel, cost });
      d.phase = { kind: 'turn', activePlayer: active, step: { ...step, developmentsThisTurn: step.developmentsThisTurn + 1 } };
      return ok(d);
    }

    case 'RECOVER_PLEDGE': {
      if (step.kind !== 'actions') return fail('WRONG_PHASE', 'Recovering a pledge is only allowed after moving.', command);
      if (state.ownership[command.tileIndex] !== active) return fail('RECOVERY_NOT_ALLOWED', 'You can only recover a district you own.', command);
      if (!state.pledged[command.tileIndex]) return fail('RECOVERY_NOT_ALLOWED', 'This district is not pledged.', command);
      const tile = districtAt(state.board, command.tileIndex);
      const cost = pledgeRecoveryCostFor(tile.price);
      const player = state.players.find((p) => p.id === active);
      if (!player || player.cash < cost) return fail('INSUFFICIENT_FUNDS', `Need ₡${cost}.`, command);
      const d = toDraft(state);
      playerOf(d, active).cash -= cost;
      d.pledged[command.tileIndex] = false;
      emit(d, { type: 'PLEDGE_RECOVERED', player: active, tileIndex: command.tileIndex, cost });
      return ok(d);
    }

    case 'END_TURN': {
      if (step.kind !== 'actions') return fail('WRONG_PHASE', 'Resolve the pending decision before ending the turn.', command);
      const d = toDraft(state);
      endTurn(d, active);
      return ok(d);
    }

    default:
      return fail('UNKNOWN_COMMAND', `Unexpected ${command.type}.`, command);
  }
}

/**
 * §25.6 step 2, Phase C2. Removes exactly one development level from a
 * district the payer owns and runs its refund through applyRescueCash. Does
 * not touch `step.developmentsThisTurn` — this phase has no `TurnStep` at
 * all, so it structurally cannot count against DEVELOPMENTS_PER_TURN.
 */
function obligationCommand(state: GameState, command: Extract<Command, { type: 'LIQUIDATE_DEVELOPMENT' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining, emergencyCreditUsed } = state.phase;
  if (command.by !== payer) return fail('NOT_YOUR_TURN', `Only ${payer} may resolve this obligation.`, command);
  if (state.ownership[command.tileIndex] !== payer) {
    return fail('LIQUIDATION_NOT_ALLOWED', 'You can only liquidate development on a district you own.', command);
  }
  const level = (state.development[command.tileIndex] ?? 0) as DevelopmentLevel;
  if (level === 0) return fail('LIQUIDATION_NOT_ALLOWED', 'Nothing to liquidate — already at Level 0.', command);

  const newLevel = (level - 1) as Exclude<DevelopmentLevel, 3>;
  const originalCost = developmentCostFor(newLevel); // the ₡ originally spent reaching `level`
  const refund = liquidationRefundFor(newLevel);

  const d = toDraft(state);
  d.development[command.tileIndex] = newLevel;
  d.developmentSpend[command.tileIndex] = Math.max(0, (d.developmentSpend[command.tileIndex] ?? 0) - originalCost);

  const { applied, remaining: stillOwed } = applyRescueCash(playerOf(d, payer), playerOf(d, owedTo), refund, amountRemaining);
  emit(d, { type: 'DEVELOPMENT_LIQUIDATED', player: payer, tileIndex: command.tileIndex, level: newLevel, refund, appliedToObligation: applied });

  closeOrContinueObligation(d, payer, owedTo, originTileIndex, stillOwed, emergencyCreditUsed);
  return ok(d);
}

/**
 * §25.6 step 3, Phase C3. Pledges a district the payer owns for ~50% of its
 * fixed tier price. If it still holds development, that development is
 * auto-liquidated first — one level at a time, at the same rate as
 * LIQUIDATE_DEVELOPMENT, each step's refund immediately run through
 * applyRescueCash — so no district is ever pledged while still developed
 * (§25.6). The pledge proceeds themselves then go through the same
 * cash-then-obligation step. Like LIQUIDATE_DEVELOPMENT, this never touches
 * `step.developmentsThisTurn` — there is no `TurnStep` in this phase.
 *
 * Rescue-order enforcement (hardening pass, §25.6: cash → liquidate →
 * pledge → credit → persistent debt, restored founding pillars): rejected while the payer has a legal
 * LIQUIDATE_DEVELOPMENT option on some district OTHER than this pledge's own
 * target. The target's own development is deliberately excluded from that
 * check — pledging a still-developed district auto-liquidates it right here
 * in the same action (see the loop below), which is exactly what §25.6
 * describes ("pledging a district that still holds development
 * auto-liquidates that development first"), not a way to dodge the order.
 * This mirrors legalCommands' priority (liquidate before pledge) at the
 * handler level too, so a client can't bypass the intended sequence by
 * issuing PLEDGE_DISTRICT directly instead of what legalCommands offered.
 */
function pledgeCommand(state: GameState, command: Extract<Command, { type: 'PLEDGE_DISTRICT' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining: initialAmountRemaining, emergencyCreditUsed } = state.phase;
  if (command.by !== payer) return fail('NOT_YOUR_TURN', `Only ${payer} may resolve this obligation.`, command);
  const tile = state.board[command.tileIndex];
  if (!tile || tile.kind !== 'district') return fail('PLEDGE_NOT_ALLOWED', 'Only a district may be pledged.', command);
  if (state.ownership[command.tileIndex] !== payer) return fail('PLEDGE_NOT_ALLOWED', 'You can only pledge a district you own.', command);
  if (state.pledged[command.tileIndex]) return fail('PLEDGE_NOT_ALLOWED', 'This district is already pledged.', command);
  const { liquidations } = rescueDistrictOptions(state, payer);
  if (liquidations.some((c) => c.tileIndex !== command.tileIndex)) {
    return fail('PLEDGE_NOT_ALLOWED', 'Liquidate development on your other districts before pledging while a liquidation option remains.', command);
  }

  const d = toDraft(state);
  const payerMut = playerOf(d, payer);
  const owedToMut = playerOf(d, owedTo);
  let amountRemaining = initialAmountRemaining;

  let level = (d.development[command.tileIndex] ?? 0) as DevelopmentLevel;
  while (level > 0) {
    const newLevel = (level - 1) as Exclude<DevelopmentLevel, 3>;
    const originalCost = developmentCostFor(newLevel);
    const refund = liquidationRefundFor(newLevel);
    d.development[command.tileIndex] = newLevel;
    d.developmentSpend[command.tileIndex] = Math.max(0, (d.developmentSpend[command.tileIndex] ?? 0) - originalCost);
    const step = applyRescueCash(payerMut, owedToMut, refund, amountRemaining);
    amountRemaining = step.remaining;
    emit(d, { type: 'DEVELOPMENT_LIQUIDATED', player: payer, tileIndex: command.tileIndex, level: newLevel, refund, appliedToObligation: step.applied });
    level = newLevel;
  }

  d.pledged[command.tileIndex] = true;
  const pledgeValue = pledgeValueFor(tile.price);
  const pledgeStep = applyRescueCash(payerMut, owedToMut, pledgeValue, amountRemaining);
  amountRemaining = pledgeStep.remaining;
  emit(d, { type: 'DISTRICT_PLEDGED', player: payer, tileIndex: command.tileIndex, pledgeValue, appliedToObligation: pledgeStep.applied });

  closeOrContinueObligation(d, payer, owedTo, originTileIndex, amountRemaining, emergencyCreditUsed);
  return ok(d);
}

/**
 * §25.6 step 4, Phase C5/C13. The final VOLUNTARY rescue option (restored
 * founding pillars, product decision, v0.2 restoration pass — see
 * `closeOrContinueObligation` in internal.ts for what happens once this,
 * too, is unavailable). Only legal once the payer has genuinely exhausted
 * LIQUIDATE_DEVELOPMENT and PLEDGE_DISTRICT (rescueDistrictOptions both
 * empty) and `phase.
 * emergencyCreditUsed` is still `false`. That phase-local flag is set
 * `true` for the rest of THIS crisis the moment a draw succeeds (below),
 * but it can also already be `true` from the very start of a crisis: a
 * newly-opened obligation seeds it from `PlayerState.
 * emergencyCreditUsedThisMatch` (turn.ts's `resolveLanding`), so a player
 * who drew credit earlier in the match starts every later crisis with it
 * unavailable too — emergency credit is usable at most once per match, not
 * once per crisis (resolves OQ-25). Draws exactly `min(EMERGENCY_CREDIT_
 * MAX_DRAWN, amountRemaining)` — never more than the facility's cap, never
 * more than what's actually owed, so (unlike liquidation/pledge) this can
 * never overshoot the obligation. Debt is 110% of whatever was actually
 * drawn (emergencyCreditDebtFor), not a flat 550 — a partial draw owes
 * proportionally less. No repayment mechanism exists in this slice (see
 * README.md); `debt` only ever grows here.
 */
/**
 * S9b: host-only. The unpaid remainder of the pending obligation becomes persistent debt and the obligation closes —
 * the same outcome the engine already reaches on its own once no rescue option remains (`recordShortfallAsDebt`),
 * applied here whether or not rescue options remain. Never liquidates, pledges or draws credit.
 */
function lapseObligationCommand(state: GameState, command: Extract<Command, { type: 'LAPSE_OBLIGATION' }>): ApplyResult {
  if (command.by !== 'host') return fail('NOT_YOUR_TURN', 'Only the host may lapse an obligation.', command);
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining } = state.phase;
  const d = toDraft(state);
  recordShortfallAsDebt(d, payer, owedTo, originTileIndex, amountRemaining);
  return ok(d);
}

function emergencyCreditCommand(state: GameState, command: Extract<Command, { type: 'DRAW_EMERGENCY_CREDIT' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining } = state.phase;
  if (command.by !== payer) return fail('NOT_YOUR_TURN', `Only ${payer} may resolve this obligation.`, command);
  if (state.phase.emergencyCreditUsed) {
    // True either because THIS crisis already drew (below) or because the
    // player drew in an earlier crisis this match (turn.ts seeds it from
    // PlayerState.emergencyCreditUsedThisMatch) — both are "already used
    // this match," so one message covers both correctly.
    return fail('EMERGENCY_CREDIT_NOT_ALLOWED', 'Emergency credit has already been used by this player this match.', command);
  }
  const { liquidations, pledges } = rescueDistrictOptions(state, payer);
  if (liquidations.length > 0 || pledges.length > 0) {
    return fail('EMERGENCY_CREDIT_NOT_ALLOWED', 'Liquidate development or pledge a district before drawing emergency credit.', command);
  }

  const drawAmount = Math.min(EMERGENCY_CREDIT_MAX_DRAWN, amountRemaining);
  const debtIncurred = emergencyCreditDebtFor(drawAmount);

  const d = toDraft(state);
  const payerMut = playerOf(d, payer);
  payerMut.debt += debtIncurred;
  payerMut.emergencyCreditUsedThisMatch = true; // once per match, not once per crisis — resolves OQ-25 (see types.ts)

  const { applied, remaining: stillOwed } = applyRescueCash(payerMut, playerOf(d, owedTo), drawAmount, amountRemaining);
  emit(d, { type: 'EMERGENCY_CREDIT_DRAWN', player: payer, amountDrawn: drawAmount, debtIncurred, appliedToObligation: applied });

  closeOrContinueObligation(d, payer, owedTo, originTileIndex, stillOwed, true);
  return ok(d);
}

/**
 * §25.8 (S18b ascending auction). `SUBMIT_BID` — any eligible player who has not dropped out and does not already
 * hold the high bid may bid, at least `nextMinimumBid` (the opening bid, or one more than the current high bid) and
 * at most their cash; they may bid again whenever outbid. `PASS_BID` drops a player out of this auction. The engine
 * never closes the auction itself — see `closeAuctionCommand` (host-only `CLOSE_AUCTION`).
 */
function auctionCommand(state: GameState, command: Extract<Command, { type: 'SUBMIT_BID' } | { type: 'PASS_BID' }>): ApplyResult {
  if (state.phase.kind !== 'auction') return fail('WRONG_PHASE', 'No auction is open.', command);
  const phase = state.phase;
  if (command.tileIndex !== phase.tileIndex) return fail('DISTRICT_NOT_AVAILABLE', 'No auction is open for that district.', command);
  const bidder = command.by;
  if (bidder === 'host' || !phase.eligible.includes(bidder)) {
    return fail('NOT_ELIGIBLE_TO_BID', 'Not eligible to bid in this auction.', command);
  }
  // S18b ascending: a player who dropped out stays out; the high bidder neither outbids nor abandons their own bid.
  if (phase.passed.includes(bidder)) return fail('INVALID_BID', 'You have dropped out of this auction.', command);
  if (highestBid(phase)?.bidder === bidder) return fail('INVALID_BID', 'You already hold the highest bid.', command);

  if (command.type === 'SUBMIT_BID') {
    const player = state.players.find((p) => p.id === bidder)!;
    const minimum = nextMinimumBid(phase);
    if (!Number.isInteger(command.amount) || command.amount < minimum) {
      return fail('INVALID_BID', highestBid(phase) ? `A bid must beat ₡${minimum - 1} (₡${minimum} or more).` : `The opening bid is ₡${minimum}.`, command);
    }
    if (command.amount > player.cash) return fail('INVALID_BID', `Bid exceeds cash (₡${player.cash}).`, command);
  }

  const d = toDraft(state);
  if (command.type === 'PASS_BID') passBid(d, bidder);
  else submitBid(d, bidder, command.amount);
  // S18b: no self-closing — the host closes the auction when its clock runs out (CLOSE_AUCTION).
  return ok(d);
}

/** S18b, host-only: close the open auction — the high bidder (if any) wins and pays. */
function closeAuctionCommand(state: GameState, command: Extract<Command, { type: 'CLOSE_AUCTION' }>): ApplyResult {
  if (command.by !== 'host') return fail('NOT_YOUR_TURN', 'Only the host may close an auction.', command);
  if (state.phase.kind !== 'auction') return fail('WRONG_PHASE', 'No auction is open.', command);
  if (command.tileIndex !== state.phase.tileIndex) return fail('DISTRICT_NOT_AVAILABLE', 'No auction is open for that district.', command);
  const d = toDraft(state);
  closeAuction(d);
  return ok(d);
}

/**
 * §25.7, Phase C8 — **LOCKED, non-blocking** (product decision, superseding
 * this function's earlier single-pending-trade gating). S19 (owner-approved
 * engine change): `PROPOSE_TRADE` is legal for ANY player at any step of a
 * `'turn'` phase — no longer only the active player's own `'actions'` step.
 * The §25.7 exploit guard is kept: no one may propose (or accept) during an
 * `'obligation'` phase — trades never happen while a landing payment is
 * unresolved, so a player cannot sell a district cheaply to dodge it — nor
 * during an `'auction'`. `ACCEPT_TRADE`
 * /`CANCEL_TRADE` are legal any time the match is in a `'turn'` phase,
 * regardless of step or of whose turn it currently is — this is what makes
 * an offer genuinely non-blocking: the recipient can respond during any
 * later player's turn, not only the proposer's own. Multiple different
 * proposers may each have one outstanding offer simultaneously
 * (`state.pendingTrades`, keyed by proposer); `tradeId` is looked up across
 * all of them, since a client only ever learns a trade's `id`, not which
 * proposer it belongs to.
 */
function tradeCommand(state: GameState, command: Extract<Command, { type: 'PROPOSE_TRADE' } | { type: 'ACCEPT_TRADE' } | { type: 'CANCEL_TRADE' }>): ApplyResult {
  if (state.phase.kind !== 'turn') {
    // S19: the §25.7 guard — never while a landing payment is unresolved, never mid-auction.
    if (state.phase.kind === 'obligation') return fail('WRONG_PHASE', 'No trading while a payment is being settled.', command);
    if (state.phase.kind === 'auction') return fail('WRONG_PHASE', 'No trading during an auction.', command);
    return fail('WRONG_PHASE', 'Trading is only allowed during a turn.', command);
  }

  if (command.type === 'PROPOSE_TRADE') {
    // S19: any player, any step of a 'turn' phase (one pending offer per proposer still applies — proposeTrade replaces it).
    const proposer = command.by;
    const { counterparty, give, receive } = command;
    const reason = validateTradeOffer(state, proposer, counterparty, give, receive);
    if (reason) return fail('TRADE_NOT_ALLOWED', reason, command);

    const d = toDraft(state);
    proposeTrade(d, proposer, counterparty, give, receive);
    return ok(d);
  }

  const trade = Object.values(state.pendingTrades).find((t) => t.id === command.tradeId);
  if (!trade) return fail('TRADE_NOT_ALLOWED', 'That trade is no longer pending.', command);

  if (command.type === 'CANCEL_TRADE') {
    if (command.by !== trade.proposer && command.by !== trade.counterparty) {
      return fail('NOT_YOUR_TURN', 'Only a party to this trade may cancel it.', command);
    }
    const d = toDraft(state);
    cancelTrade(d, trade, command.by);
    return ok(d);
  }

  // ACCEPT_TRADE — re-validate everything against the current state before
  // mutating anything: ownership/pledged/development/cash may all have
  // drifted since the offer was proposed (§25.7: "competing offers... first
  // valid server-side acceptance wins; others fail/void cleanly" — a later
  // acceptance that now fails this re-check is exactly that clean failure,
  // no special-case needed).
  if (command.by !== trade.counterparty) return fail('NOT_YOUR_TURN', 'Only the counterparty may accept this trade.', command);
  const reason = validateTradeOffer(state, trade.proposer, trade.counterparty, trade.give, trade.receive);
  if (reason) return fail('TRADE_NOT_ALLOWED', reason, command);

  const d = toDraft(state);
  resolveTrade(d, trade);
  return ok(d);
}

// ---------------------------------------------------------------------------
// legalCommands / whoseDecision
// ---------------------------------------------------------------------------

export function legalCommands(state: GameState, actor: Actor): readonly Command[] {
  switch (state.phase.kind) {
    case 'lobby':
      return actor === 'host' ? [{ type: 'START_MATCH', by: 'host' }] : [];

    case 'obligation': {
      const { payer, emergencyCreditUsed } = state.phase;
      // S9b: the host may lapse the obligation (the server does so only when the payer is absent and the window expires).
      if (actor === 'host') return [{ type: 'LAPSE_OBLIGATION', by: 'host' }];
      if (actor !== payer) return [];
      // No END_TURN, no other turn command — the rescue sequence resolves
      // atomically before the turn can proceed (§25.6). Strict priority
      // order: liquidation while any remains, else pledge while any
      // remains, else emergency credit if `emergencyCreditUsed` is still
      // false (usable at most once per match — see
      // PlayerState.emergencyCreditUsedThisMatch). Restored founding
      // pillars (product decision, v0.2 restoration pass): there is no
      // further legal command once all three are exhausted —
      // `closeOrContinueObligation` (internal.ts) auto-converts whatever
      // remains to persistent debt the instant that happens, so
      // `phase.kind === 'obligation'` with nothing left to offer is
      // structurally unreachable in real play; the empty return below is
      // only a defensive fallback for a directly-constructed test state.
      const { liquidations, pledges } = rescueDistrictOptions(state, payer);
      if (liquidations.length > 0) return liquidations;
      if (pledges.length > 0) return pledges;
      if (!emergencyCreditUsed) return [{ type: 'DRAW_EMERGENCY_CREDIT', by: payer }];
      return [];
    }

    case 'turn': {
      const by = actor;
      const out: Command[] = [];
      // LOCKED, non-blocking (product decision): a trade's counterparty may
      // respond at any time the match is in a 'turn' phase, regardless of
      // whose turn it currently is — §25.7's mutual confirmation from both
      // sides, now genuinely asynchronous rather than confined to the
      // proposer's own window. Every pending offer is considered, not just
      // one — multiple different proposers may each have one outstanding.
      for (const trade of Object.values(state.pendingTrades)) {
        if (by === trade.counterparty) out.push({ type: 'ACCEPT_TRADE', by, tradeId: trade.id });
        if (by === trade.proposer || by === trade.counterparty) out.push({ type: 'CANCEL_TRADE', by, tradeId: trade.id });
      }

      if (actor !== state.phase.activePlayer) return out;
      const step = state.phase.step;

      switch (step.kind) {
        case 'roll':
          out.push({ type: 'ADVANCE', by });
          return out;

        case 'buy_or_decline': {
          const tile = districtAt(state.board, step.tileIndex);
          const player = state.players.find((p) => p.id === by);
          if (player && player.cash >= tile.price) out.push({ type: 'BUY_DISTRICT', by, tileIndex: step.tileIndex });
          out.push({ type: 'DECLINE_DISTRICT', by, tileIndex: step.tileIndex });
          return out;
        }

        case 'actions': {
          const player = state.players.find((p) => p.id === by);
          if (player) {
            if (step.developmentsThisTurn < DEVELOPMENTS_PER_TURN) {
              for (const tile of state.board) {
                if (tile.kind !== 'district' || state.ownership[tile.index] !== by) continue;
                const level = (state.development[tile.index] ?? 0) as DevelopmentLevel;
                if (!canDevelop(level)) continue;
                if (player.cash < developmentCostFor(level)) continue;
                out.push({ type: 'DEVELOP_DISTRICT', by, tileIndex: tile.index });
              }
            }
            for (const tile of state.board) {
              if (tile.kind !== 'district' || state.ownership[tile.index] !== by || !state.pledged[tile.index]) continue;
              if (player.cash >= pledgeRecoveryCostFor(tile.price)) out.push({ type: 'RECOVER_PLEDGE', by, tileIndex: tile.index });
            }
          }
          out.push({ type: 'END_TURN', by });
          return out;
        }
      }
    }

    case 'auction': {
      const { tileIndex, eligible, passed } = state.phase;
      // S18b: the host may close the auction (the server does so when its clock runs out).
      if (actor === 'host') return [{ type: 'CLOSE_AUCTION', by: 'host', tileIndex }];
      if (!eligible.includes(actor)) return [];
      if (passed.includes(actor) || highestBid(state.phase)?.bidder === actor) return []; // dropped out, or holding the high bid
      return [
        { type: 'SUBMIT_BID', by: actor, tileIndex, amount: nextMinimumBid(state.phase) },
        { type: 'PASS_BID', by: actor, tileIndex },
      ];
    }

    case 'ended':
      return [];
  }
}

export function whoseDecision(state: GameState): Actor | null {
  switch (state.phase.kind) {
    case 'lobby':
      return 'host';
    case 'obligation':
      return state.phase.payer;
    case 'turn':
      return state.phase.activePlayer;
    // 'auction': multiple eligible players may simultaneously have a
    // pending decision (S18b: everyone still in who does not hold the high
    // bid may raise or drop out, in any order) — there is no single
    // decision owner to report, matching 'ended'. Use legalCommands(state,
    // actor) per-player to find out whether a specific player still owes a
    // response.
    case 'auction':
    case 'ended':
      return null;
  }
}

// ---------------------------------------------------------------------------
// Hashing
// ---------------------------------------------------------------------------

/** FNV-1a (two 32-bit lanes) over the JSON of the state minus the event log — mirrors packages/engine's hashState. */
export function hashState(state: GameState): string {
  const { eventLog: _log, ...rest } = state;
  void _log;
  const text = JSON.stringify(rest);
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h2 >>> 13);
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}
