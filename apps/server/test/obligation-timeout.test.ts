/**
 * S9b — the obligation phase no longer stalls an abandoned match. While the payer is DISCONNECTED, the obligation
 * window (the normal decision length) lapses it: the server submits the host-only LAPSE_OBLIGATION, the unpaid
 * remainder becomes debt, and play continues. A CONNECTED payer is never timed out there. Nothing is ever
 * liquidated, pledged or drawn on the absent player's behalf (locked Timeout Policy).
 *
 * The obligation is set up through the harness's applyCommand seam (the same test seam every server test already
 * routes through): right after the real START_MATCH, the opening player owes an outstanding payment. Everything
 * after that is the real engine driven by the real session timers.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand as realApply } from '../src/engine.ts';
import type { ApplyResult, Command, GameState, PlayerId } from '../src/engine.ts';
import { DEFAULT_TURN_MS } from '../src/match-session.ts';
import { harness, sendCommand, start } from './harness.ts';
import type { Harness } from './harness.ts';

const OWED = 200;
const TILE = 9;

/** A two-player match whose opening player starts in an outstanding ₡200 obligation to the other, with every rescue option still available. */
function obligatedMatch(): { h: Harness; payer: PlayerId; owedTo: PlayerId } {
  let payer: PlayerId = 'p1';
  let owedTo: PlayerId = 'p2';
  const h = harness(['Maya', 'Ravi'], {
    applyCommand: (state: GameState, command: Command): ApplyResult => {
      const r = realApply(state, command);
      if (!r.ok || command.type !== 'START_MATCH' || r.state.phase.kind !== 'turn') return r;
      payer = r.state.phase.activePlayer;
      owedTo = r.state.players.find((p) => p.id !== payer)!.id;
      const s: GameState = {
        ...r.state,
        ownership: { ...r.state.ownership, [TILE]: owedTo },
        phase: { kind: 'obligation', payer, owedTo, tileIndex: TILE, amountRemaining: OWED, emergencyCreditUsed: false },
      };
      return { ...r, state: s };
    },
  });
  start(h);
  return { h, payer, owedTo };
}

const debtOf = (h: Harness, p: PlayerId): number => h.state()!.players.find((x) => x.id === p)!.debt;
const cashOf = (h: Harness, p: PlayerId): number => h.state()!.players.find((x) => x.id === p)!.cash;

test('S9b: a CONNECTED payer is never timed out in the obligation phase — no deadline, no lapse, however long they take', () => {
  const { h, payer } = obligatedMatch();
  assert.equal(h.state()!.phase.kind, 'obligation');
  assert.equal(h.session.deadline, null);
  const before = h.session.commandCount;
  h.clock.advance(10 * DEFAULT_TURN_MS);
  assert.equal(h.state()!.phase.kind, 'obligation', 'still waiting for the payer');
  assert.equal(h.session.commandCount, before, 'nothing was submitted for them');
  assert.equal(debtOf(h, payer), 0);
});

test('S9b: when the payer disconnects, their window starts; on expiry the server lapses the obligation — debt only, no rescue step', () => {
  const { h, payer, owedTo } = obligatedMatch();
  const cashBefore = cashOf(h, payer);
  const owedToCashBefore = cashOf(h, owedTo);
  h.session.leave(h.clients[payer]!);
  const d = h.session.deadline!;
  assert.ok(d, 'a window is armed for the absent payer');
  assert.equal(d.actor, payer);
  assert.equal(d.totalMs, DEFAULT_TURN_MS);

  h.clock.advance(DEFAULT_TURN_MS - 1);
  assert.equal(h.state()!.phase.kind, 'obligation', 'not before the window ends');
  h.clock.advance(1);

  const s = h.state()!;
  assert.deepEqual(s.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
  assert.equal(debtOf(h, payer), OWED, 'the unpaid remainder became debt');
  assert.equal(cashOf(h, payer), cashBefore, 'no cash moved');
  assert.equal(cashOf(h, owedTo), owedToCashBefore);
  assert.equal(s.players.find((p) => p.id === payer)!.emergencyCreditUsedThisMatch, false, 'no emergency credit drawn');
  assert.ok(!s.eventLog.some((e) => e.type === 'DEVELOPMENT_LIQUIDATED' || e.type === 'DISTRICT_PLEDGED' || e.type === 'EMERGENCY_CREDIT_DRAWN'), 'no rescue step was taken');
  assert.deepEqual(h.session.record()!.commands.at(-1), { type: 'LAPSE_OBLIGATION', by: 'host' }, 'the lapse is an ordinary logged engine command');
});

test('S9b: a payer who rejoins before the window ends gets their obligation back, untimed', () => {
  const { h, payer } = obligatedMatch();
  h.session.leave(h.clients[payer]!);
  assert.ok(h.session.deadline);
  h.clock.advance(DEFAULT_TURN_MS / 2);
  assert.ok(h.session.rejoin('c-back', h.tokens[payer]!));
  assert.equal(h.session.deadline, null, 'the window is cancelled on return');
  h.clock.advance(10 * DEFAULT_TURN_MS);
  assert.equal(h.state()!.phase.kind, 'obligation', 'still theirs to resolve');
  assert.equal(debtOf(h, payer), 0);
});

test('S9b: a client can never submit LAPSE_OBLIGATION — it is host-only', () => {
  const { h, payer, owedTo } = obligatedMatch();
  for (const p of [payer, owedTo]) sendCommand(h, p, { type: 'LAPSE_OBLIGATION', by: p } as unknown as Command);
  assert.equal(h.state()!.phase.kind, 'obligation');
  for (const p of [payer, owedTo]) {
    const rejected = h.rejections(p).at(-1)!.message as { code: string; commandType: string };
    assert.equal(rejected.commandType, 'LAPSE_OBLIGATION');
    assert.equal(rejected.code, 'HOST_ONLY');
  }
});

test('S9b: an abandoned match whose absent player owes a payment runs on timeouts all the way to MATCH_ENDED', () => {
  const { h, payer } = obligatedMatch();
  // Everyone walks away mid-obligation.
  for (const c of Object.values(h.clients)) h.session.leave(c);
  assert.equal(h.state()!.phase.kind, 'obligation');

  let ticks = 0;
  while (h.session.roomPhase === 'playing' && ticks++ < 5000) h.clock.advance(DEFAULT_TURN_MS);

  assert.equal(h.session.roomPhase, 'finished', `finished after ${ticks} timer windows`);
  const log = h.state()!.eventLog;
  assert.ok(log.some((e) => e.type === 'MATCH_ENDED'), 'the engine reached MATCH_ENDED');
  assert.ok(debtOf(h, payer) >= OWED, 'the absent payer carries the lapsed shortfall as debt');
  const commands = h.session.record()!.commands;
  assert.ok(commands.some((c) => c.type === 'LAPSE_OBLIGATION'));
  assert.ok(!commands.some((c) => ['BUY_DISTRICT', 'ACCEPT_TRADE', 'DRAW_EMERGENCY_CREDIT', 'PLEDGE_DISTRICT', 'LIQUIDATE_DEVELOPMENT'].includes(c.type)), 'no never-automatic command was ever submitted');
});
