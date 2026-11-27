/**
 * v0.2 batch runner — additive over runner-v2.ts, no new RNG, no
 * MatchRecord changes, maxCommands never reinterpreted as a game ending.
 * Modest, deterministic batches only (no large-scale experiments here).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { checkDeterminism, runBatch } from '../src/batch-v2.ts';

test('runBatch: runs exactly `matches` matches', () => {
  const records = runBatch({ matches: 5, players: 2, bots: ['random', 'random'], seed: 1, maxCommands: 200 });
  assert.equal(records.length, 5);
});

test('runBatch: match i uses seed = base seed + i', () => {
  const records = runBatch({ matches: 4, players: 2, bots: ['random', 'greedy'], seed: 100, maxCommands: 200 });
  assert.deepEqual(
    records.map((r) => r.seed),
    [100, 101, 102, 103],
  );
});

test('runBatch: deterministic — identical options produce identical results', () => {
  const opts = { matches: 4, players: 3, bots: ['random', 'greedy', 'passive'] as const, seed: 7, maxCommands: 200 };
  const a = runBatch(opts);
  const b = runBatch(opts);
  assert.deepEqual(
    a.map((r) => r.finalHash),
    b.map((r) => r.finalHash),
  );
  assert.deepEqual(
    a.map((r) => r.commands),
    b.map((r) => r.commands),
  );
});

test('checkDeterminism: returns [] (no divergence) for a small non-passive configuration', () => {
  const failures = checkDeterminism({ matches: 6, players: 2, bots: ['random', 'greedy'], seed: 50, maxCommands: 300 });
  assert.deepEqual(failures, []);
});

test('runBatch: maxCommands is forwarded and represented honestly — never converted into a game ending', () => {
  // A deliberately tiny cap: every match in this batch is expected to be
  // incomplete (reachedEnded: false), and runBatch must not hide or
  // convert that — MatchRecord.commandCount should sit at or below the cap.
  const records = runBatch({ matches: 3, players: 2, bots: ['random', 'random'], seed: 1, maxCommands: 5 });
  assert.equal(records.length, 3);
  for (const r of records) {
    assert.ok(r.commandCount <= 5, 'never exceeds the forwarded cap');
    assert.equal(r.reachedEnded, false, 'sanity: 5 commands is nowhere near enough to reach a real match conclusion');
  }
});

test('runBatch: a small real batch executes through the existing runMatch infrastructure (non-passive, reaches ended)', () => {
  const records = runBatch({ matches: 3, players: 2, bots: ['random', 'random'], seed: 1, maxCommands: 3000 });
  assert.equal(records.length, 3);
  for (const r of records) {
    assert.equal(r.reachedEnded, true);
    assert.equal(r.finalState.phase.kind, 'ended');
  }
});
