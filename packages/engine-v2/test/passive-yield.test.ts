/**
 * Passive network yield (§25.5 extension — LOCKED, product decision). A
 * player who owns a complete network receives a flat ₡31 at `ROUND_ENDED`
 * (25% of 20+40+65=125, the network's combined BASE income) — independent
 * of list price, development level, and the existing +25% landing-income
 * bonus. See src/passive.ts for the implementation and src/turn.ts's
 * `endRound` for the round-boundary ordering this file also verifies.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { TIER_BASE_INCOME, hashState, ownsFullNetwork, passiveYieldFor } from '../src/index.ts';
import { active, apply, eventsOf, moveBy, own, patchPlayer, pledge, player, started } from './helpers.ts';
import type { GameEvent, GameState } from '../src/index.ts';

/** Always lands the active player safely on tile 0 (District Hub, special, inert). Mirrors match-progression.test.ts/trade.test.ts's own helper. */
function safeTurn(id: string, state: GameState) {
  const moved = moveBy(state, 22, 2); // 22 + 2 = 24 % 24 = 0
  return apply(moved.state, { type: 'END_TURN', by: id });
}

/** Drives real commands forward until exactly one ROUND_ENDED has fired, however many seats remain in the current round. */
function endCurrentRound(state: GameState): { state: GameState; events: GameEvent[] } {
  let s = state;
  const events: GameEvent[] = [];
  for (;;) {
    const r = safeTurn(active(s), s);
    s = r.state;
    events.push(...r.events);
    if (eventsOf(r.events, 'ROUND_ENDED').length > 0) break;
  }
  return { state: s, events };
}

const EXPECTED_YIELD = Math.floor((TIER_BASE_INCOME.entry + TIER_BASE_INCOME.growth + TIER_BASE_INCOME.premium) * 0.25); // 31

test('passive-yield: passiveYieldFor computes exactly ₡31 for a network (25% of 20+40+65=125)', () => {
  assert.equal(passiveYieldFor('Living'), EXPECTED_YIELD);
  assert.equal(EXPECTED_YIELD, 31);
});

// ---------------------------------------------------------------------------
// 21-22. Complete vs incomplete network
// ---------------------------------------------------------------------------

test('passive-yield: a player owning a complete network receives ₡31 at ROUND_ENDED', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1); // Haven
  s = own(s, owner, 12); // Skyline
  s = own(s, owner, 23); // Riverside — Living complete
  const cashBefore = player(s, owner).cash;

  const r = endCurrentRound(s);
  const paid = eventsOf(r.events, 'PASSIVE_YIELD_PAID').filter((e) => e.network === 'Living');
  assert.equal(paid.length, 1);
  assert.deepEqual({ player: paid[0]!.player, amount: paid[0]!.amount }, { player: owner, amount: 31 });
  assert.equal(player(r.state, owner).cash, cashBefore + 31);
});

test('passive-yield: an incomplete network (missing one district) pays nothing', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1); // Haven
  s = own(s, owner, 12); // Skyline — missing Riverside (23)
  const cashBefore = player(s, owner).cash;

  const r = endCurrentRound(s);
  assert.equal(eventsOf(r.events, 'PASSIVE_YIELD_PAID').filter((e) => e.network === 'Living').length, 0);
  assert.equal(player(r.state, owner).cash, cashBefore, 'no landing income either — these are both safe-landing turns');
});

// ---------------------------------------------------------------------------
// 23. Pledged member prevents yield
// ---------------------------------------------------------------------------

test('passive-yield: a pledged member of an otherwise-complete network suspends the yield for that network', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  s = pledge(s, 12, true); // Skyline pledged — Living no longer "complete" per ownsFullNetwork
  assert.equal(ownsFullNetwork(s, owner, 'Living'), false);

  const r = endCurrentRound(s);
  assert.equal(eventsOf(r.events, 'PASSIVE_YIELD_PAID').filter((e) => e.network === 'Living').length, 0);
});

// ---------------------------------------------------------------------------
// 24-25. Completed/broken before ROUND_ENDED
// ---------------------------------------------------------------------------

test('passive-yield: a network completed (via trade) before ROUND_ENDED qualifies for that round\'s yield', () => {
  let s = started(2);
  const [owner, other] = [s.players[0]!.id, s.players[1]!.id];
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, other, 23); // the missing piece, held by the other player

  // Complete it via a real trade, mid-turn, before the round ends.
  s = { ...s, phase: { kind: 'turn', activePlayer: owner, step: { kind: 'actions', developmentsThisTurn: 0 } } };
  const proposed = apply(s, { type: 'PROPOSE_TRADE', by: owner, counterparty: other, give: offer([], 125), receive: offer([23]) });
  const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
  s = apply(proposed.state, { type: 'ACCEPT_TRADE', by: other, tradeId }).state;
  assert.equal(ownsFullNetwork(s, owner, 'Living'), true, 'completed mid-turn, well before ROUND_ENDED');

  const r = endCurrentRound(s);
  const paid = eventsOf(r.events, 'PASSIVE_YIELD_PAID').filter((e) => e.network === 'Living');
  assert.equal(paid.length, 1);
  assert.equal(paid[0]!.player, owner);
});

test('passive-yield: a network broken (via pledge) before ROUND_ENDED does not qualify for that round\'s yield', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  assert.equal(ownsFullNetwork(s, owner, 'Living'), true);

  s = pledge(s, 23, true); // broken before this round's ROUND_ENDED
  assert.equal(ownsFullNetwork(s, owner, 'Living'), false);

  const r = endCurrentRound(s);
  assert.equal(eventsOf(r.events, 'PASSIVE_YIELD_PAID').filter((e) => e.network === 'Living').length, 0, 'broken before round end — no payment for this round');
});

function offer(districts: readonly number[] = [], cash = 0) {
  return { districts, cash };
}

// ---------------------------------------------------------------------------
// 26-27. Basis: combined base income, independent of list price/development
// ---------------------------------------------------------------------------

test('passive-yield: the amount is based on combined BASE income (20+40+65=125), not combined list price (125+250+375=750)', () => {
  // 25% of base income = 31; 25% of list price would be 187 — confirms which basis is actually used.
  assert.equal(passiveYieldFor('Living'), 31);
  assert.notEqual(passiveYieldFor('Living'), Math.floor(750 * 0.25));
});

test('passive-yield: the amount is independent of development level — developing one member does not change the payout', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1, 1, 90); // Haven developed to Level 1
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  assert.equal(ownsFullNetwork(s, owner, 'Living'), true);

  const r = endCurrentRound(s);
  const paid = eventsOf(r.events, 'PASSIVE_YIELD_PAID').find((e) => e.network === 'Living');
  assert.equal(paid?.amount, 31, 'unchanged by the developed member');
});

// ---------------------------------------------------------------------------
// 28. Ordering: immediately after ROUND_ENDED, before any further round-start processing
// ---------------------------------------------------------------------------

test('passive-yield: PASSIVE_YIELD_PAID is emitted immediately after ROUND_ENDED, before the next round/turn begins', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);

  const r = endCurrentRound(s);
  const roundEndedSeq = eventsOf(r.events, 'ROUND_ENDED')[0]!.seq;
  const paidSeq = eventsOf(r.events, 'PASSIVE_YIELD_PAID').find((e) => e.network === 'Living')!.seq;
  // Only TURN_STARTED events for the round that begins AFTER this boundary —
  // an earlier seat's TURN_STARTED from earlier in the same round (before
  // ROUND_ENDED even fired) is irrelevant to this ordering claim.
  const turnStartedAfterRoundEnd = eventsOf(r.events, 'TURN_STARTED')
    .map((e) => e.seq)
    .filter((seq) => seq > roundEndedSeq);

  assert.ok(paidSeq > roundEndedSeq, 'passive yield is sequenced after ROUND_ENDED');
  assert.ok(turnStartedAfterRoundEnd.length > 0, 'sanity: the next round did start within the captured events');
  assert.ok(
    turnStartedAfterRoundEnd.every((seq) => seq > paidSeq),
    'passive yield settles before the next round\'s TURN_STARTED (the next round-start processing)',
  );
});

// ---------------------------------------------------------------------------
// 29-30. No interaction with the payment cap or emergency credit
// ---------------------------------------------------------------------------

test('passive-yield: never opens an obligation or engages the 25% payment cap, regardless of the recipient\'s cash', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  s = patchPlayer(s, owner, { cash: 0 }); // cash as low as possible — a payment-cap scenario would cap at ₡0

  const r = endCurrentRound(s);
  assert.equal(eventsOf(r.events, 'OBLIGATION_OPENED').length, 0, 'passive income has no payer, so it can never open an obligation');
  assert.equal(player(r.state, owner).cash, 31, 'the full amount is credited, uncapped — this is income, not a capped payment');
});

test('passive-yield: never triggers emergency credit', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  s = patchPlayer(s, owner, { cash: 0 });

  const r = endCurrentRound(s);
  assert.equal(eventsOf(r.events, 'EMERGENCY_CREDIT_DRAWN').length, 0);
  assert.equal(player(r.state, owner).emergencyCreditUsedThisMatch, false);
});

// ---------------------------------------------------------------------------
// 31. Determinism
// ---------------------------------------------------------------------------

test('passive-yield: deterministic — identical starting states and identical commands produce identical resulting hashes', () => {
  function scenario(): GameState {
    let s = started(2);
    const owner = s.players[0]!.id;
    s = own(s, owner, 1);
    s = own(s, owner, 12);
    s = own(s, owner, 23);
    return endCurrentRound(s).state;
  }
  assert.equal(hashState(scenario()), hashState(scenario()));
});

test('passive-yield: JSON round-trip is lossless after a round boundary with a payout', () => {
  let s = started(2);
  const owner = s.players[0]!.id;
  s = own(s, owner, 1);
  s = own(s, owner, 12);
  s = own(s, owner, 23);
  const r = endCurrentRound(s);
  assert.deepEqual(JSON.parse(JSON.stringify(r.state)) as unknown, r.state);
});
