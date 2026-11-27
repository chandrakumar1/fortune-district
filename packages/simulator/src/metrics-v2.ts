/**
 * Aggregate metrics over a batch of v0.2 matches, computed only from
 * existing `MatchRecord`/`finalState`/`eventLog` data — no new
 * instrumentation, no engine-v2 changes, no reimplemented engine rules
 * (network completion reuses engine-v2's own `ownsFullNetwork`; net worth
 * reuses `netWorthFor`). Every field here is either directly observable
 * from an existing event/state field or a plain derivation of one — see
 * the C13-candidate plan for the source of each.
 *
 * Deliberately NOT included, per that plan:
 * - Trade frequency: current bots never issue PROPOSE_TRADE (it isn't
 *   enumerable via legalCommands, and no bot constructs a command outside
 *   that list — see bots-v2.ts/runner-v2.ts) — this would always read
 *   zero and would measure bot limitations, not game balance.
 * - Wall-clock/"minutes" duration: this engine has no clock and no timer
 *   model (see runner-v2.ts's own header) — only commandCount exists as
 *   an abstract proxy, never relabeled as time.
 * - Mid-match leader/comeback checkpoints: no per-round snapshotting
 *   exists here yet — `GameState.round`/`turnInRound` and `ROUND_ENDED`
 *   do now exist in engine-v2 (restored founding pillars, a fixed
 *   12-round match), but no round-indexed snapshot metric is added in
 *   this cleanup pass; that would be a separate, later task.
 *
 * Removed (simulator-v2 cleanup, no-elimination restoration): this batch
 * used to report `avgPlayerBankruptcies`/`avgTurnsToFirstBankruptcy`,
 * derived from a `PLAYER_BANKRUPT` event that no longer exists in
 * engine-v2's `GameEvent` union — the restored founding pillars replaced
 * elimination with persistent debt (`DEBT_RECORDED`), so no real match can
 * produce that event anymore. Both fields were removed rather than
 * reinterpreted as a debt-based metric; a straightforward
 * `DEBT_RECORDED`-based replacement is possible but is a follow-up design
 * decision, not made in this cleanup pass.
 */

import { NETWORK_IDS, netWorthFor, ownsFullNetwork } from './engine-v2.ts';
import type { GameState, PlayerId } from './engine-v2.ts';
import type { MatchRecord } from './runner-v2.ts';

export interface BatchMetrics {
  readonly matches: number;
  readonly completed: number;
  readonly incomplete: number;
  /** completed / matches. Always reported alongside every completion-dependent metric below, so an incomplete-heavy batch (e.g. passive-heavy bots) is never mistaken for a fully-resolved one. */
  readonly completionRate: number;

  // --- Scoped to completed (reachedEnded === true) matches only ---
  readonly avgCommandsToEnd: number | null;
  readonly minCommandsToEnd: number | null;
  readonly maxCommandsToEnd: number | null;

  // --- Computed over every match, complete or not — describes activity that happened, not match conclusion ---
  readonly avgCommands: number;
  readonly avgObligationsOpened: number;
  readonly avgObligationsSettled: number;
  readonly avgEmergencyCreditDraws: number;
  /** Fraction of (match × player) pairs where that player ever drew emergency credit at least once, across the whole batch. */
  readonly emergencyCreditEverUsedRate: number;
  readonly avgAuctionsOpened: number;
  /** Over resolved auctions only (winner === null ÷ total resolved). 0 if none resolved. */
  readonly zeroBidAuctionRate: number;
  /** Average winningBid / board[tileIndex].price over auctions that had a winner. null if none did. */
  readonly avgWinningBidToListPriceRatio: number | null;
  readonly avgIncomePayments: number;
  /** Average INCOME_PAID amount, over payments that happened. null if there were none. */
  readonly avgIncomePaymentAmount: number | null;

  // --- End-of-match snapshot stats (final GameState only) ---
  readonly avgPropertiesOwnedAtEnd: number;
  readonly avgUnownedAtEnd: number;
  /** Networks (of 6) owned complete and unpledged by any single player, at match end. */
  readonly avgCompleteNetworksAtEnd: number;
  readonly avgCashAtEnd: number;
  readonly avgNetWorthAtEnd: number;
  readonly avgNetWorthSpreadAtEnd: number;
}

export function computeMetrics(records: readonly MatchRecord[]): BatchMetrics {
  const n = records.length;
  if (n === 0) throw new Error('no matches');

  let completed = 0;
  const completedCommandCounts: number[] = [];

  let commandsSum = 0;
  let obligationsOpened = 0;
  let obligationsSettled = 0;
  let emergencyCreditDraws = 0;
  let playersEverUsedCredit = 0;
  let totalPlayerSlots = 0;
  let auctionsOpened = 0;
  let auctionsResolved = 0;
  let zeroBidAuctions = 0;
  let winningBidRatioSum = 0;
  let winningBidRatioCount = 0;
  let incomePayments = 0;
  let incomePaymentAmountSum = 0;

  let ownedAtEndSum = 0;
  let unownedAtEndSum = 0;
  let completeNetworksAtEndSum = 0;
  let cashAtEndSum = 0;
  let netWorthAtEndSum = 0;
  let netWorthSpreadAtEndSum = 0;
  let playerSlotsForCashNetWorth = 0;

  for (const rec of records) {
    const s: GameState = rec.finalState;
    const log = s.eventLog;

    commandsSum += rec.commandCount;
    if (rec.reachedEnded) {
      completed++;
      completedCommandCounts.push(rec.commandCount);
    }

    const creditPlayersThisMatch = new Set<PlayerId>();

    for (const e of log) {
      switch (e.type) {
        case 'OBLIGATION_OPENED':
          obligationsOpened++;
          break;
        case 'OBLIGATION_SETTLED':
          obligationsSettled++;
          break;
        case 'EMERGENCY_CREDIT_DRAWN':
          emergencyCreditDraws++;
          creditPlayersThisMatch.add(e.player);
          break;
        case 'AUCTION_OPENED':
          auctionsOpened++;
          break;
        case 'AUCTION_RESOLVED':
          auctionsResolved++;
          if (e.winner === null) {
            zeroBidAuctions++;
          } else if (e.winningBid !== null) {
            const tile = s.board[e.tileIndex];
            if (tile && tile.kind === 'district') {
              winningBidRatioSum += e.winningBid / tile.price;
              winningBidRatioCount++;
            }
          }
          break;
        case 'INCOME_PAID':
          incomePayments++;
          incomePaymentAmountSum += e.amount;
          break;
        default:
          break;
      }
    }

    playersEverUsedCredit += creditPlayersThisMatch.size;
    totalPlayerSlots += s.players.length;

    const owned = Object.keys(s.ownership).length;
    ownedAtEndSum += owned;
    unownedAtEndSum += 18 - owned;

    let completeNetworksHere = 0;
    for (const network of NETWORK_IDS) {
      if (s.players.some((p) => ownsFullNetwork(s, p.id, network))) completeNetworksHere++;
    }
    completeNetworksAtEndSum += completeNetworksHere;

    const worths = s.players.map((p) => ({ cash: p.cash, nw: netWorthFor(s, p.id).total }));
    for (const w of worths) {
      cashAtEndSum += w.cash;
      netWorthAtEndSum += w.nw;
    }
    playerSlotsForCashNetWorth += worths.length;
    const nwValues = worths.map((w) => w.nw);
    netWorthSpreadAtEndSum += Math.max(...nwValues) - Math.min(...nwValues);
  }

  const avg = (sum: number, count: number): number => (count === 0 ? 0 : sum / count);
  const sorted = (vals: number[]): number[] => [...vals].sort((a, b) => a - b);

  return {
    matches: n,
    completed,
    incomplete: n - completed,
    completionRate: completed / n,

    avgCommandsToEnd: completedCommandCounts.length === 0 ? null : avg(completedCommandCounts.reduce((a, b) => a + b, 0), completedCommandCounts.length),
    minCommandsToEnd: completedCommandCounts.length === 0 ? null : sorted(completedCommandCounts)[0]!,
    maxCommandsToEnd: completedCommandCounts.length === 0 ? null : sorted(completedCommandCounts)[completedCommandCounts.length - 1]!,

    avgCommands: avg(commandsSum, n),
    avgObligationsOpened: avg(obligationsOpened, n),
    avgObligationsSettled: avg(obligationsSettled, n),
    avgEmergencyCreditDraws: avg(emergencyCreditDraws, n),
    emergencyCreditEverUsedRate: totalPlayerSlots === 0 ? 0 : playersEverUsedCredit / totalPlayerSlots,
    avgAuctionsOpened: avg(auctionsOpened, n),
    zeroBidAuctionRate: auctionsResolved === 0 ? 0 : zeroBidAuctions / auctionsResolved,
    avgWinningBidToListPriceRatio: winningBidRatioCount === 0 ? null : winningBidRatioSum / winningBidRatioCount,
    avgIncomePayments: avg(incomePayments, n),
    avgIncomePaymentAmount: incomePayments === 0 ? null : incomePaymentAmountSum / incomePayments,

    avgPropertiesOwnedAtEnd: avg(ownedAtEndSum, n),
    avgUnownedAtEnd: avg(unownedAtEndSum, n),
    avgCompleteNetworksAtEnd: avg(completeNetworksAtEndSum, n),
    avgCashAtEnd: avg(cashAtEndSum, playerSlotsForCashNetWorth),
    avgNetWorthAtEnd: avg(netWorthAtEndSum, playerSlotsForCashNetWorth),
    avgNetWorthSpreadAtEnd: avg(netWorthSpreadAtEndSum, n),
  };
}

export function formatMetrics(m: BatchMetrics): string {
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  const num = (x: number | null, digits = 1): string => (x === null ? 'n/a' : x.toFixed(digits));
  const rows: [string, string][] = [
    ['Matches', `${m.matches}`],
    ['Completed / incomplete', `${m.completed} / ${m.incomplete} (${pct(m.completionRate)})`],
    ['Commands to end (avg/min/max)', `${num(m.avgCommandsToEnd)} / ${num(m.minCommandsToEnd, 0)} / ${num(m.maxCommandsToEnd, 0)}`],
    ['Commands / match (all)', num(m.avgCommands)],
    ['Obligations opened / settled', `${num(m.avgObligationsOpened)} / ${num(m.avgObligationsSettled)}`],
    ['Emergency-credit draws / match', `${num(m.avgEmergencyCreditDraws)} (ever used ${pct(m.emergencyCreditEverUsedRate)})`],
    ['Auctions opened / match', `${num(m.avgAuctionsOpened)} (zero-bid ${pct(m.zeroBidAuctionRate)})`],
    ['Winning bid / list price', num(m.avgWinningBidToListPriceRatio, 2)],
    ['Income payments / match', `${num(m.avgIncomePayments)} (avg ₡${num(m.avgIncomePaymentAmount, 0)})`],
    ['Properties owned / unowned at end', `${num(m.avgPropertiesOwnedAtEnd)} / ${num(m.avgUnownedAtEnd)}`],
    ['Complete networks at end', num(m.avgCompleteNetworksAtEnd, 2)],
    ['Cash at end (avg)', `₡${num(m.avgCashAtEnd, 0)}`],
    ['Net worth at end (avg / spread)', `₡${num(m.avgNetWorthAtEnd, 0)} / ₡${num(m.avgNetWorthSpreadAtEnd, 0)}`],
  ];
  const w = Math.max(...rows.map(([k]) => k.length));
  return rows.map(([k, v]) => `${k.padEnd(w)}  ${v}`).join('\n');
}
