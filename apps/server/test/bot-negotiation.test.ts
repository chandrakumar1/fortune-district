/**
 * S16 — in live rooms, a bot never puts the same offer in front of a human twice: it waits while its offer is
 * pending (it used to re-propose every turn while a human hadn't answered, replacing the offer with an identical
 * one), never re-sends identical terms, and is told which seats are human.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Command, PlayerId } from '../src/engine.ts';
import { harness, legalFor, readyAll, sendCommand } from './harness.ts';
import type { Harness } from './harness.ts';

const HUMANS: readonly PlayerId[] = ['p1', 'p2'];
const BOTS: readonly PlayerId[] = ['p3', 'p4'];

/** A human who plays turns and either never answers offers or declines them all. */
function humanActs(h: Harness, me: PlayerId, answer: 'ignore' | 'decline'): Command | null {
  const s = h.state()!;
  const legal = legalFor(h, me);
  const offer = Object.values(s.pendingTrades).find((t) => t.counterparty === me);
  const pick =
    (answer === 'decline' && offer ? legal.find((c) => c.type === 'CANCEL_TRADE' && c.tradeId === offer.id) : undefined) ??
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

for (const answer of ['ignore', 'decline'] as const) {
  test(`S16: humans who ${answer} offers never see the same offer twice, and a bot never replaces its own pending offer`, () => {
    for (const seed of [4242, 7, 99]) {
      const h = harness(['Maya', 'Ravi'], { seed });
      readyAll(h);
      h.session.handle(h.clients['p1']!, { type: 'START', fillWithBots: true });
      let ticks = 0;
      while (h.session.roomPhase === 'playing' && ticks++ < 40_000) {
        const acted = HUMANS.map((p) => humanActs(h, p, answer)).some((c) => c !== null);
        if (!acted) h.clock.advance(100);
      }
      assert.equal(h.session.roomPhase, 'finished');
      const seen = new Set<string>();
      const proposerOf = new Map<number, PlayerId>();
      for (const e of h.state()!.eventLog) {
        if (e.type === 'TRADE_PROPOSED' && BOTS.includes(e.proposer)) {
          const key = `${e.proposer}>${e.counterparty}|${JSON.stringify(e.give)}|${JSON.stringify(e.receive)}`;
          assert.ok(!seen.has(key), `seed ${seed}: identical offer re-sent: ${key}`);
          seen.add(key);
          proposerOf.set(e.tradeId, e.proposer);
        } else if (e.type === 'TRADE_CANCELLED' && proposerOf.get(e.tradeId) === e.cancelledBy) {
          assert.fail(`seed ${seed}: ${e.cancelledBy} replaced its own still-pending offer ${e.tradeId}`);
        }
      }
      for (const id of BOTS) assert.equal(h.rejections(id).length, 0, `seed ${seed}: ${id} never had a command refused`);
    }
  });
}
