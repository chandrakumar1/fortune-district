/**
 * S14 — live rooms seat the improved greedy heuristic, and its trade offers go to whoever holds the district it wants:
 * in a 2-human + 2-bot room BOTH humans receive offers (the observed bug: every offer went to the same human, because
 * the old fallback picked the first candidate in seat order). A declined offer is never repeated.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { StrongGreedyBot, createBot } from '../src/bots.ts';
import type { Command, PlayerId } from '../src/engine.ts';
import { LIVE_BOT_KIND } from '../src/match-session.ts';
import { harness, legalFor, readyAll, sendCommand } from './harness.ts';
import type { Harness } from './harness.ts';

const HUMANS: readonly PlayerId[] = ['p1', 'p2'];
const BOTS: readonly PlayerId[] = ['p3', 'p4'];

/** A plain human: buys what it lands on (so it holds districts bots want), declines every offer, passes auctions, ends turns. */
function humanActs(h: Harness, me: PlayerId): Command | null {
  const s = h.state()!;
  const legal = legalFor(h, me);
  if (legal.length === 0) return null;
  const offerToMe = Object.values(s.pendingTrades).find((t) => t.counterparty === me);
  const pick =
    (offerToMe && legal.find((c) => c.type === 'CANCEL_TRADE' && c.tradeId === offerToMe.id)) ??
    legal.find((c) => c.type === 'PASS_BID') ??
    legal.find((c) => c.type === 'ADVANCE') ??
    legal.find((c) => c.type === 'BUY_DISTRICT') ??
    legal.find((c) => c.type === 'DECLINE_DISTRICT') ??
    legal.find((c) => c.type === 'END_TURN') ??
    (s.phase.kind === 'obligation' ? legal[0] : undefined);
  if (!pick) return null;
  sendCommand(h, me, pick);
  return pick;
}

function playRoom(seed: number): Harness {
  const h = harness(['Maya', 'Ravi'], { seed });
  readyAll(h);
  h.session.handle(h.clients['p1']!, { type: 'START', fillWithBots: true });
  assert.equal(h.session.roomPhase, 'playing');
  let ticks = 0;
  while (h.session.roomPhase === 'playing' && ticks++ < 40_000) {
    const acted = HUMANS.map((p) => humanActs(h, p)).some((c) => c !== null);
    if (!acted) h.clock.advance(100);
  }
  assert.equal(h.session.roomPhase, 'finished');
  return h;
}

test('S14: a live "greedy" seat is played by the improved heuristic (StrongGreedyBot)', () => {
  assert.equal(LIVE_BOT_KIND.greedy, 'strong-greedy');
  assert.ok(createBot(LIVE_BOT_KIND.greedy, 'p3', 1) instanceof StrongGreedyBot);
});

test('S14: in 2-human + 2-bot rooms, bot offers reach BOTH humans; no declined offer is ever repeated; no bot command is refused', () => {
  const toHuman: Record<PlayerId, number> = { p1: 0, p2: 0 };
  for (const seed of [4242, 7, 99]) {
    const h = playRoom(seed);
    const log = h.state()!.eventLog;
    const declined = new Set<string>();
    const proposals = new Map<number, string>();
    for (const e of log) {
      if (e.type === 'TRADE_PROPOSED' && BOTS.includes(e.proposer)) {
        if (HUMANS.includes(e.counterparty)) toHuman[e.counterparty]!++;
        const key = `${e.proposer}>${e.counterparty}|${JSON.stringify(e.give)}|${JSON.stringify(e.receive)}`;
        assert.ok(!declined.has(key), `seed ${seed}: ${e.proposer} re-proposed an offer ${e.counterparty} had declined`);
        proposals.set(e.tradeId, key);
      } else if (e.type === 'TRADE_CANCELLED' && HUMANS.includes(e.cancelledBy)) {
        const key = proposals.get(e.tradeId);
        if (key) declined.add(key);
      }
    }
    for (const id of BOTS) assert.equal(h.rejections(id).length, 0, `seed ${seed}: ${id} never had a command refused`);
  }
  assert.ok(toHuman['p1']! > 0 && toHuman['p2']! > 0, `both humans received offers (p1 ${toHuman['p1']}, p2 ${toHuman['p2']})`);
});
