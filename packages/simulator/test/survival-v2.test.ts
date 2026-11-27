/**
 * S21 — the survival rule set (simulation only): play past round 12 until one player remains; bankruptcy when the
 * rescue sequence is exhausted; optional concede; eliminated players' districts go to the bank (or the creditor).
 * The 12-round runner is untouched — its own tests (simulator-v2.test.ts) still apply unchanged.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createBot } from '../src/bots-v2.ts';
import { playersFor, runMatch } from '../src/runner-v2.ts';
import { ENGINE_ROUND_CAP, runSurvivalMatch } from '../src/survival-v2.ts';
import type { SurvivalOptions } from '../src/survival-v2.ts';

const strong = () => {
  const players = playersFor(4);
  return { players, bots: Object.fromEntries(players.map((p) => [p.id, createBot('strong-greedy', p.id, 1)])) };
};
const run = (seed: number, extra: Partial<SurvivalOptions> = {}) => runSurvivalMatch({ seed, ...strong(), maxRounds: 500, ...extra });

test('S21 survival: plays past round 12 and stops only when one player remains — three eliminations, the engine never ends the match', () => {
  const r = run(4);
  assert.equal(r.terminated, true);
  assert.ok(r.rounds > 12, `ran ${r.rounds} rounds`);
  assert.equal(r.eliminations.length, 3);
  assert.notEqual(r.finalState.phase.kind, 'ended', 'the round-12 end never fired');
  assert.equal(r.finalState.round, ENGINE_ROUND_CAP, 'S27c: the engine round follows the real round, then holds below 12');
  const out = new Set(r.eliminations.map((e) => e.player));
  assert.ok(r.winner && !out.has(r.winner));
  assert.ok(r.eliminations.every((e) => e.cause === 'bankrupt'), 'no concede unless configured');
  assert.ok(r.eliminations.every((e, i) => i === 0 || e.round >= r.eliminations[i - 1]!.round));
});

test('S21 survival: an eliminated player owns nothing afterwards (bank variant: their districts are unowned and undeveloped)', () => {
  const r = run(4);
  const out = new Set(r.eliminations.map((e) => e.player));
  for (const [tile, owner] of Object.entries(r.finalState.ownership)) assert.ok(!out.has(owner), `tile ${tile} still owned by eliminated ${owner}`);
  for (const id of out) if (id !== r.eliminations.at(-1)!.player) assert.ok(!r.finalState.players.some((p) => p.id === id), `${id} left the seat order`);
  assert.deepEqual(r.finalState.players.map((p) => p.seat), r.finalState.players.map((_, i) => i), 'seats renumbered 0..n-1');
});

test('S21 survival: creditor variant — eliminated players still own nothing; concede variant produces concessions', () => {
  const cred = run(4, { creditorTakes: true });
  const out = new Set(cred.eliminations.map((e) => e.player));
  for (const owner of Object.values(cred.finalState.ownership)) assert.ok(!out.has(owner));
  const conceded = run(2, { concedeShare: 0.15 });
  assert.ok(conceded.eliminations.some((e) => e.cause === 'concede'), 'a bot conceded below 15% of the leader');
});

test('S21 survival: deterministic for a seed', () => {
  const a = run(9, { concedeShare: 0.15 });
  const b = run(9, { concedeShare: 0.15 });
  assert.deepEqual([a.rounds, a.winner, a.eliminations, a.estimatedMs], [b.rounds, b.winner, b.eliminations, b.estimatedMs]);
});

test('S21: the 12-round rule set is untouched — runMatch still ends at round 12 with MATCH_ENDED', () => {
  const rec = runMatch({ seed: 4, ...strong() });
  assert.equal(rec.reachedEnded, true);
  assert.equal(rec.finalState.round, 12);
  assert.ok(rec.finalState.eventLog.some((e) => e.type === 'MATCH_ENDED'));
});
