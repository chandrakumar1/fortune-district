/**
 * S32 — playtest counters. Server-side, in memory, anonymous.
 *
 * WHAT IS STORED: counts (rooms created, rooms a second human joined, matches started / ended, rematches offered /
 * accepted / started) and match durations in milliseconds — the all-time count, sum, shortest and longest, plus the
 * last DURATION_SAMPLES_KEPT durations for the median and 90th percentile. Nothing else: no player names, no seat
 * ids, no room ids, no addresses, no message contents, no cookies, nothing sent to any third party.
 *
 * HOW LONG: in this process's memory only, from the moment the server starts. A restart or a deploy resets every
 * number to zero — read and note them before redeploying.
 *
 * Read with GET /internal/metrics and `Authorization: Bearer <METRICS_TOKEN>` (server.ts, config.ts).
 */
import { RealClock, isoTime } from './clock.ts';
import type { Clock } from './clock.ts';

export const DURATION_SAMPLES_KEPT = 1000;

export type RoomOrigin = 'player' | 'rematch' | 'other';

export interface MetricsSnapshot {
  readonly storage: string;
  readonly since: string;
  readonly uptimeSeconds: number;
  readonly rooms: {
    /** Rooms a player's matchmaking request created (Quick match, or a new lobby on arrival). */
    readonly createdByPlayers: number;
    /** Rooms the server created for a rematch. */
    readonly createdForRematches: number;
    /** Player-created rooms in which a second human took a seat before the match started (invite conversion). */
    readonly joinedBySecondHuman: number;
    /** joinedBySecondHuman / createdByPlayers, or null before any room exists. */
    readonly secondHumanRate: number | null;
  };
  readonly matches: {
    readonly started: number;
    readonly reachedMatchEnded: number;
    /** Of `started`, how many were rematches. */
    readonly rematchesStarted: number;
  };
  readonly rematches: {
    /** "Play again" windows opened (one per finished match at most, the first click opens it). */
    readonly offered: number;
    /** Windows that resolved with at least one human coming: a rematch room was made and its players invited. */
    readonly accepted: number;
  };
  readonly durationSeconds: {
    /** Matches measured (START_MATCH → MATCH_ENDED), all time since start. */
    readonly count: number;
    readonly mean: number | null;
    readonly min: number | null;
    readonly max: number | null;
    /** Over the last `basedOnLast` matches. */
    readonly median: number | null;
    readonly p90: number | null;
    readonly basedOnLast: number;
  };
}

export class MatchMetrics {
  readonly #clock: Pick<Clock, 'now'>;
  readonly #startedAt: number;
  #roomsByPlayers = 0;
  #roomsForRematches = 0;
  #secondHuman = 0;
  #matchesStarted = 0;
  #matchesEnded = 0;
  #rematchesStarted = 0;
  #rematchesOffered = 0;
  #rematchesAccepted = 0;
  #durationCount = 0;
  #durationSum = 0;
  #durationMin = Infinity;
  #durationMax = 0;
  readonly #recent: number[] = [];

  constructor(clock: Pick<Clock, 'now'> = new RealClock()) {
    this.#clock = clock;
    this.#startedAt = clock.now();
  }

  roomCreated(origin: RoomOrigin): void {
    if (origin === 'player') this.#roomsByPlayers++;
    else if (origin === 'rematch') this.#roomsForRematches++;
  }

  secondHumanJoined(): void {
    this.#secondHuman++;
  }

  matchStarted(rematch: boolean): void {
    this.#matchesStarted++;
    if (rematch) this.#rematchesStarted++;
  }

  matchEnded(durationMs: number): void {
    this.#matchesEnded++;
    if (!Number.isFinite(durationMs) || durationMs < 0) return;
    this.#durationCount++;
    this.#durationSum += durationMs;
    this.#durationMin = Math.min(this.#durationMin, durationMs);
    this.#durationMax = Math.max(this.#durationMax, durationMs);
    this.#recent.push(durationMs);
    if (this.#recent.length > DURATION_SAMPLES_KEPT) this.#recent.shift();
  }

  rematchOffered(): void {
    this.#rematchesOffered++;
  }

  rematchAccepted(): void {
    this.#rematchesAccepted++;
  }

  snapshot(): MetricsSnapshot {
    const s = (ms: number): number => Math.round(ms / 100) / 10; // seconds, one decimal
    const sorted = [...this.#recent].sort((a, b) => a - b);
    const at = (q: number): number | null => (sorted.length === 0 ? null : s(sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!));
    const now = this.#clock.now();
    return {
      storage: 'In memory, since the server started. A restart or deploy resets every number to zero. Counts and durations only — no names, addresses or message contents.',
      since: isoTime(this.#startedAt),
      uptimeSeconds: Math.round((now - this.#startedAt) / 1000),
      rooms: {
        createdByPlayers: this.#roomsByPlayers,
        createdForRematches: this.#roomsForRematches,
        joinedBySecondHuman: this.#secondHuman,
        secondHumanRate: this.#roomsByPlayers === 0 ? null : Math.round((1000 * this.#secondHuman) / this.#roomsByPlayers) / 1000,
      },
      matches: { started: this.#matchesStarted, reachedMatchEnded: this.#matchesEnded, rematchesStarted: this.#rematchesStarted },
      rematches: { offered: this.#rematchesOffered, accepted: this.#rematchesAccepted },
      durationSeconds: {
        count: this.#durationCount,
        mean: this.#durationCount === 0 ? null : s(this.#durationSum / this.#durationCount),
        min: this.#durationCount === 0 ? null : s(this.#durationMin),
        max: this.#durationCount === 0 ? null : s(this.#durationMax),
        median: at(0.5),
        p90: at(0.9),
        basedOnLast: sorted.length,
      },
    };
  }
}
