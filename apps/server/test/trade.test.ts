/**
 * Server-level wiring for engine-v2's bounded trading (§25.7) — net-new in
 * Stage 3, since v0.1 had no trading at all. This does NOT re-derive every
 * engine invariant (bounded shapes, cash tiers, revalidation-at-accept,
 * competing-offer resolution — all exhaustively covered by
 * packages/engine-v2/test/trade.test.ts's own 63 tests); it checks that the
 * SERVER correctly wires PROPOSE_TRADE/ACCEPT_TRADE/CANCEL_TRADE through the
 * real wire protocol and that the LOCKED "pending offers: recipient only;
 * completed trades: public" visibility rule actually reaches real envelopes,
 * not just the engine's own internal projection.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { harness, legalFor, proposeTrade, sendCommand, start } from './harness.ts';
import type { Harness } from './harness.ts';

/** Is `player` currently at their own turn's 'actions' step — the only step PROPOSE_TRADE is legal in? */
function atOwnActionsStep(h: Harness, player: string): boolean {
  const phase = h.state()!.phase;
  return phase.kind === 'turn' && phase.activePlayer === player && phase.step.kind === 'actions';
}

/** Drives ordinary turns (declining/passing everyone else) until `player` reaches their own 'actions' step. */
function advanceToActionsStep(h: Harness, player: string): void {
  for (let i = 0; i < 40 && !atOwnActionsStep(h, player); i++) {
    const s = h.state()!;
    if (s.phase.kind === 'auction') {
      for (const id of s.phase.eligible) sendCommand(h, id, legalFor(h, id).find((c) => c.type === 'PASS_BID')!);
      continue;
    }
    if (s.phase.kind === 'obligation') {
      sendCommand(h, s.phase.payer, legalFor(h, s.phase.payer)[0]!);
      continue;
    }
    if (s.phase.kind !== 'turn') break;
    const p = s.phase.activePlayer;
    if (p === player && s.phase.step.kind === 'actions') break;
    sendCommand(h, p, legalFor(h, p).find((c) => c.type === 'ADVANCE' || c.type === 'DECLINE_DISTRICT') ?? legalFor(h, p).find((c) => c.type === 'END_TURN')!);
  }
}

/** Finds two districts, one owned by each of `a` and `b`, by driving ordinary turns until both own at least one. Bystanders simply decline everything. */
function giveEachADistrict(h: Harness, a: string, b: string): { aTile: number; bTile: number } {
  const owned: Record<string, number | undefined> = {};
  for (let i = 0; i < 300 && (owned[a] === undefined || owned[b] === undefined); i++) {
    const s = h.state()!;
    if (s.phase.kind === 'auction') {
      for (const id of s.phase.eligible) {
        const legal = legalFor(h, id);
        const pass = legal.find((c) => c.type === 'PASS_BID');
        if (pass) sendCommand(h, id, pass);
      }
      if (h.state()!.phase.kind === 'auction') h.clock.advance(10_000);
      continue;
    }
    if (s.phase.kind === 'obligation') {
      sendCommand(h, s.phase.payer, legalFor(h, s.phase.payer)[0]!);
      continue;
    }
    if (s.phase.kind !== 'turn') break;
    const p = s.phase.activePlayer;
    const legal = legalFor(h, p);
    const buy = legal.find((c) => c.type === 'BUY_DISTRICT');
    const pick = legal.find((c) => c.type === 'ADVANCE') ?? (p === a || p === b ? buy : undefined) ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!;
    sendCommand(h, p, pick);
    if (pick.type === 'BUY_DISTRICT') owned[p] = pick.tileIndex;
  }
  return { aTile: owned[a]!, bTile: owned[b]! };
}

test('trade: PROPOSE_TRADE over the wire is visible only to the recipient; ACCEPT_TRADE resolves it and the result is then public to a bystander', () => {
  const h = harness(['Maya', 'Ravi', 'Lee']);
  start(h);
  const [proposer, counterparty, bystander] = ['p1', 'p2', 'p3'];
  const { aTile } = giveEachADistrict(h, proposer, counterparty);
  assert.equal(h.state()!.ownership[aTile], proposer);

  // Advance to the proposer's own 'actions' step (PROPOSE_TRADE is only legal there).
  advanceToActionsStep(h, proposer);
  assert.ok(atOwnActionsStep(h, proposer));

  proposeTrade(h, proposer, counterparty, { district: aTile, cash: 0 }, { district: null, cash: 125 });
  const proposed = h.sent.at(-1);
  assert.ok(!proposed || proposed.message.type !== 'REJECTED', `PROPOSE_TRADE must not be rejected: ${JSON.stringify(proposed)}`);
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 1);
  const tradeId = h.state()!.pendingTrades[proposer]!.id;

  // Visibility: recipient sees it, proposer does NOT see their own offer back, bystander sees nothing.
  assert.ok(h.lastView(counterparty)!.playerView!.state.pendingTrades[proposer], 'recipient sees the pending offer');
  assert.equal(Object.keys(h.lastView(proposer)!.playerView!.state.pendingTrades).length, 0, "the proposer's own view omits their own offer — LOCKED: recipient only");
  assert.equal(Object.keys(h.lastView(bystander)!.playerView!.state.pendingTrades).length, 0, 'a bystander sees nothing');

  sendCommand(h, counterparty, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });
  assert.equal(h.state()!.ownership[aTile], counterparty, 'the district actually moved');
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 0, 'resolved — no longer pending for anyone');

  // Public afterward: the bystander's own envelope reflects the new ownership (resolved trades are never redacted).
  assert.equal(h.lastView(bystander)!.playerView!.state.ownership[aTile], counterparty);
  assert.ok(h.session.eventLog().some((e) => e.type === 'TRADE_RESOLVED'));
});

test('trade: the proposer can CANCEL_TRADE their own offer through the real command path, even though it is redacted from their own view', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const [proposer, counterparty] = ['p1', 'p2'];
  const { aTile } = giveEachADistrict(h, proposer, counterparty);
  advanceToActionsStep(h, proposer);

  proposeTrade(h, proposer, counterparty, { district: aTile, cash: 0 }, { district: null, cash: 125 });
  const tradeId = h.state()!.pendingTrades[proposer]!.id;
  assert.equal(Object.keys(h.lastView(proposer)!.playerView!.state.pendingTrades).length, 0, 'redacted from the proposer\'s own view');

  sendCommand(h, proposer, { type: 'CANCEL_TRADE', by: proposer, tradeId });
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 0, 'cancelled via the real command path, unaffected by the view-layer redaction');
  assert.equal(h.state()!.ownership[aTile], proposer, 'nothing moved');
});

test('trade: an unresolved pending offer is void at the end of round 12 — the server reaches "finished" cleanly with no crash', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const [proposer, counterparty] = ['p1', 'p2'];
  const { aTile } = giveEachADistrict(h, proposer, counterparty);
  advanceToActionsStep(h, proposer);
  proposeTrade(h, proposer, counterparty, { district: aTile, cash: 0 }, { district: null, cash: 125 });
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 1, 'left deliberately unresolved');

  // Drive the rest of the match to completion without ever touching the trade again.
  for (let i = 0; i < 2000 && h.session.roomPhase === 'playing'; i++) {
    const s = h.state()!;
    if (s.phase.kind === 'auction') {
      for (const id of s.phase.eligible) {
        const legal = legalFor(h, id);
        sendCommand(h, id, legal.find((c) => c.type === 'SUBMIT_BID') ?? legal.find((c) => c.type === 'PASS_BID')!);
        if (h.state()!.phase.kind !== 'auction') break;
      }
      if (h.state()!.phase.kind === 'auction') h.clock.advance(10_000);
      continue;
    }
    if (s.phase.kind === 'obligation') {
      sendCommand(h, s.phase.payer, legalFor(h, s.phase.payer)[0]!);
      continue;
    }
    if (s.phase.kind !== 'turn') break;
    const p = s.phase.activePlayer;
    const legal = legalFor(h, p);
    sendCommand(h, p, legal.find((c) => c.type === 'ADVANCE') ?? legal.find((c) => c.type === 'BUY_DISTRICT') ?? legal.find((c) => c.type === 'DECLINE_DISTRICT') ?? legal.find((c) => c.type === 'DEVELOP_DISTRICT') ?? legal.find((c) => c.type === 'END_TURN')!);
  }
  assert.equal(h.session.roomPhase, 'finished', 'the match reaches the end with no crash despite a never-resolved offer');
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 0, 'void at round 12, exactly as engine-v2 guarantees');
});

// ---------------------------------------------------------------------------
// Stage 5 — trade cash-tier contract reconciliation (₡0/₡125/₡250/₡400).
// Exercises the actual real server/engine command path (MatchSession →
// parseClientCommand/stampCommand → applyCommand), the same path every other
// test in this file uses — not a new subsystem. The bounded-shape/affordability/
// pledge/development-survival invariants themselves are exhaustively covered
// by packages/engine-v2/test/trade.test.ts; this file only checks that the
// SERVER correctly wires the now-reconciled ₡400 tier through, end to end.
// ---------------------------------------------------------------------------

test('trade (Stage 5): a real ₡400 district-for-cash trade over the actual server/engine command path — ownership, cash and development all move correctly, redaction holds, no stale offer remains', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const [proposer, counterparty] = ['p1', 'p2'];
  const { aTile } = giveEachADistrict(h, proposer, counterparty);

  advanceToActionsStep(h, proposer);
  // Develop the offered district once if legal, to prove development survives a ₡400 trade too — not just ownership.
  const developCmd = legalFor(h, proposer).find((c) => c.type === 'DEVELOP_DISTRICT' && c.tileIndex === aTile);
  if (developCmd) sendCommand(h, proposer, developCmd);
  const developedLevel = h.state()!.development[aTile] ?? 0;

  const proposerCashBefore = h.state()!.players.find((p) => p.id === proposer)!.cash;
  const counterpartyCashBefore = h.state()!.players.find((p) => p.id === counterparty)!.cash;
  assert.ok(counterpartyCashBefore >= 400, 'sanity: the counterparty can afford ₡400 from starting cash');

  proposeTrade(h, proposer, counterparty, { district: aTile, cash: 0 }, { district: null, cash: 400 });
  const proposed = h.sent.at(-1);
  assert.ok(!proposed || proposed.message.type !== 'REJECTED', `₡400 PROPOSE_TRADE must be accepted by the reconciled engine: ${JSON.stringify(proposed)}`);
  const tradeId = h.state()!.pendingTrades[proposer]!.id;

  // Redaction holds for a ₡400 offer exactly as for any other tier (already exhaustively covered above for ₡125 — reconfirmed here per Step 7's checklist).
  assert.ok(h.lastView(counterparty)!.playerView!.state.pendingTrades[proposer], 'the recipient sees the ₡400 offer');
  assert.equal(Object.keys(h.lastView(proposer)!.playerView!.state.pendingTrades).length, 0, "the proposer's own view omits it — LOCKED: recipient only");

  sendCommand(h, counterparty, { type: 'ACCEPT_TRADE', by: counterparty, tradeId });

  assert.equal(h.state()!.ownership[aTile], counterparty, 'ownership moved');
  assert.equal(h.state()!.development[aTile], developedLevel, 'development survived the trade');
  assert.equal(h.state()!.players.find((p) => p.id === proposer)!.cash, proposerCashBefore + 400, 'the proposer gained exactly ₡400');
  assert.equal(h.state()!.players.find((p) => p.id === counterparty)!.cash, counterpartyCashBefore - 400, 'the counterparty paid exactly ₡400');
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 0, 'no stale pending offer remains after acceptance');
});

test('trade (Stage 5): ₡375 is rejected through the real server/engine command path — it is no longer a valid trade-cash tier', () => {
  const h = harness(['Maya', 'Ravi']);
  start(h);
  const [proposer, counterparty] = ['p1', 'p2'];
  const { aTile } = giveEachADistrict(h, proposer, counterparty);
  advanceToActionsStep(h, proposer);

  proposeTrade(h, proposer, counterparty, { district: aTile, cash: 0 }, { district: null, cash: 375 });
  const rejected = h.rejections(proposer).at(-1);
  assert.ok(rejected, '₡375 must be rejected over the real command path, not silently accepted');
  assert.equal(rejected!.message.type, 'REJECTED');
  assert.equal(Object.keys(h.state()!.pendingTrades).length, 0, 'no pending trade was created for the rejected ₡375 offer');
});
