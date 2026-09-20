/**
 * Phase C4 — Pledge Recovery (docs/GAME_DESIGN_V0.2.md §25.6, "Recovering a
 * pledge"). Unlike LIQUIDATE_DEVELOPMENT/PLEDGE_DISTRICT, recovery happens
 * during the player's own action window — the normal `'actions'` TurnStep,
 * not the `'obligation'` phase — per the design's explicit wording.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState, incomeFor, legalCommands, ownsFullNetwork, pledgeRecoveryCostFor } from '../src/index.ts';
import { actionsStep, active, apply, eventsOf, inObligation, mustFail, own, patchPlayer, pledge, player, setStep, started } from './helpers.ts';

test('pledgeRecoveryCostFor: exactly 110% of the pledge value (itself 50% of the fixed tier price), floored', () => {
  assert.equal(pledgeRecoveryCostFor(125), 68); // entry: pledgeValue 62 -> floor(62*11/10)=68.2->68
  assert.equal(pledgeRecoveryCostFor(250), 137); // growth: pledgeValue 125 -> floor(137.5)=137
  assert.equal(pledgeRecoveryCostFor(375), 205); // premium: pledgeValue 187 -> floor(205.7)=205
});

test('recovery: recovering a pledged district succeeds, clears the pledge, and charges exactly 110% of the pledge value', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10); // Cloud, premium, price 375
  s = pledge(s, 10, true);
  s = actionsStep(s);
  const before = player(s, payer).cash;

  const r = apply(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 });
  const recovered = eventsOf(r.events, 'PLEDGE_RECOVERED')[0]!;
  assert.deepEqual({ player: recovered.player, tileIndex: recovered.tileIndex, cost: recovered.cost }, { player: payer, tileIndex: 10, cost: 205 });
  assert.equal(r.state.pledged[10], false, 'the pledge flag is cleared');
  assert.equal(player(r.state, payer).cash, before - 205);
});

test('recovery: insufficient cash makes recovery illegal and leaves state unchanged', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10);
  s = pledge(s, 10, true);
  s = patchPlayer(s, payer, { cash: 100 }); // less than the 205 recovery cost
  s = actionsStep(s);

  const code = mustFail(applyCommand(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }));
  assert.equal(code, 'INSUFFICIENT_FUNDS');
  assert.equal(s.pledged[10], true, 'applyCommand never mutates its input on failure');
  assert.equal(player(s, payer).cash, 100);
});

test('recovery: ownership is preserved and development level is left untouched (already Level 0)', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10);
  s = pledge(s, 10, true);
  s = actionsStep(s);

  const r = apply(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 });
  assert.equal(r.state.ownership[10], payer);
  assert.equal(r.state.development[10], 0);
});

test('recovery: a recovered district produces income again', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10); // Cloud, base income 65
  s = pledge(s, 10, true);
  assert.equal(incomeFor(s, 10), 0, 'sanity: pledged pays nothing');
  s = actionsStep(s);

  const r = apply(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 });
  assert.equal(incomeFor(r.state, 10), 65, 'base income restored at Level 0, no network bonus');
});

test('recovery: recovering one network member restores the +25% bonus once all three are owned and unpledged', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 1); // Haven
  s = own(s, payer, 12); // Skyline
  s = own(s, payer, 23); // Riverside
  s = pledge(s, 1, true); // pledge only Haven
  assert.equal(ownsFullNetwork(s, payer, 'Living'), false);
  assert.equal(incomeFor(s, 12), 40, 'sanity: bonus suspended while Haven is pledged');
  s = actionsStep(s);

  const r = apply(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 1 });
  assert.equal(ownsFullNetwork(r.state, payer, 'Living'), true);
  assert.equal(incomeFor(r.state, 12), 50, 'floor(40*1.25)=50, bonus restored');
  assert.equal(incomeFor(r.state, 23), 81, 'floor(65*1.25)=81.25 -> 81, bonus restored');
});

test('recovery: recovering an owned but unpledged district is rejected', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10); // owned, never pledged
  s = actionsStep(s);

  const code = mustFail(applyCommand(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }));
  assert.equal(code, 'RECOVERY_NOT_ALLOWED');
});

test('recovery: recovering a district pledged by a different player is rejected', () => {
  let s = started();
  const payer = active(s);
  const owner = s.players.find((p) => p.id !== payer)!.id;
  s = own(s, owner, 10);
  s = pledge(s, 10, true);
  s = actionsStep(s);

  const code = mustFail(applyCommand(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }));
  assert.equal(code, 'RECOVERY_NOT_ALLOWED');
});

test('recovery: only legal during the actions step — rejected during roll, buy/decline, and an open obligation', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10);
  s = pledge(s, 10, true);

  // started() leaves the active player in the 'roll' step.
  let code = mustFail(applyCommand(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }));
  assert.equal(code, 'WRONG_PHASE');

  const buyOrDecline = setStep(s, { kind: 'buy_or_decline', tileIndex: 5 });
  code = mustFail(applyCommand(buyOrDecline, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }));
  assert.equal(code, 'WRONG_PHASE');

  const owedTo = s.players.find((p) => p.id !== payer)!.id;
  const obligation = inObligation(s, payer, owedTo, 10, 50);
  code = mustFail(applyCommand(obligation, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }));
  assert.equal(code, 'WRONG_PHASE');
});

test('recovery: legalCommands offers RECOVER_PLEDGE only for owned, pledged districts the player can currently afford', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10); // Cloud, premium, recovery cost 205
  s = pledge(s, 10, true);
  s = own(s, payer, 1); // Haven — owned but unpledged, never offered
  s = own(s, payer, 3); // Arcade, entry, recovery cost 68
  s = pledge(s, 3, true);
  s = patchPlayer(s, payer, { cash: 100 }); // covers Arcade (68) but not Cloud (205)
  s = actionsStep(s);

  const cmds = legalCommands(s, payer);
  const recoverTiles = cmds.filter((c) => c.type === 'RECOVER_PLEDGE').map((c) => (c as { tileIndex: number }).tileIndex);
  assert.deepEqual(recoverTiles, [3]);
});

test('recovery: JSON round-trip is lossless', () => {
  let s = started();
  const payer = active(s);
  s = own(s, payer, 10);
  s = pledge(s, 10, true);
  s = actionsStep(s);

  const r = apply(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 });
  const roundTripped = JSON.parse(JSON.stringify(r.state)) as unknown;
  assert.deepEqual(roundTripped, r.state);
});

test('recovery: deterministic — identical starting states produce identical resulting hashes', () => {
  function scenario() {
    let s = started();
    const payer = active(s);
    s = own(s, payer, 10);
    s = pledge(s, 10, true);
    s = actionsStep(s);
    return apply(s, { type: 'RECOVER_PLEDGE', by: payer, tileIndex: 10 }).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});
