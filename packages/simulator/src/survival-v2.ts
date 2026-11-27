/**
 * S21 — SURVIVAL rule set, SIMULATION ONLY (nothing ships; engine-v2, server and client are untouched).
 *
 * Survival: no round limit; play continues until one player remains. A player is ELIMINATED when an obligation is
 * still unpaid after every rescue option is exhausted (liquidate → pledge → emergency credit) — in engine-v2 that is
 * exactly the moment `recordShortfallAsDebt` fires (`DEBT_RECORDED`), so this runner treats that event as bankruptcy.
 * A bot may also CONCEDE (the manual "declare bankrupt"): at its own action step, when its net worth falls below
 * `concedeShare` × the leader's net worth.
 *
 * The frozen engine knows none of this, so this runner drives it exactly like runner-v2 (same decision loop, same bot
 * interfaces — copied rather than shared so the 12-round runner stays byte-for-byte untouched) and applies the
 * survival rules BETWEEN engine steps, by plain state edits:
 *   - no round limit: `GameState.round` follows the real round up to ENGINE_ROUND_CAP (11) and is then held there, so
 *     the engine's round-12 `endMatch` never fires — and (S27c) City Pulse runs exactly as in a normal match: the same
 *     three events at real rounds 4, 7 and 10, the round-10 one then staying active for the rest of the match (the
 *     locked "until the match ends"). (Holding round 6, as before S27c, re-triggered a freshly drawn round-7 event at
 *     every round boundary; holding a non-pulse round instead would silently switch City Pulse off in survival.) The
 *     real round is counted from `ROUND_ENDED` events;
 *   - elimination: the player's districts return to the bank (unowned, undeveloped, unpledged) — or, with
 *     `creditorTakes`, a bankrupt player's districts go to the player owed, exactly as they stand (all pledged by then:
 *     the rescue sequence pledged everything); their pending trades are dropped; their turn is ended with the engine's
 *     own END_TURN (so the next turn, dice and round boundary are the engine's); then they leave the seat order;
 *   - the event log is pruned between steps (every TRADE_* and TURN_ENDED event is kept — S16's no-repeat memory reads
 *     them — plus the latest LOG_KEEP others), since an endless match would otherwise make every engine copy O(n²).
 *
 * The bots' valuation assumes a fixed horizon (`remainingRounds = 12 − round + ½`, strategy-v2.ts). Survival has no
 * horizon, so the round a bot SEES is a separate knob (`horizon`): a fixed number (the bot always believes it is that
 * round), or 'naive' (the real round — what an unmodified bot would see if the engine simply kept counting: the
 * horizon collapses to its ½-round floor from round 12 on).
 *
 * Replays: the state edits are not engine commands, so a survival `commands` list does not replay through the engine.
 */

import { applyCommand, createInitialState, highestBid, legalCommands, netWorthFor, nextMinimumBid, ownsFullNetwork, projectForPlayer, whoseDecision, NETWORK_IDS, ROUND_COUNT } from './engine-v2.ts';
import type { Command, GameEvent, GameState, PlayerId, PlayerView } from './engine-v2.ts';
import type { Bot, TradeResponseContext } from './bots-v2.ts';
import { generateTradeCandidates, valueOf, wouldCompleteNetwork } from './runner-v2.ts';

/** The round the bots SEE by default (`horizon`) — S21's mid-game 6.5-round horizon. (S27c: no longer the engine's round.) */
export const ENGINE_ROUND = 6;
/** S27c: the engine's round follows the real round up to here, then stays — never 12 (endMatch), past every City Pulse boundary. */
export const ENGINE_ROUND_CAP = ROUND_COUNT - 1;
const LOG_KEEP = 300;

/** Server pacing (apps/server/src/match-session.ts, S11–S19), for the real-time estimate of an all-bot table. */
export const PACING = { roll: 1500, buyOrDecline: 900, actions: 700, obligation: 900, auction: 900, trade: 900, landingBase: 670, landingPerTile: 150 } as const;

export interface SurvivalOptions {
  readonly seed: number;
  readonly players: readonly { readonly id: PlayerId; readonly displayName: string }[];
  readonly bots: Readonly<Record<PlayerId, Bot>>;
  /** A bankrupt player's districts go to the player owed (as they stand) instead of the bank. Concessions always go to the bank. */
  readonly creditorTakes?: boolean;
  /** Concede at its own action step when net worth < concedeShare × the leader's. null/undefined: never concede. */
  readonly concedeShare?: number | null;
  /** The round the bots see: a fixed number, or 'naive' (the real round). Default: ENGINE_ROUND. */
  readonly horizon?: number | 'naive';
  /** Generous cap on real rounds. Default 500. */
  readonly maxRounds?: number;
  /** S27c, measurement only: false strips City Pulse from the state after every step (the pre-pulse rules on the same dice). Default true. */
  readonly cityPulse?: boolean;
  /** S27c, measurement only: the engine round cap (default ENGINE_ROUND_CAP). */
  readonly engineRound?: number;
}

export interface Elimination {
  readonly player: PlayerId;
  readonly round: number;
  readonly cause: 'bankrupt' | 'concede';
  readonly ms: number;
}

export interface SurvivalRecord {
  readonly seed: number;
  /** One player remained. False: the round cap was reached first. */
  readonly terminated: boolean;
  readonly winner: PlayerId | null;
  /** The real round in which play stopped (the last elimination, or the cap). */
  readonly rounds: number;
  readonly eliminations: readonly Elimination[];
  /** Net-worth leader among the survivors right after the first elimination (null if nobody was ever eliminated). */
  readonly leaderAtFirstElimination: PlayerId | null;
  readonly networksCompleted: number;
  readonly tradesProposed: number;
  readonly tradesResolved: number;
  readonly auctions: number;
  readonly zeroBidAuctions: number;
  readonly purchases: number;
  readonly declines: number;
  readonly developments: number;
  /** Estimated wall-clock time of the whole match at current all-bot pacing. */
  readonly estimatedMs: number;
  readonly finalState: GameState;
  /** Per-round totals, for diagnosing matches that do not end: landing income paid between players, passive yield paid by the bank. */
  readonly rentByRound: readonly number[];
  readonly yieldByRound: readonly number[];
}

export function runSurvivalMatch(opts: SurvivalOptions): SurvivalRecord {
  let state = createInitialState({ matchId: `survival-${opts.seed}`, seed: opts.seed, players: opts.players });
  const maxRounds = opts.maxRounds ?? 500;
  const horizon = opts.horizon ?? ENGINE_ROUND;
  let round = 1;
  let ms = 0;
  let postLandingFor: { player: PlayerId; steps: number } | null = null;
  const eliminations: Elimination[] = [];
  let leaderAtFirstElimination: PlayerId | null = null;
  let completeKeys = new Set<string>();
  const c = { networksCompleted: 0, tradesProposed: 0, tradesResolved: 0, auctions: 0, zeroBidAuctions: 0, purchases: 0, declines: 0, developments: 0 };
  const rentByRound: number[] = [0];
  const yieldByRound: number[] = [0];

  const pace = (cmd: Command): number => {
    switch (cmd.type) {
      case 'ADVANCE':
        return PACING.roll;
      case 'BUY_DISTRICT':
      case 'DECLINE_DISTRICT':
        return PACING.buyOrDecline;
      case 'LIQUIDATE_DEVELOPMENT':
      case 'PLEDGE_DISTRICT':
      case 'DRAW_EMERGENCY_CREDIT':
        return PACING.obligation;
      case 'ACCEPT_TRADE':
      case 'CANCEL_TRADE':
        return PACING.trade;
      case 'SUBMIT_BID':
      case 'PASS_BID':
        return PACING.auction;
      case 'CLOSE_AUCTION':
        return 0; // all-bot: closes the instant everyone else has dropped out
      default:
        return PACING.actions;
    }
  };

  const absorb = (events: readonly GameEvent[]): void => {
    for (const e of events) {
      if (e.type === 'ROUND_ENDED') {
        round++;
        rentByRound.push(0);
        yieldByRound.push(0);
      } else if (e.type === 'INCOME_PAID') rentByRound[rentByRound.length - 1]! += e.amount;
      else if (e.type === 'PASSIVE_YIELD_PAID') yieldByRound[yieldByRound.length - 1]! += e.amount;
      else if (e.type === 'TRADE_PROPOSED') c.tradesProposed++;
      else if (e.type === 'TRADE_RESOLVED') c.tradesResolved++;
      else if (e.type === 'AUCTION_OPENED') c.auctions++;
      else if (e.type === 'AUCTION_RESOLVED' && e.winner === null) c.zeroBidAuctions++;
      else if (e.type === 'DISTRICT_PURCHASED') c.purchases++;
      else if (e.type === 'DISTRICT_DECLINED') c.declines++;
      else if (e.type === 'DISTRICT_DEVELOPED') c.developments++;
    }
  };

  /** Hold the engine's round below 12; prune the log; count newly completed networks. */
  const settle = (): void => {
    const keep: GameEvent[] = [];
    const log = state.eventLog;
    const cutoff = log.length - LOG_KEEP;
    for (let i = 0; i < log.length; i++) {
      const e = log[i]!;
      if (i >= cutoff || e.type.startsWith('TRADE_') || e.type === 'TURN_ENDED') keep.push(e);
    }
    state = { ...state, round: Math.min(round, opts.engineRound ?? ENGINE_ROUND_CAP), eventLog: keep }; // S27c: the real round, capped below 12
    if (opts.cityPulse === false) state = { ...state, cityPulse: { active: null, next: null } };
    const now = new Set<string>();
    for (const n of NETWORK_IDS) for (const p of state.players) if (ownsFullNetwork(state, p.id, n)) now.add(`${n}:${p.id}`);
    for (const k of now) if (!completeKeys.has(k)) c.networksCompleted++;
    completeKeys = now;
  };

  const step = (cmd: Command): readonly GameEvent[] => {
    const r = applyCommand(state, cmd);
    if (!r.ok) throw new Error(`survival: illegal command ${cmd.type} by ${String(cmd.by)}: ${r.error.code} — ${r.error.message}`);
    // Pacing: the first decision after a bot's move waits for the landing pause (S11), whatever it is.
    let t = pace(cmd);
    if (postLandingFor && cmd.by === postLandingFor.player && cmd.type !== 'ADVANCE') {
      t = Math.max(t, PACING.landingBase + PACING.landingPerTile * postLandingFor.steps);
      postLandingFor = null;
    }
    ms += t;
    const moved = r.events.find((e) => e.type === 'PLAYER_MOVED');
    if (cmd.type === 'ADVANCE' && moved && moved.type === 'PLAYER_MOVED') postLandingFor = { player: moved.player, steps: moved.steps };
    state = r.state;
    absorb(r.events);
    settle();
    return r.events;
  };

  const seenRound = (): number => (horizon === 'naive' ? round : horizon);
  const seen = (s: GameState): GameState => ({ ...s, round: seenRound() });
  const viewFor = (id: PlayerId): PlayerView => {
    const v = projectForPlayer(state, id);
    return { ...v, state: { ...v.state, round: seenRound() } };
  };
  const botOf = (id: PlayerId): Bot => {
    const b = opts.bots[id];
    if (!b) throw new Error(`survival: no bot for ${id}`);
    return b;
  };
  const safeLegal = (actor: PlayerId): readonly Command[] => {
    const legal = legalCommands(state, actor);
    if (state.phase.kind !== 'auction') return legal;
    const cash = state.players.find((p) => p.id === actor)?.cash ?? 0;
    return legal.filter((x) => x.type !== 'SUBMIT_BID' || x.amount <= cash);
  };

  let winner: PlayerId | null = null;

  /** Remove `p` (the active player, at its own action step). Returns true when one player remains. */
  const eliminate = (p: PlayerId, cause: Elimination['cause'], creditor: PlayerId | null): boolean => {
    const survivors = state.players.filter((pl) => pl.id !== p);
    const ownership = { ...state.ownership };
    const development = { ...state.development };
    const developmentSpend = { ...state.developmentSpend };
    const pledged = { ...state.pledged };
    for (const [tile, owner] of Object.entries(ownership)) {
      if (owner !== p) continue;
      const t = Number(tile);
      if (creditor) {
        ownership[t] = creditor; // as it stands — pledged (and so earning nothing) until the creditor recovers it
      } else {
        delete ownership[t];
        delete development[t];
        delete developmentSpend[t];
        pledged[t] = false;
      }
    }
    const pendingTrades = Object.fromEntries(Object.entries(state.pendingTrades).filter(([, t]) => t.proposer !== p && t.counterparty !== p));
    state = { ...state, ownership, development, developmentSpend, pledged, pendingTrades };
    eliminations.push({ player: p, round, cause, ms });
    if (survivors.length === 1) {
      winner = survivors[0]!.id;
      return true;
    }
    step({ type: 'END_TURN', by: p }); // the engine starts the next turn (or ends the round) itself
    const players = state.players.filter((pl) => pl.id !== p).map((pl, seat) => ({ ...pl, seat }));
    const active = state.phase.kind === 'turn' ? state.phase.activePlayer : null;
    const turnInRound = active ? players.find((pl) => pl.id === active)!.seat : 0;
    state = { ...state, players, turnInRound };
    settle();
    if (eliminations.length === 1) {
      let best: PlayerId | null = null;
      let bestWorth = -Infinity;
      for (const pl of state.players) {
        const w = netWorthFor(state, pl.id).total;
        if (w > bestWorth) [best, bestWorth] = [pl.id, w];
      }
      leaderAtFirstElimination = best;
    }
    return false;
  };

  const tradeOffered = new Set<string>();
  step({ type: 'START_MATCH', by: 'host' });
  ms = 0;

  while (state.phase.kind !== 'ended' && round <= maxRounds) {
    // 1. Trade responses first (runner-v2's order: the oldest pending offer).
    const trade = Object.values(state.pendingTrades).sort((a, b) => a.id - b.id)[0];
    if (trade) {
      const responder = trade.counterparty;
      const bot = botOf(responder);
      if (bot.respondToTrade) {
        const ctx: TradeResponseContext = {
          proposer: trade.proposer,
          give: trade.receive,
          receive: trade.give,
          completesNetwork: wouldCompleteNetwork(state, responder, trade.give.districts, trade.receive.districts),
          givingValue: valueOf(seen(state), trade.receive),
          receivingValue: valueOf(seen(state), trade.give),
        };
        step(bot.respondToTrade(viewFor(responder), ctx) ? { type: 'ACCEPT_TRADE', by: responder, tradeId: trade.id } : { type: 'CANCEL_TRADE', by: responder, tradeId: trade.id });
      } else {
        step(bot.decide(viewFor(responder), safeLegal(responder))!);
      }
      continue;
    }

    // 2. Auctions (runner-v2's ascending loop; the runner closes it once nobody but the high bidder can act).
    if (state.phase.kind === 'auction') {
      const phase = state.phase;
      const high = highestBid(phase);
      const order = phase.eligible;
      const startAt = high ? (order.indexOf(high.bidder) + 1) % order.length : 0;
      const respondent = [...order.slice(startAt), ...order.slice(0, startAt)].find((id) => safeLegal(id).length > 0);
      if (!respondent) {
        step({ type: 'CLOSE_AUCTION', by: 'host', tileIndex: phase.tileIndex });
        continue;
      }
      const bot = botOf(respondent);
      if (bot.bid) {
        const cash = state.players.find((p) => p.id === respondent)?.cash ?? 0;
        const minimum = nextMinimumBid(phase);
        const chosen = minimum > cash ? null : bot.bid(viewFor(respondent), { tileIndex: phase.tileIndex, minimumBid: minimum, cash, currentHigh: high?.amount ?? null });
        step(chosen === null ? { type: 'PASS_BID', by: respondent, tileIndex: phase.tileIndex } : { type: 'SUBMIT_BID', by: respondent, tileIndex: phase.tileIndex, amount: chosen });
      } else {
        step(bot.decide(viewFor(respondent), safeLegal(respondent))!);
      }
      continue;
    }

    const who = whoseDecision(state);
    if (who === null || who === 'host') throw new Error(`survival: unexpected decision owner ${String(who)} in ${state.phase.kind}`);

    if (state.phase.kind === 'turn' && state.phase.step.kind === 'actions') {
      // 3. Concede (the manual "declare bankrupt"), checked at the bot's own action step.
      if (opts.concedeShare != null) {
        const mine = netWorthFor(state, who).total;
        const leader = Math.max(...state.players.filter((p) => p.id !== who).map((p) => netWorthFor(state, p.id).total));
        if (mine < opts.concedeShare * leader) {
          if (eliminate(who, 'concede', null)) break;
          continue;
        }
      }
      // 4. One trade proposal per bot per round (S19), from its own action step.
      const key = `${round}:${who}`;
      if (!tradeOffered.has(key)) {
        tradeOffered.add(key);
        const bot = botOf(who);
        if (bot.proposeTrade) {
          const candidates = generateTradeCandidates(state, who, { cashSweeteners: bot.tradeCashSweeteners === true });
          if (candidates.length > 0) {
            const chosen = bot.proposeTrade(viewFor(who), { candidates, humanCounterparties: [] });
            if (chosen !== null && candidates.includes(chosen)) {
              step({ type: 'PROPOSE_TRADE', by: who, counterparty: chosen.counterparty, give: chosen.give, receive: chosen.receive });
              continue;
            }
          }
        }
      }
    }

    const cmd = botOf(who).decide(viewFor(who), safeLegal(who));
    if (!cmd) throw new Error(`survival: bot ${who} returned no decision`);
    const events = step(cmd);

    // 5. Bankruptcy: the rescue sequence ran out with the obligation still unpaid.
    const shortfall = events.find((e) => e.type === 'DEBT_RECORDED');
    if (shortfall && shortfall.type === 'DEBT_RECORDED') {
      if (eliminate(shortfall.player, 'bankrupt', opts.creditorTakes ? shortfall.owedTo : null)) break;
    }
  }

  return {
    seed: opts.seed,
    terminated: winner !== null,
    winner,
    rounds: Math.min(round, maxRounds),
    eliminations,
    leaderAtFirstElimination,
    ...c,
    estimatedMs: ms,
    finalState: state,
    rentByRound,
    yieldByRound,
  };
}
