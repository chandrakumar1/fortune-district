/**
 * v0.2 metrics — arithmetic/aggregation correctness, proven with hand-built
 * `MatchRecord` fixtures (not random simulation output), so these tests
 * don't depend on luck. Fixtures are built from a real `createInitialState`
 * skeleton (correct board/config/rng/players) with `eventLog`/`ownership`/
 * `players`/`phase` overridden by hand — plain data, no `applyCommand`
 * needed, since `computeMetrics` only ever reads `MatchRecord`/`GameState`
 * shape, never re-derives engine rules from it.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, netWorthFor } from '../src/engine-v2.ts';
import type { GameEvent, GameState, PlayerId } from '../src/engine-v2.ts';
import type { MatchRecord } from '../src/runner-v2.ts';
import { computeMetrics } from '../src/metrics-v2.ts';

function baseState(n = 2): GameState {
  const players = Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, displayName: `P${i + 1}` }));
  return createInitialState({ matchId: 'fixture', seed: 1, players });
}

function record(state: GameState, opts: { seed?: number; reachedEnded?: boolean; commandCount?: number } = {}): MatchRecord {
  return {
    seed: opts.seed ?? 1,
    seatOrder: state.players.map((p) => p.id),
    finalState: state,
    commands: [],
    commandCount: opts.commandCount ?? 0,
    finalHash: 'fixture-hash',
    reachedEnded: opts.reachedEnded ?? false,
  };
}

function ev(events: readonly Omit<GameEvent, 'seq'>[]): GameEvent[] {
  return events.map((e, i) => ({ ...e, seq: i }) as GameEvent);
}

// ---------------------------------------------------------------------------
// 1. Exact aggregation of event counts and amounts (auction/zero-bid
//    metrics, income-payment metrics). No PLAYER_BANKRUPT fixture here —
//    that event no longer exists in engine-v2's GameEvent union (removed
//    by the no-elimination restoration); avgPlayerBankruptcies/
//    avgTurnsToFirstBankruptcy were removed from BatchMetrics, not tested.
// ---------------------------------------------------------------------------

test('computeMetrics: exact event-count/amount aggregation from a hand-built eventLog', () => {
  let s = baseState(2);
  const [p1, p2] = s.players.map((p) => p.id) as [PlayerId, PlayerId];
  s = {
    ...s,
    eventLog: ev([
      { type: 'TURN_STARTED', player: p1 },
      { type: 'TURN_STARTED', player: p2 },
      { type: 'OBLIGATION_OPENED', payer: p1, owedTo: p2, tileIndex: 1, amountRemaining: 50 },
      { type: 'OBLIGATION_SETTLED', payer: p1, owedTo: p2, tileIndex: 1 },
      { type: 'EMERGENCY_CREDIT_DRAWN', player: p1, amountDrawn: 80, debtIncurred: 88, appliedToObligation: 80 },
      { type: 'AUCTION_OPENED', tileIndex: 1, eligible: [p1, p2], minimumBid: 62 },
      { type: 'AUCTION_RESOLVED', tileIndex: 1, winner: p1, winningBid: 100, revealedBids: { [p1]: 100 }, tieBroken: false },
      { type: 'AUCTION_OPENED', tileIndex: 5, eligible: [p1, p2], minimumBid: 62 },
      { type: 'AUCTION_RESOLVED', tileIndex: 5, winner: null, winningBid: null, revealedBids: {}, tieBroken: false },
      { type: 'INCOME_PAID', payer: p2, owner: p1, tileIndex: 1, amount: 20 },
      { type: 'INCOME_PAID', payer: p2, owner: p1, tileIndex: 1, amount: 30 },
      { type: 'OBLIGATION_OPENED', payer: p2, owedTo: p1, tileIndex: 9, amountRemaining: 40 },
      { type: 'DEBT_RECORDED', player: p2, owedTo: p1, tileIndex: 9, amount: 40 },
      { type: 'OBLIGATION_SETTLED', payer: p2, owedTo: p1, tileIndex: 9 },
    ]),
  };
  const m = computeMetrics([record(s, { reachedEnded: true, commandCount: 30 })]);

  assert.equal(m.avgObligationsOpened, 2);
  assert.equal(m.avgObligationsSettled, 2);
  assert.equal(m.avgEmergencyCreditDraws, 1);
  assert.equal(m.avgAuctionsOpened, 2);
  assert.equal(m.zeroBidAuctionRate, 0.5); // 1 of 2 resolved had no winner
  // tile 1 is Haven (entry, price 125): winningBid 100 / 125 = 0.8
  assert.equal(m.avgWinningBidToListPriceRatio, 100 / 125);
  assert.equal(m.avgIncomePayments, 2);
  assert.equal(m.avgIncomePaymentAmount, 25); // (20 + 30) / 2
});

// ---------------------------------------------------------------------------
// 2–5. Completed/incomplete split, completionRate, avgCommandsToEnd
//      excludes incomplete matches, min/max over completed only
// ---------------------------------------------------------------------------

test('computeMetrics: completed/incomplete split, completionRate, and commandsToEnd stats exclude incomplete matches', () => {
  const s = baseState(2);
  const records = [
    record(s, { reachedEnded: true, commandCount: 50 }),
    record(s, { reachedEnded: true, commandCount: 150 }),
    record(s, { reachedEnded: false, commandCount: 3000 }), // incomplete — must not pollute the "to end" stats
  ];
  const m = computeMetrics(records);

  assert.equal(m.completed, 2);
  assert.equal(m.incomplete, 1);
  assert.equal(m.completionRate, 2 / 3);
  assert.equal(m.avgCommandsToEnd, 100); // (50 + 150) / 2 — the 3000 is excluded
  assert.equal(m.minCommandsToEnd, 50);
  assert.equal(m.maxCommandsToEnd, 150);
  assert.equal(m.avgCommands, (50 + 150 + 3000) / 3); // the all-matches metric DOES include it
});

// ---------------------------------------------------------------------------
// 6. Zero-completed case returns null, not NaN
// ---------------------------------------------------------------------------

test('computeMetrics: zero completed matches -> null, not NaN', () => {
  const s = baseState(2);
  const m = computeMetrics([record(s, { reachedEnded: false, commandCount: 3000 })]);
  assert.equal(m.avgCommandsToEnd, null);
  assert.equal(m.minCommandsToEnd, null);
  assert.equal(m.maxCommandsToEnd, null);
  assert.equal(m.completed, 0);
  assert.equal(m.completionRate, 0);
});

// ---------------------------------------------------------------------------
// 8. Emergency-credit draw count/rate, across two matches with distinct players drawing
// ---------------------------------------------------------------------------

test('computeMetrics: emergencyCreditEverUsedRate counts distinct players per match, denominator is total player slots', () => {
  let s1 = baseState(2);
  const [a1, a2] = s1.players.map((p) => p.id) as [PlayerId, PlayerId];
  s1 = { ...s1, eventLog: ev([{ type: 'EMERGENCY_CREDIT_DRAWN', player: a1, amountDrawn: 80, debtIncurred: 88, appliedToObligation: 80 }]) };

  let s2 = baseState(2);
  const [b1, b2] = s2.players.map((p) => p.id) as [PlayerId, PlayerId];
  s2 = { ...s2, eventLog: ev([{ type: 'EMERGENCY_CREDIT_DRAWN', player: b2, amountDrawn: 40, debtIncurred: 44, appliedToObligation: 40 }]) };
  void a2;
  void b1;

  const m = computeMetrics([record(s1, { reachedEnded: true, commandCount: 10 }), record(s2, { reachedEnded: true, commandCount: 10 })]);
  assert.equal(m.avgEmergencyCreditDraws, 1); // 1 draw per match, averaged over 2 matches
  assert.equal(m.emergencyCreditEverUsedRate, 2 / 4); // 2 distinct credit-using players across 4 total player-slots (2 matches x 2 players)
});

// ---------------------------------------------------------------------------
// 11. Ownership/cash/net-worth metrics
// ---------------------------------------------------------------------------

test('computeMetrics: ownership, cash, and net-worth snapshot metrics at match end', () => {
  let s = baseState(2);
  const [p1, p2] = s.players;
  s = {
    ...s,
    ownership: { 1: p1!.id }, // Haven, entry, price 125 — only p1 owns anything
    players: [
      { ...p1!, cash: 1000 },
      { ...p2!, cash: 1500 },
    ],
  };
  const m = computeMetrics([record(s, { reachedEnded: true, commandCount: 10 })]);

  assert.equal(m.avgPropertiesOwnedAtEnd, 1);
  assert.equal(m.avgUnownedAtEnd, 17); // 18 districts total
  assert.equal(m.avgCashAtEnd, (1000 + 1500) / 2);

  // Cross-check against the real netWorthFor, not a re-derived formula.
  const expectedNw1 = netWorthFor(s, p1!.id).total;
  const expectedNw2 = netWorthFor(s, p2!.id).total;
  assert.equal(m.avgNetWorthAtEnd, (expectedNw1 + expectedNw2) / 2);
  assert.equal(m.avgNetWorthSpreadAtEnd, Math.abs(expectedNw1 - expectedNw2));
});

// ---------------------------------------------------------------------------
// 12. Network metric — reuses engine-v2's own ownsFullNetwork, not reimplemented
// ---------------------------------------------------------------------------

test('computeMetrics: avgCompleteNetworksAtEnd counts a fully-owned, unpledged network', () => {
  let s = baseState(2);
  const [p1] = s.players;
  // Living network = tiles 1 (Haven), 12 (Skyline), 23 (Riverside).
  s = { ...s, ownership: { 1: p1!.id, 12: p1!.id, 23: p1!.id } };
  const m = computeMetrics([record(s, { reachedEnded: true, commandCount: 10 })]);
  assert.equal(m.avgCompleteNetworksAtEnd, 1);
});

test('computeMetrics: avgCompleteNetworksAtEnd is 0 when no network is fully owned by one player', () => {
  let s = baseState(2);
  const [p1, p2] = s.players;
  s = { ...s, ownership: { 1: p1!.id, 12: p2!.id, 23: p1!.id } }; // split across two owners
  const m = computeMetrics([record(s, { reachedEnded: true, commandCount: 10 })]);
  assert.equal(m.avgCompleteNetworksAtEnd, 0);
});

// ---------------------------------------------------------------------------
// 13. Deterministic / pure — repeated computeMetrics on the same input
// ---------------------------------------------------------------------------

test('computeMetrics: pure — repeated calls on the same records return equal results', () => {
  const s = baseState(3);
  const records = [record(s, { reachedEnded: true, commandCount: 40 }), record(s, { reachedEnded: false, commandCount: 200 })];
  const a = computeMetrics(records);
  const b = computeMetrics(records);
  assert.deepEqual(a, b);
});

test('computeMetrics: throws on an empty batch rather than dividing by zero', () => {
  assert.throws(() => computeMetrics([]));
});
