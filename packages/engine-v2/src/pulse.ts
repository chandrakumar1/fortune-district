/**
 * City Pulse / Economic Events (head of §25 — LOCKED; S27b, owner-approved engine change).
 *
 * Exactly three events, activating at rounds 4, 7 and 10 (CITY_PULSE_ROUNDS), each revealed one round ahead
 * (CITY_PULSE_TELEGRAPH_LEAD_ROUNDS). An event boosts one network ×3/2 and suppresses a different one ×3/5 — landing
 * income only, through `incomeFor`'s EventModifier slot (internal.ts `pulseModifierFor`). One event is active at a
 * time; each new one replaces the last; the round-10 event lasts to the end of the match.
 *
 * Selection (S27b decisions): two different networks per event; neither may appear — in either role — in the event
 * immediately before it (a network CAN return later: boosted at 4 and suppressed at 10 is allowed). Each event is
 * drawn at TELEGRAPH time — never at match start — so no future event is ever present in state (nothing to redact).
 *
 * Determinism: draws use the match's own seeded generator (`nextInt` over `rawDraw(seed, counter)`), but from a
 * reserved counter range (PULSE_RNG_COUNTER_BASE + k × PULSE_RNG_COUNTER_STRIDE for event k) — the main counter in
 * `GameState.rng` is never advanced, so dice and the seat shuffle are byte-identical to an engine without City Pulse.
 * The same seed always yields the same three events.
 */

import { NETWORK_IDS } from './board.ts';
import { CITY_PULSE_ROUNDS, CITY_PULSE_TELEGRAPH_LEAD_ROUNDS, PULSE_RNG_COUNTER_BASE, PULSE_RNG_COUNTER_STRIDE } from './constants.ts';
import { emit } from './internal.ts';
import type { Draft } from './internal.ts';
import { nextInt } from './rng.ts';
import type { CityPulseEvent, NetworkId } from './types.ts';

/**
 * The event that activates at `round` (one of CITY_PULSE_ROUNDS), given the event immediately before it (`previous`,
 * null for the first). Pure: a function of the seed, the round and `previous` only; never touches the main counter.
 */
export function drawPulseEvent(seed: number, round: number, previous: CityPulseEvent | null): CityPulseEvent {
  const k = CITY_PULSE_ROUNDS.indexOf(round);
  if (k < 0) throw new Error(`drawPulseEvent: ${round} is not a City Pulse round`);
  let rng = { seed, counter: PULSE_RNG_COUNTER_BASE + k * PULSE_RNG_COUNTER_STRIDE };
  const excluded: readonly NetworkId[] = previous ? [previous.boosted, previous.suppressed] : [];
  const candidates = NETWORK_IDS.filter((n) => !excluded.includes(n));
  const b = nextInt(rng, candidates.length);
  rng = b.rng;
  const boosted = candidates[b.value]!;
  const rest = candidates.filter((n) => n !== boosted);
  const s = nextInt(rng, rest.length);
  return { round, boosted, suppressed: rest[s.value]! };
}

/**
 * The round boundary's City Pulse step — called from `endRound` (turn.ts) at the documented position (after passive
 * yield), for the round about to start (`upcoming`). Activates the event due at `upcoming` (replacing the previous
 * one) and telegraphs the event due one round later. The two never coincide (rounds 4/7/10 vs 3/6/9).
 */
export function applyCityPulseBoundary(d: Draft, upcoming: number): void {
  if (CITY_PULSE_ROUNDS.includes(upcoming)) {
    // Defensive: the event is always telegraphed a round earlier; draw it now only if that somehow did not happen.
    const event = d.cityPulse.next?.round === upcoming ? d.cityPulse.next : drawPulseEvent(d.rng.seed, upcoming, d.cityPulse.active);
    const replaced = d.cityPulse.active;
    d.cityPulse = { active: event, next: null };
    emit(d, { type: 'CITY_PULSE_ACTIVATED', event, replaced });
  }
  const telegraphRound = upcoming + CITY_PULSE_TELEGRAPH_LEAD_ROUNDS;
  if (CITY_PULSE_ROUNDS.includes(telegraphRound)) {
    // The event immediately before this one is the one active now (or none, for the first).
    const event = drawPulseEvent(d.rng.seed, telegraphRound, d.cityPulse.active);
    d.cityPulse = { active: d.cityPulse.active, next: event };
    emit(d, { type: 'CITY_PULSE_TELEGRAPHED', event });
  }
}
