/**
 * cityPulse — S27d: the facts the client shows about City Pulse (head of §25; engine-v2 since S27b), derived from the
 * real view only: the active event, the telegraphed next one, and the event sequence numbers of the latest activation
 * and telegraph (so the board plays each moment exactly once). Pure; no React, no Phaser.
 */
import { PULSE_BOOST, PULSE_SUPPRESS } from '../engine.ts';
import type { CityPulseEvent, CityPulseState, GameEvent, NetworkId } from '../engine.ts';

export interface CityPulseView {
  readonly active: CityPulseEvent | null;
  readonly next: CityPulseEvent | null;
  /** seq of the latest CITY_PULSE_ACTIVATED event (null before round 4). */
  readonly activatedSeq: number | null;
  /** seq of the latest CITY_PULSE_TELEGRAPHED event (null before round 3). */
  readonly telegraphedSeq: number | null;
}

export function cityPulseView(state: CityPulseState | undefined, events: readonly GameEvent[]): CityPulseView {
  let activatedSeq: number | null = null;
  let telegraphedSeq: number | null = null;
  for (let i = events.length - 1; i >= 0 && (activatedSeq === null || telegraphedSeq === null); i--) {
    const e = events[i]!;
    if (e.type === 'CITY_PULSE_ACTIVATED' && activatedSeq === null) activatedSeq = e.seq;
    else if (e.type === 'CITY_PULSE_TELEGRAPHED' && telegraphedSeq === null) telegraphedSeq = e.seq;
  }
  return { active: state?.active ?? null, next: state?.next ?? null, activatedSeq, telegraphedSeq };
}

export type PulseRole = 'boost' | 'suppress';

/** Whether `event` boosts or suppresses `network` (null: neither, or no event). */
export function pulseRoleFor(event: CityPulseEvent | null, network: NetworkId | null): PulseRole | null {
  if (!event || !network) return null;
  if (event.boosted === network) return 'boost';
  if (event.suppressed === network) return 'suppress';
  return null;
}

/** "×1.5" / "×0.6" — from the engine's own exact fractions, so the label can never drift from the rule. */
export function pulseFactorText(role: PulseRole): string {
  const f = role === 'boost' ? PULSE_BOOST : PULSE_SUPPRESS;
  return `×${(f.numerator / f.denominator).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

/** "▲ Technology ×1.5 · ▼ Industry ×0.6" — one line, for history and activity entries. */
export function pulseSummary(event: CityPulseEvent): string {
  return `▲ ${event.boosted} ${pulseFactorText('boost')} · ▼ ${event.suppressed} ${pulseFactorText('suppress')}`;
}
