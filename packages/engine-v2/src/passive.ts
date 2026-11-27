/**
 * Passive network yield (§25.5 extension — LOCKED, product decision). A
 * player who owns a complete network (`ownsFullNetwork`: all three
 * districts, none pledged) receives a flat credit at `ROUND_ENDED`, based
 * on that network's combined BASE income (`TIER_BASE_INCOME`, §25.1) —
 * never list price, never development- or landing-event-adjusted income.
 * This is a second, independent income channel: it does not use, modify,
 * or interact with the existing +25% landing-income network bonus
 * (`NETWORK_BONUS_MULTIPLIER`, internal.ts's `incomeFor`) — the two simply
 * share the same completion condition.
 *
 * Pure income with no payer: unlike a landing payment, this credits a
 * player's cash with no corresponding debit anywhere else (mirrors how
 * sealed-bid auction proceeds "pay the bank" in reverse — `closeAuction` in
 * auction.ts). It therefore cannot engage the 25% payment cap
 * (`PAYMENT_CAP_MULTIPLIER` only ever gates what a PAYER can be forced to
 * pay), cannot open an `'obligation'`, and cannot trigger emergency credit —
 * none of those mechanisms have any payer-side shortfall to react to here.
 *
 * Called from `endRound` (turn.ts), immediately after `ROUND_ENDED` and
 * before any other round-start processing — see that function's own
 * ordering comment for why this satisfies "before interest accrues" without
 * inventing an interest system that does not exist yet.
 */

import { BOARD, NETWORK_IDS, districtsOf } from './board.ts';
import { PASSIVE_NETWORK_YIELD_MULTIPLIER } from './constants.ts';
import { districtAt, emit, ownsFullNetwork, playerOf } from './internal.ts';
import type { Draft } from './internal.ts';
import { fraction } from './money.ts';
import type { Credits, NetworkId } from './types.ts';

/**
 * ₡ paid once per round to a network's owner: 25% of the network's combined
 * BASE income (§25.1), floored. With the current board (one Entry/Growth/
 * Premium tile per network, base incomes 20/40/65), this is the same
 * ₡31 for every network — but it is computed from the board's own tile
 * data, not hard-coded, so it stays correct if the board ever changes.
 */
export function passiveYieldFor(network: NetworkId): Credits {
  const combinedBaseIncome = districtsOf(network).reduce((sum, idx) => sum + districtAt(BOARD, idx).baseIncome, 0);
  return fraction(combinedBaseIncome, PASSIVE_NETWORK_YIELD_MULTIPLIER.numerator, PASSIVE_NETWORK_YIELD_MULTIPLIER.denominator);
}

/**
 * Pays every network's owner (if any) their passive yield for the round
 * that just ended. A network with no current full owner (unowned, split
 * across players, or suspended by a pledged member — `ownsFullNetwork`)
 * pays nothing for this round. Each eligible network is evaluated
 * independently and paid exactly once — no stacking, no partial-network
 * reward.
 */
export function applyPassiveNetworkYield(d: Draft): void {
  for (const network of NETWORK_IDS) {
    const owner = d.players.find((p) => ownsFullNetwork(d, p.id, network));
    if (!owner) continue;
    const amount = passiveYieldFor(network);
    if (amount <= 0) continue;
    playerOf(d, owner.id).cash += amount;
    emit(d, { type: 'PASSIVE_YIELD_PAID', player: owner.id, network, amount });
  }
}
