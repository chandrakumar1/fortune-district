/** Cash-only purchase (docs/GAME_DESIGN_V0.2.md §25.2): no cap, no credit, unaffordable purchase rejected. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, legalCommands } from '../src/index.ts';
import { active, apply, eventsOf, moveBy, mustFail, patchPlayer, player, started } from './helpers.ts';
import type { GameState } from '../src/index.ts';

/** Land the active player on tile 1 (Haven, Living, entry, ₡125). */
function land(): GameState {
  return moveBy(started(), 0, 1).state;
}

test('purchase: buying an unowned district with sufficient cash succeeds, deducts price, sets ownership at level 0', () => {
  const s = land();
  const id = active(s);
  const r = apply(s, { type: 'BUY_DISTRICT', by: id, tileIndex: 1 });
  assert.equal(player(r.state, id).cash, 1500 - 125);
  assert.equal(r.state.ownership[1], id);
  assert.equal(r.state.development[1], 0);
  const bought = eventsOf(r.events, 'DISTRICT_PURCHASED')[0]!;
  assert.deepEqual({ player: bought.player, tileIndex: bought.tileIndex, price: bought.price }, { player: id, tileIndex: 1, price: 125 });
  assert.equal(r.state.phase.kind === 'turn' && r.state.phase.step.kind, 'actions');
});

test('purchase: declining opens an immediate auction for the district (§25.2/§25.8, Phase C10) rather than leaving it unowned outright', () => {
  const s = land();
  const id = active(s);
  const r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  assert.equal(r.state.ownership[1], undefined, 'still unowned — the auction has not resolved yet');
  assert.equal(eventsOf(r.events, 'DISTRICT_DECLINED').length, 1);
  assert.equal(r.state.phase.kind, 'auction');
  assert.equal(r.state.phase.kind === 'auction' && r.state.phase.tileIndex, 1);
  assert.equal(eventsOf(r.events, 'AUCTION_OPENED').length, 1, 'the decline immediately triggers an auction');
});

test('purchase: if the decline-triggered auction receives no bids, the district stays unowned and the SAME player resumes their turn at the action window', () => {
  const s = land();
  const id = active(s);
  let r = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 });
  const eligible = r.state.phase.kind === 'auction' ? r.state.phase.eligible : [];
  for (const bidder of eligible) {
    r = apply(r.state, { type: 'PASS_BID', by: bidder, tileIndex: 1 });
  }
  r = apply(r.state, { type: 'CLOSE_AUCTION', by: 'host', tileIndex: 1 }); // S18b: the host closes the auction
  assert.equal(r.state.ownership[1], undefined);
  assert.equal(r.state.phase.kind === 'turn' && r.state.phase.activePlayer, id, 'the declining player, not someone else, resumes');
  assert.equal(r.state.phase.kind === 'turn' && r.state.phase.step.kind, 'actions');
});

test('purchase: rejected when unaffordable — cash is unchanged, ownership is unchanged, and BUY_DISTRICT is not legal', () => {
  const s = land();
  const id = active(s);
  const poor = patchPlayer(s, id, { cash: 100 }); // Haven (tile 1) costs 125
  assert.equal(mustFail(applyCommand(poor, { type: 'BUY_DISTRICT', by: id, tileIndex: 1 })), 'INSUFFICIENT_FUNDS');
  assert.equal(player(poor, id).cash, 100, 'cash is unchanged on rejection');
  assert.equal(poor.ownership[1], undefined, 'ownership is unchanged on rejection');
  assert.deepEqual(legalCommands(poor, id), [{ type: 'DECLINE_DISTRICT', by: id, tileIndex: 1 }]);
});
