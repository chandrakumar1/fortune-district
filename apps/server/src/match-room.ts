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

import { ErrorCode, Room, ServerError, matchMaker } from '@colyseus/core';
import type { AuthContext, Client } from '@colyseus/core';

import { RealClock } from './clock.ts';
import type { Clock } from './clock.ts';
import type { PlayerId } from './engine.ts';
import { MatchSession, REMATCH_JOIN_MS } from './match-session.ts';
import type { RematchPlan } from './match-session.ts';
import { newRematchCredential } from './session.ts';
import { isOriginAllowed, readServerConfig } from './config.ts';
import type { ServerConfig } from './config.ts';
import { LOBBY_TIMEOUT_MS, MAX_ROOMS, MissingIpHeaderWarner, RoomCreationLimiter, clientIpDebugLine, resolveClientIp } from './limits.ts';
import { MatchMetrics } from './metrics.ts';

/**
 * S31: the process's deployment configuration and room-creation limiter, set by createMatchServer (server.ts).
 * Rooms constructed directly (adapter tests) fall back to a development configuration.
 */
let roomConfig: ServerConfig | null = null;
let roomLimiter = new RoomCreationLimiter();
/** S32: the playtest counters (metrics.ts) — anonymous counts and durations, in memory. */
let roomMetrics = new MatchMetrics();
/** S37: the throttled "TRUSTED_IP_HEADER missing" warning (limits.ts); fresh for each configured server. */
let missingIpHeaderWarner = new MissingIpHeaderWarner();
export function configureRooms(opts: { readonly config: ServerConfig; readonly limiter: RoomCreationLimiter; readonly metrics?: MatchMetrics }): void {
  roomConfig = opts.config;
  roomLimiter = opts.limiter;
  missingIpHeaderWarner = new MissingIpHeaderWarner();
  if (opts.metrics) roomMetrics = opts.metrics;
}
const activeConfig = (): ServerConfig => (roomConfig ??= readServerConfig({ PORT: '0' }));

/** S31: set on client-supplied room options by onAuth (always overwritten — a client cannot choose it): the creator's address. */
const CREATOR_ADDRESS = '__creatorAddress';
import type { RejectedMessage, RematchReadyMessage, ServerMessage, WelcomeMessage } from './protocol.ts';

/** Room creation options. `seed` is honoured only outside production (D5). `rematchKey`: S30, server-internal (see `pendingRematches`). */
export interface MatchRoomOptions {
  readonly seed?: number;
  readonly rematchKey?: string;
}

/** Join options: a display name for a fresh seat, a rejoin token for a reserved one, or (S30) a rematch ticket. */
export interface JoinOptions {
  readonly displayName?: string;
  readonly rejoinToken?: string;
  readonly rematchTicket?: string;
}

/**
 * S30: rematch rooms being created, keyed by a random server-side key passed in the room's creation options. A
 * client cannot forge one: an unknown key is ignored and the room is an ordinary lobby. Each entry holds the
 * single-use tickets (ticket → the display name that seat had) for the humans who accepted.
 */
interface PendingRematch {
  readonly plan: RematchPlan;
  readonly tickets: Map<string, string>;
}
const pendingRematches = new Map<string, PendingRematch>();

/**
 * S30: register a rematch room-to-be — a fresh room key and one single-use ticket per accepted human (by player id).
 * The key goes in the new room's creation options; each ticket to its player in REMATCH_READY.
 */
export function prepareRematch(plan: RematchPlan): { readonly key: string; readonly tickets: ReadonlyMap<string, string> } {
  const key = newRematchCredential();
  const tickets = new Map<string, string>(); // ticket → display name
  const byPlayer = new Map<string, string>(); // player id → ticket
  for (const h of plan.humans) {
    const ticket = newRematchCredential();
    tickets.set(ticket, h.displayName);
    byPlayer.set(h.playerId, ticket);
  }
  pendingRematches.set(key, { plan, tickets });
  return { key, tickets: byPlayer };
}

/** S30: after a rematch resolves, the finished room stays up at least this long — time for its players to move. */
export const REMATCH_HANDOVER_MS = 15_000;

/**
 * Client → server message types accepted as Colyseus message types.
 * `NO_BID` (v0.1) is retired, not retained — see protocol's `messages.ts`
 * header: engine-v2 has a real `PASS_BID` command, so declining a bid is
 * now an ordinary `COMMAND` message, not session-level metadata.
 */
const CLIENT_TYPES = new Set(['READY', 'START', 'COMMAND', 'GET_REPLAY', 'REMATCH']);

/** D6: the room closes this long after the match finishes. */
export const FINISHED_GRACE_MS = 60_000;

/** Boundary limits (Phase 3 closure). */
export const MAX_DISPLAY_NAME_LENGTH = 24;
export const MAX_MESSAGES_PER_SECOND = 30;

/**
 * Sanitise a client-supplied display name at the adapter boundary, before it
 * can reach MatchSession, MatchConfig (hence GameState), presence or the replay
 * record: trim → strip Unicode control characters → truncate to 24 UTF-16 code
 * units → trim again → "Player" if nothing is left. No other policy.
 */
export function sanitizeDisplayName(raw: unknown): string {
  if (typeof raw !== 'string') return 'Player';
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.trim().replace(/[\u0000-\u001F\u007F-\u009F]/g, '');
  const cut = cleaned.length > MAX_DISPLAY_NAME_LENGTH ? cleaned.slice(0, MAX_DISPLAY_NAME_LENGTH) : cleaned;
  const name = cut.trim();
  return name.length > 0 ? name : 'Player';
}

/**
 * Join refusals travel to the client as the ServerError's code. Colyseus reserves
 * 5xx (`ErrorCode`) and 4xxx (`CloseCode`); ours sit above both so they can never
 * be mistaken for a transport close code (the previous 4001/4002 collided with
 * CloseCode.SERVER_SHUTDOWN / WITH_ERROR).
 */
export const JOIN_ERROR = {
  /** Generic application failure, as Colyseus itself labels onJoin exceptions. */
  APPLICATION: ErrorCode.APPLICATION_ERROR,
  /** Rejoin token unknown, revoked, or its seat is still bound to a live client. */
  REJOIN_REFUSED: 5001,
  /** The lobby is full. */
  ROOM_FULL: 5002,
  /** The match has started; only a rejoin token can enter. */
  MATCH_STARTED: 5003,
  /** S30: a rematch room seats only the players it was made for — a valid, unused rematch ticket is required. */
  REMATCH_TICKET: 5004,
} as const;

/**
 * S31: refusals made during HTTP matchmaking (static onAuth / onCreate), before any WebSocket exists. Colyseus sends a
 * matchmaking error's code as the HTTP status, so these are real HTTP statuses (JOIN_ERROR's 5xxx codes are for
 * refusals at the WebSocket join, which travel as the join error's code instead).
 */
export const MATCHMAKE_REFUSAL = {
  /**
   * S37: production — a create whose options were not an object (so onAuth could not stamp the creator's address and
   * the room-creation limit could not count it), unless it is a server-made rematch room carrying a valid rematchKey.
   */
  MALFORMED: 400,
  /** The request's Origin is not in the server's allowlist (config.ts). */
  ORIGIN_REFUSED: 403,
  /** This address has created too many rooms recently (limits.ts ROOM_CREATION_LIMIT). */
  ROOM_LIMIT: 429,
  /** S37: the process already holds MAX_ROOMS rooms (limits.ts). */
  SERVER_FULL: 503,
} as const;

/** S37: rooms that passed onCreate and have not yet been disposed, in this process (against MAX_ROOMS). */
let liveRooms = 0;
export const liveRoomCount = (): number => liveRooms;

let roomCounter = 0;

export class MatchRoom extends Room {
  /** The authoritative host. Public for the focused adapter tests; never sent anywhere. */
  session!: MatchSession;

  readonly #clients = new Map<string, Client>();
  /** Messages for a client that is still joining: held until its WELCOME has gone out, so WELCOME is always first. */
  readonly #held = new Map<string, ServerMessage[]>();
  #gameClock!: Clock;
  #finishScheduled = false;
  /** S30: the finished room's disposal timer and when it fires (game clock) — pushed back while a rematch is gathered. */
  #finishTimer: ReturnType<Clock['setTimeout']> | null = null;
  #finishAt = 0;
  /** S30: in a rematch room, the unused tickets (ticket → display name). Null in an ordinary room. */
  #rematchTickets: Map<string, string> | null = null;
  /** S32: counters — when this room's match started (game clock), whether a second human was counted, rematch windows seen. */
  #matchStartedAt: number | null = null;
  #secondHumanCounted = false;
  #rematchWindowsCounted = 0;
  /** S37: whether this room holds one of the MAX_ROOMS slots (set in onCreate, released once in onDispose). */
  #countedLive = false;
  /** S37: the lobby timeout (LOBBY_TIMEOUT_MS after creation), until the match starts or the room is disposed. */
  #lobbyTimer: ReturnType<Clock['setTimeout']> | null = null;

  /** Overridden by tests to inject a FakeClock. Production: real time. */
  protected createClock(): Clock {
    return new RealClock();
  }

  /** Whether a caller-supplied seed is honoured (D5: never in production). */
  protected seedAllowed(): boolean {
    return process.env['NODE_ENV'] !== 'production';
  }

  /**
   * S31: every client matchmaking request (join, create, joinOrCreate, joinById) passes here first, with the HTTP
   * request's headers and address. The Origin must be allowed (config.ts); the address is stamped on the options so
   * that, if this request creates a room, onCreate can count it. Rooms the server creates itself (rematches) never
   * pass here and are never counted.
   */
  static override async onAuth(_token: string, options: unknown, context: AuthContext): Promise<boolean> {
    const config = activeConfig();
    if (!isOriginAllowed(context.headers.get('origin'), config)) throw new ServerError(MATCHMAKE_REFUSAL.ORIGIN_REFUSED, 'Origin not allowed.');
    // S37: never Colyseus's context.ip (X-Real-IP / leftmost X-Forwarded-For — both client-chosen); see limits.ts.
    const resolved = resolveClientIp(context.headers, config.trustedIpHeader);
    if (config.debugClientIp) console.info(clientIpDebugLine(context.headers, resolved, config.trustedIpHeader));
    if (config.trustedIpHeader && resolved.ip === null) {
      const warning = missingIpHeaderWarner.missing(config.trustedIpHeader); // S37: at most once a minute
      if (warning !== null) console.warn(warning);
    }
    if (typeof options === 'object' && options !== null) (options as Record<string, unknown>)[CREATOR_ADDRESS] = resolved.ip ?? 'unknown';
    return true;
  }

  override onCreate(options: MatchRoomOptions = {}): void {
    // S31: cap rooms created per client address (production only; a server-made rematch room carries no address).
    // (Read before the pending-rematch lookup below, which consumes the key.)
    const creator = (options as Record<string, unknown>)[CREATOR_ADDRESS];
    const createdForRematch = typeof options.rematchKey === 'string' && pendingRematches.has(options.rematchKey);
    const production = activeConfig().production;
    // S37: Colyseus hands onCreate a merged copy (always an object), so a client create whose options were not an
    // object shows here only as a missing address — onAuth stamps every object. Only a server-made rematch room
    // (valid rematchKey) may have none; anything else would escape the per-address count, so it is refused.
    if (production && typeof creator !== 'string' && !createdForRematch) throw new ServerError(MATCHMAKE_REFUSAL.MALFORMED, 'Malformed request.');
    // S37: the process-wide cap, checked before the per-address count so a refusal here costs the creator nothing. A
    // refused rematch room lands in createRematch's catch → session.rematchFailed().
    if (liveRooms >= MAX_ROOMS) throw new ServerError(MATCHMAKE_REFUSAL.SERVER_FULL, 'Server is full — try again shortly.');
    if (production && typeof creator === 'string' && !roomLimiter.tryCreate(creator)) {
      throw new ServerError(MATCHMAKE_REFUSAL.ROOM_LIMIT, 'Too many new rooms from your network — try again in a few minutes.');
    }
    liveRooms++;
    this.#countedLive = true;
    // S32: counted once the room is allowed to exist.
    roomMetrics.roomCreated(createdForRematch ? 'rematch' : typeof creator === 'string' ? 'player' : 'other');
    this.maxClients = 4;
    this.autoDispose = true;
    // Colyseus-enforced per-client rate limit: exceeding it forcibly closes that client (it may rejoin by token).
    this.maxMessagesPerSecond = MAX_MESSAGES_PER_SECOND;
    this.#gameClock = this.createClock();
    // S37: a lobby that never starts is closed LOBBY_TIMEOUT_MS after creation (cleared when the match starts).
    this.#lobbyTimer = this.#gameClock.setTimeout(() => {
      this.#lobbyTimer = null;
      if (this.session.roomPhase === 'lobby') void this.disconnect();
    }, LOBBY_TIMEOUT_MS);
    const seed = this.seedAllowed() && typeof options.seed === 'number' && Number.isInteger(options.seed) ? options.seed : undefined;
    const matchId = this.roomId ?? `match-${++roomCounter}`;
    // S30: a rematch room — known only by a server-made key. Hidden from matchmaking at once, and kept alive (not
    // auto-disposed while still empty) until its players arrive; the session starts it, or the join window ends.
    const pending = typeof options.rematchKey === 'string' ? pendingRematches.get(options.rematchKey) : undefined;
    if (pending && typeof options.rematchKey === 'string') {
      pendingRematches.delete(options.rematchKey);
      this.#rematchTickets = pending.tickets;
      this.autoDispose = false;
      void this.setPrivate(true).catch(() => {
        /* listing unavailable (standalone room in tests) */
      });
    }
    // The session's timers run through this wrapper so the adapter observes every
    // state change the session makes on its own (timeouts can finish a match with
    // nobody connected, when no envelope would ever be delivered).
    const observed: Clock = {
      now: () => this.#gameClock.now(),
      setTimeout: (fn, ms) =>
        this.#gameClock.setTimeout(() => {
          fn();
          this.#afterSessionActivity();
        }, ms),
      clearTimeout: (h) => this.#gameClock.clearTimeout(h),
    };
    this.session = new MatchSession({
      matchId,
      clock: observed,
      sink: (to, message) => this.deliver(to, message),
      ...(seed !== undefined ? { seed } : {}),
      onRematch: (plan) => void this.createRematch(plan),
      ...(pending ? { rematch: { expectedHumans: pending.plan.humans.length, botNames: pending.plan.botNames, seatCount: pending.plan.seatCount } } : {}),
    });
    if (pending) {
      // S30: if nobody holding a ticket ever arrives, close the empty room (the session starts it if anyone did).
      this.#gameClock.setTimeout(() => {
        if (this.session.roomPhase === 'lobby' && this.session.seats.length === 0) void this.disconnect();
      }, REMATCH_JOIN_MS + 1_000);
    }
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
        throw new ServerError(JOIN_ERROR.REJOIN_REFUSED, 'Rejoin refused.');
      }
      return;
    }
    // S30: a rematch room seats only ticket holders, each under the name their seat had (server-held, not client-sent).
    let displayName = sanitizeDisplayName(options.displayName);
    if (this.#rematchTickets) {
      const ticket = typeof options.rematchTicket === 'string' ? options.rematchTicket : null;
      const name = ticket !== null ? this.#rematchTickets.get(ticket) : undefined;
      if (ticket === null || name === undefined) {
        this.#clients.delete(client.sessionId);
        throw new ServerError(JOIN_ERROR.REMATCH_TICKET, 'This rematch is only for the players who were invited.');
      }
      this.#rematchTickets.delete(ticket);
      displayName = name;
    }
    // Hold this client's messages until WELCOME (the token) has been sent, so WELCOME is always its first message.
    this.#held.set(client.sessionId, []);
    const result = this.session.join(client.sessionId, displayName);
    if (!result.ok) {
      this.#clients.delete(client.sessionId);
      this.#held.delete(client.sessionId);
      if (result.reason === 'FULL') throw new ServerError(JOIN_ERROR.ROOM_FULL, 'Room is full.');
      throw new ServerError(JOIN_ERROR.MATCH_STARTED, 'The match has already started; use your rejoin token.');
    }
    const welcome: WelcomeMessage = { type: 'WELCOME', playerId: result.playerId, rejoinToken: result.token };
    client.send('WELCOME', welcome); // the only message that ever carries the token: to this client, once
    const held = this.#held.get(client.sessionId) ?? [];
    this.#held.delete(client.sessionId);
    for (const m of held) client.send(m.type, m);
    // S32: invite conversion — a player-made room in which a second human takes a seat before the match starts.
    if (!this.#secondHumanCounted && !this.#rematchTickets && this.session.roomPhase === 'lobby' && this.session.seats.filter((s) => s.controller === 'human').length >= 2) {
      this.#secondHumanCounted = true;
      roomMetrics.secondHumanJoined();
    }
    this.#afterSessionActivity(); // S30: a rematch room starts itself on its last arrival
  }

  /**
   * S30: a finished room's rematch resolved — create the new room (same room type, a server-made key, no seed: a
   * fresh one is drawn at start) and send each accepted human their ticket. If the room cannot be created, the
   * finished room's choice is reopened.
   */
  /** S30/S32: make the rematch room through the matchmaker (tests override this to stand in for a live matchmaker). */
  protected async createRematchRoom(rematchKey: string): Promise<{ readonly roomId: string }> {
    return matchMaker.createRoom(this.roomName, { rematchKey });
  }

  protected async createRematch(plan: RematchPlan): Promise<void> {
    const { key, tickets } = prepareRematch(plan);
    try {
      const listing = await this.createRematchRoom(key);
      roomMetrics.rematchAccepted(); // S32: resolved with at least one human coming, and the rematch room exists
      for (const [playerId, ticket] of tickets) {
        const seat = this.session.seats.find((s) => s.playerId === playerId);
        const client = seat?.clientId ? this.#clients.get(seat.clientId) : undefined;
        if (client) client.send('REMATCH_READY', { type: 'REMATCH_READY', roomId: listing.roomId, ticket } satisfies RematchReadyMessage);
      }
    } catch (err) {
      pendingRematches.delete(key);
      console.error(`[MatchRoom ${this.roomId}] rematch room could not be created:`, err);
      this.session.rematchFailed();
    }
  }

  /** Unconsented disconnect: the seat is reserved by MatchSession; timers keep running. Rejoin is by our own token. */
  override onDrop(client: Client): void {
    this.#unbind(client);
  }

  override onLeave(client: Client): void {
    this.#unbind(client);
  }

  #clearLobbyTimer(): void {
    if (this.#lobbyTimer !== null) this.#gameClock.clearTimeout(this.#lobbyTimer);
    this.#lobbyTimer = null;
  }

  override onDispose(): void {
    this.#clearLobbyTimer(); // S37: never left armed (a real 20-minute timer would also hold the process open)
    // S37: only a room that onCreate counted frees a slot (a refused one is disposed too, but was never counted).
    if (this.#countedLive) {
      this.#countedLive = false;
      liveRooms--;
    }
    // S31: a room refused in onCreate (room-creation limit) is disposed before it ever had a session.
    (this.session as MatchSession | undefined)?.dispose();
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
    // K-3: the replay record (which carries the seed) is available only once the match is finished.
    if (type === 'GET_REPLAY' && this.session.roomPhase !== 'finished') {
      const playerId = this.session.playerOf(client.sessionId);
      if (playerId !== null) client.send('REJECTED', { type: 'REJECTED', commandType: 'GET_REPLAY', code: 'WRONG_ROOM_PHASE', message: 'The replay is available once the match has finished.' } satisfies RejectedMessage);
      return;
    }
    this.session.handle(client.sessionId, raw);
    this.#afterSessionActivity();
  }

  #started = false;

  /**
   * Called after every client message and every session timer callback — the
   * only two ways the session's room phase can change.
   *
   * Lobby → playing (K-1, audit E): hide the room from joinOrCreate/join so
   * newcomers get a fresh lobby, and stop Colyseus from disposing the room
   * when every player is disconnected — seats and rejoin tokens stay valid
   * until the match finishes. lock() is deliberately NOT called: joinById
   * refuses locked rooms and our rejoin-token flow depends on it.
   *
   * Playing → finished (D6): arm the 60 s grace, after which the room
   * disconnects everyone and disposes — whether or not anyone is connected.
   */
  #afterSessionActivity(): void {
    const phase = this.session.roomPhase;
    if (!this.#started && phase !== 'lobby') {
      this.#started = true;
      this.#clearLobbyTimer(); // S37: a started match is never closed by the lobby timeout
      this.#matchStartedAt = this.#gameClock.now(); // S32
      roomMetrics.matchStarted(this.session.isRematchRoom);
      this.autoDispose = false;
      void this.setPrivate(true).catch(() => {
        /* listing unavailable (standalone room in tests): nothing to hide from */
      });
    }
    if (phase === 'finished' && !this.#finishScheduled) {
      this.#finishScheduled = true;
      roomMetrics.matchEnded(this.#matchStartedAt === null ? Number.NaN : this.#gameClock.now() - this.#matchStartedAt); // S32
      this.#scheduleFinish(this.#gameClock.now() + FINISHED_GRACE_MS);
    }
    // S32: each rematch window this room opens is one "Play again" offer.
    while (this.#rematchWindowsCounted < this.session.rematchWindowsOpened) {
      this.#rematchWindowsCounted++;
      roomMetrics.rematchOffered();
    }
    // S30: never close the finished room while a rematch is being gathered, or before its players have moved.
    const rematchEnds = this.session.rematchEndsAt;
    if (phase === 'finished' && rematchEnds !== null && this.#finishAt < rematchEnds + REMATCH_HANDOVER_MS) this.#scheduleFinish(rematchEnds + REMATCH_HANDOVER_MS);
  }

  #scheduleFinish(at: number): void {
    if (this.#finishTimer !== null) this.#gameClock.clearTimeout(this.#finishTimer);
    this.#finishAt = at;
    this.#finishTimer = this.#gameClock.setTimeout(
      () => {
        this.#finishTimer = null;
        void this.disconnect();
      },
      Math.max(0, at - this.#gameClock.now()),
    );
  }

  /** Deliver one session message to the single client currently bound to that seat. */
  protected deliver(to: PlayerId, message: ServerMessage): void {
    const seat = this.session.seats.find((s) => s.playerId === to);
    if (!seat || seat.clientId === null) return;
    const client = this.#clients.get(seat.clientId);
    if (!client) return;
    const held = this.#held.get(seat.clientId);
    if (held) {
      held.push(message);
      return;
    }
    client.send(message.type, message);
  }

  #unbind(client: Client): void {
    if (!this.#clients.has(client.sessionId)) return;
    this.#clients.delete(client.sessionId);
    this.#held.delete(client.sessionId);
    this.session.leave(client.sessionId);
  }
}
