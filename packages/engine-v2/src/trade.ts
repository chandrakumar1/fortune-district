/**
 * Player-to-player trading (§25.7, §12, Phase C8) — **LOCKED bounded human-
 * facing design** (product decision, superseding this module's earlier
 * PROVISIONAL single-slot sketch; see README.md for the history).
 * Structurally mirrors turn.ts/auction.ts's split: pure/mutating machinery
 * here, command-level validation in engine.ts's `tradeCommand`. Trading is
 * an optional interaction within a turn — it never introduces a phase of
 * its own; only `GameState.pendingTrades` and `ownership`/cash ever change
 * here.
 *
 * Allowed shapes, enforced by `validateTradeOffer`: each side is at most one
 * district, optionally with a fixed cash tier alongside it, or a fixed cash
 * tier alone; at least one district overall. No bundles, no arbitrary cash
 * amount — see `TRADE_CASH_TIERS` (constants.ts). S13b (owner-approved
 * engine change): a side may now hold a district AND a cash tier together
 * (previously refused), so a balanced swap — district ↔ district + cash — is
 * expressible.
 */

import { TRADE_CASH_TIERS } from './constants.ts';
import { emit, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import type { GameState, PendingTrade, PlayerId, TradeOffer } from './types.ts';

/**
 * Full validation of a trade offer against the given state — shared by
 * `PROPOSE_TRADE` (a first-pass check) and `ACCEPT_TRADE` (the
 * authoritative re-check at resolution time, since state may have drifted
 * since the offer was made: a district could have been developed, pledged,
 * traded away, or cash spent elsewhere in between). Returns `null` when
 * valid, or a human-readable reason when not — never partially applied
 * either way. Reused verbatim for both directions of a trade (give/receive
 * are just two `TradeOffer`s from two different owners).
 */
export function validateTradeOffer(state: GameState, proposer: PlayerId, counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): string | null {
  if (proposer === counterparty) return 'Cannot trade with yourself.';
  const proposerPlayer = state.players.find((p) => p.id === proposer);
  const counterpartyPlayer = state.players.find((p) => p.id === counterparty);
  if (!proposerPlayer) return 'Unknown proposer.';
  if (!counterpartyPlayer) return 'Unknown counterparty.';

  // LOCKED shape: each side is at most one district, with or without a cash
  // tier alongside it (S13b — previously a district could not carry cash),
  // or a cash tier alone — never more than one district, never an arbitrary
  // cash amount, never empty.
  for (const offer of [give, receive]) {
    if (!Number.isInteger(offer.cash) || offer.cash < 0) return 'Cash amounts must be non-negative integers.';
    if (new Set(offer.districts).size !== offer.districts.length) return 'A trade cannot offer the same district twice.';
    if (offer.districts.length > 1) return 'A trade may offer at most one district per side.';
    if (offer.districts.length === 1 && offer.cash !== 0 && !TRADE_CASH_TIERS.includes(offer.cash)) return `Cash must be exactly one of the fixed tiers (₡${TRADE_CASH_TIERS.join(' / ₡')}).`;
    if (offer.districts.length === 0) {
      if (offer.cash === 0) return 'A trade side cannot be empty.';
      if (!TRADE_CASH_TIERS.includes(offer.cash)) return `Cash must be exactly one of the fixed tiers (₡${TRADE_CASH_TIERS.join(' / ₡')}).`;
    }
  }
  if (give.districts.length === 0 && receive.districts.length === 0) return 'A trade must involve at least one district — cash cannot be traded for cash.';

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
 * Opens (or replaces) `proposer`'s own pending offer — never touches any
 * other proposer's entry in `GameState.pendingTrades`. If this proposer
 * already has one pending, it is implicitly cancelled first
 * (`TRADE_CANCELLED`, attributed to the proposer). `id` is this proposal's
 * own `TRADE_PROPOSED` event `seq` — captured before `emit` assigns it, so
 * it is exactly what the event will carry. `survivedProposerTurnEnd` starts
 * `false` when proposed on the proposer's own turn, `true` otherwise (S19) —
 * see `PendingTrade` in types.ts.
 */
export function proposeTrade(d: Draft, proposer: PlayerId, counterparty: PlayerId, give: TradeOffer, receive: TradeOffer): void {
  const existing = d.pendingTrades[proposer];
  if (existing) {
    emit(d, { type: 'TRADE_CANCELLED', tradeId: existing.id, cancelledBy: proposer });
  }
  const id = d.nextSeq;
  // S19: an offer made outside the proposer's own turn has no "proposing turn" of the proposer's to survive — it
  // expires at the end of the proposer's next turn (the upcoming one), exactly as the locked §25.7 expiry says.
  const onOwnTurn = d.phase.kind === 'turn' && d.phase.activePlayer === proposer;
  d.pendingTrades = { ...d.pendingTrades, [proposer]: { id, proposer, counterparty, give, receive, survivedProposerTurnEnd: !onOwnTurn } };
  emit(d, { type: 'TRADE_PROPOSED', tradeId: id, proposer, counterparty, give, receive });
}

/** Withdraws the given pending trade (already looked up by the caller — engine.ts's `tradeCommand`) and removes it from `pendingTrades`. */
export function cancelTrade(d: Draft, trade: PendingTrade, cancelledBy: PlayerId): void {
  const { [trade.proposer]: _removed, ...rest } = d.pendingTrades;
  void _removed;
  d.pendingTrades = rest;
  emit(d, { type: 'TRADE_CANCELLED', tradeId: trade.id, cancelledBy });
}

/**
 * Atomic resolution: districts and cash move in both directions in one
 * step, the proposer's pending-trade entry is cleared, and `TRADE_RESOLVED`
 * is emitted. Callers must have already re-validated with
 * `validateTradeOffer` against this exact `state` — this function performs
 * the mutation only, no checks.
 */
export function resolveTrade(d: Draft, trade: PendingTrade): void {
  const { id, proposer, counterparty, give, receive } = trade;

  for (const tileIndex of give.districts) d.ownership[tileIndex] = counterparty;
  for (const tileIndex of receive.districts) d.ownership[tileIndex] = proposer;

  const proposerMut = playerOf(d, proposer);
  const counterpartyMut = playerOf(d, counterparty);
  proposerMut.cash -= give.cash;
  proposerMut.cash += receive.cash;
  counterpartyMut.cash -= receive.cash;
  counterpartyMut.cash += give.cash;

  const { [proposer]: _removed, ...rest } = d.pendingTrades;
  void _removed;
  d.pendingTrades = rest;
  emit(d, { type: 'TRADE_RESOLVED', tradeId: id, proposer, counterparty, give, receive });
}
