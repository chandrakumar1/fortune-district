/**
 * S22 — trading is never blocked by pawn movement. The S10 landing gate holds LANDING OUTCOMES only (buy, decline,
 * develop, obligation, auction, income); proposing, accepting, declining and cancelling a trade stay available while a
 * pawn walks, subject to the S19 rules (not during an obligation or an auction). The rules are pure and tested
 * directly; the wiring is checked at source level (no React renderer under node:test).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { proposeAvailability, proposeControls } from '../src/adapters/tradeInsight.ts';

const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};
const avail = (over: Partial<Parameters<typeof proposeAvailability>[0]> = {}) => proposeAvailability({ gamePhase: 'turn', viewer: 'p1', obligationPayer: null, payerName: null, hasOutstandingOffer: false, ...over });

test('S22 rule: while a pawn is walking, Propose stays available whenever S19 allows it — the active player\'s own walk or anyone else\'s', () => {
  assert.deepEqual(proposeControls(avail(), 'turn', true), { canPropose: true, blockedReason: null }, 'mid-walk');
  assert.deepEqual(proposeControls(avail(), 'turn', false), { canPropose: true, blockedReason: null }, 'after landing — the same');
});

test('S22 rule: the S19 exclusions still apply mid-walk — no proposing during an obligation or an auction — but the reason that would reveal the landing waits for the pawn', () => {
  const owed = avail({ gamePhase: 'obligation', obligationPayer: 'p1', payerName: "Maya's" });
  assert.deepEqual(proposeControls(owed, 'obligation', true), { canPropose: false, blockedReason: null }, 'mid-walk: unavailable, landing not spoiled');
  assert.deepEqual(proposeControls(owed, 'obligation', false), { canPropose: false, blockedReason: 'You can trade once your payment is settled' }, 'after landing: the reason');
  const auction = avail({ gamePhase: 'auction' });
  assert.deepEqual(proposeControls(auction, 'auction', true), { canPropose: false, blockedReason: null });
  assert.deepEqual(proposeControls(auction, 'auction', false), { canPropose: false, blockedReason: 'You can trade once the auction closes' });
  // A reason unrelated to the landing shows straight away.
  assert.deepEqual(proposeControls(avail({ hasOutstandingOffer: true }), 'turn', true), { canPropose: false, blockedReason: 'One offer at a time — withdraw yours or wait for a reply' });
});

test('S22 wiring: Propose, the open trade form and the offer cards (accept / decline / cancel) are never behind the landing gate; landing outcomes still are', () => {
  const panel = fn('ActionPanel');
  assert.ok(!/const canPropose = [^\n]*landingPending/.test(panel) && !/canPropose = proposeState\.ok && !landingPending/.test(panel), 'canPropose does not wait for the pawn');
  assert.match(panel, /const showTradeForm = composing && canPropose;/, 'an open form stays open while a pawn walks');
  assert.ok(!panel.includes('{!landingPending && (\n      <div className="action-group">'), 'the action group is not held as a whole any more');
  assert.match(panel, /<div className="action-group">\s*\{!landingPending && descriptors\.length === 0/);
  assert.match(panel, /\{canPropose && !composing && \(\s*<button[^>]*propose-trade-button/, 'the Propose button is not wrapped in a landing check');
  const proposeAt = panel.indexOf('propose-trade-button');
  const lastHoldBefore = panel.lastIndexOf('{!landingPending && (', proposeAt);
  const groupAt = panel.indexOf('<div className="action-group">');
  assert.ok(lastHoldBefore < groupAt, 'no landing-gate block encloses the Propose button');
  assert.match(panel, /\{showTradeForm \? <TradesSummary display=\{display\} \/> : <TradesSection display=\{display\} onCommand=\{onCommand\} \/>\}/, 'offer cards: rendered unconditionally');
  assert.ok(!fn('TradesSection').includes('landingPending') && !fn('IncomingOfferCard').includes('landingPending'), 'accept / decline / cancel never consult the landing gate');
  for (const held of ['{!landingPending && contextTile && (', '{!landingPending && isObligated', '{!landingPending && inAuction && <AuctionLive', "{!landingPending && descriptors.filter((d) => d.command.type !== 'DEVELOP_DISTRICT')"]) assert.ok(panel.includes(held), `still held: ${held}`);
});
