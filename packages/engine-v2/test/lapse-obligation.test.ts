/**
 * S9b — LAPSE_OBLIGATION (host-only). The server submits it only when an ABSENT payer's obligation window expires.
 * Its whole effect is the existing no-rescue-options-left outcome: the unpaid remainder becomes persistent debt,
 * DEBT_RECORDED + OBLIGATION_SETTLED are emitted, and play continues at the payer's action step. It must never
 * liquidate, pledge or draw credit (the locked Timeout Policy's rescue steps), even when those options remain.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, legalCommands } from '../src/index.ts';
import type { GameState, PlayerId } from '../src/index.ts';
import { actionsStep, active, eventsOf, inObligation, lobby, moveBy, must, mustFail, own, patchPlayer, player, started } from './helpers.ts';

const LAPSE = { type: 'LAPSE_OBLIGATION', by: 'host' } as const;

function setup(): { s: GameState; payer: PlayerId; owedTo: PlayerId; bystander: PlayerId } {
  const base = started();
  const [payer, owedTo, bystander] = base.players.map((p) => p.id) as [PlayerId, PlayerId, PlayerId];
  // The payer still HAS every rescue option: a developed district (liquidation), an unpledged district (pledge),
  // and emergency credit unused — LAPSE must use none of them.
  let s = own(base, payer, 1, 2, 100);
  s = own(s, payer, 2);
  s = own(s, owedTo, 9);
  s = inObligation(s, payer, owedTo, 9, 180, 0, false);
  return { s, payer, owedTo, bystander };
}

// --- legality ----------------------------------------------------------------

test('LAPSE_OBLIGATION: offered to the host (and only the host) while an obligation is pending', () => {
  const { s, payer, owedTo, bystander } = setup();
  assert.deepEqual(legalCommands(s, 'host'), [LAPSE]);
  for (const id of [payer, owedTo, bystander]) assert.ok(!legalCommands(s, id).some((c) => c.type === 'LAPSE_OBLIGATION'), `${id} is never offered it`);
});

test('LAPSE_OBLIGATION: a player may not submit it — not the payer, not anyone else', () => {
  const { s, payer, owedTo, bystander } = setup();
  for (const id of [payer, owedTo, bystander]) assert.equal(mustFail(applyCommand(s, { type: 'LAPSE_OBLIGATION', by: id })), 'NOT_YOUR_TURN');
});

test('LAPSE_OBLIGATION: illegal outside the obligation phase (lobby, roll step, actions step), and never offered there', () => {
  for (const s of [lobby(), started(), actionsStep(started())]) {
    assert.equal(mustFail(applyCommand(s, LAPSE)), 'WRONG_PHASE', `phase ${s.phase.kind}`);
    assert.ok(!legalCommands(s, 'host').some((c) => c.type === 'LAPSE_OBLIGATION'));
  }
});

// --- effect ------------------------------------------------------------------

test('LAPSE_OBLIGATION: the unpaid remainder becomes debt, DEBT_RECORDED then OBLIGATION_SETTLED, back to the payer\'s action step', () => {
  const { s, payer, owedTo } = setup();
  const { state, events } = must(applyCommand(s, LAPSE));
  assert.equal(player(state, payer).debt, player(s, payer).debt + 180);
  assert.deepEqual(
    events.map((e) => e.type),
    ['DEBT_RECORDED', 'OBLIGATION_SETTLED'],
  );
  const recorded = events[0] as Extract<(typeof events)[number], { type: 'DEBT_RECORDED' }>;
  assert.deepEqual({ player: recorded.player, owedTo: recorded.owedTo, tileIndex: recorded.tileIndex, amount: recorded.amount }, { player: payer, owedTo, tileIndex: 9, amount: 180 });
  assert.deepEqual(state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
});

test('LAPSE_OBLIGATION: never liquidates, pledges, draws credit or moves cash — every rescue option is left untouched', () => {
  const { s, payer, owedTo } = setup();
  const { state } = must(applyCommand(s, LAPSE));
  assert.deepEqual(state.ownership, s.ownership, 'no district changes hands');
  assert.deepEqual(state.development, s.development, 'no development liquidated');
  assert.deepEqual(state.pledged, s.pledged, 'nothing pledged');
  assert.equal(player(state, payer).emergencyCreditUsedThisMatch, player(s, payer).emergencyCreditUsedThisMatch, 'no emergency credit drawn');
  assert.equal(player(state, payer).cash, player(s, payer).cash, 'payer cash unchanged');
  assert.equal(player(state, owedTo).cash, player(s, owedTo).cash, 'the owner receives nothing extra');
});

test('LAPSE_OBLIGATION: same outcome as the engine\'s own no-rescue-options-left branch (one shared implementation)', () => {
  // The engine's own path: a payer with no districts, no cash and emergency credit already used lands on an owned
  // district — the shortfall becomes debt inside the ADVANCE itself, because no rescue option exists.
  const base = started();
  const payer = active(base);
  const owedTo = base.players.find((p) => p.id !== payer)!.id;
  const broke = patchPlayer(own(base, owedTo, 9), payer, { cash: 0, emergencyCreditUsedThisMatch: true });
  const natural = moveBy(broke, 5, 4); // lands on tile 9
  const [naturalDebt] = eventsOf(natural.events, 'DEBT_RECORDED');
  assert.ok(naturalDebt, 'fixture: the natural path recorded debt');

  // LAPSE on the equivalent open obligation (same payer, owner, tile and remainder) must give the identical result.
  const open = inObligation(broke, payer, owedTo, 9, naturalDebt.amount, 0, true);
  const lapsed = must(applyCommand(open, LAPSE));
  const [lapsedDebt] = eventsOf([...lapsed.events], 'DEBT_RECORDED');
  assert.deepEqual({ ...lapsedDebt!, seq: 0 }, { ...naturalDebt, seq: 0 });
  assert.equal(player(lapsed.state, payer).debt, player(natural.state, payer).debt);
  assert.deepEqual(lapsed.state.phase, natural.state.phase);
  assert.deepEqual(lapsed.events.map((e) => e.type), ['DEBT_RECORDED', 'OBLIGATION_SETTLED']);
  assert.deepEqual(natural.events.slice(-2).map((e) => e.type), ['DEBT_RECORDED', 'OBLIGATION_SETTLED']);
});
