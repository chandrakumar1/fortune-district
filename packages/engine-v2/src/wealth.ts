/**
 * Net worth query (§25.10, Phase C9). A pure, read-only derived value — no
 * command, no event, no state field. Structurally mirrors internal.ts's
 * other pure query helpers (incomeFor, pledgeValueFor, ...) rather than
 * trade.ts/auction.ts/turn.ts's command-handling shape, since nothing in
 * this slice mutates state; it's kept as its own file (rather than folded
 * into internal.ts) because, unlike those helpers, no other rule module
 * calls it — it exists solely for external consumers (client/server/
 * simulator), the same role v0.1's client-side `netWorthParts` adapter
 * played.
 *
 * The exact consumer-facing shape (an exported function vs. some other API,
 * e.g. a query command) is this slice's own minimum-state choice for an
 * area §25.10 doesn't separately lock — PROVISIONAL, not a locked v0.2
 * rule, matching the same labeling convention used for C8's trade-lifecycle
 * gap decisions (see trade.ts).
 */

import { pledgeValueFor } from './internal.ts';
import type { Credits, GameState, PlayerId } from './types.ts';

/** JSON-safe breakdown of §25.10's `Cash + Current Asset Value + Development Value − Debt`. */
export interface NetWorthBreakdown {
  readonly cash: Credits;
  readonly assetValue: Credits;
  readonly developmentValue: Credits;
  readonly debt: Credits;
  readonly total: Credits;
}

/**
 * §25.10, LOCKED term definitions:
 * - Cash: `player.cash`.
 * - Current Asset Value: for each district the player owns outright, its
 *   fixed tier price (§25.1) — never price paid, never a fluctuating
 *   market value; for a pledged district, its pledge value (`pledgeValueFor`)
 *   instead of the full price, reflecting the market's claim on it (§25.6).
 * - Development Value: the sum of `developmentSpend` standing on each
 *   district the player owns — counted independently of pledge status, per
 *   §25.10's term definition (in practice pledging already auto-liquidates
 *   a district's development first, per §25.6, so this rarely differs from
 *   "unpledged districts only," but the definition itself draws no such
 *   distinction).
 * - Debt: `player.debt` — the one debt-like ledger in v0.2 (§25.10), so
 *   outstanding emergency-credit debt is automatically included.
 *
 * Throws for an unknown `playerId`, matching internal.ts's `playerOf`
 * convention for a caller error rather than a `RuleViolation` — this is a
 * query, not a command, so there is no `ApplyResult` to fail into.
 */
export function netWorthFor(state: GameState, playerId: PlayerId): NetWorthBreakdown {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) throw new Error(`unknown player ${playerId}`);

  let assetValue: Credits = 0;
  let developmentValue: Credits = 0;
  for (const tile of state.board) {
    if (tile.kind !== 'district') continue;
    if (state.ownership[tile.index] !== playerId) continue;
    assetValue += state.pledged[tile.index] ? pledgeValueFor(tile.price) : tile.price;
    developmentValue += state.developmentSpend[tile.index] ?? 0;
  }

  const cash = player.cash;
  const debt = player.debt;
  return { cash, assetValue, developmentValue, debt, total: cash + assetValue + developmentValue - debt };
}
