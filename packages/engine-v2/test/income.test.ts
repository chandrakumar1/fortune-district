/**
 * Income formula (docs/GAME_DESIGN_V0.2.md §25.3, §25.5): development
 * multiplier, network bonus. Restored founding pillars (product decision,
 * v0.2 restoration pass) reintroduced v0.1's 25% payment cap — see the
 * dedicated cap test below (this file's original "no cap" test, rewritten).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { incomeFor } from '../src/index.ts';
import { active, apply, eventsOf, moveBy, own, patchPlayer, player, started } from './helpers.ts';
import type { GameState, PlayerId } from '../src/index.ts';

function otherOf(s: GameState, id: PlayerId): PlayerId {
  return s.players.find((p) => p.id !== id)!.id;
}

test('income: landing on an undeveloped, non-networked district pays exactly the base income', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1); // Haven, entry, base income 20
  const next = otherOf(s, owner);
  s = { ...s, phase: { kind: 'turn', activePlayer: next, step: { kind: 'roll', dice: [1, 1] } } };
  const before = player(s, next).cash;
  const r = moveBy(s, 0, 1); // lands on tile 1
  assert.equal(player(r.state, next).cash, before - 20);
  assert.equal(player(r.state, owner).cash, 1500 + 20);
  const paid = eventsOf(r.events, 'INCOME_PAID')[0]!;
  assert.deepEqual({ payer: paid.payer, owner: paid.owner, tileIndex: paid.tileIndex, amount: paid.amount }, { payer: next, owner, tileIndex: 1, amount: 20 });
});

test('income: development multiplies income (Level 1 = 1.5x, floored)', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1, 1); // Haven at Level 1: floor(20 * 1.5) = 30
  assert.equal(incomeFor(s, 1), 30);
  s = own(s, owner, 1, 2);
  assert.equal(incomeFor(s, 1), 40); // 20 * 2.0
  s = own(s, owner, 1, 3);
  assert.equal(incomeFor(s, 1), 60); // 20 * 3.0
});

test('income: a landing payment is capped at 25% of the payer\'s current cash — restored founding pillar (product decision, v0.2 restoration pass); the uncapped remainder opens an obligation, cash floors at exactly the capped amount, never negative', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 10, 3); // Cloud (Technology, premium, base 65) fully developed: floor(65*3) = 195
  const next = otherOf(s, owner);
  s = patchPlayer(s, next, { cash: 400, position: 9 }); // 25% cap = 100, below the 195 owed
  s = { ...s, phase: { kind: 'turn', activePlayer: next, step: { kind: 'roll', dice: [1, 1] } } };
  const r = moveBy(s, 9, 1); // 9 -> 10
  const paid = eventsOf(r.events, 'INCOME_PAID')[0]!;
  assert.equal(paid.amount, 100, 'capped at 25% of cash (400 * 1/4 = 100), not the full 195 owed');
  assert.equal(player(r.state, next).cash, 300, 'cash drops by exactly the capped payment — never negative, never more than the cap');
  const opened = eventsOf(r.events, 'OBLIGATION_OPENED')[0]!;
  assert.deepEqual(
    { payer: opened.payer, owedTo: opened.owedTo, tileIndex: opened.tileIndex, amountRemaining: opened.amountRemaining },
    { payer: next, owedTo: owner, tileIndex: 10, amountRemaining: 95 },
    'the amount beyond the cap (195 - 100) opens an obligation — never forgiven, never taken as negative cash',
  );
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer: next, owedTo: owner, tileIndex: 10, amountRemaining: 95, emergencyCreditUsed: false });
});

test('income: when the payment is within the 25% cap, it is paid in full from cash, exactly as before — the cap only ever reduces an otherwise-larger payment, never inflates a small one', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1); // Haven, entry, base income 20
  const next = otherOf(s, owner);
  s = patchPlayer(s, next, { cash: 1000, position: 0 }); // 25% cap = 250, comfortably above the 20 owed
  s = { ...s, phase: { kind: 'turn', activePlayer: next, step: { kind: 'roll', dice: [1, 1] } } };
  const before = player(s, next).cash;
  const r = moveBy(s, 0, 1);
  assert.equal(player(r.state, next).cash, before - 20, 'paid in full — the cap never applies when the real amount owed is already under it');
  assert.equal(eventsOf(r.events, 'OBLIGATION_OPENED').length, 0);
});

test('network bonus: a completed network pays +25% (floored) on each of its districts', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1); // Haven (Living)
  s = own(s, owner, 12); // Skyline (Living)
  s = own(s, owner, 23); // Riverside (Living) — network complete
  assert.equal(incomeFor(s, 1), 25, 'floor(20 * 1.25) = 25');
  assert.equal(incomeFor(s, 12), 50, 'floor(40 * 1.25) = 50');
  assert.equal(incomeFor(s, 23), 81, 'floor(65 * 1.25) = 81.25 -> 81');
});

test('network bonus: an incomplete network receives no bonus at all', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1); // Haven only — Living is NOT complete (missing Skyline, Riverside)
  assert.equal(incomeFor(s, 1), 20, 'base income, no bonus');
});

test('network bonus and development stack multiplicatively', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 1, 2); // Haven at Level 2 (x2.0)
  s = own(s, owner, 12, 2);
  s = own(s, owner, 23, 2); // Living complete, all at Level 2
  // floor(20 * 2.0 * 1.25) = floor(50) = 50
  assert.equal(incomeFor(s, 1), 50);
});
