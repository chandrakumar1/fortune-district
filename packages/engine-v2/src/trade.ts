/**
 * Player-to-player trading (§25.7, §12, Phase C8). Structurally mirrors
 * turn.ts/auction.ts's split: pure/mutating machinery here, command-level
 * validation in engine.ts's tradeCommand. Trading is an optional
 * interaction within the active player's own `'actions'` step — it never
 * introduces a phase of its own (unlike `'obligation'`/`'auction'`); only
 * `GameState.pendingTrade` and `ownership`/cash ever change here.
 *
 * The single-pending-trade design (replace-on-repropose, cancel-by-either-
 * party, cleared on END_TURN) is this slice's own minimum-state choice for
 * an area §12 explicitly leaves OPEN ("exact trade proposal/acceptance
 * flow") — PROVISIONAL, not a locked v0.2 rule. See types.ts's
 * `PendingTrade` for the full reasoning and README.md for the reported gap.
 */

import { emit, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import type { GameState, PlayerId, TradeOffer } from './types.ts';

/**
 * Full validation of a trade offer against the given state — shared by
 * `PROPOSE_TRADE` (a first-pass check) and `ACCEPT_TRADE` (the
 * authoritative re-check at resolution time, since state may have drifted
 * since the offer was made: a district could have been liquidated, pledged,
 * traded away, or cash spent elsewhere in between). Returns `null` when
 * valid, or a human-readable reason when not — never partially applied
 * either way. Reused verbatim for both directions of a trade (give/receive
 * are just two `TradeOffer`s from two different owners).
 */
export function validateTradeOffer(state: GameState, proposer: PlayerId, counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): string | null {
  if (proposer === counterparty) return 'Cannot trade with yourself.';
  const proposerPlayer = state.players.find((p) => p.id === proposer);
  const counterpartyPlayer = state.players.find((p) => p.id === counterparty);
  if (!proposerPlayer || !proposerPlayer.active) return 'The proposer must be an active player.';
  if (!counterpartyPlayer || !counterpartyPlayer.active) return 'The counterparty must be an active player.';

  for (const offer of [give, receive]) {
    if (!Number.isInteger(offer.cash) || offer.cash < 0) return 'Cash amounts must be non-negative integers.';
    if (new Set(offer.districts).size !== offer.districts.length) return 'A trade cannot offer the same district twice.';
  }

  for (const tileIndex of give.districts) {
    if (state.ownership[tileIndex] !== proposer) return 'You can only offer districts you own.';
    if (state.pledged[tileIndex]) return 'A pledged district cannot be traded.';
  }
  for (const tileIndex of receive.districts) {
    if (state.ownership[tileIndex] !== counterparty) return 'The counterparty does not own that district.';
    if (state.pledged[tileIndex]) return 'A pledged district cannot be traded.';
  }

  if (proposerPlayer.cash < give.cash) return 'The proposer cannot afford the cash offered.';
  if (counterpartyPlayer.cash < receive.cash) return 'The counterparty cannot afford the cash requested.';

  return null;
}

/**
 * Opens (or replaces) the single pending trade slot. If one is already
 * pending, it is implicitly cancelled first (`TRADE_CANCELLED`, attributed
 * to the proposer) — always the same proposer replacing their own offer,
 * since only the active player may propose and the active player cannot
 * change mid-`'actions'`-step. `id` is this proposal's own `TRADE_PROPOSED`
 * event `seq` — captured before `emit` assigns it, so it is exactly what
 * the event will carry.
 */
export function proposeTrade(d: Draft, proposer: PlayerId, counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): void {
  if (d.pendingTrade) {
    emit(d, { type: 'TRADE_CANCELLED', tradeId: d.pendingTrade.id, cancelledBy: proposer });
  }
  const id = d.nextSeq;
  d.pendingTrade = { id, proposer, counterparty, give, receive };
  emit(d, { type: 'TRADE_PROPOSED', tradeId: id, proposer, counterparty, give, receive });
}

export function cancelTrade(d: Draft, cancelledBy: PlayerId): void {
  const tradeId = d.pendingTrade!.id;
  d.pendingTrade = null;
  emit(d, { type: 'TRADE_CANCELLED', tradeId, cancelledBy });
}

/**
 * Atomic resolution: districts and cash move in both directions in one
 * step, the slot is cleared, and `TRADE_RESOLVED` is emitted. Callers must
 * have already re-validated with `validateTradeOffer` against this exact
 * `state` — this function performs the mutation only, no checks.
 */
export function resolveTrade(d: Draft): void {
  const trade = d.pendingTrade!;
  const { id, proposer, counterparty, give, receive } = trade;

  for (const tileIndex of give.districts) d.ownership[tileIndex] = counterparty;
  for (const tileIndex of receive.districts) d.ownership[tileIndex] = proposer;

  const proposerMut = playerOf(d, proposer);
  const counterpartyMut = playerOf(d, counterparty);
  proposerMut.cash -= give.cash;
  proposerMut.cash += receive.cash;
  counterpartyMut.cash -= receive.cash;
  counterpartyMut.cash += give.cash;

  d.pendingTrade = null;
  emit(d, { type: 'TRADE_RESOLVED', tradeId: id, proposer, counterparty, give, receive });
}
