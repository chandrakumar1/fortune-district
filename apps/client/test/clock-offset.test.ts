/** Unit tests for the pure clock-offset/deadline math (Phase 4 Slice 3). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { computeClockOffset, estimatedServerNow, remainingMs } from '../src/net/clock.ts';
import type { Deadline } from '../src/protocol.ts';

test('computeClockOffset: deterministic, server ahead or behind the client', () => {
  assert.equal(computeClockOffset(1_000, 900), 100);
  assert.equal(computeClockOffset(900, 1_000), -100);
  assert.equal(computeClockOffset(1_000, 1_000), 0);
  // Same inputs, same output, every time.
  assert.equal(computeClockOffset(1_000, 900), computeClockOffset(1_000, 900));
});

test('estimatedServerNow: adds the offset to the client clock reading', () => {
  assert.equal(estimatedServerNow(100, 900), 1_000);
  assert.equal(estimatedServerNow(-100, 1_000), 900);
  assert.equal(estimatedServerNow(0, 500), 500);
});

test('remainingMs: null when there is no deadline, or no offset has been observed yet', () => {
  const deadline: Deadline = { kind: 'turn', actor: 'p1', endsAt: 1_020_000, totalMs: 20_000, serverNow: 1_000_000 };
  assert.equal(remainingMs(null, 50, 1_000_000), null);
  assert.equal(remainingMs(deadline, null, 1_000_000), null);
  assert.equal(remainingMs(null, null, 1_000_000), null);
});

test('remainingMs: uses the established server timing information (endsAt, serverNow) via the offset', () => {
  const deadline: Deadline = { kind: 'turn', actor: 'p1', endsAt: 1_020_000, totalMs: 20_000, serverNow: 1_000_000 };
  const offset = computeClockOffset(deadline.serverNow, 900_000); // server was 100_000 ahead of the client clock at receipt
  // 10s of client wall-clock time later:
  assert.equal(remainingMs(deadline, offset, 910_000), 10_000);
  // Exactly at expiry:
  assert.equal(remainingMs(deadline, offset, 920_000), 0);
});

test('remainingMs: clamps to 0, never negative, once the deadline has passed', () => {
  const deadline: Deadline = { kind: 'auction', actor: null, endsAt: 1_010_000, totalMs: 10_000, serverNow: 1_000_000 };
  const offset = computeClockOffset(deadline.serverNow, 1_000_000); // clocks aligned: offset 0
  assert.equal(remainingMs(deadline, offset, 1_000_000), 10_000);
  assert.equal(remainingMs(deadline, offset, 5_000_000), 0, 'well past expiry is clamped to 0, not negative');
});

test('remainingMs: deterministic — identical inputs always produce the identical result', () => {
  const deadline: Deadline = { kind: 'turn', actor: 'p2', endsAt: 500, totalMs: 20_000, serverNow: 100 };
  const a = remainingMs(deadline, 5, 200);
  const b = remainingMs(deadline, 5, 200);
  assert.equal(a, b);
});
