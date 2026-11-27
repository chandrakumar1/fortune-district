/**
 * diceTumble — S4: minimum dice tumble duration. Pure, Phaser-free decisions so
 * they can be unit-tested; BoardScene owns the actual timer and drawing.
 *
 * On localhost the authoritative roll result can arrive a few milliseconds after
 * the click, which made the tumble flicker rather than roll. The tumble now runs
 * for at least MIN_TUMBLE_MS from the click: a result that arrives earlier is held
 * (the dice keep tumbling) and settled once the minimum is reached; a result that
 * arrives later settles immediately, as before.
 *
 * The settled value is always the authoritative one: when a held result is finally
 * settled, the LATEST authoritative roll is used (in case a newer one arrived while
 * waiting), never a guessed or placeholder value.
 */

/** The tumble runs for at least this long from the click before the dice settle on the real result. */
export const MIN_TUMBLE_MS = 600;

/** The authoritative roll as the board sees it (structurally `DiceRollView` from sessionDisplay.ts). */
export interface AuthoritativeRoll {
  readonly seq: number;
  readonly dice: readonly [number, number];
}

export type SettlePlan = { readonly kind: 'now' } | { readonly kind: 'defer'; readonly delayMs: number };

/**
 * When a new authoritative result arrives: settle now, or keep tumbling for `delayMs` more.
 * `tumbleStartedAt` is the click time of the tumble currently showing, or null when no tumble is showing
 * (e.g. an opponent's roll, or prefers-reduced-motion, where there is no spin to extend). Then it settles now.
 */
export function planSettle(tumbleStartedAt: number | null, now: number, minMs: number = MIN_TUMBLE_MS): SettlePlan {
  if (tumbleStartedAt === null) return { kind: 'now' };
  const remaining = minMs - (now - tumbleStartedAt);
  return remaining > 0 ? { kind: 'defer', delayMs: remaining } : { kind: 'now' };
}

/**
 * The dice to settle on when a held result is finally settled: the latest authoritative roll if it is at least as
 * new as the one that was held, otherwise the held one. Never anything that didn't come from authoritative data.
 */
export function authoritativeSettleDice(latest: AuthoritativeRoll | null, held: AuthoritativeRoll): readonly [number, number] {
  return latest !== null && latest.seq >= held.seq ? latest.dice : held.dice;
}
