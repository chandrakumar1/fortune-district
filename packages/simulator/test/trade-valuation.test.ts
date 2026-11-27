/**
 * S14c — trade valuation. (A) The accept rule prices a district at list price + development invested + income value,
 * plus the change in network standing, so no bot hands over development for list-price cash. (B) Holding 2 of 3 of a
 * network has real value (NETWORK_PROGRESS_SHARE × completionPremium), so acquiring the third is attractive and giving
 * one away is costly.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, districtsOf, incomeFor, passiveYieldFor, projectForPlayer } from '../src/engine-v2.ts';
import type { GameState, PlayerId, TileIndex } from '../src/engine-v2.ts';
import { GreedyBot } from '../src/bots-v2.ts';
import type { BotView, TradeResponseContext } from '../src/bots-v2.ts';
import {
  NETWORK_PROGRESS_SHARE,
  acceptsTrade,
  completionPremium,
  districtTradeValue,
  expectedFinalWorth,
  landingChance,
  networkProgressValue,
  networkStandingValue,
  remainingRounds,
} from '../src/strategy-v2.ts';

function started(): GameState {
  const lobby = createInitialState({ matchId: 'm', seed: 5, players: ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, displayName: id })) });
  const r = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(r.ok);
  return r.ok ? r.state : lobby;
}
const [L0, L1, L2] = districtsOf('Living') as [TileIndex, TileIndex, TileIndex];
const [T0] = districtsOf('Transit') as [TileIndex, TileIndex, TileIndex];
const [C0] = districtsOf('Culture') as [TileIndex, TileIndex, TileIndex];
const view = (s: GameState, me: PlayerId): BotView => projectForPlayer(s, me) as unknown as BotView;
const price = (s: GameState, i: TileIndex): number => (s.board[i] as { price: number }).price;
const offer = (districts: TileIndex[] = [], cash = 0) => ({ districts, cash });

// --- (A) the accept rule -----------------------------------------------------------------------------------------

test('S14c (A): a district\'s trade value is list price + development invested + income value', () => {
  const s0 = started();
  const s: GameState = { ...s0, ownership: { [L2]: 'p2' }, development: { ...s0.development, [L2]: 3 }, developmentSpend: { ...s0.developmentSpend, [L2]: 565 } };
  const expected = price(s, L2) + 565 + incomeFor(s, L2) * landingChance(s) * remainingRounds(s);
  assert.equal(districtTradeValue(s, L2), expected);
  assert.equal(districtTradeValue({ ...s, pledged: { ...s.pledged, [L2]: true } }, L2), price(s, L2) + 565, 'a pledged district earns nothing');
});

test('S14c (A): the S14b exploit is closed — a bot no longer sells a fully developed district for ₡400', () => {
  const s0 = started();
  const s: GameState = { ...s0, ownership: { [L2]: 'p2' }, development: { ...s0.development, [L2]: 3 }, developmentSpend: { ...s0.developmentSpend, [L2]: 565 } };
  // p2 (responder) gives its L3 Premium district and receives ₡400: list-price-wise "strictly more" (400 > 375).
  const ctx: TradeResponseContext = { proposer: 'p1', give: offer([L2]), receive: offer([], 400), completesNetwork: false, givingValue: 375, receivingValue: 400 };
  assert.equal(new GreedyBot('p2').respondToTrade(view(s, 'p2'), ctx), false);
  // The same district undeveloped is still sold for ₡400 when that covers its value.
  const bare: GameState = { ...s, development: { ...s.development, [L2]: 0 }, developmentSpend: { ...s.developmentSpend, [L2]: 0 } };
  assert.equal(new GreedyBot('p2').respondToTrade(view(bare, 'p2'), ctx), districtTradeValue(bare, L2) * 0.9 <= 400);
});

test('S14c (A): a trade that breaks the responder\'s completed network is charged the full premium it loses', () => {
  const s0 = started();
  const s: GameState = { ...s0, ownership: { [L0]: 'p2', [L1]: 'p2', [L2]: 'p2', [C0]: 'p1' } };
  assert.ok(networkStandingValue(s, 'p2') > 0);
  // p2 would give one Living piece for a same-or-better district — still declined: it loses the completed network.
  assert.equal(acceptsTrade(s, 'p2', offer([L0]), offer([C0])), false);
});

test('S14c (A): kept from S13b — completing your own network is accepted; a fair like-for-like swap is accepted', () => {
  const s0 = started();
  const completing: GameState = { ...s0, ownership: { [L0]: 'p2', [L1]: 'p2', [L2]: 'p1', [C0]: 'p2' } };
  assert.equal(acceptsTrade(completing, 'p2', offer([C0]), offer([L2])), true);
  const fair: GameState = { ...s0, ownership: { [L0]: 'p2', [T0]: 'p1' } };
  assert.equal(price(fair, L0), price(fair, T0), 'precondition: the first district of each network is the same tier');
  assert.equal(acceptsTrade(fair, 'p2', offer([L0]), offer([T0])), true);
});

// --- (B) network progress ---------------------------------------------------------------------------------------

test('S14c (B): completionPremium = rounds left × (passive yield + landing chance × a fifth of the complete-network income)', () => {
  const s = started();
  const complete: GameState = { ...s, ownership: { [L0]: 'p1', [L1]: 'p1', [L2]: 'p1' } };
  const bonus = districtsOf('Living').reduce((sum, d) => sum + incomeFor(complete, d), 0) / 5;
  assert.equal(completionPremium(s, 'p1', 'Living'), remainingRounds(s) * (passiveYieldFor('Living') + landingChance(s) * bonus));
});

test('S14c (B): holding 2 of 3 is worth NETWORK_PROGRESS_SHARE of the premium; two unrelated districts are worth nothing extra', () => {
  const s = started();
  const pair: GameState = { ...s, ownership: { [L0]: 'p1', [L1]: 'p1' } };
  assert.equal(NETWORK_PROGRESS_SHARE, 0.5);
  assert.equal(networkProgressValue(pair, 'p1'), 0.5 * completionPremium(pair, 'p1', 'Living'));
  const unrelated: GameState = { ...s, ownership: { [L0]: 'p1', [T0]: 'p1' } };
  assert.equal(networkProgressValue(unrelated, 'p1'), 0);
  const blocked: GameState = { ...pair, pledged: { ...pair.pledged, [L2]: true }, ownership: { ...pair.ownership, [L2]: 'p2' } };
  assert.equal(networkProgressValue(blocked, 'p1'), 0, 'no credit while the missing piece is pledged');
});

test('S14c (B): so the second piece is worth more than an unrelated district of the same price, and the third more still', () => {
  const s = started();
  const one: GameState = { ...s, ownership: { [L0]: 'p1' } };
  const gain = (st: GameState, d: TileIndex) => expectedFinalWorth({ ...st, ownership: { ...st.ownership, [d]: 'p1' } }, 'p1') - expectedFinalWorth(st, 'p1');
  const secondLiving = gain(one, L1);
  const samePriceElsewhere = districtsOf('Transit').concat(districtsOf('Culture')).find((d) => price(s, d) === price(s, L1))!;
  assert.ok(secondLiving > gain(one, samePriceElsewhere), `2nd Living (${secondLiving.toFixed(0)}) > unrelated same-price district (${gain(one, samePriceElsewhere).toFixed(0)})`);
  const two: GameState = { ...s, ownership: { [L0]: 'p1', [L1]: 'p1' } };
  assert.ok(gain(two, L2) > price(s, L2), 'the third piece is worth more than its list price');
});
