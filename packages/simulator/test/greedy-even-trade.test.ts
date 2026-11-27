/**
 * S13b — GreedyBot also accepts a roughly-equal trade (within EVEN_TRADE_TOLERANCE of what it gives) when it does
 * not worsen its own position, so an even swap that completes the PROPOSER's network is no longer always declined.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOARD, createInitialState, districtsOf } from '../src/engine-v2.ts';
import type { DevelopmentLevel, GameState, PlayerId, TileIndex } from '../src/engine-v2.ts';
import { EVEN_TRADE_TOLERANCE, GreedyBot, worsensOwnPosition } from '../src/bots-v2.ts';
import type { BotView, TradeResponseContext } from '../src/bots-v2.ts';
import { valueOf } from '../src/runner-v2.ts';

const ME: PlayerId = 'p1';
const THEM: PlayerId = 'p2';

function viewWith(ownership: Record<number, PlayerId>, development: Record<number, DevelopmentLevel> = {}): BotView {
  const s = createInitialState({ matchId: 'm', seed: 1, players: [{ id: ME, displayName: 'A' }, { id: THEM, displayName: 'B' }] });
  const { rng: _r, config, ...rest } = { ...s, ownership, development: { ...s.development, ...development } } as GameState;
  void _r;
  const { seed: _s, ...safe } = config;
  void _s;
  return { viewer: ME, state: { ...rest, config: safe } as BotView['state'] };
}

/** The responder (ME) gives `give` and receives `receive`; values from runner-v2's own valueOf. */
function ctx(view: BotView, give: readonly TileIndex[], receive: readonly TileIndex[], giveCash = 0, receiveCash = 0): TradeResponseContext {
  const state = view.state as unknown as GameState;
  const g = { districts: give, cash: giveCash };
  const r = { districts: receive, cash: receiveCash };
  return { proposer: THEM, give: g, receive: r, completesNetwork: false, givingValue: valueOf(state, g), receivingValue: valueOf(state, r) };
}

const priceOf = (i: TileIndex): number => (BOARD[i]!.kind === 'district' ? (BOARD[i] as { price: number }).price : 0);
/** Two districts in different networks with the same list price. */
function samePricePair(): [TileIndex, TileIndex] {
  const ds = BOARD.filter((t) => t.kind === 'district');
  for (const a of ds) for (const b of ds) if (a.kind === 'district' && b.kind === 'district' && a.network !== b.network && a.price === b.price) return [a.index, b.index];
  throw new Error('no pair');
}

test('S13b: the tolerance is 10% of the value given', () => {
  assert.equal(EVEN_TRADE_TOLERANCE, 0.1);
});

test('S13b: an even like-for-like swap is accepted when it does not worsen the bot (the swap that completes the PROPOSER\'s network)', () => {
  const [mine, theirs] = samePricePair();
  const view = viewWith({ [mine]: ME, [theirs]: THEM });
  const c = ctx(view, [mine], [theirs]);
  assert.equal(c.givingValue, c.receivingValue);
  assert.equal(new GreedyBot(ME).respondToTrade(view, c), true);
});

test('S13b: within tolerance (paying ₡400 cash for a ₡375 district is 6% short) → accepted', () => {
  const premium = BOARD.find((t) => t.kind === 'district' && t.price === 375)!.index;
  const view = viewWith({ [premium]: THEM });
  // ME gives ₡400 cash, receives a ₡375 district: 25 short of 400 = 6.25% ≤ 10%.
  assert.equal(new GreedyBot(ME).respondToTrade(view, ctx(view, [], [premium], 400, 0)), true);
});

test('S13b: outside tolerance (giving a ₡375 district for a ₡250 one) → still declined', () => {
  const big = BOARD.find((t) => t.kind === 'district' && t.price === 375)!.index;
  const small = BOARD.find((t) => t.kind === 'district' && t.price === 250)!.index;
  const view = viewWith({ [big]: ME, [small]: THEM });
  const c = ctx(view, [big], [small]);
  assert.ok(c.givingValue - c.receivingValue > EVEN_TRADE_TOLERANCE * c.givingValue);
  assert.equal(new GreedyBot(ME).respondToTrade(view, c), false);
});

test('S13b: an even swap that would break the bot\'s own pair or completed network is declined', () => {
  const [mine, theirs] = samePricePair();
  const network = (BOARD[mine] as { network: Parameters<typeof districtsOf>[0] }).network;
  const sibling = districtsOf(network).find((i) => i !== mine)!;
  const pair = viewWith({ [mine]: ME, [sibling]: ME, [theirs]: THEM });
  assert.equal(worsensOwnPosition(pair, ctx(pair, [mine], [theirs])), true, 'gives away one of a pair');
  assert.equal(new GreedyBot(ME).respondToTrade(pair, ctx(pair, [mine], [theirs])), false);
  const full = viewWith({ ...Object.fromEntries(districtsOf(network).map((i) => [i, ME])), [theirs]: THEM });
  assert.equal(new GreedyBot(ME).respondToTrade(full, ctx(full, [mine], [theirs])), false, 'never breaks a completed network');
});

test('S13b: an even swap that hands over more development than it receives is declined', () => {
  const [mine, theirs] = samePricePair();
  const view = viewWith({ [mine]: ME, [theirs]: THEM }, { [mine]: 2 });
  assert.equal(priceOf(mine), priceOf(theirs));
  assert.equal(new GreedyBot(ME).respondToTrade(view, ctx(view, [mine], [theirs])), false);
  const evenDev = viewWith({ [mine]: ME, [theirs]: THEM }, { [mine]: 1, [theirs]: 1 });
  assert.equal(new GreedyBot(ME).respondToTrade(evenDev, ctx(evenDev, [mine], [theirs])), true, 'equal development is fine');
});

test('S13b: unchanged — a network-completing trade or a strict value gain is still accepted even if it would otherwise "worsen"', () => {
  const [mine, theirs] = samePricePair();
  const view = viewWith({ [mine]: ME, [theirs]: THEM }, { [mine]: 3 });
  assert.equal(new GreedyBot(ME).respondToTrade(view, { ...ctx(view, [mine], [theirs]), completesNetwork: true }), true);
  assert.equal(new GreedyBot(ME).respondToTrade(view, ctx(view, [mine], [theirs], 0, 125)), true, 'strictly more value');
});
