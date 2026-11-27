/**
 * @fortune-district/engine-v2 — public entry point.
 *
 * Fortune District v0.2 rules engine, in development. See README.md for
 * scope. Zero runtime dependencies; independent of @fortune-district/engine
 * (v0.1, frozen).
 */

export * from './constants.ts';
export type * from './types.ts';
export { BOARD, NETWORK_IDS, districtsOf } from './board.ts';
export { createRng, nextInt, rollTwoDice, shuffle } from './rng.ts';
export { fraction } from './money.ts';
export {
  incomeFor,
  ownsFullNetwork,
  developmentCostFor,
  canDevelop,
  liquidationRefundFor,
  pledgeValueFor,
  pledgeRecoveryCostFor,
  emergencyCreditDebtFor,
  minimumBidFor,
  forwardDistanceToHub,
  pulseModifierFor,
} from './internal.ts';
export { createInitialState, applyCommand, legalCommands, whoseDecision, hashState } from './engine.ts';
export { highestBid, nextMinimumBid } from './auction.ts';
export { validateTradeOffer } from './trade.ts';
export { passiveYieldFor } from './passive.ts';
export { drawPulseEvent } from './pulse.ts';
export { netWorthFor } from './wealth.ts';
export type { NetWorthBreakdown } from './wealth.ts';
export { projectForPlayer } from './view.ts';
