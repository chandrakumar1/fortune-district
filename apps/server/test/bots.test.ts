/**
 * S9c — bots filling empty seats in live rooms. The creator STARTs with `fillWithBots`; every remaining seat becomes
 * a GREEDY bot seat. Bots decide from `projectForClient` only (never `rng`/`config.seed`), their commands go through
 * MatchSession.submit() like any human's, each decision waits on the injected Clock, and every bot decision is an
 * ordinary command in the replay log.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBot } from '../src/bots.ts';
import { applyCommand as engineApply } from '../src/engine.ts';
import type { Bot, BotView } from '../src/bots.ts';
import type { Command, PlayerId } from '../src/engine.ts';
import { BOT_DELAY_MS } from '../src/match-session.ts';
import type { MatchSessionOptions } from '../src/match-session.ts';
import { replayRecord } from '../src/replay.ts';
import { harness, legalFor, readyAll, sendCommand } from './harness.ts';
import type { Harness } from './harness.ts';

const HUMAN: PlayerId = 'p1';
const BOTS: readonly PlayerId[] = ['p2', 'p3', 'p4'];

function startWithBots(opts: Partial<MatchSessionOptions> = {}): Harness {
  const h = harness(['Maya'], opts);
  readyAll(h);
  h.session.handle(h.clients[HUMAN]!, { type: 'START', fillWithBots: true });
  assert.equal(h.session.roomPhase, 'playing', `start failed: ${JSON.stringify(h.rejections().at(-1))}`);
  return h;
}

/** The test's human: answers whatever it owes with a plain, legal choice (decline offers to it, pass auctions, roll, decline, end, first rescue option). Returns the command it sent, or null. */
function humanActs(h: Harness): Command | null {
  const s = h.state()!;
  const legal = legalFor(h, HUMAN);
  if (legal.length === 0) return null;
  const offerToMe = Object.values(s.pendingTrades).find((t) => t.counterparty === HUMAN);
  const pick =
    (offerToMe && legal.find((c) => c.type === 'CANCEL_TRADE' && c.tradeId === offerToMe.id)) ??
    legal.find((c) => c.type === 'PASS_BID') ??
    legal.find((c) => c.type === 'ADVANCE') ??
    legal.find((c) => c.type === 'DECLINE_DISTRICT') ??
    legal.find((c) => c.type === 'END_TURN') ??
    (s.phase.kind === 'obligation' ? legal[0] : undefined);
  if (!pick) return null;
  sendCommand(h, HUMAN, pick);
  return pick;
}

function runToEnd(h: Harness, maxTicks = 40_000): void {
  let ticks = 0;
  while (h.session.roomPhase === 'playing' && ticks++ < maxTicks) if (!humanActs(h)) h.clock.advance(100);
  assert.equal(h.session.roomPhase, 'finished', `the match finished (after ${ticks} ticks)`);
}

/** A factory that wraps the real GREEDY bots and records every view any bot is handed. */
function spyingFactory(): { factory: NonNullable<MatchSessionOptions['createBot']>; views: BotView[] } {
  const views: BotView[] = [];
  const factory: NonNullable<MatchSessionOptions['createBot']> = (kind, playerId, seed) => {
    const real = createBot(kind, playerId, seed);
    const spy: Bot = {
      name: real.name,
      decide: (view, legal) => (views.push(view), real.decide(view, legal)),
      ...(real.bid ? { bid: (view: BotView, ctx: Parameters<NonNullable<Bot['bid']>>[1]) => (views.push(view), real.bid!(view, ctx)) } : {}),
      ...(real.proposeTrade ? { proposeTrade: (view: BotView, ctx: Parameters<NonNullable<Bot['proposeTrade']>>[1]) => (views.push(view), real.proposeTrade!(view, ctx)) } : {}),
      ...(real.respondToTrade ? { respondToTrade: (view: BotView, ctx: Parameters<NonNullable<Bot['respondToTrade']>>[1]) => (views.push(view), real.respondToTrade!(view, ctx)) } : {}),
    };
    return spy;
  };
  return { factory, views };
}

// --- seating ------------------------------------------------------------------

test('S9c: START with fillWithBots fills every remaining seat with a bot — no client, labelled in presence, nothing to rejoin', () => {
  const h = startWithBots();
  const seats = h.session.seats;
  assert.deepEqual(seats.map((s) => s.playerId), ['p1', ...BOTS]);
  for (const s of seats.slice(1)) {
    assert.equal(s.controller, 'bot');
    assert.equal(s.botKind, 'greedy');
    assert.equal(s.clientId, null);
  }
  const presence = h.lastView(HUMAN)!.presence;
  assert.equal(presence.players[HUMAN]!.bot, undefined, 'the human is not labelled a bot');
  for (const id of BOTS) assert.deepEqual(presence.players[id], { displayName: presence.players[id]!.displayName, connected: true, ready: true, bot: true });
  assert.deepEqual(h.session.record()!.players.map((p) => p.id), ['p1', ...BOTS]);
});

test('S9c: bots are added at START only — never in the lobby; a plain START is unchanged; seated humans must still be ready', () => {
  const lobby = harness(['Maya']);
  assert.equal(lobby.session.seats.length, 1, 'no bot seats exist in the lobby');
  lobby.session.handle(lobby.clients[HUMAN]!, { type: 'START', fillWithBots: true });
  assert.equal(lobby.session.roomPhase, 'lobby', 'an unready human blocks the start');
  assert.equal((lobby.rejections(HUMAN).at(-1)!.message as { code: string }).code, 'NOT_READY');
  assert.equal(lobby.session.seats.length, 1, 'a refused start adds no bots');
  readyAll(lobby);
  lobby.session.handle(lobby.clients[HUMAN]!, { type: 'START' });
  assert.equal(lobby.session.roomPhase, 'lobby', 'a plain START still needs 2+ players');
});

// --- what a bot sees ----------------------------------------------------------

test('S9c: bots never receive the match rng or seed — every view handed to any bot is the stripped client projection', () => {
  const { factory, views } = spyingFactory();
  const h = startWithBots({ createBot: factory });
  runToEnd(h);
  assert.ok(views.length > 50, `bots were consulted (${views.length} views)`);
  for (const v of views) {
    assert.ok(!('rng' in v.state), 'no rng');
    assert.ok(!('seed' in v.state.config), 'no config.seed');
    // S18b: auction bids are public (ascending, open auction) — a bot sees exactly what a human client sees, its own bid as myBid.
    if (v.state.phase.kind === 'auction') assert.equal(v.state.phase.myBid, v.state.phase.bids[v.viewer] ?? null);
    assert.ok(BOTS.includes(v.viewer), 'a bot only ever sees its own projection');
  }
});

// --- validation and timing ----------------------------------------------------

test('S9c: a bot command goes through submit() — an illegal bot command is refused like a human\'s and changes nothing', () => {
  // A bot that always tries to END_TURN, legal or not.
  const stubborn: Bot = { name: 'stubborn', decide: (_v, legal) => legal.find((c) => c.type === 'END_TURN') ?? ({ type: 'END_TURN', by: legal[0]?.by ?? 'p2' } as Command) };
  const h = startWithBots({ createBot: (kind, id, seed) => (id === 'p2' ? stubborn : createBot(kind, id, seed)) });
  // Drive until p2's roll step is due, then let its decision fire.
  for (let i = 0; i < 2000; i++) {
    const s = h.state()!;
    if (s.phase.kind === 'turn' && s.phase.activePlayer === 'p2' && s.phase.step.kind === 'roll') break;
    if (!humanActs(h)) h.clock.advance(100);
  }
  const s = h.state()!;
  assert.ok(s.phase.kind === 'turn' && s.phase.activePlayer === 'p2' && s.phase.step.kind === 'roll', 'reached p2\'s roll');
  const before = h.session.commandCount;
  h.clock.advance(BOT_DELAY_MS.roll);
  assert.equal(h.session.commandCount, before, 'the illegal END_TURN was refused — nothing applied');
  const refused = h.rejections('p2').at(-1)!.message as { commandType: string; code: string };
  assert.equal(refused.commandType, 'END_TURN');
  assert.equal(refused.code, 'WRONG_PHASE', 'refused by the engine, exactly as a human\'s out-of-step command would be');
});

test('S9c: a bot\'s roll waits BOT_DELAY_MS.roll on the injected clock, then its command is applied through submit()', () => {
  const applied: Command[] = [];
  const wrapped = startWithBots({
    applyCommand: (state, command) => {
      const r = engineApply(state, command);
      if (r.ok) applied.push(command);
      return r;
    },
  });
  // Play until the human ends a turn: the next seat is a bot, starting its roll step at this exact instant.
  for (let i = 0; i < 4000; i++) {
    const sent = humanActs(wrapped);
    if (sent?.type === 'END_TURN') break;
    if (!sent) wrapped.clock.advance(100);
  }
  const s = wrapped.state()!;
  assert.ok(s.phase.kind === 'turn' && BOTS.includes(s.phase.activePlayer) && s.phase.step.kind === 'roll', 'a bot\'s roll step just began');
  const bot = s.phase.kind === 'turn' ? s.phase.activePlayer : '';
  const count = applied.length;
  wrapped.clock.advance(BOT_DELAY_MS.roll - 1);
  assert.equal(applied.length, count, 'not before the think time');
  wrapped.clock.advance(1);
  assert.deepEqual(applied.slice(count), [{ type: 'ADVANCE', by: bot }], 'the bot rolled — through the session\'s applyCommand, i.e. submit()');
});

// --- whole match + replay -----------------------------------------------------

test('S9c: a 1-human + 3-bot match reaches MATCH_ENDED, and no bot command is ever refused along the way', () => {
  const h = startWithBots();
  runToEnd(h);
  assert.ok(h.state()!.eventLog.some((e) => e.type === 'MATCH_ENDED'));
  for (const id of BOTS) assert.equal(h.rejections(id).length, 0, `${id} never had a command refused (no stale or duplicate decision)`);
});

test('S9c: bot decisions appear in the replay log as ordinary commands, and the replay reproduces the final state', () => {
  const h = startWithBots();
  runToEnd(h);
  const record = h.session.record()!;
  const byBots = record.commands.filter((c) => BOTS.includes(c.by as PlayerId));
  assert.ok(byBots.length > 20, `bots issued ${byBots.length} logged commands`);
  const types = new Set(byBots.map((c) => c.type));
  for (const t of ['ADVANCE', 'END_TURN'] as const) assert.ok(types.has(t), `bot ${t} commands are in the log`);
  assert.equal(replayRecord(record).finalHash, h.session.stateHash(), 'replaying the record reproduces the live match exactly');
});


/** S19: TRADE_PROPOSED events per proposer per round (rounds counted from ROUND_ENDED). */
function proposalsPerRound(events: readonly { type: string }[]): Map<string, number> {
  const out = new Map<string, number>();
  let round = 1;
  for (const e of events) {
    if (e.type === 'ROUND_ENDED') round++;
    else if (e.type === 'TRADE_PROPOSED') {
      const key = `${round}:${(e as unknown as { proposer: string }).proposer}`;
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

test('S19: bot pacing — however freely trades may now be proposed, each bot proposes at most once per round (three bots never flood the human)', () => {
  let proposals = 0;
  for (const seed of [1, 2, 3, 4]) {
    const h = startWithBots({ seed });
    runToEnd(h);
    const counts = proposalsPerRound(h.state()!.eventLog);
    for (const [key, n] of counts) assert.ok(n <= 1, `seed ${seed}: ${key} proposed ${n} times in one round`);
    proposals += [...counts.values()].reduce((a, b) => a + b, 0);
  }
  assert.ok(proposals > 0, `bots did propose (${proposals}) — the cap is not vacuous`);
});
