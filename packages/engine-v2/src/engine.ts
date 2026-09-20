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
import { canDevelop, developmentCostFor, districtAt, emit, fromDraft, playerOf, toDraft } from './internal.ts';
import type { Draft } from './internal.ts';
import { createRng, shuffle } from './rng.ts';
import { endTurn, moveAndResolve, startTurn } from './turn.ts';
import type { Actor, ApplyResult, Command, GameState, MatchConfig, RuleViolationCode } from './types.ts';

// ---------------------------------------------------------------------------
// createInitialState
// ---------------------------------------------------------------------------

export function createInitialState(config: MatchConfig): GameState {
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
    })),
    ownership: {},
    development: {},
    developmentSpend: {},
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
    case 'END_TURN':
      return turnCommand(state, command);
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

// ---------------------------------------------------------------------------
// legalCommands / whoseDecision
// ---------------------------------------------------------------------------

export function legalCommands(state: GameState, actor: Actor): readonly Command[] {
  if (state.phase.kind === 'lobby') return actor === 'host' ? [{ type: 'START_MATCH', by: 'host' }] : [];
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
      if (step.developmentsThisTurn < DEVELOPMENTS_PER_TURN) {
        const player = state.players.find((p) => p.id === by);
        if (player) {
          for (const tile of state.board) {
            if (tile.kind !== 'district' || state.ownership[tile.index] !== by) continue;
            const level = (state.development[tile.index] ?? 0) as DevelopmentLevel;
            if (!canDevelop(level)) continue;
            if (player.cash < developmentCostFor(level)) continue;
            out.push({ type: 'DEVELOP_DISTRICT', by, tileIndex: tile.index });
          }
        }
      }
      out.push({ type: 'END_TURN', by });
      return out;
    }
  }
}

export function whoseDecision(state: GameState): Actor | null {
  return state.phase.kind === 'lobby' ? 'host' : state.phase.activePlayer;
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
