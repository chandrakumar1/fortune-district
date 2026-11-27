/**
 * live-bot — S9c: one live bot decision, computed from the bot's STRIPPED view only.
 *
 * `decideFromView(bot, view, opts)` returns the single next command this bot should submit right now, or null if
 * it owes nothing (or declines to act — the host's own timer is the safety net). It mirrors `runMatch`'s decision
 * order in runner-v2.ts exactly — a trade offer addressed to this bot, then an auction it still owes an answer to,
 * then its own turn / obligation decision (with at most one trade proposal per turn) — but takes nothing except a
 * `BotView`: the player's own projection with the match RNG and seed removed (structurally the server's
 * `projectForClient`). There is no `GameState` parameter, so every bot context below is built from the stripped
 * view by construction, not by convention.
 *
 * The engine helpers used here (`legalCommands`, `whoseDecision`, `generateTradeCandidates`, `validateTradeOffer`
 * via it, `wouldCompleteNetwork`, `valueOf`) take a full `GameState`, so the view is reshaped into one with
 * placeholders for exactly the pieces it never carries — the same reshaping (and the same per-helper safety
 * argument) as the client's own `apps/client/src/adapters/viewToState.ts`:
 *   - `rng` and `config.seed`: fixed placeholders, never the real values. No helper used here reads either.
 *   - `phase.bids` (auction only): S18b — bids are public in the view, so they are real (the `myBid` convenience field
 *     is dropped).
 *   - `pendingTrades` is already exactly what `legalCommands` needs for this bot (offers addressed to it).
 * The rest (`players`, `ownership`, `pledged`, `board`, `phase`) is real, public view data.
 *
 * The returned command is NOT applied here: the host submits it through its normal validated path (MatchSession
 * .submit), exactly like a human's command. Pure — no clock, no I/O; the bot's own RNG is the only state touched.
 */

import { highestBid, legalCommands, nextMinimumBid, whoseDecision } from './engine-v2.ts';
import type { Command, GameState, PlayerId } from './engine-v2.ts';
import type { Bot, BotView, TradeResponseContext } from './bots-v2.ts';
import { generateTradeCandidates, valueOf, wouldCompleteNetwork } from './runner-v2.ts';

/** S14: the view → GameState reshaping now lives in strategy-v2.ts (StrongGreedyBot needs it too); re-exported here unchanged. */
export { stateFromBotView } from './strategy-v2.ts';
import { stateFromBotView } from './strategy-v2.ts';

export interface LiveDecisionOptions {
  /** Whether this bot may use its one trade-proposal opportunity on this call (the host tracks "once per turn"). */
  readonly mayProposeTrade: boolean;
  /** S16: the seats the host knows are human — their acceptance is predicted with the stricter human threshold. */
  readonly humans?: readonly PlayerId[];
}

/** The one next command for `view.viewer`'s bot, or null. See the file header. */
export function decideFromView(bot: Bot, view: BotView, opts: LiveDecisionOptions): Command | null {
  const me = view.viewer;
  const state = stateFromBotView(view);
  const legal = (): readonly Command[] => affordable(state, me, legalCommands(state, me));

  // 1. A trade offer addressed to this bot (the view only ever contains those) — the oldest first, as in runMatch.
  const offer = Object.values(state.pendingTrades)
    .filter((t) => t.counterparty === me)
    .sort((a, b) => a.id - b.id)[0];
  if (offer) {
    const canRespond = legal().some((c) => (c.type === 'ACCEPT_TRADE' || c.type === 'CANCEL_TRADE') && c.tradeId === offer.id);
    if (canRespond) {
      if (bot.respondToTrade) {
        const myGive = offer.receive; // proposer-relative → responder-relative
        const myReceive = offer.give;
        const context: TradeResponseContext = {
          proposer: offer.proposer,
          give: myGive,
          receive: myReceive,
          completesNetwork: wouldCompleteNetwork(state, me, myReceive.districts, myGive.districts),
          givingValue: valueOf(state, myGive),
          receivingValue: valueOf(state, myReceive),
        };
        return bot.respondToTrade(view, context) ? { type: 'ACCEPT_TRADE', by: me, tradeId: offer.id } : { type: 'CANCEL_TRADE', by: me, tradeId: offer.id };
      }
      return pick(bot, view, legal());
    }
  }

  // 2. An auction this bot can still act in (S18b ascending: not dropped out, not holding the high bid).
  if (state.phase.kind === 'auction') {
    const options = legal();
    if (!options.some((c) => c.type === 'SUBMIT_BID' || c.type === 'PASS_BID')) return null;
    const { tileIndex } = state.phase;
    const minimumBid = nextMinimumBid(state.phase);
    if (bot.bid) {
      const cash = state.players.find((p) => p.id === me)?.cash ?? 0;
      if (minimumBid > cash) return { type: 'PASS_BID', by: me, tileIndex };
      const chosen = bot.bid(view, { tileIndex, minimumBid, cash, currentHigh: highestBid(state.phase)?.amount ?? null });
      if (chosen === null) return { type: 'PASS_BID', by: me, tileIndex };
      // An out-of-range amount is a bot bug: decline to act rather than submit it (the auction window still closes).
      if (!Number.isInteger(chosen) || chosen < minimumBid || chosen > cash) return null;
      return { type: 'SUBMIT_BID', by: me, tileIndex, amount: chosen };
    }
    return pick(bot, view, options);
  }

  // 3. This bot's own turn step or obligation.
  if (whoseDecision(state) !== me) return null;
  if (opts.mayProposeTrade && bot.proposeTrade && state.phase.kind === 'turn' && state.phase.step.kind === 'actions') {
    const candidates = generateTradeCandidates(state, me, { cashSweeteners: bot.tradeCashSweeteners === true });
    if (candidates.length > 0) {
      const chosen = bot.proposeTrade(view, { candidates, humanCounterparties: opts.humans ?? [] });
      if (chosen !== null && candidates.includes(chosen)) {
        return { type: 'PROPOSE_TRADE', by: me, counterparty: chosen.counterparty, give: chosen.give, receive: chosen.receive };
      }
    }
  }
  return pick(bot, view, legal());
}

function pick(bot: Bot, view: BotView, legal: readonly Command[]): Command | null {
  if (legal.length === 0) return null;
  return bot.decide(view, legal);
}

/** runner-v2's `safeLegalCommands`: engine-v2's auction branch offers SUBMIT_BID at the minimum without an affordability check (a known engine quirk, left untouched) — filtered here the same way, from the bot's own (public) cash. */
function affordable(state: GameState, me: PlayerId, legal: readonly Command[]): readonly Command[] {
  if (state.phase.kind !== 'auction') return legal;
  const cash = state.players.find((p) => p.id === me)?.cash ?? 0;
  return legal.filter((c) => c.type !== 'SUBMIT_BID' || c.amount <= cash);
}

/**
 * A live bot's own seed, derived from the match seed and its seat so a match is reproducible from its seed alone.
 * (Replays never depend on it — every bot decision is an ordinary logged command — but the bots' own choices stay
 * deterministic for a given match seed.)
 */
export function liveBotSeed(matchSeed: number, playerId: PlayerId): number {
  const seat = Number(playerId.replace(/\D/g, '')) || 0;
  return (Math.imul(matchSeed ^ 0x5bd1e995, 31) + Math.imul(seat, 0x9e3779b1)) >>> 1;
}
