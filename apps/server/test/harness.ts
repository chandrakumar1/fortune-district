/**
 * Shared test harness: a MatchSession on a FakeClock with a recording sink,
 * plus helpers to seat players, start a match and drive it with a
 * deterministic policy that only ever sends commands the engine lists as
 * legal (as a well-behaved client would).
 *
 * Rewritten for Stage 3 (engine-v2 cutover) against actual v2 semantics, not
 * a mechanical rename: auction state now lives on `state.phase` itself (no
 * separate `state.auction`), bids/passes replace the old sealed-bid/NO_BID
 * pair, there is a new `'obligation'` rescue-sequence phase with no v0.1
 * analog, and Leverage/City-Pulse commands no longer exist (neither is
 * implemented in engine-v2 — see the Stage 3 report).
 */

import { applyCommand as realApply, highestBid, legalCommands } from '../src/engine.ts';
import type { Command, GameState, PlayerId, TradeOffer } from '../src/engine.ts';
import { FakeClock } from '../src/clock.ts';
import { MatchSession } from '../src/match-session.ts';
import type { MatchSessionOptions } from '../src/match-session.ts';
import type { ClientTradeOffer, Envelope, ServerMessage } from '../src/protocol.ts';

export interface Sent {
  readonly to: PlayerId;
  readonly message: ServerMessage;
}

export interface Harness {
  readonly clock: FakeClock;
  session: MatchSession;
  readonly sent: Sent[];
  readonly clients: Record<PlayerId, string>;
  readonly tokens: Record<PlayerId, string>;
  /** Last VIEW envelope delivered to a player. */
  lastView(p: PlayerId): Envelope | null;
  rejections(p?: PlayerId): Sent[];
  /** Authoritative state, obtained the only way a test may: through the counting applyCommand wrapper. */
  state(): GameState | null;
  applied: number;
}

export function harness(names: readonly string[], opts: Partial<MatchSessionOptions> = {}): Harness {
  const clock = new FakeClock(1_000_000);
  const sent: Sent[] = [];
  let latest: GameState | null = null;
  const h: Harness = {
    clock,
    sent,
    clients: {},
    tokens: {},
    applied: 0,
    session: null as unknown as MatchSession,
    lastView(p) {
      for (let i = sent.length - 1; i >= 0; i--) {
        const s = sent[i]!;
        if (s.to === p && s.message.type === 'VIEW') return s.message.envelope;
      }
      return null;
    },
    rejections(p) {
      return sent.filter((s) => s.message.type === 'REJECTED' && (p === undefined || s.to === p));
    },
    state: () => latest,
  };
  const base = opts.applyCommand;
  h.session = new MatchSession({
    matchId: 'm-test',
    clock,
    sink: (to, message) => sent.push({ to, message }),
    seed: 4242,
    ...opts,
    applyCommand: (state, command) => {
      const r = (base ?? realApply)(state, command);
      if (r.ok) {
        h.applied++;
        latest = r.state;
      }
      return r;
    },
  });
  names.forEach((name, i) => {
    const clientId = `c${i + 1}`;
    const r = h.session.join(clientId, name);
    if (!r.ok) throw new Error(`join failed: ${r.reason}`);
    h.clients[r.playerId] = clientId;
    h.tokens[r.playerId] = r.token;
  });
  return h;
}

export function readyAll(h: Harness): void {
  for (const c of Object.values(h.clients)) h.session.handle(c, { type: 'READY', ready: true });
}

export function start(h: Harness): void {
  readyAll(h);
  h.session.handle(h.clients[h.session.creator!]!, { type: 'START' });
  if (h.session.roomPhase !== 'playing') throw new Error(`start failed: ${JSON.stringify(h.rejections().at(-1))}`);
}

/**
 * The player (or 'host', or null) the engine is currently waiting for. For
 * an 'auction' phase this reports ANY one eligible bidder who can still act
 * (S18b ascending auctions: not dropped out and not holding the high bid —
 * several can act at once) rather than a single owner — `null` only when
 * nobody can act (the server's clock or immediate CLOSE_AUCTION ends it).
 */
export function actorOf(h: Harness): PlayerId | 'host' | null {
  const s = h.state();
  if (!s) return null;
  if (s.phase.kind === 'turn') return s.phase.activePlayer;
  if (s.phase.kind === 'obligation') return s.phase.payer;
  if (s.phase.kind === 'auction') {
    const { eligible, passed } = s.phase;
    const high = highestBid(s.phase);
    return eligible.find((id) => !passed.includes(id) && high?.bidder !== id) ?? null;
  }
  return null;
}

/**
 * Legal commands for a player, stripped of `by` so they can be sent as a
 * client would. Filters out an unaffordable `SUBMIT_BID` — a genuine,
 * documented engine-v2 constraint: `legalCommands()`'s `'auction'` branch
 * always offers `SUBMIT_BID` at the next minimum bid without checking the bidder's
 * actual cash (unlike every other affordability-gated branch); `applyCommand`
 * correctly rejects an unaffordable one anyway, so a bot that didn't filter
 * this out would just loop forever re-offering a bid the engine always
 * refuses. `packages/simulator/src/runner-v2.ts`'s `safeLegalCommands`
 * applies the identical filter at the simulator boundary for the same
 * reason — this is not a new finding, just the same one applied here too.
 */
export function legalFor(h: Harness, p: PlayerId): Command[] {
  const s = h.state();
  if (!s) return [];
  const legal = legalCommands(s, p);
  if (s.phase.kind !== 'auction') return [...legal];
  const cash = s.players.find((pl) => pl.id === p)?.cash ?? 0;
  return legal.filter((c) => c.type !== 'SUBMIT_BID' || c.amount <= cash);
}

/**
 * Converts a real engine `Command` (as returned by `legalCommands`/directly
 * constructed) into the WIRE shape `sendCommand` forwards — identical for
 * every command type except `PROPOSE_TRADE`, whose wire `ClientTradeOffer`
 * (`{district: number | null; cash}`) is deliberately narrower than the
 * engine's own `TradeOffer` (`{districts: number[]; cash}`) — see
 * `packages/protocol/src/messages.ts`'s header for why.
 */
function toWireCommand(command: Command): Record<string, unknown> {
  const { by: _by, ...rest } = command as Command & { by: unknown };
  void _by;
  if (command.type === 'PROPOSE_TRADE') {
    const toOffer = (o: TradeOffer): ClientTradeOffer => ({ district: o.districts[0] ?? null, cash: o.cash });
    return { type: 'PROPOSE_TRADE', counterparty: command.counterparty, give: toOffer(command.give), receive: toOffer(command.receive) };
  }
  return rest;
}

export function sendCommand(h: Harness, p: PlayerId, command: Command): void {
  h.session.handle(h.clients[p]!, { type: 'COMMAND', command: toWireCommand(command) });
}

/** Hand-builds a wire-shaped PROPOSE_TRADE — `legalCommands()` never offers this one itself (§25.7's open-ended counterparty/offer space can't be enumerated there), same as the real client/simulator must. */
export function proposeTrade(h: Harness, proposer: PlayerId, counterparty: PlayerId, give: ClientTradeOffer, receive: ClientTradeOffer): void {
  h.session.handle(h.clients[proposer]!, { type: 'COMMAND', command: { type: 'PROPOSE_TRADE', counterparty, give, receive } });
}

/**
 * Deterministic policy: buy when offered (every third offer declines),
 * develop when possible, in every other auction each player raises once by
 * the minimum in turn (in the rest only the first eligible player bids; the
 * others drop out), then the S18b auction clock closes it; resolve any obligation with whatever rescue option is offered
 * first, then end the turn. Returns the number of steps taken.
 */
export function playToEnd(h: Harness, maxSteps = 5000): number {
  let steps = 0;
  let offers = 0;
  let auctions = 0;
  while (h.session.roomPhase === 'playing' && steps++ < maxSteps) {
    const s = h.state()!;

    if (s.phase.kind === 'auction') {
      auctions++;
      const { eligible, tileIndex } = s.phase;
      for (const id of eligible) {
        if (h.session.playerOf(h.clients[id]!) !== id) continue;
        const legal = legalFor(h, id);
        if (!legal.some((c) => c.type === 'SUBMIT_BID' || c.type === 'PASS_BID')) continue; // dropped out, or holds the high bid
        if (auctions % 2 === 0 && id !== eligible[0]) sendCommand(h, id, { type: 'PASS_BID', by: id, tileIndex });
        else sendCommand(h, id, legal.find((c) => c.type === 'SUBMIT_BID') ?? { type: 'PASS_BID', by: id, tileIndex });
        if (h.state()!.phase.kind !== 'auction') break;
      }
      if (h.state()!.phase.kind === 'auction') h.clock.advance(8_000); // let the auction clock run out: the server submits CLOSE_AUCTION
      continue;
    }

    if (s.phase.kind === 'obligation') {
      const p = s.phase.payer;
      if (h.session.playerOf(h.clients[p]!) !== p) {
        h.clock.advance(20_000); // S9b: an absent payer's obligation window lapses it (LAPSE_OBLIGATION: the remainder becomes debt)
        continue;
      }
      const legal = legalFor(h, p);
      const pick = legal[0]; // whatever rescue option the engine's own strict priority order offers first
      if (!pick) throw new Error('no legal command for the obligated player');
      sendCommand(h, p, pick);
      continue;
    }

    const p = s.phase.kind === 'turn' ? s.phase.activePlayer : null;
    if (!p) break;
    if (h.session.playerOf(h.clients[p]!) !== p) {
      // Disconnected seat: nobody can act for it, so the official timer does (decision 3).
      h.clock.advance(20_000);
      continue;
    }
    const legal = legalFor(h, p);
    const pick =
      legal.find((c) => c.type === 'ADVANCE') ??
      (++offers % 3 === 0 ? legal.find((c) => c.type === 'DECLINE_DISTRICT') : legal.find((c) => c.type === 'BUY_DISTRICT')) ??
      legal.find((c) => c.type === 'DECLINE_DISTRICT') ??
      legal.find((c) => c.type === 'DEVELOP_DISTRICT') ??
      legal.find((c) => c.type === 'END_TURN');
    if (!pick) throw new Error('no legal command for the active player');
    sendCommand(h, p, pick);
  }
  return steps;
}
