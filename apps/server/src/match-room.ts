/**
 * Colyseus room adapter (Stage C-1). A thin bridge between Colyseus clients
 * and the transport-agnostic MatchSession:
 *
 *   Colyseus client ──join/messages──▶ MatchRoom ──▶ MatchSession ──▶ engine
 *                    ◀─ per-client send ─┘   (sink)
 *
 * The room holds NO game state: no Colyseus Schema, no `setState`, no shared
 * broadcast. Every VIEW/REJECTED/REPLAY message goes to exactly one client
 * (decision D1); the authoritative GameState never leaves MatchSession.
 * Timers live in MatchSession's injected Clock, not in Colyseus.
 */

import { Room, ServerError } from '@colyseus/core';
import type { Client } from '@colyseus/core';

import { RealClock } from './clock.ts';
import type { Clock } from './clock.ts';
import type { PlayerId } from './engine.ts';
import { MatchSession } from './match-session.ts';
import type { ServerMessage, WelcomeMessage } from './messages.ts';

/** Room creation options. `seed` is honoured only outside production (D5). */
export interface MatchRoomOptions {
  readonly seed?: number;
}

/** Join options: a display name for a fresh seat, or a rejoin token for a reserved one. */
export interface JoinOptions {
  readonly displayName?: string;
  readonly rejoinToken?: string;
}

/** Client → server message types accepted as Colyseus message types. */
const CLIENT_TYPES = new Set(['READY', 'START', 'COMMAND', 'NO_BID', 'GET_REPLAY']);

/** D6: the room closes this long after the match finishes (or earlier if everyone leaves). */
export const FINISHED_GRACE_MS = 60_000;

let roomCounter = 0;

export class MatchRoom extends Room {
  /** The authoritative host. Public for the focused adapter tests; never sent anywhere. */
  session!: MatchSession;

  readonly #clients = new Map<string, Client>();
  #gameClock!: Clock;
  #finishScheduled = false;

  /** Overridden by tests to inject a FakeClock. Production: real time. */
  protected createClock(): Clock {
    return new RealClock();
  }

  /** Whether a caller-supplied seed is honoured (D5: never in production). */
  protected seedAllowed(): boolean {
    return process.env['NODE_ENV'] !== 'production';
  }

  override onCreate(options: MatchRoomOptions = {}): void {
    this.maxClients = 4;
    this.autoDispose = true;
    this.#gameClock = this.createClock();
    const seed = this.seedAllowed() && typeof options.seed === 'number' && Number.isInteger(options.seed) ? options.seed : undefined;
    const matchId = this.roomId ?? `match-${++roomCounter}`;
    this.session = new MatchSession({
      matchId,
      clock: this.#gameClock,
      sink: (to, message) => this.deliver(to, message),
      ...(seed !== undefined ? { seed } : {}),
    });
    this.onMessage('*', (client: Client, type: string | number, message: unknown) => {
      this.handleClientMessage(client, String(type), message);
    });
  }

  /**
   * A fresh join takes a lobby seat; a join carrying a rejoin token rebinds a
   * reserved seat during play. Anything else is refused (the client receives
   * the ServerError; nothing is seated).
   */
  override onJoin(client: Client, options: JoinOptions = {}): void {
    // Register first so the envelope MatchSession emits during join/rejoin reaches this client.
    this.#clients.set(client.sessionId, client);
    const token = typeof options.rejoinToken === 'string' ? options.rejoinToken : null;
    if (token !== null) {
      const playerId = this.session.rejoin(client.sessionId, token);
      if (playerId === null) {
        this.#clients.delete(client.sessionId);
        throw new ServerError(4001, 'Rejoin refused.');
      }
      return;
    }
    const result = this.session.join(client.sessionId, typeof options.displayName === 'string' ? options.displayName : 'Player');
    if (!result.ok) {
      this.#clients.delete(client.sessionId);
      throw new ServerError(4002, result.reason === 'FULL' ? 'Room is full.' : 'The match has already started; use your rejoin token.');
    }
    const welcome: WelcomeMessage = { type: 'WELCOME', playerId: result.playerId, rejoinToken: result.token };
    client.send('WELCOME', welcome); // the only message that ever carries the token: to this client, once
  }

  /** Unconsented disconnect: the seat is reserved by MatchSession; timers keep running. Rejoin is by our own token. */
  override onDrop(client: Client): void {
    this.#unbind(client);
  }

  override onLeave(client: Client): void {
    this.#unbind(client);
  }

  override onDispose(): void {
    this.session.dispose();
    this.#clients.clear();
  }

  /**
   * Forward a client message to MatchSession. The Colyseus message type is our
   * message type; the payload carries the fields. Unknown types are handed to
   * the session's parser, which answers MALFORMED to seated senders.
   */
  handleClientMessage(client: Client, type: string, message: unknown): void {
    const fields = typeof message === 'object' && message !== null ? (message as Record<string, unknown>) : {};
    const raw = CLIENT_TYPES.has(type) ? { ...fields, type } : { type };
    this.session.handle(client.sessionId, raw);
  }

  /** Deliver one session message to the single client currently bound to that seat. */
  protected deliver(to: PlayerId, message: ServerMessage): void {
    const seat = this.session.seats.find((s) => s.playerId === to);
    if (!seat || seat.clientId === null) return;
    const client = this.#clients.get(seat.clientId);
    if (!client) return;
    client.send(message.type, message);
    if (this.session.roomPhase === 'finished' && !this.#finishScheduled) {
      this.#finishScheduled = true;
      this.#gameClock.setTimeout(() => {
        void this.disconnect();
      }, FINISHED_GRACE_MS);
    }
  }

  #unbind(client: Client): void {
    if (!this.#clients.has(client.sessionId)) return;
    this.#clients.delete(client.sessionId);
    this.session.leave(client.sessionId);
  }
}
