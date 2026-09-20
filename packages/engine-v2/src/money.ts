/**
 * Integer ₡ arithmetic. Global convention (docs/GAME_DESIGN_V0.2.md §25.3):
 * all monetary values are integers, round down at the end of every
 * calculation. Fractions are numerator/denominator pairs so no floating
 * point is involved.
 */

/** floor(amount × num / den). */
export function fraction(amount: number, num: number, den: number): number {
  return Math.floor((amount * num) / den);
}
