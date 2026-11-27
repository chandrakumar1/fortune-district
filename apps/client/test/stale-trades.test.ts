/**
 * S11: stale trade selections and offers. (1) An incoming offer the engine's ACCEPT re-check would now refuse is
 * marked expired by the display adapter, using the engine's own `validateTradeOffer` over public view data; the
 * panel shows it as expired with no Accept. (2) The propose form clears a chosen counterparty district that drops
 * out of the refreshed list, never sends it, and tells the player. The adapter is tested directly; the React
 * wiring is checked at source level (no DOM under node:test), like the other UI guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { applyCommand, createInitialState, projectForPlayer } from '../src/engine.ts';
import type { GameState, PlayerView, TradeOffer } from '../src/engine.ts';
import type { ClientPlayerView, Envelope } from '../src/protocol.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';

const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');

function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

function started(): GameState {
  const lobby = createInitialState({ matchId: 'm1', seed: 1, players: [{ id: 'p1', displayName: 'Maya' }, { id: 'p2', displayName: 'Ravi' }, { id: 'p3', displayName: 'Bot' }] });
  const r = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(r.ok);
  return r.ok ? r.state : lobby;
}

/** p2 offers `give` to p1 for `receive`; returns p1's (the recipient's) incoming offers as the panel sees them. */
function incomingFor(state: GameState, give: TradeOffer, receive: TradeOffer) {
  const withTrade: GameState = { ...state, pendingTrades: { p2: { id: 9, proposer: 'p2', counterparty: 'p1', give, receive, survivedProposerTurnEnd: false } } };
  const envelope: Envelope = { playerView: toClientView(projectForPlayer(withTrade, 'p1')), presence: { phase: 'playing', creator: 'p1', players: {} }, deadline: null };
  const snapshot: SessionSnapshot = { connectionState: 'connected', playerId: 'p1', envelope, lastRejected: null };
  return deriveSessionDisplay(snapshot).incomingTradeOffers!;
}

const districts = (s: GameState): number[] => s.board.filter((t) => t.kind === 'district').map((t) => t.index);

// --- incoming offers ------------------------------------------------------------

test('S11 offers: a still-valid offer carries no expiry — Accept stays available', () => {
  const s = started();
  const [a] = districts(s);
  const offers = incomingFor({ ...s, ownership: { [a!]: 'p2' } }, { districts: [a!], cash: 0 }, { districts: [], cash: 125 });
  assert.equal(offers.length, 1);
  assert.equal(offers[0]!.expiredReason, undefined);
});

test('S11 offers: the requested district is no longer the viewer\'s (traded on to a third player) → expired, with the engine\'s own reason', () => {
  const s = started();
  const [a] = districts(s);
  const offers = incomingFor({ ...s, ownership: { [a!]: 'p3' } }, { districts: [], cash: 125 }, { districts: [a!], cash: 0 });
  assert.equal(offers[0]!.expiredReason, 'The counterparty does not own that district.', 'exactly what ACCEPT_TRADE would be refused with');
});

test('S11 offers: the proposer no longer owns the district it offered, or it is now pledged → expired', () => {
  const s = started();
  const [a] = districts(s);
  assert.equal(incomingFor({ ...s, ownership: { [a!]: 'p3' } }, { districts: [a!], cash: 0 }, { districts: [], cash: 125 })[0]!.expiredReason, 'You can only offer districts you own.');
  assert.equal(incomingFor({ ...s, ownership: { [a!]: 'p2' }, pledged: { [a!]: true } }, { districts: [a!], cash: 0 }, { districts: [], cash: 125 })[0]!.expiredReason, 'A pledged district cannot be traded.');
});

test('S11 offers: cash that can no longer be paid on either side → expired', () => {
  const s = started();
  const [a] = districts(s);
  const broke = (id: string): GameState['players'] => s.players.map((p) => (p.id === id ? { ...p, cash: 100 } : p));
  assert.ok(incomingFor({ ...s, players: broke('p2'), ownership: { [a!]: 'p1' } }, { districts: [], cash: 125 }, { districts: [a!], cash: 0 })[0]!.expiredReason);
  assert.ok(incomingFor({ ...s, players: broke('p1'), ownership: { [a!]: 'p2' } }, { districts: [a!], cash: 0 }, { districts: [], cash: 125 })[0]!.expiredReason);
});

test('S11 offers (wiring): an expired offer renders without Accept — an "Expired" tag, the viewer-side reason, and Dismiss (CANCEL_TRADE)', () => {
  const card = app.match(/offer\.expiredReason !== undefined \? \(([\s\S]*?)\) : \(/);
  assert.ok(card, 'expired offers have their own branch');
  assert.ok(!card[1]!.includes('ACCEPT_TRADE'), 'no Accept on an expired offer');
  assert.ok(card[1]!.includes('Expired') && card[1]!.includes('{expiredDetail(offer)}'));
  assert.ok(card[1]!.includes("type: 'CANCEL_TRADE'") && card[1]!.includes('Dismiss'));
});

// --- the propose form -------------------------------------------------------------

test('S11 form (wiring): a counterparty district that drops out of the list is cleared, never sent, and the player is told', () => {
  // S26: the same guarantees in the card-based form (a chosen card is a TileIndex, or null for none).
  assert.match(app, /const receiveStillOffered = receiveDistrict !== null && theirDistricts\.includes\(receiveDistrict\);/);
  assert.match(app, /if \(receiveDistrict === null \|\| receiveStillOffered\) return;[\s\S]*?setLostDistrict\(\{[\s\S]*?setReceiveDistrict\(null\);/, 'cleared when it disappears');
  assert.match(app, /const canSubmit = [^;]*\(receiveDistrict === null \|\| receiveStillOffered\);/, 'a stale selection can never be submitted, even before the effect runs');
  assert.match(app, /no longer owns \$\{tileLabel\(lostDistrict\.tileIndex\)\}/, 'visible notice');
  assert.match(app, /setCounterparty\(id\);\s*setReceiveDistrict\(null\);\s*setLostDistrict\(null\);/, 'switching counterparty clears silently — no false "no longer owns" notice');
});
