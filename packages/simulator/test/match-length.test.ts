/**
 * S28 — measurement-only match length (runner-v2 `rounds`, strategy-v2 `setMatchRounds`): the engine's own round-12
 * ending fires at the end of the requested real round, City Pulse keeps the engine's schedule, and the default is
 * exactly the 12-round match.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createInitialState, ROUND_COUNT } from '../src/engine-v2.ts';
import { botsFor, playersFor, runMatch } from '../src/runner-v2.ts';
import { getMatchRounds, remainingRounds, setMatchRounds } from '../src/strategy-v2.ts';

test('S28: the bots plan for the engine’s 12 rounds by default', () => {
  assert.equal(getMatchRounds(), ROUND_COUNT);
  const s = { ...createInitialState({ matchId: 'm', seed: 1, players: playersFor(4) }), round: 10 };
  assert.equal(remainingRounds(s), 2.5);
  setMatchRounds(16);
  try {
    assert.equal(remainingRounds(s), 6.5);
  } finally {
    setMatchRounds(ROUND_COUNT);
  }
});

test('S28: rounds: 16 plays exactly 16 rounds and ends through the engine; the round-10 City Pulse event stays in force', () => {
  setMatchRounds(16);
  try {
    const players = playersFor(4);
    const rec = runMatch({ seed: 2, players, bots: botsFor(['strong-greedy'], 4, 2), rounds: 16 });
    assert.equal(rec.reachedEnded, true);
    assert.equal(rec.finalState.round, 16);
    assert.equal(rec.finalState.eventLog.filter((e) => e.type === 'ROUND_ENDED').length, 16);
    assert.equal(rec.finalState.eventLog.filter((e) => e.type === 'MATCH_ENDED').length, 1);
    assert.deepEqual(rec.finalState.eventLog.filter((e) => e.type === 'CITY_PULSE_ACTIVATED').map((e) => e.type === 'CITY_PULSE_ACTIVATED' && e.event.round), [4, 7, 10]);
    assert.equal(rec.finalState.cityPulse.active?.round, 10);
  } finally {
    setMatchRounds(ROUND_COUNT);
  }
});

test('S28: rounds: 12 is the ordinary match, and fewer than 12 is refused', () => {
  const players = playersFor(4);
  const a = runMatch({ seed: 3, players, bots: botsFor(['strong-greedy'], 4, 3) });
  const b = runMatch({ seed: 3, players, bots: botsFor(['strong-greedy'], 4, 3), rounds: 12 });
  assert.equal(a.finalHash, b.finalHash);
  assert.throws(() => runMatch({ seed: 3, players, bots: botsFor(['strong-greedy'], 4, 3), rounds: 10 }));
});
