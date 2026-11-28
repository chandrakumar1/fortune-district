/**
 * tradeInsight — S13c: the facts a player needs to judge a trade, from public board data only (`display.board`,
 * `display.boardOwnership`, `display.playerCash`). Pure; no React, no I/O.
 *
 * Network completion uses the engine's own `ownsFullNetwork` (every district of the network owned by the player
 * and none pledged) on a hypothetical ownership map, so "completes a network" here means exactly what the engine
 * means. Validity uses the engine's own `validateTradeOffer`, which reads only `players` (id, cash), `ownership`
 * and `pledged` — all public — so the minimal state built below is exact for it.
 */

import { NETWORK_IDS, districtsOf, ownsFullNetwork, pledgeValueFor, validateTradeOffer } from '../engine.ts';
import type { Board, Credits, GameState, NetworkId, PlayerId, TileIndex } from '../engine.ts';
import type { BoardOwnershipEntry } from './sessionDisplay.ts';

export type OwnershipMap = Readonly<Record<TileIndex, BoardOwnershipEntry>>;

/** What a player sees about one district in a picker or an offer card. */
export interface DistrictFacts {
  readonly tileIndex: TileIndex;
  readonly name: string;
  readonly network: NetworkId;
  readonly level: number;
  readonly price: number;
  /** S26: the district's price tier (entry / growth / premium), shown on its trade card. */
  readonly tier: 'entry' | 'growth' | 'premium';
  readonly owner: PlayerId | null;
  readonly pledged: boolean;
  /** S35: ₡ spent developing it that still stands. */
  readonly developmentSpend: Credits;
  /**
   * S35: what the district is worth to its owner's net worth — exactly the engine's own count in `netWorthFor`
   * (engine-v2 wealth.ts): its price (half, by `pledgeValueFor`, while pledged) plus the development spend. This is
   * what a player gives up in a trade, and what a trade card shows; `price` alone understates a developed district.
   */
  readonly value: Credits;
}

/** S35: one district's share of its owner's net worth, counted the way the engine's `netWorthFor` counts it. */
export function districtValue(price: Credits, pledged: boolean, developmentSpend: Credits): Credits {
  return (pledged ? pledgeValueFor(price) : price) + developmentSpend;
}

/**
 * S35: how a card's "worth ₡X" is made up, in words (the card's hover text) — so a value that differs from the list
 * price on the board says why.
 */
export function valueBreakdown(facts: Pick<DistrictFacts, 'price' | 'pledged' | 'developmentSpend' | 'value'>, symbol: string): string {
  const c = (n: Credits): string => `${symbol}${n.toLocaleString('en-US')}`;
  const base = facts.pledged ? `half its ${c(facts.price)} list price (pledged)` : `list price ${c(facts.price)}`;
  if (!facts.pledged && facts.developmentSpend === 0) return `Worth ${c(facts.value)}: its list price`;
  return `Worth ${c(facts.value)}: ${base}${facts.developmentSpend > 0 ? ` + ${c(facts.developmentSpend)} spent developing` : ''}`;
}

export function districtFacts(board: Board | null, ownership: OwnershipMap | null, tileIndex: TileIndex): DistrictFacts | null {
  const tile = board?.[tileIndex];
  if (!tile || tile.kind !== 'district') return null;
  const entry = ownership?.[tileIndex];
  const pledged = entry?.pledged ?? false;
  const developmentSpend = entry?.developmentSpend ?? 0;
  return {
    tileIndex,
    name: tile.name,
    network: tile.network,
    level: entry?.developmentLevel ?? 0,
    price: tile.price,
    tier: tile.tier,
    owner: entry?.owner ?? null,
    pledged,
    developmentSpend,
    value: districtValue(tile.price, pledged, developmentSpend),
  };
}

/** A network the viewer owns exactly two of — the one missing district, and who holds it (null = unowned). */
export interface NetworkOneAway {
  readonly network: NetworkId;
  readonly owned: readonly TileIndex[];
  readonly missing: TileIndex;
  readonly missingOwner: PlayerId | null;
  /** True when acquiring `missing` would actually complete the network now (the engine requires every district unpledged). */
  readonly completable: boolean;
}

export function networksOneAway(ownership: OwnershipMap | null, viewer: PlayerId | null): NetworkOneAway[] {
  if (!ownership || !viewer) return [];
  const out: NetworkOneAway[] = [];
  for (const network of NETWORK_IDS) {
    const ds = districtsOf(network);
    const owned = ds.filter((i) => ownership[i]?.owner === viewer);
    if (owned.length !== 2) continue;
    const missing = ds.find((i) => ownership[i]?.owner !== viewer)!;
    const missingOwner = ownership[missing]?.owner ?? null;
    const completable = owned.every((i) => !ownership[i]?.pledged) && !ownership[missing]?.pledged;
    out.push({ network, owned, missing, missingOwner, completable });
  }
  return out;
}

/** The districts that would complete one of the viewer's networks if they acquired them — what the board marks. */
export function networkCompletingDistricts(ownership: OwnershipMap | null, viewer: PlayerId | null): ReadonlySet<TileIndex> {
  return new Set(networksOneAway(ownership, viewer).filter((n) => n.completable).map((n) => n.missing));
}

function asEngineMaps(ownership: OwnershipMap): { ownership: Record<TileIndex, PlayerId>; pledged: Record<TileIndex, boolean> } {
  const own: Record<TileIndex, PlayerId> = {};
  const pledged: Record<TileIndex, boolean> = {};
  for (const [k, e] of Object.entries(ownership)) {
    own[Number(k)] = e.owner;
    pledged[Number(k)] = e.pledged;
  }
  return { ownership: own, pledged };
}

/** Networks `player` would newly own complete after gaining `gained` and giving up `given` (the engine's own completeness rule). */
export function networksCompletedFor(board: Board | null, ownership: OwnershipMap | null, player: PlayerId, gained: readonly TileIndex[], given: readonly TileIndex[]): NetworkId[] {
  if (!board || !ownership) return [];
  const before = asEngineMaps(ownership);
  const after = { ownership: { ...before.ownership }, pledged: before.pledged };
  for (const i of given) delete after.ownership[i];
  for (const i of gained) after.ownership[i] = player;
  const touched = new Set<NetworkId>();
  for (const i of gained) {
    const t = board[i];
    if (t && t.kind === 'district') touched.add(t.network);
  }
  return [...touched].filter((n) => ownsFullNetwork(after, player, n) && !ownsFullNetwork(before, player, n));
}

/** One side of a proposed trade as the UI holds it (the wire shape): at most one district, plus cash (0 = none). */
export interface TradeSide {
  readonly district: TileIndex | null;
  readonly cash: number;
}

/** What a trade completes for each party. `give` is the proposer's side, `receive` the counterparty's. */
export function tradeCompletions(board: Board | null, ownership: OwnershipMap | null, proposer: PlayerId, counterparty: PlayerId, give: TradeSide, receive: TradeSide): { readonly forProposer: NetworkId[]; readonly forCounterparty: NetworkId[] } {
  const g = give.district !== null ? [give.district] : [];
  const r = receive.district !== null ? [receive.district] : [];
  return { forProposer: networksCompletedFor(board, ownership, proposer, r, g), forCounterparty: networksCompletedFor(board, ownership, counterparty, g, r) };
}

/** The engine's own verdict on a proposal against current public state: null if valid, else its reason. */
export function proposalProblem(ownership: OwnershipMap | null, playerCash: Readonly<Record<PlayerId, number>> | null, proposer: PlayerId, counterparty: PlayerId, give: TradeSide, receive: TradeSide): string | null {
  if (!ownership || !playerCash) return 'Not available yet.';
  const maps = asEngineMaps(ownership);
  const state = { players: Object.entries(playerCash).map(([id, cash]) => ({ id, cash })), ...maps } as unknown as GameState;
  const toOffer = (s: TradeSide) => ({ districts: s.district !== null ? [s.district] : [], cash: s.cash });
  return validateTradeOffer(state, proposer, counterparty, toOffer(give), toOffer(receive));
}

/**
 * When an offer expires, in words. The engine (turn.ts `endTurn`) lets an offer survive the turn it was proposed in
 * and removes it at the end of the proposer's NEXT turn; `survivedProposerTurnEnd` says whether the first of those
 * turn ends has passed.
 */
export function expiryText(proposerName: string, isYou: boolean, proposerIsActive: boolean, survivedProposerTurnEnd: boolean): string {
  const lastTurnNow = survivedProposerTurnEnd && proposerIsActive;
  if (isYou) return lastTurnNow ? 'Expires when you end this turn' : 'Expires at the end of your next turn';
  return lastTurnNow ? `Expires when ${proposerName} ends this turn` : `Expires at the end of ${proposerName}'s next turn`;
}

/**
 * S19: whether the viewer may propose a trade right now, and if not, why — mirroring the engine's rule. Any player
 * may propose at any step of a turn; never during an obligation (§25.7's guard: no trade while a landing payment is
 * being settled) or an auction. One outstanding offer at a time is the client's S13c lockout (the engine would
 * replace the old one; the panel asks the player to withdraw it first instead).
 */
export type ProposeAvailability = { readonly ok: true } | { readonly ok: false; readonly reason: string | null };

export function proposeAvailability(input: {
  readonly gamePhase: string | null;
  readonly viewer: PlayerId | null;
  readonly obligationPayer: PlayerId | null;
  readonly payerName: string | null;
  readonly hasOutstandingOffer: boolean;
}): ProposeAvailability {
  const { gamePhase, viewer, obligationPayer, payerName, hasOutstandingOffer } = input;
  if (viewer === null) return { ok: false, reason: null };
  if (gamePhase === 'obligation') {
    return { ok: false, reason: obligationPayer === viewer ? 'You can trade once your payment is settled' : `You can trade once ${payerName ?? 'the'} payment is settled` };
  }
  if (gamePhase === 'auction') return { ok: false, reason: 'You can trade once the auction closes' };
  if (gamePhase !== 'turn') return { ok: false, reason: null };
  if (hasOutstandingOffer) return { ok: false, reason: 'One offer at a time — withdraw yours or wait for a reply' };
  return { ok: true };
}

/**
 * S22: trading is not a landing outcome, so pawn movement never hides it. While a pawn is still walking
 * (`landingPending`), Propose stays available whenever `proposeAvailability` allows it. The only thing held is a
 * reason that would reveal where the pawn is about to land: a payment being settled or an auction that the landing
 * itself opened. Those reasons appear once the pawn arrives, with the rest of the landing outcome.
 */
export function proposeControls(availability: ProposeAvailability, gamePhase: string | null, landingPending: boolean): { readonly canPropose: boolean; readonly blockedReason: string | null } {
  if (availability.ok) return { canPropose: true, blockedReason: null };
  const revealsLanding = gamePhase === 'obligation' || gamePhase === 'auction';
  return { canPropose: false, blockedReason: landingPending && revealsLanding ? null : availability.reason };
}

/**
 * S26: why the trade form's Send button is disabled, in plain language — or null when the offer is legal. The common
 * cases are named from the player's side ("Choose a district or cash to give"); anything else falls back to the
 * engine's own verdict (`engineProblem`, from `proposalProblem` → validateTradeOffer), which still gates Send, so the
 * form can never send an offer the server would refuse.
 */
export function proposalBlocker(input: {
  readonly hasCounterparty: boolean;
  readonly give: TradeSide;
  readonly receive: TradeSide;
  readonly myCash: number;
  readonly theirCash: number;
  readonly themName: string;
  readonly engineProblem: string | null;
}): string | null {
  const { give, receive, themName } = input;
  if (!input.hasCounterparty) return 'There is no one to trade with';
  const giveEmpty = give.district === null && give.cash === 0;
  const receiveEmpty = receive.district === null && receive.cash === 0;
  if (giveEmpty && receiveEmpty) return 'Choose what you give and what you want';
  if (giveEmpty) return 'Choose a district or cash to give';
  if (receiveEmpty) return `Choose what you want from ${themName}`;
  if (give.district === null && receive.district === null) return 'A trade needs at least one district — cash can’t be swapped for cash';
  if (give.cash > input.myCash) return `You only have ₡${input.myCash.toLocaleString('en-US')}`;
  if (receive.cash > input.theirCash) return `${themName} only has ₡${input.theirCash.toLocaleString('en-US')}`;
  return input.engineProblem;
}
