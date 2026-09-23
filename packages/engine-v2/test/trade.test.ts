/**
 * Phase C8 — Player-to-Player Trading (docs/GAME_DESIGN_V0.2.md §25.7, §12).
 * Trading is an optional interaction within the active player's own
 * `'actions'` step — it never introduces a phase of its own. A pending
 * trade (`GameState.pendingTrade`) is proposed by the active player,
 * confirmed by the counterparty (`ACCEPT_TRADE`), and resolves atomically;
 * either party may `CANCEL_TRADE` at any time while it's pending.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, districtsOf, hashState, incomeFor, legalCommands, ownsFullNetwork } from '../src/index.ts';
import { actionsStep, active, apply, eventsOf, inAuction, inObligation, mustFail, offer, own, patchPlayer, pledge, player, started, withPendingTrade } from './helpers.ts';
import type { GameState } from '../src/index.ts';

function setup(n = 3, seed = 42) {
  let s = started(n, seed);
  const proposer = active(s);
  const others = s.players.filter((p) => p.id !== proposer).map((p) => p.id);
  s = actionsStep(s);
  return { s, proposer, counterparty: others[0]!, bystander: others[1] };
}

// ---------------------------------------------------------------------------
// Valid trade shapes (§25.7: property ↔ cash, property ↔ property,
// property + cash ↔ property, multiple assets ↔ multiple assets)
// ---------------------------------------------------------------------------

test('trade: a valid district-for-cash trade resolves — district moves to the proposer, cash moves to the counterparty', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposerCash = player(s, proposer).cash;
  const counterpartyCash = player(s, counterparty).cash;

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(player(r.state, proposer).cash, proposerCash + 100);
  assert.equal(player(r.state, counterparty).cash, counterpartyCash - 100);
  assert.equal(r.state.pendingTrade, null);
});

test('trade: a valid cash-for-district trade resolves — cash moves to the counterparty, district moves to the proposer', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 9, 0, 0);
  const proposerCash = player(s, proposer).cash;
  const counterpartyCash = player(s, counterparty).cash;

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 100), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[9], proposer);
  assert.equal(player(r.state, proposer).cash, proposerCash - 100);
  assert.equal(player(r.state, counterparty).cash, counterpartyCash + 100);
});

test('trade: a valid district-for-district trade resolves — ownership swaps, no cash moves', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = own(s, counterparty, 9, 0, 0);
  const proposerCash = player(s, proposer).cash;
  const counterpartyCash = player(s, counterparty).cash;

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
  assert.equal(player(r.state, proposer).cash, proposerCash);
  assert.equal(player(r.state, counterparty).cash, counterpartyCash);
});

test('trade: a valid mixed trade (property + cash ↔ multiple properties) resolves atomically', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = own(s, counterparty, 9, 0, 0);
  s = own(s, counterparty, 5, 0, 0);
  const proposerCash = player(s, proposer).cash;
  const counterpartyCash = player(s, counterparty).cash;

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1], 50), receive: offer([9, 5]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
  assert.equal(r.state.ownership[5], proposer);
  assert.equal(player(r.state, proposer).cash, proposerCash - 50);
  assert.equal(player(r.state, counterparty).cash, counterpartyCash + 50);
});

test('trade: a developed district preserves its development level and developmentSpend across the transfer', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 2, 265); // Level 2, spent 90+175=265

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 50) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.development[1], 2, 'development level carries over unchanged');
  assert.equal(r.state.developmentSpend[1], 265, 'developmentSpend carries over unchanged');
  assert.equal(r.state.pledged[1], false);
});

test('trade: an undeveloped (Level 0) district is tradeable — §25.7\'s "developed districts are tradeable" affirms developed districts remain eligible, it does not restrict trading to developed-only', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0); // Level 0 — never developed beyond the initial purchase
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 50) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty, 'a Level-0 district trades successfully, not rejected');
  assert.equal(r.state.development[1], 0);
  assert.equal(r.state.developmentSpend[1], 0);
});

// ---------------------------------------------------------------------------
// Rejections
// ---------------------------------------------------------------------------

test('trade: a pledged district cannot be offered', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = pledge(s, 1, true);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 50) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a pledged district cannot be requested', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 9, 0, 0);
  s = pledge(s, 9, true);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 50), receive: offer([9]) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: an unowned district cannot be offered', () => {
  const { s, proposer, counterparty } = setup();
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 50) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a district owned by a third party (not the proposer) cannot be offered', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, bystander!, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 50) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a district owned by a third party (not the counterparty) cannot be requested', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, bystander!, 9, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 50), receive: offer([9]) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: an inactive proposer is rejected (defense in depth — the active player is always active by construction)', () => {
  let { s, proposer, counterparty } = setup();
  s = patchPlayer(s, proposer, { active: false });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 50) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: an inactive counterparty is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = patchPlayer(s, counterparty, { active: false });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 50), receive: offer([], 0) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: cannot trade with yourself', () => {
  const { s, proposer } = setup();
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty: proposer, give: offer([], 50), receive: offer([], 0) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: insufficient seller (proposer) cash is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = patchPlayer(s, proposer, { cash: 40 });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 50), receive: offer([], 0) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: insufficient buyer (counterparty) cash is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = patchPlayer(s, counterparty, { cash: 40 });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 50) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a duplicated district within one side of the offer is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1, 1]), receive: offer([], 10) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: only the active player may propose', () => {
  const { s, counterparty, bystander } = setup();
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: bystander!, counterparty, give: offer([], 0), receive: offer([], 0) }));
  assert.equal(code, 'NOT_YOUR_TURN');
});

// ---------------------------------------------------------------------------
// Mutual confirmation
// ---------------------------------------------------------------------------

test('trade: both confirmations are required — proposing alone does not transfer anything', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposerCash = player(s, proposer).cash;
  const r = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  assert.equal(r.state.ownership[1], proposer, 'ownership has not moved yet');
  assert.equal(player(r.state, proposer).cash, proposerCash, 'no cash has moved yet');
  assert.ok(r.state.pendingTrade, 'the trade is pending, not resolved');
});

test('trade: one player cannot force the other\'s acceptance — only the counterparty may accept', () => {
  const { s, proposer, counterparty, bystander } = setup();
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 0) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  assert.equal(mustFail(applyCommand(proposed.state, { type: 'ACCEPT_TRADE', by: proposer, tradeId })), 'NOT_YOUR_TURN');
  assert.equal(mustFail(applyCommand(proposed.state, { type: 'ACCEPT_TRADE', by: bystander!, tradeId })), 'NOT_YOUR_TURN');
});

test('trade: changing the offer (re-proposing) invalidates the previous confirmation reference', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const first = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  const firstId = eventsOf(first.events, 'TRADE_PROPOSED')[0]!.tradeId;

  const second = apply(first.state, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 200) });
  const cancelled = eventsOf(second.events, 'TRADE_CANCELLED')[0]!;
  assert.deepEqual({ tradeId: cancelled.tradeId, cancelledBy: cancelled.cancelledBy }, { tradeId: firstId, cancelledBy: proposer });
  const secondId = eventsOf(second.events, 'TRADE_PROPOSED')[0]!.tradeId;
  assert.notEqual(secondId, firstId);

  const code = mustFail(applyCommand(second.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId: firstId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a stale confirmation (accepting a cancelled trade) cannot resolve anything', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const cancelled = apply(proposed.state, { type: 'CANCEL_TRADE', by: proposer, tradeId });
  assert.equal(cancelled.state.pendingTrade, null);

  const code = mustFail(applyCommand(cancelled.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
  assert.equal(cancelled.state.ownership[1], proposer, 'nothing moved');
});

test('trade: either party may cancel a pending trade', () => {
  let { s, proposer, counterparty } = setup();
  const proposedByProposer = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 0) });
  let tradeId = eventsOf(proposedByProposer.events, 'TRADE_PROPOSED')[0]!.tradeId;
  let r = apply(proposedByProposer.state, { type: 'CANCEL_TRADE', by: proposer, tradeId });
  assert.equal(r.state.pendingTrade, null);

  const proposedAgain = apply(r.state, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 0) });
  tradeId = eventsOf(proposedAgain.events, 'TRADE_PROPOSED')[0]!.tradeId;
  r = apply(proposedAgain.state, { type: 'CANCEL_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.pendingTrade, null, 'the counterparty may decline too');
});

test('trade: a bystander with no stake in the trade cannot cancel it', () => {
  const { s, proposer, counterparty, bystander } = setup();
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 0) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const code = mustFail(applyCommand(proposed.state, { type: 'CANCEL_TRADE', by: bystander!, tradeId }));
  assert.equal(code, 'NOT_YOUR_TURN');
});

// ---------------------------------------------------------------------------
// Atomicity: failed re-validation at accept time causes no partial mutation
// ---------------------------------------------------------------------------

test('trade: if the state has drifted since proposing (counterparty can no longer afford it), acceptance is rejected with no partial mutation', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  // The counterparty's cash drops below the agreed amount before accepting.
  const drifted = patchPlayer(proposed.state, counterparty, { cash: 50 });
  const code = mustFail(applyCommand(drifted, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
  assert.equal(drifted.ownership[1], proposer, 'ownership unchanged');
  assert.equal(player(drifted, proposer).cash, player(s, proposer).cash, 'cash unchanged');
  assert.ok(drifted.pendingTrade, 'the pending trade record itself is left as-is — the accept simply failed, nothing was cleared or moved');
});

test('trade: if a district was liquidated/pledged/traded away since proposing, acceptance is rejected with no partial mutation', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  const drifted = pledge(proposed.state, 1, true); // the offered district became pledged in the meantime
  const code = mustFail(applyCommand(drifted, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
  assert.equal(drifted.ownership[1], proposer);
});

// ---------------------------------------------------------------------------
// Network ownership recalculates naturally — no special trade bonus
// ---------------------------------------------------------------------------

test('trade: trading away a network-completing district immediately breaks that network\'s bonus for the seller, with no special-casing', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1); // Haven
  s = own(s, proposer, 12); // Skyline
  s = own(s, proposer, 23); // Riverside — Living complete
  assert.equal(ownsFullNetwork(s, proposer, 'Living'), true);
  assert.equal(incomeFor(s, 12), 50, 'sanity: bonus active before the trade');

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 10) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(ownsFullNetwork(r.state, proposer, 'Living'), false);
  assert.equal(incomeFor(r.state, 12), 40, 'bonus gone — recalculated naturally from ownership, not preserved');
  assert.ok(districtsOf('Living').includes(1), 'sanity check on the fixture assumption');
});

// ---------------------------------------------------------------------------
// Phase gating
// ---------------------------------------------------------------------------

test('trade: unavailable during an obligation', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inObligation(s, a, b, 9, 50, 0, true);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: a, counterparty: b, give: offer([], 0), receive: offer([], 0) }));
  assert.equal(code, 'WRONG_PHASE');
});

test('trade: unavailable during an auction', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inAuction(s, 5, [a, b], 62);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: a, counterparty: b, give: offer([], 0), receive: offer([], 0) }));
  assert.equal(code, 'WRONG_PHASE');
});

test('trade: unavailable after the match has ended', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = { ...s, phase: { kind: 'ended', winner: a } };
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: a, counterparty: b, give: offer([], 0), receive: offer([], 0) }));
  assert.equal(code, 'WRONG_PHASE');
});

// ---------------------------------------------------------------------------
// Turn integration: END_TURN implicitly withdraws a pending trade
// ---------------------------------------------------------------------------

test('trade: ending the proposer\'s turn silently clears any still-pending trade', () => {
  const { s, proposer, counterparty } = setup();
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 0) });
  assert.ok(proposed.state.pendingTrade);
  const r = apply(proposed.state, { type: 'END_TURN', by: proposer });
  assert.equal(r.state.pendingTrade, null);
  assert.equal(eventsOf(r.events, 'TRADE_CANCELLED').length, 0, 'silent — no event for this structural cleanup');
});

test('trade: legalCommands offers ACCEPT_TRADE/CANCEL_TRADE to the counterparty even though it is not their turn', () => {
  let { s, proposer, counterparty } = setup();
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 0), receive: offer([], 0) });
  const cmds = legalCommands(proposed.state, counterparty);
  assert.ok(cmds.some((c) => c.type === 'ACCEPT_TRADE'));
  assert.ok(cmds.some((c) => c.type === 'CANCEL_TRADE'));
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('trade: JSON round-trip is lossless, both while pending and after resolution', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 1, 90);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
  assert.deepEqual(JSON.parse(JSON.stringify(proposed.state)) as unknown, proposed.state);

  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const resolved = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.state)) as unknown, resolved.state);
});

test('trade: deterministic — identical starting states and identical commands produce identical resulting hashes', () => {
  function scenario(): GameState {
    let { s, proposer, counterparty } = setup();
    s = own(s, proposer, 1, 0, 0);
    const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) });
    const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
    return apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});

// A helper-of-a-helper leftover check: make sure withPendingTrade itself
// produces a well-formed, immediately-visible pending trade for direct
// unit tests that don't want to go through PROPOSE_TRADE.
test('trade: the withPendingTrade test helper produces a state ACCEPT_TRADE can resolve directly', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = withPendingTrade(s, proposer, counterparty, offer([1]), offer([], 100), 999);
  const r = apply(s, { type: 'ACCEPT_TRADE', by: counterparty, tradeId: 999 });
  assert.equal(r.state.ownership[1], counterparty);
});

function _unused(_: PlayerId) {
  // keeps the PlayerId import meaningful if a future edit removes its only other use
}
void _unused;
