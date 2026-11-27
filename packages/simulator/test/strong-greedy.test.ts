/**
 * S14 — StrongGreedyBot ('strong-greedy'): proposes to whoever holds the district it wants (not by seat order),
 * never repeats an offer that counterparty declined, keeps a liquidity floor, values a district by what it
 * completes, and bids up to a computed worth. GreedyBot ('greedy') is unchanged — the baseline.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, districtsOf, projectForPlayer, validateTradeOffer } from '../src/engine-v2.ts';
import type { Command, GameState, PlayerId, TileIndex } from '../src/engine-v2.ts';
import { GreedyBot, StrongGreedyBot, createBot } from '../src/bots-v2.ts';
import type { BotView } from '../src/bots-v2.ts';
import { runBatch } from '../src/batch-v2.ts';
import { generateTradeCandidates } from '../src/runner-v2.ts';
import { LIQUIDITY_FLOOR_MAX, LIQUIDITY_FLOOR_MIN, acquisitionWorth, declinedOffers, liquidityFloor, offerKey } from '../src/strategy-v2.ts';

function started(): GameState {
  const lobby = createInitialState({ matchId: 'm', seed: 5, players: ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, displayName: id })) });
  const r = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(r.ok);
  return r.ok ? r.state : lobby;
}
const view = (s: GameState, me: PlayerId): BotView => projectForPlayer(s, me) as unknown as BotView;
const [L0, L1, L2] = districtsOf('Living') as [TileIndex, TileIndex, TileIndex];
const [T0, T1] = districtsOf('Transit') as [TileIndex, TileIndex, TileIndex];
const [C0] = districtsOf('Culture') as [TileIndex, TileIndex, TileIndex];
const withCash = (s: GameState, id: PlayerId, cash: number): GameState => ({ ...s, players: s.players.map((p) => (p.id === id ? { ...p, cash } : p)) });
const actionsFor = (s: GameState, id: PlayerId): GameState => ({ ...s, phase: { kind: 'turn', activePlayer: id, step: { kind: 'actions', developmentsThisTurn: 0 } } });
/** The seat order after START (seeded shuffle) — the "first other player" the old fallback always picked. */
const othersInSeatOrder = (s: GameState, me: PlayerId): PlayerId[] => s.players.map((p) => p.id).filter((id) => id !== me);

test('S14 kinds: "strong-greedy" is StrongGreedyBot; "greedy" stays the unchanged GreedyBot baseline', () => {
  assert.ok(createBot('strong-greedy', 'p1', 1) instanceof StrongGreedyBot);
  const baseline = createBot('greedy', 'p1', 1);
  assert.ok(baseline instanceof GreedyBot && !(baseline instanceof StrongGreedyBot));
});

test('S14 targeting: proposes to the OWNER of the district that completes its network — even when that owner is the last seat', () => {
  let s = started();
  const me = s.players[0]!.id;
  const [first, , last] = othersInSeatOrder(s, me) as [PlayerId, PlayerId, PlayerId];
  // S14c: the first seat holds only an unrelated district — no network motive of its own (with a Transit piece it
  // would, under network-progress valuation, pay well for the bot's Transit district, a legitimately better trade).
  s = actionsFor({ ...s, ownership: { [L0]: me, [L1]: me, [T0]: me, [L2]: last, [C0]: first } }, me);
  const candidates = generateTradeCandidates(s, me, { cashSweeteners: true });
  const chosen = new StrongGreedyBot(me).proposeTrade(view(s, me), { candidates })!;
  assert.ok(chosen);
  assert.equal(chosen.counterparty, last, `not the first seat (${first})`);
  assert.deepEqual(chosen.receive.districts, [L2], 'asks for the Living district that completes the network');
});

test('S14 targeting: across real matches, proposals spread over all opponents instead of piling onto the first seat', () => {
  const recs = runBatch({ matches: 40, players: 4, bots: ['strong-greedy', 'strong-greedy', 'strong-greedy', 'strong-greedy'], seed: 4242 });
  const byPosition = [0, 0, 0];
  for (const r of recs) {
    const order = r.finalState.players.map((p) => p.id);
    for (const e of r.finalState.eventLog) if (e.type === 'TRADE_PROPOSED') byPosition[order.filter((id) => id !== e.proposer).indexOf(e.counterparty)]!++;
  }
  const total = byPosition.reduce((a, b) => a + b, 0);
  assert.ok(total > 100, `proposals made (${total})`);
  for (const n of byPosition) assert.ok(n / total > 0.2 && n / total < 0.5, `each opponent position gets a fair share: ${byPosition.join('/')}`);
});

test('S14 no repeats: an offer its counterparty declined is never proposed again; a withdrawn one is not a decline', () => {
  let s = started();
  const me = s.players[0]!.id;
  const last = othersInSeatOrder(s, me)[2]!;
  s = actionsFor({ ...s, ownership: { [L0]: me, [L1]: me, [T0]: me, [L2]: last } }, me);
  const candidates = generateTradeCandidates(s, me, { cashSweeteners: true });
  const bot = new StrongGreedyBot(me);
  const first = bot.proposeTrade(view(s, me), { candidates })!;
  const seq = s.nextSeq;
  const declinedLog = [
    ...s.eventLog,
    { seq, type: 'TRADE_PROPOSED', tradeId: seq, proposer: me, counterparty: first.counterparty, give: first.give, receive: first.receive },
    { seq: seq + 1, type: 'TRADE_CANCELLED', tradeId: seq, cancelledBy: first.counterparty },
  ] as GameState['eventLog'];
  const afterDecline: GameState = { ...s, eventLog: declinedLog };
  assert.ok(declinedOffers(afterDecline, me).has(offerKey(first.counterparty, first.give, first.receive)));
  const second = bot.proposeTrade(view(afterDecline, me), { candidates });
  assert.ok(second === null || offerKey(second.counterparty, second.give, second.receive) !== offerKey(first.counterparty, first.give, first.receive), 'never the declined offer again');

  const withdrawn: GameState = { ...s, eventLog: [...declinedLog.slice(0, -1), { seq: seq + 1, type: 'TRADE_CANCELLED', tradeId: seq, cancelledBy: me }] as GameState['eventLog'] };
  assert.equal(declinedOffers(withdrawn, me).size, 0, 'withdrawing your own offer is not a decline');
});

test('S14 liquidity floor: 4× the biggest rent an opponent can charge, clamped to its bounds', () => {
  const s = started();
  const me = s.players[0]!.id;
  assert.equal(liquidityFloor(s, me), LIQUIDITY_FLOOR_MIN, 'no opponent districts yet → the minimum');
  const rich: GameState = { ...s, ownership: { [L0]: 'p2', [L1]: 'p2', [L2]: 'p2' }, development: { ...s.development, [L0]: 3, [L1]: 3, [L2]: 3 } };
  assert.equal(liquidityFloor(rich, me === 'p2' ? 'p1' : me), LIQUIDITY_FLOOR_MAX, 'a developed complete network → capped');
});

test('S14 buying: declines a purchase that would leave cash under the floor — unless it completes a network (then half the floor is enough)', () => {
  let s = started();
  const me = s.players[0]!.id;
  const tile = s.board[L2]!;
  assert.ok(tile.kind === 'district');
  const buyStep = (state: GameState): GameState => ({ ...state, phase: { kind: 'turn', activePlayer: me, step: { kind: 'buy_or_decline', tileIndex: L2 } } });
  const legal: Command[] = [{ type: 'BUY_DISTRICT', by: me, tileIndex: L2 }, { type: 'DECLINE_DISTRICT', by: me, tileIndex: L2 }];
  const floor = liquidityFloor(s, me);
  s = withCash(buyStep(s), me, tile.price + floor - 1);
  assert.equal(new StrongGreedyBot(me).decide(view(s, me), legal)!.type, 'DECLINE_DISTRICT', 'would dip under the floor');
  assert.equal(new GreedyBot(me).decide(view(s, me), legal)!.type, 'BUY_DISTRICT', 'the baseline buys anyway');
  const completing: GameState = { ...s, ownership: { [L0]: me, [L1]: me } };
  assert.equal(new StrongGreedyBot(me).decide(view(completing, me), legal)!.type, 'BUY_DISTRICT', 'completes Living: half the floor is enough');
});

test('S14 auctions: bids up to a computed worth — above list price for a network-completing district — and never below the floor', () => {
  const s = started();
  const me = s.players[0]!.id;
  const tile = s.board[L2]!;
  assert.ok(tile.kind === 'district');
  const minimumBid = tile.price / 2;
  const completing: GameState = { ...s, ownership: { [L0]: me, [L1]: me } };
  const worth = acquisitionWorth(completing, me, L2);
  assert.ok(worth > tile.price, `completing Living is worth more than its list price (${worth} > ${tile.price})`);
  // S18b ascending: with the high bid already AT list price, the strong bot still raises (worth > list); the
  // baseline (willing only up to list price) drops out.
  const atList = { tileIndex: L2, minimumBid: tile.price + 1, cash: 1500, currentHigh: tile.price };
  const bid = new StrongGreedyBot(me).bid(view(completing, me), atList)!;
  assert.ok(Number.isInteger(bid) && bid > tile.price, `raises above list price: ${bid}`);
  assert.equal(new GreedyBot(me).bid(view(completing, me), atList), null, 'the baseline never goes above list price');
  const poor = new StrongGreedyBot(me).bid(view(s, me), { tileIndex: L2, minimumBid, cash: liquidityFloor(s, me) + minimumBid - 1 });
  assert.equal(poor, null, 'passes rather than bid into the floor');
});

test('S14 developing: develops only when cash stays at or above the floor', () => {
  let s = started();
  const me = s.players[0]!.id;
  s = actionsFor({ ...s, ownership: { [L0]: me } }, me);
  const legal: Command[] = [{ type: 'DEVELOP_DISTRICT', by: me, tileIndex: L0 }, { type: 'END_TURN', by: me }];
  const floor = liquidityFloor(s, me);
  assert.equal(new StrongGreedyBot(me).decide(view(withCash(s, me, floor + 90), me), legal)!.type, 'DEVELOP_DISTRICT');
  assert.equal(new StrongGreedyBot(me).decide(view(withCash(s, me, floor + 89), me), legal)!.type, 'END_TURN');
});

test('S14 generator: district-plus-cash swaps are opt-in — the default list is unchanged; with the option every extra candidate is engine-valid', () => {
  let s = started();
  const me = s.players[0]!.id;
  s = { ...s, ownership: { [L0]: me, [L1]: me, [L2]: 'p4', [C0]: 'p2' } };
  const plain = generateTradeCandidates(s, me);
  assert.ok(plain.every((c) => !(c.give.districts.length && c.give.cash) && !(c.receive.districts.length && c.receive.cash)), 'no mixed sides by default');
  const sweet = generateTradeCandidates(s, me, { cashSweeteners: true });
  const mixed = sweet.filter((c) => (c.give.districts.length && c.give.cash) || (c.receive.districts.length && c.receive.cash));
  assert.ok(mixed.length > 0);
  for (const c of mixed) assert.equal(validateTradeOffer(s, me, c.counterparty, c.give, c.receive), null);
});

test('S14 determinism: a strong-greedy batch is reproducible from its seed', () => {
  const opts = { matches: 3, players: 4, bots: ['strong-greedy', 'greedy', 'strong-greedy', 'greedy'] as const, seed: 77 };
  assert.deepEqual(runBatch(opts).map((r) => r.finalHash), runBatch(opts).map((r) => r.finalHash));
});

test('S14b: the liquidity floor cap is a constructor option (default LIQUIDITY_FLOOR_MAX) — a lower cap lets the bot develop with less cash in hand', () => {
  let s = started();
  const me = s.players[0]!.id;
  s = actionsFor({ ...s, ownership: { [L0]: me, [L1]: 'p2', [L2]: 'p2' }, development: { ...s.development, [L1]: 3, [L2]: 3 } }, me);
  assert.equal(liquidityFloor(s, me), LIQUIDITY_FLOOR_MAX);
  assert.equal(liquidityFloor(s, me, 250), 250);
  const legal: Command[] = [{ type: 'DEVELOP_DISTRICT', by: me, tileIndex: L0 }, { type: 'END_TURN', by: me }];
  const cash = 250 + 90;
  assert.equal(new StrongGreedyBot(me).decide(view(withCash(s, me, cash), me), legal)!.type, 'END_TURN', 'default cap ₡450: keeps the cash');
  assert.equal(new StrongGreedyBot(me, { liquidityFloorMax: 250 }).decide(view(withCash(s, me, cash), me), legal)!.type, 'DEVELOP_DISTRICT', 'cap ₡250: develops');
});
