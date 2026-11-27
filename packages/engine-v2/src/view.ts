/**
 * Player-view projection (§25.8, Phase C11; §25.7 trade visibility — LOCKED,
 * product decision). `applyCommand`/`legalCommands`/`whoseDecision`/
 * `hashState` all operate on the full, authoritative `GameState` — this is
 * the one place a *redacted* view is produced, for a consumer (host/server/
 * simulator) that must not hand a viewer information that should stay
 * hidden: other players' in-progress auction bid amounts (before
 * `AUCTION_RESOLVED`), and now, by the same mechanism, any *pending* trade
 * offer a viewer is not a party to.
 *
 * This mirrors `packages/engine`'s existing `projectForPlayer`/`PlayerView`
 * precedent (ADR-0001: "mirrors packages/engine's proven shape wherever it
 * fit this scope") — but deliberately does NOT copy its RNG redaction.
 * v0.1 hides `rng` from its `PlayerView`; nothing in the v0.2 design says
 * this is required, and the Phase C11 planning audit explicitly flagged RNG
 * redaction as a judgment call, not a locked requirement — so `rng` is left
 * exactly as it is in `GameState` here. See README.md for that decision.
 *
 * Two pieces of hidden information now exist in this slice: auction bids
 * (§25.8) and pending trade offers (§25.7, LOCKED: "pending offers:
 * recipient only; completed trades: public"). "Recipient only" is literal:
 * a pending offer is visible solely to its counterparty — not even its own
 * proposer sees it back through this projection, and no other player sees
 * it at all. A *resolved* trade is never redacted — it only ever becomes
 * visible via the public `TRADE_RESOLVED` event and the resulting
 * `ownership`/cash change, both already fully public; this redaction
 * concerns only the in-flight `pendingTrades` map.
 */

import type { GameState, PendingTrade, PlayerId, PlayerView, ViewedPhase } from './types.ts';

/**
 * Projects `state` as `viewer` would see it. Pure and read-only: never
 * mutates `state`, and calling it twice on the same inputs returns
 * deep-equal results every time.
 *
 * `pendingTrades` is filtered down to only the entries where `viewer` is
 * the **counterparty** — §25.7's "pending offers: recipient only" is
 * literal: the proposer does not see their own offer's details back
 * through this projection either (nor does any other player). This is a
 * pure view-layer redaction only: `applyCommand`/`legalCommands` always
 * operate on the full, authoritative `GameState`, never on a `PlayerView`,
 * so a proposer's ability to `CANCEL_TRADE` their own offer is completely
 * unaffected — they already know their own offer's `tradeId` from the
 * `TRADE_PROPOSED` event `PROPOSE_TRADE` itself returned, with no need to
 * read it back out of a projected view. Each pending offer is redacted
 * independently, so with several simultaneous offers (one per proposer), a
 * viewer sees only the ones where they are specifically the counterparty —
 * never another player's offer, and never their own as proposer. During an
 * auction, every bidder's amount (`phase.bids`) is additionally replaced by
 * a single `myBid: Credits | null` — the viewer's own submitted amount, or
 * `null` if they haven't (yet) bid, regardless of whether they're even
 * eligible to. No other field is touched.
 */
export function projectForPlayer(state: GameState, viewer: PlayerId): PlayerView {
  const pendingTrades: Record<PlayerId, PendingTrade> = {};
  for (const [proposerId, trade] of Object.entries(state.pendingTrades)) {
    if (trade.counterparty === viewer) pendingTrades[proposerId] = trade;
  }

  const phase = state.phase;
  if (phase.kind !== 'auction') {
    return { viewer, state: { ...state, phase, pendingTrades } };
  }
  // S18b: bids are public in an ascending auction — nothing is redacted; `myBid` is kept as a convenience.
  const viewedPhase: ViewedPhase = { ...phase, myBid: phase.bids[viewer] ?? null };
  return { viewer, state: { ...state, phase: viewedPhase, pendingTrades } };
}
