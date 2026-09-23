/**
 * Player-view projection (§25.8, Phase C11). `applyCommand`/`legalCommands`/
 * `whoseDecision`/`hashState` all operate on the full, authoritative
 * `GameState` — this is the one place a *redacted* view is produced, for a
 * consumer (host/server/simulator) that must not hand a viewer information
 * §25.8 requires stay hidden: other players' in-progress auction bid
 * amounts, before `AUCTION_RESOLVED`.
 *
 * This mirrors `packages/engine`'s existing `projectForPlayer`/`PlayerView`
 * precedent (ADR-0001: "mirrors packages/engine's proven shape wherever it
 * fit this scope") — but deliberately does NOT copy its RNG redaction.
 * v0.1 hides `rng` from its `PlayerView`; nothing in the v0.2 design says
 * this is required, and the Phase C11 planning audit explicitly flagged RNG
 * redaction as a judgment call, not a locked requirement — so `rng` is left
 * exactly as it is in `GameState` here. See README.md for that decision.
 *
 * v0.2 has exactly one piece of hidden information anywhere in the design:
 * auction bids (§25.8). Nothing else is touched — trades, for instance, are
 * fully public on both sides already, so there is nothing to redact there.
 */

import type { GameState, PlayerId, PlayerView, ViewedPhase } from './types.ts';

/**
 * Projects `state` as `viewer` would see it. Pure and read-only: never
 * mutates `state`, and calling it twice on the same inputs returns
 * deep-equal results every time.
 *
 * Outside the `'auction'` phase, `state`'s fields pass through completely
 * unchanged — there is nothing else to redact. During an auction, every
 * bidder's amount (`phase.bids`) is replaced by a single `myBid: Credits |
 * null` — the viewer's own submitted amount, or `null` if they haven't
 * (yet) bid, regardless of whether they're even eligible to. This is the
 * only redaction anywhere in this function, matching §25.8's one locked
 * secrecy requirement exactly — nothing broader is invented.
 */
export function projectForPlayer(state: GameState, viewer: PlayerId): PlayerView {
  const phase = state.phase;
  if (phase.kind !== 'auction') {
    return { viewer, state: { ...state, phase } };
  }
  const { bids, ...rest } = phase;
  const viewedPhase: ViewedPhase = { ...rest, myBid: bids[viewer] ?? null };
  return { viewer, state: { ...state, phase: viewedPhase } };
}
