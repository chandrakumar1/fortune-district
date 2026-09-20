/** The locked v0.2 board (docs/GAME_DESIGN_V0.2.md §25.0). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOARD, NETWORK_IDS, districtsOf } from '../src/index.ts';

test('board: exactly 24 tiles, index === array position', () => {
  assert.equal(BOARD.length, 24);
  BOARD.forEach((t, i) => assert.equal(t.index, i));
});

test('board: exactly 18 district tiles and 6 special tiles', () => {
  const districts = BOARD.filter((t) => t.kind === 'district');
  const specials = BOARD.filter((t) => t.kind === 'special');
  assert.equal(districts.length, 18);
  assert.equal(specials.length, 6);
  assert.deepEqual(
    specials.map((t) => t.index),
    [0, 4, 7, 11, 15, 18],
  );
});

test('board: exact six networks, matching docs/GAME_DESIGN_V0.2.md §25.0', () => {
  assert.deepEqual([...NETWORK_IDS].sort(), ['Culture', 'Energy', 'Industry', 'Living', 'Technology', 'Transit']);

  const byNetwork: Record<string, string[]> = {};
  for (const t of BOARD) if (t.kind === 'district') (byNetwork[t.network] ??= []).push(t.name);

  assert.deepEqual(byNetwork['Living'], ['Haven', 'Skyline', 'Riverside']);
  assert.deepEqual(byNetwork['Technology'], ['Data', 'Robotics', 'Cloud']);
  assert.deepEqual(byNetwork['Culture'], ['Arcade', 'Studio', 'Arena']);
  assert.deepEqual(byNetwork['Industry'], ['Foundry', 'Works', 'Logistics']);
  assert.deepEqual(byNetwork['Energy'], ['Solar', 'Grid', 'Reactor']);
  assert.deepEqual(byNetwork['Transit'], ['Metro', 'Terminal', 'Express']);
});

test('board: every network contains exactly 3 districts', () => {
  for (const network of NETWORK_IDS) assert.equal(districtsOf(network).length, 3, network);
});

test('board: no same-network adjacent districts (circular distance on the 24-tile loop never 1)', () => {
  for (const network of NETWORK_IDS) {
    const indices = districtsOf(network);
    for (const a of indices) {
      for (const b of indices) {
        if (a === b) continue;
        const diff = Math.abs(a - b);
        const circularDistance = Math.min(diff, 24 - diff);
        assert.notEqual(circularDistance, 1, `${network}: tiles ${a} and ${b} are adjacent`);
      }
    }
  }
});

test('board: each network has exactly one Entry, one Growth, one Premium district', () => {
  for (const network of NETWORK_IDS) {
    const tiers = districtsOf(network).map((i) => {
      const t = BOARD[i]!;
      if (t.kind !== 'district') throw new Error('expected a district');
      return t.tier;
    });
    assert.deepEqual([...tiers].sort(), ['entry', 'growth', 'premium'], network);
  }
});

test('board: tier price/income totals are identical across all six networks (§25.1 symmetry)', () => {
  for (const network of NETWORK_IDS) {
    const tiles = districtsOf(network).map((i) => BOARD[i]!).filter((t) => t.kind === 'district');
    const totalPrice = tiles.reduce((sum, t) => sum + t.price, 0);
    const totalIncome = tiles.reduce((sum, t) => sum + t.baseIncome, 0);
    assert.equal(totalPrice, 750, network);
    assert.equal(totalIncome, 125, network);
  }
});
