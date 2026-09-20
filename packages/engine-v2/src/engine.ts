/**
 * Public engine API: createInitialState, applyCommand, legalCommands,
 * whoseDecision, hashState.
 *
 * Pure and deterministic. Command validation lives here; rule effects live
 * in turn.ts / internal.ts. Scope: docs/GAME_DESIGN_V0.2.md §25.0–§25.5 only
 * — see README.md for exactly what is and is not implemented.
 */

import { BOARD } from './board.ts';
import { DEVELOPMENTS_PER_TURN, MAX_PLAYERS, MIN_PLAYERS, STARTING_CASH } from './constants.ts';
import type { DevelopmentLevel } from './constants.ts';
import { canDevelop, developmentCostFor, districtAt, emit, fromDraft, liquidationRefundFor, pledgeRecoveryCostFor, pledgeValueFor, playerOf, toDraft } from './internal.ts';
import type { Draft, MutablePlayer } from './internal.ts';
import { createRng, shuffle } from './rng.ts';
import { endTurn, moveAndResolve, startTurn } from './turn.ts';
import type { Actor, ApplyResult, Command, Credits, GameState, MatchConfig, RuleViolationCode, TileIndex } from './types.ts';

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
      // No auction system in this slice (see README.md): a decline simply
      // leaves the district unowned. It re-enters the buy/decline flow the
      // next time any player lands on it.
      d.phase = { kind: 'turn', activePlayer: active, step: { kind: 'actions', developmentsThisTurn: 0 } };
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
 * §25.6 step 2, Phase C2. Removes exactly one development level from a
 * district the payer owns and runs its refund through applyRescueCash. Does
 * not touch `step.developmentsThisTurn` — this phase has no `TurnStep` at
 * all, so it structurally cannot count against DEVELOPMENTS_PER_TURN.
 */
function obligationCommand(state: GameState, command: Extract<Command, { type: 'LIQUIDATE_DEVELOPMENT' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining } = state.phase;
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
    d.phase = { kind: 'obligation', payer, owedTo, tileIndex: originTileIndex, amountRemaining: stillOwed };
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
 */
function pledgeCommand(state: GameState, command: Extract<Command, { type: 'PLEDGE_DISTRICT' }>): ApplyResult {
  if (state.phase.kind !== 'obligation') return fail('WRONG_PHASE', 'No obligation is pending.', command);
  const { payer, owedTo, tileIndex: originTileIndex, amountRemaining: initialAmountRemaining } = state.phase;
  if (command.by !== payer) return fail('NOT_YOUR_TURN', `Only ${payer} may resolve this obligation.`, command);
  const tile = state.board[command.tileIndex];
  if (!tile || tile.kind !== 'district') return fail('PLEDGE_NOT_ALLOWED', 'Only a district may be pledged.', command);
  if (state.ownership[command.tileIndex] !== payer) return fail('PLEDGE_NOT_ALLOWED', 'You can only pledge a district you own.', command);
  if (state.pledged[command.tileIndex]) return fail('PLEDGE_NOT_ALLOWED', 'This district is already pledged.', command);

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
    d.phase = { kind: 'obligation', payer, owedTo, tileIndex: originTileIndex, amountRemaining };
  } else {
    emit(d, { type: 'OBLIGATION_SETTLED', payer, owedTo, tileIndex: originTileIndex });
    d.phase = { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } };
  }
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
      const { payer } = state.phase;
      if (actor !== payer) return [];
      // No END_TURN, no other turn command — the rescue sequence resolves
      // atomically before the turn can proceed (§25.6). If the payer owns
      // nothing left to liquidate or pledge, this deterministically returns
      // [] — a known, documented boundary of this slice (emergency credit/
      // bankruptcy, §25.6 steps 4–5, don't exist yet — see README.md).
      const out: Command[] = [];
      for (const tile of state.board) {
        if (tile.kind !== 'district' || state.ownership[tile.index] !== payer) continue;
        const level = (state.development[tile.index] ?? 0) as DevelopmentLevel;
        if (level > 0) out.push({ type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: tile.index });
        if (!state.pledged[tile.index]) out.push({ type: 'PLEDGE_DISTRICT', by: payer, tileIndex: tile.index });
      }
      return out;
    }

    case 'turn': {
      if (actor !== state.phase.activePlayer) return [];
      const by = actor;
      const step = state.phase.step;

      switch (step.kind) {
        case 'roll':
          return [{ type: 'ADVANCE', by }];

        case 'buy_or_decline': {
          const tile = districtAt(state.board, step.tileIndex);
          const player = state.players.find((p) => p.id === by);
          const out: Command[] = [];
          if (player && player.cash >= tile.price) out.push({ type: 'BUY_DISTRICT', by, tileIndex: step.tileIndex });
          out.push({ type: 'DECLINE_DISTRICT', by, tileIndex: step.tileIndex });
          return out;
        }

        case 'actions': {
          const out: Command[] = [];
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
