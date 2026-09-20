/**
 * Phase C1 — Foundational Rescue State (docs/GAME_DESIGN_V0.2.md §25.6, §25.9,
 * §4, §25.5). PROPOSED/TEMPORARY: only the state and the two pledge-aware
 * helper extensions exist in this slice — no liquidation, pledging, credit,
 * or bankruptcy commands yet. See packages/engine-v2/README.md.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOARD, incomeFor, ownsFullNetwork } from '../src/index.ts';
import { own, pledge, started } from './helpers.ts';

const DISTRICT_INDICES = BOARD.filter((t) => t.kind === 'district').map((t) => t.index);

test('active defaults to true for every player', () => {
  const s = started();
  for (const p of s.players) assert.equal(p.active, true, p.id);
});

test('debt defaults to 0 for every player', () => {
  const s = started();
  for (const p of s.players) assert.equal(p.debt, 0, p.id);
});

test('pledged defaults to false for every district (and only districts are keyed)', () => {
  const s = started();
  assert.deepEqual(Object.keys(s.pledged).map(Number).sort((a, b) => a - b), DISTRICT_INDICES);
  for (const i of DISTRICT_INDICES) assert.equal(s.pledged[i], false, `tile ${i}`);
});

test('income: a pledged district produces 0 income, regardless of development level', () => {
  let s = started();
  const owner = s.players[0]!.id;
  s = own(s, owner, 1, 3); // Haven, Level 3 (would otherwise pay floor(20*3) = 60)
  assert.equal(incomeFor(s, 1), 60, 'sanity: unpledged, developed district pays as expected');
  s = pledge(s, 1);
  assert.equal(incomeFor(s, 1), 0, 'pledged district pays nothing, even fully developed');
});

test('network bonus: a complete, entirely unpledged network still receives +25%', () => {
  let s = started();
  const owner = s.players[0]!.id;
  s = own(s, owner, 1); // Haven
  s = own(s, owner, 12); // Skyline
  s = own(s, owner, 23); // Riverside — Living now complete, none pledged
  assert.equal(ownsFullNetwork(s, owner, 'Living'), true);
  assert.equal(incomeFor(s, 1), 25, 'floor(20 * 1.25) = 25');
  assert.equal(incomeFor(s, 12), 50, 'floor(40 * 1.25) = 50');
  assert.equal(incomeFor(s, 23), 81, 'floor(65 * 1.25) = 81.25 -> 81');
});

test('network bonus: pledging one member suspends the bonus for the whole network, not just itself', () => {
  let s = started();
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  s = pledge(s, 1); // pledge only Haven

  assert.equal(ownsFullNetwork(s, owner, 'Living'), false, 'the network is no longer considered complete');
  assert.equal(incomeFor(s, 1), 0, 'the pledged district itself pays nothing');
  assert.equal(incomeFor(s, 12), 40, 'Skyline: base income only, no network bonus, even though it is still owned and unpledged');
  assert.equal(incomeFor(s, 23), 65, 'Riverside: base income only, no network bonus');
});

test('network bonus: recovering the pledge (flipping the flag back) restores the bonus', () => {
  let s = started();
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  s = pledge(s, 1);
  assert.equal(incomeFor(s, 12), 40);

  s = pledge(s, 1, false);
  assert.equal(ownsFullNetwork(s, owner, 'Living'), true);
  assert.equal(incomeFor(s, 12), 50, 'the bonus returns once no member is pledged');
});

test('serialization: the new fields (active, debt, pledged) round-trip through JSON with no loss', () => {
  let s = started();
  const owner = s.players[0]!.id;
  s = own(s, owner, 1, 2, 265);
  s = pledge(s, 1);
  const roundTripped = JSON.parse(JSON.stringify(s)) as unknown;
  assert.deepEqual(roundTripped, s);
});
