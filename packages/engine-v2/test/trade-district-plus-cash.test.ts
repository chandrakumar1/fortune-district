/**
 * S13b (owner-approved engine change): a trade side may hold a district AND a cash tier together, so a balanced
 * swap (district ↔ district + cash) is expressible. Nothing else about validation changed: cash alongside a
 * district must still be one of TRADE_CASH_TIERS, at most one district per side, affordability and ownership are
 * still checked at proposal and re-checked at acceptance.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TRADE_CASH_TIERS, applyCommand, validateTradeOffer } from '../src/index.ts';
import type { GameState, PlayerId } from '../src/index.ts';
import { actionsStep, active, apply, eventsOf, mustFail, offer, own, patchPlayer, player, started } from './helpers.ts';

function setup() {
  let s = started(3, 42);
  const proposer = active(s);
  const counterparty = s.players.find((p) => p.id !== proposer)!.id;
  s = actionsStep(s);
  s = own(s, proposer, 1, 2, 265); // developed: level 2, with spend
  s = own(s, counterparty, 9, 0, 0);
  return { s, proposer, counterparty };
}

test('S13b trade: district + cash tier on ONE side ↔ district resolves — both districts swap, the cash moves, development travels with its district', () => {
  const { s, proposer, counterparty } = setup();
  const pCash = player(s, proposer).cash;
  const cCash = player(s, counterparty).cash;

  // The counterparty gives district 9 plus ₡125 for the proposer's developed district 1.
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([9], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
  assert.equal(player(r.state, proposer).cash, pCash + 125);
  assert.equal(player(r.state, counterparty).cash, cCash - 125);
  assert.equal(r.state.development[1], 2, 'development transfers with the district, unchanged');
  assert.equal(r.state.developmentSpend[1], 265);
  assert.equal(Object.keys(r.state.pendingTrades).length, 0);
  assert.deepEqual(eventsOf(r.events, 'TRADE_RESOLVED')[0]!.receive, offer([9], 125));
});

test('S13b trade: the proposer may put the cash on its own side too (district + ₡400 ↔ district)', () => {
  const { s, proposer, counterparty } = setup();
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1], 400), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
  assert.equal(player(r.state, proposer).cash, player(s, proposer).cash - 400);
  assert.equal(player(r.state, counterparty).cash, player(s, counterparty).cash + 400);
});

test('S13b trade: district + cash on BOTH sides is valid (owner decision: allowed) and nets out on resolution', () => {
  const { s, proposer, counterparty } = setup();
  assert.equal(validateTradeOffer(s, proposer, counterparty, offer([1], 125), offer([9], 250)), null);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1], 125), receive: offer([9], 250) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
  assert.equal(player(r.state, proposer).cash, player(s, proposer).cash - 125 + 250);
  assert.equal(player(r.state, counterparty).cash, player(s, counterparty).cash - 250 + 125);
});

test('S13b trade: cash alongside a district must still be a fixed tier — an arbitrary amount is refused', () => {
  const { s, proposer, counterparty } = setup();
  for (const cash of [1, 50, 124, 375, 401]) {
    assert.ok(!TRADE_CASH_TIERS.includes(cash));
    const reason = validateTradeOffer(s, proposer, counterparty, offer([1]), offer([9], cash));
    assert.match(reason ?? '', /fixed tiers/, `₡${cash} beside a district is refused`);
  }
  for (const cash of TRADE_CASH_TIERS) assert.equal(validateTradeOffer(s, proposer, counterparty, offer([1]), offer([9], cash)), null, `₡${cash} is a tier`);
});

test('S13b trade: unchanged — still at most one district per side, never cash for cash, affordability still checked', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 5, 0, 0);
  assert.match(validateTradeOffer(s, proposer, counterparty, offer([1, 5], 125), offer([9])) ?? '', /at most one district/);
  assert.match(validateTradeOffer(s, proposer, counterparty, offer([], 125), offer([], 250)) ?? '', /at least one district/);
  const poor = patchPlayer(s, counterparty, { cash: 100 });
  assert.match(validateTradeOffer(poor, proposer, counterparty, offer([1]), offer([9], 125)) ?? '', /cannot afford/);
});

test('S13b trade: acceptance re-validates a district + cash offer — cash spent in between makes it fail cleanly', () => {
  const { s, proposer, counterparty } = setup();
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([9], 250) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const drained = patchPlayer(proposed.state, counterparty, { cash: 200 });
  const code = mustFail(applyAccept(drained, counterparty, tradeId));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
  assert.equal(drained.ownership[1], proposer, 'nothing moved');
});

function applyAccept(state: GameState, by: PlayerId, tradeId: number) {
  return applyCommand(state, { type: 'ACCEPT_TRADE', by, tradeId });
}
