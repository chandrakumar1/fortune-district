/**
 * eventsSince — Phase 4 Slice 2, adapter B.
 *
 * The engine's event log (GameState.eventLog / ClientPlayerView.state.eventLog)
 * is append-only and every event carries a monotonically increasing `seq`
 * (packages/engine/src/types.ts: BaseEvent.seq, assigned by `emit`, starting
 * at 0). That `seq` is the repository's existing cursor: this helper filters
 * an event history down to what happened after a previously-seen `seq`,
 * without inventing a second event or cursor representation.
 */

import type { GameEvent } from '../engine.ts';

/**
 * Events strictly after `sinceSeq` (default: -1, i.e. the whole history,
 * since real `seq` values start at 0). Pure: does not mutate `events`.
 * Deterministic for an empty history (returns []) and for a `sinceSeq` at or
 * beyond the newest event (also returns []).
 */
export function eventsSince(events: readonly GameEvent[], sinceSeq = -1): readonly GameEvent[] {
  return events.filter((e) => e.seq > sinceSeq);
}
