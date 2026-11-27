/**
 * S27c — City Pulse in the bots' valuation (strategy-v2.ts) and in the simulator's runners: the three valuation modes,
 * the measurement-only pulse-off control, and survival mapping real rounds (pulses at 4/7/10, the round-10 one kept).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, districtsOf, incomeFor } from '../src/engine-v2.ts';
import type { CityPulseEvent, GameState } from '../src/engine-v2.ts';
import { createBot } from '../src/bots-v2.ts';
import { botsFor, playersFor, runMatch } from '../src/runner-v2.ts';
import { DEFAULT_PULSE_VALUATION, getPulseValuation, incomeOverRemaining, pulseWeightedRounds, remainingRounds, setPulseValuation } from '../src/strategy-v2.ts';
import type { PulseValuation } from '../src/strategy-v2.ts';
import { ENGINE_ROUND_CAP, runSurvivalMatch } from '../src/survival-v2.ts';

const tile = districtsOf('Living')[0]!;
const at = (round: number, active: CityPulseEvent | null, next: CityPulseEvent | null): GameState => {
  const s = createInitialState({ matchId: 'm', seed: 5, players: playersFor(4) });
  return { ...s, round, ownership: { ...s.ownership, [tile]: 'p1' }, cityPulse: { active, next } };
};
const boostLiving = (round: number): CityPulseEvent => ({ round, boosted: 'Living', suppressed: 'Technology' });
const suppressLiving = (round: number): CityPulseEvent => ({ round, boosted: 'Technology', suppressed: 'Living' });
const near = (actual: number, expected: number, message?: string): void => assert.ok(Math.abs(actual - expected) < 1e-9, `${message ?? ''} ${actual} ≠ ${expected}`);
const withMode = <T>(mode: PulseValuation, f: () => T): T => {
  const before = getPulseValuation();
  setPulseValuation(mode);
  try {
    return f();
  } finally {
    setPulseValuation(before);
  }
};

test('S27c: the bots price City Pulse horizon-aware by default', () => {
  assert.equal(DEFAULT_PULSE_VALUATION, 'horizon');
  assert.equal(getPulseValuation(), 'horizon');
});

test('S27c horizon: the active event counts only until the round that replaces it, then neutral', () => {
  // Round 5, round-4 boost active, nothing announced: ½ of round 5 + round 6 at ×3/2, rounds 7–12 neutral.
  near(pulseWeightedRounds(at(5, boostLiving(4), null), 'Living'), 0.5 * 1.5 + 1.5 + 6);
  // The round-10 event lasts to the end of the match.
  near(pulseWeightedRounds(at(11, suppressLiving(10), null), 'Living'), 0.5 * 0.6 + 0.6);
  // Neither role: neutral throughout.
  near(pulseWeightedRounds(at(5, { round: 4, boosted: 'Technology', suppressed: 'Culture' }, null), 'Living'), remainingRounds(at(5, null, null)));
});

test('S27c horizon: the telegraphed event is read for its own window', () => {
  // Round 6: round-4 suppression active for ½ round, the announced round-7 boost for rounds 7–9, neutral 10–12.
  near(pulseWeightedRounds(at(6, suppressLiving(4), boostLiving(7)), 'Living'), 0.5 * 0.6 + 3 * 1.5 + 3);
  // Round 9: the announced round-10 event runs to the end.
  near(pulseWeightedRounds(at(9, boostLiving(7), suppressLiving(10)), 'Living'), 0.5 * 1.5 + 3 * 0.6);
});

test('S27c: the three modes value the same boosted district differently', () => {
  const s = at(5, boostLiving(4), null);
  const base = incomeFor({ ...s, cityPulse: { active: null, next: null } }, tile);
  assert.ok(base > 0);
  near(withMode('stretch', () => incomeOverRemaining(s, tile)), incomeFor(s, tile) * 7.5, 'stretch: today’s multiplier over every remaining round');
  near(withMode('ignore', () => incomeOverRemaining(s, tile)), base * 7.5, 'ignore: base income only');
  near(withMode('horizon', () => incomeOverRemaining(s, tile)), base * 8.25, 'horizon: boosted to round 6 only');
});

test('S27c runner: cityPulse:false is a pulse-free control — no event is ever in force', () => {
  const players = playersFor(4);
  const rec = runMatch({ seed: 3, players, bots: botsFor(['strong-greedy'], 4, 3), cityPulse: false });
  assert.equal(rec.reachedEnded, true);
  assert.deepEqual(rec.finalState.cityPulse, { active: null, next: null });
  const on = runMatch({ seed: 3, players, bots: botsFor(['strong-greedy'], 4, 3) });
  assert.equal(on.finalState.cityPulse.active?.round, 10, 'by default the round-10 event is in force at the end');
});

test('S27c survival: the engine round follows the real round — pulses at 4 and 7 as in a normal match, the round-10 one kept', () => {
  const players = playersFor(4);
  const bots = () => Object.fromEntries(players.map((p) => [p.id, createBot('strong-greedy', p.id, 1)]));
  const early = runSurvivalMatch({ seed: 9, players, bots: bots(), maxRounds: 5 });
  assert.equal(early.finalState.cityPulse.active?.round, 4);
  assert.equal(early.finalState.cityPulse.next?.round, 7, 'telegraphed in round 6');
  const full = runSurvivalMatch({ seed: 9, players, bots: bots(), maxRounds: 500 });
  assert.ok(full.rounds > 12);
  assert.equal(full.finalState.round, ENGINE_ROUND_CAP);
  assert.equal(full.finalState.cityPulse.active?.round, 10, 'the round-10 event stays in force for the rest of the match');
  assert.equal(full.finalState.cityPulse.next, null, 'and nothing further is drawn');
});
