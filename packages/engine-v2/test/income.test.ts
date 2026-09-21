/** Income formula (docs/GAME_DESIGN_V0.2.md §25.3, §25.5): no cap, development multiplier, network bonus. */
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

test('income: has no payment cap — the full amount is owed even when cash falls short; cash floors at 0 and the shortfall opens an obligation (Phase C2, §25.6), never goes negative', () => {
  let s = started();
  const owner = active(s);
  s = own(s, owner, 10, 3); // Cloud (Technology, premium, base 65) fully developed: floor(65*3) = 195
  const next = otherOf(s, owner);
  s = patchPlayer(s, next, { cash: 50, position: 9 }); // far below the 195 owed
  s = { ...s, phase: { kind: 'turn', activePlayer: next, step: { kind: 'roll', dice: [1, 1] } } };
  const r = moveBy(s, 9, 1); // 9 -> 10
  const paid = eventsOf(r.events, 'INCOME_PAID')[0]!;
  assert.equal(paid.amount, 50, 'only what cash actually covered is transferred now');
  assert.equal(player(r.state, next).cash, 0, 'cash floors at exactly 0 — never negative');
  const opened = eventsOf(r.events, 'OBLIGATION_OPENED')[0]!;
  assert.deepEqual(
    { payer: opened.payer, owedTo: opened.owedTo, tileIndex: opened.tileIndex, amountRemaining: opened.amountRemaining },
    { payer: next, owedTo: owner, tileIndex: 10, amountRemaining: 145 },
    'the full, uncapped remainder (195 - 50) becomes an obligation, not forgiven and not converted to negative cash',
  );
  assert.deepEqual(r.state.phase, { kind: 'obligation', payer: next, owedTo: owner, tileIndex: 10, amountRemaining: 145, emergencyCreditUsed: false });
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
