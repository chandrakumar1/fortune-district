/**
 * S16 — bots negotiate instead of giving up: a bot never replaces its own pending offer, never sends the same offer
 * twice in a match, and after a player passes on a district may return with strictly better terms for them, at most
 * MAX_ESCALATIONS times. Human counterparties are predicted with a stricter, visible-value threshold.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, districtsOf, projectForPlayer } from '../src/engine-v2.ts';
import type { GameEvent, GameState, PlayerId, TileIndex, TradeOffer } from '../src/engine-v2.ts';
import { StrongGreedyBot } from '../src/bots-v2.ts';
import type { BotView, TradeCandidate } from '../src/bots-v2.ts';
import { runMatch, playersFor } from '../src/runner-v2.ts';
import { HUMAN_PREMIUM, MAX_ESCALATIONS, acceptsTradeAsHuman, offerGroupKey, offerKey, proposalHistory, termsForCounterparty } from '../src/strategy-v2.ts';

function started(): GameState {
  const lobby = createInitialState({ matchId: 'm', seed: 5, players: ['p1', 'p2', 'p3', 'p4'].map((id) => ({ id, displayName: id })) });
  const r = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(r.ok);
  return r.ok ? r.state : lobby;
}
const [L0, L1, L2] = districtsOf('Living') as [TileIndex, TileIndex, TileIndex];
const [T0] = districtsOf('Transit') as [TileIndex, TileIndex, TileIndex];
const [C0] = districtsOf('Culture') as [TileIndex, TileIndex, TileIndex];
const offer = (districts: TileIndex[] = [], cash = 0): TradeOffer => ({ districts, cash });
const view = (s: GameState, me: PlayerId): BotView => projectForPlayer(s, me) as unknown as BotView;

/** p1 holds 2 Living + a Transit; p2 holds the third Living. Bot p1 on its action step. */
function scene(): GameState {
  const s = started();
  return { ...s, ownership: { [L0]: 'p1', [L1]: 'p1', [T0]: 'p1', [L2]: 'p2', [C0]: 'p3' }, players: s.players.map((p) => ({ ...p, cash: 1500 })), phase: { kind: 'turn', activePlayer: 'p1', step: { kind: 'actions', developmentsThisTurn: 0 } } };
}
/** Append events to a state's log with fresh seqs. */
function withEvents(s: GameState, events: readonly Record<string, unknown>[]): GameState {
  let seq = s.nextSeq;
  return { ...s, eventLog: [...s.eventLog, ...events.map((e) => ({ seq: seq++, ...e }) as unknown as GameEvent)], nextSeq: seq };
}
const proposed = (id: number, c: Pick<TradeCandidate, 'counterparty' | 'give' | 'receive'>) => ({ type: 'TRADE_PROPOSED', tradeId: id, proposer: 'p1', counterparty: c.counterparty, give: c.give, receive: c.receive });
const declined = (id: number, by: PlayerId) => ({ type: 'TRADE_CANCELLED', tradeId: id, cancelledBy: by });
const cand = (give: TradeOffer, receive: TradeOffer, counterparty: PlayerId = 'p2'): TradeCandidate => ({ counterparty, give, receive, completesNetwork: false });

// --- history ------------------------------------------------------------------------------------------------------

test('S16 history: every sent offer is remembered; an unanswered one is pending until the proposer\'s second turn end', () => {
  const c = cand(offer([T0], 125), offer([L2]));
  let s = withEvents(scene(), [proposed(9001, c)]);
  assert.equal(proposalHistory(s, 'p1').pending, true);
  assert.ok(proposalHistory(s, 'p1').sent.has(offerKey('p2', c.give, c.receive)));
  s = withEvents(s, [{ type: 'TURN_ENDED', player: 'p1' }]);
  assert.equal(proposalHistory(s, 'p1').pending, true, 'survives the proposing turn');
  s = withEvents(s, [{ type: 'TURN_ENDED', player: 'p1' }]);
  assert.equal(proposalHistory(s, 'p1').pending, false, 'expired at the second turn end — exactly when the engine drops it');
  assert.deepEqual(proposalHistory(s, 'p1').groups.get(offerGroupKey('p2', c.give, c.receive))?.count, 1, 'an expired offer counts toward the cap');
});

test('S16 history: an accepted offer is remembered (never re-sent identically) but does not count toward the escalation cap', () => {
  const c = cand(offer([T0], 125), offer([L2]));
  const s = withEvents(scene(), [proposed(9001, c), { type: 'TRADE_RESOLVED', tradeId: 9001, proposer: 'p1', counterparty: 'p2', give: c.give, receive: c.receive }]);
  const h = proposalHistory(s, 'p1');
  assert.ok(h.sent.has(offerKey('p2', c.give, c.receive)));
  assert.equal(h.groups.size, 0);
  assert.equal(h.pending, false);
});

// --- the bot's choices ------------------------------------------------------------------------------------------------

test('S16: a bot never replaces its own offer while it is still waiting for an answer', () => {
  const s = withEvents(scene(), [proposed(9001, cand(offer([T0], 125), offer([L2])))]);
  const anything = [cand(offer([T0], 250), offer([L2])), cand(offer([T0]), offer([C0]), 'p3')];
  assert.equal(new StrongGreedyBot('p1').proposeTrade(view(s, 'p1'), { candidates: anything }), null);
});

test('S16: after a decline, only STRICTLY better terms for that player for that district — never the same or worse', () => {
  const first = cand(offer([T0], 125), offer([L2]));
  const s = withEvents(scene(), [proposed(9001, first), declined(9001, 'p2')]);
  const bot = new StrongGreedyBot('p1');
  const same = cand(offer([T0], 125), offer([L2]));
  const worse = cand(offer([T0]), offer([L2]));
  const better = cand(offer([T0], 250), offer([L2]));
  assert.ok(termsForCounterparty(s, better.give, better.receive) > termsForCounterparty(s, first.give, first.receive));
  assert.equal(bot.proposeTrade(view(s, 'p1'), { candidates: [same, worse] }), null, 'identical and worse terms are never sent');
  assert.equal(bot.proposeTrade(view(s, 'p1'), { candidates: [same, worse, better] }), better, 'a strictly better follow-up is');
});

test(`S16: the escalation cap — at most ${MAX_ESCALATIONS} follow-ups per player per district per match (3 offers in all)`, () => {
  assert.equal(MAX_ESCALATIONS, 2);
  const tiers = [125, 250, 400];
  let s = scene();
  tiers.forEach((cash, i) => {
    s = withEvents(s, [proposed(9001 + i, cand(offer([T0], cash), offer([L2]))), declined(9001 + i, 'p2')]);
  });
  const evenBetter = cand(offer([T0], 400), offer([L2], 0));
  const viaOtherDistrict = cand(offer([C0], 400), offer([L2]));
  assert.equal(proposalHistory(s, 'p1').groups.get(offerGroupKey('p2', evenBetter.give, evenBetter.receive))?.count, 3);
  assert.equal(new StrongGreedyBot('p1').proposeTrade(view(s, 'p1'), { candidates: [evenBetter, viaOtherDistrict] }), null, 'no fourth offer for that district to that player');
});

test('S16: after a pass, the bot comes back to that player with a strictly better offer — negotiate, don\'t abandon', () => {
  const first = cand(offer([T0], 125), offer([L2]));
  const s = withEvents(scene(), [proposed(9001, first), declined(9001, 'p2')]);
  const followUp = cand(offer([T0], 250), offer([L2]));
  const chosen = new StrongGreedyBot('p1').proposeTrade(view(s, 'p1'), { candidates: [followUp] });
  assert.equal(chosen, followUp);
});

// --- the human threshold ------------------------------------------------------------------------------------------------

test(`S16 human threshold: a human wants at least ${HUMAN_PREMIUM * 100}% more visible value (price + development + cash) than they give`, () => {
  const s = scene();
  const price = (i: TileIndex) => (s.board[i] as { price: number }).price;
  assert.equal(HUMAN_PREMIUM, 0.2);
  // p2 (human) gives L2 and receives cash: needs ≥ 1.2 × price.
  const need = price(L2) * 1.2;
  for (const cash of [125, 250, 400]) assert.equal(acceptsTradeAsHuman(s, 'p2', offer([L2]), offer([], cash)), cash >= need, `₡${cash} for a ₡${price(L2)} district`);
  // Development counts — it's visible.
  const developed: GameState = { ...s, developmentSpend: { ...s.developmentSpend, [L2]: 265 } };
  assert.equal(acceptsTradeAsHuman(developed, 'p2', offer([L2]), offer([], 400)), false);
});

test('S16 human threshold: completing their own network is fine at roughly even value; breaking a pair never is', () => {
  const s0 = started();
  const s: GameState = { ...s0, ownership: { [L0]: 'p2', [L1]: 'p2', [L2]: 'p1', [T0]: 'p2', [C0]: 'p2' } };
  assert.equal(acceptsTradeAsHuman(s, 'p2', offer([T0]), offer([L2])), true, 'gets the third Living for a same-or-near value district');
  assert.equal(acceptsTradeAsHuman(s, 'p2', offer([L0]), offer([], 400)), false, 'never gives away a piece of a pair');
});

// --- whole matches ------------------------------------------------------------------------------------------------------

test('S16 invariant: across real matches no bot ever sends the same offer twice, and never more than 3 to one player for one district (unaccepted)', () => {
  const players = playersFor(4);
  for (let i = 0; i < 25; i++) {
    const r = runMatch({ seed: 700 + i, players, bots: Object.fromEntries(players.map((p) => [p.id, new StrongGreedyBot(p.id)])) });
    const seen = new Set<string>();
    const unaccepted = new Map<string, number>();
    const groupOf = new Map<number, string>();
    for (const e of r.finalState.eventLog) {
      if (e.type === 'TRADE_PROPOSED') {
        const k = `${e.proposer}>${offerKey(e.counterparty, e.give, e.receive)}`;
        assert.ok(!seen.has(k), `seed ${700 + i}: ${k} sent twice`);
        seen.add(k);
        const g = `${e.proposer}>${offerGroupKey(e.counterparty, e.give, e.receive)}`;
        groupOf.set(e.tradeId, g);
        unaccepted.set(g, (unaccepted.get(g) ?? 0) + 1);
        assert.ok(unaccepted.get(g)! <= 1 + MAX_ESCALATIONS, `seed ${700 + i}: ${g} over the cap`);
      } else if (e.type === 'TRADE_RESOLVED') {
        const g = groupOf.get(e.tradeId)!;
        unaccepted.set(g, unaccepted.get(g)! - 1);
      }
    }
  }
});

test('S19: bot pacing — each bot is offered at most one proposal per round (the cap is per round now that trading is not confined to a turn)', () => {
  let total = 0;
  for (const seed of [1, 2, 3, 4, 5]) {
    const players = playersFor(4);
    const rec = runMatch({ seed, players, bots: Object.fromEntries(players.map((p) => [p.id, new StrongGreedyBot(p.id)])) });
    const counts = new Map<string, number>();
    let round = 1;
    for (const e of rec.finalState.eventLog) {
      if (e.type === 'ROUND_ENDED') round++;
      else if (e.type === 'TRADE_PROPOSED') counts.set(`${round}:${e.proposer}`, (counts.get(`${round}:${e.proposer}`) ?? 0) + 1);
    }
    for (const [key, n] of counts) assert.ok(n <= 1, `seed ${seed}: ${key} proposed ${n} times in one round`);
    total += [...counts.values()].reduce((a, b) => a + b, 0);
  }
  assert.ok(total > 0, `bots did propose (${total})`);
});
