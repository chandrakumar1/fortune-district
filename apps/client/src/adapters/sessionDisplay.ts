/**
 * sessionDisplay — Phase 4 Slice 4/5, adapter D. Rewritten for Stage 4
 * (engine-v2 client migration) against the real v2 `ClientPlayerView`.
 *
 * Removed outright (no v2 engine concept to read, confirmed against
 * packages/engine-v2/src/types.ts): City Pulse (`cityPulse`, boosted/
 * suppressed networks), Leverage (`creditLine`, `leverageTokens`,
 * `USE_LEVERAGE_TOKEN`), the `exchangeDiscount`/`pulseRelayAvailable`
 * TurnStep flags. These are RETAINED PRODUCT FEATURES per
 * docs/GAME_DESIGN_V0.2.md — their absence here reflects only that
 * engine-v2 has no implementation to read from yet, not a product decision;
 * see the Stage 4 report for the explicit confirmation. `PlayerState` also
 * has no `connected` field at all in engine-v2 (presence lives entirely
 * outside GameState, confirmed in Stage 3) — nothing to read here either.
 *
 * Added (net-new v2 concepts, no v0.1 analog): `pledged` per-district state,
 * the `'obligation'` rescue phase, and bounded trading (`pendingTrades`).
 * Trade visibility follows the LOCKED rule exactly as the engine redacts it
 * ("pending offers: recipient only") — `incomingTradeOffers` reads
 * `state.pendingTrades` directly (already scoped to offers where the viewer
 * is the counterparty), while `myPendingTrade` is derived from the viewer's
 * own `TRADE_PROPOSED`/`TRADE_CANCELLED`/`TRADE_RESOLVED` events instead,
 * since `state.pendingTrades` never contains the viewer's OWN offer back to
 * them (the engine's own `projectForPlayer` redacts it) — see
 * `viewToState.ts`'s header and `packages/engine-v2/src/view.ts` for why.
 * This is not a workaround: `TRADE_PROPOSED` is on the viewer's own public
 * event log regardless of this redaction, so the proposer's own `tradeId`
 * is legitimately, authoritatively known to them without needing it echoed
 * back through the projected state.
 *
 * No I/O, no React, no timers, no RNG — a plain data-in/data-out function,
 * so it is testable the same way viewToState/eventsSince are.
 */

import { DEVELOPMENTS_PER_TURN, canDevelop, legalCommands as computeLegalCommands, developmentCostFor, highestBid, incomeFor, netWorthFor, nextMinimumBid, ownsFullNetwork, validateTradeOffer } from '../engine.ts';
import type { Board, Command, Credits, DevelopmentLevel, GameEvent, NetworkId, PendingTrade, PlayerId, TileIndex } from '../engine.ts';
import type { Deadline, PresencePlayer, RejectedMessage, RematchPresence } from '../protocol.ts';
import type { ConnectionState, SessionSnapshot } from '../net/session.ts';
import { viewToState } from './viewToState.ts';
import { latestPaymentMoment, moneyMoves } from './moments.ts';
import { cityPulseView } from './cityPulse.ts';
import type { CityPulseView } from './cityPulse.ts';
import type { MoneyMove, PaymentMoment } from './moments.ts';

export interface OwnedProperty {
  readonly tileIndex: TileIndex;
  readonly name: string;
  readonly network: NetworkId;
  readonly price: Credits;
  readonly developmentLevel: number;
  /** True iff the viewer owns every district in this network (ownsFullNetwork) — real, not inferred from developmentLevel. */
  readonly completedNetwork: boolean;
  readonly pledged: boolean;
}

/**
 * The current auction, if one is open. S18b: auctions are ascending and open — every bid is public, so the current
 * high bid and who holds it are shown to everyone; the server's clock (`deadline` kind 'auction', reset by each bid)
 * closes it.
 */
export interface AuctionView {
  readonly tileIndex: TileIndex;
  readonly eligible: readonly PlayerId[];
  /** The opening bid (half the list price, §25.8). */
  readonly minimumBid: Credits;
  readonly passed: readonly PlayerId[];
  readonly myBid: Credits | null;
  /** The current high bid and its holder, or null before the first bid. */
  readonly highBid: { readonly bidder: PlayerId; readonly amount: Credits } | null;
  /** The least the next bid must be: the opening bid, then one more than the high bid. */
  readonly nextBid: Credits;
}

/** Most-recent-last, capped — a raw pool for the UI to curate down to a short "meaningful" activity feed from, without holding the whole match log. */
const RECENT_EVENTS_LIMIT = 20;

export interface PendingProperty {
  readonly tileIndex: TileIndex;
  readonly name: string;
  readonly network: NetworkId;
  readonly price: Credits;
}

/** The most recent real DICE_ROLLED event — both individual die values, straight from the authoritative engine, never generated client-side. */
export interface DiceRollView {
  readonly seq: number;
  readonly player: PlayerId;
  readonly dice: readonly [number, number];
}

/** One real ranking entry from the engine's own `MATCH_ENDED` event — descending Net Worth, ties kept in seat order. Never recomputed client-side. */
export interface MatchRankingEntry {
  readonly player: PlayerId;
  readonly netWorth: Credits;
}

/** The match's real, authoritative final result — present iff the engine's own `MATCH_ENDED` event has actually been emitted (`phase.kind === 'ended'`). `ranking[0]` is the winner; there is no separate winner field on the real event, so none is invented here either. */
export interface MatchResultView {
  readonly ranking: readonly MatchRankingEntry[];
}

/**
 * What developing ONE specific owned district by one more level would actually cost/yield right now — both numbers
 * come straight from the real engine functions (`developmentCostFor`, `incomeFor`), called on the viewer's own
 * reshaped state. `incomeAfter` is `incomeFor` called against a hypothetical next state with this ONE tile's
 * development level bumped by exactly one — not a new formula, the same real authoritative function, on the same
 * real board/ownership state, with the one field the real DEVELOP_DISTRICT command would itself change already
 * applied. Never sent anywhere; presentation only.
 */
export interface DevelopmentPreview {
  readonly cost: Credits;
  readonly currentIncome: Credits;
  readonly incomeAfter: Credits;
}

/**
 * S12: one row of the develop list — every district the viewer could develop on this action step, affordable or
 * not. `command` is the engine's own legal DEVELOP_DISTRICT for it (null when the engine does not offer one — in
 * practice, not enough cash: `legalCommands` lists a development only when `cash >= cost`). Levels, cost and income
 * come from the engine's own helpers (`developmentCostFor`, `incomeFor`), never invented here.
 */
export interface DevelopOption {
  readonly tileIndex: TileIndex;
  readonly name: string;
  readonly network: NetworkId;
  readonly level: DevelopmentLevel;
  readonly nextLevel: DevelopmentLevel;
  readonly cost: Credits;
  readonly currentIncome: Credits;
  readonly incomeAfter: Credits;
  readonly command: Extract<Command, { type: 'DEVELOP_DISTRICT' }> | null;
}

/** The real passive-network-yield or landing-income payment most recently emitted for the viewer, if any — straight from the event log, never computed client-side. */
export interface IncomeEventView {
  readonly seq: number;
  readonly payer: PlayerId | null;
  readonly owner: PlayerId;
  readonly amount: Credits;
  readonly tileIndex: TileIndex | null;
}

/** One owned tile, for ANY player — not just the viewer (ownership/development/pledge are public; see OwnedProperty's own doc comment for the viewer-only equivalent used by the HUD list). Feeds the Phaser board (boardData.ts), which needs every player's holdings, not only the viewer's. */
export interface BoardOwnershipEntry {
  readonly owner: PlayerId;
  readonly developmentLevel: number;
  /** ownsFullNetwork for `owner`, real — computed the same way as OwnedProperty.completedNetwork, just for whichever player actually owns this tile. */
  readonly completedNetwork: boolean;
  readonly pledged: boolean;
  /** S35: ₡ spent developing this district that still stands (`GameState.developmentSpend`, public) — part of its net-worth value. */
  readonly developmentSpend: Credits;
}

/** The real, authoritative rescue sequence the payer is currently facing (`Phase.kind === 'obligation'`) — see docs/GAME_DESIGN_V0.2.md §25.6. The UI never auto-selects a resolution: `SessionDisplay.legalCommandList` already carries the exact, strictly-ordered set of legal LIQUIDATE_DEVELOPMENT/PLEDGE_DISTRICT/DRAW_EMERGENCY_CREDIT commands for this phase — this view only supplies the contextual numbers (who owes what, to whom, for landing where). */
export interface ObligationView {
  readonly payer: PlayerId;
  readonly owedTo: PlayerId;
  readonly tileIndex: TileIndex;
  readonly amountRemaining: Credits;
}

/** The bounded shape of one side of a trade, as the wire protocol represents it — never an array, never arbitrary cash. */
export interface TradeOfferView {
  readonly tileIndex: TileIndex | null;
  readonly cash: Credits;
}

/** The viewer's own currently-outstanding trade offer, if any — derived from the viewer's own public event log (TRADE_PROPOSED/CANCELLED/RESOLVED), NOT from `state.pendingTrades` (which never contains the proposer's own offer back to them — LOCKED: "recipient only"). See this file's own header for why this is not a workaround. */
export interface MyPendingTradeView {
  readonly tradeId: number;
  readonly counterparty: PlayerId;
  readonly give: TradeOfferView;
  readonly receive: TradeOfferView;
  /** S13c: present (true) once the offer has outlived the turn it was proposed in — it expires at the end of the proposer's next turn. Absent before that. */
  readonly survivedProposerTurnEnd?: true;
}

/** One trade offer addressed TO the viewer (they are the counterparty) — straight from `state.pendingTrades`, already correctly scoped by the engine's own redaction. */
export interface IncomingTradeOfferView {
  readonly tradeId: number;
  readonly proposer: PlayerId;
  readonly give: TradeOfferView;
  readonly receive: TradeOfferView;
  /**
   * S11: why this offer can no longer be honoured against the CURRENT state. The engine's
   * own `validateTradeOffer` — exactly the re-check `ACCEPT_TRADE` runs — over public view data only (players' cash,
   * ownership, pledges). An offer stays in `pendingTrades` until answered or expired even after a district changes
   * hands, so a present reason means Accept would be refused: the UI shows the offer as expired instead. Absent
   * while the offer is still valid.
   */
  readonly expiredReason?: string;
  /** S13c: straight from the view's `PendingTrade.survivedProposerTurnEnd` — present (true) once the offer has outlived its first turn. */
  readonly survivedProposerTurnEnd?: true;
}

export interface SessionDisplay {
  readonly connectionState: ConnectionState;
  readonly playerId: PlayerId | null;
  readonly roomPhase: 'lobby' | 'playing' | 'finished' | null;
  readonly creator: PlayerId | null;
  readonly players: Readonly<Record<PlayerId, PresencePlayer>> | null;
  /** S30: a rematch being gathered after the match finished (presence), or null. Optional so hand-built displays in tests stay valid. */
  readonly rematch?: RematchPresence | null;
  /** The engine's own phase.kind for the viewer's projected state ('lobby' | 'turn' | 'obligation' | 'auction' | 'ended'), null before any VIEW has arrived. */
  readonly gamePhase: string | null;
  readonly activePlayer: PlayerId | null;
  /** The active player's current TurnStep kind — only meaningful while gamePhase === 'turn'. Lets the UI show buy/decline vs. post-move actions vs. the initial roll without re-deriving it from legalCommandList. */
  readonly turnStep: 'roll' | 'buy_or_decline' | 'actions' | null;
  /** The district currently being decided on (turnStep === 'buy_or_decline'), looked up from the real board — null otherwise. */
  readonly pendingProperty: PendingProperty | null;
  readonly round: number | null;
  readonly turnInRound: number | null;
  readonly deadline: Deadline | null;
  readonly cash: Credits | null;
  readonly netWorth: Credits | null;
  /** Ordinary, persistent (flat, non-compounding — v0.2 Core Rule Decisions point 5) debt. The real, single `PlayerState.debt` field — never redacted (confirmed: only `rng` and in-flight auction bids / proposer-side pending-trade entries are stripped). */
  readonly debt: Credits | null;
  /** Every seated player's current cash (public — projectForPlayer never redacts another player's PlayerState). */
  readonly playerCash: Readonly<Record<PlayerId, Credits>> | null;
  /** Every seated player's current debt — same public visibility as playerCash. */
  readonly playerDebt: Readonly<Record<PlayerId, Credits>> | null;
  /** Every seated player's current owned-tile count (public, same reasoning as playerCash) — used for opponents' compact cards, which show a count only, never their full holdings. */
  readonly propertyCounts: Readonly<Record<PlayerId, number>> | null;
  readonly ownedProperties: readonly OwnedProperty[] | null;
  /** Every currently-owned tile, for every player — real, public state (ownership/development/pledge are never redacted). Powers the Phaser board's ownership/development/pledge rendering for opponents too, not just the viewer. Absent key = unowned. */
  readonly boardOwnership: Readonly<Record<TileIndex, BoardOwnershipEntry>> | null;
  /** Every seated player's current board position — real, public state (PlayerState.position is never redacted). Null until a match has actually started (no positions exist in the lobby). */
  readonly playerPositions: Readonly<Record<PlayerId, TileIndex>> | null;
  readonly auction: AuctionView | null;
  /** The real, authoritative rescue sequence the viewer is facing, or null when gamePhase !== 'obligation' or the viewer is not the payer. */
  readonly obligation: ObligationView | null;
  readonly myPendingTrade: MyPendingTradeView | null;
  readonly incomingTradeOffers: readonly IncomingTradeOfferView[] | null;
  /** The full board (24 tiles), for looking up any tileIndex named/priced in a legal command — real, non-fabricated. */
  readonly board: Board | null;
  /** The most recent events (newest last), capped at RECENT_EVENTS_LIMIT — straight from the real, append-only eventLog. */
  readonly recentEvents: readonly GameEvent[] | null;
  /** The most recent DICE_ROLLED event in the whole match, if any. Never generated client-side. Note: engine-v2 emits DICE_ROLLED at TURN START (`startTurn`), before the player rolls — so this is the upcoming roll, not the last move. */
  readonly lastDiceRoll: DiceRollView | null;
  /**
   * S5: the dice of the most recent real PLAYER_MOVED event (the ADVANCE that actually moved a pawn), keyed by that
   * event's own `seq`. This is what drives the board's dice-result presentation: it arrives in the SAME update as
   * the position change it caused, so the dice settle and the pawn walk are sequenced off one signal. Never
   * generated client-side.
   */
  readonly lastMoveRoll: DiceRollView | null;
  /** The real MATCH_ENDED ranking, or null until the match has actually ended (gamePhase === 'ended'). */
  readonly matchResult: MatchResultView | null;
  /** One real DevelopmentPreview per tileIndex that currently has a legal DEVELOP_DISTRICT command. Empty/absent keys simply mean developing that tile isn't legal right now. */
  readonly developmentPreviews: Readonly<Record<TileIndex, DevelopmentPreview>> | null;
  /**
   * S12: the develop list for the viewer's own action step (board order), including districts they cannot afford
   * right now. Empty when it is not their action step, they have used this turn's development, or nothing they own
   * can go higher; null if not computable.
   */
  readonly developOptions: readonly DevelopOption[] | null;
  /** The most recent real income payment (INCOME_PAID or PASSIVE_YIELD_PAID) the viewer was involved in, or null if none has happened yet this match. */
  readonly lastIncomeEvent: IncomeEventView | null;
  /** S17: the most recent landing payment (any players) — paid now, left owed by the 25% cap, and what became debt (moments.ts). */
  readonly paymentMoment: PaymentMoment | null;
  /** S18: the most recent player-to-player money transfers the viewer was party to (newest last, up to 12) — the client toasts each once. */
  readonly moneyMoves: readonly MoneyMove[] | null;
  /** S27d: City Pulse — the active event, the telegraphed next one, and the seqs of the latest activation / telegraph (null before the match starts). */
  readonly cityPulse: CityPulseView | null;
  /**
   * Distinct legal command types for the viewer, or null if not yet computable (no envelope, no playerView, or
   * viewer not seated). A `SUBMIT_BID` whose amount the viewer cannot actually afford is filtered out of both this
   * and `legalCommandList` — `legalCommands()`'s own 'auction' branch does not check affordability (a documented
   * engine-v2 quirk, already worked around identically server-side and in the simulator), so the client must not
   * blindly offer a bid it already knows will be rejected.
   */
  readonly legalCommandTypes: readonly Command['type'][] | null;
  /** The full concrete legal-command list for the viewer (each already carries its own tileIndex/amount/tradeId) — one UI control per entry, no target picker needed. Same null cases and SUBMIT_BID affordability filter as legalCommandTypes. */
  readonly legalCommandList: readonly Command[] | null;
  readonly lastRejected: RejectedMessage | null;
}

function activePlayerOf(phase: { readonly kind: string; readonly activePlayer?: PlayerId; readonly payer?: PlayerId }): PlayerId | null {
  if (phase.kind === 'turn') return phase.activePlayer ?? null;
  if (phase.kind === 'obligation') return phase.payer ?? null;
  return null;
}

function toOfferView(offer: { readonly districts: readonly TileIndex[]; readonly cash: Credits }): TradeOfferView {
  return { tileIndex: offer.districts[0] ?? null, cash: offer.cash };
}

/** S11: `validateTradeOffer` against the viewer's reshaped state (see IncomingTradeOfferView.expiredReason). It reads only `players`, `ownership` and `pledged` — all public, real view data — so it agrees with the server's ACCEPT re-check. */
function incomingOfferExpiredReason(view: Parameters<typeof viewToState>[0], trade: PendingTrade): string | null {
  try {
    return validateTradeOffer(viewToState(view).state, trade.proposer, trade.counterparty, trade.give, trade.receive);
  } catch {
    return null; // never hide a real offer because of a display-side failure — the server's verdict stays final
  }
}

/**
 * S13c: the viewer's own outstanding offer, followed through its exact lifecycle in the viewer's own public event
 * log — never `state.pendingTrades`, which the engine redacts to the RECIPIENT only, so the proposer's own offer is
 * never in it (view.ts, LOCKED "pending offers: recipient only").
 *
 * Tracked by trade id, mirroring the engine exactly:
 *   - TRADE_PROPOSED by the viewer opens it (a newer proposal first emits TRADE_CANCELLED for the old one);
 *   - TRADE_CANCELLED or TRADE_RESOLVED for THAT trade id closes it — whoever cancelled (a recipient's decline too);
 *   - expiry is silent (turn.ts `endTurn` emits no event): an offer made on the viewer's own turn survives the
 *     viewer's first TURN_ENDED after proposing and is removed at the second; S19: an offer made during ANOTHER
 *     player's turn (trade.ts `proposeTrade` starts it already flagged) is removed at the viewer's first TURN_ENDED;
 *   - MATCH_ENDED voids every pending offer (turn.ts `endMatch`).
 * CLIENT-SIDE COUPLING: the expiry step mirrors `endTurn`'s rule; if that rule changes, this must change with it.
 * (Before S13c this scanned backwards and only cleared on a cancel BY the viewer or a resolve, so a recipient's
 * decline or a silent expiry left a stale "You offered…" card and hid the propose form for the rest of the match.)
 */
function findMyPendingTrade(events: readonly GameEvent[], viewer: PlayerId): MyPendingTradeView | null {
  let open: { readonly view: MyPendingTradeView; turnEnds: number } | null = null;
  let activeNow: PlayerId | null = null; // whose turn it is, from TURN_STARTED
  for (const e of events) {
    if (e.type === 'TURN_STARTED') activeNow = e.player;
    if (e.type === 'TRADE_PROPOSED' && e.proposer === viewer) {
      // S19: proposed off-turn → already past its "proposing turn" (one turn end counted).
      open = { view: { tradeId: e.tradeId, counterparty: e.counterparty, give: toOfferView(e.give), receive: toOfferView(e.receive) }, turnEnds: activeNow === viewer ? 0 : 1 };
    } else if (open && (e.type === 'TRADE_CANCELLED' || e.type === 'TRADE_RESOLVED') && e.tradeId === open.view.tradeId) {
      open = null;
    } else if (open && e.type === 'TURN_ENDED' && e.player === viewer) {
      open.turnEnds++;
      if (open.turnEnds >= 2) open = null;
    } else if (e.type === 'MATCH_ENDED') {
      open = null;
    }
  }
  if (!open) return null;
  return open.turnEnds === 1 ? { ...open.view, survivedProposerTurnEnd: true } : open.view;
}

/** Pure. Never throws — a `legalCommands` failure (e.g. viewer not yet seated) degrades to `legalCommandTypes`/`legalCommandList: null` rather than crashing the display. */
export function deriveSessionDisplay(snapshot: SessionSnapshot): SessionDisplay {
  const envelope = snapshot.envelope;
  const view = envelope?.playerView ?? null;

  let gamePhase: string | null = null;
  let activePlayer: PlayerId | null = null;
  let turnStep: 'roll' | 'buy_or_decline' | 'actions' | null = null;
  let pendingProperty: PendingProperty | null = null;
  let round: number | null = null;
  let turnInRound: number | null = null;
  let cash: Credits | null = null;
  let netWorth: Credits | null = null;
  let debt: Credits | null = null;
  let playerCash: Readonly<Record<PlayerId, Credits>> | null = null;
  let playerDebt: Readonly<Record<PlayerId, Credits>> | null = null;
  let propertyCounts: Readonly<Record<PlayerId, number>> | null = null;
  let ownedProperties: readonly OwnedProperty[] | null = null;
  let boardOwnership: Readonly<Record<TileIndex, BoardOwnershipEntry>> | null = null;
  let playerPositions: Readonly<Record<PlayerId, TileIndex>> | null = null;
  let auction: AuctionView | null = null;
  let obligation: ObligationView | null = null;
  let myPendingTrade: MyPendingTradeView | null = null;
  let incomingTradeOffers: readonly IncomingTradeOfferView[] | null = null;
  let board: Board | null = null;
  let recentEvents: readonly GameEvent[] | null = null;
  let lastDiceRoll: DiceRollView | null = null;
  let lastMoveRoll: DiceRollView | null = null;
  let matchResult: MatchResultView | null = null;
  let developmentPreviews: Readonly<Record<TileIndex, DevelopmentPreview>> | null = null;
  let developOptions: readonly DevelopOption[] | null = null;
  let lastIncomeEvent: IncomeEventView | null = null;
  let paymentMoment: PaymentMoment | null = null;
  let recentMoneyMoves: readonly MoneyMove[] | null = null;
  let cityPulse: CityPulseView | null = null;
  let legalCommandTypes: readonly Command['type'][] | null = null;
  let legalCommandList: readonly Command[] | null = null;

  if (view) {
    const state = view.state;
    gamePhase = state.phase.kind;
    activePlayer = activePlayerOf(state.phase);
    if (state.phase.kind === 'turn') {
      turnStep = state.phase.step.kind;
      if (state.phase.step.kind === 'buy_or_decline') {
        const tile = state.board[state.phase.step.tileIndex];
        if (tile && tile.kind === 'district') pendingProperty = { tileIndex: tile.index, name: tile.name, network: tile.network, price: tile.price };
      }
    } else if (state.phase.kind === 'obligation') {
      obligation = { payer: state.phase.payer, owedTo: state.phase.owedTo, tileIndex: state.phase.tileIndex, amountRemaining: state.phase.amountRemaining };
    } else if (state.phase.kind === 'auction') {
      auction = { tileIndex: state.phase.tileIndex, eligible: state.phase.eligible, minimumBid: state.phase.minimumBid, passed: state.phase.passed, myBid: state.phase.myBid, highBid: highestBid(state.phase), nextBid: nextMinimumBid(state.phase) };
    }
    round = state.round;
    turnInRound = state.turnInRound;
    if (state.phase.kind === 'ended') {
      for (let i = state.eventLog.length - 1; i >= 0; i--) {
        const e = state.eventLog[i]!;
        if (e.type === 'MATCH_ENDED') {
          matchResult = { ranking: e.ranking };
          break;
        }
      }
    }
    const self = state.players.find((p) => p.id === view.viewer);
    cash = self?.cash ?? null;
    debt = self?.debt ?? null;
    board = state.board;
    playerCash = Object.fromEntries(state.players.map((p) => [p.id, p.cash]));
    playerDebt = Object.fromEntries(state.players.map((p) => [p.id, p.debt]));
    propertyCounts = Object.fromEntries(state.players.map((p) => [p.id, Object.values(state.ownership).filter((owner) => owner === p.id).length]));
    recentEvents = state.eventLog.slice(-RECENT_EVENTS_LIMIT);
    myPendingTrade = findMyPendingTrade(state.eventLog, view.viewer);
    incomingTradeOffers = Object.values(state.pendingTrades as Readonly<Record<PlayerId, PendingTrade>>).map((t) => {
      const expiredReason = incomingOfferExpiredReason(view, t);
      return {
        tradeId: t.id,
        proposer: t.proposer,
        give: toOfferView(t.give),
        receive: toOfferView(t.receive),
        ...(expiredReason !== null ? { expiredReason } : {}),
        ...(t.survivedProposerTurnEnd ? { survivedProposerTurnEnd: true as const } : {}),
      };
    });

    for (let i = state.eventLog.length - 1; i >= 0; i--) {
      const e = state.eventLog[i]!;
      if (e.type === 'DICE_ROLLED') {
        lastDiceRoll = { seq: e.seq, player: e.player, dice: e.dice };
        break;
      }
    }
    for (let i = state.eventLog.length - 1; i >= 0; i--) {
      const e = state.eventLog[i]!;
      if (e.type === 'PLAYER_MOVED') {
        lastMoveRoll = { seq: e.seq, player: e.player, dice: e.dice };
        break;
      }
    }

    // The most recent real income event the viewer was involved in — INCOME_PAID (landing payment, payer+owner
    // both real) or PASSIVE_YIELD_PAID (network yield, no payer). Scanned once, backward.
    for (let i = state.eventLog.length - 1; i >= 0; i--) {
      const e = state.eventLog[i]!;
      if (e.type === 'INCOME_PAID' && (e.payer === view.viewer || e.owner === view.viewer)) {
        lastIncomeEvent = { seq: e.seq, payer: e.payer, owner: e.owner, amount: e.amount, tileIndex: e.tileIndex };
        break;
      }
      if (e.type === 'PASSIVE_YIELD_PAID' && e.player === view.viewer) {
        lastIncomeEvent = { seq: e.seq, payer: null, owner: e.player, amount: e.amount, tileIndex: null };
        break;
      }
    }

    paymentMoment = latestPaymentMoment(state.eventLog);
    recentMoneyMoves = moneyMoves(state.eventLog).filter((m) => m.from === view.viewer || m.to === view.viewer).slice(-12);
    cityPulse = cityPulseView(state.cityPulse, state.eventLog);

    const owned: OwnedProperty[] = [];
    for (const tile of state.board) {
      if (tile.kind !== 'district' || state.ownership[tile.index] !== view.viewer) continue;
      owned.push({
        tileIndex: tile.index,
        name: tile.name,
        network: tile.network,
        price: tile.price,
        developmentLevel: state.development[tile.index] ?? 0,
        completedNetwork: ownsFullNetwork(state, view.viewer, tile.network),
        pledged: state.pledged[tile.index] ?? false,
      });
    }
    ownedProperties = owned;

    const ownershipEntries: [TileIndex, BoardOwnershipEntry][] = [];
    for (const tile of state.board) {
      if (tile.kind !== 'district') continue;
      const owner = state.ownership[tile.index];
      if (owner === undefined) continue;
      ownershipEntries.push([tile.index, { owner, developmentLevel: state.development[tile.index] ?? 0, completedNetwork: ownsFullNetwork(state, owner, tile.network), pledged: state.pledged[tile.index] ?? false, developmentSpend: state.developmentSpend[tile.index] ?? 0 }]);
    }
    boardOwnership = Object.fromEntries(ownershipEntries);
    playerPositions = Object.fromEntries(state.players.map((p) => [p.id, p.position]));

    try {
      const clientState = viewToState(view);
      netWorth = netWorthFor(clientState.state, clientState.viewer).total;
      const legal = computeLegalCommands(clientState.state, clientState.viewer).filter((c) => c.type !== 'SUBMIT_BID' || c.amount <= (cash ?? 0));
      legalCommandList = legal;
      legalCommandTypes = [...new Set(legal.map((c) => c.type))];

      const previews: Record<TileIndex, DevelopmentPreview> = {};
      for (const cmd of legal) {
        if (cmd.type !== 'DEVELOP_DISTRICT') continue;
        const level = (clientState.state.development[cmd.tileIndex] ?? 0) as DevelopmentLevel;
        const cost = developmentCostFor(level);
        const currentIncome = incomeFor(clientState.state, cmd.tileIndex);
        const nextState = { ...clientState.state, development: { ...clientState.state.development, [cmd.tileIndex]: (level + 1) as DevelopmentLevel } };
        const incomeAfter = incomeFor(nextState, cmd.tileIndex);
        previews[cmd.tileIndex] = { cost, currentIncome, incomeAfter };
      }
      developmentPreviews = previews;

      // S12: the same eligibility as the engine's own `legalCommands` 'actions' branch (own action step, a
      // development left this turn, an owned district below max level) minus the cash check — so a district the
      // viewer cannot afford still gets a (disabled) row that says why, instead of silently disappearing.
      const options: DevelopOption[] = [];
      const cs = clientState.state;
      if (cs.phase.kind === 'turn' && cs.phase.activePlayer === clientState.viewer && cs.phase.step.kind === 'actions' && cs.phase.step.developmentsThisTurn < DEVELOPMENTS_PER_TURN) {
        for (const tile of cs.board) {
          if (tile.kind !== 'district' || cs.ownership[tile.index] !== clientState.viewer) continue;
          const level = (cs.development[tile.index] ?? 0) as DevelopmentLevel;
          if (!canDevelop(level)) continue;
          const nextLevel = (level + 1) as DevelopmentLevel;
          const command = legal.find((c): c is Extract<Command, { type: 'DEVELOP_DISTRICT' }> => c.type === 'DEVELOP_DISTRICT' && c.tileIndex === tile.index) ?? null;
          options.push({
            tileIndex: tile.index,
            name: tile.name,
            network: tile.network,
            level,
            nextLevel,
            cost: developmentCostFor(level),
            currentIncome: incomeFor(cs, tile.index),
            incomeAfter: incomeFor({ ...cs, development: { ...cs.development, [tile.index]: nextLevel } }, tile.index),
            command,
          });
        }
      }
      developOptions = options;
    } catch {
      netWorth = null;
      legalCommandTypes = null;
      legalCommandList = null;
    }
  }

  return {
    connectionState: snapshot.connectionState,
    playerId: snapshot.playerId,
    roomPhase: envelope?.presence.phase ?? null,
    creator: envelope?.presence.creator ?? null,
    players: envelope?.presence.players ?? null,
    rematch: envelope?.presence.rematch ?? null,
    gamePhase,
    activePlayer,
    turnStep,
    pendingProperty,
    round,
    turnInRound,
    deadline: envelope?.deadline ?? null,
    cash,
    netWorth,
    debt,
    playerCash,
    playerDebt,
    propertyCounts,
    ownedProperties,
    boardOwnership,
    playerPositions,
    auction,
    obligation,
    myPendingTrade,
    incomingTradeOffers,
    board,
    recentEvents,
    lastDiceRoll,
    lastMoveRoll,
    matchResult,
    developmentPreviews,
    developOptions,
    lastIncomeEvent,
    paymentMoment,
    moneyMoves: recentMoneyMoves,
    cityPulse,
    legalCommandTypes,
    legalCommandList,
    lastRejected: snapshot.lastRejected,
  };
}
