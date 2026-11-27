/**
 * Phase C12 — v0.2 simulator bridge + bot foundation. Exercises
 * `runner-v2.ts`/`bots-v2.ts`/`engine-v2.ts` against the real engine-v2
 * package, mirroring `simulator.test.ts`'s v0.1 coverage where the
 * underlying engines' shapes actually match, and diverging where they
 * genuinely don't (no rounds, no host-issued auction close, no timeout
 * command — see each file's own header comment).
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { BOARD, createInitialState, minimumBidFor } from '../src/engine-v2.ts';
import type { Command, GameEvent, GameState, PlayerView } from '../src/engine-v2.ts';
import { GreedyBot, PassiveBot, RandomBot, createBot } from '../src/bots-v2.ts';
import type { Bot, TradeCandidate, TradeResponseContext } from '../src/bots-v2.ts';
import { botsFor, generateTradeCandidates, playersFor, replay, runMatch } from '../src/runner-v2.ts';

/** Patches ownership/pledged directly on a fresh lobby-phase state — generateTradeCandidates only reads players/ownership/pledged, so no START_MATCH is needed for these unit tests. */
function own(state: GameState, id: string, tileIndex: number, pledged = false): GameState {
  return { ...state, ownership: { ...state.ownership, [tileIndex]: id }, pledged: { ...state.pledged, [tileIndex]: pledged } };
}

function withCash(state: GameState, id: string, cash: number): GameState {
  return { ...state, players: state.players.map((p) => (p.id === id ? { ...p, cash } : p)) };
}

function eventsOf(events: readonly GameEvent[], type: GameEvent['type']): number {
  return events.filter((e) => e.type === type).length;
}

// ---------------------------------------------------------------------------
// Long-run stability: every reachable phase is navigable without the
// simulator getting stuck (instruction 10/15), over a fixed command budget.
// `reachedEnded` is deliberately NOT asserted here — this test's own
// purpose is phase coverage within a bounded run, independent of whether
// that run happens to conclude; whether a non-passive match reliably
// reaches 'ended' at all is covered separately, and explicitly, below.
// ---------------------------------------------------------------------------

test('v2 runner: drives engine-v2 through a long mixed-bot session without getting stuck, exercising every reachable phase', () => {
  // Bot seed 3, not 1: restoring genuine auction bid-decision freedom
  // (RandomBot.bid()) changes how RandomBot consumes its own seeded RNG
  // during an auction (a real amount draw instead of a 50/50 submit/pass
  // choice), which legitimately changes every later decision drawn from
  // that same RNG stream for the rest of the match. Bot seed 1 no longer
  // happens to purchase anything within budget under the new behavior;
  // seed 3 does, and additionally exercises every other event this test
  // checks (verified directly against the real runner before picking it).
  // S18c: back to bot seed 1. With the 50% opening bid, auctions are cheaper,
  // so seed 3's match no longer happens to open an obligation; seed 1 again
  // exercises every phase checked below (re-verified against the real runner).
  const rec = runMatch({ seed: 1, players: playersFor(2), bots: botsFor(['random', 'random'], 2, 1), maxCommands: 700 });
  // Not asserted as exactly 700: since the once-per-match emergency-credit
  // fix, this particular seed/config now legitimately reaches 'ended'
  // before the cap (previously it always ran the full budget) — see the
  // dedicated reachedEnded regression test below for that guarantee. This
  // test's own concern is phase coverage within the budget, not whether
  // the budget is fully consumed.
  assert.ok(rec.commandCount > 0 && rec.commandCount <= 700, 'ran within the command budget without throwing');
  const log = rec.finalState.eventLog;

  // turn/roll + actions
  assert.ok(eventsOf(log, 'TURN_STARTED') > 0);
  assert.ok(eventsOf(log, 'DICE_ROLLED') > 0);
  // buy_or_decline
  assert.ok(eventsOf(log, 'DISTRICT_PURCHASED') > 0);
  assert.ok(eventsOf(log, 'DISTRICT_DECLINED') > 0);
  // decline-triggered auctions (Phase C10) — every decline opens one, and
  // it resolves back to the SAME player's 'actions' step (engine-v2's own
  // C10 test suite already covers the resume mechanics in depth; here we
  // only need to confirm the simulator actually reaches and drives them).
  assert.ok(eventsOf(log, 'AUCTION_OPENED') > 0);
  assert.equal(eventsOf(log, 'AUCTION_OPENED'), eventsOf(log, 'AUCTION_RESOLVED'), 'every opened auction also resolved');
  // obligation / rescue sequence (§25.6)
  const opened = eventsOf(log, 'OBLIGATION_OPENED');
  const settled = eventsOf(log, 'OBLIGATION_SETTLED');
  assert.ok(opened > 0);
  // No elimination exists in this model (restored founding pillars) — every
  // obligation resolves to OBLIGATION_SETTLED one way or another: either a
  // rescue step covers it in full, or closeOrContinueObligation
  // (internal.ts) auto-converts the remainder to persistent debt
  // (DEBT_RECORDED) once every rescue option is exhausted. There is no
  // other way an obligation can end, so opened and settled must always
  // match exactly — none left dangling.
  assert.equal(opened, settled, 'every obligation settles — either paid off or auto-converted to debt, never left open');
  assert.ok(eventsOf(log, 'DEVELOPMENT_LIQUIDATED') + eventsOf(log, 'DISTRICT_PLEDGED') + eventsOf(log, 'EMERGENCY_CREDIT_DRAWN') > 0, 'the rescue sequence genuinely engaged more than one of its steps');
});

// ---------------------------------------------------------------------------
// Regression (OQ-1 / Phase C13, updated for the no-elimination restoration):
// 'ended' is reached once the match completes its fixed ROUND_COUNT=12
// rounds (turn.ts endRound/endMatch) — not via bankruptcy, which no longer
// exists in this engine. engine-v2's once-per-match emergency-credit rule
// (PlayerState.emergencyCreditUsedThisMatch) still matters here: it bounds
// how many commands a single financial crisis can take to resolve (every
// obligation either gets paid down by a rescue step or auto-converts to
// persistent debt, per closeOrContinueObligation), which keeps a
// non-passive bot mix from stalling somewhere short of round 12. This test
// guards that round-12 completion is still reliably reached within a
// generous diagnostic command budget. It asserts real engine-v2/runner
// behavior only — the simulator never manufactures an 'ended' state, and
// maxCommands here is a diagnostic cap, not a forced conclusion.
// ---------------------------------------------------------------------------

test("v2 runner: a non-passive bot match reaches engine-v2's terminal 'ended' state under the once-per-match emergency-credit rule", () => {
  for (const seed of [1, 2, 3]) {
    const rec = runMatch({ seed, players: playersFor(2), bots: botsFor(['random', 'random'], 2, seed), maxCommands: 3000 });
    assert.equal(rec.reachedEnded, true, `seed ${seed}: expected the match to reach 'ended' well within the 3000-command diagnostic cap`);
    assert.equal(rec.finalState.phase.kind, 'ended', `seed ${seed}: reachedEnded must agree with the real engine-v2 phase, not just report it`);
    assert.ok(rec.commandCount < 3000, `seed ${seed}: concluded before the cap — the cap did not manufacture this outcome`);
  }
});

// ---------------------------------------------------------------------------
// Trading restoration (Network Audit follow-up, isolated experiment)
// superseded the original premise of this section: PassiveBot still never
// proposes a trade (it has no proposeTrade() at all, by design), but
// RandomBot/GreedyBot now genuinely can, via the bounded candidate
// generator in runner-v2.ts — this is the intended, isolated feature this
// task implements, not an accident. Both halves are verified below, not
// assumed.
// ---------------------------------------------------------------------------

test('v2 runner: an all-passive bot match never issues a trade command — PassiveBot has no proposeTrade() and never initiates one', () => {
  const rec = runMatch({ seed: 3, players: playersFor(3), bots: botsFor(['passive', 'passive', 'passive'], 3, 3), maxCommands: 500 });
  const tradeTypes: readonly Command['type'][] = ['PROPOSE_TRADE', 'ACCEPT_TRADE', 'CANCEL_TRADE'];
  for (const cmd of rec.commands) assert.ok(!tradeTypes.includes(cmd.type), `unexpected trade command: ${cmd.type}`);
});

test('v2 runner: a non-passive bot mix can and does genuinely issue PROPOSE_TRADE through the bounded candidate path, resolved via the existing ACCEPT/CANCEL machinery', () => {
  const rec = runMatch({ seed: 3, players: playersFor(3), bots: botsFor(['greedy', 'random', 'passive'], 3, 3), maxCommands: 1500 });
  const proposed = rec.commands.filter((c) => c.type === 'PROPOSE_TRADE').length;
  const accepted = rec.commands.filter((c) => c.type === 'ACCEPT_TRADE').length;
  const cancelled = rec.commands.filter((c) => c.type === 'CANCEL_TRADE').length;
  assert.ok(proposed > 0, 'sanity: this run must actually propose at least one trade');
  assert.equal(accepted + cancelled, proposed, 'every proposed trade is resolved one way or the other through the existing, unmodified ACCEPT_TRADE/CANCEL_TRADE path — never left dangling');
});

// ---------------------------------------------------------------------------
// Determinism / replay
// ---------------------------------------------------------------------------

test('v2 runner: replaying the recorded commands reproduces the final hash', () => {
  const players = playersFor(3);
  const rec = runMatch({ seed: 9, players, bots: botsFor(['random', 'greedy', 'random'], 3, 9), maxCommands: 300 });
  assert.equal(replay(9, players, rec.commands), rec.finalHash);
});

test('v2 runner: the same match seed and the same bot seeds produce an identical result', () => {
  const players = playersFor(3);
  const a = runMatch({ seed: 11, players, bots: botsFor(['greedy', 'random', 'passive'], 3, 11), maxCommands: 300 });
  const b = runMatch({ seed: 11, players, bots: botsFor(['greedy', 'random', 'passive'], 3, 11), maxCommands: 300 });
  assert.equal(a.finalHash, b.finalHash);
  assert.deepEqual(a.commands, b.commands);
});

test("v2 runner: bot RNG does not alter the match's own engine RNG — the very first dice roll depends only on the match seed", () => {
  const players = playersFor(3);
  // Same match seed, deliberately DIFFERENT bot seeds (a completely
  // different seed base, not just botsFor's usual derivation) — if bot
  // decision-making ever consumed GameState.rng, the first roll (which
  // happens synchronously inside START_MATCH/startTurn, before any bot has
  // had a chance to decide anything) would differ between these two runs.
  const a = runMatch({ seed: 42, players, bots: botsFor(['random', 'random', 'random'], 3, 1), maxCommands: 1 });
  const b = runMatch({ seed: 42, players, bots: botsFor(['random', 'random', 'random'], 3, 99999), maxCommands: 1 });
  const firstRoll = (rec: typeof a): unknown => rec.finalState.eventLog.find((e) => e.type === 'DICE_ROLLED');
  assert.deepEqual(firstRoll(a), firstRoll(b));
  assert.deepEqual(a.finalState.rng, b.finalState.rng, "the match's own rng state is identical regardless of which bot seeds were used");
});

test('v2 bots: identical PlayerView + legal command inputs produce deterministic decisions for a given bot seed', () => {
  const view = { viewer: 'p1' } as unknown as PlayerView; // RandomBot's decide() never reads `view` — only `legal` and its own rng
  const legal: readonly Command[] = [
    { type: 'ADVANCE', by: 'p1' },
    { type: 'END_TURN', by: 'p1' },
    { type: 'DECLINE_DISTRICT', by: 'p1', tileIndex: 1 },
  ];
  const botA = new RandomBot(123);
  const botB = new RandomBot(123);
  const decisionsA = [botA.decide(view, legal), botA.decide(view, legal), botA.decide(view, legal)];
  const decisionsB = [botB.decide(view, legal), botB.decide(view, legal), botB.decide(view, legal)];
  assert.deepEqual(decisionsA, decisionsB);
});

// ---------------------------------------------------------------------------
// Auction secrecy (instruction 16): bots must never see another player's
// hidden bid amount. Spy pattern mirrors simulator.test.ts's existing v0.1
// "bots only ever see a PlayerView" test.
// ---------------------------------------------------------------------------

test('v2 runner (S18b): in an ascending auction the bids are public — every bot sees them, plus its own myBid', () => {
  // §25.8 (S18b) supersedes sealed bids: the projection no longer redacts them.
  let sawAuctionPhase = false;
  let leaked = false;
  const players = playersFor(3);
  const bots = botsFor(['random', 'random', 'random'], 3, 5);
  const p1 = bots['p1']!;
  const spy: Bot = {
    name: p1.name,
    decide(view: PlayerView, legal: readonly Command[]) {
      if (view.state.phase.kind === 'auction') {
        sawAuctionPhase = true;
        if (!('bids' in view.state.phase)) leaked = true; // S18b: public
        if (!('myBid' in view.state.phase)) leaked = true;
      }
      return p1.decide(view, legal);
    },
  };
  runMatch({ seed: 5, players, bots: { ...bots, p1: spy }, maxCommands: 400 });
  assert.ok(sawAuctionPhase, 'sanity: this run must actually reach at least one auction for the check above to mean anything');
  assert.equal(leaked, false);
});

test('v2 bots: createBot builds each kind deterministically from its own seed', () => {
  const a = createBot('random', 'p1', 7);
  const b = createBot('random', 'p1', 7);
  const view = { viewer: 'p1' } as unknown as PlayerView;
  const legal: readonly Command[] = [
    { type: 'END_TURN', by: 'p1' },
    { type: 'ADVANCE', by: 'p1' },
  ];
  assert.deepEqual(a.decide(view, legal), b.decide(view, legal));
});

// ---------------------------------------------------------------------------
// Auction bid-decision restoration (Network Audit follow-up). legalCommands()
// itself is untouched — it still only ever offers SUBMIT_BID at the fixed
// minimum (see engine-v2/test/auction.test.ts for that contract). These
// tests cover the new, optional Bot.bid() hook and its wiring in
// runner-v2.ts's auction branch only.
// ---------------------------------------------------------------------------

const view = { viewer: 'p1' } as unknown as PlayerView; // bid() never reads view, same as decide()

test('v2 bots: RandomBot.bid() and GreedyBot.bid() always return an integer in [minimumBid, cash], across a range of contexts', () => {
  const contexts = [
    { tileIndex: 1, minimumBid: 62, cash: 62 }, // cash exactly at the minimum
    { tileIndex: 1, minimumBid: 62, cash: 1500 }, // plenty of headroom
    { tileIndex: 10, minimumBid: 187, cash: 200 }, // narrow headroom
  ];
  for (const context of contexts) {
    const random = new RandomBot(1).bid(view, context);
    const greedy = new GreedyBot('p1').bid(view, context);
    for (const bid of [random, greedy]) {
      assert.notEqual(bid, null, `bid() should not pass when cash (${context.cash}) already covers minimumBid (${context.minimumBid})`);
      assert.ok(Number.isInteger(bid), 'bid must be an integer');
      assert.ok(bid! >= context.minimumBid && bid! <= context.cash, `bid ${bid} out of [${context.minimumBid}, ${context.cash}]`);
    }
  }
});

test('v2 bots: RandomBot.bid() passes (returns null) when cash is below minimumBid — never an invalid bid', () => {
  const bid = new RandomBot(1).bid(view, { tileIndex: 1, minimumBid: 200, cash: 100 });
  assert.equal(bid, null);
});

test('v2 bots: RandomBot.bid() is deterministic for a given seed, across an identical sequence of auction contexts', () => {
  const context = { tileIndex: 1, minimumBid: 62, cash: 1500 };
  const botA = new RandomBot(99);
  const botB = new RandomBot(99);
  const sequenceA = [botA.bid(view, context), botA.bid(view, context), botA.bid(view, context)];
  const sequenceB = [botB.bid(view, context), botB.bid(view, context), botB.bid(view, context)];
  assert.deepEqual(sequenceA, sequenceB);
});

test('v2 bots: GreedyBot.bid() deterministically produces a bid strictly above minimumBid when a quarter of cash clears it — not an accidental random outcome', () => {
  // minimumBid 62 (Haven, half of 125), cash 1500 (starting cash): floor(1500/4) = 375,
  // but capped at the implied list price (minimumBid * 2 = 124) so the bot
  // never overpays for a cheap tile just because it's flush with cash.
  const bid = new GreedyBot('p1').bid(view, { tileIndex: 1, minimumBid: 62, cash: 1500 });
  assert.equal(bid, 124, 'a quarter of cash, floored at the minimum, capped at the implied list price and at cash — pure arithmetic, no RNG involved');
  assert.ok(bid! > 62, 'strictly above the minimum, demonstrated deterministically');
});

test('v2 bots (S18b): a bot without bid() follows legalCommands()\'s minimum — the opening bid, then exactly one more than the current high bid', () => {
  const plainBot: Bot = {
    name: 'plain-fallback',
    decide(_view, legal) {
      return legal.find((c) => c.type === 'SUBMIT_BID') ?? legal.find((c) => c.type === 'PASS_BID') ?? legal[0] ?? null;
    },
  };
  const players = playersFor(2);
  const rec = runMatch({ seed: 22, players, bots: { p1: plainBot, p2: plainBot }, maxCommands: 300 });
  let bids = 0;
  let high: number | null = null;
  for (const e of rec.finalState.eventLog) {
    if (e.type === 'AUCTION_OPENED' || e.type === 'AUCTION_RESOLVED') high = null;
    if (e.type !== 'BID_SUBMITTED') continue;
    bids++;
    const tile = BOARD[e.tileIndex];
    if (!tile || tile.kind !== 'district') throw new Error(`expected a district tile at ${e.tileIndex}`);
    assert.equal(e.amount, high === null ? minimumBidFor(tile.price) : high + 1, `tile ${e.tileIndex}: the opening bid, or one more than the high bid`);
    high = e.amount;
  }
  assert.ok(bids > 0, 'sanity: this run must actually place at least one bid');
});

// ---------------------------------------------------------------------------
// Trading restoration (Network Audit follow-up, isolated experiment).
// legalCommands() itself is untouched — PROPOSE_TRADE is still never
// offered there (see engine-v2/test/trade.test.ts for that contract).
// These tests cover only the new, optional Bot.proposeTrade() hook, the
// bounded candidate generator (generateTradeCandidates, runner-v2.ts), and
// its wiring into the main loop.
// ---------------------------------------------------------------------------

function twoPlayerState(): GameState {
  return createInitialState({ matchId: 'trade-test', seed: 1, players: playersFor(2) });
}

test('v2 trading: generateTradeCandidates produces exactly the three bounded shapes — swap, sell-for-cash, buy-with-cash — never a multi-district bundle', () => {
  let s = twoPlayerState();
  const [proposer, counterparty] = s.players.map((p) => p.id) as [string, string];
  s = own(s, proposer, 1); // Haven, entry, price 125
  s = own(s, counterparty, 5); // Foundry, entry, price 125

  const candidates = generateTradeCandidates(s, proposer);
  assert.equal(candidates.length, 3, 'exactly one swap, one sell, one buy — no combinatorial explosion for a single district on each side');
  for (const c of candidates) {
    assert.ok(c.give.districts.length <= 1 && c.receive.districts.length <= 1, 'no multi-district bundle on either side');
  }
  assert.ok(candidates.some((c) => c.give.districts[0] === 1 && c.receive.districts[0] === 5 && c.give.cash === 0 && c.receive.cash === 0), 'the straight swap candidate exists');
  assert.ok(candidates.some((c) => c.give.districts[0] === 1 && c.receive.cash === 125 && c.receive.districts.length === 0), 'the sell-for-cash candidate exists, priced at the tile\'s own fixed tier price');
  assert.ok(candidates.some((c) => c.give.cash === 125 && c.receive.districts[0] === 5 && c.give.districts.length === 0), 'the buy-with-cash candidate exists, priced at the tile\'s own fixed tier price');
});

test('v2 trading (Stage 5): a Premium-tier district\'s cash candidates use the ₡400 trade-cash tier, not its own ₡375 list price', () => {
  let s = twoPlayerState();
  const proposer = s.players[0]!.id;
  const premiumTile = BOARD.find((t) => t.kind === 'district' && t.tier === 'premium')!;
  assert.equal(premiumTile.kind === 'district' ? premiumTile.price : null, 375, 'sanity: the Premium list price is still ₡375, unchanged by Stage 5');
  s = own(s, proposer, premiumTile.index);

  const candidates = generateTradeCandidates(s, proposer);
  const sellForCash = candidates.find((c) => c.give.districts[0] === premiumTile.index && c.receive.districts.length === 0);
  assert.ok(sellForCash, 'a sell-for-cash candidate is produced for a Premium district (the counterparty can afford ₡400 from starting cash)');
  assert.equal(sellForCash?.receive.cash, 400, 'priced at the current top trade-cash tier, not the stale ₡375 list price');
});

test('v2 trading: invalid candidates are never generated — an unaffordable sell is excluded, and a pledged district removes every candidate that touches it', () => {
  let s = twoPlayerState();
  const [proposer, counterparty] = s.players.map((p) => p.id) as [string, string];
  s = own(s, proposer, 1); // price 125
  s = own(s, counterparty, 5); // price 125
  s = withCash(s, counterparty, 50); // cannot afford to buy proposer's district (125)

  const affordabilityFiltered = generateTradeCandidates(s, proposer);
  assert.equal(affordabilityFiltered.length, 2, 'the sell-for-cash candidate is excluded — the counterparty cannot afford it');
  assert.ok(!affordabilityFiltered.some((c) => c.receive.cash === 125 && c.receive.districts.length === 0), 'specifically, no sell-for-cash candidate remains');
  assert.ok(affordabilityFiltered.some((c) => c.give.districts[0] === 1 && c.receive.districts[0] === 5), 'the cash-free swap is unaffected by the counterparty\'s low cash');

  let pledged = own(twoPlayerState(), proposer, 1);
  pledged = own(pledged, counterparty, 5, true); // pledged
  const pledgeFiltered = generateTradeCandidates(pledged, proposer);
  assert.equal(pledgeFiltered.length, 1, 'only the sell-my-own-district-for-cash candidate remains — nothing touching the pledged district');
  assert.ok(pledgeFiltered.every((c) => !c.give.districts.includes(5) && !c.receive.districts.includes(5)), 'no candidate references the pledged district on either side');
});

test('v2 bots: RandomBot.proposeTrade() is deterministic for a given seed, across an identical candidate list', () => {
  const candidate: TradeCandidate = { counterparty: 'p2', give: { districts: [1], cash: 0 }, receive: { districts: [5], cash: 0 }, completesNetwork: false };
  const context = { candidates: [candidate] };
  const botA = new RandomBot(55);
  const botB = new RandomBot(55);
  const sequenceA = [botA.proposeTrade(view, context), botA.proposeTrade(view, context), botA.proposeTrade(view, context)];
  const sequenceB = [botB.proposeTrade(view, context), botB.proposeTrade(view, context), botB.proposeTrade(view, context)];
  assert.deepEqual(sequenceA, sequenceB);
});

test('v2 bots: RandomBot.proposeTrade() can produce the valid candidate (not just decline) when one exists', () => {
  const candidate: TradeCandidate = { counterparty: 'p2', give: { districts: [1], cash: 0 }, receive: { districts: [5], cash: 0 }, completesNetwork: false };
  const context = { candidates: [candidate] };
  const results = Array.from({ length: 20 }, (_, seed) => new RandomBot(seed).proposeTrade(view, context));
  assert.ok(results.some((r) => r === candidate), 'at least one seed must actually pick the candidate, not always decline');
  assert.ok(
    results.every((r) => r === null || r === candidate),
    'every result is either the offered candidate verbatim or a decline — never anything invented',
  );
});

test('v2 bots: GreedyBot.proposeTrade() prefers a network-completing candidate even when it is not first in the list', () => {
  const nonCompleting: TradeCandidate = { counterparty: 'p2', give: { districts: [1], cash: 0 }, receive: { districts: [5], cash: 0 }, completesNetwork: false };
  const completing: TradeCandidate = { counterparty: 'p2', give: { districts: [2], cash: 0 }, receive: { districts: [23], cash: 0 }, completesNetwork: true };
  const chosen = new GreedyBot('p1').proposeTrade(view, { candidates: [nonCompleting, completing] });
  assert.equal(chosen, completing, 'the network-completing candidate is preferred regardless of list order');
});

test('v2 bots: PassiveBot has no proposeTrade() at all — never a candidate for the runner to call', () => {
  assert.equal(new PassiveBot().proposeTrade, undefined);
});

// ---------------------------------------------------------------------------
// Trade-response correction (contamination fix): the original trading pass
// left ACCEPT_TRADE/CANCEL_TRADE to decide()'s legal[0] fallback, which
// silently auto-accepted every trade for every bot this package ships —
// inflating a measured network-completion experiment. These tests cover
// the explicit Bot.respondToTrade() each bot now implements instead.
// ---------------------------------------------------------------------------

const unfavorableContext: TradeResponseContext = {
  proposer: 'p2',
  give: { districts: [], cash: 200 },
  receive: { districts: [], cash: 50 },
  completesNetwork: false,
  givingValue: 200,
  receivingValue: 50,
};

const favorableNonCompletingContext: TradeResponseContext = {
  proposer: 'p2',
  give: { districts: [], cash: 50 },
  receive: { districts: [], cash: 200 },
  completesNetwork: false,
  givingValue: 50,
  receivingValue: 200,
};

const networkCompletingContext: TradeResponseContext = {
  proposer: 'p2',
  give: { districts: [1], cash: 0 },
  receive: { districts: [23], cash: 0 },
  completesNetwork: true,
  givingValue: 125,
  receivingValue: 375, // deliberately a WORSE cash trade, to prove network completion overrides raw value
};

test('v2 bots: PassiveBot.respondToTrade() always rejects — never auto-accepts, even a favorable or network-completing offer', () => {
  const bot = new PassiveBot();
  assert.equal(bot.respondToTrade(view, favorableNonCompletingContext), false);
  assert.equal(bot.respondToTrade(view, networkCompletingContext), false);
  assert.equal(bot.respondToTrade(view, unfavorableContext), false);
});

test('v2 bots: RandomBot.respondToTrade() is deterministic for a given seed, and can produce both accept and reject across different seeds', () => {
  const botA = new RandomBot(42);
  const botB = new RandomBot(42);
  const sequenceA = [botA.respondToTrade(view, unfavorableContext), botA.respondToTrade(view, unfavorableContext), botA.respondToTrade(view, unfavorableContext)];
  const sequenceB = [botB.respondToTrade(view, unfavorableContext), botB.respondToTrade(view, unfavorableContext), botB.respondToTrade(view, unfavorableContext)];
  assert.deepEqual(sequenceA, sequenceB, 'same seed, same sequence of decisions');

  const resultsAcrossSeeds = Array.from({ length: 10 }, (_, seed) => new RandomBot(seed).respondToTrade(view, unfavorableContext));
  assert.ok(resultsAcrossSeeds.some((r) => r === true), 'at least one seed must accept');
  assert.ok(resultsAcrossSeeds.some((r) => r === false), 'at least one seed must reject — not a constant');
});

test('v2 bots: GreedyBot.respondToTrade() does not blindly accept every trade — it rejects an obviously unfavorable offer', () => {
  assert.equal(new GreedyBot('p1').respondToTrade(view, unfavorableContext), false);
});

test('v2 bots: GreedyBot.respondToTrade() accepts a trade that completes one of its networks, even when it looks like a bad cash trade', () => {
  assert.equal(new GreedyBot('p1').respondToTrade(view, networkCompletingContext), true, 'network completion is treated as a concrete benefit on its own, overriding raw value comparison');
});

test('v2 bots: GreedyBot.respondToTrade() accepts a non-network trade when it is strictly favorable by value', () => {
  assert.equal(new GreedyBot('p1').respondToTrade(view, favorableNonCompletingContext), true);
});

test('v2 runner: every proposed trade still resolves to exactly one of ACCEPT_TRADE/CANCEL_TRADE under the corrected response behavior — nothing is left pending', () => {
  const rec = runMatch({ seed: 7, players: playersFor(3), bots: botsFor(['greedy', 'random', 'random'], 3, 7), maxCommands: 3000 });
  const proposed = rec.commands.filter((c) => c.type === 'PROPOSE_TRADE').length;
  const accepted = rec.commands.filter((c) => c.type === 'ACCEPT_TRADE').length;
  const cancelled = rec.commands.filter((c) => c.type === 'CANCEL_TRADE').length;
  assert.ok(proposed > 0, 'sanity: this run must actually propose at least one trade');
  assert.equal(accepted + cancelled, proposed, 'every proposal resolves — none left pending');
  assert.ok(cancelled > 0, 'with the fix in place, at least one trade is genuinely rejected in a non-passive mix — not an unconditional accept-everything run');
});

test('v2 runner: a bot without proposeTrade() never has PROPOSE_TRADE constructed on its behalf (fallback preserved)', () => {
  const rec = runMatch({ seed: 3, players: playersFor(3), bots: botsFor(['passive', 'passive', 'passive'], 3, 3), maxCommands: 500 });
  assert.equal(rec.commands.filter((c) => c.type === 'PROPOSE_TRADE').length, 0);
});

test('v2 runner: proposeTrade() is offered at most once per turn — total PROPOSE_TRADE commands never exceed total turns taken', () => {
  const rec = runMatch({ seed: 7, players: playersFor(3), bots: botsFor(['greedy', 'random', 'random'], 3, 7), maxCommands: 3000 });
  const proposed = rec.commands.filter((c) => c.type === 'PROPOSE_TRADE').length;
  const turns = eventsOf(rec.finalState.eventLog, 'TURN_STARTED');
  assert.ok(proposed > 0, 'sanity: this run must actually propose at least one trade');
  assert.ok(proposed <= turns, `at most one proposal per turn: ${proposed} proposals over ${turns} turns`);
});

test('v2 runner (S18b): with bid()-enabled bots, every auction bid beats the last, players re-bid when outbid, and every auction the run finished was closed', () => {
  const players = playersFor(3);
  const rec = runMatch({ seed: 33, players, bots: botsFor(['greedy', 'random', 'random'], 3, 33), maxCommands: 600 });
  // Reaching this line at all already proves no invalid bid was ever built —
  // runner-v2.ts throws loudly before calling applyCommand otherwise.
  assert.ok(rec.commandCount > 0);
  const log = rec.finalState.eventLog;
  const opened = eventsOf(log, 'AUCTION_OPENED');
  const resolved = eventsOf(log, 'AUCTION_RESOLVED');
  assert.ok(opened - resolved <= 1, 'every auction was closed (at most one still open when the run hit its command cap)');
  let high: number | null = null;
  let bids = 0;
  let rebid = false;
  const bidders = new Set<string>();
  for (const e of log) {
    if (e.type === 'AUCTION_OPENED' || e.type === 'AUCTION_RESOLVED') {
      high = null;
      bidders.clear();
      continue;
    }
    if (e.type !== 'BID_SUBMITTED') continue;
    bids++;
    const tile = BOARD[e.tileIndex];
    if (!tile || tile.kind !== 'district') throw new Error(`expected a district tile at ${e.tileIndex}`);
    assert.ok(e.amount >= minimumBidFor(tile.price), 'never below the opening bid');
    if (high !== null) assert.ok(e.amount > high, 'every bid beats the last');
    if (bidders.has(e.bidder)) rebid = true;
    bidders.add(e.bidder);
    high = e.amount;
  }
  assert.ok(bids > 0, 'sanity: at least one bid was placed in this run');
  assert.ok(rebid, 'players re-bid after being outbid');
});
