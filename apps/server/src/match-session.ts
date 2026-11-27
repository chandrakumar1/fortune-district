/**
 * MatchSession — the server-side HOST for one match (Stage B plan §1–§7;
 * revised for Stage 3, the engine-v0.1 → engine-v2 live cutover).
 *
 * It owns the authoritative GameState and is the only thing that changes it,
 * and it does so in exactly one way: `state = applyCommand(state, cmd).state`.
 * Everything else it owns — lobby roster, ready flags, creator, presence,
 * deadline, timer epoch, the accepted command log — is session metadata and
 * lives OUTSIDE GameState (decisions 2, 7, 13).
 *
 * No Colyseus import: the room adapter (Stage D) feeds it client ids and raw
 * messages and delivers what the `sink` emits. Time comes only from the
 * injected Clock; expiry re-enters the engine as ordinary commands.
 *
 * **Stage 3 changes, summarized** (see each method's own comment for detail):
 * - engine-v2 has no `TURN_TIMED_OUT` command (S18b added a host-only `CLOSE_AUCTION`) and exports no
 *   timer-duration constants at all — this file now owns the default turn/
 *   auction window lengths itself (`DEFAULT_TURN_MS`/`DEFAULT_AUCTION_MS`,
 *   unchanged values, now server-owned rather than engine-owned), and on
 *   expiry it computes a real, locked-policy-compliant default command and
 *   submits THAT through the normal `submit()` path instead.
 * - `NO_BID` is gone: engine-v2's `PASS_BID` is a real command, so declining
 *   a bid is now an ordinary `COMMAND` message — `#noBid`/`#pendingActor`
 *   (the v0.1 host-close-detection machinery) are deleted outright, since
 *   S18b: auctions are ascending and the engine never closes one itself —
 *   this session runs the auction clock and submits CLOSE_AUCTION (see
 *   `#afterChange` and `#expire`).
 * - The `'obligation'` phase (new in v2) is timed out ONLY while the payer is
 *   disconnected (S9b): on expiry the server submits the host-only
 *   `LAPSE_OBLIGATION` — the unpaid remainder becomes debt; nothing is
 *   liquidated, pledged or drawn. A connected payer is never timed out there.
 *   See `#syncObligationTimer`.
 *
 * **S9c — bots.** The creator may START with `fillWithBots`: every remaining
 * seat (up to 4) is filled at that moment with a GREEDY bot seat (no client, no
 * rejoin token, counted as ready). After every accepted command, any bot that
 * owes a decision is scheduled through the injected Clock (BOT_DELAY_MS — a
 * roll waits ~1.5 s so humans can follow it); a newer state change cancels and
 * reschedules. When it fires, the bot decides from `projectForClient` — the
 * same stripped view a human client receives, never the match RNG or seed —
 * and its command goes through `submit()`, the one validated door every
 * human command uses. The normal timers stay armed as the safety net. No
 * takeover of an abandoned human seat (not approved).
 */

import { MAX_PLAYERS, MIN_PLAYERS, applyCommand as engineApplyCommand, createInitialState, hashState, highestBid, legalCommands, whoseDecision } from './engine.ts';
import type { ApplyResult, Command, GameEvent, GameState, MatchId, PlayerId } from './engine.ts';
import type { Clock, TimerHandle } from './clock.ts';
import { createBot as createSimulatorBot, decideFromView, liveBotSeed } from './bots.ts';
import type { Bot, BotKind } from './bots.ts';
import { buildEnvelope, projectForClient } from './envelope.ts';
import { parseClientCommand, parseClientMessage, stampCommand } from './protocol.ts';
import type { Deadline, Presence, PresencePlayer, RejectedMessage, RoomPhase, ServerMessage } from './protocol.ts';
import type { ReplayRecord } from './replay.ts';
import { SeatRegistry, newSeed } from './session.ts';
import type { RejoinToken, Seat, SeatBotKind } from './session.ts';

export type Sink = (to: PlayerId, message: ServerMessage) => void;

/**
 * Default decision/auction window lengths. engine-v2 exports neither — it
 * has no wall-clock concept at all (ADR-0004 is now even more literally
 * true than under v0.1). These are the same numeric values v0.1's
 * `TURN_TIMER_SECONDS`/`AUCTION_BID_WINDOW_SECONDS` used; only where they
 * live has changed.
 */
export const DEFAULT_TURN_MS = 20_000;
export const DEFAULT_AUCTION_MS = 8_000;
/**
 * S18b ascending auction clock: DEFAULT_AUCTION_MS (8 s) from opening, reset to AUCTION_BID_RESET_MS (5 s) by every
 * accepted bid. When it runs out the server submits the host-only CLOSE_AUCTION — the high bidder wins. It also
 * closes at once when nobody but the high bidder can still act (everyone else has dropped out).
 */
export const AUCTION_BID_RESET_MS = 5_000;

/**
 * S9c: how long a bot "thinks" before each decision — never instant, so the board's dice/movement presentation
 * stays followable. A roll is the slowest; buy/end are quicker. Several bots owing decisions at once (an auction,
 * trade responses) are staggered by BOT_STAGGER_MS. All far inside the turn/auction windows, which stay armed as
 * the safety net.
 */
export const BOT_DELAY_MS = { roll: 1500, buyOrDecline: 900, actions: 700, obligation: 900, auction: 900, trade: 900 } as const;
export const BOT_STAGGER_MS = 250;

/**
 * S14: which simulator bot plays a seat of each kind. A 'greedy' seat (the only kind, labelled `bot: true` in
 * presence) is played by the improved greedy heuristic, StrongGreedyBot ('strong-greedy') — the simulator's plain
 * 'greedy' (GreedyBot) is kept unchanged there as the measurement baseline.
 */
export const LIVE_BOT_KIND = { greedy: 'strong-greedy' } as const satisfies Record<SeatBotKind, BotKind>;

/**
 * S11: after a bot's own move, its post-landing decision (buy, decline, develop — anything it owes in that same
 * turn after the roll) waits at least BOT_LANDING_BASE_MS + BOT_LANDING_PER_TILE_MS × tiles moved, measured from
 * the instant the move was applied. Server-owned pacing, not a read of any client state: it is a stated timing
 * contract with the client's opponent-move presentation (settle wobble + DICE_SETTLE_HOLD_MS + squash +
 * MOVE_STEP_MS per tile). See docs/SERVER_PROTOCOL.md, "Bot pacing". Pre-roll decisions are unchanged.
 */
/**
 * S16: 700 → 550 ms, following the client's DICE_SETTLE_HOLD_MS (400 → 250). S17b: 550 → 670 ms — the pre-walk
 * squash is 220 ms (110 out + 110 back), not 110, so an opponent's move is 730 + 120 × tiles on screen; with
 * 670 + 150 × tiles the pause now covers every roll (equal at a roll of 2: 970 ms), not only 6+ tiles.
 */
export const BOT_LANDING_BASE_MS = 670;
export const BOT_LANDING_PER_TILE_MS = 150;
export function botLandingPauseMs(tilesMoved: number): number {
  return BOT_LANDING_BASE_MS + BOT_LANDING_PER_TILE_MS * tilesMoved;
}

/**
 * S30 — rematch. In a FINISHED room, the first "Play again" (REMATCH accept) opens a window of REMATCH_WINDOW_MS. It
 * resolves as soon as every still-connected human has accepted, or when the window ends, with whoever accepted —
 * nobody who clicked waits longer than the window. Leaving (or withdrawing) counts as not coming. Resolving hands a
 * RematchPlan to the adapter, which creates a NEW room and moves the accepted humans there.
 *
 * In that new room (`rematch` set), each human is seated by a single-use ticket and is ready at once; the match
 * starts itself when every expected human has joined, or REMATCH_JOIN_MS after the room was created with whoever
 * arrived. Seats carry over: the previous bots (same names) plus a bot for every human who is not coming, up to the
 * previous seat count. A new seed is drawn at start as always, so the engine's seat shuffle and dice differ.
 */
export const REMATCH_WINDOW_MS = 15_000;
export const REMATCH_JOIN_MS = 10_000;

export interface RematchPlan {
  /** The humans who accepted and are still connected, in seat order. */
  readonly humans: readonly { readonly playerId: PlayerId; readonly displayName: string }[];
  /** The previous match's bot seats, by display name — they come back as bots. */
  readonly botNames: readonly string[];
  /** The previous match's seat count: the rematch is filled with bots up to it. */
  readonly seatCount: number;
}

interface RematchGathering {
  readonly accepted: Set<PlayerId>;
  readonly endsAt: number;
  timer: TimerHandle | null;
  starting: boolean;
}

/** S30: a rematch room's setup (from the finished room's RematchPlan). */
export interface RematchSetup {
  readonly expectedHumans: number;
  readonly botNames: readonly string[];
  readonly seatCount: number;
}

export interface MatchSessionOptions {
  readonly matchId: MatchId;
  readonly clock: Clock;
  readonly sink: Sink;
  /** Fixed seed (tests / non-production). Production leaves it undefined → crypto seed at START. */
  readonly seed?: number;
  readonly turnMs?: number;
  readonly auctionMs?: number;
  /** S18b: the auction clock after each new bid (default AUCTION_BID_RESET_MS). */
  readonly auctionBidMs?: number;
  /** The reducer; tests inject a counting wrapper to prove every state change passes through it. */
  readonly applyCommand?: (state: GameState, command: Command) => ApplyResult;
  /** S9c: bot factory (tests inject a spy). Production: the simulator's engine-v2 bots. */
  readonly createBot?: (kind: SeatBotKind, playerId: PlayerId, seed: number) => Bot;
  /** S30: called once when a finished room's rematch resolves; the adapter creates the new room. */
  readonly onRematch?: (plan: RematchPlan) => void;
  /** S30: this session is a rematch room — humans arrive by ticket, ready; it starts itself. */
  readonly rematch?: RematchSetup;
  readonly rematchWindowMs?: number;
  readonly rematchJoinMs?: number;
}

export type JoinResult = { readonly ok: true; readonly playerId: PlayerId; readonly token: RejoinToken } | { readonly ok: false; readonly reason: 'FULL' | 'NOT_IN_LOBBY' };

export class MatchSession {
  readonly matchId: MatchId;
  readonly #clock: Clock;
  readonly #sink: Sink;
  readonly #apply: (state: GameState, command: Command) => ApplyResult;
  readonly #turnMs: number;
  readonly #auctionMs: number;
  readonly #auctionBidMs: number;
  readonly #fixedSeed: number | undefined;
  readonly #createBot: (kind: SeatBotKind, playerId: PlayerId, seed: number) => Bot;

  // ---- authoritative (engine-owned) ----
  #state: GameState | null = null;
  #seed: number | null = null;
  readonly #commandLog: Command[] = [];

  // ---- session metadata (outside GameState) ----
  readonly #seats = new SeatRegistry();
  readonly #ready = new Set<PlayerId>();
  #creator: PlayerId | null = null;
  #roomPhase: RoomPhase = 'lobby';
  #deadline: Deadline | null = null;
  #timer: TimerHandle | null = null;
  #epoch = 0;
  #disposed = false;

  // ---- S9c: bots (session metadata, outside GameState) ----
  readonly #bots = new Map<PlayerId, Bot>();
  /** Pending bot decisions, one per bot (S19: kept, not restarted, when another player merely trades off-turn). */
  readonly #botTimers = new Map<PlayerId, TimerHandle>();
  #botEpoch = 0;
  /**
   * Rounds (`round:player`) in which a bot has already had its trade-proposal opportunity. S19: trading is no longer
   * confined to the proposer's own turn, so the bot cap is stated per ROUND — at most one proposal per bot per round,
   * so three bots can never flood a human. (Bots still take that opportunity on their own action step.)
   */
  readonly #botTradeRounds = new Set<string>();
  /** S11: the last bot move — its turn (`round:turnInRound:player`) and the earliest instant its post-landing decision may fire. */
  #botLanding: { readonly turnKey: string; readonly playerId: PlayerId; readonly notBefore: number } | null = null;

  // ---- S30: rematch (session metadata, outside GameState) ----
  readonly #onRematch: ((plan: RematchPlan) => void) | undefined;
  readonly #rematchWindowMs: number;
  readonly #rematchSetup: RematchSetup | undefined;
  /** In a finished room: the rematch being gathered (null until someone asks). */
  #rematch: RematchGathering | null = null;
  /** In a rematch room: the join window. */
  #rematchJoinTimer: TimerHandle | null = null;
  /** S32: how many rematch windows this finished room has opened (for the adapter's counters). */
  #rematchWindowsOpened = 0;

  constructor(opts: MatchSessionOptions) {
    this.matchId = opts.matchId;
    this.#clock = opts.clock;
    this.#sink = opts.sink;
    this.#apply = opts.applyCommand ?? engineApplyCommand;
    this.#turnMs = opts.turnMs ?? DEFAULT_TURN_MS;
    this.#auctionMs = opts.auctionMs ?? DEFAULT_AUCTION_MS;
    this.#auctionBidMs = opts.auctionBidMs ?? AUCTION_BID_RESET_MS;
    this.#fixedSeed = opts.seed;
    this.#createBot = opts.createBot ?? ((kind, playerId, seed) => createSimulatorBot(LIVE_BOT_KIND[kind], playerId, seed));
    this.#onRematch = opts.onRematch;
    this.#rematchWindowMs = opts.rematchWindowMs ?? REMATCH_WINDOW_MS;
    this.#rematchSetup = opts.rematch;
    if (this.#rematchSetup) {
      // S30: never wait for a ticket holder who does not arrive — start with whoever has, once the window ends.
      this.#rematchJoinTimer = this.#clock.setTimeout(() => {
        this.#rematchJoinTimer = null;
        if (!this.#disposed && this.#roomPhase === 'lobby' && this.#seats.size > 0) this.#startRematch();
      }, opts.rematchJoinMs ?? REMATCH_JOIN_MS);
    }
  }

  /** S30: when the rematch window being gathered in this finished room closes (server clock), or null. */
  get rematchEndsAt(): number | null {
    return this.#rematch && !this.#rematch.starting ? this.#rematch.endsAt : null;
  }

  /** S32: rematch windows opened in this room so far — counted even when one resolves at once (a lone human). */
  get rematchWindowsOpened(): number {
    return this.#rematchWindowsOpened;
  }

  /** S30: whether this is a rematch room (seats by ticket only). */
  get isRematchRoom(): boolean {
    return this.#rematchSetup !== undefined;
  }

  // ---------------------------------------------------------------------------
  // Read-only introspection (tests, adapter)
  // ---------------------------------------------------------------------------

  get roomPhase(): RoomPhase {
    return this.#roomPhase;
  }

  get creator(): PlayerId | null {
    return this.#creator;
  }

  get deadline(): Deadline | null {
    return this.#deadline;
  }

  get epoch(): number {
    return this.#epoch;
  }

  get commandCount(): number {
    return this.#commandLog.length;
  }

  get seats(): readonly Seat[] {
    return this.#seats.seats;
  }

  /** Fingerprint of the authoritative state; null before START. */
  stateHash(): string | null {
    return this.#state ? hashState(this.#state) : null;
  }

  /** Events so far (authoritative log; tests compare it with the replay). */
  eventLog(): readonly GameEvent[] {
    return this.#state ? this.#state.eventLog : [];
  }

  playerOf(clientId: string): PlayerId | null {
    return this.#seats.playerOf(clientId);
  }

  presence(): Presence {
    const players: Record<PlayerId, PresencePlayer> = {};
    for (const s of this.#seats.seats) {
      // S9c: a bot seat is always "connected" (the server plays it) and is always labelled `bot: true`.
      players[s.playerId] =
        s.controller === 'bot'
          ? { displayName: s.displayName, connected: true, ready: this.#ready.has(s.playerId), bot: true }
          : { displayName: s.displayName, connected: s.clientId !== null, ready: this.#ready.has(s.playerId) };
    }
    const r = this.#rematch;
    if (this.#roomPhase === 'finished' && r) {
      return { phase: this.#roomPhase, creator: this.#creator, players, rematch: { accepted: this.#seats.seats.filter((s) => r.accepted.has(s.playerId)).map((s) => s.playerId), endsAt: r.endsAt, serverNow: this.#clock.now(), starting: r.starting } };
    }
    return { phase: this.#roomPhase, creator: this.#creator, players };
  }

  /** Replay record: seed + players + accepted engine commands only (no tokens, presence, timings, session messages). */
  record(): ReplayRecord | null {
    if (!this.#state || this.#seed === null) return null;
    return { matchId: this.matchId, seed: this.#seed, players: this.#state.config.players, commands: [...this.#commandLog] };
  }

  // ---------------------------------------------------------------------------
  // Lifecycle: join / leave / rejoin
  // ---------------------------------------------------------------------------

  /** Lobby only. Returns the rejoin token exactly once; the adapter sends it in WELCOME. */
  join(clientId: string, displayName: string): JoinResult {
    if (this.#roomPhase !== 'lobby') return { ok: false, reason: 'NOT_IN_LOBBY' };
    const allocated = this.#seats.allocate(clientId, displayName.trim() || 'Player');
    if (!allocated) return { ok: false, reason: 'FULL' };
    if (this.#creator === null) this.#creator = allocated.seat.playerId;
    if (this.#rematchSetup) {
      // S30: a rematch seat is ready on arrival; the match starts itself once every expected human is here.
      this.#ready.add(allocated.seat.playerId);
      if (this.#seats.size >= this.#rematchSetup.expectedHumans) {
        this.#startRematch();
        return { ok: true, playerId: allocated.seat.playerId, token: allocated.token };
      }
    }
    this.#broadcast();
    return { ok: true, playerId: allocated.seat.playerId, token: allocated.token };
  }

  /** Rejoin with a token: rebinds the seat and resends that player's current envelope. */
  rejoin(clientId: string, token: RejoinToken): PlayerId | null {
    if (this.#roomPhase === 'finished') return null;
    const seat = this.#seats.rejoin(clientId, token);
    if (!seat) return null;
    this.#syncObligationTimer(); // S9b: a payer who comes back gets their obligation back, untimed
    this.#broadcast(); // presence changed for everyone; the rejoiner gets their view + live deadline
    return seat.playerId;
  }

  /**
   * A client went away. In the lobby the seat is freed (D4); during play the
   * seat stays reserved and the timers keep running (decision 3). S9b: if the
   * leaver owes a pending obligation, its absent-payer window starts now.
   */
  leave(clientId: string): void {
    const playerId = this.#seats.unbind(clientId);
    if (playerId === null) return;
    if (this.#roomPhase === 'lobby') {
      this.#seats.release(playerId);
      this.#ready.delete(playerId);
      if (this.#creator === playerId) this.#creator = this.#seats.seats[0]?.playerId ?? null;
    }
    if (this.#roomPhase === 'finished' && this.#rematch && !this.#rematch.starting) {
      // S30: leaving a finished room is not coming to the rematch; it may also mean everyone left has now answered.
      this.#rematch.accepted.delete(playerId);
      if (!this.#resolveRematchIfAnswered()) this.#broadcast();
      return;
    }
    this.#syncObligationTimer();
    this.#broadcast();
  }

  /** Room disposal: stop the timer; nothing else to release. */
  dispose(): void {
    this.#disposed = true;
    this.#clearTimer();
    this.#cancelBotTimers();
    if (this.#rematch?.timer) this.#clock.clearTimeout(this.#rematch.timer);
    if (this.#rematchJoinTimer) this.#clock.clearTimeout(this.#rematchJoinTimer);
  }

  /** S30: the adapter could not create the rematch room — reopen the finished room's choice (nothing was moved). */
  rematchFailed(): void {
    if (!this.#rematch) return;
    if (this.#rematch.timer) this.#clock.clearTimeout(this.#rematch.timer);
    this.#rematch = null;
    this.#broadcast();
  }

  // ---------------------------------------------------------------------------
  // Messages from clients
  // ---------------------------------------------------------------------------

  handle(clientId: string, raw: unknown): void {
    const playerId = this.#seats.playerOf(clientId);
    const msg = parseClientMessage(raw);
    if (!msg) {
      if (playerId) this.#reject(playerId, '?', 'MALFORMED', 'Unrecognised message.');
      return;
    }
    if (!playerId) return; // unseated clients are ignored (the adapter should not let this happen)

    switch (msg.type) {
      case 'READY':
        if (this.#roomPhase !== 'lobby') return this.#reject(playerId, 'READY', 'WRONG_ROOM_PHASE', 'The match has already started.');
        if (msg.ready) this.#ready.add(playerId);
        else this.#ready.delete(playerId);
        return this.#broadcast();

      case 'START':
        return this.#start(playerId, msg.fillWithBots === true);

      case 'COMMAND': {
        if (this.#roomPhase !== 'playing') return this.#reject(playerId, 'COMMAND', 'WRONG_ROOM_PHASE', 'No match in progress.');
        const parsed = parseClientCommand(msg.command);
        if (!parsed) {
          const t = typeof msg.command === 'object' && msg.command !== null ? String((msg.command as { type?: unknown }).type ?? '?') : '?';
          // START_MATCH, LAPSE_OBLIGATION (S9b) and CLOSE_AUCTION (S18b) are
          // engine-v2's host-only commands (there is still no TURN_TIMED_OUT).
          const hostOnly = t === 'START_MATCH' || t === 'LAPSE_OBLIGATION' || t === 'CLOSE_AUCTION';
          return this.#reject(playerId, t, hostOnly ? 'HOST_ONLY' : 'MALFORMED', hostOnly ? 'That command is issued by the server only.' : 'Malformed command.');
        }
        this.submit(stampCommand(parsed, playerId));
        return;
      }

      case 'GET_REPLAY': {
        const record = this.record();
        if (record) this.#sink(playerId, { type: 'REPLAY', record });
        return;
      }

      case 'REMATCH':
        return this.#rematchAnswer(playerId, msg.accept);
    }
  }

  // ---------------------------------------------------------------------------
  // S30: rematch
  // ---------------------------------------------------------------------------

  #rematchAnswer(playerId: PlayerId, accept: boolean): void {
    if (this.#roomPhase !== 'finished') return this.#reject(playerId, 'REMATCH', 'WRONG_ROOM_PHASE', 'A rematch can be asked for once the match has finished.');
    if (!this.#onRematch) return this.#reject(playerId, 'REMATCH', 'WRONG_ROOM_PHASE', 'Rematches are not available here.');
    const r = this.#rematch;
    if (r?.starting) return; // already on its way
    if (!accept) {
      if (!r) return;
      r.accepted.delete(playerId);
      if (r.accepted.size === 0) {
        if (r.timer) this.#clock.clearTimeout(r.timer);
        this.#rematch = null; // nobody wants it any more
      }
      return this.#broadcast();
    }
    if (!r) {
      const endsAt = this.#clock.now() + this.#rematchWindowMs;
      const opened: RematchGathering = { accepted: new Set([playerId]), endsAt, timer: null, starting: false };
      opened.timer = this.#clock.setTimeout(() => {
        opened.timer = null;
        if (this.#rematch === opened && !opened.starting && !this.#disposed) this.#resolveRematch();
      }, this.#rematchWindowMs);
      this.#rematch = opened;
      this.#rematchWindowsOpened++;
    } else {
      r.accepted.add(playerId);
    }
    if (!this.#resolveRematchIfAnswered()) this.#broadcast();
  }

  /** Every still-connected human has accepted → resolve now. Returns whether it resolved (or was dropped). */
  #resolveRematchIfAnswered(): boolean {
    const r = this.#rematch;
    if (!r || r.starting) return false;
    const connected = this.#seats.seats.filter((s) => s.controller === 'human' && s.clientId !== null);
    const coming = connected.filter((s) => r.accepted.has(s.playerId));
    if (coming.length === 0) {
      if (r.timer) this.#clock.clearTimeout(r.timer);
      this.#rematch = null; // everyone who asked has gone
      this.#broadcast();
      return true;
    }
    if (coming.length < connected.length) return false;
    this.#resolveRematch();
    return true;
  }

  #resolveRematch(): void {
    const r = this.#rematch;
    if (!r || r.starting || !this.#onRematch) return;
    const humans = this.#seats.seats.filter((s) => s.controller === 'human' && s.clientId !== null && r.accepted.has(s.playerId));
    if (humans.length === 0) {
      this.#rematch = null;
      return this.#broadcast();
    }
    if (r.timer) this.#clock.clearTimeout(r.timer);
    r.timer = null;
    r.starting = true;
    this.#broadcast();
    this.#onRematch({
      humans: humans.map((s) => ({ playerId: s.playerId, displayName: s.displayName })),
      botNames: this.#seats.seats.filter((s) => s.controller === 'bot').map((s) => s.displayName),
      seatCount: this.#seats.size,
    });
  }

  /** S30 (rematch room): the previous bots by name, then a bot for each human not coming, up to the seat count; then the ordinary start. */
  #startRematch(): void {
    const setup = this.#rematchSetup;
    if (!setup || this.#roomPhase !== 'lobby' || this.#creator === null) return;
    if (this.#rematchJoinTimer) {
      this.#clock.clearTimeout(this.#rematchJoinTimer);
      this.#rematchJoinTimer = null;
    }
    const names = new Set(this.#seats.seats.map((s) => s.displayName));
    const queue = [...setup.botNames];
    const target = Math.min(MAX_PLAYERS, Math.max(setup.seatCount, MIN_PLAYERS));
    while (this.#seats.size < target) {
      let name = queue.shift();
      if (name === undefined || names.has(name)) {
        let n = 1;
        while (names.has(`Bot ${n}`)) n++;
        name = `Bot ${n}`;
      }
      const bot = this.#seats.addBot('greedy', name);
      if (!bot) break;
      names.add(name);
      this.#ready.add(bot.playerId);
    }
    this.#start(this.#creator, false);
  }

  // ---------------------------------------------------------------------------
  // The one door into the engine
  // ---------------------------------------------------------------------------

  /**
   * Apply a fully-stamped command. Accepted → new state, log entry, timers,
   * envelopes. Refused → REJECTED to `command.by` (if a player) and nothing
   * else changes: not the state, log, deadline or epoch (requirement 13).
   */
  submit(command: Command): boolean {
    if (!this.#state || this.#disposed) return false;
    const result = this.#apply(this.#state, command);
    if (!result.ok) {
      if (command.by !== 'host') this.#reject(command.by, command.type, result.error.code, result.error.message);
      return false;
    }
    const offTurnTrade = isOffTurnTrade(this.#state, command);
    this.#state = result.state;
    this.#commandLog.push(command);
    this.#noteBotLanding(command, result.events);
    this.#afterChange(result.events, offTurnTrade);
    this.#scheduleBots(offTurnTrade);
    return true;
  }

  // ---------------------------------------------------------------------------
  // Internals
  // ---------------------------------------------------------------------------

  #start(playerId: PlayerId, fillWithBots = false): void {
    if (this.#roomPhase !== 'lobby') return this.#reject(playerId, 'START', 'WRONG_ROOM_PHASE', 'The match has already started.');
    if (playerId !== this.#creator) return this.#reject(playerId, 'START', 'NOT_CREATOR', 'Only the room creator can start the match.');
    // S9c: fill every remaining seat with a bot — at START only, never in the lobby (so matchmaking never routes a
    // human into a room whose seats are secretly taken). Every seated human must still be ready; bots always are.
    const addedBots: PlayerId[] = [];
    if (fillWithBots) {
      const waiting = this.#seats.seats.filter((s) => !this.#ready.has(s.playerId));
      if (waiting.length) return this.#reject(playerId, 'START', 'NOT_READY', `Waiting for: ${waiting.map((s) => s.displayName).join(', ')}.`);
      while (this.#seats.size < MAX_PLAYERS) {
        const n = this.#seats.seats.filter((s) => s.controller === 'bot').length + 1;
        const bot = this.#seats.addBot('greedy', `Bot ${n}`);
        if (!bot) break;
        this.#ready.add(bot.playerId);
        addedBots.push(bot.playerId);
      }
    }
    const seats = this.#seats.seats;
    if (seats.length < MIN_PLAYERS) return this.#reject(playerId, 'START', 'NOT_READY', `Need at least ${MIN_PLAYERS} players.`);
    const notReady = seats.filter((s) => !this.#ready.has(s.playerId));
    if (notReady.length) return this.#reject(playerId, 'START', 'NOT_READY', `Waiting for: ${notReady.map((s) => s.displayName).join(', ')}.`);

    this.#seed = this.#fixedSeed ?? newSeed();
    this.#state = createInitialState({ matchId: this.matchId, seed: this.#seed, players: seats.map((s) => ({ id: s.playerId, displayName: s.displayName })) });
    this.#roomPhase = 'playing';
    // S9c: one bot per bot seat, each seeded from the match seed (reproducible from the seed alone).
    for (const s of seats) if (s.controller === 'bot') this.#bots.set(s.playerId, this.#createBot(s.botKind ?? 'greedy', s.playerId, liveBotSeed(this.#seed, s.playerId)));
    // START_MATCH is command #1 of the replay record; the engine performs the seeded seat shuffle.
    // This is unchanged from v0.1: engine-v2's START_MATCH is still host-only,
    // still legal only from `phase.kind === 'lobby'`, and the server still
    // dispatches it itself rather than a client ever sending it — the
    // existing authority model (host, not client, triggers the actual
    // engine transition) carries over unchanged.
    if (!this.submit({ type: 'START_MATCH', by: 'host' })) {
      // Cannot happen with a valid lobby; keep the invariant "playing ⇒ started" honest.
      this.#state = null;
      this.#seed = null;
      this.#roomPhase = 'lobby';
      this.#bots.clear();
      for (const id of addedBots) {
        this.#seats.release(id);
        this.#ready.delete(id);
      }
      this.#reject(playerId, 'START', 'WRONG_ROOM_PHASE', 'The engine refused to start the match.');
    }
  }

  /**
   * Choose the deterministic, LOCKED-policy-safe default command for a
   * timed-out ACTIVE player's own turn-step decision. Never invents a new
   * engine command and never picks anything other than the one safe default
   * per step kind — `legalCommands` is used only to fetch the exact,
   * correctly-shaped command object (with its real `tileIndex` etc.), not to
   * pick among alternatives. Returns null if, somehow, the intended default
   * is not currently legal (defensive; should be unreachable in real play —
   * see this method's call site for what happens if it ever is).
   */
  #safeTurnDefault(state: GameState, activePlayer: PlayerId): Command | null {
    if (state.phase.kind !== 'turn' || state.phase.activePlayer !== activePlayer) return null;
    const step = state.phase.step;
    const preferred: Command['type'] = step.kind === 'roll' ? 'ADVANCE' : step.kind === 'buy_or_decline' ? 'DECLINE_DISTRICT' : 'END_TURN';
    const legal = legalCommands(state, activePlayer);
    return legal.find((c) => c.type === preferred) ?? null;
  }

  #afterChange(events: readonly GameEvent[], offTurnTrade = false): void {
    const s = this.#state;
    if (!s) return;

    if (s.phase.kind === 'ended') {
      this.#clearTimer();
      this.#deadline = null;
      this.#roomPhase = 'finished';
      this.#seats.revokeAll();
      this.#broadcast();
      return;
    }

    if (s.phase.kind === 'obligation') {
      // LOCKED timeout policy: never automatically DRAW_EMERGENCY_CREDIT,
      // PLEDGE_DISTRICT, or LIQUIDATE_DEVELOPMENT on the player's behalf —
      // every PLAYER command legal in this phase is one of those rescue
      // steps. S9b: a connected payer is never timed out here and may take as
      // long as they need; an ABSENT payer's window lapses the obligation
      // (the remainder becomes debt), so an abandoned match still finishes.
      this.#syncObligationTimer();
      this.#broadcast();
      return;
    }

    if (s.phase.kind === 'auction') {
      // S18b: nobody but the high bidder (if any) can still act — close now rather than wait out the clock.
      const phase = s.phase;
      const high = highestBid(phase);
      if (phase.eligible.every((id) => phase.passed.includes(id) || high?.bidder === id)) {
        this.submit({ type: 'CLOSE_AUCTION', by: 'host', tileIndex: phase.tileIndex });
        return;
      }
      const opened = events.some((e) => e.type === 'AUCTION_OPENED');
      const bid = events.some((e) => e.type === 'BID_SUBMITTED');
      if (opened || this.#deadline === null || this.#deadline.kind !== 'auction') this.#arm('auction', null, this.#auctionMs);
      else if (bid) this.#arm('auction', null, this.#auctionBidMs); // every new bid resets the clock
    } else if (s.phase.kind === 'turn') {
      const key = `${s.nextSeq}:${s.phase.activePlayer}`;
      // S19: a trade made by someone other than the active player (now possible at any step) never restarts the
      // active player's clock — otherwise repeated off-turn proposals could stall an absent player's turn forever.
      if (offTurnTrade && this.#deadline?.kind === 'turn' && this.#deadline.actor === s.phase.activePlayer) this.#armedKey = key;
      else if (this.#armedKey !== key) this.#arm('turn', s.phase.activePlayer, this.#turnMs, key);
    }
    this.#broadcast();
  }

  #armedKey: string | null = null;

  /**
   * S9b: the obligation phase is timed ONLY while the payer is disconnected. Absent → arm a window (the normal
   * decision length) that submits LAPSE_OBLIGATION on expiry; present → no timer at all. Called whenever the
   * obligation phase is entered or continues, and whenever any seat leaves or rejoins during play. Re-arming is
   * keyed per obligation, so an unrelated update never restarts a running window.
   */
  #syncObligationTimer(): void {
    const s = this.#state;
    if (!s || s.phase.kind !== 'obligation' || this.#roomPhase !== 'playing') return;
    const { payer, tileIndex, amountRemaining } = s.phase;
    if (this.#seats.seat(payer)?.clientId === null) {
      const key = `obligation:${payer}:${tileIndex}:${amountRemaining}`;
      if (this.#armedKey !== key) this.#arm('obligation', payer, this.#turnMs, key);
    } else {
      this.#clearTimer();
      this.#deadline = null;
    }
  }

  #arm(kind: 'turn' | 'auction' | 'obligation', actor: PlayerId | null, ms: number, key: string | null = null): void {
    this.#clearTimer();
    const epoch = ++this.#epoch;
    this.#armedKey = key;
    const now = this.#clock.now();
    // The wire Deadline has no 'obligation' kind; an absent payer's obligation window is their own decision window, so it is sent as 'turn'.
    this.#deadline = { kind: kind === 'auction' ? 'auction' : 'turn', actor, endsAt: now + ms, totalMs: ms, serverNow: now };
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      if (epoch !== this.#epoch || this.#disposed) return; // stale: the decision already happened
      this.#expire(kind);
    }, ms);
  }

  /**
   * Turn expiry: submit the one locked-policy-safe default for whatever the
   * active player's step currently is. If it is somehow not legal (should
   * be unreachable — every step kind always offers its own default
   * unconditionally, per `legalCommands`), this is reported loudly rather
   * than silently forcing an illegal command or guessing a different one.
   *
   * Obligation expiry (S9b): LAPSE_OBLIGATION, and only while the payer is
   * still disconnected — see `#syncObligationTimer`.
   *
   * Auction expiry (S18b): the clock ran out with no new bid — submit the
   * host-only CLOSE_AUCTION; the high bidder (if any) wins and pays.
   */
  #expire(kind: 'turn' | 'auction' | 'obligation'): void {
    const s = this.#state;
    if (!s) return;
    if (kind === 'obligation') {
      // S9b: only ever for a payer who is STILL absent (a rejoin clears the timer, but check again regardless).
      if (s.phase.kind === 'obligation' && this.#seats.seat(s.phase.payer)?.clientId === null) this.submit({ type: 'LAPSE_OBLIGATION', by: 'host' });
      return;
    }
    if (kind === 'auction' && s.phase.kind === 'auction') {
      this.submit({ type: 'CLOSE_AUCTION', by: 'host', tileIndex: s.phase.tileIndex });
      return;
    }
    if (kind === 'turn' && s.phase.kind === 'turn') {
      const cmd = this.#safeTurnDefault(s, s.phase.activePlayer);
      if (!cmd) {
        // No safe legal fallback exists for this decision — report, never force an illegal command or a harmful default.
        console.error(`[MatchSession ${this.matchId}] turn timeout: no safe legal fallback for ${s.phase.activePlayer} in step '${s.phase.step.kind}' — leaving the decision pending.`);
        return;
      }
      this.submit(cmd);
    }
  }

  // ---------------------------------------------------------------------------
  // S9c: the bot driver
  // ---------------------------------------------------------------------------

  /**
   * After every accepted command: cancel any scheduled bot decision (the state it was for is gone) and schedule
   * one for every bot that now owes a decision — offers addressed to it first, then auction answers (every eligible
   * bot), then the active / paying bot — in runner-v2's order, staggered. Each decision is computed when it FIRES,
   * from the then-current state, so a superseded schedule can never act on stale state.
   */
  /**
   * (Re)schedule every bot that owes a decision. S19: after an off-turn trade (`keepPending`), bots that already have a
   * decision pending keep their timer — a player trading off-turn, however often, can never hold a bot back — and only
   * bots that newly owe one (e.g. the counterparty of the new offer) are scheduled.
   */
  #scheduleBots(keepPending = false): void {
    if (!keepPending) this.#cancelBotTimers();
    const s = this.#state;
    if (!s || this.#roomPhase !== 'playing' || this.#bots.size === 0 || this.#disposed) return;
    const epoch = this.#botEpoch;
    this.#botsOwing(s)
      .filter(({ playerId }) => !this.#botTimers.has(playerId))
      .forEach(({ playerId, delayMs }, i) => {
        const handle = this.#clock.setTimeout(() => {
          if (this.#botTimers.get(playerId) === handle) this.#botTimers.delete(playerId);
          if (epoch !== this.#botEpoch || this.#disposed) return; // superseded by a newer state
          this.#runBot(playerId);
        }, delayMs + i * BOT_STAGGER_MS);
        this.#botTimers.set(playerId, handle);
      });
  }

  /** S11: a bot's own ADVANCE that moved its pawn starts that turn's landing pause (anchored to now, so a trade answer in between can't reset it). */
  #noteBotLanding(command: Command, events: readonly GameEvent[]): void {
    if (command.type !== 'ADVANCE' || !this.#bots.has(command.by as PlayerId)) return;
    const moved = events.find((e) => e.type === 'PLAYER_MOVED' && e.player === command.by);
    const s = this.#state;
    if (!moved || moved.type !== 'PLAYER_MOVED' || !s) return;
    this.#botLanding = { turnKey: `${s.round}:${s.turnInRound}:${moved.player}`, playerId: moved.player, notBefore: this.#clock.now() + botLandingPauseMs(moved.steps) };
  }

  /** S11: the remaining landing pause for `playerId`'s own decision in `s` (0 once spent, or if `s` is no longer that bot's moved turn). */
  #landingWaitMs(s: GameState, playerId: PlayerId): number {
    const l = this.#botLanding;
    if (!l || l.playerId !== playerId || `${s.round}:${s.turnInRound}:${playerId}` !== l.turnKey) return 0;
    if (s.phase.kind === 'turn' && (s.phase.activePlayer !== playerId || s.phase.step.kind === 'roll')) return 0;
    return Math.max(0, l.notBefore - this.#clock.now());
  }

  #cancelBotTimers(): void {
    for (const handle of this.#botTimers.values()) this.#clock.clearTimeout(handle);
    this.#botTimers.clear();
    this.#botEpoch++;
  }

  /** Which bots owe a decision in `s`, in runner-v2's order, one entry per bot (a bot's own call picks its highest-priority duty). */
  #botsOwing(s: GameState): { readonly playerId: PlayerId; readonly delayMs: number }[] {
    const out = new Map<PlayerId, number>();
    const owe = (id: PlayerId, ms: number): void => {
      if (this.#bots.has(id) && !out.has(id)) out.set(id, ms);
    };
    for (const t of Object.values(s.pendingTrades).sort((a, b) => a.id - b.id)) owe(t.counterparty, BOT_DELAY_MS.trade);
    if (s.phase.kind === 'auction') {
      const phase = s.phase;
      // S18b: every bot still in the auction that does not hold the high bid owes a decision (raise or drop out) —
      // rescheduled after every bid, so bots re-bid as the price climbs.
      const high = highestBid(phase);
      for (const id of phase.eligible) if (!phase.passed.includes(id) && high?.bidder !== id) owe(id, BOT_DELAY_MS.auction);
    } else {
      const who = whoseDecision(s);
      if (who !== null && who !== 'host') {
        const ms =
          s.phase.kind === 'obligation'
            ? BOT_DELAY_MS.obligation
            : s.phase.kind === 'turn' && s.phase.step.kind === 'roll'
              ? BOT_DELAY_MS.roll
              : s.phase.kind === 'turn' && s.phase.step.kind === 'buy_or_decline'
                ? BOT_DELAY_MS.buyOrDecline
                : BOT_DELAY_MS.actions;
        owe(who, Math.max(ms, this.#landingWaitMs(s, who)));
      }
    }
    return [...out].map(([playerId, delayMs]) => ({ playerId, delayMs }));
  }

  /**
   * One bot decision: from the bot's STRIPPED view only (`projectForClient` — exactly what a human client receives;
   * never `rng` or `config.seed`), submitted through `submit()` like any human command. A bot that declines, throws,
   * or whose command is refused simply doesn't act; the normal turn/auction/obligation timers cover it.
   */
  #runBot(playerId: PlayerId): void {
    const s = this.#state;
    const bot = this.#bots.get(playerId);
    if (!s || !bot || this.#roomPhase !== 'playing') return;
    const roundKey = s.phase.kind === 'turn' && s.phase.activePlayer === playerId && s.phase.step.kind === 'actions' ? `${s.round}:${playerId}` : null;
    const mayProposeTrade = roundKey !== null && !this.#botTradeRounds.has(roundKey);
    if (roundKey !== null) this.#botTradeRounds.add(roundKey); // S19: one proposal opportunity per bot per round, spent whatever the outcome (as in runner-v2)
    let command: Command | null;
    try {
      // S16: tell the bot which seats are human, so it predicts their acceptance with the stricter human threshold.
      const humans = this.#seats.seats.filter((seat) => seat.controller !== 'bot').map((seat) => seat.playerId);
      command = decideFromView(bot, projectForClient(s, playerId), { mayProposeTrade, humans });
    } catch (err) {
      console.error(`[MatchSession ${this.matchId}] bot ${playerId} failed to decide:`, err);
      return;
    }
    if (!command || command.by !== playerId) return;
    const accepted = this.submit(command);
    // A refused trade proposal (e.g. its earlier offer is still pending) spends the opportunity; decide normally now.
    if (!accepted && command.type === 'PROPOSE_TRADE') this.#scheduleBots();
  }

  #clearTimer(): void {
    if (this.#timer !== null) {
      this.#clock.clearTimeout(this.#timer);
      this.#timer = null;
    }
    this.#armedKey = null;
  }

  /** One envelope per CONNECTED seat, each with its own projection. */
  #broadcast(): void {
    const presence = this.presence();
    for (const seat of this.#seats.seats) {
      if (seat.clientId === null) continue;
      this.#sink(seat.playerId, { type: 'VIEW', envelope: buildEnvelope(this.#state, seat.playerId, presence, this.#deadline) });
    }
  }

  #reject(to: PlayerId, commandType: string, code: RejectedMessage['code'], message: string): void {
    this.#sink(to, { type: 'REJECTED', commandType, code, message });
  }
}

/** S19: a trade command (propose / accept / cancel) by someone other than the active player, during a turn. */
function isOffTurnTrade(before: GameState, command: Command): boolean {
  if (command.type !== 'PROPOSE_TRADE' && command.type !== 'ACCEPT_TRADE' && command.type !== 'CANCEL_TRADE') return false;
  return before.phase.kind === 'turn' && command.by !== before.phase.activePlayer;
}
