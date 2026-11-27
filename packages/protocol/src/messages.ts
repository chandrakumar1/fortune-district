/**
 * Wire message shapes (Stage B plan §5, §9; revised for the engine-v2
 * migration-gate decisions, "Stage 2 — Protocol Contract Migration") and
 * STRUCTURAL validation only: is this one of the fourteen engine-v2 client
 * command types with primitive fields of the right kind? Rule legality is
 * the engine's job (`applyCommand`); `by` is never taken from the client —
 * the session stamps it.
 *
 * **Migration note (Stage 2):** this file previously defined `ClientCommand`
 * against `@fortune-district/engine`'s v0.1 command vocabulary
 * (`BUY_PROPERTY`/`DECLINE_PROPERTY`/`UPGRADE_PROPERTY`/
 * `USE_LEVERAGE_TOKEN`/`REROLL_PULSE`/`SUBMIT_SEALED_BID`). It now targets
 * `@fortune-district/engine-v2`'s vocabulary instead. `USE_LEVERAGE_TOKEN`
 * and `REROLL_PULSE` are dropped, not retained as a compatibility shim —
 * engine-v2 has no Leverage or City Pulse implementation to dispatch them
 * to yet (both are RETAINED product decisions — Leverage ships as v1.1,
 * City Pulse is to be ported — but neither is implemented in this stage or
 * in engine-v2 today, so there is nothing for these command shapes to mean
 * on the wire right now; they will be reintroduced here, in their own
 * stage, alongside the engine work that gives them meaning). `TURN_TIMED_OUT`
 * is dropped for a different reason: engine-v2 has no such command — it has
 * no wall-clock concept. `CLOSE_AUCTION` does exist again since S18b
 * (ascending auctions: the server's clock closes them), but it is host-only —
 * the server submits it itself, so it is never a client command (a client
 * sending it is refused as HOST_ONLY).
 */

import type { Command, PlayerId, PlayerView, RuleViolationCode } from '@fortune-district/engine-v2';

// ---------------------------------------------------------------------------
// Client → server
// ---------------------------------------------------------------------------

/**
 * `NO_BID` (v0.1) is retired, not retained: it existed only because v0.1's
 * engine had no command for "I decline to bid" — passing was pure session
 * bookkeeping outside the engine. engine-v2 has a real `PASS_BID` command
 * the engine itself needs to detect auction auto-resolution, so passing is
 * now an ordinary `COMMAND` message carrying `{type:'PASS_BID', tileIndex}`,
 * not a special top-level message type. See the Stage 2 final report for
 * the resulting (expected, not patched-around) `apps/server` breakage this
 * causes in `match-session.ts`'s still-v0.1 `NO_BID` handler.
 */
export type ClientMessage =
  | { readonly type: 'READY'; readonly ready: boolean }
  /** S9c: `fillWithBots` — the creator asks the server to fill every remaining seat (up to 4) with a bot at start. Optional; absent/false = a humans-only start, unchanged. */
  | { readonly type: 'START'; readonly fillWithBots?: boolean }
  | { readonly type: 'COMMAND'; readonly command: unknown }
  | { readonly type: 'GET_REPLAY' }
  /**
   * S30: after the match has finished — `accept: true` is "Play again" (the first one opens the rematch window),
   * `false` withdraws it. Only in the 'finished' room phase; see `Presence.rematch` and `RematchReadyMessage`.
   */
  | { readonly type: 'REMATCH'; readonly accept: boolean };

/**
 * One side of a bounded trade offer, as a client may propose it. Narrower
 * than engine-v2's own `TradeOffer` (`{ districts: readonly TileIndex[];
 * cash }`, which types the district list as an array even though
 * `validateTradeOffer` always rejects more than one) — the wire contract
 * must not let a client even *express* a multi-district bundle, per the
 * LOCKED bounded-trade design, independently of what the engine's own
 * (looser) internal type permits. `district: null` means "no district on
 * this side" (a pure-cash side); a side is never both a district and cash
 * — `stampCommand` converts this 1:1 into engine-v2's `{districts, cash}`
 * shape at the boundary.
 */
export interface ClientTradeOffer {
  readonly district: number | null;
  readonly cash: number;
}

/** Command shapes a client may send (without `by`). Host-only `START_MATCH` is not listed and is rejected. */
export type ClientCommand =
  | { readonly type: 'ADVANCE' }
  | { readonly type: 'BUY_DISTRICT'; readonly tileIndex: number }
  | { readonly type: 'DECLINE_DISTRICT'; readonly tileIndex: number }
  | { readonly type: 'DEVELOP_DISTRICT'; readonly tileIndex: number }
  | { readonly type: 'LIQUIDATE_DEVELOPMENT'; readonly tileIndex: number }
  | { readonly type: 'PLEDGE_DISTRICT'; readonly tileIndex: number }
  | { readonly type: 'RECOVER_PLEDGE'; readonly tileIndex: number }
  | { readonly type: 'DRAW_EMERGENCY_CREDIT' }
  | { readonly type: 'SUBMIT_BID'; readonly tileIndex: number; readonly amount: number }
  | { readonly type: 'PASS_BID'; readonly tileIndex: number }
  | { readonly type: 'PROPOSE_TRADE'; readonly counterparty: string; readonly give: ClientTradeOffer; readonly receive: ClientTradeOffer }
  | { readonly type: 'ACCEPT_TRADE'; readonly tradeId: number }
  | { readonly type: 'CANCEL_TRADE'; readonly tradeId: number }
  | { readonly type: 'END_TURN' };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isTradeOffer = (v: unknown): v is ClientTradeOffer => isObj(v) && (v['district'] === null || isInt(v['district'])) && isInt(v['cash']);

/**
 * Structural check of a client-supplied command. Returns the typed shape or
 * null. Deliberately ignores any `by` the client included.
 */
export function parseClientCommand(raw: unknown): ClientCommand | null {
  if (!isObj(raw) || typeof raw['type'] !== 'string') return null;
  switch (raw['type']) {
    case 'ADVANCE':
    case 'END_TURN':
    case 'DRAW_EMERGENCY_CREDIT':
      return { type: raw['type'] };
    case 'BUY_DISTRICT':
    case 'DECLINE_DISTRICT':
    case 'DEVELOP_DISTRICT':
    case 'LIQUIDATE_DEVELOPMENT':
    case 'PLEDGE_DISTRICT':
    case 'RECOVER_PLEDGE':
    case 'PASS_BID':
      return isInt(raw['tileIndex']) ? { type: raw['type'], tileIndex: raw['tileIndex'] } : null;
    case 'SUBMIT_BID':
      return isInt(raw['tileIndex']) && isInt(raw['amount']) ? { type: 'SUBMIT_BID', tileIndex: raw['tileIndex'], amount: raw['amount'] } : null;
    case 'ACCEPT_TRADE':
    case 'CANCEL_TRADE':
      return isInt(raw['tradeId']) ? { type: raw['type'], tradeId: raw['tradeId'] } : null;
    case 'PROPOSE_TRADE': {
      const counterparty = raw['counterparty'];
      const give = raw['give'];
      const receive = raw['receive'];
      if (typeof counterparty !== 'string' || !isTradeOffer(give) || !isTradeOffer(receive)) return null;
      return { type: 'PROPOSE_TRADE', counterparty, give, receive };
    }
    default:
      return null; // START_MATCH and unknown types never come from clients
  }
}

/** Stamp the sender: the only way a client command acquires `by`. Also converts the bounded `ClientTradeOffer` wire shape into engine-v2's `TradeOffer` shape for `PROPOSE_TRADE` — every other command type's fields already match the engine's own `Command` fields 1:1. */
export function stampCommand(c: ClientCommand, by: PlayerId): Command {
  if (c.type === 'PROPOSE_TRADE') {
    return {
      type: 'PROPOSE_TRADE',
      by,
      counterparty: c.counterparty,
      give: { districts: c.give.district === null ? [] : [c.give.district], cash: c.give.cash },
      receive: { districts: c.receive.district === null ? [] : [c.receive.district], cash: c.receive.cash },
    };
  }
  return { ...c, by } as Command;
}

export function parseClientMessage(raw: unknown): ClientMessage | null {
  if (!isObj(raw) || typeof raw['type'] !== 'string') return null;
  switch (raw['type']) {
    case 'READY':
      return typeof raw['ready'] === 'boolean' ? { type: 'READY', ready: raw['ready'] } : null;
    case 'START':
      // S9c: only an explicit boolean `true` asks for bots; anything else is a plain start.
      return raw['fillWithBots'] === true ? { type: 'START', fillWithBots: true } : { type: 'START' };
    case 'GET_REPLAY':
      return { type: raw['type'] };
    case 'COMMAND':
      return 'command' in raw ? { type: 'COMMAND', command: raw['command'] } : null;
    case 'REMATCH':
      return typeof raw['accept'] === 'boolean' ? { type: 'REMATCH', accept: raw['accept'] } : null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Server → client
// ---------------------------------------------------------------------------

export type RoomPhase = 'lobby' | 'playing' | 'finished';

export interface PresencePlayer {
  readonly displayName: string;
  readonly connected: boolean;
  readonly ready: boolean;
  /** S9c: present (and `true`) only for a seat a server bot plays. Clients must label it — a bot seat is never presented as a human. */
  readonly bot?: true;
}

/**
 * S30: a rematch being gathered in a finished room. Opened by the first "Play again"; it resolves when every
 * still-connected human has accepted, or when the window ends (`endsAt`, server clock ms — `serverNow` is the server
 * clock when this presence was built), with whoever accepted. Bot seats always come; a human who left, or did not
 * accept in time, is replaced by a bot. `starting`: resolved — the accepted players are being moved to a new room.
 */
export interface RematchPresence {
  readonly accepted: readonly PlayerId[];
  readonly endsAt: number;
  readonly serverNow: number;
  readonly starting: boolean;
}

/** Public, identical for every client (D3). */
export interface Presence {
  readonly phase: RoomPhase;
  readonly creator: PlayerId | null;
  readonly players: Readonly<Record<PlayerId, PresencePlayer>>;
  /** S30: only in the 'finished' phase, once someone has asked for a rematch. Absent otherwise. */
  readonly rematch?: RematchPresence;
}

/**
 * Public, identical for every client (D3). `endsAt`/`serverNow` are clock
 * milliseconds. `actor` is the player whose decision the turn timer waits
 * for; null during an auction, which belongs to every eligible bidder (S18b:
 * `totalMs` is 8 000 from opening, then 5 000 after each bid — the clock resets).
 */
export interface Deadline {
  readonly kind: 'turn' | 'auction';
  readonly actor: PlayerId | null;
  readonly endsAt: number;
  readonly totalMs: number;
  readonly serverNow: number;
}

/**
 * The engine-v2 `PlayerView`, redacted for the wire. Two fields are removed,
 * not one — this is a Stage 2 finding, not a straight port of v0.1's
 * redaction: `projectForPlayer` (whose auction bids are public since S18b) does, UNLIKE
 * v0.1's engine, **not** strip `rng` — engine-v2's own doc comment
 * (`view.ts`) says this is deliberate ("nothing in the v0.2 design says this
 * is required"). `GameState.rng` (`{seed, counter}`) is a direct, literal
 * PRNG state a client could use to predict every future dice roll — strictly
 * worse than v0.1's issue, which was only the original `config.seed`. Both
 * are stripped here, at the protocol boundary, since the engine itself does
 * not. Do not assume a v2 type is wire-safe merely because its name matches
 * a v0.1 type that was.
 */
export type ClientPlayerView = Omit<PlayerView, 'state'> & {
  readonly state: Omit<PlayerView['state'], 'config' | 'rng'> & {
    readonly config: Omit<PlayerView['state']['config'], 'seed'>;
  };
};

/** The frozen server → client shape (decision 8 / D3). Built per recipient. */
export interface Envelope {
  readonly playerView: ClientPlayerView | null;
  readonly presence: Presence;
  readonly deadline: Deadline | null;
}

export interface ViewMessage {
  readonly type: 'VIEW';
  readonly envelope: Envelope;
}

export interface ReplayMessage {
  readonly type: 'REPLAY';
  readonly record: unknown; // ReplayRecord; typed loosely here to keep this module free of the server's replay.ts
}

/** Sent once, only to the joining client. Carries the rejoin token. */
export interface WelcomeMessage {
  readonly type: 'WELCOME';
  readonly playerId: PlayerId;
  readonly rejoinToken: string;
}

/**
 * S30: the rematch is ready — sent by the room adapter (like WELCOME, never through the session sink) to each human
 * who accepted, once. Join `roomId` by id with `{ rematchTicket: ticket }`: the ticket is single-use, seats only that
 * player (under the display name they had), and is the only way into a rematch room.
 */
export interface RematchReadyMessage {
  readonly type: 'REMATCH_READY';
  readonly roomId: string;
  readonly ticket: string;
}

/**
 * Sent to the sender of a refused command only. `RuleViolationCode` is now
 * engine-v2's 15-value vocabulary (`DISTRICT_NOT_AVAILABLE`,
 * `DEVELOPMENT_NOT_ALLOWED`, `LIQUIDATION_NOT_ALLOWED`, `PLEDGE_NOT_ALLOWED`,
 * `RECOVERY_NOT_ALLOWED`, `EMERGENCY_CREDIT_NOT_ALLOWED`,
 * `TRADE_NOT_ALLOWED`, plus the unchanged `NOT_YOUR_TURN`, `WRONG_PHASE`,
 * `UNKNOWN_COMMAND`, `INSUFFICIENT_FUNDS`, `NOT_ELIGIBLE_TO_BID`,
 * `INVALID_BID`, `INVALID_PLAYER_COUNT`, `MATCH_ALREADY_STARTED`) —
 * imported directly from `@fortune-district/engine-v2`, not hand-copied, so
 * this union can never silently drift from the engine's actual vocabulary.
 * v0.1-only codes (`PROPERTY_NOT_AVAILABLE`, `UPGRADE_NOT_ALLOWED`,
 * `NO_LEVERAGE_TOKENS`, `INVALID_LEVERAGE_TARGET`, `REROLL_NOT_AVAILABLE`,
 * `MATCH_ENDED`) are gone — engine-v2 has no corresponding rule to violate
 * (there is no Leverage/City-Pulse command to reject, and reaching
 * `phase.kind === 'ended'` is rejected as `WRONG_PHASE`, not a dedicated
 * code). The transport-level codes alongside it (`MALFORMED` etc.) are
 * unaffected by engine version and are unchanged.
 */
export interface RejectedMessage {
  readonly type: 'REJECTED';
  readonly commandType: string;
  readonly code: RuleViolationCode | 'MALFORMED' | 'NOT_SEATED' | 'HOST_ONLY' | 'WRONG_ROOM_PHASE' | 'NOT_CREATOR' | 'NOT_READY';
  readonly message: string;
}

/** Everything the server host can hand to the transport for one recipient. WELCOME is sent by the adapter, never through the sink. */
export type ServerMessage = ViewMessage | RejectedMessage | ReplayMessage;
