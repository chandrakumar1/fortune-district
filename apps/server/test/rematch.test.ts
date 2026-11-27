/**
 * S30 — rematch. MatchSession on a FakeClock: the finished room gathers "Play again" answers in a bounded window
 * (resolving early once every connected human has answered; leaving counts as no), and a rematch room seats its
 * ticket holders ready, carries the bot seats over, fills absent humans' seats with bots, and starts itself — at
 * once when everyone is there, or when the join window ends. MatchRoom: tickets are the only way into a rematch room,
 * and the finished room is not disposed while a rematch is being gathered.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import type { Client } from '@colyseus/core';

import { FakeClock } from '../src/clock.ts';
import { FINISHED_GRACE_MS, JOIN_ERROR, MatchRoom, REMATCH_HANDOVER_MS, prepareRematch } from '../src/match-room.ts';
import { REMATCH_JOIN_MS, REMATCH_WINDOW_MS } from '../src/match-session.ts';
import type { RematchPlan } from '../src/match-session.ts';
import { harness, playToEnd, readyAll } from './harness.ts';

const finished = (names: readonly string[], withBots = false) => {
  const plans: RematchPlan[] = [];
  const h = harness(names, { onRematch: (plan) => plans.push(plan) });
  readyAll(h);
  h.session.handle(h.clients[h.session.creator!]!, { type: 'START', ...(withBots ? { fillWithBots: true } : {}) });
  assert.equal(h.session.roomPhase, 'playing');
  playToEnd(h, 20_000);
  const phase = (): string => h.session.roomPhase;
  // bots play on the clock — let them finish
  for (let i = 0; i < 20_000 && phase() !== 'finished'; i++) h.clock.advance(1_000);
  assert.equal(phase(), 'finished');
  return { h, plans };
};
const rematch = (h: ReturnType<typeof finished>['h'], p: string, accept = true) => h.session.handle(h.clients[p]!, { type: 'REMATCH', accept });

test('S30: REMATCH is refused before the match has finished', () => {
  const h = harness(['Ana', 'Ben'], { onRematch: () => undefined });
  h.session.handle(h.clients['p1']!, { type: 'REMATCH', accept: true });
  assert.equal(h.rejections('p1').at(-1)?.message.type === 'REJECTED' && (h.rejections('p1').at(-1)!.message as { code: string }).code, 'WRONG_ROOM_PHASE');
});

test('S30: a lone human with bots — "Play again" resolves at once; bots carry over by name, seat count kept', () => {
  const { h, plans } = finished(['Ana'], true);
  rematch(h, 'p1');
  assert.equal(plans.length, 1);
  assert.deepEqual(plans[0]!.humans, [{ playerId: 'p1', displayName: 'Ana' }]);
  assert.deepEqual(plans[0]!.botNames, ['Bot 1', 'Bot 2', 'Bot 3']);
  assert.equal(plans[0]!.seatCount, 4);
  assert.equal(h.lastView('p1')!.presence.rematch?.starting, true);
});

test('S30: the first click opens a bounded window — presence says who is coming; the clicker never waits past it', () => {
  const { h, plans } = finished(['Ana', 'Ben', 'Cy']);
  rematch(h, 'p2');
  const r = h.lastView('p1')!.presence.rematch!;
  assert.deepEqual(r.accepted, ['p2']);
  assert.equal(r.endsAt - r.serverNow, REMATCH_WINDOW_MS);
  assert.equal(r.starting, false);
  assert.equal(plans.length, 0, 'waits for the others');
  rematch(h, 'p3');
  assert.equal(plans.length, 0);
  h.clock.advance(REMATCH_WINDOW_MS);
  assert.equal(plans.length, 1, 'the window ended — go with whoever accepted');
  assert.deepEqual(plans[0]!.humans.map((x) => x.displayName), ['Ben', 'Cy']);
  assert.deepEqual(plans[0]!.botNames, []);
  assert.equal(plans[0]!.seatCount, 3, 'Ana’s seat becomes a bot in the new room');
});

test('S30: everyone connected accepting resolves early; leaving counts as not coming; withdrawing closes an empty window', () => {
  const a = finished(['Ana', 'Ben']);
  rematch(a.h, 'p1');
  rematch(a.h, 'p2');
  assert.equal(a.plans.length, 1, 'both said yes — no waiting');
  const b = finished(['Ana', 'Ben']);
  rematch(b.h, 'p1');
  b.h.session.leave(b.h.clients['p2']!);
  assert.equal(b.plans.length, 1, 'the only other human left — go now');
  assert.deepEqual(b.plans[0]!.humans.map((x) => x.playerId), ['p1']);
  const c = finished(['Ana', 'Ben']);
  rematch(c.h, 'p1');
  rematch(c.h, 'p1', false);
  assert.equal(c.h.lastView('p2')!.presence.rematch, undefined, 'nobody wants it any more');
  c.h.clock.advance(REMATCH_WINDOW_MS);
  assert.equal(c.plans.length, 0);
});

test('S30 rematch room: ticket holders arrive ready; bots carried over by name; a no-show’s seat becomes a bot after the join window', () => {
  const h = harness([], { rematch: { expectedHumans: 2, botNames: ['Bot 2'], seatCount: 4 } });
  const r = h.session.join('c1', 'Ana');
  assert.ok(r.ok);
  h.clients[r.playerId] = 'c1';
  assert.equal(h.session.roomPhase, 'lobby', 'still waiting for the second ticket holder');
  h.clock.advance(REMATCH_JOIN_MS);
  assert.equal(h.session.roomPhase, 'playing', 'started without the no-show');
  const seats = h.session.seats.map((s) => `${s.displayName}:${s.controller}`);
  assert.deepEqual(seats, ['Ana:human', 'Bot 2:bot', 'Bot 1:bot', 'Bot 3:bot']);
});

test('S30 rematch room: starts the moment the last expected human arrives', () => {
  const h = harness([], { rematch: { expectedHumans: 2, botNames: [], seatCount: 2 } });
  assert.ok(h.session.join('c1', 'Ana').ok);
  assert.equal(h.session.roomPhase, 'lobby');
  assert.ok(h.session.join('c2', 'Ben').ok);
  assert.equal(h.session.roomPhase, 'playing');
  assert.deepEqual(h.session.seats.map((s) => s.controller), ['human', 'human'], 'humans stay humans; no bots added to a two-human match');
});

// --- adapter ------------------------------------------------------------------------------------------------------

function fakeClient(sessionId: string): Client & { outbox: { type: string; message: unknown }[] } {
  const outbox: { type: string; message: unknown }[] = [];
  return { sessionId, outbox, send: (type: string | number, message?: unknown) => outbox.push({ type: String(type), message }) } as unknown as Client & { outbox: { type: string; message: unknown }[] };
}
class TestRoom extends MatchRoom {
  readonly fake = new FakeClock(5_000_000);
  disconnected = 0;
  plans: RematchPlan[] = [];
  protected override createClock() {
    return this.fake;
  }
  override disconnect(): Promise<void> {
    this.disconnected++;
    return Promise.resolve();
  }
  protected override async createRematch(plan: RematchPlan): Promise<void> {
    this.plans.push(plan);
  }
}

test('S30 adapter: REMATCH reaches the session; the finished room stays up through the window plus the handover', () => {
  const r = new TestRoom();
  (r as unknown as { _listing: { private: boolean } })._listing = { private: false };
  r.onCreate({ seed: 4242 });
  const a = fakeClient('a');
  const b = fakeClient('b');
  r.onJoin(a, { displayName: 'Ana' });
  r.onJoin(b, { displayName: 'Ben' });
  r.handleClientMessage(a, 'READY', { ready: true });
  r.handleClientMessage(b, 'READY', { ready: true });
  r.handleClientMessage(a, 'START', {});
  // Finish quickly: let every turn time out.
  for (let i = 0; i < 5_000 && r.session.roomPhase !== 'finished'; i++) r.fake.advance(20_000);
  assert.equal(r.session.roomPhase, 'finished');
  r.fake.advance(FINISHED_GRACE_MS - 5_000); // 5 s of grace left
  r.handleClientMessage(a, 'REMATCH', { accept: true });
  r.fake.advance(5_000);
  assert.equal(r.disconnected, 0, 'not closed while the rematch is being gathered');
  r.fake.advance(REMATCH_WINDOW_MS - 5_000);
  assert.equal(r.plans.length, 1, 'the window ended with Ana alone');
  r.fake.advance(REMATCH_HANDOVER_MS - 1);
  assert.equal(r.disconnected, 0, 'still up for the handover');
  r.fake.advance(1);
  assert.equal(r.disconnected, 1);
});

test('S30 adapter: an ordinary room ignores a forged rematch key; a rematch room seats only valid, unused tickets, under the old name', () => {
  const plain = new TestRoom();
  plain.onCreate({ rematchKey: 'forged' });
  assert.equal(plain.session.isRematchRoom, false);
  plain.onJoin(fakeClient('x'), { rematchTicket: 'nope', displayName: 'Xan' });
  assert.equal(plain.session.seats[0]?.displayName, 'Xan', 'an ordinary lobby join');

  const { key, tickets } = prepareRematch({ humans: [{ playerId: 'p3', displayName: 'Cy' }], botNames: ['Bot 1'], seatCount: 2 });
  const r = new TestRoom();
  (r as unknown as { _listing: { private: boolean } })._listing = { private: false };
  r.onCreate({ rematchKey: key });
  assert.equal(r.session.isRematchRoom, true);
  assert.equal((r as unknown as { _listing: { private: boolean } })._listing.private, true, 'hidden from matchmaking at once');
  const refuse = (opts: object) => {
    try {
      r.onJoin(fakeClient(`z${Math.random()}`), opts);
      return null;
    } catch (e) {
      return (e as { code?: number }).code ?? null;
    }
  };
  assert.equal(refuse({ displayName: 'Stranger' }), JOIN_ERROR.REMATCH_TICKET, 'no ticket');
  assert.equal(refuse({ rematchTicket: 'wrong' }), JOIN_ERROR.REMATCH_TICKET, 'unknown ticket');
  const ticket = tickets.get('p3')!;
  const cy = fakeClient('cy');
  r.onJoin(cy, { rematchTicket: ticket, displayName: 'Someone else' });
  assert.equal(r.session.seats[0]?.displayName, 'Cy', 'the seat keeps its old name');
  assert.equal(r.session.roomPhase, 'playing', 'the only expected human arrived — started, with the bot');
  assert.deepEqual(r.session.seats.map((s) => `${s.displayName}:${s.controller}`), ['Cy:human', 'Bot 1:bot']);
  assert.equal(cy.outbox[0]?.type, 'WELCOME', 'a fresh rejoin token, the normal way');
  assert.equal(refuse({ rematchTicket: ticket }), JOIN_ERROR.REMATCH_TICKET, 'a ticket is single-use');
});
