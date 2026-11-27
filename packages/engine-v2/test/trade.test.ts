/**
 * Phase C8 — Player-to-Player Trading (docs/GAME_DESIGN_V0.2.md §25.7, §12)
 * — **LOCKED bounded human-facing design** (product decision). Allowed
 * shapes: 1 district (any development level, unpledged) ↔ 1 district (any
 * development level, unpledged), 1 district ↔ a fixed cash tier
 * (₡125/₡250/₡400 — Stage 5 contract reconciliation; the top tier is ₡400,
 * not the Premium district list price ₡375), or a fixed cash tier ↔ 1
 * district. Development level is
 * NOT a trade-eligibility restriction (revised — see "developed districts
 * are now tradeable" below); only `pledged` status gates a district out of
 * trading. A traded district carries its development level and
 * `developmentSpend` across unchanged — trading never resets development.
 * Offers are non-blocking: proposed only on the proposer's own `'actions'`
 * step, but accepted/cancelled at any time the match is in a `'turn'` phase;
 * each proposer may have at most one pending offer, which survives the turn
 * it was proposed on and expires at the end of the proposer's NEXT turn if
 * unresolved; all pending offers are void at the end of round 12.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, districtsOf, hashState, incomeFor, legalCommands, ownsFullNetwork, projectForPlayer } from '../src/index.ts';
import {
  actionsStep,
  active,
  apply,
  eventsOf,
  inAuction,
  inObligation,
  moveBy,
  mustFail,
  offer,
  own,
  patchPlayer,
  pledge,
  player,
  started,
  withDice,
  withPendingTrade,
} from './helpers.ts';
import type { GameState } from '../src/index.ts';

function setup(n = 3, seed = 42) {
  let s = started(n, seed);
  const proposer = active(s);
  const others = s.players.filter((p) => p.id !== proposer).map((p) => p.id);
  s = actionsStep(s);
  return { s, proposer, counterparty: others[0]!, bystander: others[1] };
}

/** Always lands the active player safely on tile 0 (District Hub, special, inert) — no payment, no purchase, nothing but an ordinary turn passing. Mirrors match-progression.test.ts's own helper. */
function safeTurn(id: string, state: GameState) {
  const moved = moveBy(state, 22, 2); // 22 + 2 = 24 % 24 = 0
  return apply(moved.state, { type: 'END_TURN', by: id });
}

// ---------------------------------------------------------------------------
// 1-2. Valid locked trade shapes
// ---------------------------------------------------------------------------

test('trade: 1 district ↔ 1 district is legal and resolves — ownership swaps, no cash moves', () => {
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

for (const [tierName, amount] of [
  ['Entry', 125],
  ['Growth', 250],
  ['Premium', 400], // the trade-tier ₡400, not the Premium district's own list price (₡375) — the two scales diverge at the top tier
] as const) {
  test(`trade: the ${tierName} cash tier (₡${amount}) is legal for a district ↔ cash trade`, () => {
    let { s, proposer, counterparty } = setup();
    s = own(s, proposer, 1, 0, 0);
    s = patchPlayer(s, counterparty, { cash: amount });
    const proposerCash = player(s, proposer).cash;

    const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], amount) });
    const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
    const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

    assert.equal(r.state.ownership[1], counterparty);
    assert.equal(player(r.state, proposer).cash, proposerCash + amount);
    assert.equal(player(r.state, counterparty).cash, 0);
  });

  test(`trade: the ${tierName} cash tier (₡${amount}) is legal for a cash ↔ district trade`, () => {
    let { s, proposer, counterparty } = setup();
    s = own(s, counterparty, 9, 0, 0);
    s = patchPlayer(s, proposer, { cash: amount });

    const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], amount), receive: offer([9]) });
    const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
    const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

    assert.equal(r.state.ownership[9], proposer);
    assert.equal(player(r.state, proposer).cash, 0);
  });
}

// ---------------------------------------------------------------------------
// 3-7. Bounded-shape rejections
// ---------------------------------------------------------------------------

test('trade: an arbitrary cash amount (not one of the fixed tiers) is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 100) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: ₡375 — the Premium district list price, and the top trade tier prior to Stage 5\'s contract reconciliation — is rejected; it is not a member of the current locked trade-tier set (₡125/₡250/₡400)', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = patchPlayer(s, counterparty, { cash: 375 });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 375) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: ₡300 — an arbitrary value between the Growth and top tiers — is rejected, same as any other non-tier amount', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = patchPlayer(s, counterparty, { cash: 300 });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 300) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: ₡400 is rejected when the counterparty cannot actually afford it — affordability is still enforced at the new top tier exactly as at the others', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = patchPlayer(s, counterparty, { cash: 399 });
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 400) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a cash ↔ cash trade (no district on either side) is rejected — not one of the three locked shapes', () => {
  const { s, proposer, counterparty } = setup();
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 125), receive: offer([], 250) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a multi-district offer (a bundle) is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = own(s, proposer, 5, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1, 5]), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a district combined with cash on the same side is rejected (no "property + cash" mixed offers)', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1], 50), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a pledged district cannot be offered', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = pledge(s, 1, true);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a pledged district cannot be requested', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 9, 0, 0);
  s = pledge(s, 9, true);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 125), receive: offer([9]) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a Level-0 (undeveloped) district remains fully eligible to trade', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
});

// ---------------------------------------------------------------------------
// Developed (unpledged) districts are tradeable (revised rule — development
// level is no longer a trade-eligibility restriction; only `pledged` is).
// ---------------------------------------------------------------------------

test('trade: a developed, unpledged district CAN be offered', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 1, 90); // Level 1, unpledged
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
});

test('trade: a developed, unpledged district CAN be requested', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 9, 2, 265); // Level 2, unpledged
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 125), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[9], proposer);
});

test('trade: developed-unpledged ↔ undeveloped district swap is valid', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 1, 90); // Level 1
  s = own(s, counterparty, 9, 0, 0); // Level 0
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
});

test('trade: developed-unpledged ↔ developed-unpledged district swap is valid', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 1, 90); // Level 1
  s = own(s, counterparty, 9, 3, 565); // Level 3
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(r.state.ownership[9], proposer);
});

test('trade: developed-unpledged district ↔ fixed cash tier is valid', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 2, 265); // Level 2
  s = patchPlayer(s, counterparty, { cash: 400 });
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 400) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
});

test('trade: a pledged district remains non-tradable regardless of this change (pledged always wins over development level)', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0); // pledging auto-liquidates development first, so Level 0 is the only pledgeable state here
  s = pledge(s, 1, true);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

// ---------------------------------------------------------------------------
// Regression: development survives ownership transfer via trade (unchanged
// behavior — resolveTrade only ever touches `ownership`/cash, never
// `development`/`developmentSpend`; this test now exercises it with a
// trade that's actually legal, since developed districts can be traded).
// ---------------------------------------------------------------------------

test('trade: a developed district keeps its exact development level and developmentSpend after changing owners', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 2, 265); // Level 2, ₡265 spent (90 + 175)
  assert.equal(s.development[1], 2);
  assert.equal(s.developmentSpend[1], 265);

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[1], counterparty, 'ownership moved');
  assert.equal(r.state.development[1], 2, 'development level unchanged by the trade');
  assert.equal(r.state.developmentSpend[1], 265, 'developmentSpend unchanged by the trade');
});

test('trade: cannot trade with yourself', () => {
  let { s, proposer } = setup();
  s = own(s, proposer, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty: proposer, give: offer([1]), receive: offer([], 0) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: an unowned district cannot be offered', () => {
  const { s, proposer, counterparty } = setup();
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a district owned by a third party (not the proposer) cannot be offered', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, bystander!, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a district owned by a third party (not the counterparty) cannot be requested', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, bystander!, 9, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 125), receive: offer([9]) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: a duplicated district within one side of the offer is rejected', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1, 1]), receive: offer([], 125) }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade (S19): a player may propose during ANOTHER player\'s turn — any player, not only the active one', () => {
  let { s, counterparty, bystander } = setup();
  s = own(s, bystander!, 1, 0, 0);
  const r = apply(s, { type: 'PROPOSE_TRADE', by: bystander!, counterparty, give: offer([1]), receive: offer([], 125) });
  const proposed = eventsOf(r.events, 'TRADE_PROPOSED')[0]!;
  assert.deepEqual([proposed.proposer, proposed.counterparty], [bystander, counterparty]);
  assert.equal(r.state.pendingTrades[bystander!]!.counterparty, counterparty);
  // ...and the counterparty can accept it on someone else's turn, as before (non-blocking).
  const accepted = apply(r.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId: proposed.tradeId });
  assert.equal(accepted.state.ownership[1], counterparty);
});

test('trade (S19): proposing is legal at ANY step of a turn — the active player before rolling, and anyone during the active player\'s buy-or-decline', () => {
  let s = withDice(started(3), [2, 3]); // still in 'roll'
  const proposer = active(s);
  const [counterparty, bystander] = s.players.filter((p) => p.id !== proposer).map((p) => p.id);
  s = own(s, proposer, 1, 0, 0);
  s = own(s, bystander!, 9, 0, 0);
  assert.equal(s.phase.kind === 'turn' && s.phase.step.kind, 'roll');
  const r = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty: counterparty!, give: offer([1]), receive: offer([], 125) });
  assert.equal(eventsOf(r.events, 'TRADE_PROPOSED').length, 1, 'before rolling');

  const moved = apply(r.state, { type: 'ADVANCE', by: proposer }); // lands on 5 — an unowned district: buy_or_decline
  assert.equal(moved.state.phase.kind === 'turn' && moved.state.phase.step.kind, 'buy_or_decline');
  const r2 = apply(moved.state, { type: 'PROPOSE_TRADE', by: bystander!, counterparty: proposer, give: offer([9]), receive: offer([], 125) });
  assert.equal(eventsOf(r2.events, 'TRADE_PROPOSED').length, 1, 'during another player\'s buy-or-decline');
});

test('trade (S19): still one pending offer per proposer — an off-turn proposal replaces that proposer\'s earlier offer', () => {
  let { s, counterparty, bystander } = setup();
  s = own(s, bystander!, 1, 0, 0);
  const first = apply(s, { type: 'PROPOSE_TRADE', by: bystander!, counterparty, give: offer([1]), receive: offer([], 125) });
  const second = apply(first.state, { type: 'PROPOSE_TRADE', by: bystander!, counterparty, give: offer([1]), receive: offer([], 250) });
  assert.equal(eventsOf(second.events, 'TRADE_CANCELLED')[0]!.tradeId, eventsOf(first.events, 'TRADE_PROPOSED')[0]!.tradeId);
  assert.equal(Object.values(second.state.pendingTrades).filter((t) => t.proposer === bystander).length, 1);
  assert.equal(second.state.pendingTrades[bystander!]!.receive.cash, 250);
});

test('trade (S19): an offer made during another player\'s turn expires at the end of the proposer\'s next turn — the locked §25.7 expiry, unchanged', () => {
  let s = started(2);
  const [p0, p1] = s.players.map((p) => p.id);
  s = own(s, p1, 9, 0, 0);
  s = actionsStep(s); // p0 active; p1 proposes off-turn
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: p1, counterparty: p0, give: offer([9]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  assert.equal(proposed.state.pendingTrades[p1]!.survivedProposerTurnEnd, true, 'no proposing turn of p1\'s own to survive');

  let st = apply(proposed.state, { type: 'END_TURN', by: p0 }).state; // p0's turn ends: not the proposer's — untouched
  assert.ok(Object.values(st.pendingTrades).some((t) => t.id === tradeId), 'still pending through p1\'s next turn');
  st = actionsStep(st);
  st = apply(st, { type: 'END_TURN', by: p1 }).state; // p1's next turn ends
  assert.equal(Object.keys(st.pendingTrades).length, 0, 'expired at the end of the proposer\'s next turn');
});

test('trade (S19): an offer made on the proposer\'s own turn still starts unflagged — survives that turn, as before', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const r = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  assert.equal(r.state.pendingTrades[proposer]!.survivedProposerTurnEnd, false);
});

// ---------------------------------------------------------------------------
// 8-9. Revalidation at acceptance
// ---------------------------------------------------------------------------

test('trade: ownership is revalidated at acceptance — a district traded away in the meantime causes acceptance to fail with no partial mutation', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  // Ownership drifts: the offered district changes hands by some other means before acceptance.
  const drifted = { ...proposed.state, ownership: { ...proposed.state.ownership, 1: counterparty } };
  const code = mustFail(applyCommand(drifted, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: cash affordability is revalidated at acceptance — the counterparty spending cash in the meantime causes acceptance to fail with no partial mutation', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 400) });

  // The counterparty's cash drops below the agreed amount before accepting.
  const drifted = patchPlayer(proposed.state, counterparty, { cash: 50 });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const code = mustFail(applyCommand(drifted, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
  assert.equal(drifted.ownership[1], proposer, 'ownership unchanged');
  assert.ok(Object.values(drifted.pendingTrades).some((t) => t.id === tradeId), 'the pending trade record itself is left as-is — the accept simply failed');
});

test('trade: if a district was pledged since proposing, acceptance is rejected with no partial mutation', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  const drifted = pledge(proposed.state, 1, true); // the offered district became pledged in the meantime
  const code = mustFail(applyCommand(drifted, { type: 'ACCEPT_TRADE', by: counterparty, tradeId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
  assert.equal(drifted.ownership[1], proposer);
});

// ---------------------------------------------------------------------------
// 10-12. Offer lifecycle: replace, proposer cancel, recipient cancel
// ---------------------------------------------------------------------------

test("trade: posting a new offer voids the proposer's previous pending offer", () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const first = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const firstId = eventsOf(first.events, 'TRADE_PROPOSED')[0]!.tradeId;

  const second = apply(first.state, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 250) });
  const cancelled = eventsOf(second.events, 'TRADE_CANCELLED')[0]!;
  assert.deepEqual({ tradeId: cancelled.tradeId, cancelledBy: cancelled.cancelledBy }, { tradeId: firstId, cancelledBy: proposer });
  const secondId = eventsOf(second.events, 'TRADE_PROPOSED')[0]!.tradeId;
  assert.notEqual(secondId, firstId);
  assert.equal(Object.keys(second.state.pendingTrades).length, 1, 'only the new offer remains — the old one is gone, not just superseded');

  const code = mustFail(applyCommand(second.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId: firstId }));
  assert.equal(code, 'TRADE_NOT_ALLOWED');
});

test('trade: the proposer may cancel their own pending offer at any time', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'CANCEL_TRADE', by: proposer, tradeId });
  assert.equal(Object.keys(r.state.pendingTrades).length, 0);
  assert.equal(r.state.ownership[1], proposer, 'nothing moved');
});

test('trade: the recipient (counterparty) may cancel a pending offer instead of accepting it', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'CANCEL_TRADE', by: counterparty, tradeId });
  assert.equal(Object.keys(r.state.pendingTrades).length, 0, 'the counterparty may decline too');
  assert.equal(r.state.ownership[1], proposer);
});

test('trade: a bystander with no stake in the trade cannot cancel it', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const code = mustFail(applyCommand(proposed.state, { type: 'CANCEL_TRADE', by: bystander!, tradeId }));
  assert.equal(code, 'NOT_YOUR_TURN');
});

test("trade: one player cannot force the other's acceptance — only the counterparty may accept", () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  assert.equal(mustFail(applyCommand(proposed.state, { type: 'ACCEPT_TRADE', by: proposer, tradeId })), 'NOT_YOUR_TURN');
  assert.equal(mustFail(applyCommand(proposed.state, { type: 'ACCEPT_TRADE', by: bystander!, tradeId })), 'NOT_YOUR_TURN');
});

test('trade: both confirmations are required — proposing alone does not transfer anything', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposerCash = player(s, proposer).cash;
  const r = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  assert.equal(r.state.ownership[1], proposer, 'ownership has not moved yet');
  assert.equal(player(r.state, proposer).cash, proposerCash, 'no cash has moved yet');
  assert.equal(Object.keys(r.state.pendingTrades).length, 1, 'the trade is pending, not resolved');
});

// ---------------------------------------------------------------------------
// 13-14. Expiry
// ---------------------------------------------------------------------------

test("trade: an offer survives the proposer's own turn ending, then expires at the end of the proposer's NEXT turn", () => {
  let s = started(2);
  const [p0, p1] = s.players.map((p) => p.id);
  s = own(s, p0, 1, 0, 0);
  s = actionsStep(s); // p0 active
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: p0, counterparty: p1, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  // p0's own turn (the one it was proposed on) ends — must survive.
  let st = apply(proposed.state, { type: 'END_TURN', by: p0 }).state;
  assert.ok(Object.values(st.pendingTrades).some((t) => t.id === tradeId), 'still pending after the proposing turn ends');

  // p1's turn ends — still not p0's own NEXT turn ending yet.
  st = actionsStep(st);
  st = apply(st, { type: 'END_TURN', by: p1 }).state; // p0's next turn begins
  assert.ok(Object.values(st.pendingTrades).some((t) => t.id === tradeId), "still pending — p0's next turn has started but not yet ended");

  // p0's own NEXT turn ends — now it expires.
  st = actionsStep(st);
  st = apply(st, { type: 'END_TURN', by: p0 }).state;
  assert.equal(Object.keys(st.pendingTrades).length, 0, "expired at the end of the proposer's next turn");
});

test('trade: any still-pending offer is void at the end of round 12', () => {
  let s = started(2);
  const [p0, p1] = s.players.map((p) => p.id);

  for (let round = 0; round < 11; round++) {
    for (const id of [p0, p1]) {
      s = safeTurn(id, s).state;
    }
  }
  assert.equal(s.round, 12, 'entering the final round');

  s = own(s, p0, 1, 0, 0);
  s = actionsStep(s);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: p0, counterparty: p1, give: offer([1]), receive: offer([], 125) });
  assert.equal(Object.keys(proposed.state.pendingTrades).length, 1);
  const st = apply(proposed.state, { type: 'END_TURN', by: p0 }).state;

  const r = safeTurn(p1, st); // the final turn of the whole match
  assert.equal(r.state.phase.kind, 'ended');
  assert.equal(Object.keys(r.state.pendingTrades).length, 0, "void at the end of round 12, even though the proposer's own next turn never happens");
});

// ---------------------------------------------------------------------------
// 15-16. Visibility — "pending offers: recipient only" is literal: the
// proposer does not see their own offer's details back through the
// projected view either, only the counterparty does.
// ---------------------------------------------------------------------------

test('trade: the recipient (counterparty) sees the pending offer in their projected view', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });

  const view = projectForPlayer(proposed.state, counterparty);
  assert.equal(Object.keys(view.state.pendingTrades).length, 1);
  assert.equal(view.state.pendingTrades[proposer]?.counterparty, counterparty);
});

test('trade: the proposer does NOT see their own pending offer back through projectForPlayer ("recipient only" is literal)', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });

  const view = projectForPlayer(proposed.state, proposer);
  assert.equal(Object.keys(view.state.pendingTrades).length, 0, "the proposer's own projected view omits the offer they just made");
});

test('trade: an unrelated (bystander) player sees nothing about a pending offer between two other players', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });

  const view = projectForPlayer(proposed.state, bystander!);
  assert.equal(Object.keys(view.state.pendingTrades).length, 0);
});

test('trade: with multiple simultaneous pending offers from different proposers, each is redacted independently — a viewer sees only the one(s) addressed to them', () => {
  let s = started(3);
  const [p0, p1, p2] = s.players.map((p) => p.id) as [string, string, string];
  s = own(s, p0, 1, 0, 0);
  s = own(s, p1, 9, 0, 0);
  s = actionsStep(s); // p0 active

  // p0 proposes to p2; then p1 (on a later turn) proposes to p2 as well —
  // two simultaneous offers, both addressed to the same recipient, from
  // two different proposers.
  const first = apply(s, { type: 'PROPOSE_TRADE', by: p0, counterparty: p2, give: offer([1]), receive: offer([], 125) });
  let st = apply(first.state, { type: 'END_TURN', by: p0 }).state;
  st = actionsStep(st); // p1 active
  const second = apply(st, { type: 'PROPOSE_TRADE', by: p1, counterparty: p2, give: offer([9]), receive: offer([], 125) });

  const p2View = projectForPlayer(second.state, p2);
  assert.equal(Object.keys(p2View.state.pendingTrades).length, 2, 'p2 (the recipient of both) sees both offers');
  assert.ok(p2View.state.pendingTrades[p0]);
  assert.ok(p2View.state.pendingTrades[p1]);

  const p0View = projectForPlayer(second.state, p0);
  assert.equal(Object.keys(p0View.state.pendingTrades).length, 0, "p0 does not see their own offer back, and is not p1's offer's recipient either");

  const p1View = projectForPlayer(second.state, p1);
  assert.equal(Object.keys(p1View.state.pendingTrades).length, 0, "p1 does not see their own offer back, and is not p0's offer's recipient either");
});

test('trade: the recipient can still accept an offer even though their own view is what makes the acceptance decision (sanity: redaction does not break the real command path)', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  assert.ok(Object.keys(projectForPlayer(proposed.state, counterparty).state.pendingTrades).length > 0, 'the recipient can see it to decide');
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty, 'acceptance still works normally');
});

test("trade: the proposer can still cancel their own pending offer through the real command path, even though it is redacted from their own projected view", () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  // The proposer's own projected view no longer shows the offer...
  assert.equal(Object.keys(projectForPlayer(proposed.state, proposer).state.pendingTrades).length, 0);
  // ...but applyCommand/legalCommands operate on the real GameState, not a
  // PlayerView, so cancellation is completely unaffected — the proposer
  // already knows `tradeId` from the TRADE_PROPOSED event their own
  // PROPOSE_TRADE command returned.
  assert.ok(legalCommands(proposed.state, proposer).some((c) => c.type === 'CANCEL_TRADE' && c.tradeId === tradeId));
  const r = apply(proposed.state, { type: 'CANCEL_TRADE', by: proposer, tradeId });
  assert.equal(Object.keys(r.state.pendingTrades).length, 0);
  assert.equal(r.state.ownership[1], proposer, 'nothing moved — the offer was withdrawn');
});

test('trade: a resolved trade is fully public — the ownership/cash change is visible to everyone, including a bystander', () => {
  let { s, proposer, counterparty, bystander } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  const bystanderView = projectForPlayer(r.state, bystander!);
  assert.equal(bystanderView.state.ownership[1], counterparty, 'the ownership change is visible to everyone');
  assert.equal(eventsOf(r.events, 'TRADE_RESOLVED').length, 1);
});

// ---------------------------------------------------------------------------
// 17. Competing offers for the same district
// ---------------------------------------------------------------------------

test('trade: competing offers for the same district — the first valid acceptance wins; the second fails/voids cleanly rather than silently resolving', () => {
  let s = started(3);
  const [p0, p1, p2] = s.players.map((p) => p.id);
  s = own(s, p2!, 9, 0, 0); // p2 owns the contested district
  s = actionsStep(s); // p0 active

  const proposed1 = apply(s, { type: 'PROPOSE_TRADE', by: p0!, counterparty: p2!, give: offer([], 125), receive: offer([9]) });
  const tradeId1 = eventsOf(proposed1.events, 'TRADE_PROPOSED')[0]!.tradeId;

  let st = apply(proposed1.state, { type: 'END_TURN', by: p0! }).state; // p1 now active
  st = actionsStep(st);
  const proposed2 = apply(st, { type: 'PROPOSE_TRADE', by: p1!, counterparty: p2!, give: offer([], 250), receive: offer([9]) });
  const tradeId2 = eventsOf(proposed2.events, 'TRADE_PROPOSED')[0]!.tradeId;

  const accepted1 = apply(proposed2.state, { type: 'ACCEPT_TRADE', by: p2!, tradeId: tradeId1 });
  assert.equal(accepted1.state.ownership[9], p0, 'first valid acceptance wins');

  const code = mustFail(applyCommand(accepted1.state, { type: 'ACCEPT_TRADE', by: p2!, tradeId: tradeId2 }));
  assert.equal(code, 'TRADE_NOT_ALLOWED', 'the second, now-invalid offer fails cleanly — it does not silently resolve against the wrong state');
});

// ---------------------------------------------------------------------------
// 18. Trading while in debt
// ---------------------------------------------------------------------------

test('trade: trading remains legal while the proposer carries persistent debt', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  s = patchPlayer(s, proposer, { debt: 300 });
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty);
  assert.equal(player(r.state, proposer).debt, 300, 'debt is untouched by trading — no special interaction');
});

test('trade: trading remains legal while the counterparty carries persistent debt', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 9, 0, 0);
  s = patchPlayer(s, counterparty, { debt: 300 });
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([], 125), receive: offer([9]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[9], proposer);
  assert.equal(player(r.state, counterparty).debt, 300, 'entering/carrying debt does not void an offer or block acceptance');
});

// ---------------------------------------------------------------------------
// 19. Auction-acquired districts are immediately tradeable
// ---------------------------------------------------------------------------

test('trade: a district acquired through auction is immediately tradeable — no acquisition-recency restriction', () => {
  let s = moveBy(started(3, 42), 0, 1).state; // lands on tile 1 (Haven, Entry, ₡125)
  const decliner = active(s);
  let r = apply(s, { type: 'DECLINE_DISTRICT', by: decliner, tileIndex: 1 });
  s = r.state;
  assert.equal(s.phase.kind, 'auction');
  const eligible = s.phase.kind === 'auction' ? s.phase.eligible : [];

  for (const id of eligible) {
    if (id === decliner) continue;
    r = apply(s, { type: 'PASS_BID', by: id, tileIndex: 1 });
    s = r.state;
  }
  r = apply(s, { type: 'SUBMIT_BID', by: decliner, tileIndex: 1, amount: 62 }, { type: 'CLOSE_AUCTION', by: 'host', tileIndex: 1 }); // S18c: opening 62 (50%), closed by the host
  s = r.state;
  assert.equal(s.ownership[1], decliner, 'the decliner won their own declined district back at auction');
  assert.equal(s.phase.kind, 'turn');
  assert.equal(active(s), decliner, "resumes the decliner's own still-open turn");

  const counterparty = s.players.find((p) => p.id !== decliner)!.id;
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: decliner, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r2 = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r2.state.ownership[1], counterparty, 'immediately tradeable in the very same turn it was won — no cooldown of any kind');
});

// ---------------------------------------------------------------------------
// 20. Network completion via trade
// ---------------------------------------------------------------------------

test('trade: a trade that gives the recipient all 3 districts of a network immediately establishes full network ownership (and the +25% bonus)', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 1); // Haven
  s = own(s, counterparty, 12); // Skyline
  s = own(s, proposer, 23); // Riverside — the piece counterparty is missing
  assert.equal(ownsFullNetwork(s, counterparty, 'Living'), false);

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([23]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[23], counterparty);
  assert.equal(ownsFullNetwork(r.state, counterparty, 'Living'), true, 'complete immediately on acceptance, no delay');
  assert.equal(incomeFor(r.state, 1), 25, 'the existing +25% landing-income bonus applies immediately — 20 * 1.25 = 25');
  assert.ok(districtsOf('Living').includes(23), 'sanity check on the fixture assumption');
});

test("trade: trading away a network-completing district immediately breaks that network's bonus for the seller, with no special-casing", () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1); // Haven
  s = own(s, proposer, 12); // Skyline
  s = own(s, proposer, 23); // Riverside — Living complete
  assert.equal(ownsFullNetwork(s, proposer, 'Living'), true);
  assert.equal(incomeFor(s, 12), 50, 'sanity: bonus active before the trade');

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(ownsFullNetwork(r.state, proposer, 'Living'), false);
  assert.equal(incomeFor(r.state, 12), 40, 'bonus gone — recalculated naturally from ownership, not preserved');
});

test('trade: a trade of a DEVELOPED district that completes a network applies the +25% bonus immediately, at the developed income level', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, counterparty, 1); // Haven, Level 0
  s = own(s, counterparty, 12); // Skyline, Level 0
  s = own(s, proposer, 23, 1, 150); // Riverside, developed to Level 1 — the piece counterparty is missing
  assert.equal(ownsFullNetwork(s, counterparty, 'Living'), false);

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([23]), receive: offer([], 400) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[23], counterparty);
  assert.equal(r.state.development[23], 1, 'development survived the trade');
  assert.equal(ownsFullNetwork(r.state, counterparty, 'Living'), true, 'complete immediately on acceptance');
  assert.equal(incomeFor(r.state, 23), Math.floor(65 * 1.5 * 1.25), 'Level-1 Premium income (65 * 1.5) with the network bonus (* 1.25) applied immediately');
});

test("trade: trading away a DEVELOPED network-completing district immediately breaks that network's bonus for the seller", () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1); // Haven
  s = own(s, proposer, 12); // Skyline
  s = own(s, proposer, 23, 2, 265); // Riverside, developed to Level 2 — Living complete
  assert.equal(ownsFullNetwork(s, proposer, 'Living'), true);

  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([23]), receive: offer([], 400) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const r = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(r.state.ownership[23], counterparty);
  assert.equal(r.state.development[23], 2, 'development survived the trade, even though it moved to the buyer');
  assert.equal(ownsFullNetwork(r.state, proposer, 'Living'), false, "seller's network broken immediately");
});

// ---------------------------------------------------------------------------
// Phase gating (unchanged: trading is only ever legal during a 'turn' phase)
// ---------------------------------------------------------------------------

test('trade: unavailable during an obligation — the §25.7 exploit guard (S19: kept) — for the payer and for everyone else', () => {
  let s = started(3);
  const [a, b, c] = [s.players[0]!.id, s.players[1]!.id, s.players[2]!.id];
  s = own(s, a, 1, 0, 0);
  s = own(s, c, 9, 0, 0);
  s = inObligation(s, a, b, 9, 50, 0, true);
  const r = applyCommand(s, { type: 'PROPOSE_TRADE', by: a, counterparty: c, give: offer([1]), receive: offer([], 125) });
  assert.ok(!r.ok && r.error.code === 'WRONG_PHASE' && /payment/.test(r.error.message), 'the payer cannot sell a district to dodge the payment');
  assert.equal(mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: c, counterparty: a, give: offer([9]), receive: offer([1]) })), 'WRONG_PHASE', 'nor can anyone buy from them mid-payment');
});

test('trade: unavailable during an auction', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = inAuction(s, 5, [a, b], 62);
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: a, counterparty: b, give: offer([], 125), receive: offer([], 0) }));
  assert.equal(code, 'WRONG_PHASE');
});

test('trade: unavailable after the match has ended', () => {
  let s = started(3);
  const [a, b] = [s.players[0]!.id, s.players[1]!.id];
  s = { ...s, phase: { kind: 'ended', winner: a } };
  const code = mustFail(applyCommand(s, { type: 'PROPOSE_TRADE', by: a, counterparty: b, give: offer([], 125), receive: offer([], 0) }));
  assert.equal(code, 'WRONG_PHASE');
});

test("trade: ACCEPT_TRADE/CANCEL_TRADE are legal during ANY 'turn' phase step, not only 'actions' (non-blocking)", () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  // Put the match back in the 'roll' step for the same active player — an
  // ordinary mid-turn moment that is NOT 'actions'.
  const rolling = withDice(proposed.state, [2, 3]);
  const r = apply(rolling, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty, 'accepted successfully even though the active player is still in the roll step');
});

test('trade: ACCEPT_TRADE is legal during a later turn, while a different player is active (genuinely non-blocking)', () => {
  let { s, proposer, counterparty } = setup(3);
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;

  const st = apply(proposed.state, { type: 'END_TURN', by: proposer }).state; // someone else is active now
  assert.notEqual(active(st), proposer);
  const r = apply(st, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(r.state.ownership[1], counterparty, 'accepted successfully during a later turn, while a different player is active');
});

test('trade: legalCommands offers ACCEPT_TRADE/CANCEL_TRADE to the counterparty even though it is not their turn', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  const cmds = legalCommands(proposed.state, counterparty);
  assert.ok(cmds.some((c) => c.type === 'ACCEPT_TRADE'));
  assert.ok(cmds.some((c) => c.type === 'CANCEL_TRADE'));
});

// ---------------------------------------------------------------------------
// Determinism / serialization
// ---------------------------------------------------------------------------

test('trade: JSON round-trip is lossless, both while pending and after resolution', () => {
  let { s, proposer, counterparty } = setup();
  s = own(s, proposer, 1, 0, 0);
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
  assert.deepEqual(JSON.parse(JSON.stringify(proposed.state)) as unknown, proposed.state);

  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  const resolved = apply(proposed.state, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.deepEqual(JSON.parse(JSON.stringify(resolved.state)) as unknown, resolved.state);
});

test('trade: deterministic — identical starting states and identical commands produce identical resulting hashes', () => {
  function scenario(): GameState {
    let { s, proposer, counterparty } = setup();
    s = own(s, proposer, 1, 0, 0);
    const proposed = apply(s, { type: 'PROPOSE_TRADE', by: proposer, counterparty, give: offer([1]), receive: offer([], 125) });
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
  s = withPendingTrade(s, proposer, counterparty, offer([1]), offer([], 125), 999);
  const r = apply(s, { type: 'ACCEPT_TRADE', by: counterparty, tradeId: 999 });
  assert.equal(r.state.ownership[1], counterparty);
});
