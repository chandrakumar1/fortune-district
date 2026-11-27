/**
 * S27b — City Pulse / Economic Events (head of §25, LOCKED; owner-approved engine change). Three events at rounds 4,
 * 7 and 10, each telegraphed one round ahead and drawn at telegraph time; one network boosted ×3/2 and a different one
 * suppressed ×3/5; neither repeats (in either role) in the very next event; one active at a time, each replacing the
 * last. Landing income only, before the 25% cap and the rescue sequence. Drawn from a reserved counter range of the
 * match's seeded generator, so dice are unchanged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  BOARD,
  CITY_PULSE_ROUNDS,
  DIE_SIDES,
  NETWORK_IDS,
  PULSE_BOOST,
  PULSE_SUPPRESS,
  applyCommand,
  createRng,
  districtsOf,
  drawPulseEvent,
  incomeFor,
  minimumBidFor,
  netWorthFor,
  passiveYieldFor,
  projectForPlayer,
  pulseModifierFor,
  rollTwoDice,
  shuffle,
} from '../src/index.ts';
import type { CityPulseEvent, GameEvent, GameState, NetworkId } from '../src/index.ts';
import { actionsStep, active, apply, eventsOf, lobby, moveBy, offer, own, patchPlayer, pledge, player, started } from './helpers.ts';

/** End the current turn straight from its action step — the next turn starts (rolling its dice) or the round ends. */
function endTurn(state: GameState): { state: GameState; events: GameEvent[] } {
  const s = actionsStep(state);
  return apply(s, { type: 'END_TURN', by: active(s) });
}

/** Play turns until `state.round === round` (or the match ends), collecting every event. */
function playToRound(state: GameState, round: number): { state: GameState; events: GameEvent[] } {
  let s = state;
  const events: GameEvent[] = [];
  while (s.round < round && s.phase.kind !== 'ended') {
    const r = endTurn(s);
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

const pulseOf = (seed: number, n = 3): { readonly e4: CityPulseEvent; readonly e7: CityPulseEvent; readonly e10: CityPulseEvent } => {
  const { events } = playToRound(started(n, seed), 13);
  const acts = eventsOf(events, 'CITY_PULSE_ACTIVATED').map((e) => e.event);
  return { e4: acts[0]!, e7: acts[1]!, e10: acts[2]! };
};

const districtOf = (network: NetworkId) => districtsOf(network)[0]!;

// --- timing, telegraph lead, replacement -----------------------------------------------------------------------------

test('City Pulse: exactly three events, telegraphed at the start of rounds 3, 6 and 9 and activated at 4, 7 and 10', () => {
  const { events, state } = playToRound(started(3, 7), 13);
  assert.equal(state.phase.kind, 'ended');
  const telegraphs = eventsOf(events, 'CITY_PULSE_TELEGRAPHED');
  const activations = eventsOf(events, 'CITY_PULSE_ACTIVATED');
  assert.deepEqual(telegraphs.map((e) => e.event.round), [4, 7, 10]);
  assert.deepEqual(activations.map((e) => e.event.round), [4, 7, 10]);
  assert.deepEqual([...CITY_PULSE_ROUNDS], [4, 7, 10]);
  // Each telegraph comes in the ROUND_ENDED boundary into the round before its activation; each activation in the boundary into its round.
  const roundAfter = (seq: number): number => {
    const ended = events.filter((e) => e.type === 'ROUND_ENDED' && e.seq < seq).at(-1) as Extract<GameEvent, { type: 'ROUND_ENDED' }>;
    return ended.round + 1;
  };
  assert.deepEqual(telegraphs.map((e) => roundAfter(e.seq)), [3, 6, 9], 'revealed exactly one round ahead');
  assert.deepEqual(activations.map((e) => roundAfter(e.seq)), [4, 7, 10]);
  // The telegraphed event is the one that activates.
  telegraphs.forEach((t, i) => assert.deepEqual(activations[i]!.event, t.event));
});

test('City Pulse: state through the match — nothing until round 3; then next only, active only, both, … and the round-10 event lasts to the end', () => {
  let s = started(4, 11);
  const seen: Record<number, GameState['cityPulse']> = { 1: s.cityPulse };
  for (let round = 2; round <= 12; round++) {
    s = playToRound(s, round).state;
    seen[round] = s.cityPulse;
  }
  for (const r of [1, 2]) assert.deepEqual(seen[r], { active: null, next: null }, `round ${r}`);
  assert.equal(seen[3]!.active, null);
  assert.equal(seen[3]!.next?.round, 4);
  for (const r of [4, 5]) assert.deepEqual([seen[r]!.active?.round, seen[r]!.next], [4, null], `round ${r}`);
  assert.deepEqual([seen[6]!.active?.round, seen[6]!.next?.round], [4, 7]);
  for (const r of [7, 8]) assert.deepEqual([seen[r]!.active?.round, seen[r]!.next], [7, null], `round ${r}`);
  assert.deepEqual([seen[9]!.active?.round, seen[9]!.next?.round], [7, 10]);
  for (const r of [10, 11, 12]) assert.deepEqual([seen[r]!.active?.round, seen[r]!.next], [10, null], `round ${r}`);
});

test('City Pulse: each activation replaces the previous event — none, then the round-4 event, then the round-7 event', () => {
  const { events } = playToRound(started(3, 21), 13);
  const acts = eventsOf(events, 'CITY_PULSE_ACTIVATED');
  assert.equal(acts[0]!.replaced, null);
  assert.deepEqual(acts[1]!.replaced, acts[0]!.event);
  assert.deepEqual(acts[2]!.replaced, acts[1]!.event);
});

// --- selection rules -------------------------------------------------------------------------------------------------

test('City Pulse selection: boosted ≠ suppressed; no network appears (either role) in the event right after one it was in; wider-gap returns DO happen', () => {
  let widerGapReturn = 0;
  for (let seed = 1; seed <= 400; seed++) {
    const e4 = drawPulseEvent(seed, 4, null);
    const e7 = drawPulseEvent(seed, 7, e4);
    const e10 = drawPulseEvent(seed, 10, e7);
    for (const e of [e4, e7, e10]) {
      assert.notEqual(e.boosted, e.suppressed, `seed ${seed} round ${e.round}`);
      assert.ok(NETWORK_IDS.includes(e.boosted) && NETWORK_IDS.includes(e.suppressed));
    }
    for (const [prev, next] of [[e4, e7], [e7, e10]] as const) {
      for (const n of [next.boosted, next.suppressed]) assert.ok(n !== prev.boosted && n !== prev.suppressed, `seed ${seed}: ${n} repeated from round ${prev.round} into ${next.round}`);
    }
    if ([e10.boosted, e10.suppressed].some((n) => n === e4.boosted || n === e4.suppressed)) widerGapReturn++;
  }
  assert.ok(widerGapReturn > 0, `a network may return after a gap (boosted at 4, suppressed at 10 …) — seen in ${widerGapReturn}/400 seeds`);
});

test('City Pulse selection: the live match uses exactly the pure draw — event k from the seed and the event before it', () => {
  for (const seed of [1, 2, 3, 99, 12345]) {
    const { e4, e7, e10 } = pulseOf(seed);
    assert.deepEqual(e4, drawPulseEvent(seed, 4, null));
    assert.deepEqual(e7, drawPulseEvent(seed, 7, e4));
    assert.deepEqual(e10, drawPulseEvent(seed, 10, e7));
  }
  assert.throws(() => drawPulseEvent(1, 5, null), /not a City Pulse round/);
});

// --- determinism and the dice ----------------------------------------------------------------------------------------

test('City Pulse determinism: the same seed gives the same three events; different seeds vary', () => {
  assert.deepEqual(pulseOf(42), pulseOf(42));
  const distinct = new Set([1, 2, 3, 4, 5, 6, 7, 8].map((seed) => JSON.stringify(pulseOf(seed))));
  assert.ok(distinct.size > 1);
});

test('City Pulse never advances the main RNG counter: a whole 12-round match rolls exactly the dice the seed alone dictates (shuffle, then one roll per turn)', () => {
  for (const [n, seed] of [[2, 1], [3, 42], [4, 2026]] as const) {
    const { state, events } = playToRound(apply(lobby(n, seed), { type: 'START_MATCH', by: 'host' }).state, 13);
    assert.equal(eventsOf(events, 'CITY_PULSE_ACTIVATED').length, 3, 'City Pulse ran');
    const all = [...apply(lobby(n, seed), { type: 'START_MATCH', by: 'host' }).events, ...events];
    const rolled = eventsOf(all, 'DICE_ROLLED').map((e) => e.dice.join(','));
    // Independently: the seed's generator, advanced only by the seat shuffle and one two-dice roll per turn.
    let rng = shuffle(createRng(seed), lobby(n, seed).players).rng;
    const expected: string[] = [];
    for (let i = 0; i < 12 * n; i++) {
      const r = rollTwoDice(rng, DIE_SIDES);
      expected.push(r.dice.join(','));
      rng = r.rng;
    }
    assert.deepEqual(rolled, expected, `${n} players, seed ${seed}: dice unchanged by City Pulse`);
    assert.deepEqual(state.rng, rng, 'the main counter ends exactly where the dice alone leave it');
  }
});

test('City Pulse: no future event is ever in state or in a player view — the next event appears only when telegraphed', () => {
  const r2 = playToRound(started(3, 5), 2).state;
  const before = JSON.stringify(projectForPlayer(r2, active(r2)));
  assert.ok(!before.includes('CITY_PULSE') && r2.cityPulse.next === null && r2.cityPulse.active === null);
  const r3 = playToRound(r2, 3).state;
  const view = projectForPlayer(r3, active(r3));
  assert.deepEqual(view.state.cityPulse, r3.cityPulse, 'passed through unredacted — nothing in it is secret');
  assert.equal(view.state.cityPulse.next?.round, 4);
});

// --- the income hook ---------------------------------------------------------------------------------------------------

test('City Pulse income: boosted ×3/2, suppressed ×3/5, others ×1 — one round-down over the whole product; absent state (partial callers) means no event', () => {
  const s0 = started(2);
  const [a] = s0.players.map((p) => p.id);
  const event: CityPulseEvent = { round: 4, boosted: 'Technology', suppressed: 'Living' };
  const withPulse = (s: GameState): GameState => ({ ...s, cityPulse: { active: event, next: null } });
  for (const tileIndex of [...districtsOf('Technology'), ...districtsOf('Living'), ...districtsOf('Energy')]) {
    for (const level of [0, 1, 2, 3] as const) {
      const s = own(s0, a!, tileIndex, level);
      const plain = incomeFor(s, tileIndex);
      const tile = BOARD[tileIndex]!;
      const network = tile.kind === 'district' ? tile.network : 'Energy';
      const f = pulseModifierFor({ active: event, next: null }, network);
      // Recompute the whole product with one floor: base × dev × net × event (no network bonus here: one district owned).
      const devNum = [1, 3, 2, 3][level]!, devDen = [1, 2, 1, 1][level]!;
      const base = tile.kind === 'district' ? tile.baseIncome : 0;
      assert.equal(plain, Math.floor((base * devNum) / devDen), `no event: ${tile.kind === 'district' ? tile.name : ''} L${level}`);
      assert.equal(incomeFor(withPulse(s), tileIndex), Math.floor((base * devNum * f.numerator) / (devDen * f.denominator)), `with event: L${level}`);
      const { board, ownership, development, pledged } = s;
      assert.equal(incomeFor({ board, ownership, development, pledged }, tileIndex), plain, 'a partial-state caller (no cityPulse) is unaffected');
    }
  }
  assert.deepEqual(pulseModifierFor({ active: event, next: null }, 'Technology'), PULSE_BOOST);
  assert.deepEqual(pulseModifierFor({ active: event, next: null }, 'Living'), PULSE_SUPPRESS);
  assert.deepEqual(pulseModifierFor({ active: null, next: event }, 'Technology'), { numerator: 1, denominator: 1 }, 'a telegraphed event does nothing yet');
});

test('City Pulse: the network bonus and the event multiply together, rounded down once', () => {
  const s0 = started(2);
  const [a] = s0.players.map((p) => p.id);
  let s = s0;
  for (const d of districtsOf('Culture')) s = own(s, a!, d, 2);
  s = { ...s, cityPulse: { active: { round: 4, boosted: 'Culture', suppressed: 'Energy' }, next: null } };
  for (const d of districtsOf('Culture')) {
    const tile = BOARD[d]!;
    const base = tile.kind === 'district' ? tile.baseIncome : 0;
    assert.equal(incomeFor(s, d), Math.floor((base * 2 * 5 * 3) / (1 * 4 * 2)), 'L2 ×2 · network ×5/4 · boost ×3/2, one floor');
  }
});

test('City Pulse: a pledged district still earns 0 — the event creates no income from nothing', () => {
  const s0 = started(2);
  const [a] = s0.players.map((p) => p.id);
  const d = districtOf('Industry');
  const s = pledge({ ...own(s0, a!, d, 3), cityPulse: { active: { round: 4, boosted: 'Industry', suppressed: 'Energy' }, next: null } }, d);
  assert.equal(incomeFor(s, d), 0);
});

test('City Pulse: the boosted landing goes through the SAME 25% cap and obligation — paid = min(income, 25% of cash), the rest owed', () => {
  let s = started(2);
  const payer = active(s);
  const owner = s.players.find((p) => p.id !== payer)!.id;
  const d = districtOf('Transit');
  s = own(s, owner, d, 3);
  s = { ...s, cityPulse: { active: { round: 7, boosted: 'Transit', suppressed: 'Living' }, next: null } };
  s = patchPlayer(s, payer, { cash: 200 });
  const income = incomeFor(s, d);
  assert.ok(income > 50, 'a boosted L3 rent above the cap');
  const from = (d - 5 + 24) % 24;
  const r = moveBy(s, from, 5);
  const paid = eventsOf(r.events, 'INCOME_PAID')[0]!;
  assert.equal(paid.amount, 50, '25% of ₡200');
  const opened = eventsOf(r.events, 'OBLIGATION_OPENED')[0]!;
  assert.equal(opened.amountRemaining, income - 50, 'the boosted remainder becomes the obligation — the normal rescue path follows');
  assert.equal(r.state.phase.kind, 'obligation');
});

test('City Pulse: a suppressed landing under the cap is paid in full at ×3/5', () => {
  let s = started(2);
  const payer = active(s);
  const owner = s.players.find((p) => p.id !== payer)!.id;
  const d = districtOf('Living');
  s = own(s, owner, d, 0);
  s = { ...s, cityPulse: { active: { round: 4, boosted: 'Energy', suppressed: 'Living' }, next: null } };
  const tile = BOARD[d]!;
  const base = tile.kind === 'district' ? tile.baseIncome : 0;
  const r = moveBy(s, (d - 4 + 24) % 24, 4);
  assert.equal(eventsOf(r.events, 'INCOME_PAID')[0]!.amount, Math.floor((base * 3) / 5));
  assert.equal(eventsOf(r.events, 'OBLIGATION_OPENED').length, 0);
});

// --- everything City Pulse must NOT touch -------------------------------------------------------------------------------

test('City Pulse leaves passive network yield and net worth untouched', () => {
  const s0 = started(2);
  const [a] = s0.players.map((p) => p.id);
  let s = s0;
  for (const d of districtsOf('Energy')) s = own(s, a!, d, 1);
  const boosted = { ...s, cityPulse: { active: { round: 4, boosted: 'Energy' as NetworkId, suppressed: 'Living' as NetworkId }, next: null } };
  assert.deepEqual(netWorthFor(boosted, a!), netWorthFor(s, a!), 'no EventModifier term in net worth');
  // Passive yield at a round boundary while the event is active: the same flat amount.
  const atBoundary = (state: GameState) => {
    let x = state;
    while (x.turnInRound !== x.players.length - 1) x = endTurn(x).state;
    return eventsOf(endTurn(x).events, 'PASSIVE_YIELD_PAID').find((e) => e.network === 'Energy')!.amount;
  };
  assert.equal(atBoundary(boosted), passiveYieldFor('Energy'));
  assert.equal(atBoundary(s), passiveYieldFor('Energy'));
});

test('City Pulse leaves purchases, auctions, development costs and trades untouched', () => {
  const event = { round: 4, boosted: 'Technology' as NetworkId, suppressed: 'Industry' as NetworkId };
  const pulse = (s: GameState): GameState => ({ ...s, cityPulse: { active: event, next: null } });
  const tech = districtOf('Technology');
  const tile = BOARD[tech]!;
  const price = tile.kind === 'district' ? tile.price : 0;
  // Purchase: the list price, boosted network or not.
  for (const s0 of [started(2), pulse(started(2))]) {
    const id = active(s0);
    const landed = moveBy(s0, (tech - 6 + 24) % 24, 6).state;
    const cash = player(landed, id).cash;
    const bought = apply(landed, { type: 'BUY_DISTRICT', by: id, tileIndex: tech }).state;
    assert.equal(player(bought, id).cash, cash - price);
    // Auction: the opening bid is the tier fraction of the list price.
    const declined = apply(landed, { type: 'DECLINE_DISTRICT', by: id, tileIndex: tech }).state;
    assert.ok(declined.phase.kind === 'auction' && declined.phase.minimumBid === minimumBidFor(price));
  }
  // Development: the same cost.
  const dev = (s: GameState) => {
    const id = active(s);
    const owned = actionsStep(own(s, id, tech, 0));
    const r = applyCommand(owned, { type: 'DEVELOP_DISTRICT', by: id, tileIndex: tech });
    assert.ok(r.ok);
    return player(owned, id).cash - player(r.state, id).cash;
  };
  assert.equal(dev(pulse(started(2))), dev(started(2)));
  // Trades: the cash that moves is exactly the tier offered.
  const trade = (s0: GameState) => {
    const id = active(s0);
    const other = s0.players.find((p) => p.id !== id)!.id;
    const s = actionsStep(own(s0, other, tech, 0));
    const proposed = apply(s, { type: 'PROPOSE_TRADE', by: id, counterparty: other, give: offer([], 250), receive: offer([tech]) });
    const tradeId = eventsOf(proposed.events, 'TRADE_PROPOSED')[0]!.tradeId;
    const done = apply(proposed.state, { type: 'ACCEPT_TRADE', by: other, tradeId }).state;
    return [player(s, id).cash - player(done, id).cash, done.ownership[tech]];
  };
  assert.deepEqual(trade(pulse(started(2))), trade(started(2)));
});
