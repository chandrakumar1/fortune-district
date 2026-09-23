/**
 * Public engine API: createInitialState, applyCommand, legalCommands,
 * whoseDecision, hashState.
 *
 * Pure and deterministic. Command validation lives here; rule effects live
 * in turn.ts / internal.ts. Scope: docs/GAME_DESIGN_V0.2.md §25.0–§25.5 only
 * — see README.md for exactly what is and is not implemented.
 */

import { auctionFullyResolved, closeAuction, openAuction, passBid, submitBid } from './auction.ts';
import { BOARD } from './board.ts';
import { cancelTrade, proposeTrade, resolveTrade, validateTradeOffer } from './trade.ts';
import { DEVELOPMENTS_PER_TURN, EMERGENCY_CREDIT_MAX_DRAWN, MAX_PLAYERS, MIN_PLAYERS, STARTING_CASH } from './constants.ts';
import type { DevelopmentLevel } from './constants.ts';
import {
  canDevelop,
  developmentCostFor,
  districtAt,
  emergencyCreditDebtFor,
  emit,
  fromDraft,
  liquidationRefundFor,
  pledgeRecoveryCostFor,
  pledgeValueFor,
  playerOf,
  toDraft,
} from './internal.ts';
import type { Draft, MutablePlayer } from './internal.ts';
import { createRng, shuffle } from './rng.ts';
import { endTurn, moveAndResolve, nextActiveSeat, startTurn } from './turn.ts';
import type { Actor, ApplyResult, Command, Credits, GameState, MatchConfig, PlayerId, RuleViolationCode, TileIndex } from './types.ts';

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
    phase: { kind: 'lobby' },
    board: BOARD,
    players: config.players.map((p, i) => ({
      id: p.id,
      seat: i,
      displayName: p.displayName,
      cash: STARTING_CASH,
      position: 0,
      active: true, // PROPOSED/TEMPORARY foundational state (Phase C1) — see types.ts's PlayerState.active.
      debt: 0, // PROPOSED/TEMPORARY foundational state (Phase C1) — see types.ts's PlayerState.debt.
    })),
    ownership: {},
    development: {},
    developmentSpend: {},
    pledged,
    pendingTrade: null,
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
    case 'DECLARE_BANKRUPTCY':
      return bankruptcyCommand(state, command);
    case 'SUBMIT_BID':
    case 'PASS_BID':
      return auctionCommand(state, command);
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
      // IMMEDIATE sealed-bid auction, reusing the exact same mechanism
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
 * Refunds `refund` ₡ to the payer's cash, then immediately re-applies as
 * much of it as possible toward the outstanding obligation — mirrors §25.6
 * step 1 ("cash") being re-checked after every rescue step, whichever step
 * produced the refund. Any amount beyond what's still owed stays as the
 * payer's ordinary free cash. Shared by LIQUIDATE_DEVELOPMENT and
 * PLEDGE_DISTRICT (which is itself made of a variable number of these
 * steps: zero or more auto-liquidations, then the pledge proceeds).
 */
function applyRescueCash(payerMut: MutablePlayer, owedToMut: MutablePlayer, refund: Credits, amountRemaining: Credits): { applied: Credits; remaining: Credits } {
  payerMut.cash += refund;
  const applied = Math.min(payerMut.cash, amountRemaining);
  payerMut.cash -= applied;
  owedToMut.cash += applied;
  return { applied, remaining: amountRemaining - applied };
}

/**
 * Every currently-legal LIQUIDATE_DEVELOPMENT / PLEDGE_DISTRICT command for
 * `payer` — the same district scan `legalCommands` needs for its strict
 * rescue-order listing (§25.6: cash → liquidate → pledge → credit →
 * bankruptcy), and that DRAW_EMERGENCY_CREDIT's own validation needs to
 * confirm both are genuinely exhausted before credit is a "last resort."
 * Shared so the two never drift out of sync.
 */
function rescueDistrictOptions(
  state: GameState,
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

  if (stillOwed > 0) {
    d.phase = { kind: 'obligation', payer, owedTo, tileIndex: originTileIndex, amountRemaining: stillOwed, emergencyCreditUsed };
  } else {
    emit(d, { type: 'OBLIGATION_SETTLED', payer, owedTo, tileIndex: originTileIndex });
    d.phase = { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } };
  }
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
 * pledge → credit → bankruptcy): rejected while the payer has a legal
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

  if (amountRemaining > 0) {
    d.phase = { kind: 'obligation', payer, owedTo, tileIndex: originTileIndex, amountRemaining, emergencyCreditUsed };
  } else {
    emit(d, { type: 'OBLIGATION_SETTLED', payer, owedTo, tileIndex: originTileIndex });
    d.phase = { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } };
  }
  return ok(d);
}

/**
 * §25.6 step 4, Phase C5. The final rescue action before bankruptcy
 * (§25.6 step 5, Phase C6 — see `bankruptcyCommand` below). Only legal once the payer has genuinely
 * exhausted LIQUIDATE_DEVELOPMENT and PLEDGE_DISTRICT (rescueDistrictOptions
 * both empty) and hasn't already drawn credit for this crisis. Draws exactly
 * `min(EMERGENCY_CREDIT_MAX_DRAWN, amountRemaining)` — never more than the
 * facility's cap, never more than what's actually owed, so (unlike
 * liquidation/pledge) this can never overshoot the obligation. Debt is 110%
 * of whatever was actually drawn (emergencyCreditDebtFor), not a flat 550 —
 * a partial draw owes proportionally less. No repayment mechanism exists in
 * this slice (see README.md); `debt` only ever grows here.
 */
function emergencyCreditCommand(state: GameState, command: Extract<Command, { type: 'DRAW_EMERGENCY_CREDIT' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining } = state.phase;
  if (command.by !== payer) return fail('NOT_YOUR_TURN', `Only ${payer} may resolve this obligation.`, command);
  if (state.phase.emergencyCreditUsed) {
    return fail('EMERGENCY_CREDIT_NOT_ALLOWED', 'Emergency credit has already been drawn for this obligation.', command);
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

  const { applied, remaining: stillOwed } = applyRescueCash(payerMut, playerOf(d, owedTo), drawAmount, amountRemaining);
  emit(d, { type: 'EMERGENCY_CREDIT_DRAWN', player: payer, amountDrawn: drawAmount, debtIncurred, appliedToObligation: applied });

  if (stillOwed > 0) {
    d.phase = { kind: 'obligation', payer, owedTo, tileIndex: originTileIndex, amountRemaining: stillOwed, emergencyCreditUsed: true };
  } else {
    emit(d, { type: 'OBLIGATION_SETTLED', payer, owedTo, tileIndex: originTileIndex });
    d.phase = { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } };
  }
  return ok(d);
}

/**
 * §25.6 step 5, §25.9, Phase C6. The true last resort: only legal once
 * LIQUIDATE_DEVELOPMENT, PLEDGE_DISTRICT, and this crisis's one
 * DRAW_EMERGENCY_CREDIT are all exhausted. Releases every district the
 * payer owns (outright or pledged) back to unowned — Level 0, no spend, not
 * pledged, matching the pristine pre-purchase representation exactly, since
 * §25.9 has them "re-enter play through the same auction mechanism as a
 * decline" — see the `openAuction` call below (Phase C7; a decline now
 * reuses the identical mechanism too, Phase C10 — see DECLINE_DISTRICT
 * above). Discharges debt to `payer` alone (never transferred).
 * Marks the payer permanently inactive and closes the obligation — the
 * remainder goes unpaid, there is nothing left to collect it from. If this
 * leaves exactly one financially active player, the match ends (§2, §3);
 * otherwise the turn advances to the next active player immediately —
 * bankruptcy resolves atomically, never spread across turns (§25.9).
 */
function bankruptcyCommand(state: GameState, command: Extract<Command, { type: 'DECLARE_BANKRUPTCY' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining, emergencyCreditUsed } = state.phase;
  if (command.by !== payer) return fail('NOT_YOUR_TURN', `Only ${payer} may resolve this obligation.`, command);
  if (!emergencyCreditUsed) {
    return fail('BANKRUPTCY_NOT_ALLOWED', 'Draw emergency credit before declaring bankruptcy.', command);
  }
  const { liquidations, pledges } = rescueDistrictOptions(state, payer);
  if (liquidations.length > 0 || pledges.length > 0) {
    return fail('BANKRUPTCY_NOT_ALLOWED', 'Liquidate development or pledge a district before declaring bankruptcy.', command);
  }

  const d = toDraft(state);
  const payerMut = playerOf(d, payer);
  const debtDischarged = payerMut.debt;
  payerMut.active = false;
  payerMut.debt = 0;

  const released: TileIndex[] = [];
  for (const tile of d.board) {
    if (tile.kind !== 'district' || d.ownership[tile.index] !== payer) continue;
    delete d.ownership[tile.index];
    delete d.development[tile.index];
    delete d.developmentSpend[tile.index];
    d.pledged[tile.index] = false;
    released.push(tile.index);
  }

  emit(d, { type: 'PLAYER_BANKRUPT', player: payer, owedTo, tileIndex: originTileIndex, amountRemaining, debtDischarged });

  const stillActive = d.players.filter((p) => p.active);
  if (stillActive.length <= 1) {
    // The match is over — released districts stay unowned; there is no one
    // left for an auction to matter to. No new win condition: this is the
    // same "one active player remains" ending C6 already implements.
    const winner = stillActive[0] ?? payerMut; // the length<=1 branch: fall back defensively, structurally unreachable
    emit(d, { type: 'MATCH_ENDED', winner: winner.id });
    d.phase = { kind: 'ended', winner: winner.id };
  } else if (released.length > 0) {
    // §25.9: released districts "re-enter play through the same auction
    // mechanism as a decline" (§25.8) — Phase C7. Auctioned in board-index
    // order (the same order `released` was collected in) — a stable,
    // deterministic choice, not an economic rule. Unlike a decline (Phase
    // C10), bankruptcy ends the payer's own engagement entirely, so once
    // the cascade finishes play resumes with a genuinely new turn for the
    // next active seat, not a resumed one.
    const [first, ...rest] = released;
    const returnTo = nextActiveSeat(d.players, payerMut.seat);
    openAuction(d, first!, rest, { kind: 'startTurn', player: returnTo.id });
  } else {
    const next = nextActiveSeat(d.players, payerMut.seat);
    startTurn(d, next.id);
  }
  return ok(d);
}

/**
 * §25.8, Phase C7. `SUBMIT_BID`/`PASS_BID`, only legal while `phase.kind
 * === 'auction'`, for an eligible (active) player who hasn't yet responded
 * to the currently-open `tileIndex`. Resolves automatically (via
 * `closeAuction`) the instant every eligible player has responded — no
 * host-issued close, no timer (see auction.ts).
 */
function auctionCommand(state: GameState, command: Extract<Command, { type: 'SUBMIT_BID' } | { type: 'PASS_BID' }>): ApplyResult {
  if (state.phase.kind !== 'auction') return fail('WRONG_PHASE', 'No auction is open.', command);
  const phase = state.phase;
  if (command.tileIndex !== phase.tileIndex) return fail('DISTRICT_NOT_AVAILABLE', 'No auction is open for that district.', command);
  const bidder = command.by;
  if (bidder === 'host' || !phase.eligible.includes(bidder)) {
    return fail('NOT_ELIGIBLE_TO_BID', 'Not eligible to bid in this auction.', command);
  }
  if (phase.bids[bidder] !== undefined || phase.passed.includes(bidder)) {
    return fail('INVALID_BID', 'Already responded to this auction.', command);
  }

  if (command.type === 'SUBMIT_BID') {
    const player = state.players.find((p) => p.id === bidder)!;
    if (!Number.isInteger(command.amount) || command.amount < phase.minimumBid) {
      return fail('INVALID_BID', `Minimum bid is ₡${phase.minimumBid}.`, command);
    }
    if (command.amount > player.cash) return fail('INVALID_BID', `Bid exceeds cash (₡${player.cash}).`, command);
  }

  const d = toDraft(state);
  if (command.type === 'PASS_BID') {
    passBid(d, bidder);
  } else {
    submitBid(d, bidder, command.amount);
  }

  if (auctionFullyResolved(d)) closeAuction(d);
  return ok(d);
}

/**
 * §25.7, Phase C8. `PROPOSE_TRADE`/`ACCEPT_TRADE`/`CANCEL_TRADE`, all only
 * legal during the active player's own `'actions'` step (§25.7: "only in a
 * turn's optional trade/action step — after that turn's landing payment...
 * has already fully resolved"). Unlike every other rescue/auction command,
 * `ACCEPT_TRADE`/`CANCEL_TRADE` can legally be issued by someone who is
 * NOT `state.phase.activePlayer` (the counterparty, responding during the
 * active player's window) — this is why trading has its own top-level
 * dispatch entry rather than living inside `turnCommand`, which gates
 * everything on `command.by === activePlayer` before it can even look at
 * the specific command type.
 */
function tradeCommand(state: GameState, command: Extract<Command, { type: 'PROPOSE_TRADE' } | { type: 'ACCEPT_TRADE' } | { type: 'CANCEL_TRADE' }>): ApplyResult {
  if (state.phase.kind !== 'turn' || state.phase.step.kind !== 'actions') {
    return fail('WRONG_PHASE', "Trading is only allowed during a turn's action window.", command);
  }

  if (command.type === 'PROPOSE_TRADE') {
    const proposer = command.by;
    if (proposer !== state.phase.activePlayer) return fail('NOT_YOUR_TURN', 'Only the active player may propose a trade.', command);
    const { counterparty, give, receive } = command;
    const reason = validateTradeOffer(state, proposer, counterparty, give, receive);
    if (reason) return fail('TRADE_NOT_ALLOWED', reason, command);

    const d = toDraft(state);
    proposeTrade(d, proposer, counterparty, give, receive);
    return ok(d);
  }

  const trade = state.pendingTrade;
  if (!trade) return fail('TRADE_NOT_ALLOWED', 'No trade is pending.', command);
  if (command.tradeId !== trade.id) return fail('TRADE_NOT_ALLOWED', 'That trade is no longer pending.', command);

  if (command.type === 'CANCEL_TRADE') {
    if (command.by !== trade.proposer && command.by !== trade.counterparty) {
      return fail('NOT_YOUR_TURN', 'Only a party to this trade may cancel it.', command);
    }
    const d = toDraft(state);
    cancelTrade(d, command.by);
    return ok(d);
  }

  // ACCEPT_TRADE — re-validate everything against the current state before
  // mutating anything: ownership/pledged/active/cash may all have drifted
  // since the offer was proposed.
  if (command.by !== trade.counterparty) return fail('NOT_YOUR_TURN', 'Only the counterparty may accept this trade.', command);
  const reason = validateTradeOffer(state, trade.proposer, trade.counterparty, trade.give, trade.receive);
  if (reason) return fail('TRADE_NOT_ALLOWED', reason, command);

  const d = toDraft(state);
  resolveTrade(d);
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
      if (actor !== payer) return [];
      // No END_TURN, no other turn command — the rescue sequence resolves
      // atomically before the turn can proceed (§25.6). Strict priority
      // order (§25.6: cash → liquidate → pledge → credit → bankruptcy):
      // liquidation while any remains, else pledge while any remains, else
      // emergency credit once (if not already used this crisis), else
      // bankruptcy — the true last resort, once every earlier step is
      // genuinely exhausted (§25.9).
      const { liquidations, pledges } = rescueDistrictOptions(state, payer);
      if (liquidations.length > 0) return liquidations;
      if (pledges.length > 0) return pledges;
      if (!emergencyCreditUsed) return [{ type: 'DRAW_EMERGENCY_CREDIT', by: payer }];
      return [{ type: 'DECLARE_BANKRUPTCY', by: payer }];
    }

    case 'turn': {
      const by = actor;
      const trade = state.pendingTrade;
      const out: Command[] = [];
      // A trade's counterparty may respond even though it isn't their turn
      // — trading is the one interaction in this phase available to a
      // non-active player (§25.7: mutual confirmation from both sides).
      // (`pendingTrade.proposer` is always the active player structurally,
      // so this never actually adds anything for a non-active proposer —
      // included for symmetry/robustness, not because it's reachable.)
      if (trade && by === trade.counterparty) out.push({ type: 'ACCEPT_TRADE', by, tradeId: trade.id });
      if (trade && (by === trade.proposer || by === trade.counterparty)) out.push({ type: 'CANCEL_TRADE', by, tradeId: trade.id });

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
      const { tileIndex, eligible, minimumBid, bids, passed } = state.phase;
      if (!eligible.includes(actor)) return []; // 'host', inactive, or otherwise ineligible
      if (bids[actor] !== undefined || passed.includes(actor)) return []; // already responded
      return [
        { type: 'SUBMIT_BID', by: actor, tileIndex, amount: minimumBid },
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
    // pending decision (sealed-bid, simultaneous) — there is no single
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
