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
/**
 * S37 — at most this many rooms exist at once in this process (lobbies, matches, finished rooms in their grace,
 * rematch rooms), whoever created them. Past it a create is refused with 503 and nothing is charged to the creator's
 * per-address count. Sized for the hosting instance (0.1 CPU, 512 MB): CPU is the tighter ceiling. Applies in every
 * mode — it bounds the process, not a client.
 */
export const MAX_ROOMS = 100;
/**
 * S37 — a room still in its lobby this long after it was created is closed (match-room.ts), whether or not anyone is
 * in it: generous for someone waiting on a friend, and it bounds how many lobbies one address can hold open at once
 * (ROOM_CREATION_LIMIT's 30 per 10 minutes → about 60). Its players get the client's "Back to main menu" (S34).
 */
export const LOBBY_TIMEOUT_MS = 20 * 60_000;

/**
 * S37 — the client address the room-creation limit counts by. Colyseus's own `context.ip` takes X-Real-IP, then the
 * LEFTMOST X-Forwarded-For entry — both whatever the client chose to send — so it is never used. Instead:
 *
 * - TRUSTED_IP_HEADER set (config.ts): that exact header, which the deployment's own proxy sets. If it carries a list,
 *   its rightmost entry (the one that proxy added). If it is missing, no address (→ the shared "unknown" key).
 * - Otherwise: the RIGHTMOST X-Forwarded-For entry — the hop added by the proxy directly in front of the server. Every
 *   entry left of it can be forged.
 *
 * X-Real-IP is never read. Behind more than one proxy (Render behind Cloudflare) the rightmost entry may be a proxy's
 * address rather than the player's — that must be checked on the deployed service (DEBUG_CLIENT_IP) and
 * TRUSTED_IP_HEADER set to match.
 */
export interface HeaderSource {
  get(name: string): string | null;
}
export type ClientIpSource = 'trusted-header' | 'x-forwarded-for-rightmost' | 'none';
/** Longest address kept as a limiter key (an IPv6 address with a zone or port fits easily). */
export const MAX_CLIENT_IP_LENGTH = 64;

const rightmostEntry = (value: string | null): string | null => {
  if (value === null) return null;
  const entries = value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const last = entries.at(-1);
  return last ? last.slice(0, MAX_CLIENT_IP_LENGTH) : null;
};

const HEXTET = /^[0-9a-f]{1,4}$/;
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

const ipv4 = (s: string): string | null => {
  const m = IPV4.exec(s);
  return m && m.slice(1).every((o) => Number(o) <= 255) ? m.slice(1).map(Number).join('.') : null;
};

/** The eight hextets of an IPv6 address (`::` expanded, a trailing dotted IPv4 counted as two), or null if it is not one. */
function ipv6Hextets(s: string): number[] | null {
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === '') return [];
    const out: number[] = [];
    const groups = part.split(':');
    for (let i = 0; i < groups.length; i++) {
      const g = groups[i]!;
      if (i === groups.length - 1 && g.includes('.')) {
        const v4 = ipv4(g);
        if (v4 === null) return null;
        const [a, b, c, d] = v4.split('.').map(Number) as [number, number, number, number];
        out.push((a << 8) | b, (c << 8) | d);
      } else if (HEXTET.test(g)) out.push(parseInt(g, 16));
      else return null;
    }
    return out;
  };
  const left = parse(halves[0]!);
  const right = halves.length === 2 ? parse(halves[1]!) : [];
  if (left === null || right === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const fill = 8 - left.length - right.length;
  return fill >= 1 ? [...left, ...new Array<number>(fill).fill(0), ...right] : null;
}

/**
 * S37 — the limiter key for one client address. IPv4: the address itself (a `:port` suffix dropped). IPv6: its /64
 * prefix, written `a:b:c:d::/64` — one customer is given a whole /64 and can use a fresh address from it for every
 * request, so counting full IPv6 addresses would count nothing. An IPv4-mapped IPv6 address (`::ffff:1.2.3.4`) is
 * its IPv4 address. Brackets, a port and a zone (`%eth0`) are ignored. Anything that is neither is kept as it is
 * (lower-cased): still one key per distinct value.
 */
export function limiterKey(address: string): string {
  let s = address.trim().toLowerCase();
  const bracketed = /^\[([^\]]+)\](?::\d+)?$/.exec(s);
  if (bracketed) s = bracketed[1]!;
  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(s);
  if (v4WithPort) s = v4WithPort[1]!;
  const v4 = ipv4(s);
  if (v4 !== null) return v4;
  const hextets = ipv6Hextets(s.split('%')[0]!);
  if (hextets === null) return s;
  if (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff) return `${hextets[6]! >> 8}.${hextets[6]! & 255}.${hextets[7]! >> 8}.${hextets[7]! & 255}`;
  return `${hextets
    .slice(0, 4)
    .map((h) => h.toString(16))
    .join(':')}::/64`;
}

/** The limiter key for this request (see limiterKey) and where it came from; null when there is no address at all. */
export function resolveClientIp(headers: HeaderSource, trustedHeader?: string): { readonly ip: string | null; readonly source: ClientIpSource } {
  const address = trustedHeader ? rightmostEntry(headers.get(trustedHeader)) : rightmostEntry(headers.get('x-forwarded-for'));
  if (address === null) return { ip: null, source: 'none' };
  return { ip: limiterKey(address), source: trustedHeader ? 'trusted-header' : 'x-forwarded-for-rightmost' };
}

/**
 * S37 (DEBUG_CLIENT_IP only): one line per matchmaking request, for checking the deployed proxy chain — the address
 * resolved and the forwarding headers it was chosen from. Off by default: these are real addresses.
 */
export function clientIpDebugLine(headers: HeaderSource, resolved: { readonly ip: string | null; readonly source: ClientIpSource }, trustedHeader?: string): string {
  const show = (name: string) => `${name}=${JSON.stringify(headers.get(name))}`;
  const names = ['x-forwarded-for', 'cf-connecting-ip', 'true-client-ip', 'x-real-ip'];
  if (trustedHeader && !names.includes(trustedHeader)) names.push(trustedHeader);
  return `[client-ip] resolved=${JSON.stringify(resolved.ip)} source=${resolved.source} ${names.map(show).join(' ')}`;
}

/** S37: at most one missing-trusted-header warning per this interval. */
export const MISSING_IP_HEADER_WARN_INTERVAL_MS = 60_000;

/**
 * S37 — with TRUSTED_IP_HEADER set, a matchmaking request without a usable value in that header has no address and is
 * counted under the shared "unknown" key: every such client shares one room-creation limit. That must show in the log
 * before it shows as players refused. The first such request warns at once; later ones within the interval are only
 * counted and reported with the next warning. The warning names the header and a count — never an address.
 */
export class MissingIpHeaderWarner {
  readonly #intervalMs: number;
  readonly #now: () => number;
  #lastWarnedAt: number | null = null;
  #suppressed = 0;

  constructor(intervalMs: number = MISSING_IP_HEADER_WARN_INTERVAL_MS, now: () => number = () => realClock.now()) {
    this.#intervalMs = intervalMs;
    this.#now = now;
  }

  /** Record one request missing `header`; returns the warning to log, or null while still inside the interval. */
  missing(header: string): string | null {
    const now = this.#now();
    if (this.#lastWarnedAt !== null && now - this.#lastWarnedAt < this.#intervalMs) {
      this.#suppressed++;
      return null;
    }
    const more = this.#suppressed;
    this.#lastWarnedAt = now;
    this.#suppressed = 0;
    return (
      `[client-ip] WARNING: TRUSTED_IP_HEADER is "${header}" but a matchmaking request arrived without it — counted under the shared ` +
      `"unknown" key, so every such client shares one room-creation limit. Check the proxy sends this header.` +
      (more > 0 ? ` (${more} more such request${more === 1 ? '' : 's'} since the last warning.)` : '')
    );
  }
}

/**
 * S37 — the most addresses the room-creation limiter tracks at once. Each entry is a key of at most 64 characters and
 * at most ROOM_CREATION_LIMIT.max timestamps, so the whole map stays within a few MB however many addresses arrive.
 */
export const MAX_TRACKED_ADDRESSES = 10_000;

/**
 * A sliding-window counter per key (client IP — an IPv6 client's /64, see limiterKey). Pure apart from the injected
 * clock (default: the real clock, clock.ts).
 *
 * S37 — hard-capped at `maxKeys` entries. Past it, the least recently seen addresses are dropped (the map is kept in
 * last-seen order): first those at the front whose window has emptied, then, if still over, the stalest active one. Dropping
 * an address only forgets its count — its next create starts afresh — so the cap can never refuse a player, and it
 * gives nothing to someone able to present that many addresses (each of which already has its own allowance).
 */
export class RoomCreationLimiter {
  readonly #max: number;
  readonly #windowMs: number;
  readonly #maxKeys: number;
  readonly #now: () => number;
  /** Insertion order = last-seen order: every touch deletes and re-inserts its key, so the first key is the stalest. */
  readonly #byKey = new Map<string, number[]>();

  constructor(
    limit: { readonly max: number; readonly windowMs: number; readonly maxKeys?: number } = ROOM_CREATION_LIMIT,
    now: () => number = () => realClock.now(),
  ) {
    this.#max = limit.max;
    this.#windowMs = limit.windowMs;
    this.#maxKeys = limit.maxKeys ?? MAX_TRACKED_ADDRESSES;
    this.#now = now;
  }

  /** Addresses currently tracked (never more than the cap). */
  get size(): number {
    return this.#byKey.size;
  }

  /** Record one creation for `key` if it is under the limit; returns whether it was allowed. */
  tryCreate(key: string): boolean {
    const now = this.#now();
    const recent = (this.#byKey.get(key) ?? []).filter((t) => now - t < this.#windowMs);
    const allowed = recent.length < this.#max;
    if (allowed) recent.push(now);
    this.#byKey.delete(key);
    this.#byKey.set(key, recent);
    if (this.#byKey.size > this.#maxKeys) this.#shrink(now);
    return allowed;
  }

  /**
   * Over the cap: drop from the front (least recently seen) — every address there whose window has emptied, and then,
   * if still over, the stalest active ones. Constant work per create (each address is dropped at most once per time it
   * was added), never a scan of the whole map: under a flood of new addresses that matters on a small CPU.
   */
  #shrink(now: number): void {
    for (const [k, times] of this.#byKey) {
      const expired = times.every((t) => now - t >= this.#windowMs);
      if (!expired && this.#byKey.size <= this.#maxKeys) break;
      this.#byKey.delete(k);
    }
  }
}

