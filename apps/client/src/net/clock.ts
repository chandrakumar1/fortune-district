/**
 * Pure client/server clock-offset math (Phase 4 Slice 3). The server never
 * sends a dedicated clock-sync message; the only server-clock reading a
 * client ever receives is `Deadline.serverNow` (docs/SERVER_PROTOCOL.md §5),
 * sampled the instant the server built that VIEW. This module turns that one
 * reading into a stable offset and a presentation-only "time remaining",
 * instead of scattering `Date.now()` calls through the client. The server
 * remains authoritative over timeouts (docs/SERVER_PROTOCOL.md §8); this is
 * display math only and must never be used to make a gameplay decision.
 */

import type { Deadline } from '../protocol.ts';

/** How far ahead (+) or behind (-) the server clock is, relative to `clientNow`. Pure. */
export function computeClockOffset(serverNow: number, clientNow: number): number {
  return serverNow - clientNow;
}

/** Best local estimate of the current server clock reading, given a previously computed offset. Pure. */
export function estimatedServerNow(offsetMs: number, clientNow: number): number {
  return clientNow + offsetMs;
}

/**
 * Milliseconds left on `deadline`, clamped to >= 0, using the last known
 * clock offset. Null when there is no deadline, or no offset has been
 * observed yet — never a fabricated 0. Pure.
 */
export function remainingMs(deadline: Deadline | null, offsetMs: number | null, clientNow: number): number | null {
  if (deadline === null || offsetMs === null) return null;
  return Math.max(0, deadline.endsAt - estimatedServerNow(offsetMs, clientNow));
}
