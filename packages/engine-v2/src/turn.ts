/**
 * Turn flow: dice, movement, landing resolution, turn/round end, match end.
 * Restored founding pillars (product decision, v0.2 restoration pass):
 * round progression and the fixed `ROUND_COUNT`-round match ending now live
 * here (`endRound`/`endMatch`), mirroring packages/engine/src/turn.ts's own
 * `endRound`/`endMatch` shape directly — see README.md for what's still
 * unique to v0.2. Cycling to the next seat within a round is computed from
 * `players` (already in seat order) and `turnInRound`, never a separate
 * "skip inactive players" scan — every seat remains active for the whole
 * match (no elimination).
 */

import { BOARD_TILE_COUNT, DIE_SIDES, PAYMENT_CAP_MULTIPLIER, ROUND_COUNT } from './constants.ts';
import { closeOrContinueObligation, emit, fromDraft, incomeFor, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import { fraction } from './money.ts';
import { applyPassiveNetworkYield } from './passive.ts';
import { applyCityPulseBoundary } from './pulse.ts';
import { rollTwoDice } from './rng.ts';
import { netWorthFor } from './wealth.ts';
import type { PlayerId } from './types.ts';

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
    // Restored founding pillar (product decision, v0.2 restoration pass):
    // a single landing payment may take at most PAYMENT_CAP_MULTIPLIER
    // (25%) of the payer's current cash — restored from v0.1's payPlayer
    // (packages/engine/src/internal.ts), replacing the prior v0.2 slice's
    // uncapped payment. Any shortfall beyond the cap becomes persistent
    // debt (never elimination) via closeOrContinueObligation, after the
    // payer has had a chance to voluntarily reduce it through the existing
    // rescue sequence (liquidate/pledge/emergency credit).
    const payer = playerOf(d, id);
    const cap = fraction(payer.cash, PAYMENT_CAP_MULTIPLIER.numerator, PAYMENT_CAP_MULTIPLIER.denominator);
    const paid = Math.min(amount, cap);
    payer.cash -= paid;
    playerOf(d, owner).cash += paid;
    if (paid > 0) emit(d, { type: 'INCOME_PAID', payer: id, owner, tileIndex: index, amount: paid });

    const remaining = amount - paid;
    if (remaining > 0) {
      emit(d, { type: 'OBLIGATION_OPENED', payer: id, owedTo: owner, tileIndex: index, amountRemaining: remaining });
      // Once per match, not once per crisis: a fresh obligation inherits
      // whether this player has already drawn emergency credit at any
      // earlier point this match, rather than always starting with it
      // available.
      closeOrContinueObligation(d, id, owner, index, remaining, payer.emergencyCreditUsedThisMatch);
      return;
    }
  }
  d.phase = { kind: 'turn', activePlayer: id, step: { kind: 'actions', developmentsThisTurn: 0 } };
}

export function endTurn(d: Draft, id: PlayerId): void {
  emit(d, { type: 'TURN_ENDED', player: id });
  // LOCKED expiry (product decision, superseding the earlier PROVISIONAL
  // "clear on this turn's own end" behavior — see types.ts's PendingTrade):
  // an offer survives the turn it was proposed on, and expires at the end
  // of the proposer's NEXT turn. Only `id`'s own pending offer (if any) is
  // affected by `id`'s own turn ending — every other proposer's entry is
  // untouched here. Silent either way (no event): nothing a player did
  // caused this, it's structural.
  const own = d.pendingTrades[id];
  if (own) {
    if (own.survivedProposerTurnEnd) {
      const { [id]: _removed, ...rest } = d.pendingTrades;
      void _removed;
      d.pendingTrades = rest;
    } else {
      d.pendingTrades = { ...d.pendingTrades, [id]: { ...own, survivedProposerTurnEnd: true } };
    }
  }

  const current = playerOf(d, id);
  const n = d.players.length;
  if (current.seat + 1 < n) {
    // More seats remain this round — mirrors packages/engine's endTurn.
    d.turnInRound = current.seat + 1;
    const next = d.players.find((p) => p.seat === d.turnInRound);
    if (!next) throw new Error(`no player at seat ${d.turnInRound}`);
    startTurn(d, next.id);
    return;
  }
  endRound(d);
}

/**
 * Restored founding pillar (product decision, v0.2 restoration pass) —
 * mirrors packages/engine/src/turn.ts's `endRound` exactly: every seat has
 * had one turn this round. At `ROUND_COUNT`, the match ends (`endMatch`);
 * otherwise the next round begins with seat 0.
 *
 * LOCKED round-boundary ordering (product decision): passive network yield
 * for the round that just ended is paid immediately after `ROUND_ENDED`,
 * before anything else. This is the documented integration point for the
 * rest of the locked sequence — "interest accrual, then Leverage grant,
 * then City Pulse telegraph/apply". Interest and Leverage do not exist
 * (v0.2 has no compounding interest, per the v0.2 Core Rule Decisions;
 * Leverage is not yet implemented); City Pulse does since S27b
 * (pulse.ts, step 4 below). Nothing is invented to fill the other steps;
 * the call order is where each one must slot in, so passive yield's own
 * "before interest accrues" requirement is satisfied by construction.
 */
function endRound(d: Draft): void {
  emit(d, { type: 'ROUND_ENDED', round: d.round });

  applyPassiveNetworkYield(d); // 1. passive network yield (this slice).
  // 2. interest accrual — no-op; v0.2 debt is flat/non-compounding (not implemented).
  // 3. Leverage grant — not yet implemented.
  // 4. City Pulse telegraph/apply (S27b) — for the round about to start; nothing after the final round.
  if (d.round < ROUND_COUNT) applyCityPulseBoundary(d, d.round + 1);

  if (d.round >= ROUND_COUNT) {
    endMatch(d);
    return;
  }
  d.round += 1;
  d.turnInRound = 0;
  const next = d.players.find((p) => p.seat === 0);
  if (!next) throw new Error('no player at seat 0');
  startTurn(d, next.id);
}

/**
 * Restored founding pillar (product decision, v0.2 restoration pass) —
 * mirrors packages/engine/src/turn.ts's `endMatch`: every seated player's
 * final net worth (`netWorthFor`, wealth.ts), ranked descending; equal
 * values keep seat order (`Array.prototype.sort` is a stable sort, and
 * `d.players` is already in seat order) — the same tie-break v0.1 uses.
 * `winner` is `ranking[0]`. Never an elimination outcome — every player is
 * still a normal, active participant at this point.
 */
function endMatch(d: Draft): void {
  // LOCKED (product decision): every still-pending offer is void at the end
  // of round 12. Silent (no event), the same structural-cleanup convention
  // `endTurn` already uses — nothing a player did caused this.
  d.pendingTrades = {};
  const finalState = fromDraft(d);
  const ranking = d.players.map((p) => ({ player: p.id, netWorth: netWorthFor(finalState, p.id).total })).sort((a, b) => b.netWorth - a.netWorth);
  const winner = ranking[0]!.player;
  d.phase = { kind: 'ended', winner };
  emit(d, { type: 'MATCH_ENDED', winner, ranking });
}
