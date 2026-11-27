/**
 * ClientSession — Phase 4 Slice 3 pure session/networking core.
 *
 * Transport-agnostic, mirroring the split between the server's authoritative
 * host and its thin Colyseus adapter: this class only understands the wire
 * contract (packages/protocol/src/messages.ts, via apps/client/src/protocol.ts)
 * and the minimal RoomLike surface (./transport.ts). It never imports
 * @colyseus/sdk — ./colyseus.ts binds a real Room to RoomLike — so unit
 * tests attach a plain test double and never need a live server.
 *
 * The server remains authoritative: this class only stores what it is told.
 * `snapshot.envelope` is replaced WHOLESALE on every VIEW (direct
 * assignment) — never deep-merged with the previous one — so a message can
 * never leave stale fields mixed in with fresh ones. Received objects
 * (WELCOME/VIEW/REJECTED payloads) are stored and forwarded as-is, never
 * copied-and-modified; every protocol type is `readonly`, and this class
 * never writes through one.
 */

import type { Envelope, RejectedMessage, RematchReadyMessage, WelcomeMessage } from '../protocol.ts';
import type { PlayerId } from '../engine.ts';
import { computeClockOffset, remainingMs as computeRemainingMs } from './clock.ts';
import type { TokenStore } from './tokenStore.ts';
import type { RoomLike } from './transport.ts';

export type ConnectionState = 'connecting' | 'connected' | 'disconnected';

export interface SessionSnapshot {
  readonly connectionState: ConnectionState;
  readonly playerId: PlayerId | null;
  /** The most recent VIEW's envelope, replaced wholesale — never a merge of several messages. */
  readonly envelope: Envelope | null;
  readonly lastRejected: RejectedMessage | null;
}

export type SessionListener = (snapshot: SessionSnapshot) => void;

/** S30: where the rematch is and the single-use ticket that seats this player there. Never part of `snapshot`. */
export interface RematchInvite {
  readonly roomId: string;
  readonly ticket: string;
}

export interface ClientSessionOptions {
  readonly tokenStore: TokenStore;
  /** Wall-clock source; defaults to Date.now. Tests inject a fixed/fake clock instead of scattering Date.now() calls. */
  readonly now?: () => number;
}

export class ClientSession {
  readonly #tokenStore: TokenStore;
  readonly #now: () => number;

  #connectionState: ConnectionState = 'connecting';
  #playerId: PlayerId | null = null;
  #envelope: Envelope | null = null;
  #lastRejected: RejectedMessage | null = null;
  #clockOffsetMs: number | null = null;
  readonly #listeners = new Set<SessionListener>();
  readonly #rematchListeners = new Set<(invite: RematchInvite) => void>();

  constructor(opts: ClientSessionOptions) {
    this.#tokenStore = opts.tokenStore;
    this.#now = opts.now ?? Date.now;
  }

  get snapshot(): SessionSnapshot {
    return { connectionState: this.#connectionState, playerId: this.#playerId, envelope: this.#envelope, lastRejected: this.#lastRejected };
  }

  /** The stored rejoin token, for a caller performing a rejoin (./connect.ts). Deliberately not part of `snapshot` — never surfaced as UI state. */
  get rejoinToken(): string | null {
    return this.#tokenStore.get();
  }

  /** Discards the stored rejoin token. Called when the server has indicated it is no longer usable (finished match, or a failed rejoin attempt — see ./connect.ts). */
  clearRejoinToken(): void {
    this.#tokenStore.clear();
  }

  /** Last computed client/server clock offset (ms, server − client), or null if no VIEW with a deadline has arrived yet. */
  clockOffsetMs(): number | null {
    return this.#clockOffsetMs;
  }

  /** Presentation-only time remaining on the current deadline. Never an authoritative timeout decision — the server alone decides timeouts. */
  remainingMs(now: number = this.#now()): number | null {
    return computeRemainingMs(this.#envelope?.deadline ?? null, this.#clockOffsetMs, now);
  }

  /** S30: called once when the server says this player's rematch room is ready (REMATCH_READY). */
  onRematchReady(listener: (invite: RematchInvite) => void): () => void {
    this.#rematchListeners.add(listener);
    return () => this.#rematchListeners.delete(listener);
  }

  onChange(listener: SessionListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Wire a room's messages/leave into this session and disable the SDK's native reconnection (ADR-0005 D3: rejoin is by our own token). Returns a detach function. */
  attach(room: RoomLike): () => void {
    room.reconnection.enabled = false;
    const off = room.onMessage('*', (type, payload) => this.handleMessage(String(type), payload));
    room.onLeave((code) => this.handleLeave(code));
    this.#connectionState = 'connected';
    this.#notify();
    return () => {
      if (typeof off === 'function') off();
    };
  }

  /** Dispatch one decoded server message. Exposed directly so tests can drive the session without a RoomLike double. */
  handleMessage(type: string, payload: unknown): void {
    switch (type) {
      case 'WELCOME':
        this.#handleWelcome(payload as WelcomeMessage);
        return;
      case 'VIEW':
        this.#handleView(payload as { envelope: Envelope });
        return;
      case 'REJECTED':
        this.#handleRejected(payload as RejectedMessage);
        return;
      case 'REMATCH_READY': {
        const msg = payload as RematchReadyMessage;
        if (typeof msg?.roomId !== 'string' || typeof msg.ticket !== 'string') return;
        for (const l of this.#rematchListeners) l({ roomId: msg.roomId, ticket: msg.ticket });
        return;
      }
      default:
        return; // REPLAY and anything else: outside Slice 3's required responsibilities (WELCOME/VIEW/REJECTED only)
    }
  }

  /** A room close/leave. The seat may still be reserved server-side (docs/SERVER_PROTOCOL.md §6) — the stored token is kept for a later rejoin. */
  handleLeave(_code: number): void {
    this.#connectionState = 'disconnected';
    this.#notify();
  }

  #handleWelcome(msg: WelcomeMessage): void {
    this.#playerId = msg.playerId;
    this.#tokenStore.set(msg.rejoinToken); // the only place a rejoin token is ever written
    this.#connectionState = 'connected';
    this.#notify();
  }

  #handleView(msg: { envelope: Envelope }): void {
    this.#envelope = msg.envelope; // WHOLESALE replacement — never merged with the previous envelope
    if (msg.envelope.deadline) this.#clockOffsetMs = computeClockOffset(msg.envelope.deadline.serverNow, this.#now());
    // docs/SERVER_PROTOCOL.md §6: rejoin tokens are revoked once the match reaches 'finished' — the existing protocol's own signal that rejoin is no longer valid.
    if (msg.envelope.presence.phase === 'finished') this.#tokenStore.clear();
    this.#connectionState = 'connected';
    this.#notify();
  }

  #handleRejected(msg: RejectedMessage): void {
    this.#lastRejected = msg;
    this.#notify();
  }

  #notify(): void {
    const snapshot = this.snapshot;
    for (const listener of this.#listeners) listener(snapshot);
  }
}
