/**
 * netWorthParts — Phase 4 Slice 2, adapter C.
 *
 * Breaks the authoritative Net Worth formula (packages/engine/src/internal.ts
 * netWorthOf, Kit Part 4: cash + prices paid + upgrades paid − ordinary debt
 * − Credit Line, R9) into displayable parts, without changing or
 * reimplementing the formula: `total` below is computed the same way
 * `computeNetWorth` is, term for term, and the two agree by construction.
 * This is presentation-only decomposition — it adds no new component (no
 * passive income, no other balance) and reads no server/authoritative code.
 */

import type { Credits, GameState, PlayerId, PlayerState } from '../engine.ts';

/** The subset of GameState that the formula actually reads — matches netWorthOf's own parameter shape. */
export type NetWorthSource = Pick<GameState, 'ownership' | 'pricePaid' | 'upgradeSpend'> & {
  readonly players: readonly Pick<PlayerState, 'id' | 'cash' | 'debt' | 'creditLine'>[];
};

export interface NetWorthParts {
  readonly cash: Credits;
  /** Sum of pricePaid over tiles this player currently owns. */
  readonly propertyPrices: Credits;
  /** Sum of upgradeSpend over tiles this player currently owns. */
  readonly upgradeCosts: Credits;
  /** Ordinary, interest-bearing debt. */
  readonly debt: Credits;
  /** Interest-free balance from the Leverage Credit Line (R9). */
  readonly creditLine: Credits;
  /** cash + propertyPrices + upgradeCosts − debt − creditLine. Equals computeNetWorth(state, player). */
  readonly total: Credits;
}

/** Pure: does not mutate `source`. Throws if `player` is not seated, matching netWorthOf. */
export function netWorthParts(source: NetWorthSource, player: PlayerId): NetWorthParts {
  const p = source.players.find((x) => x.id === player);
  if (!p) throw new Error(`unknown player ${player}`);

  let propertyPrices = 0;
  let upgradeCosts = 0;
  for (const [key, owner] of Object.entries(source.ownership)) {
    if (owner !== player) continue;
    const idx = Number(key);
    propertyPrices += source.pricePaid[idx] ?? 0;
    upgradeCosts += source.upgradeSpend[idx] ?? 0;
  }

  const total = p.cash + propertyPrices + upgradeCosts - p.debt - p.creditLine;
  return { cash: p.cash, propertyPrices, upgradeCosts, debt: p.debt, creditLine: p.creditLine, total };
}
