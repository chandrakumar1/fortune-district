import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AUCTION_BID_RESET_MS, DEFAULT_AUCTION_MS, DEFAULT_TURN_MS } from '../src/match-session.ts';
import type { GameState } from '../src/engine.ts';
import { harness, legalFor, sendCommand, start } from './harness.ts';
import type { Harness } from './harness.ts';

function record(h: Harness) {
  return h.session.record()!.commands;
}

/** Drive until an auction is open (the active player declines an offer). */
function reachAuction(h: Harness): void {
  for (let i = 0; i < 400 && h.state()!.phase.kind !== 'auction'; i++) {
    const s = h.state()!;
    if (s.phase.kind !== 'turn') break;
    const p = s.phase.activePlayer;
    const legal = legalFor(h, p);
    const pick = legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN');
    if (!pick) break;
    sendCommand(h, p, pick);
  }
  assert.equal(h.state()!.phase.kind, 'auction', 'reached an auction');
}

/** Resolve any pending 'obligation' phase with a real command (never timer-driven — see match-session.ts's own comment on why no timer is ever armed there), then advance the clock by `ms`. */
function advanceThroughObligations(h: Harness, ms: number): void {
  const resolveObligations = () => {
    while (h.state()?.phase.kind === 'obligation') {
      const payer = (h.state()!.phase as { payer: string }).payer;
      sendCommand(h, payer, legalFor(h, payer)[0]!);
    }
  };
  resolveObligations();
  h.clock.advance(ms);
  resolveObligations();
}

test('timers: default values — 20 000 ms per decision; the S18b auction clock is 8 000 ms on open, reset to 5 000 ms by each bid', () => {
  assert.equal(DEFAULT_TURN_MS, 20_000);
  assert.equal(DEFAULT_AUCTION_MS, 8_000);
  assert.equal(AUCTION_BID_RESET_MS, 5_000);
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const d = h.session.deadline!;
  assert.equal(d.kind, 'turn');
  assert.equal(d.totalMs, 20_000);
  assert.equal(d.endsAt - d.serverNow, 20_000);
  assert.equal(d.serverNow, h.clock.now());
  const s = h.state()!;
  assert.equal(s.phase.kind === 'turn' && s.phase.activePlayer, d.actor);
});

test('timers: advance(19 999) does nothing; advance(1) submits the locked-policy safe default for the current step and enters the engine/replay log', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const before = h.session.commandCount;
  const epoch = h.session.epoch;
  const stepKind = (h.state()!.phase as { step: { kind: string } }).step.kind;
  assert.equal(stepKind, 'roll', 'a fresh turn starts in the roll step');
  h.clock.advance(19_999);
  assert.equal(h.session.commandCount, before);
  assert.equal(h.session.epoch, epoch);
  h.clock.advance(1);
  assert.equal(h.session.commandCount, before + 1);
  const cmd = record(h).at(-1)!;
  assert.equal(cmd.type, 'ADVANCE', 'the roll step\'s locked safe default is ADVANCE — never an automatic buy/accept/credit/pledge/liquidation');
  assert.notEqual(cmd.by, 'host', 'the timeout submits the real player\'s own command, not a host-authored one — engine-v2 has no TURN_TIMED_OUT at all');
  assert.ok(h.session.epoch > epoch, 'a new decision was armed');
  assert.equal(h.session.deadline?.kind, 'turn');
});

test('timers: a stale timer callback is a no-op once the player has acted (epoch check)', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const s = h.state()!;
  const p = s.phase.kind === 'turn' ? s.phase.activePlayer : '';
  const epochBefore = h.session.epoch;
  h.clock.advance(15_000);
  sendCommand(h, p, legalFor(h, p).find((c) => c.type === 'ADVANCE')!); // acted at 15 s → new decision, new epoch
  assert.ok(h.session.epoch > epochBefore);
  const count = h.session.commandCount;
  h.clock.advance(5_000); // the old 20 s deadline would have fallen here
  assert.equal(h.session.commandCount, count, 'no timeout from the superseded deadline');
  const stepKind = (h.state()!.phase as { step?: { kind: string } }).step?.kind;
  h.clock.advance(15_000); // the new deadline (armed at 15 s) expires at 35 s
  assert.equal(h.session.commandCount, count + 1, 'exactly one new command entered from the new deadline');
  const expected = stepKind === 'buy_or_decline' ? 'DECLINE_DISTRICT' : stepKind === 'actions' ? 'END_TURN' : 'ADVANCE';
  assert.equal(record(h).at(-1)!.type, expected);
});

type AuctionPhase = Extract<GameState['phase'], { kind: 'auction' }>;
const auction = (h: Harness): AuctionPhase => h.state()!.phase as AuctionPhase;
const bidOf = (h: Harness, id: string) => legalFor(h, id).find((c) => c.type === 'SUBMIT_BID');

test('timers: S18b ascending clock — 8 s from opening, every new bid resets it to 5 s; expiry submits the host-only CLOSE_AUCTION and the high bidder wins', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  reachAuction(h);
  const d = h.session.deadline!;
  assert.equal(d.kind, 'auction');
  assert.equal(d.actor, null);
  assert.equal(d.totalMs, 8_000);
  const [first, second] = auction(h).eligible.filter((id) => bidOf(h, id) !== undefined);
  assert.ok(first && second, 'two players can bid');
  h.clock.advance(7_000);
  sendCommand(h, first, bidOf(h, first)!);
  assert.equal(h.state()!.phase.kind, 'auction');
  assert.equal(h.session.deadline!.totalMs, 5_000, 'a bid resets the clock to 5 s');
  assert.equal(h.session.deadline!.endsAt, h.clock.now() + 5_000);
  h.clock.advance(4_000);
  const raise = bidOf(h, second)!;
  assert.ok(raise.type === 'SUBMIT_BID' && raise.amount > auction(h).bids[first]!, 'the next bid must beat the current high bid');
  sendCommand(h, second, raise);
  assert.equal(h.session.deadline!.endsAt, h.clock.now() + 5_000, 'reset again by the raise');
  assert.equal(bidOf(h, second), undefined, 'the high bidder cannot bid against themself');
  h.clock.advance(4_999);
  assert.equal(h.state()!.phase.kind, 'auction', 'the clock has not run out');
  const count = h.session.commandCount;
  h.clock.advance(1);
  const close = record(h)[count]!;
  assert.deepEqual([close.type, close.by], ['CLOSE_AUCTION', 'host'], 'the server closes the auction — no PASS_BID is invented for anyone');
  const resolved = h.session.eventLog().filter((e) => e.type === 'AUCTION_RESOLVED').at(-1)!;
  assert.ok(resolved.type === 'AUCTION_RESOLVED' && resolved.winner === second && resolved.winningBid === raise.amount);
  assert.equal(h.state()!.phase.kind, 'turn', 'back to the opener');
  assert.equal(h.session.deadline?.kind, 'turn');
});

test('timers: S18b — the auction closes at once (host CLOSE_AUCTION) when nobody but the high bidder can still act', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  reachAuction(h);
  const bidders = auction(h).eligible.filter((id) => bidOf(h, id) !== undefined);
  const tileIndex = auction(h).tileIndex;
  sendCommand(h, bidders[0]!, bidOf(h, bidders[0]!)!);
  for (const id of bidders.slice(1, -1)) sendCommand(h, id, { type: 'PASS_BID', by: id, tileIndex });
  assert.equal(h.state()!.phase.kind, 'auction', 'still open — one challenger has not dropped out');
  const count = h.session.commandCount;
  const last = bidders.at(-1)!;
  sendCommand(h, last, { type: 'PASS_BID', by: last, tileIndex });
  assert.deepEqual(record(h).slice(count).map((c) => [c.type, c.by]), [['PASS_BID', last], ['CLOSE_AUCTION', 'host']]);
  const resolved = h.session.eventLog().filter((e) => e.type === 'AUCTION_RESOLVED').at(-1)!;
  assert.ok(resolved.type === 'AUCTION_RESOLVED' && resolved.winner === bidders[0]);
  assert.equal(h.state()!.phase.kind, 'turn', 'resolved without waiting for the clock');
});

test('timers: S18b — an auction nobody bids in closes with no winner once everyone has passed, or when the 8 s clock runs out', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  reachAuction(h);
  const count = h.session.commandCount;
  h.clock.advance(7_999);
  assert.equal(h.session.commandCount, count);
  h.clock.advance(1);
  assert.deepEqual(record(h).slice(count).map((c) => [c.type, c.by]), [['CLOSE_AUCTION', 'host']]);
  const resolved = h.session.eventLog().filter((e) => e.type === 'AUCTION_RESOLVED').at(-1)!;
  assert.ok(resolved.type === 'AUCTION_RESOLVED' && resolved.winner === null);

  const g = harness(['Maya', 'Ravi', 'Lee']);
  start(g);
  reachAuction(g);
  const tileIndex = auction(g).tileIndex;
  const before = g.session.commandCount;
  const eligible = auction(g).eligible;
  for (const id of eligible) sendCommand(g, id, { type: 'PASS_BID', by: id, tileIndex });
  assert.deepEqual(record(g).slice(before).map((c) => c.type), [...eligible.map(() => 'PASS_BID'), 'CLOSE_AUCTION']);
  assert.equal(g.state()!.phase.kind, 'turn');
});

test('timers: a disconnected active player keeps timing out under normal rules — the match never pauses', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const s = h.state()!;
  const active = s.phase.kind === 'turn' ? s.phase.activePlayer : '';
  h.session.leave(h.clients[active]!);
  assert.equal(h.lastView(active === 'p1' ? 'p2' : 'p1')!.presence.players[active]!.connected, false);
  const before = h.session.commandCount;
  h.clock.advance(20_000);
  assert.equal(h.session.commandCount, before + 1);
  assert.notEqual(record(h).at(-1)!.by, 'host', 'the submitted default is still the absent player\'s own command');
  h.clock.advance(20_000);
  assert.ok(h.session.commandCount >= before + 2, 'timeouts keep coming while they are away');
});

test('timers: nothing is armed after the match ends', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  // Let the whole match play out: turn/auction decisions are timer-driven;
  // any 'obligation' phase (no timer by design — locked policy) is resolved
  // with a real command instead, exactly as a real session would require.
  for (let i = 0; i < 400 && h.session.roomPhase === 'playing'; i++) advanceThroughObligations(h, 20_000);
  assert.equal(h.session.roomPhase, 'finished');
  assert.equal(h.session.deadline, null);
  assert.equal(h.clock.pending, 0);
  const count = h.session.commandCount;
  h.clock.advance(60_000);
  assert.equal(h.session.commandCount, count);
});
