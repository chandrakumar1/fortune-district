/**
 * @fortune-district/simulator/v2 — S9c: the engine-v2 bots and the pieces a live host needs to run them.
 *
 * The package's main entry (`index.ts`) keeps exporting the v0.1 bots unchanged; this subpath is engine-v2 only.
 */

export { createBot, RandomBot, PassiveBot, GreedyBot, StrongGreedyBot } from './bots-v2.ts';
export type { Bot, BotKind, BotView, AuctionBidContext, TradeCandidate, TradeProposalContext, TradeResponseContext } from './bots-v2.ts';
export { generateTradeCandidates } from './runner-v2.ts';
export { decideFromView, stateFromBotView, liveBotSeed } from './live-bot.ts';
export type { LiveDecisionOptions } from './live-bot.ts';
