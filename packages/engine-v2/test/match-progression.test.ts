/**
 * End-to-end match-progression coverage for the restored founding pillars
 * (product decision, v0.2 restoration pass): a fixed 12-round match, no
 * elimination, and final net-worth scoring at round 12. Every other
 * engine-v2 test file either constructs a scenario directly (e.g.
 * `inObligation`) or exercises a single mechanic in isolation; this file is
 * the one place a match is actually driven forward, turn by turn, through
 * `applyCommand`/`ADVANCE`/`END_TURN` — never by hand-setting `round`,
 * `phase.kind`, or any other field this file is trying to prove is real.
 * `wealth.test.ts` already covers `netWorthFor`'s formula in isolation;
 * `debt-no-elimination.test.ts` and `emergency-credit.test.ts` already cover
 * the rescue sequence's single-crisis behavior — this file complements
 * those by proving the *integration*: real play -> `endRound`/`endMatch`
 * (turn.ts) -> `MATCH_ENDED.ranking`, and debt surviving real round
 * boundaries, not just a single command.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { STARTING_CASH, TIER_BASE_INCOME, TIER_PRICE, legalCommands, whoseDecision } from '../src/index.ts';
import { active, apply, eventsOf, moveBy, own, patchPlayer, player, started } from './helpers.ts';
import type { GameEvent } from '../src/index.ts';

/** Always lands the active player safely on tile 0 (District Hub, special, inert) — no payment, no purchase, nothing but an ordinary turn passing. */
function safeTurn(id: string, state: ReturnType<typeof started>): { state: ReturnType<typeof started>; events: GameEvent[] } {
  const moved = moveBy(state, 22, 2); // 22 + 2 = 24 % 24 = 0
  const ended = apply(moved.state, { type: 'END_TURN', by: id });
  return { state: ended.state, events: [...moved.events, ...ended.events] };
}

test('match progression: initial state is round 1/turnInRound 0, and real END_TURN commands cross a round boundary (round 1 -> round 2)', () => {
  let s = started(2);
  assert.equal(s.round, 1, 'round starts at 1');
  assert.equal(s.turnInRound, 0, 'turnInRound starts at 0');
  assert.equal(s.phase.kind, 'turn');
  assert.equal(s.players.length, 2);

  const seat0 = s.players.find((p) => p.seat === 0)!.id;
  const seat1 = s.players.find((p) => p.seat === 1)!.id;
  assert.equal(active(s), seat0, 'seat 0 plays first');

  let r = safeTurn(seat0, s);
  s = r.state;
  assert.equal(s.round, 1, 'still round 1 — only one of two seats has gone');
  assert.equal(s.turnInRound, 1);
  assert.equal(active(s), seat1, 'seat 1 is now active');

  r = safeTurn(seat1, s); // the last seat this round
  s = r.state;

  assert.equal(eventsOf(r.events, 'ROUND_ENDED').length, 1);
  assert.equal(eventsOf(r.events, 'ROUND_ENDED')[0]!.round, 1, 'ROUND_ENDED reports the round that just finished');
  assert.equal(s.round, 2, 'round advanced to 2 via real turn-ending commands, never hand-set');
  assert.equal(s.turnInRound, 0, 'turnInRound resets for the new round');
  assert.equal(active(s), seat0, 'seat 0 starts the new round');
});

test("match progression: a full match driven entirely through real commands reaches round 12 and ends — never round 13, every player still present, and a complete ranking tied in seat order", () => {
  let s = started(2);
  const ids = s.players.map((p) => p.id); // already seat order (endMatch's own tie-break assumption)
  let lastEvents: GameEvent[] = [];

  for (let round = 0; round < 12; round++) {
    for (let seat = 0; seat < 2; seat++) {
      const r = safeTurn(active(s), s);
      s = r.state;
      lastEvents = r.events;
    }
  }

  assert.equal(s.round, 12, 'round counter stops at exactly 12, never advances to 13');
  assert.equal(s.phase.kind, 'ended');
  assert.equal(s.players.length, 2, 'both players still present — no elimination ever removes a seat');
  assert.deepEqual(
    s.players.map((p) => p.id).sort(),
    ids.slice().sort(),
    'the same two players, start to finish',
  );
  for (const p of s.players) {
    assert.equal(p.cash, STARTING_CASH, `${p.id} never bought anything, so cash is untouched`);
    assert.equal(p.debt, 0, `${p.id} never incurred any obligation`);
  }

  const ended = eventsOf(lastEvents, 'MATCH_ENDED');
  assert.equal(ended.length, 1, 'exactly one MATCH_ENDED event, emitted once, by the final END_TURN');
  const { winner, ranking } = ended[0]!;
  assert.equal(ranking.length, 2, 'every seated player appears exactly once');
  assert.deepEqual(
    ranking.map((r) => r.player).sort(),
    ids.slice().sort(),
    'the ranking contains the real player IDs, nothing invented',
  );
  assert.ok(
    ranking.every((r) => r.netWorth === STARTING_CASH),
    'nobody ever transacted, so every player ends with identical net worth',
  );
  // Tied net worth must fall back to the engine's own documented tie-break
  // (turn.ts endMatch: Array.prototype.sort is stable, and players is
  // already seat-ordered) — not a rule invented by this test.
  assert.deepEqual(
    ranking.map((r) => r.player),
    ids,
    "tied net worth resolves in seat order — the engine's existing, documented tie-break",
  );
  assert.equal(winner, ids[0], 'first seat wins the tie, per the documented stable-sort tie-break');

  // Round 13 is structurally unreachable: the match is over, no command is legal for anyone.
  assert.deepEqual(legalCommands(s, ids[0]), []);
  assert.deepEqual(legalCommands(s, ids[1]), []);
  assert.equal(whoseDecision(s), null);
});

test('match progression: final net-worth scoring at match end reflects real cash/asset transfers through endMatch — not a direct netWorthFor call', () => {
  let s = started(2);
  const seat0 = s.players.find((p) => p.seat === 0)!.id;
  const seat1 = s.players.find((p) => p.seat === 1)!.id;

  // Round 1, seat 0: buy Haven (tile 1, Living, entry — price 125, income 20).
  let r = moveBy(s, 0, 1); // -> tile 1
  s = r.state;
  r = apply(s, { type: 'BUY_DISTRICT', by: seat0, tileIndex: 1 });
  s = r.state;
  r = apply(s, { type: 'END_TURN', by: seat0 });
  s = r.state;

  // Round 1, seat 1: safe landing — crosses into round 2.
  r = safeTurn(seat1, s);
  s = r.state;
  assert.equal(s.round, 2);

  // Round 2, seat 0: safe landing.
  r = safeTurn(seat0, s);
  s = r.state;

  // Round 2, seat 1: lands exactly on seat 0's now-owned tile 1 and pays the
  // real landing income — the one and only transfer that makes these two
  // players' net worth diverge in this test.
  r = moveBy(s, 0, 1); // -> tile 1, owned by seat0
  s = r.state;
  const paid = eventsOf(r.events, 'INCOME_PAID')[0]!;
  assert.deepEqual(
    { payer: paid.payer, owner: paid.owner, tileIndex: paid.tileIndex, amount: paid.amount },
    { payer: seat1, owner: seat0, tileIndex: 1, amount: TIER_BASE_INCOME.entry },
  );
  assert.equal(eventsOf(r.events, 'OBLIGATION_OPENED').length, 0, 'well under the 25% cap — paid in full, no obligation');
  r = apply(s, { type: 'END_TURN', by: seat1 });
  s = r.state;
  assert.equal(s.round, 3);

  // Rounds 3-12: both players just pass through District Hub — nothing
  // further ever changes either player's cash, assets, or debt again.
  let lastEvents: GameEvent[] = [];
  for (let round = 3; round <= 12; round++) {
    for (const id of [seat0, seat1]) {
      const t = safeTurn(id, s);
      s = t.state;
      lastEvents = t.events;
    }
  }

  assert.equal(s.phase.kind, 'ended');
  assert.equal(s.round, 12);

  // Hand-derived expected values from the constants alone, not by calling
  // netWorthFor — seat0 spent the tier price and got the income back; seat1
  // only ever paid the income.
  const seat0Cash = STARTING_CASH - TIER_PRICE.entry + TIER_BASE_INCOME.entry;
  const seat0NetWorth = seat0Cash + TIER_PRICE.entry; // cash + asset value (fixed tier price, owns outright)
  const seat1NetWorth = STARTING_CASH - TIER_BASE_INCOME.entry; // no assets, debt, or development

  assert.equal(player(s, seat0).cash, seat0Cash);
  assert.equal(s.ownership[1], seat0);

  const ended = eventsOf(lastEvents, 'MATCH_ENDED');
  assert.equal(ended.length, 1);
  const { winner, ranking } = ended[0]!;
  const bySeat0 = ranking.find((r) => r.player === seat0)!;
  const bySeat1 = ranking.find((r) => r.player === seat1)!;
  assert.equal(bySeat0.netWorth, seat0NetWorth, "endMatch's own computation matches the hand-derived cash+asset value");
  assert.equal(bySeat1.netWorth, seat1NetWorth);
  assert.equal(ranking[0]!.player, seat0, 'higher final net worth ranks first — the existing ordering rule, not invented here');
  assert.equal(ranking[1]!.player, seat1);
  assert.equal(winner, seat0);
});

test("match progression: persistent debt created through the real rescue mechanism survives multiple round boundaries unchanged — no compounding, no interest, the player keeps taking normal turns", () => {
  let s = started(2);
  const payer = active(s);
  const owner = s.players.find((p) => p.id !== payer)!.id;

  // Owner owns Foundry (tile 5, Industry, entry — price 125, income 20), so
  // the payer's landing payment there is small and fully predictable.
  s = own(s, owner, 5, 0, 0);
  // The payer has no cash and no districts to liquidate/pledge, and has
  // already used this match's one emergency-credit draw — every rescue
  // option is exhausted before the obligation even opens, so the engine's
  // own closeOrContinueObligation (internal.ts) must convert the full
  // amount straight to persistent debt, automatically, within this single
  // ADVANCE — no further command from this test is needed to create it.
  s = patchPlayer(s, payer, { cash: 0, emergencyCreditUsedThisMatch: true });

  const r = moveBy(s, 0, 5); // -> tile 5, owned by `owner`
  s = r.state;

  const recorded = eventsOf(r.events, 'DEBT_RECORDED')[0]!;
  assert.deepEqual(
    { player: recorded.player, owedTo: recorded.owedTo, amount: recorded.amount },
    { player: payer, owedTo: owner, amount: TIER_BASE_INCOME.entry },
  );
  assert.equal(eventsOf(r.events, 'OBLIGATION_SETTLED').length, 1);
  assert.notEqual(s.phase.kind, 'obligation', 'never left open — the restored no-elimination model always resolves it within the same command');
  assert.equal(s.phase.kind, 'turn', 'the payer resumes their own ordinary turn, not any special state');

  const debtAfterCreation = player(s, payer).debt;
  assert.equal(debtAfterCreation, TIER_BASE_INCOME.entry, 'the full unpayable amount becomes debt, at face value — no multiplier');

  // The payer already used their roll/move this turn (above) — just end it.
  const afterPayerTurn = apply(s, { type: 'END_TURN', by: payer });
  s = afterPayerTurn.state;

  // Play out the rest of this round and two more full rounds with nothing
  // else happening — crossing at least three separate round boundaries
  // with the debt just sitting there the whole time.
  const startRound = s.round;
  let roundEndsSeen = 0;
  while (s.round < startRound + 3) {
    const id = active(s);
    const t = safeTurn(id, s);
    s = t.state;
    roundEndsSeen += eventsOf(t.events, 'ROUND_ENDED').length;

    // The debt must never change, on any single turn, regardless of whose
    // turn it was or whether a round boundary was just crossed.
    assert.equal(player(s, payer).debt, debtAfterCreation, 'debt is flat — never compounds, never silently grows with time');
    // No elimination, ever: the indebted player is never removed, and
    // legalCommands proves they still get real decisions on their own turn.
    assert.ok(
      s.players.some((p) => p.id === payer),
      'the indebted player was never removed',
    );
  }
  assert.ok(roundEndsSeen >= 3, 'crossed at least three real round boundaries, not just one');
  assert.equal(player(s, payer).debt, debtAfterCreation, 'still exactly the original amount after multiple full rounds');

  // The indebted player can still be asked for (and gives) ordinary turn
  // decisions — proving continued, normal participation, not a disguised
  // skip.
  if (active(s) === payer) {
    assert.ok(legalCommands(s, payer).some((c) => c.type === 'ADVANCE' || c.type === 'END_TURN'));
  }
});
