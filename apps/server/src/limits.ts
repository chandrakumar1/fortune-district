/**
 * S31 — abuse limits for a public deployment. Each is sized from what normal play actually sends (measured live in
 * S31, including auctions), with a wide margin, so it can only ever stop abuse, never a player.
 *
 * - MAX_MESSAGE_BYTES (WebSocket frame, client → server): 4 KiB. The largest message a client ever sends is a trade
 *   proposal, about 150 bytes; everything else is smaller. (This is also @colyseus/ws-transport's default — set
 *   explicitly so it is visible and cannot drift with an upgrade.) A larger frame closes the connection.
 * - MAX_HTTP_BODY_BYTES (matchmaking request body): 8 KiB. A join/create request carries a display name, a rejoin
 *   token or a rematch ticket — under 200 bytes normally. 8 KiB rather than less so that an over-long display name
 *   is still trimmed to 24 characters at the adapter (the existing behaviour, tested), not refused; anything bigger
 *   than a few names' worth is refused before Colyseus reads it.
 * - Message rate: MAX_MESSAGES_PER_SECOND (match-room.ts) — 30 per connection per second (Colyseus counts per
 *   one-second window and closes the connection beyond it; the player can rejoin by token). A person clicking as
 *   fast as they can sends a few per second; the busiest moment measured live was well under 10.
 * - Room creation: ROOM_CREATION_LIMIT — at most 30 new rooms per client IP per 10 minutes (production only). A normal
 *   session creates one room per match at most (Quick match, or a lobby on arrival); 30 covers a busy shared network
 *   (a school or office behind one address) while stopping a script from creating rooms in a loop. Rematch rooms
 *   are created by the server, not a client, and are never counted.
 */

import { RealClock } from './clock.ts';

const realClock = new RealClock();

export const MAX_MESSAGE_BYTES = 4 * 1024;
export const MAX_HTTP_BODY_BYTES = 8 * 1024;
export const ROOM_CREATION_LIMIT = { max: 30, windowMs: 10 * 60_000 } as const;

/** A sliding-window counter per key (client IP). Pure apart from the injected clock (default: the real clock, clock.ts). */
export class RoomCreationLimiter {
  readonly #max: number;
  readonly #windowMs: number;
  readonly #now: () => number;
  readonly #byKey = new Map<string, number[]>();

  constructor(limit: { readonly max: number; readonly windowMs: number } = ROOM_CREATION_LIMIT, now: () => number = () => realClock.now()) {
    this.#max = limit.max;
    this.#windowMs = limit.windowMs;
    this.#now = now;
  }

  /** Record one creation for `key` if it is under the limit; returns whether it was allowed. */
  tryCreate(key: string): boolean {
    const now = this.#now();
    const recent = (this.#byKey.get(key) ?? []).filter((t) => now - t < this.#windowMs);
    if (recent.length >= this.#max) {
      this.#byKey.set(key, recent);
      return false;
    }
    recent.push(now);
    this.#byKey.set(key, recent);
    if (this.#byKey.size > 10_000) this.#prune(now); // bounded memory under a flood of addresses
    return true;
  }

  #prune(now: number): void {
    for (const [k, times] of this.#byKey) if (times.every((t) => now - t >= this.#windowMs)) this.#byKey.delete(k);
  }
}
