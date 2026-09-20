/**
 * Counter-based deterministic PRNG — same design as packages/engine's RNG
 * (ADR-0001: splitmix32 addressed by a draw counter, so `{seed, counter}`
 * alone reproduces every value; nothing is mutated; replaying a seed and
 * command sequence reproduces the same draws bit for bit). Written
 * independently here: engine-v2 has zero dependency on the frozen v0.1
 * engine and is never imported by it.
 *
 * Math.random() is never used anywhere in this package.
 */

import type { RngState } from './types.ts';

const GOLDEN = 0x9e3779b9;

function finalise(x: number): number {
  let z = x | 0;
  z = (z ^ (z >>> 16)) | 0;
  z = Math.imul(z, 0x21f0aaad) | 0;
  z = (z ^ (z >>> 15)) | 0;
  z = Math.imul(z, 0x735a2d97) | 0;
  z = (z ^ (z >>> 15)) | 0;
  return z >>> 0;
}

function origin(seed: number): number {
  return finalise((seed | 0) ^ 0x5f3759df);
}

export function rawDraw(seed: number, counter: number): number {
  const stride = Math.imul(counter | 0, GOLDEN) | 0;
  return finalise((origin(seed) + stride) | 0);
}

export function createRng(seed: number): RngState {
  return { seed: seed | 0, counter: 0 };
}

const TWO_32 = 0x1_0000_0000;

/** Uniform integer in [0, n) by rejection sampling — no modulo bias for any n. */
export function nextInt(rng: RngState, n: number): { readonly value: number; readonly rng: RngState } {
  if (!Number.isInteger(n) || n <= 0 || n > TWO_32) throw new RangeError(`nextInt: n must be an integer in [1, 2^32], got ${n}`);
  const limit = TWO_32 - (TWO_32 % n);
  let counter = rng.counter;
  for (;;) {
    const raw = rawDraw(rng.seed, counter);
    counter += 1;
    if (raw < limit) return { value: raw % n, rng: { seed: rng.seed, counter } };
  }
}

/** Uniform integer in [1, sides]. */
export function rollDie(rng: RngState, sides: number): { readonly value: number; readonly rng: RngState } {
  const r = nextInt(rng, sides);
  return { value: r.value + 1, rng: r.rng };
}

/** Two independent dice, each uniform in [1, sides], from consecutive draws. */
export function rollTwoDice(rng: RngState, sides: number): { readonly dice: readonly [number, number]; readonly rng: RngState } {
  const a = rollDie(rng, sides);
  const b = rollDie(a.rng, sides);
  return { dice: [a.value, b.value], rng: b.rng };
}

/** Fisher–Yates shuffle; returns a new array and the advanced state. */
export function shuffle<T>(rng: RngState, items: readonly T[]): { readonly value: T[]; readonly rng: RngState } {
  const out = items.slice();
  let state = rng;
  for (let i = out.length - 1; i > 0; i--) {
    const r = nextInt(state, i + 1);
    state = r.rng;
    const j = r.value;
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return { value: out, rng: state };
}
