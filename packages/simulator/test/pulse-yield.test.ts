/**
 * S27f — the measurement-only model of City Pulse on passive yield (pulse-yield.ts): cash corrected after the engine
 * step with the engine's round-down, the event in force read from the pre-step state, the round-12 ranking redone,
 * and the bots' pricing untouched while no model is set.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, passiveYieldFor } from '../src/engine-v2.ts';
import type { CityPulseEvent, GameEvent, GameState } from '../src/engine-v2.ts';
import { botsFor, playersFor, runMatch } from '../src/runner-v2.ts';
import { PULSE_YIELD_ENGINE_RATES, PULSE_YIELD_STRONG, applyPulseYield } from '../src/pulse-yield.ts';
import { getPulseYieldModel, setPulseYieldModel, valuedYield } from '../src/strategy-v2.ts';

const event: CityPulseEvent = { round: 4, boosted: 'Living', suppressed: 'Technology' };
const base = (active: CityPulseEvent | null): GameState => {
  const s = createInitialState({ matchId: 'm', seed: 5, players: playersFor(4) });
  return { ...s, round: 5, cityPulse: { active, next: null } };
};
const yieldPaid = (player: string, network: 'Living' | 'Technology' | 'Culture', amount: number): GameEvent => ({ type: 'PASSIVE_YIELD_PAID', player, network, amount }) as GameEvent;
const cashOf = (s: GameState, id: string): number => s.players.find((p) => p.id === id)!.cash;
const events = [yieldPaid('p1', 'Living', 31), yieldPaid('p2', 'Technology', 31), yieldPaid('p3', 'Culture', 31)];

test('S27f: boosted and suppressed yield corrected with the engine round-down; an untouched network unchanged', () => {
  const before = base(event);
  const r = applyPulseYield(before, before, events, PULSE_YIELD_ENGINE_RATES);
  assert.equal(cashOf(r.state, 'p1') - cashOf(before, 'p1'), 46 - 31, '31 × 3/2 = 46.5 → 46');
  assert.equal(cashOf(r.state, 'p2') - cashOf(before, 'p2'), 18 - 31, '31 × 3/5 = 18.6 → 18');
  assert.equal(cashOf(r.state, 'p3'), cashOf(before, 'p3'));
  const strong = applyPulseYield(before, before, events, PULSE_YIELD_STRONG);
  assert.deepEqual(strong.adjustments.map((a) => a.delta), [62 - 31, 15 - 31], '×2 = 62; 31 × 1/2 = 15.5 → 15');
});

test('S27f: the event in force is the pre-step one — none active (rounds 1–3), no correction', () => {
  const before = base(null);
  const after = base(event); // as if this step's boundary just activated the round-4 event
  const r = applyPulseYield(before, after, events, PULSE_YIELD_ENGINE_RATES);
  assert.equal(r.adjustments.length, 0);
  assert.equal(r.state, after);
});

test('S27f: when the step ended the match, the ranking is redone by the engine rule and MATCH_ENDED rewritten', () => {
  const before = base(event);
  const start = before.players.map((p) => p.cash);
  // p1 leads p2 by 10 before the yield; p2's boosted yield (+15) overturns it.
  const players = before.players.map((p, i) => ({ ...p, cash: i === 0 ? start[0]! + 10 : p.cash }));
  const ranking = players.map((p) => ({ player: p.id, netWorth: p.cash }));
  const after: GameState = { ...before, players, phase: { kind: 'ended', winner: 'p1' }, eventLog: [...before.eventLog, { type: 'MATCH_ENDED', winner: 'p1', ranking } as GameEvent] };
  const r = applyPulseYield(before, after, [yieldPaid('p2', 'Living', 31)], PULSE_YIELD_ENGINE_RATES);
  assert.equal(r.state.phase.kind === 'ended' && r.state.phase.winner, 'p2');
  const ended = r.state.eventLog.find((e) => e.type === 'MATCH_ENDED');
  assert.ok(ended && ended.type === 'MATCH_ENDED' && ended.winner === 'p2' && ended.ranking[0]!.player === 'p2');
});

test('S27f: no model by default — the bots price passive yield exactly as the engine pays it; a run with the model still ends', () => {
  assert.equal(getPulseYieldModel(), null);
  const s = base(event);
  assert.equal(valuedYield(s, 'Living'), passiveYieldFor('Living'));
  setPulseYieldModel(PULSE_YIELD_ENGINE_RATES);
  try {
    assert.ok(valuedYield(s, 'Living') > passiveYieldFor('Living'), 'boosted for rounds 5–6 under the horizon model');
    assert.ok(valuedYield(s, 'Technology') < passiveYieldFor('Technology'));
    const players = playersFor(4);
    const rec = runMatch({ seed: 7, players, bots: botsFor(['strong-greedy'], 4, 7), pulseYield: PULSE_YIELD_ENGINE_RATES });
    assert.equal(rec.reachedEnded, true);
  } finally {
    setPulseYieldModel(null);
  }
});
