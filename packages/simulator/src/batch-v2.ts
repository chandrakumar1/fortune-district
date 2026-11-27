/**
 * v0.2 batch runner: many independent `runMatch` calls, deterministic and
 * additive over `runner-v2.ts` — no new RNG concept, no change to
 * `MatchRecord`, no reinterpretation of `maxCommands` as a game-ending
 * rule. Mirrors `batch.ts`'s v0.1 shape (`runBatch`/`checkDeterminism`),
 * bare names — file path (`-v2`) disambiguates from the v0.1 versions,
 * exactly like `runner-v2.ts`/`bots-v2.ts` already do.
 */

import { botsFor, playersFor, replay, runMatch } from './runner-v2.ts';
import type { MatchRecord, RunOptions } from './runner-v2.ts';
import type { BotKind } from './bots-v2.ts';

export interface BatchOptions {
  readonly matches: number;
  readonly players: number;
  readonly bots: readonly BotKind[];
  readonly seed: number;
  /** Forwarded verbatim to every runMatch call — a diagnostic cap, never interpreted as a game-ending rule here. */
  readonly maxCommands?: number;
}

/** Builds one match's RunOptions — a fresh bot set every call, same seed. Kept as one place so maxCommands' optionality (exactOptionalPropertyTypes) is only handled once. */
function optionsFor(opts: BatchOptions, seed: number, players: RunOptions['players']): RunOptions {
  const bots = botsFor(opts.bots, opts.players, seed);
  return opts.maxCommands === undefined ? { seed, players, bots } : { seed, players, bots, maxCommands: opts.maxCommands };
}

/**
 * Runs exactly `opts.matches` matches, one per seed `opts.seed + i` for
 * `i` in `[0, matches)` — mirrors v0.1's `batch.ts` seed derivation
 * exactly. Every `MatchRecord` is returned as-is, whether or not it
 * reached `'ended'`: incomplete runs are preserved honestly, never
 * discarded or converted into a synthetic completion.
 */
export function runBatch(opts: BatchOptions): MatchRecord[] {
  const records: MatchRecord[] = [];
  for (let i = 0; i < opts.matches; i++) {
    const seed = opts.seed + i;
    const players = playersFor(opts.players);
    records.push(runMatch(optionsFor(opts, seed, players)));
  }
  return records;
}

/**
 * Determinism self-check, mirroring v0.1's `checkDeterminism` exactly: for
 * each seed, run the match twice with freshly-constructed bots, then
 * replay the first run's recorded commands — all three final hashes must
 * agree. Returns the seeds that diverged; `[]` means fully deterministic.
 */
export function checkDeterminism(opts: BatchOptions): number[] {
  const failures: number[] = [];
  for (let i = 0; i < opts.matches; i++) {
    const seed = opts.seed + i;
    const players = playersFor(opts.players);
    const a = runMatch(optionsFor(opts, seed, players));
    const b = runMatch(optionsFor(opts, seed, players));
    const c = replay(seed, players, a.commands);
    if (a.finalHash !== b.finalHash || a.finalHash !== c) failures.push(seed);
  }
  return failures;
}
