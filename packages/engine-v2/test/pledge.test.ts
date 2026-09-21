/**
 * Phase C3 — Pledge District (docs/GAME_DESIGN_V0.2.md §25.6 step 3). Reuses
 * the 'obligation' phase from Phase C2; PLEDGE_DISTRICT is legal only there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, districtsOf, hashState, incomeFor, legalCommands, ownsFullNetwork, pledgeValueFor } from '../src/index.ts';
import { apply, eventsOf, inObligation, mustFail, own, pledge, player, started } from './helpers.ts';
import type { GameState, PlayerId } from '../src/index.ts';

function otherOf(s: GameState, id: PlayerId): PlayerId {
  return s.players.find((p) => p.id !== id)!.id;
}

// Cloud (tile 10, Technology, premium): price 375, base income 65.
// pledgeValueFor(375) = floor(375 * 1/2) = 187.

test('pledgeValueFor: exactly 50% of the fixed tier price, floored', () => {
  assert.equal(pledgeValueFor(125), 62); // entry
  assert.equal(pledgeValueFor(250), 125); // growth
  assert.equal(pledgeValueFor(375), 187); // premium
});

// ---------------------------------------------------------------------------
// Rescue-order enforcement at the handler level (hardening pass): matches
// legalCommands' own priority — liquidation before pledge — so a client
// can't bypass the intended sequence by issuing PLEDGE_DISTRICT directly.
// ---------------------------------------------------------------------------

test('pledge: a direct PLEDGE_DISTRICT is rejected while a legal LIQUIDATE_DEVELOPMENT option remains on a different owned district', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 1, 90); // developed — a liquidation option exists elsewhere
  s = own(s, payer, 10); // undeveloped, unpledged — the pledge target
  s = inObligation(s, payer, owedTo, 10, 50);
  const code = mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 }));
  assert.equal(code, 'PLEDGE_NOT_ALLOWED');
});

test("pledge: becomes legal again once every other district's liquidation option is exhausted", () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 5, 1, 90);
  s = own(s, payer, 10);
  s = inObligation(s, payer, owedTo, 10, 50);

  // Still blocked before tile 5 is liquidated.
  assert.equal(mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 })), 'PLEDGE_NOT_ALLOWED');

  const afterLiquidation = apply(s, { type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 5 }).state;
  assert.deepEqual(afterLiquidation.phase.kind === 'obligation' ? afterLiquidation.phase.amountRemaining : null, 5, 'obligation still open, not yet a pledge concern');

  const r = apply(afterLiquidation, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  assert.equal(r.state.pledged[10], true);
});

test('pledge: pledging a district that still holds ITS OWN development remains legal (auto-liquidated inline) even though a liquidation option technically "exists" — the target is excluded from the check', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 2, 265); // the ONLY owned district, still developed
  s = inObligation(s, payer, owedTo, 10, 500);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  assert.equal(eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED').length, 2, 'its own development was auto-liquidated, not blocked');
  assert.equal(r.state.pledged[10], true);
});

test('pledge: cannot pledge a district you do not own', () => {
  let s = started();
  const owner = s.players[0]!.id;
  const payer = otherOf(s, owner);
  s = own(s, owner, 10); // owned by someone else
  s = inObligation(s, payer, owner, 10, 50);
  const code = mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 }));
  assert.equal(code, 'PLEDGE_NOT_ALLOWED');
});

test('pledge: cannot pledge an already-pledged district', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10);
  s = pledge(s, 10, true);
  s = inObligation(s, payer, owedTo, 10, 50);
  const code = mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 }));
  assert.equal(code, 'PLEDGE_NOT_ALLOWED');
});

test('pledge: cannot pledge a special tile', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = inObligation(s, payer, owedTo, 10, 50);
  const code = mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 0 })); // District Hub
  assert.equal(code, 'PLEDGE_NOT_ALLOWED');
});

test('pledge: only legal during the obligation phase, not during ordinary actions', () => {
  let s = started();
  const owner = s.players[0]!.id;
  s = own(s, owner, 10);
  const code = mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: owner, tileIndex: 10 }));
  assert.equal(code, 'WRONG_PHASE');
});

test('pledge: only the payer may resolve the obligation, not any other player', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  const bystander = s.players.find((p) => p.id !== payer && p.id !== owedTo)?.id ?? owedTo;
  s = own(s, payer, 10);
  s = inObligation(s, payer, owedTo, 10, 50);
  const code = mustFail(applyCommand(s, { type: 'PLEDGE_DISTRICT', by: bystander, tileIndex: 10 }));
  assert.equal(code, 'NOT_YOUR_TURN');
});

test('pledge: an undeveloped district can be pledged directly, no liquidation events', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10); // Cloud, Level 0
  s = inObligation(s, payer, owedTo, 10, 50);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });

  assert.equal(eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED').length, 0);
  const pledged = eventsOf(r.events, 'DISTRICT_PLEDGED')[0]!;
  assert.deepEqual(
    { player: pledged.player, tileIndex: pledged.tileIndex, pledgeValue: pledged.pledgeValue, appliedToObligation: pledged.appliedToObligation },
    { player: payer, tileIndex: 10, pledgeValue: 187, appliedToObligation: 50 },
  );
  assert.equal(r.state.pledged[10], true);
  assert.equal(player(r.state, payer).cash, 187 - 50, 'the 137 surplus over the obligation becomes free cash');
});

test('pledge: obligation settles exactly when pledge proceeds cover it', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10);
  s = inObligation(s, payer, owedTo, 10, 187); // exactly the pledge value
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
  assert.equal(player(r.state, payer).cash, 0);
  assert.equal(player(r.state, owedTo).cash, 1500 + 187);
});

test('pledge: obligation remains open (unresolved) when pledge proceeds are insufficient', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10);
  s = inObligation(s, payer, owedTo, 10, 500); // far more than 187
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 0);
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer, owedTo, tileIndex: 10, amountRemaining: 500 - 187, emergencyCreditUsed: false });
  assert.equal(player(r.state, payer).cash, 0);
});

test('pledge: a developed district is auto-liquidated first (one DEVELOPMENT_LIQUIDATED event per level), then pledged', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 2, 265); // Cloud at Level 2 (spent 90+175=265)
  s = inObligation(s, payer, owedTo, 10, 500);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });

  const liquidations = eventsOf(r.events, 'DEVELOPMENT_LIQUIDATED');
  assert.equal(liquidations.length, 2, 'Level 2 -> 1 -> 0, two removal steps');
  assert.equal(liquidations[0]!.level, 1);
  assert.equal(liquidations[0]!.refund, 87); // floor(175 * 1/2)
  assert.equal(liquidations[1]!.level, 0);
  assert.equal(liquidations[1]!.refund, 45); // floor(90 * 1/2)

  const pledged = eventsOf(r.events, 'DISTRICT_PLEDGED')[0]!;
  assert.equal(pledged.pledgeValue, 187);

  assert.equal(r.state.development[10], 0);
  assert.equal(r.state.pledged[10], true);
  assert.equal(r.state.ownership[10], payer, 'ownership is unaffected by pledging');

  // Total proceeds: 87 + 45 + 187 = 319, all <= 500 remaining, so all applied.
  const totalApplied = liquidations.reduce((sum, e) => sum + e.appliedToObligation, 0) + pledged.appliedToObligation;
  assert.equal(totalApplied, 319);
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer, owedTo, tileIndex: 10, amountRemaining: 500 - 319, emergencyCreditUsed: false });
});

test('pledge: developmentSpend is reduced by the original development cost, not the discounted refund', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 1, 90); // Level 1, spent 90
  s = inObligation(s, payer, owedTo, 10, 30);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  assert.equal(r.state.developmentSpend[10], 0, 'the full original 90 cost is removed, not just the 45 refund');
});

test('pledge: network bonus is suspended for the whole network after pledging one member', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 1); // Haven
  s = own(s, payer, 12); // Skyline
  s = own(s, payer, 23); // Riverside — Living complete
  assert.equal(ownsFullNetwork(s, payer, 'Living'), true);
  assert.equal(incomeFor(s, 12), 50, 'sanity: complete network bonus active before any pledge');

  s = inObligation(s, payer, owedTo, 1, 20);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 1 });
  assert.equal(ownsFullNetwork(r.state, payer, 'Living'), false);
  assert.equal(incomeFor(r.state, 12), 40, 'Skyline loses the bonus even though it itself is untouched');
  assert.equal(incomeFor(r.state, 23), 65, 'Riverside loses the bonus too');
});

test('pledge: a pledged district earns zero income', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 3, 565); // Cloud fully developed
  s = inObligation(s, payer, owedTo, 10, 20);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  assert.equal(incomeFor(r.state, 10), 0);
});

test('pledge: does not touch DEVELOPMENTS_PER_TURN accounting — the phase has no TurnStep at all', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 2, 265);
  s = inObligation(s, payer, owedTo, 10, 300);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  // Settling returns to a fresh actions step regardless of how many
  // liquidation steps the pledge triggered internally.
  assert.deepEqual(r.state.phase, { kind: 'turn', activePlayer: payer, step: { kind: 'actions', developmentsThisTurn: 0 } });
});

test('pledge: legalCommands offers PLEDGE_DISTRICT for owned, unpledged districts only once no liquidation option remains (Phase C5 strict rescue order)', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 1, 90); // developed — a liquidation option exists
  s = own(s, payer, 5); // undeveloped
  s = pledge(s, 2, true); // not owned by payer, irrelevant
  s = inObligation(s, payer, owedTo, 10, 500);

  // While tile 10 still has development to liquidate, pledge is not offered
  // at all — not even for the unrelated, already-undeveloped tile 5.
  let cmds = legalCommands(s, payer);
  assert.deepEqual(cmds, [{ type: 'LIQUIDATE_DEVELOPMENT', by: payer, tileIndex: 10 }]);

  // Once liquidation is exhausted (tile 10 driven to Level 0), pledge becomes
  // available for every owned, unpledged district.
  s = own(s, payer, 10, 0, 0);
  cmds = legalCommands(s, payer);
  const pledgeTiles = cmds.filter((c) => c.type === 'PLEDGE_DISTRICT').map((c) => (c as { tileIndex: number }).tileIndex);
  assert.deepEqual(pledgeTiles.sort((a, b) => a - b), [5, 10]);
  assert.equal(cmds.some((c) => c.type === 'LIQUIDATE_DEVELOPMENT'), false);
});

test('pledge: JSON round-trip is lossless after pledging', () => {
  let s = started();
  const payer = s.players[0]!.id;
  const owedTo = otherOf(s, payer);
  s = own(s, payer, 10, 2, 265);
  s = inObligation(s, payer, owedTo, 10, 300);
  const r = apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 });
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

test('pledge: deterministic — identical starting states produce identical resulting hashes', () => {
  function scenario(): GameState {
    let s = started();
    const payer = s.players[0]!.id;
    const owedTo = otherOf(s, payer);
    s = own(s, payer, 10, 2, 265);
    s = inObligation(s, payer, owedTo, 10, 300);
    return apply(s, { type: 'PLEDGE_DISTRICT', by: payer, tileIndex: 10 }).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});

test('sanity: districtsOf(Technology) includes tile 10 (Cloud), confirming the fixture assumptions above', () => {
  assert.ok(districtsOf('Technology').includes(10));
});
