/** State stays plain, JSON-serializable, and deterministic across independent runs. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, hashState } from '../src/index.ts';
import { active, apply, moveBy, started } from './helpers.ts';

test('serialization: GameState round-trips through JSON with no loss', () => {
  let s = started();
  s = moveBy(s, 0, 5).state;
  const roundTripped = JSON.parse(JSON.stringify(s)) as unknown;
  assert.deepEqual(roundTripped, s);
});

test('serialization: GameState contains no functions, Dates, Maps or Sets (plain data only)', () => {
  const s = started();
  const seen = new Set<unknown>();
  const walk = (v: unknown): void => {
    if (v === null || typeof v !== 'object') {
      assert.ok(typeof v !== 'function', 'no function values in state');
      return;
    }
    if (seen.has(v)) return;
    seen.add(v);
    assert.ok(!(v instanceof Date), 'no Date values in state');
    assert.ok(!(v instanceof Map), 'no Map values in state');
    assert.ok(!(v instanceof Set), 'no Set values in state');
    for (const child of Object.values(v as Record<string, unknown>)) walk(child);
  };
  walk(s);
});

test('determinism: hashState is a pure function of the state — running the same seed+commands twice gives the same hash', () => {
  const run = (): string => {
    let s = started(3, 999);
    s = moveBy(s, 0, 3).state;
    const id = active(s);
    if (s.ownership[3] === undefined) s = apply(s, { type: 'DECLINE_DISTRICT', by: id, tileIndex: 3 }).state;
    return hashState(s);
  };
  assert.equal(run(), run());
});

test('determinism: replaying a recorded command log from the same seed reproduces the same final hash', () => {
  let s = started(2, 123);
  const commands: Parameters<typeof applyCommand>[1][] = [];
  for (let i = 0; i < 6; i++) {
    const phase = s.phase;
    let cmd: Parameters<typeof applyCommand>[1];
    if (phase.kind === 'turn') {
      const id = phase.activePlayer;
      const step = phase.step;
      cmd = step.kind === 'roll' ? { type: 'ADVANCE', by: id } : step.kind === 'buy_or_decline' ? { type: 'DECLINE_DISTRICT', by: id, tileIndex: step.tileIndex } : { type: 'END_TURN', by: id };
    } else if (phase.kind === 'auction') {
      // Phase C10: a decline can now open an auction mid-loop — every
      // eligible player passes, so the replay stays deterministic and
      // still exercises AUCTION_OPENED/BID_PASSED/AUCTION_RESOLVED.
      const bidder = phase.eligible.find((p) => phase.bids[p] === undefined && !phase.passed.includes(p));
      if (!bidder) break;
      cmd = { type: 'PASS_BID', by: bidder, tileIndex: phase.tileIndex };
    } else {
      break;
    }
    commands.push(cmd);
    s = apply(s, cmd).state;
  }
  const finalHash = hashState(s);

  let replayed = started(2, 123);
  for (const cmd of commands) {
    const r = applyCommand(replayed, cmd);
    if (!r.ok) throw new Error(`replay diverged: ${r.error.code}`);
    replayed = r.state;
  }
  assert.equal(hashState(replayed), finalHash);
});
