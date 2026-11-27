/**
 * Player identity (Stage B plan §2): session-scoped seat ids p1…p4 and secure
 * per-match rejoin tokens. Tokens are random (node:crypto), stored only as a
 * SHA-256 digest, compared in constant time, and never logged or serialised.
 * No accounts, no persistence. Nothing here touches GameState.
 */

import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

import { MAX_PLAYERS } from './engine.ts';
import type { PlayerId } from './engine.ts';

/** S9c: the only bot kind a live seat can hold (approved: GREEDY only). */
export type SeatBotKind = 'greedy';

export interface Seat {
  readonly playerId: PlayerId;
  readonly displayName: string;
  /** Transport-level session id of the currently bound client, or null when disconnected. Always null for a bot seat. */
  clientId: string | null;
  /** S9c: who plays this seat. A bot seat has no client and no rejoin token, ever. */
  readonly controller: 'human' | 'bot';
  /** S9c: the bot's kind; present only when `controller === 'bot'`. */
  readonly botKind?: SeatBotKind;
}

/** Opaque token handed to exactly one client, once, at join. */
export type RejoinToken = string;

function digest(token: RejoinToken): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export class SeatRegistry {
  readonly #seats = new Map<PlayerId, Seat>();
  readonly #tokenDigests = new Map<PlayerId, Buffer>();
  readonly #byClient = new Map<string, PlayerId>();

  /** Seats in join order (p1, p2, …). */
  get seats(): readonly Seat[] {
    return [...this.#seats.values()];
  }

  get size(): number {
    return this.#seats.size;
  }

  playerOf(clientId: string): PlayerId | null {
    return this.#byClient.get(clientId) ?? null;
  }

  seat(playerId: PlayerId): Seat | null {
    return this.#seats.get(playerId) ?? null;
  }

  /**
   * Allocate the lowest free seat id and a fresh rejoin token. Returns null
   * when the room is full. The token is returned exactly once; only its digest
   * is retained.
   */
  allocate(clientId: string, displayName: string): { readonly seat: Seat; readonly token: RejoinToken } | null {
    const playerId = this.#lowestFreeId();
    if (playerId === null) return null;
    const token = randomBytes(32).toString('base64url');
    const seat: Seat = { playerId, displayName, clientId, controller: 'human' };
    this.#seats.set(playerId, seat);
    this.#tokenDigests.set(playerId, digest(token));
    this.#byClient.set(clientId, playerId);
    return { seat, token };
  }

  /**
   * S9c: seat a bot in the lowest free id — no client, and NO rejoin token (nothing can ever rebind it). Returns
   * null when the room is full. Called only at START, never in the lobby, so matchmaking never sees a room whose
   * seats are secretly taken.
   */
  addBot(kind: SeatBotKind, displayName: string): Seat | null {
    const playerId = this.#lowestFreeId();
    if (playerId === null) return null;
    const seat: Seat = { playerId, displayName, clientId: null, controller: 'bot', botKind: kind };
    this.#seats.set(playerId, seat);
    return seat;
  }

  #lowestFreeId(): PlayerId | null {
    if (this.#seats.size >= MAX_PLAYERS) return null;
    for (let i = 1; i <= MAX_PLAYERS; i++) {
      const candidate = `p${i}`;
      if (!this.#seats.has(candidate)) return candidate;
    }
    return null;
  }

  /** Lobby only: the seat is freed entirely (no reservation before the match starts). */
  release(playerId: PlayerId): void {
    const seat = this.#seats.get(playerId);
    if (!seat) return;
    if (seat.clientId !== null) this.#byClient.delete(seat.clientId);
    this.#seats.delete(playerId);
    this.#tokenDigests.delete(playerId);
  }

  /** The client went away; the seat stays reserved, its token stays valid. */
  unbind(clientId: string): PlayerId | null {
    const playerId = this.#byClient.get(clientId);
    if (playerId === undefined) return null;
    this.#byClient.delete(clientId);
    const seat = this.#seats.get(playerId);
    if (seat) seat.clientId = null;
    return playerId;
  }

  /**
   * Rejoin: bind a new client to the seat whose token digest matches, in
   * constant time. A token only ever matches its own seat; a seat that is
   * still bound to a live client refuses (the old client must leave first).
   */
  rejoin(clientId: string, token: RejoinToken): Seat | null {
    const probe = digest(token);
    for (const [playerId, stored] of this.#tokenDigests) {
      if (stored.length !== probe.length || !timingSafeEqual(stored, probe)) continue;
      const seat = this.#seats.get(playerId);
      if (!seat || seat.clientId !== null) return null;
      seat.clientId = clientId;
      this.#byClient.set(clientId, playerId);
      return seat;
    }
    return null;
  }

  /** Match over: tokens are useless from here on. */
  revokeAll(): void {
    this.#tokenDigests.clear();
  }
}

/** S32: constant-time comparison of a presented secret with the expected one (digests, so lengths never leak). */
export function secretMatches(presented: string, expected: string): boolean {
  return timingSafeEqual(digest(presented), digest(expected));
}

/** S30: a random, unguessable rematch room key or single-use rematch ticket (node:crypto; never logged). */
export function newRematchCredential(): string {
  return randomBytes(24).toString('base64url');
}

/** Match seed for production (D5): drawn once at START from node:crypto (the global RNG is never used). */
export function newSeed(): number {
  return randomInt(0, 2 ** 31);
}
