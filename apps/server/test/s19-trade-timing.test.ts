/**
 * S19 — trading any time (except during an obligation or auction), through the real session: a non-active player's
 * proposal is accepted at any turn step and refused during an obligation/auction; and because proposals can now be
 * repeated off-turn, they never restart the active player's turn clock nor hold back a bot's pending decision.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOT_DELAY_MS } from '../src/match-session.ts';
import type { GameState, PlayerId } from '../src/engine.ts';
import { harness, legalFor, proposeTrade, readyAll, sendCommand, start } from './harness.ts';
import type { Harness } from './harness.ts';

/** Play buy-first turns until someone owns a district; returns that owner and the district. */
function untilSomeoneOwns(h: Harness): { owner: PlayerId; tile: number } {
  for (let i = 0; i < 400; i++) {
    const s = h.state()!;
    const owned = Object.entries(s.ownership)[0];
    if (owned && s.phase.kind === 'turn' && s.phase.step.kind === 'roll') return { owner: owned[1]!, tile: Number(owned[0]) };
    if (s.phase.kind === 'auction') {
      for (const id of s.phase.eligible) if (legalFor(h, id).some((c) => c.type === 'PASS_BID')) sendCommand(h, id, { type: 'PASS_BID', by: id, tileIndex: s.phase.tileIndex });
      h.clock.advance(8_000);
      continue;
    }
    if (s.phase.kind === 'obligation') {
      sendCommand(h, s.phase.payer, legalFor(h, s.phase.payer)[0]!);
      continue;
    }
    if (s.phase.kind !== 'turn') break;
    const p = s.phase.activePlayer;
    const legal = legalFor(h, p);
    sendCommand(h, p, legal.find((c) => c.type === 'BUY_DISTRICT') ?? legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'END_TURN')!);
  }
  throw new Error('nobody bought a district');
}

const proposals = (s: GameState) => s.eventLog.filter((e) => e.type === 'TRADE_PROPOSED').length;

test('S19 session: a player who is not active proposes during the active player\'s roll step — accepted', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  const { owner, tile } = untilSomeoneOwns(h);
  const active = (h.state()!.phase as { activePlayer: PlayerId }).activePlayer;
  const proposer = (['p1', 'p2', 'p3'] as PlayerId[]).find((id) => id !== active && id !== owner)!;
  const before = proposals(h.state()!);
  proposeTrade(h, proposer, owner, { district: null, cash: 125 }, { district: tile, cash: 0 });
  assert.equal(proposals(h.state()!), before + 1, 'accepted off-turn, before the active player has even rolled');
  assert.equal(h.rejections(proposer).length, 0);
});

test('S19 session: off-turn proposals never restart the active player\'s turn clock — an absent player still times out on schedule', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  const { owner, tile } = untilSomeoneOwns(h);
  const s = h.state()!;
  const active = (s.phase as { activePlayer: PlayerId }).activePlayer;
  const proposer = (['p1', 'p2', 'p3'] as PlayerId[]).find((id) => id !== active && id !== owner)!;
  const deadline = h.session.deadline!;
  assert.equal(deadline.actor, active);
  const count = h.session.commandCount;
  for (let i = 0; i < 3; i++) {
    h.clock.advance(5_000);
    proposeTrade(h, proposer, owner, { district: null, cash: i % 2 === 0 ? 125 : 250 }, { district: tile, cash: 0 }); // each replaces the last
    assert.equal(h.session.deadline!.endsAt, deadline.endsAt, `proposal ${i + 1}: the active player's clock is unchanged`);
  }
  assert.equal(h.session.commandCount, count + 3, 'three proposals accepted (each replacing the last)');
  h.clock.advance(deadline.endsAt - h.clock.now() - 1);
  assert.equal(h.session.commandCount, count + 3, 'not yet');
  h.clock.advance(1);
  const timedOut = h.session.record()!.commands.at(-1)!;
  assert.deepEqual([timedOut.type, timedOut.by], ['ADVANCE', active], 'the absent active player timed out exactly when first scheduled');
});

test('S19 session: a human proposing off-turn every 400 ms never holds back a bot — the bot still moves on its own schedule', () => {
  const h = harness(['Maya']);
  readyAll(h);
  h.session.handle(h.clients['p1']!, { type: 'START', fillWithBots: true });
  // Let the bots play (the human only rolls/declines/ends) until a bot owns a district and another bot is about to roll.
  let target: { owner: PlayerId; tile: number } | null = null;
  for (let i = 0; i < 20_000 && !target; i++) {
    const s = h.state()!;
    if (s.phase.kind === 'turn' && s.phase.activePlayer !== 'p1' && s.phase.step.kind === 'roll') {
      const owned = Object.entries(s.ownership).find(([, o]) => o !== 'p1' && o !== (s.phase as { activePlayer: PlayerId }).activePlayer);
      if (owned) target = { owner: owned[1]!, tile: Number(owned[0]) };
      if (target) break;
    }
    const mine = legalFor(h, 'p1');
    const pick = mine.find((c) => c.type === 'CANCEL_TRADE') ?? mine.find((c) => c.type === 'PASS_BID') ?? mine.find((c) => c.type === 'ADVANCE') ?? mine.find((c) => c.type === 'DECLINE_DISTRICT') ?? mine.find((c) => c.type === 'END_TURN') ?? (s.phase.kind === 'obligation' ? mine[0] : undefined);
    if (pick) sendCommand(h, 'p1', pick);
    else h.clock.advance(100);
  }
  assert.ok(target, 'reached a bot\'s roll step with another bot owning a district');
  const bot = (h.state()!.phase as { activePlayer: PlayerId }).activePlayer;
  const rolled = () => h.state()!.eventLog.some((e) => e.type === 'PLAYER_MOVED' && e.seq > startSeq && e.player === bot);
  const startSeq = h.state()!.nextSeq;
  let sent = 0;
  for (let t = 0; t < BOT_DELAY_MS.roll + 1_000 && !rolled(); t += 400) {
    proposeTrade(h, 'p1', target!.owner, { district: null, cash: sent++ % 2 === 0 ? 125 : 250 }, { district: target!.tile, cash: 0 });
    h.clock.advance(400);
  }
  assert.ok(sent >= 3, `the human kept proposing (${sent})`);
  assert.ok(rolled(), `${bot} moved within its ${BOT_DELAY_MS.roll} ms think time despite ${sent} off-turn proposals`);
});
