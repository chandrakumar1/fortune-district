/**
 * Headless v0.2 match runner (Phase C12). A host for engine-v2: it asks
 * bots for decisions and applies them. No wall-clock time is involved —
 * this engine has no clock to involve (ADR-0004). S18b: auctions are ascending
 * and the engine never closes one itself — this runner, standing in for the
 * server's clock, asks players in turn until nobody but the high bidder can act
 * and then issues the host-only CLOSE_AUCTION.
 *
 * Adapted from `runner.ts`'s v0.1 precedent, not copied verbatim: v0.2 has
 * no round concept (no `ROUND_ENDED`, no per-round Net Worth snapshots) and
 * no `TURN_TIMED_OUT` command, so `MatchRecord` carries neither
 * `netWorthByRound` nor `turnSeconds`, and a bot returning "no decision" is
 * a hard error here rather than something converted into a timeout.
 *
 * `reachedEnded` reports whether `finalState.phase.kind === 'ended'` when
 * the run loop stopped. This runner drives the real, unmodified engine-v2
 * rules and never manufactures an `'ended'` state of its own — `maxCommands`
 * is purely a simulator safety/diagnostic cap, not a game-ending rule:
 * hitting it is a normal return (`reachedEnded: false`), never a thrown
 * error and never treated as a match conclusion in its own right. Genuine
 * failures (an illegal command slipping through, an unreachable branch)
 * still throw.
 *
 * As of engine-v2's once-per-match emergency-credit rule (`PlayerState.
 * emergencyCreditUsedThisMatch` — see engine-v2/README.md and OQ-25), a
 * non-passive bot mix — one that actually acquires property, so a real
 * landing-payment obligation can eventually occur — can now reliably reach
 * `'ended'` within a reasonable command budget; see this package's
 * `test/simulator-v2.test.ts` for the regression coverage proving it
 * against the real, tracked engine-v2. A fully passive bot mix is a
 * separate, still-open case: nobody ever acquires property, so no
 * obligation — and therefore no bankruptcy — is ever created, regardless of
 * the emergency-credit rule. That is unaffected by this change and is not
 * addressed here.
 */

import { BOARD, ROUND_COUNT, TRADE_CASH_TIERS, applyCommand, createInitialState, hashState, highestBid, legalCommands, nextMinimumBid, ownsFullNetwork, projectForPlayer, validateTradeOffer, whoseDecision } from './engine-v2.ts';
import type { Command, GameState, NetworkId, PlayerId, Tier, TileIndex, TradeOffer } from './engine-v2.ts';
import { createBot } from './bots-v2.ts';
import type { Bot, BotKind, TradeCandidate, TradeResponseContext } from './bots-v2.ts';
import { applyPulseYield } from './pulse-yield.ts';
import type { PulseYieldModel } from './pulse-yield.ts';

export interface MatchRecord {
  readonly seed: number;
  readonly seatOrder: readonly PlayerId[];
  readonly finalState: GameState;
  readonly commands: readonly Command[];
  readonly commandCount: number;
  readonly finalHash: string;
  /** Whether `finalState.phase.kind === 'ended'` — false means the run stopped at `maxCommands` first. See this file's header comment. */
  readonly reachedEnded: boolean;
}

export interface RunOptions {
  readonly seed: number;
  readonly bots: Readonly<Record<PlayerId, Bot>>;
  readonly players: readonly { readonly id: PlayerId; readonly displayName: string }[];
  /** Safety valve for the run loop — not a game rule. v0.2 has no fixed match length (unlike v0.1's 12-round cap), so this exists purely to fail loudly instead of looping forever if a real bug ever produced a cycle. */
  readonly maxCommands?: number;
  /**
   * S27c (measurement control only): false clears the City Pulse state after every step, so the match plays as if
   * City Pulse did not exist (no event ever active; bots see none). Dice are unchanged either way (S27b), so the same
   * seed with and without City Pulse isolates its effect. A pulse-off record does not replay through the engine.
   */
  readonly cityPulse?: boolean;
  /** S27f, measurement only (pulse-yield.ts): City Pulse also applied to passive yield at this model's rates. A run with it does not `replay`. */
  readonly pulseYield?: PulseYieldModel;
  /**
   * S28, measurement only: the match length in rounds (default the engine's ROUND_COUNT, 12; never fewer). The state
   * carries the REAL round (bots see it); the engine is handed min(real, 11) until the last round and 12 on it, so its
   * round-12 `endMatch` fires at the end of real round `rounds`, and City Pulse runs as engine-v2 schedules it (4, 7,
   * 10 — the round-10 event then in force to the end). `ROUND_ENDED.round` reads 11 past real round 11: count the
   * events, not their field. Pair with strategy-v2 `setMatchRounds` so the bots plan for the same horizon. Not replayable.
   */
  readonly rounds?: number;
  /** S16: seats played by human stand-ins — passed to bots so they predict those players' acceptance with the human threshold. */
  readonly humans?: readonly PlayerId[];
}

/**
 * Would `proposer` end up owning a complete network if they gained
 * `gained` and gave up `given` (each at most one district, per the bounded
 * candidate shapes below)? Computed on a local copy of `ownership` only —
 * never mutates `state`. Shared by all three candidate shapes so network
 * completion is computed once, consistently, rather than per-shape.
 */
export function wouldCompleteNetwork(state: Pick<GameState, 'ownership' | 'pledged'>, proposer: PlayerId, gained: readonly TileIndex[], given: readonly TileIndex[]): boolean {
  const afterOwnership: Record<TileIndex, PlayerId> = { ...state.ownership };
  for (const idx of given) delete afterOwnership[idx];
  for (const idx of gained) afterOwnership[idx] = proposer;

  const touchedNetworks = new Set<NetworkId>();
  for (const idx of gained) {
    const tile = BOARD[idx];
    if (tile && tile.kind === 'district') touchedNetworks.add(tile.network);
  }
  for (const network of touchedNetworks) {
    if (ownsFullNetwork({ ownership: afterOwnership, pledged: state.pledged }, proposer, network)) return true;
  }
  return false;
}

/** Sum of an offer's cash plus each district's own fixed tier price — the same valuation `generateTradeCandidates` already uses for its cash-involving candidates, reused here (not reinvented) so a bot's respondToTrade() can compare value without raw GameState. */
export function valueOf(state: GameState, offer: TradeOffer): number {
  let total = offer.cash;
  for (const idx of offer.districts) {
    const tile = BOARD[idx];
    if (tile && tile.kind === 'district') total += tile.price;
  }
  return total;
}

/**
 * Trading restoration (Network Audit follow-up, isolated experiment):
 * `legalCommands()` never offers `PROPOSE_TRADE` (§25.7's open-ended
 * counterparty/districts/cash parameter space can't be safely enumerated
 * there — see bots-v2.ts's header). This generates a deliberately small,
 * bounded, already-`validateTradeOffer()`-checked candidate list instead,
 * entirely at the simulator boundary: for every other player, one
 * district-for-district swap per (my district × their district) pair, one
 * district-sold-for-cash offer per my district, and one district-bought-
 * with-cash offer per their district — each a single-item-per-side trade,
 * no multi-district bundles, no arbitrary cash amounts (the cash side of a
 * cash-involving candidate is the district's own tier mapped through
 * `TRADE_CASH_TIER_FOR_DISTRICT_TIER` below, not its raw list price — see
 * that mapping's own comment for why the two are not simply interchangeable
 * at the Premium tier; this candidate generator must only ever construct a
 * cash amount that is actually a member of `TRADE_CASH_TIERS`, the engine's
 * own locked contract, reused rather than inventing a separate one). Every
 * candidate is filtered through the engine's own, unchanged
 * `validateTradeOffer()` before being returned — an invalid candidate
 * (unaffordable, pledged, not owned, etc.) is simply never produced.
 *
 * Note on scope (disclosed, not silently assumed): the existing trade
 * mechanism only ever transfers ownership between two real players —
 * `validateTradeOffer` requires every `receive` district to already be
 * owned by the counterparty, so there is no representable "trade for an
 * unowned district" candidate; acquiring an unowned district is what
 * purchase/decline/auction already exist for.
 */

/**
 * Stage 5 (trade cash-tier contract reconciliation): maps a district's own
 * tier to the matching entry in `TRADE_CASH_TIERS`, by tier position (Entry →
 * tier 0, Growth → tier 1, Premium → tier 2) — the same entry/growth/premium
 * ordering `TIER_PRICE`/`TIER_BASE_INCOME` already use in constants.ts, not
 * an independently invented correspondence. This candidate generator's own
 * heuristic ("value a sell/buy candidate at this district's own tier")
 * predates the cash-tier/list-price split; at Entry/Growth the two scales
 * still coincide (₡125/₡250 either way), and at Premium this now correctly
 * produces the current top trade tier (₡400) instead of the stale Premium
 * list price (₡375, no longer a valid trade tier as of Stage 5). This is a
 * simulator-local heuristic mapping, not a new engine rule — the engine
 * itself has no notion of "a district's own cash tier".
 */
const TRADE_CASH_TIER_FOR_DISTRICT_TIER: Readonly<Record<Tier, number>> = { entry: TRADE_CASH_TIERS[0]!, growth: TRADE_CASH_TIERS[1]!, premium: TRADE_CASH_TIERS[2]! };

export interface CandidateOptions {
  /**
   * S14: also offer each straight swap with a cash tier added on either side (district + cash ↔ district, or
   * district ↔ district + cash) — the shape engine-v2 accepts since S13b, so a bot can balance a swap of districts
   * at different price tiers. Off by default: bots that don't ask for it see exactly the original candidate list.
   */
  readonly cashSweeteners?: boolean;
}

export function generateTradeCandidates(state: GameState, proposer: PlayerId, options: CandidateOptions = {}): readonly TradeCandidate[] {
  const candidates: TradeCandidate[] = [];
  if (!state.players.some((p) => p.id === proposer)) return candidates;

  const ownedUnpledgedBy = (owner: PlayerId): { readonly index: TileIndex; readonly cashTier: number }[] =>
    BOARD.filter((t) => t.kind === 'district' && state.ownership[t.index] === owner && !state.pledged[t.index]).map((t) => ({
      index: t.index,
      cashTier: TRADE_CASH_TIER_FOR_DISTRICT_TIER[(t as Extract<typeof t, { kind: 'district' }>).tier],
    }));

  const mine = ownedUnpledgedBy(proposer);

  for (const other of state.players) {
    if (other.id === proposer) continue;
    const theirs = ownedUnpledgedBy(other.id);

    // Straight one-for-one swap, no cash.
    for (const my of mine) {
      for (const their of theirs) {
        const give: TradeOffer = { districts: [my.index], cash: 0 };
        const receive: TradeOffer = { districts: [their.index], cash: 0 };
        if (validateTradeOffer(state, proposer, other.id, give, receive) === null) {
          candidates.push({ counterparty: other.id, give, receive, completesNetwork: wouldCompleteNetwork(state, proposer, [their.index], [my.index]) });
        }
      }
    }

    // S14 (opt-in): the same swaps, balanced with a cash tier on either side.
    if (options.cashSweeteners) {
      for (const my of mine) {
        for (const their of theirs) {
          for (const cash of TRADE_CASH_TIERS) {
            for (const [give, receive] of [
              [{ districts: [my.index], cash }, { districts: [their.index], cash: 0 }],
              [{ districts: [my.index], cash: 0 }, { districts: [their.index], cash }],
            ] as const) {
              if (validateTradeOffer(state, proposer, other.id, give, receive) === null) {
                candidates.push({ counterparty: other.id, give, receive, completesNetwork: wouldCompleteNetwork(state, proposer, [their.index], [my.index]) });
              }
            }
          }
        }
      }
    }

    // Sell one of my districts for cash, at its own fixed trade-cash tier.
    for (const my of mine) {
      const give: TradeOffer = { districts: [my.index], cash: 0 };
      const receive: TradeOffer = { districts: [], cash: my.cashTier };
      if (validateTradeOffer(state, proposer, other.id, give, receive) === null) {
        candidates.push({ counterparty: other.id, give, receive, completesNetwork: false });
      }
    }

    // Buy one of their districts with cash, at its own fixed trade-cash tier.
    for (const their of theirs) {
      const give: TradeOffer = { districts: [], cash: their.cashTier };
      const receive: TradeOffer = { districts: [their.index], cash: 0 };
      if (validateTradeOffer(state, proposer, other.id, give, receive) === null) {
        candidates.push({ counterparty: other.id, give, receive, completesNetwork: wouldCompleteNetwork(state, proposer, [their.index], []) });
      }
    }
  }

  return candidates;
}

export function runMatch(opts: RunOptions): MatchRecord {
  let state = createInitialState({ matchId: `sim-v2-${opts.seed}`, seed: opts.seed, players: opts.players });
  const commands: Command[] = [];
  const max = opts.maxCommands ?? 5000;

  const rounds = opts.rounds ?? ROUND_COUNT;
  if (rounds < ROUND_COUNT) throw new Error(`rounds must be at least ${ROUND_COUNT}`);
  const engineRound = (real: number): number => (real >= rounds ? ROUND_COUNT : Math.min(real, ROUND_COUNT - 1));

  const step = (cmd: Command): void => {
    const r = applyCommand(rounds === ROUND_COUNT ? state : { ...state, round: engineRound(state.round) }, cmd);
    if (!r.ok) throw new Error(`illegal command ${cmd.type} by ${String(cmd.by)}: ${r.error.code} — ${r.error.message}`);
    let stepped = r.state;
    if (rounds !== ROUND_COUNT) {
      const ended = r.events.filter((e) => e.type === 'ROUND_ENDED').length;
      stepped = { ...stepped, round: stepped.phase.kind === 'ended' ? rounds : state.round + ended }; // S28: the real round
    }
    const after = opts.pulseYield ? applyPulseYield(state, stepped, r.events, opts.pulseYield).state : stepped;
    state = opts.cityPulse === false ? { ...after, cityPulse: { active: null, next: null } } : after;
    commands.push(cmd);
  };

  /**
   * §25.8/§25.11 (Phase C11/C12): the bot only ever sees its own redacted
   * `PlayerView`, never raw `GameState` — other players' in-progress
   * auction bids stay hidden from bot decision-making, exactly as from any
   * other consumer.
   */
  const decideFor = (playerId: PlayerId): Command => {
    const bot = opts.bots[playerId];
    if (!bot) throw new Error(`no bot registered for ${playerId}`);
    const view = projectForPlayer(state, playerId);
    const legal = safeLegalCommands(playerId);
    const cmd = bot.decide(view, legal);
    if (cmd === null) {
      throw new Error(`bot for ${playerId} returned no decision, and engine-v2 has no TURN_TIMED_OUT (or equivalent) to fall back to — see bots-v2.ts`);
    }
    return cmd;
  };

  /**
   * A GENUINE, PRE-EXISTING quirk in engine-v2 discovered while building
   * this bridge (not introduced by it, and not changed here — see the C12
   * final report): `legalCommands()`'s `'auction'` branch always offers
   * `SUBMIT_BID` at `minimumBid` without checking whether the actor can
   * actually afford it, unlike every other affordability-gated branch
   * (`BUY_DISTRICT`, `DEVELOP_DISTRICT`, `RECOVER_PLEDGE` all pre-filter by
   * cash). `applyCommand`'s own `auctionCommand` handler correctly rejects
   * an unaffordable `SUBMIT_BID` (§25.8: "a bid can never exceed the
   * bidder's cash", LOCKED) — so the two are inconsistent for this one
   * case. Filtered out here, at the simulator boundary, matching what
   * `legalCommands` already does everywhere else, rather than changing
   * engine-v2 itself (out of this pass's scope) — this is what guarantees
   * instruction 9 ("the simulator must only issue commands accepted by
   * engine-v2") even for this one under-filtered case.
   */
  const safeLegalCommands = (actor: PlayerId): readonly Command[] => {
    const legal = legalCommands(state, actor);
    if (state.phase.kind !== 'auction') return legal;
    const player = state.players.find((p) => p.id === actor);
    const cash = player?.cash ?? 0;
    return legal.filter((c) => c.type !== 'SUBMIT_BID' || c.amount <= cash);
  };

  // Trading restoration: each bot gets at most one proposeTrade() opportunity
  // per ROUND (S19 — trading is no longer confined to the proposer's own
  // turn, so the bot cap is stated per round; bots still take it on their
  // own 'actions' step). Keyed `round:player`.
  const tradeOfferedRounds = new Set<string>();

  while (state.phase.kind !== 'ended') {
    if (commands.length >= max) break; // see reachedEnded / this file's header comment — an expected outcome, not an error

    // Trade response takes priority over everything else once one is
    // pending: whoseDecision() always reports the active player for a
    // 'turn' phase (engine-v2's own design — it never special-cases a
    // pending trade), so the runner must check for this explicitly, the
    // same way it already does for 'auction'. engine-v2's locked trading
    // design (non-blocking, one offer per proposer) now allows more than
    // one pending offer simultaneously (`state.pendingTrades`, keyed by
    // proposer) — this bot-driven runner still resolves one decision per
    // loop iteration, so it picks whichever pending offer has the lowest
    // `id` (the oldest one) each time, a deterministic, bot-behavior-
    // neutral tie-break, not a new strategy.
    //
    // Contamination fix: ACCEPT_TRADE/CANCEL_TRADE were previously left to
    // decide()/legalCommands(), which silently auto-accepted every trade
    // for every bot that ships with this package (see bots-v2.ts's header —
    // none of their decide() chains mention either command, so all fell
    // through to legal[0], always ACCEPT_TRADE). A bot that implements the
    // optional Bot.respondToTrade() now gets an explicit, deliberate
    // decision instead, constructed directly here — mirroring the bid()/
    // proposeTrade() precedent — rather than inheriting that fallback.
    const oldestPendingTrade = Object.values(state.pendingTrades).sort((a, b) => a.id - b.id)[0];
    if (oldestPendingTrade) {
      const trade = oldestPendingTrade;
      const responder = trade.counterparty;
      const responderBot = opts.bots[responder];
      if (!responderBot) throw new Error(`no bot registered for ${responder}`);
      if (responderBot.respondToTrade) {
        // PendingTrade's give/receive are proposer-relative; from the
        // responder's own perspective they're reversed.
        const myGive = trade.receive;
        const myReceive = trade.give;
        const context: TradeResponseContext = {
          proposer: trade.proposer,
          give: myGive,
          receive: myReceive,
          completesNetwork: wouldCompleteNetwork(state, responder, myReceive.districts, myGive.districts),
          givingValue: valueOf(state, myGive),
          receivingValue: valueOf(state, myReceive),
        };
        const view = projectForPlayer(state, responder);
        const accept = responderBot.respondToTrade(view, context);
        step(accept ? { type: 'ACCEPT_TRADE', by: responder, tradeId: trade.id } : { type: 'CANCEL_TRADE', by: responder, tradeId: trade.id });
        continue;
      }
      step(decideFor(responder));
      continue;
    }

    if (state.phase.kind === 'auction') {
      const phase = state.phase;
      // S18b ascending auction, without a clock: players are asked in seat order starting after the current high
      // bidder; each either raises (SUBMIT_BID) or drops out (PASS_BID). Once nobody but the high bidder can act, the
      // runner — the host here, as the server is live — closes it (CLOSE_AUCTION). Terminates: every bid must beat the
      // last and is capped by cash, and a pass is final.
      const high = highestBid(phase);
      const order = phase.eligible;
      const startAt = high ? (order.indexOf(high.bidder) + 1) % order.length : 0;
      const respondent = [...order.slice(startAt), ...order.slice(0, startAt)].find((id) => safeLegalCommands(id).length > 0);
      if (!respondent) {
        step({ type: 'CLOSE_AUCTION', by: 'host', tileIndex: phase.tileIndex });
        continue;
      }
      const respondentBot = opts.bots[respondent];
      if (!respondentBot) throw new Error(`no bot registered for ${respondent}`);
      if (respondentBot.bid) {
        const bidder = state.players.find((p) => p.id === respondent);
        const cash = bidder?.cash ?? 0;
        const minimum = nextMinimumBid(phase);
        const view = projectForPlayer(state, respondent);
        const chosen = minimum > cash ? null : respondentBot.bid(view, { tileIndex: phase.tileIndex, minimumBid: minimum, cash, currentHigh: high?.amount ?? null });
        if (chosen === null) {
          step({ type: 'PASS_BID', by: respondent, tileIndex: phase.tileIndex });
        } else {
          if (!Number.isInteger(chosen) || chosen < minimum || chosen > cash) {
            throw new Error(`bot for ${respondent} returned an invalid bid() amount ${chosen} — must be an integer in [${minimum}, ${cash}]; this is a bug in the bot's bid() implementation, not an engine rejection`);
          }
          step({ type: 'SUBMIT_BID', by: respondent, tileIndex: phase.tileIndex, amount: chosen });
        }
        continue;
      }

      step(decideFor(respondent));
      continue;
    }

    const who = whoseDecision(state);
    if (who === null) throw new Error(`unexpected null decision outside 'auction'/'ended' (phase: ${state.phase.kind})`);

    if (who === 'host') {
      // Only reachable in 'lobby' (whoseDecision's only 'host' case) — the
      // runner issues this directly, not through any bot: 'host' is a
      // system actor, not a simulated player.
      const legal = legalCommands(state, who);
      const cmd = legal[0];
      if (!cmd) throw new Error("host has no legal command in the 'lobby' phase");
      step(cmd);
      continue;
    }

    // Trading restoration (Network Audit follow-up, isolated experiment):
    // at most one proposeTrade() opportunity per bot per round (S19), offered
    // the first time that bot reaches its own 'actions' step in the round.
    // Consumed regardless of outcome, so a decline, or a turn that revisits
    // 'actions' later (e.g. after developing), never offers a second one.
    const tradeKey = state.phase.kind === 'turn' && state.phase.step.kind === 'actions' ? `${state.round}:${state.phase.activePlayer}` : null;
    if (tradeKey !== null && !tradeOfferedRounds.has(tradeKey)) {
      tradeOfferedRounds.add(tradeKey);
      const bot = opts.bots[who];
      if (bot?.proposeTrade) {
        const candidates = generateTradeCandidates(state, who, { cashSweeteners: bot.tradeCashSweeteners === true });
        if (candidates.length > 0) {
          const view = projectForPlayer(state, who);
          const chosen = bot.proposeTrade(view, { candidates, humanCounterparties: opts.humans ?? [] });
          if (chosen !== null) {
            if (!candidates.includes(chosen)) {
              throw new Error(`bot for ${who} returned a proposeTrade() result that wasn't one of the offered candidates — this is a bug in the bot, not an engine rejection`);
            }
            step({ type: 'PROPOSE_TRADE', by: who, counterparty: chosen.counterparty, give: chosen.give, receive: chosen.receive });
            continue;
          }
        }
      }
    }

    step(decideFor(who));
  }

  return {
    seed: opts.seed,
    seatOrder: state.players.map((p) => p.id),
    finalState: state,
    commands,
    commandCount: commands.length,
    finalHash: hashState(state),
    reachedEnded: state.phase.kind === 'ended',
  };
}

/** Replay a recorded command list from its seed; returns the final hash. */
export function replay(seed: number, players: RunOptions['players'], commands: readonly Command[]): string {
  let state = createInitialState({ matchId: `sim-v2-${seed}`, seed, players });
  for (const cmd of commands) {
    const r = applyCommand(state, cmd);
    if (!r.ok) throw new Error(`replay diverged at ${cmd.type}: ${r.error.code}`);
    state = r.state;
  }
  return hashState(state);
}

const IDS = ['p1', 'p2', 'p3', 'p4'] as const;

/** Pure player-list construction — no gameplay logic. Mirrors v0.1's playersFor (batch.ts) exactly. */
export function playersFor(n: number): { id: string; displayName: string }[] {
  return IDS.slice(0, n).map((id, i) => ({ id, displayName: `Player ${i + 1}` }));
}

/** Deterministic per-seat bot construction — mirrors v0.1's botsFor (batch.ts), using v0.2's createBot/BotKind. Bot RNG seeds derive from the match seed so a run is reproducible. */
export function botsFor(kinds: readonly BotKind[], n: number, seed: number): Record<string, Bot> {
  const out: Record<string, Bot> = {};
  playersFor(n).forEach((p, i) => {
    const kind = kinds[i % kinds.length] ?? 'random';
    out[p.id] = createBot(kind, p.id, (seed * 31 + i * 7919) | 0);
  });
  return out;
}
