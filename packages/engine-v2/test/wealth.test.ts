/**
 * Phase C9 — Net Worth query (docs/GAME_DESIGN_V0.2.md §25.10). Pure,
 * read-only: no command, no event, no phase interaction. `netWorthFor` is
 * exercised directly against constructed states (own/pledge/patchPlayer),
 * the same style used by internal.ts's other pure-helper tests
 * (pledgeValueFor in pledge.test.ts, incomeFor in income.test.ts).
 *
 * Known tile prices reused from board.ts (also used elsewhere in this test
 * suite): tile 1 Haven (Living, entry, price 125 — odd, floors unevenly),
 * tile 6 Robotics (Technology, growth, price 250 — even, floors exactly),
 * tile 10 Cloud (Technology, premium, price 375).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { emergencyCreditDebtFor, netWorthFor, pledgeRecoveryCostFor, pledgeValueFor, STARTING_CASH } from '../src/index.ts';
import { actionsStep, active, apply, own, patchPlayer, pledge, player, started } from './helpers.ts';

// ---------------------------------------------------------------------------
// 1. Cash-only player
// ---------------------------------------------------------------------------

test('netWorthFor: a player with no districts — net worth is exactly cash', () => {
  const s = started();
  const nw = netWorthFor(s, 'a');
  assert.deepEqual(nw, { cash: STARTING_CASH, assetValue: 0, developmentValue: 0, debt: 0, total: STARTING_CASH });
});

// ---------------------------------------------------------------------------
// 2. One owned Level-0 unpledged district
// ---------------------------------------------------------------------------

test('netWorthFor: one owned, undeveloped, unpledged district — cash + tier price', () => {
  let s = started();
  s = own(s, 'a', 1); // Haven, price 125, level 0, spend 0
  const nw = netWorthFor(s, 'a');
  assert.equal(nw.assetValue, 125);
  assert.equal(nw.developmentValue, 0);
  assert.equal(nw.total, STARTING_CASH + 125);
});

// ---------------------------------------------------------------------------
// 3. One developed district — cash + tier price + developmentSpend
// ---------------------------------------------------------------------------

test('netWorthFor: one developed district — asset value stays the fixed tier price, development value adds separately', () => {
  let s = started();
  s = own(s, 'a', 1, 1, 90); // Haven, level 1, spend 90 (DEVELOPMENT_COST[1])
  const nw = netWorthFor(s, 'a');
  assert.equal(nw.assetValue, 125, 'district price does not change with development level');
  assert.equal(nw.developmentValue, 90);
  assert.equal(nw.total, STARTING_CASH + 125 + 90);
});

// ---------------------------------------------------------------------------
// 4. Development levels 1, 2, 3
// ---------------------------------------------------------------------------

test('netWorthFor: development value tracks cumulative spend at each level', () => {
  let s = started();
  s = own(s, 'a', 6, 1, 90); // level 1
  assert.equal(netWorthFor(s, 'a').developmentValue, 90);

  s = own(s, 'a', 6, 2, 90 + 175); // level 2
  assert.equal(netWorthFor(s, 'a').developmentValue, 265);

  s = own(s, 'a', 6, 3, 90 + 175 + 300); // level 3
  assert.equal(netWorthFor(s, 'a').developmentValue, 565);
});

// ---------------------------------------------------------------------------
// 5. Pledged district — pledge value, not full tier price
// ---------------------------------------------------------------------------

test('netWorthFor: a pledged district contributes its pledge value, not the full tier price', () => {
  let s = started();
  s = own(s, 'a', 10); // Cloud, price 375
  s = pledge(s, 10);
  const nw = netWorthFor(s, 'a');
  assert.equal(pledgeValueFor(375), 187);
  assert.equal(nw.assetValue, 187);
  assert.equal(nw.total, STARTING_CASH + 187);
});

// ---------------------------------------------------------------------------
// 6. Multiple owned districts, mixed pledged/unpledged
// ---------------------------------------------------------------------------

test('netWorthFor: multiple districts — unpledged at full price, pledged at pledge value, summed', () => {
  let s = started();
  s = own(s, 'a', 1); // Haven, 125, unpledged
  s = own(s, 'a', 10); // Cloud, 375, pledged below
  s = pledge(s, 10);
  const nw = netWorthFor(s, 'a');
  assert.equal(nw.assetValue, 125 + 187);
});

// ---------------------------------------------------------------------------
// 7. Development value across multiple districts
// ---------------------------------------------------------------------------

test('netWorthFor: development value sums across multiple owned districts', () => {
  let s = started();
  s = own(s, 'a', 1, 1, 90); // Haven, level 1
  s = own(s, 'a', 6, 2, 265); // Robotics, level 2
  const nw = netWorthFor(s, 'a');
  assert.equal(nw.developmentValue, 90 + 265);
  assert.equal(nw.assetValue, 125 + 250);
});

// ---------------------------------------------------------------------------
// 8. Debt subtraction
// ---------------------------------------------------------------------------

test('netWorthFor: outstanding debt is subtracted from the total', () => {
  let s = started();
  s = patchPlayer(s, 'a', { debt: 200 });
  const nw = netWorthFor(s, 'a');
  assert.equal(nw.debt, 200);
  assert.equal(nw.total, STARTING_CASH - 200);
});

// ---------------------------------------------------------------------------
// 9. Emergency-credit debt subtraction (§25.10: the one debt-like ledger)
// ---------------------------------------------------------------------------

test('netWorthFor: emergency-credit debt (player.debt) is automatically included — no separate term', () => {
  let s = started();
  const owed = emergencyCreditDebtFor(500); // a full ₡500 draw's repayment obligation
  assert.equal(owed, 550);
  s = patchPlayer(s, 'a', { debt: owed });
  const nw = netWorthFor(s, 'a');
  assert.equal(nw.debt, 550);
  assert.equal(nw.total, STARTING_CASH - 550);
});

// ---------------------------------------------------------------------------
// 10. Multiple players — only the requested player's assets count
// ---------------------------------------------------------------------------

test('netWorthFor: never counts another player\'s districts', () => {
  let s = started();
  s = own(s, 'a', 1); // a owns Haven, 125
  s = own(s, 'b', 6); // b owns Robotics, 250
  assert.equal(netWorthFor(s, 'a').assetValue, 125);
  assert.equal(netWorthFor(s, 'b').assetValue, 250);
  assert.equal(netWorthFor(s, 'c').assetValue, 0);
});

// ---------------------------------------------------------------------------
// 11. Zero-value components
// ---------------------------------------------------------------------------

test('netWorthFor: every component can independently be zero', () => {
  let s = started();
  s = patchPlayer(s, 'a', { cash: 0 });
  const nw = netWorthFor(s, 'a');
  assert.deepEqual(nw, { cash: 0, assetValue: 0, developmentValue: 0, debt: 0, total: 0 });
});

// ---------------------------------------------------------------------------
// 12. Deterministic repeated evaluation
// ---------------------------------------------------------------------------

test('netWorthFor: deterministic — repeated calls on the same state return equal, and the state is not mutated', () => {
  let s = started();
  s = own(s, 'a', 1, 1, 90);
  s = own(s, 'a', 10);
  s = pledge(s, 10);
  s = patchPlayer(s, 'a', { debt: 50 });
  const before = JSON.stringify(s);
  const first = netWorthFor(s, 'a');
  const second = netWorthFor(s, 'a');
  assert.deepEqual(first, second);
  assert.equal(JSON.stringify(s), before, 'netWorthFor must not mutate the state it reads');
});

// ---------------------------------------------------------------------------
// 13. §25.10 pledge-neutrality — isolating the VALUATION formula's own
// property from PLEDGE_DISTRICT's command-level behavior. In this engine,
// PLEDGE_DISTRICT is only legal mid-obligation (§25.6) and its proceeds are
// applied toward the open obligation via applyRescueCash, not simply
// credited to the payer's own cash — so running the real command does NOT,
// in general, leave net worth unchanged (see discrepancy note below and the
// final report). What §25.10's worked example actually describes is the
// valuation formula's own behavior: if a pledge's proceeds are credited to
// cash with nothing else happening to them, net worth is unchanged. That is
// what this test isolates, by constructing the before/after states directly
// rather than routing through the obligation-consuming command.
// ---------------------------------------------------------------------------

test('netWorthFor: §25.10 pledge-neutrality — asset value drop is offset by the pledge value credited to cash (even tier price, exact)', () => {
  let s = started();
  s = own(s, 'a', 6); // Robotics, price 250 (even — floors exactly, no rounding artifact)
  const before = netWorthFor(s, 'a');
  assert.equal(before.assetValue, 250);

  const value = pledgeValueFor(250);
  assert.equal(value, 125);
  let after = pledge(s, 6);
  after = patchPlayer(after, 'a', { cash: player(s, 'a').cash + value });
  const nwAfter = netWorthFor(after, 'a');
  assert.equal(nwAfter.assetValue, value, 'asset value becomes exactly the pledge value');
  assert.equal(nwAfter.cash, before.cash + value, 'cash increases by exactly the pledge value');
  assert.equal(nwAfter.total, before.total, 'total net worth is unchanged');
});

test('netWorthFor: §25.10 pledge-neutrality does not hold to the exact ₡ on an odd tier price — a floor-rounding artifact of the global rounding convention (§25.3), not a bug', () => {
  let s = started();
  s = own(s, 'a', 1); // Haven, price 125 (odd)
  const before = netWorthFor(s, 'a');

  const value = pledgeValueFor(125); // floor(62.5) = 62
  assert.equal(value, 62);
  let after = pledge(s, 1);
  after = patchPlayer(after, 'a', { cash: player(s, 'a').cash + value });
  const nwAfter = netWorthFor(after, 'a');
  // Asset value falls by the full 125, cash rises by only the floored 62 — a
  // 1 ₡ shortfall, not a wash, purely from floor(125/2) losing the half-₡.
  assert.equal(before.total - nwAfter.total, 1);
});

// ---------------------------------------------------------------------------
// 14. Recovery-cost relationship, from the ACTUAL constants — RECOVER_PLEDGE
// is a plain 'actions'-step command with no obligation redirection, so it
// can be exercised through the real command directly.
// ---------------------------------------------------------------------------

test('netWorthFor: recovering a pledge costs real net worth, by exactly the amount the actual PLEDGE_RECOVERY_MULTIPLIER constant implies (not a hardcoded percentage)', () => {
  let s = started();
  const id = active(s);
  s = own(s, id, 6); // Robotics, price 250
  s = pledge(s, 6);
  const price = 250;
  const pledgeValue = pledgeValueFor(price); // 125
  const recoveryCost = pledgeRecoveryCostFor(price); // floor(125 * 11/10) = 137
  assert.equal(recoveryCost, 137);
  s = patchPlayer(s, id, { cash: recoveryCost }); // exactly enough to recover
  s = actionsStep(s);

  const before = netWorthFor(s, id);
  assert.equal(before.assetValue, pledgeValue);

  const { state: after } = apply(s, { type: 'RECOVER_PLEDGE', by: id, tileIndex: 6 });
  const nwAfter = netWorthFor(after, id);
  assert.equal(nwAfter.assetValue, price, 'district is unpledged — full tier price again');
  assert.equal(nwAfter.cash, 0, 'the recovery cost was fully spent');

  // Expected loss, derived purely from the constants actually in the engine:
  // pay recoveryCost, gain back (price - pledgeValue) in asset value.
  const expectedLoss = recoveryCost - (price - pledgeValue);
  assert.equal(expectedLoss, 12); // 137 - (250 - 125) = 12
  assert.equal(before.total - nwAfter.total, expectedLoss);
});
