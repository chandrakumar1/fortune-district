/**
 * Turn flow: dice, movement, landing resolution, turn end. No round concept
 * and no match-ending logic — see README.md. Cycling to the next seat is
 * computed from `players` (already in seat order), never stored separately.
 */

import { BOARD_TILE_COUNT, DIE_SIDES } from './constants.ts';
import { emit, incomeFor, playerOf } from './internal.ts';
import type { Draft, MutablePlayer } from './internal.ts';
import { rollTwoDice } from './rng.ts';
import type { PlayerId } from './types.ts';

/**
 * The next ACTIVE seat after `fromSeat`, wrapping around the table and
 * skipping any bankrupt/inactive players (§4, §25.9, Phase C6) — shared by
 * normal END_TURN cycling and the forced advance after a bankruptcy that
 * doesn't end the match (engine.ts). Callers only reach this when at least
 * one OTHER active player is guaranteed to exist (see endTurn below and the
 * bankruptcy handler's own active-count check) — the throw is defensive,
 * structurally unreachable in practice.
 */
export function nextActiveSeat(players: readonly MutablePlayer[], fromSeat: number): MutablePlayer {
  const n = players.length;
  for (let i = 1; i <= n; i++) {
    const seat = (fromSeat + i) % n;
    const candidate = players.find((p) => p.seat === seat);
    if (candidate?.active) return candidate;
  }
  throw new Error('no active player remains');
}

export function startTurn(d: Draft, playerId: PlayerId): void {
  emit(d, { type: 'TURN_STARTED', player: playerId });
  const roll = rollTwoDice(d.rng, DIE_SIDES);
  d.rng = roll.rng;
  emit(d, { type: 'DICE_ROLLED', player: playerId, dice: roll.dice });
  d.phase = { kind: 'turn', activePlayer: playerId, step: { kind: 'roll', dice: roll.dice } };
}

/** Move the active player by exactly the sum of the two dice (wrapping the 24-tile loop) and resolve the destination. */
export function moveAndResolve(d: Draft, id: PlayerId, dice: readonly [number, number]): void {
  const p = playerOf(d, id);
  const steps = dice[0] + dice[1];
  const from = p.position;
  const to = (from + steps) % BOARD_TILE_COUNT;
  p.position = to;
  emit(d, { type: 'PLAYER_MOVED', player: id, from, to, steps, dice });
  resolveLanding(d, id, to);
}

function resolveLanding(d: Draft, id: PlayerId, index: number): void {
  const tile = d.board[index];
  if (!tile) throw new Error(`no tile ${index}`);

  if (tile.kind === 'special') {
    // Intentionally inert in this slice: no effect for any special tile (OQ-30).
    emit(d, { type: 'LANDED_ON_SPECIAL', player: id, tileIndex: index });
    d.phase = { kind: 'turn', activePlayer: id, step: { kind: 'actions', developmentsThisTurn: 0 } };
    return;
  }

  const owner = d.ownership[index];
  if (owner === undefined) {
    emit(d, { type: 'DISTRICT_OFFERED', player: id, tileIndex: index });
    d.phase = { kind: 'turn', activePlayer: id, step: { kind: 'buy_or_decline', tileIndex: index } };
    return;
  }

  if (owner !== id) {
    const amount = incomeFor(d, index);
    // §25.3: no cap — the full amount is a real obligation. §25.6 (Phase
    // C2): cash covers as much as it can (never going negative); any
    // shortfall opens the rescue sequence instead of being silently written
    // off or left as negative cash.
    const payer = playerOf(d, id);
    const paid = Math.min(payer.cash, amount);
    payer.cash -= paid;
    playerOf(d, owner).cash += paid;
    if (paid > 0) emit(d, { type: 'INCOME_PAID', payer: id, owner, tileIndex: index, amount: paid });

    const remaining = amount - paid;
    if (remaining > 0) {
      emit(d, { type: 'OBLIGATION_OPENED', payer: id, owedTo: owner, tileIndex: index, amountRemaining: remaining });
      d.phase = { kind: 'obligation', payer: id, owedTo: owner, tileIndex: index, amountRemaining: remaining, emergencyCreditUsed: false };
      return;
    }
  }
  d.phase = { kind: 'turn', activePlayer: id, step: { kind: 'actions', developmentsThisTurn: 0 } };
}

export function endTurn(d: Draft, id: PlayerId): void {
  emit(d, { type: 'TURN_ENDED', player: id });
  // Phase C8, PROVISIONAL (not a locked v0.2 rule — §12 leaves the trade
  // lifecycle OPEN; see types.ts's PendingTrade): this slice clears any
  // still-pending trade when the proposer's turn ends, on the reading that
  // §25.7's "a turn's... action step" bounds a trade to that one step. A
  // future slice could legitimately let trades persist across turns
  // instead — that would not be reverting a bug fix. Silent (no event):
  // nothing a player did caused this, it's structural.
  d.pendingTrade = null;
  const current = playerOf(d, id);
  const next = nextActiveSeat(d.players, current.seat);
  startTurn(d, next.id);
}
