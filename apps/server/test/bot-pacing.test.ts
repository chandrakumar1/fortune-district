/**
 * S11 — a bot's post-landing decision waits for its move to be shown: BOT_LANDING_BASE_MS + BOT_LANDING_PER_TILE_MS
 * × tiles moved, measured on the server clock from the move. Server-owned pacing (docs/SERVER_PROTOCOL.md §8,
 * "Bot pacing"); the server reads no client state. Pre-roll decisions keep BOT_DELAY_MS.roll.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand as engineApply } from '../src/engine.ts';
import type { Command, GameEvent, PlayerId } from '../src/engine.ts';
import { BOT_DELAY_MS, BOT_LANDING_BASE_MS, BOT_LANDING_PER_TILE_MS, botLandingPauseMs } from '../src/match-session.ts';
import { harness, legalFor, readyAll, sendCommand } from './harness.ts';
import type { Harness } from './harness.ts';

const HUMAN: PlayerId = 'p1';
const BOTS: readonly PlayerId[] = ['p2', 'p3', 'p4'];

interface Applied {
  readonly command: Command;
  readonly events: readonly GameEvent[];
  readonly at: number;
  readonly turnKey: string;
}

function startRecording(): { h: Harness; applied: Applied[] } {
  const applied: Applied[] = [];
  let h: Harness | null = null;
  h = harness(['Maya'], {
    applyCommand: (state, command) => {
      const r = engineApply(state, command);
      if (r.ok) applied.push({ command, events: r.events, at: h!.clock.now(), turnKey: `${r.state.round}:${r.state.turnInRound}` });
      return r;
    },
  });
  readyAll(h);
  h.session.handle(h.clients[HUMAN]!, { type: 'START', fillWithBots: true });
  assert.equal(h.session.roomPhase, 'playing');
  return { h, applied };
}

/** The test's human: declines offers to it, passes auctions, rolls, declines, ends, and takes the first rescue option. */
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

/** For every bot move in `applied`: the delay from the move to that bot's first post-landing decision in the same turn (trade answers excluded — they are not post-landing decisions). */
function landings(applied: readonly Applied[]): { readonly bot: PlayerId; readonly steps: number; readonly delay: number; readonly decision: Command['type'] }[] {
  const out = [];
  for (let i = 0; i < applied.length; i++) {
    const a = applied[i]!;
    const moved = a.events.find((e) => e.type === 'PLAYER_MOVED');
    if (a.command.type !== 'ADVANCE' || !BOTS.includes(a.command.by as PlayerId) || !moved || moved.type !== 'PLAYER_MOVED') continue;
    const next = applied
      .slice(i + 1)
      .find((b) => b.command.by === a.command.by && b.command.type !== 'ACCEPT_TRADE' && b.command.type !== 'CANCEL_TRADE');
    if (!next || next.turnKey !== a.turnKey) continue;
    out.push({ bot: a.command.by as PlayerId, steps: moved.steps, delay: next.at - a.at, decision: next.command.type });
  }
  return out;
}

test('S11: the landing pause is 670 ms (S16: 700 → 550; S17b: 550 → 670, the squash is 220 ms) + 150 ms per tile moved', () => {
  assert.equal(BOT_LANDING_BASE_MS, 670);
  assert.equal(BOT_LANDING_PER_TILE_MS, 150);
  assert.equal(botLandingPauseMs(2), 970);
  assert.equal(botLandingPauseMs(7), 1720);
  assert.equal(botLandingPauseMs(12), 2470);
  // S17b: at least the opponent's on-screen move (730 + 120 × tiles: wobble 260 + hold 250 + squash 220 + 120/tile) for every roll.
  for (let tiles = 2; tiles <= 12; tiles++) assert.ok(botLandingPauseMs(tiles) >= 730 + 120 * tiles, `${tiles} tiles`);
});

test('S11: right after a bot rolls, its post-landing decision waits for the landing pause — not BOT_DELAY_MS', () => {
  const { h, applied } = startRecording();
  // Play until the human ends a turn: the next seat is a bot, starting its roll step at this exact instant.
  for (let i = 0; i < 4000; i++) {
    const sent = humanActs(h);
    if (sent?.type === 'END_TURN') break;
    if (!sent) h.clock.advance(100);
  }
  const s = h.state()!;
  assert.ok(s.phase.kind === 'turn' && BOTS.includes(s.phase.activePlayer) && s.phase.step.kind === 'roll', 'a bot\'s roll step just began');
  const bot = s.phase.activePlayer;
  const ownDecisions = (): Applied[] => applied.filter((a) => a.command.by === bot && a.command.type !== 'ACCEPT_TRADE' && a.command.type !== 'CANCEL_TRADE');
  const before = ownDecisions().length;

  h.clock.advance(BOT_DELAY_MS.roll); // pre-roll: unchanged
  assert.deepEqual(ownDecisions().slice(before).map((a) => a.command.type), ['ADVANCE'], 'the bot rolled after BOT_DELAY_MS.roll, as before');
  const moved = ownDecisions().at(-1)!.events.find((e) => e.type === 'PLAYER_MOVED');
  assert.ok(moved && moved.type === 'PLAYER_MOVED');
  const pause = botLandingPauseMs(moved.steps);
  assert.ok(pause > BOT_DELAY_MS.buyOrDecline && pause > BOT_DELAY_MS.actions, 'every roll (2–12) pauses longer than the old think time');

  h.clock.advance(pause - 1);
  assert.equal(ownDecisions().length, before + 1, `nothing before the landing pause (${pause} ms for ${moved.steps} tiles)`);
  h.clock.advance(1 + 3 * 250); // at the pause (plus any stagger behind other bots' trade answers)
  const [roll, landing] = ownDecisions().slice(before);
  assert.ok(landing, 'the post-landing decision fired once the pause elapsed');
  assert.ok(landing.at - roll!.at >= pause && landing.at - roll!.at <= pause + 3 * 250, `fired ${landing.at - roll!.at} ms after the move (pause ${pause})`);
});

test('S11: across a whole 1-human + 3-bot match, no bot post-landing decision ever fires before its landing pause', () => {
  const { h, applied } = startRecording();
  let ticks = 0;
  while (h.session.roomPhase === 'playing' && ticks++ < 40_000) if (!humanActs(h)) h.clock.advance(100);
  assert.equal(h.session.roomPhase, 'finished');
  const seen = landings(applied);
  assert.ok(seen.length > 20, `bot moves observed (${seen.length})`);
  for (const l of seen) assert.ok(l.delay >= botLandingPauseMs(l.steps), `${l.bot} ${l.decision} after ${l.steps} tiles fired at ${l.delay} ms (< ${botLandingPauseMs(l.steps)})`);
  assert.ok(seen.some((l) => l.delay === botLandingPauseMs(l.steps)), 'the pause itself governs the timing (not some other delay)');
  for (const id of BOTS) assert.equal(h.rejections(id).length, 0, `${id} never had a command refused`);
});
