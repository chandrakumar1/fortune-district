import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';

import { deriveSessionDisplay } from './adapters/sessionDisplay.ts';
import type { DevelopOption, DevelopmentPreview, IncomingTradeOfferView, TradeOfferView, MatchRankingEntry, OwnedProperty, SessionDisplay } from './adapters/sessionDisplay.ts';
import { MAX_DEVELOPMENT_LEVEL, MAX_PLAYERS, MIN_PLAYERS, ROUND_COUNT } from './engine.ts';
import type { Board, Command, GameEvent, NetworkId, PlayerId, TileIndex } from './engine.ts';
import { buildBoardRenderData, clampBidAmount, evaluateRollDispatch, isFinalRound, isMatchComplete, purchaseConsequence, resolveOwnershipBadge } from './game/boardData.ts';
import type { OwnershipBadge } from './game/boardData.ts';
import { LANDING_GATE_FAILSAFE_MS, isLandingPending } from './game/landingGate.ts';
import { BoardHost } from './game/BoardHost.tsx';
import { seatColorHex, seatFillHex } from './game/boardStyles.ts';
import { createColyseusClient } from './net/colyseus.ts';
import { SERVER_URL } from './config.ts';
import { connectionErrorText, createMatch, isRoomNotFound, joinMatch, joinRematch, rejoinMatch } from './net/connect.ts';
import { ClientSession } from './net/session.ts';
import type { RematchInvite, SessionSnapshot } from './net/session.ts';
import { createSessionStorageTokenStore } from './net/tokenStore.ts';
import type { RoomLike } from './net/transport.ts';
import type { ClientTradeOffer } from './protocol.ts';
import { categoryColorVar, categoryGlyph } from './ui/category.ts';
import { BID_CHANGE_GUARD_MS, BID_STEPS, THEME_PREFS, isAuctionUrgent, isLowTime, prefersReducedMotion, readMuted, shouldShowRulesOnFirstRun, writeMuted, writeRulesSeen } from './ui/controls.ts';
import { rulesSections } from './adapters/rulesCard.ts';
import { rematchView } from './adapters/rematch.ts';
import { NO_BANNERS, bannerActionsFor, bannerText, bannersReducer, isConnectionLost, msUntilExpiry } from './adapters/banners.ts';
import type { Banner } from './adapters/banners.ts';
import type { ThemePref } from './ui/controls.ts';
import { setThemePref, useTheme } from './ui/theme.ts';
import { auctionStanding, stillBidding } from './adapters/auctionStatus.ts';
import type { AuctionStanding } from './adapters/auctionStatus.ts';
import { REVEAL_STEP_MS, moneyMoveText, paymentSplitText, revealedCount } from './adapters/moments.ts';
import { pulseFactorText, pulseSummary } from './adapters/cityPulse.ts';
import type { PulseRole } from './adapters/cityPulse.ts';
import { districtFacts, expiryText, networksCompletedFor, networksOneAway, proposalBlocker, proposalProblem, proposeAvailability, proposeControls, tradeCompletions, valueBreakdown } from './adapters/tradeInsight.ts';
import type { DistrictFacts, TradeSide } from './adapters/tradeInsight.ts';

/**
 * PROPOSE_TRADE's wire shape (`ClientTradeOffer{district: number|null, cash}`, `packages/protocol/src/messages.ts`)
 * is deliberately narrower than, and NOT the same shape as, engine-v2's own internal `Command`'s `PROPOSE_TRADE`
 * variant (`TradeOffer{districts: TileIndex[], cash}`) — see protocol's own header for why. `legalCommands()` never
 * offers PROPOSE_TRADE itself (its open-ended counterparty/offer space can't be enumerated there — only
 * ACCEPT_TRADE/CANCEL_TRADE ever appear in `legalCommandList`, both of which DO match the wire shape exactly), so
 * proposing a trade is the one UI action that is never built from a `Command` the UI already has — it is
 * constructed directly in the real wire shape, through its own dedicated dispatch function, never through
 * `onCommand: (cmd: Command) => void`. This is the structural reason `ProposeTradeInput` exists as its own type
 * rather than being shoehorned into `Command` with a cast.
 */
export interface ProposeTradeInput {
  readonly counterparty: PlayerId;
  readonly give: ClientTradeOffer;
  readonly receive: ClientTradeOffer;
}

/** engine-v2's currency symbol (₡) — distinct from v0.1's ₵. Not exported by engine-v2 (it has no UI-facing constants); defined here as a small, presentation-only local constant. */
const CURRENCY_SYMBOL = '₡';

/**
 * LOCKED product contract (docs/GAME_DESIGN_V0.2.md §25.7, migration-gate decision pass): bounded trade cash tiers
 * are ₡0 / ₡125 / ₡250 / ₡400. ₡375 must NOT be offered (that was the prior, superseded ladder). ₡0 is excluded
 * from this SELECTABLE list on structural grounds, not an oversight: the wire shape (`{district, cash}`) already
 * expresses "no cash, just a district" via `cash: 0` alongside a district — a separate, selectable "₡0 cash-only"
 * option has no distinct meaning to send (an empty side with `district: null, cash: 0` is unconditionally invalid).
 *
 * `packages/engine-v2/src/constants.ts`'s `TRADE_CASH_TIERS` was reconciled to this same `[125, 250, 400]` set in
 * Stage 5 (previously `[125, 250, 375]` — see the Stage 4 report for the discrepancy this resolved). A ₡400
 * proposal is now accepted end-to-end by the live engine, same as ₡125/₡250 always were.
 */
const TRADE_CASH_TIERS = [125, 250, 400] as const;

interface RoomInfo {
  readonly roomId: string;
  readonly sessionId: string;
}

/** True for ~`ms` after `key` last changed — drives the value-transition animation moments (cash/net-worth "payment"). Keyed by a primitive so object-identity churn (a fresh envelope every VIEW) never triggers a false flash. */
function useRecentlyChanged(key: string | number | null, ms = 700): boolean {
  const [flash, setFlash] = useState(false);
  const prev = useRef(key);
  useEffect(() => {
    if (prev.current === key) return;
    prev.current = key;
    setFlash(true);
    const t = setTimeout(() => setFlash(false), ms);
    return () => clearTimeout(t);
  }, [key, ms]);
  return flash;
}

/** Ticking seconds-remaining on the real server deadline, via the live ClientSession (clock-offset aware) — null whenever there is no deadline. Never a fabricated countdown. */
function useRemainingSeconds(sessionRef: React.RefObject<ClientSession | null>, deadline: SessionDisplay['deadline']): number | null {
  const [remaining, setRemaining] = useState<number | null>(null);
  useEffect(() => {
    if (!deadline) {
      setRemaining(null);
      return undefined;
    }
    const tick = () => {
      const ms = sessionRef.current?.remainingMs() ?? null;
      setRemaining(ms === null ? null : Math.ceil(ms / 1000));
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [sessionRef, deadline]);
  return remaining;
}

type ActionTier = 'primary' | 'neutral' | 'secondary';

interface CommandDescriptor {
  readonly command: Command;
  readonly label: string;
  readonly value: string | null;
  readonly tier: ActionTier;
}

/**
 * Human-readable label for one concrete, already-parameterized legal Command — no invented targets, everything
 * comes from `cmd` itself or a real board lookup. Stage 4: rewritten for the real engine-v2 command vocabulary
 * (BUY_PROPERTY/DECLINE_PROPERTY/UPGRADE_PROPERTY/SUBMIT_SEALED_BID/USE_LEVERAGE_TOKEN/REROLL_PULSE are all gone;
 * BUY_DISTRICT/DECLINE_DISTRICT/DEVELOP_DISTRICT/LIQUIDATE_DEVELOPMENT/PLEDGE_DISTRICT/RECOVER_PLEDGE/
 * DRAW_EMERGENCY_CREDIT/SUBMIT_BID/PASS_BID replace them — ADVANCE/PROPOSE_TRADE/ACCEPT_TRADE/CANCEL_TRADE/
 * END_TURN get their own dedicated controls elsewhere and are filtered out of this generic descriptor list, same
 * pattern as before).
 */
function commandLabel(cmd: Command, board: Board | null, developmentPreviews?: Readonly<Record<number, DevelopmentPreview>> | null): { readonly label: string; readonly value: string | null } {
  const tile = (i: number) => (board ? board[i] : undefined);
  switch (cmd.type) {
    case 'BUY_DISTRICT': {
      const t = tile(cmd.tileIndex);
      const price = t && t.kind === 'district' ? `${CURRENCY_SYMBOL}${t.price}` : null;
      return { label: 'Buy district', value: price };
    }
    case 'DECLINE_DISTRICT':
      return { label: 'Decline', value: null };
    case 'DEVELOP_DISTRICT': {
      const preview = developmentPreviews?.[cmd.tileIndex];
      return { label: 'Develop', value: preview ? `${CURRENCY_SYMBOL}${preview.cost}` : null };
    }
    case 'LIQUIDATE_DEVELOPMENT': {
      const t = tile(cmd.tileIndex);
      const name = t ? t.name : `tile #${cmd.tileIndex}`;
      return { label: `Liquidate development — ${name}`, value: null };
    }
    case 'PLEDGE_DISTRICT': {
      const t = tile(cmd.tileIndex);
      const name = t ? t.name : `tile #${cmd.tileIndex}`;
      return { label: `Pledge ${name}`, value: null };
    }
    case 'RECOVER_PLEDGE': {
      const t = tile(cmd.tileIndex);
      const name = t ? t.name : `tile #${cmd.tileIndex}`;
      return { label: `Recover pledge — ${name}`, value: null };
    }
    case 'DRAW_EMERGENCY_CREDIT':
      return { label: 'Draw emergency credit', value: null };
    case 'END_TURN':
      return { label: 'End turn', value: null };
    default:
      return { label: cmd.type, value: null };
  }
}

/** Secondary-weight command types (§8: DECLINE, END TURN — never the dominant action). Everything else is a primary-category candidate. */
function isSecondaryCommand(type: Command['type']): boolean {
  return type === 'DECLINE_DISTRICT' || type === 'END_TURN';
}

/** Exactly one primary-category command becomes the single dominant `.primary` action (§8); any further same-kind options (e.g. a second development target) become `.neutral` — present, real, not competing for attention. Secondary-category commands are always `.secondary`. */
function buildActionDescriptors(list: readonly Command[], board: Board | null, developmentPreviews?: Readonly<Record<number, DevelopmentPreview>> | null): CommandDescriptor[] {
  let primaryAssigned = false;
  return list.map((command) => {
    const { label, value } = commandLabel(command, board, developmentPreviews);
    let tier: ActionTier;
    if (isSecondaryCommand(command.type)) {
      tier = 'secondary';
    } else if (!primaryAssigned) {
      tier = 'primary';
      primaryAssigned = true;
    } else {
      tier = 'neutral';
    }
    return { command, label, value, tier };
  });
}

/**
 * Event types worth a player-facing activity line — deliberately curated, never the raw developer log (§10).
 * Stage 4: rewritten against engine-v2's real event vocabulary. v0.1-only events (PROPERTY_PURCHASED,
 * PROPERTY_UPGRADED, WINDFALL_RECEIVED, CITY_PULSE_APPLIED — City Pulse has no v2 implementation yet, see the
 * Stage 4 report) are gone; DISTRICT_PURCHASED/DISTRICT_DEVELOPED replace the first two, PASSIVE_YIELD_PAID and
 * TRADE_RESOLVED are net-new.
 */
const MEANINGFUL_EVENT_TYPES = new Set<GameEvent['type']>(['DISTRICT_PURCHASED', 'AUCTION_RESOLVED', 'DISTRICT_DEVELOPED', 'PASSIVE_YIELD_PAID', 'TRADE_RESOLVED', 'ROUND_ENDED', 'MATCH_ENDED', 'CITY_PULSE_TELEGRAPHED', 'CITY_PULSE_ACTIVATED']);
const ACTIVITY_FEED_LIMIT = 3;

/**
 * Right-side board history rail (§20) — event types curated for this compact rail specifically (includes movement,
 * unlike the bottom activity log). Stage 4: rewritten against engine-v2's real events — Leverage/debt-interest/
 * City-Pulse/special-tile-bonus events (all v0.1-only) are gone; OBLIGATION_OPENED/SETTLED, DISTRICT_PLEDGED,
 * PLEDGE_RECOVERED, EMERGENCY_CREDIT_DRAWN, DEBT_RECORDED, PASSIVE_YIELD_PAID and TRADE_PROPOSED/RESOLVED are
 * net-new real events now surfaced here for the first time.
 */
const RAIL_EVENT_TYPES = new Set<GameEvent['type']>([
  'CITY_PULSE_TELEGRAPHED',
  'CITY_PULSE_ACTIVATED',
  'DISTRICT_PURCHASED',
  'DISTRICT_DEVELOPED',
  'AUCTION_OPENED',
  'AUCTION_RESOLVED',
  'PLAYER_MOVED',
  'OBLIGATION_OPENED',
  'OBLIGATION_SETTLED',
  'DEVELOPMENT_LIQUIDATED',
  'DISTRICT_PLEDGED',
  'PLEDGE_RECOVERED',
  'EMERGENCY_CREDIT_DRAWN',
  'DEBT_RECORDED',
  'PASSIVE_YIELD_PAID',
  'TRADE_PROPOSED',
  'TRADE_RESOLVED',
]);
const RAIL_LIMIT = 5;

interface RailEntry {
  readonly seq: number;
  readonly dotColor: string;
  readonly icon: string;
  readonly actor: string;
  readonly verb: string;
  readonly subject: string | null;
}

/** Real event → a structured rail line (actor / verb / emphasized subject). Returns null for an event this rail doesn't curate, or one this rail can't describe from data it actually has. Never fabricates a name — falls back to the raw id/tile index only when presence/board data is unexpectedly missing. */
function railEntryFor(event: GameEvent, display: SessionDisplay): RailEntry | null {
  const board = display.board;
  const players = display.players;
  const tileName = (tileIndex: number): string => {
    // S6: the engine's tile name is the single display name for a district everywhere.
    const t = board?.[tileIndex];
    return t ? t.name : `tile #${tileIndex}`;
  };
  const nameOf = (id: PlayerId): string => (id === display.playerId ? 'You' : (players?.[id]?.displayName ?? id));

  switch (event.type) {
    case 'DISTRICT_PURCHASED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '🏠', actor: nameOf(event.player), verb: 'bought', subject: tileName(event.tileIndex) };
    case 'DISTRICT_DEVELOPED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '⬆', actor: nameOf(event.player), verb: 'developed', subject: tileName(event.tileIndex) };
    case 'AUCTION_RESOLVED':
      if (!event.winner) return null;
      return { seq: event.seq, dotColor: seatColorHex(event.winner), icon: '🔨', actor: nameOf(event.winner), verb: 'won auction for', subject: tileName(event.tileIndex) };
    case 'PLAYER_MOVED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '→', actor: nameOf(event.player), verb: `moved ${event.steps} spaces`, subject: null };
    case 'OBLIGATION_OPENED':
      return { seq: event.seq, dotColor: 'var(--danger)', icon: '⚠', actor: nameOf(event.payer), verb: `owes ${CURRENCY_SYMBOL}${event.amountRemaining} to ${nameOf(event.owedTo)}`, subject: null };
    case 'OBLIGATION_SETTLED':
      return { seq: event.seq, dotColor: seatColorHex(event.payer), icon: '✓', actor: nameOf(event.payer), verb: 'settled their obligation', subject: null };
    case 'DEVELOPMENT_LIQUIDATED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '▽', actor: nameOf(event.player), verb: `liquidated development for ${CURRENCY_SYMBOL}${event.refund}`, subject: tileName(event.tileIndex) };
    case 'DISTRICT_PLEDGED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '🔒', actor: nameOf(event.player), verb: `pledged for ${CURRENCY_SYMBOL}${event.pledgeValue}`, subject: tileName(event.tileIndex) };
    case 'PLEDGE_RECOVERED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '🔓', actor: nameOf(event.player), verb: `recovered for ${CURRENCY_SYMBOL}${event.cost}`, subject: tileName(event.tileIndex) };
    case 'EMERGENCY_CREDIT_DRAWN':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '◇', actor: nameOf(event.player), verb: `drew ${CURRENCY_SYMBOL}${event.amountDrawn} emergency credit`, subject: null };
    case 'DEBT_RECORDED':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '▽', actor: nameOf(event.player), verb: `recorded ${CURRENCY_SYMBOL}${event.amount} in persistent debt`, subject: null };
    case 'PASSIVE_YIELD_PAID':
      return { seq: event.seq, dotColor: seatColorHex(event.player), icon: '✨', actor: nameOf(event.player), verb: `received ${CURRENCY_SYMBOL}${event.amount} passive yield`, subject: event.network };
    case 'TRADE_PROPOSED':
      return { seq: event.seq, dotColor: seatColorHex(event.proposer), icon: '⇄', actor: nameOf(event.proposer), verb: `proposed a trade to ${nameOf(event.counterparty)}`, subject: null };
    case 'TRADE_RESOLVED':
      return { seq: event.seq, dotColor: seatColorHex(event.proposer), icon: '⇄', actor: nameOf(event.proposer), verb: `completed a trade with ${nameOf(event.counterparty)}`, subject: null };
    case 'AUCTION_OPENED':
      return { seq: event.seq, dotColor: 'var(--text-dim)', icon: '🔨', actor: 'Auction opened', verb: `for ${tileName(event.tileIndex)} — opening ${CURRENCY_SYMBOL}${event.minimumBid}`, subject: null };
    case 'CITY_PULSE_ACTIVATED':
      return { seq: event.seq, dotColor: 'var(--gold)', icon: '✦', actor: 'City Pulse', verb: pulseSummary(event.event), subject: null };
    case 'CITY_PULSE_TELEGRAPHED':
      return { seq: event.seq, dotColor: 'var(--gold)', icon: '✦', actor: `Next Pulse (round ${event.event.round})`, verb: pulseSummary(event.event), subject: null };
    default:
      return null;
  }
}

function HistoryRail({ display }: { readonly display: SessionDisplay }) {
  const entries = (display.recentEvents ?? [])
    .filter((e) => RAIL_EVENT_TYPES.has(e.type))
    .map((e) => railEntryFor(e, display))
    .filter((e): e is RailEntry => e !== null)
    .slice(-RAIL_LIMIT)
    .reverse(); // newest first

  // S8: a panel of its own in the right column (capped height, scrolls), so it never overlaps the board. Always
  // rendered — with an empty note before the first move — so the column's layout doesn't jump when history starts.
  return (
    <section className="panel history-rail" aria-live="polite">
      <p className="panel-label">Recent moves</p>
      {entries.length === 0 && <p className="history-rail-empty">No moves yet</p>}
      {entries.map((e, i) => (
        <div key={e.seq} className="history-rail-entry" style={{ opacity: 1 - i * 0.085 /* S23a: a shallower fade (floor 0.66) so the oldest entry stays ≥ 4.5:1 on ivory */ }}>
          <span className="history-rail-dot" style={{ background: e.dotColor }} />
          <span className="history-rail-icon">{e.icon}</span>
          <span className="history-rail-text" title={`${e.actor} ${e.verb}${e.subject ? ` ${e.subject}` : ''}`}>
            {e.actor} {e.verb} {e.subject && <strong>{e.subject}</strong>}
          </span>
        </div>
      ))}
    </section>
  );
}

/** One short, human-readable line per curated event. Names come from the real presence roster; nothing is invented. */
function describeEvent(rawEvent: GameEvent, players: Readonly<Record<PlayerId, { readonly displayName: string }>> | null): string {
  const event = rawEvent as unknown as Record<string, unknown> & { readonly type: string };
  const name = (id: unknown) => (typeof id === 'string' && players?.[id] ? players[id].displayName : String(id ?? ''));
  switch (event.type) {
    case 'DISTRICT_PURCHASED':
      return `${name(event['player'])} acquired a district`;
    case 'AUCTION_RESOLVED':
      return event['winner'] ? `${name(event['winner'])} won an auction for ${CURRENCY_SYMBOL}${String(event['winningBid'])}` : 'Auction closed, no bids';
    case 'DISTRICT_DEVELOPED':
      return `${name(event['player'])} developed a district`;
    case 'PASSIVE_YIELD_PAID':
      return `${name(event['player'])} received ${CURRENCY_SYMBOL}${String(event['amount'])} passive yield`;
    case 'TRADE_RESOLVED':
      return `${name(event['proposer'])} and ${name(event['counterparty'])} completed a trade`;
    case 'ROUND_ENDED':
      return 'Round ended';
    case 'CITY_PULSE_ACTIVATED':
      return `City Pulse: ${pulseSummary((rawEvent as Extract<GameEvent, { type: 'CITY_PULSE_ACTIVATED' }>).event)}`;
    case 'CITY_PULSE_TELEGRAPHED': {
      const e = (rawEvent as Extract<GameEvent, { type: 'CITY_PULSE_TELEGRAPHED' }>).event;
      return `Next City Pulse (round ${e.round}): ${pulseSummary(e)}`;
    }
    case 'MATCH_ENDED':
      return 'Match ended';
    default:
      return event.type.replaceAll('_', ' ').toLowerCase();
  }
}

/**
 * Phase A: the player-facing gameplay shell. React-only — no Phaser, no new
 * networking. Every command still goes through the real wire path:
 * React → room.send('COMMAND'|'READY'|'START', ...) → MatchSession →
 * engine-v2 → VIEW → deriveSessionDisplay → React.
 */
export function App() {
  const [display, setDisplay] = useState<SessionDisplay | null>(null);
  const [room, setRoom] = useState<RoomInfo | null>(null);
  // `connectError`: the connection is currently failed (gates "Connecting…" and the results screen's way back). What the
  // player SEES is the S33 banners below — transient, one per class, dismissable.
  const [connectError, setConnectError] = useState<string | null>(null);
  const [banners, dispatchBanners] = useReducer(bannersReducer, NO_BANNERS);
  const reportConnectionError = (message: string) => {
    setConnectError(message);
    dispatchBanners({ type: 'raise', kind: 'connection', message, now: Date.now() });
  };
  const roomRef = useRef<RoomLike | null>(null);
  const sessionRef = useRef<ClientSession | null>(null);
  // S18: bumping this re-runs the connection effect below — leave the current room, join a fresh lobby.
  const [connection, setConnection] = useState(0);
  // S29 — Quick match: the next connection creates a brand-new room (so this player is its creator) and starts it
  // with bots at once. Read and cleared by the connection effect.
  const quickRef = useRef(false);
  const [quickPending, setQuickPending] = useState(false);
  // S30 — rematch: the invite (room + single-use ticket) the next connection joins, and whether we are on our way there.
  const rematchRef = useRef<RematchInvite | null>(null);
  const [rematchJoining, setRematchJoining] = useState(false);
  // S29 — the rules card: opens by itself on the first visit (remembered like mute and theme), and from any "?".
  const [rulesOpen, setRulesOpen] = useState<boolean>(() => shouldShowRulesOnFirstRun());

  useEffect(() => {
    // Each effect run owns exactly one connection attempt; `cancelled` guards
    // against adopting a room or setting state once this run's cleanup has
    // already fired (React StrictMode's dev-only double-invoke racing an
    // in-flight async joinMatch).
    let cancelled = false;

    const session = new ClientSession({ tokenStore: createSessionStorageTokenStore() });
    sessionRef.current = session;
    const client = createColyseusClient(SERVER_URL);
    const displayName = `Player-${Math.floor(Math.random() * 1000)}`;
    /** S33: the room is gone — forget it (and its rejoin token), so nothing shows or retries a room that no longer exists. */
    const forgetRoom = () => {
      roomRef.current = null;
      setRoom(null);
      session.clearRejoinToken();
    };

    let previousSnapshot: SessionSnapshot | null = null;
    const unsubscribe = session.onChange((snapshot) => {
      if (cancelled) return;
      setDisplay(deriveSessionDisplay(snapshot));
      // S33: a REJECTED raises (or replaces) the action banner; any VIEW clears every banner — and a stale connection error.
      const bannerActions = bannerActionsFor(previousSnapshot, snapshot, Date.now());
      previousSnapshot = snapshot;
      for (const action of bannerActions) {
        dispatchBanners(action);
        if (action.type === 'viewReceived') setConnectError(null);
      }

      // Auto-rejoin (docs/SERVER_PROTOCOL.md §6): a drop reserves the seat
      // server-side; rejoinMatch rebinds it with the token ClientSession
      // already stored from WELCOME. roomRef is cleared immediately so a
      // second drop mid-rejoin can't fire this twice.
      if (snapshot.connectionState === 'disconnected' && roomRef.current) {
        const roomId = roomRef.current.roomId;
        roomRef.current = null;
        rejoinMatch(client, session, roomId)
          .then((rejoined) => {
            if (cancelled) return;
            if (!rejoined) {
              // S34: nothing to rejoin with (no stored token) — the room is lost to us; say so, and offer the way back.
              forgetRoom();
              reportConnectionError('The connection to the room was lost.');
              return;
            }
            roomRef.current = rejoined;
            setRoom({ roomId: rejoined.roomId, sessionId: rejoined.sessionId });
          })
          .catch((err: unknown) => {
            if (cancelled) return;
            if (isRoomNotFound(err)) forgetRoom();
            reportConnectionError(connectionErrorText(err));
          });
      }
    });

    setDisplay(deriveSessionDisplay(session.snapshot)); // show 'connecting' immediately, before any message arrives

    // S30: the rematch is ready — leave this finished room and follow the invite (the next connection joins it).
    const offRematch = session.onRematchReady((invite) => {
      if (cancelled) return;
      rematchRef.current = invite;
      setRematchJoining(true);
      setConnectError(null);
      setConnection((c) => c + 1);
    });

    const quick = quickRef.current;
    quickRef.current = false;
    const rematch = rematchRef.current;
    rematchRef.current = null;
    (rematch ? joinRematch(client, session, rematch) : (quick ? createMatch : joinMatch)(client, session, { displayName }))
      .then((joined) => {
        if (cancelled) {
          void joined.leave();
          return;
        }
        roomRef.current = joined;
        setRoom({ roomId: joined.roomId, sessionId: joined.sessionId });
        // S29: Quick match — the existing lobby protocol, no ceremony: ready, then START with every empty seat a bot.
        if (quick) {
          joined.send('READY', { ready: true });
          joined.send('START', { fillWithBots: true });
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        setQuickPending(false);
        if (isRoomNotFound(err)) forgetRoom();
        if (rematch) {
          // S30: the rematch room could not be joined (it closed, or the ticket was refused) — say so, back to a lobby.
          setRematchJoining(false);
          // S34: banner only (we are already on our way to a fresh lobby — not a lost connection), and it survives that
          // lobby's first VIEW; it still leaves after 6 s.
          dispatchBanners({ type: 'raise', kind: 'connection', message: `The rematch could not be joined (${err instanceof Error ? err.message : String(err)}). Back to the main menu instead.`, now: Date.now(), keepOnView: true });
          setConnection((c) => c + 1);
          return;
        }
        reportConnectionError(connectionErrorText(err));
      });

    return () => {
      cancelled = true;
      offRematch();
      unsubscribe();
      void roomRef.current?.leave();
      roomRef.current = null;
      sessionRef.current = null;
    };
  }, [connection]);

  /** S18: from the results screen back to the main menu — drop the finished room (and its rejoin token), join a fresh lobby. */
  const backToLobby = () => {
    sessionRef.current?.clearRejoinToken();
    setDisplay(null);
    setRoom(null);
    setConnectError(null);
    setConnection((c) => c + 1);
  };

  const sendReady = (ready: boolean) => roomRef.current?.send('READY', { ready });
  const sendStart = () => roomRef.current?.send('START');
  // S9c: the server fills every remaining seat with a bot at start.
  const sendStartWithBots = () => roomRef.current?.send('START', { fillWithBots: true });
  /**
   * S29 — Quick match: you plus bots in every other seat, started at once. Alone in a lobby you created, the current
   * room is started as it is; otherwise (someone else's lobby, or friends already seated) a new room is created for
   * you, so nobody else is pulled into a bot match.
   */
  const quickMatch = () => {
    if (quickPending) return;
    setQuickPending(true);
    const seated = Object.keys(display?.players ?? {}).length;
    const ownLobby = display !== null && display.playerId !== null && display.creator === display.playerId && seated === 1;
    if (roomRef.current && ownLobby) {
      sendReady(true);
      sendStartWithBots();
      return;
    }
    sessionRef.current?.clearRejoinToken();
    quickRef.current = true;
    setConnectError(null);
    setConnection((c) => c + 1);
  };
  // A started match (or a rejected start, which leaves the room in the lobby with an error shown) ends the pending state.
  useEffect(() => {
    if (quickPending && (display?.roomPhase === 'playing' || display?.lastRejected)) setQuickPending(false);
  }, [quickPending, display?.roomPhase, display?.lastRejected]);
  useEffect(() => {
    if (rematchJoining && display?.roomPhase === 'playing') setRematchJoining(false);
  }, [rematchJoining, display?.roomPhase]);
  // S30: "Play again" (or withdraw it) — in the finished room; the server gathers everyone's answers.
  const sendRematch = (accept: boolean) => roomRef.current?.send('REMATCH', { accept });
  const openRules = () => setRulesOpen(true);
  const closeRules = () => {
    setRulesOpen(false);
    writeRulesSeen();
  };
  const sendCommand = (cmd: Command) => {
    const { by: _by, ...clientCommand } = cmd;
    void _by;
    roomRef.current?.send('COMMAND', { command: clientCommand });
  };
  /** The one place PROPOSE_TRADE is ever constructed — directly in the real wire shape, never via `Command`/`sendCommand`. See `ProposeTradeInput`'s own doc comment for why. */
  const sendProposeTrade = (input: ProposeTradeInput) => roomRef.current?.send('COMMAND', { command: { type: 'PROPOSE_TRADE', ...input } });

  // S33: each banner leaves BANNER_TIMEOUT_MS after it was raised (timers re-armed whenever the set changes).
  useEffect(() => {
    const now = Date.now();
    const timers = banners.banners.map((b) => setTimeout(() => dispatchBanners({ type: 'dismiss', id: b.id }), msUntilExpiry(b, now)));
    return () => timers.forEach(clearTimeout);
  }, [banners]);
  const dismissBanner = (id: number) => dispatchBanners({ type: 'dismiss', id });

  const inMatch = display?.gamePhase === 'turn' || display?.gamePhase === 'obligation' || display?.gamePhase === 'auction' || display?.gamePhase === 'ended';
  // S34: the connection failed and is not coming back by itself (a failed join or rejoin, and no live room) — every
  // screen then offers "Back to main menu". `connectError` is cleared by any VIEW, so a recovered connection never shows it.
  const roomLost = isConnectionLost(connectError, display?.connectionState);
  const lobbyShown = display?.roomPhase === 'lobby' && !rematchJoining;

  return (
    <div className="app-shell">
      {!display && !connectError && <p className="status-line">Connecting to Fortune District…</p>}
      <BannerStack banners={banners.banners} onDismiss={dismissBanner} />

      {display?.roomPhase === 'lobby' && rematchJoining && <RematchStarting display={display} />}
      {display?.roomPhase === 'lobby' && !rematchJoining && <Lobby display={display} room={room} onReady={sendReady} onStart={sendStart} onStartWithBots={sendStartWithBots} onQuickMatch={quickMatch} quickPending={quickPending} onOpenRules={openRules} onBackToMenu={roomLost ? backToLobby : undefined} />}
      {display && inMatch && <MatchScreen display={display} room={room} sessionRef={sessionRef} onCommand={sendCommand} onProposeTrade={sendProposeTrade} onBackToLobby={backToLobby} onOpenRules={openRules} onRematch={sendRematch} />}
      {/* S18: the server closes a finished room after a grace period — offer the way back instead of a dead screen. */}
      {connectError && display?.gamePhase === 'ended' && (
        <button type="button" className="action-button primary back-to-lobby" onClick={backToLobby}>
          Back to main menu
        </button>
      )}
      {/* S34: no dead ends — a lost connection anywhere else (mid-match, or no screen at all) offers the same way back. */}
      {roomLost && !lobbyShown && display?.gamePhase !== 'ended' && <ConnectionLost inMatch={inMatch} onBackToMenu={backToLobby} />}
      {rulesOpen && <RulesCard onClose={closeRules} />}
    </div>
  );
}

/**
 * S34: the way back when the connection is lost outside the lobby — mid-match (the room is gone) or before any screen
 * (the server could not be reached). A fixed overlay, so nothing in the layout moves; "Back to main menu" makes a fresh
 * connection, so it also serves as "try again".
 */
function ConnectionLost({ inMatch, onBackToMenu }: { readonly inMatch: boolean; readonly onBackToMenu: () => void }) {
  return (
    <div className="connection-lost-backdrop">
      <div className="connection-lost" role="alertdialog" aria-labelledby="connection-lost-title">
        <h2 id="connection-lost-title" className="connection-lost-title">
          {inMatch ? 'This match’s connection was lost' : 'Fortune District could not be reached'}
        </h2>
        <p className="connection-lost-body">{inMatch ? 'The room is no longer available.' : 'Check your connection, then try again.'}</p>
        <button type="button" className="action-button primary back-to-lobby" onClick={onBackToMenu} autoFocus>
          Back to main menu
        </button>
      </div>
    </div>
  );
}


/**
 * S33 — the error banners: at most two (one connection, one action), a fixed overlay under the top bar so nothing in
 * the layout moves, each with its own dismiss control.
 */
function BannerStack({ banners, onDismiss }: { readonly banners: readonly Banner[]; readonly onDismiss: (id: number) => void }) {
  if (banners.length === 0) return null;
  return (
    <div className="alert-stack">
      {banners.map((b) => (
        <div key={b.id} className={`alert alert-${b.kind}`} role="alert">
          <span className="alert-text">{bannerText(b)}</span>
          <button type="button" className="alert-dismiss" onClick={() => onDismiss(b.id)} aria-label="Dismiss this message" title="Dismiss">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/** S9c: a bot seat is always labelled — the UI never presents a bot as a human. */
function BotMarker() {
  return (
    <span className="bot-marker" title="Bot — this seat is played by the server">
      BOT
    </span>
  );
}

function Lobby({
  display,
  room,
  onReady,
  onStart,
  onStartWithBots,
  onQuickMatch,
  quickPending = false,
  onOpenRules,
  onBackToMenu,
}: {
  readonly display: SessionDisplay;
  readonly room: RoomInfo | null;
  readonly onReady: (ready: boolean) => void;
  readonly onStart: () => void;
  readonly onStartWithBots: () => void;
  /** S29: one click — you plus bots, started at once (no ready toggle). */
  readonly onQuickMatch?: () => void;
  readonly quickPending?: boolean;
  /** S29: opens the rules card. */
  readonly onOpenRules?: () => void;
  /** S34: set when this lobby's room is gone — the lobby then offers the way back instead of dead controls. */
  readonly onBackToMenu?: (() => void) | undefined;
}) {
  const players = display.players ?? {};
  const entries = Object.entries(players) as [PlayerId, (typeof players)[PlayerId]][];
  const self = display.playerId ? players[display.playerId] : undefined;
  const isCreator = display.playerId !== null && display.creator === display.playerId;
  const everyoneReady = entries.length > 0 && entries.every(([, p]) => p.ready);
  const canStart = isCreator && entries.length >= MIN_PLAYERS && everyoneReady;
  // S9c: start now, with bots in every empty seat — needs every seated human ready, and at least one empty seat.
  const canStartWithBots = isCreator && everyoneReady && entries.length < MAX_PLAYERS;

  return (
    <section className="lobby-panel">
      <div className="lobby-head">
        <h1 className="topbar-title">
          Fortune <span className="accent">District</span>
        </h1>
        {onOpenRules && <RulesButton onClick={onOpenRules} />}
      </div>
      {onQuickMatch && (
        <div className="quick-match">
          <p className="lobby-pitch">Buy districts, complete colour networks, and finish {ROUND_COUNT} rounds with the highest net worth.</p>
          <button type="button" className="action-button primary quick-match-button" onClick={onQuickMatch} disabled={quickPending || display.connectionState !== 'connected'} aria-busy={quickPending}>
            <span>{quickPending ? 'Starting…' : 'Quick match'}</span>
            <span className="value">{`you + ${MAX_PLAYERS - 1} bots · starts now`}</span>
          </button>
        </div>
      )}
      {onQuickMatch && <h2 className="lobby-subhead">Play with friends</h2>}
      {onBackToMenu ? (
        // S34: this lobby's room is gone — its roster and Ready/Start controls are dead, so show the way back instead.
        <div className="lobby-lost" role="status">
          <p className="lobby-lost-text">This room no longer exists.</p>
          <button type="button" className="action-button primary lobby-back" onClick={onBackToMenu}>
            Back to main menu
          </button>
        </div>
      ) : (
        <>
        <p className="status-line" style={{ padding: 0 }}>
          {display.connectionState} {room ? `· room ${room.roomId}` : ''}
        </p>
        <p>
          You are <strong>{self?.displayName ?? display.playerId}</strong>
          {isCreator ? (
            <span className="identity-badge" style={{ marginLeft: 8 }}>
              HOST
            </span>
          ) : null}
        </p>
        <ul className="lobby-roster">
          {entries.map(([id, p]) => (
            <li key={id}>
              <span>
                {id === display.creator ? <span className="host-mark">★ </span> : null}
                {p.displayName}
                {p.bot && <BotMarker />}
              </span>
              <span>
                {p.connected ? 'connected' : 'disconnected'} · {p.ready ? 'ready' : 'not ready'}
              </span>
            </li>
          ))}
        </ul>
        <div className="action-group">
          <button type="button" className="action-button primary" onClick={() => onReady(!(self?.ready ?? false))}>
            {self?.ready ? 'Unready' : 'Ready up'}
          </button>
          {isCreator && (
            <button type="button" className="action-button primary" onClick={onStart} disabled={!canStart}>
              <span>Start match</span>
              {!canStart && <span className="value">{`needs ${MIN_PLAYERS}+ ready`}</span>}
            </button>
          )}
          {isCreator && (
            <button type="button" className="action-button secondary" onClick={onStartWithBots} disabled={!canStartWithBots}>
              <span>Start with bots</span>
              <span className="value">{canStartWithBots ? `fills ${MAX_PLAYERS - entries.length} seat${MAX_PLAYERS - entries.length === 1 ? '' : 's'}` : !everyoneReady ? 'ready up first' : 'room full'}</span>
            </button>
          )}
        </div>
        </>
      )}
    </section>
  );
}

function MatchScreen({
  display,
  room,
  sessionRef,
  onCommand,
  onProposeTrade,
  onBackToLobby,
  onOpenRules,
  onRematch,
}: {
  readonly display: SessionDisplay;
  readonly room: RoomInfo | null;
  readonly sessionRef: React.RefObject<ClientSession | null>;
  readonly onCommand: (cmd: Command) => void;
  readonly onProposeTrade: (input: ProposeTradeInput) => void;
  /** S18: leave the finished match for a fresh lobby. */
  readonly onBackToLobby?: () => void;
  /** S29: the top bar's "?" opens the rules card. */
  readonly onOpenRules?: () => void;
  /** S30: "Play again" (true) or withdraw it (false), from the results screen. */
  readonly onRematch?: (accept: boolean) => void;
}) {
  const [selectedTileIndex, setSelectedTileIndex] = useState<number | null>(null);
  // S12: the district whose develop row is hovered — highlighted on the board. S15: a hovered network-progress row
  // highlights its missing district the same way (kept in its own state, so the develop list never clears it).
  const [developHover, setHoveredDevelopTile] = useState<number | null>(null);
  const [networkHover, setNetworkHover] = useState<number | null>(null);
  const hoveredDevelopTile = developHover ?? networkHover;
  const tileFocus = useMemo(() => ({ hover: setNetworkHover, select: setSelectedTileIndex }), []);
  // S17: sound on/off, persisted per browser; and the cue that plays the victory sound when the reveal reaches the winner.
  const [muted, setMuted] = useState<boolean>(() => readMuted());
  useEffect(() => writeMuted(muted), [muted]);
  // S25: the theme (Light / Dark / System) — a store initialised in main.tsx; the board repaints on the resolved value.
  const theme = useTheme();
  const [victoryCue, setVictoryCue] = useState<number | null>(null);
  // Real board state only — buildBoardRenderData returns null until a match has actually started (no fake board while connecting/in the lobby).
  const boardData = useMemo(() => buildBoardRenderData(display), [display]);
  const rollCommand = boardData?.rollCommand ?? null;
  // Stage 4 duplicate-roll-dispatch fix: ONE authoritative dispatch path. S1: the ActionPanel's Roll Dice button
  // is now the only roll control (the centre-board Phaser button was removed) and the only caller of this closure. The actual decision logic lives in
  // `evaluateRollDispatch` (boardData.ts, unit-tested there) — this ref just carries its own last return value
  // forward across renders, the same way a bare `useRef` boundary always does. It guarantees one click → one
  // ADVANCE however quickly the button is clicked.
  const dispatchedRollRef = useRef<Command | null>(null);
  // F1 roll-sequencing fix: the board's dice tumble presentation is now ALSO driven from this same single gate,
  // not from either Roll Dice button's own raw click (see BoardScene.beginRollPresentation's doc comment for the
  // bug this replaces: the side-panel button dispatched the real command but never showed any tumble at all, and
  // a center-button click shortly after could start a tumble for a roll whose result had already arrived). Setting
  // this to the exact `rollCommand` object just dispatched — never on a click that `evaluateRollDispatch` itself
  // decided was a no-op — is what BoardHost.tsx's own effect watches for.
  const [rollRequested, setRollRequested] = useState<Command | null>(null);
  const handleRollRequest = () => {
    const { shouldDispatch, next } = evaluateRollDispatch(dispatchedRollRef.current, rollCommand);
    dispatchedRollRef.current = next;
    if (shouldDispatch && rollCommand) {
      onCommand(rollCommand);
      setRollRequested(rollCommand);
    }
  };
  // B2.2: lifted from TopBar so both TopBar and the center HUD (BoardHost) share the one real ticking value instead of each running its own interval against the same ClientSession.
  const remainingSeconds = useRemainingSeconds(sessionRef, display.deadline);
  // S18b: the live auction's bar drains on the precise time left (same clock-offset-aware source).
  const remainingMsNow = useMemo(() => () => sessionRef.current?.remainingMs() ?? null, [sessionRef]);
  // B2.5 §14/16: the one authoritative "has the match actually ended" check — once true, the real MATCH_ENDED
  // ranking (display.matchResult) replaces the action panel; nothing before this point ever guesses a result.
  const matchComplete = isMatchComplete(display.gamePhase);
  // S10: hold the action panel's landing outcome until the board reports the latest move's pawn has arrived. The
  // hold starts in the very render the new move appears (no flash of the buy panel), and always ends — the board
  // resolves its own interruptions, and this failsafe releases it regardless.
  const moveSeq = display.lastMoveRoll?.seq ?? null;
  const [arrivedMoveSeq, setArrivedMoveSeq] = useState<number | null>(moveSeq);
  const landingPending = isLandingPending(moveSeq, arrivedMoveSeq);
  useEffect(() => {
    if (!landingPending) return undefined;
    const t = setTimeout(() => setArrivedMoveSeq(moveSeq), LANDING_GATE_FAILSAFE_MS);
    return () => clearTimeout(t);
  }, [landingPending, moveSeq]);

  return (
    <TileFocusContext.Provider value={tileFocus}>
      <TopBar display={display} room={room} remainingSeconds={remainingSeconds} muted={muted} onToggleMute={() => setMuted((m) => !m)} themePref={theme.pref} onThemeChange={setThemePref} onOpenRules={onOpenRules} />
      <div className="main-layout">
        <PlayerPanel display={display} />
        <div className="board-placeholder">
          <BoardHost data={boardData} remainingSeconds={remainingSeconds} onTileSelect={setSelectedTileIndex} onMoveSettled={setArrivedMoveSeq} highlightedTileIndex={landingPending ? null : hoveredDevelopTile} muted={muted} theme={theme.resolved} victoryCue={victoryCue} rollRequested={rollRequested} />
        </div>
        {/* S8: the move history lives in the right column, under the action panel — never an overlay on the board. */}
        <div className="right-column">
          {matchComplete ? <MatchResultPanel display={display} onWinnerRevealed={() => setVictoryCue((c) => (c ?? 0) + 1)} onBackToLobby={onBackToLobby} onRematch={onRematch} /> : <ActionPanel display={display} selectedTileIndex={selectedTileIndex} rollCommand={rollCommand} onRoll={handleRollRequest} onCommand={onCommand} onProposeTrade={onProposeTrade} landingPending={landingPending} hoveredDevelopTile={hoveredDevelopTile} onHoverDevelopTile={setHoveredDevelopTile} remainingSeconds={remainingSeconds} remainingMs={remainingMsNow} />}
          <HistoryRail display={display} />
        </div>
      </div>
      <BottomBar display={display} />
      {/* S17: rent you paid or were paid travels between the two player cards (a fixed overlay — never a layout change). */}
      <PaymentFlight display={display} held={landingPending} />
      {/* S18: every payment between you and another player, spelled out ("Bot 2 paid you ₡80" / "You paid Bot 2 ₡80"). */}
      <MoneyToasts display={display} held={landingPending} />
    </TileFocusContext.Provider>
  );
}

/**
 * B2.5 §14-17: the match's real final result — rendered only once `display.matchResult` actually exists (i.e. the
 * engine's own MATCH_ENDED event has fired). `ranking` is the exact authoritative order the engine computed
 * (descending Net Worth, ties kept in seat order) — never recomputed, re-sorted, or second-guessed here.
 * `ranking[0]` is the winner; there is no separate winner field to read instead.
 */
function MatchResultPanel({ display, onWinnerRevealed, onBackToLobby, onRematch }: { readonly display: SessionDisplay; readonly onWinnerRevealed?: () => void; readonly onBackToLobby?: (() => void) | undefined; readonly onRematch?: ((accept: boolean) => void) | undefined }) {
  const ranking = display.matchResult?.ranking ?? null;
  const total = ranking?.length ?? 0;
  // S17: the reveal is BUILT — last place first, then up to the winner, REVEAL_STEP_MS apart. A click (or Escape)
  // shows everything at once; reduced motion shows the final standings straight away.
  const [skipped, setSkipped] = useState(() => prefersReducedMotion());
  const [elapsed, setElapsed] = useState(0);
  // Keyed on WHO is ranked (not the array, which is rebuilt on every display update) and anchored once, so a
  // presence update mid-reveal never restarts it.
  const rankKey = ranking ? ranking.map((r) => r.player).join('|') : null;
  const startedAtRef = useRef<number | null>(null);
  useEffect(() => {
    if (rankKey === null || skipped) return undefined;
    if (startedAtRef.current === null) startedAtRef.current = performance.now();
    const startedAt = startedAtRef.current;
    const id = setInterval(() => {
      const t = performance.now() - startedAt;
      setElapsed(t);
      if (revealedCount(total, t) >= total) clearInterval(id);
    }, REVEAL_STEP_MS / 4);
    return () => clearInterval(id);
  }, [rankKey, skipped, total]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setSkipped(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const shown = skipped ? total : revealedCount(total, elapsed);
  const winnerShown = ranking !== null && total > 0 && shown >= total;
  const cuedRef = useRef(false);
  useEffect(() => {
    if (winnerShown && !cuedRef.current) {
      cuedRef.current = true;
      onWinnerRevealed?.();
    }
  }, [winnerShown, onWinnerRevealed]);

  return (
    <aside className={`panel result-panel${display.rematch ? ' has-rematch' : ''}`} onClick={() => setSkipped(true)}>
      <div className="turn-banner is-active">{winnerShown ? 'Match complete' : 'Final standings…'}</div>
      {!ranking && <p className="waiting-note">Finalizing result…</p>}
      {ranking && (
        <ol className="result-list">
          {ranking.map((entry, i) => (
            <ResultEntry
              key={entry.player}
              entry={entry}
              place={i + 1}
              revealed={i >= total - shown}
              isSelf={entry.player === display.playerId}
              isBot={display.players?.[entry.player]?.bot === true}
              name={display.players?.[entry.player]?.displayName ?? entry.player}
              propertyCount={display.propertyCounts?.[entry.player] ?? null}
            />
          ))}
        </ol>
      )}
      {winnerShown && onRematch && <RematchControls display={display} onRematch={onRematch} />}
      {winnerShown && onBackToLobby && (
        <button
          type="button"
          className={`action-button ${onRematch ? 'secondary' : 'primary'} back-to-lobby`}
          onClick={(e) => {
            e.stopPropagation();
            onBackToLobby();
          }}
        >
          Back to main menu
        </button>
      )}
    </aside>
  );
}

/**
 * S30: "Play again" on the results screen, and — once anyone has asked — who is coming: everyone who said yes, every
 * bot, and a bot in place of anyone who left or does not answer in time. The window is the server's (15 s from the
 * first click); nobody waits longer than that.
 */
function RematchControls({ display, onRematch }: { readonly display: SessionDisplay; readonly onRematch: (accept: boolean) => void }) {
  const view = rematchView(display);
  // The server's time left when this presence was built, counted down locally from when it arrived.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const receipt = useMemo(() => ({ at: performance.now(), msLeft: view.msLeftAtReceipt ?? 0 }), [display.rematch]);
  const [now, setNow] = useState(() => performance.now());
  const ticking = view.open && !view.starting;
  useEffect(() => {
    if (!ticking) return undefined;
    const id = setInterval(() => setNow(performance.now()), 250);
    return () => clearInterval(id);
  }, [ticking]);
  const seconds = Math.ceil(Math.max(0, receipt.msLeft - (now - receipt.at)) / 1000);
  const stop = (e: React.MouseEvent) => e.stopPropagation();
  return (
    <div className="rematch" onClick={stop}>
      {!view.open && (
        <button type="button" className="action-button primary play-again" onClick={() => onRematch(true)}>
          <span>Play again</span>
          <span className="value">same players</span>
        </button>
      )}
      {view.open && !view.starting && !view.accepted && (
        <>
          <p className="rematch-status" role="status">{`${view.askedBy ?? 'Someone'} wants to play again · ${seconds} s`}</p>
          <button type="button" className="action-button primary play-again" onClick={() => onRematch(true)}>
            <span>Play again</span>
            <span className="value">join them</span>
          </button>
        </>
      )}
      {view.open && !view.starting && view.accepted && (
        <>
          <p className="rematch-status" role="status">{`Starting in ${seconds} s · sooner if everyone answers`}</p>
          <button type="button" className="action-button secondary" onClick={() => onRematch(false)}>
            Not this time
          </button>
        </>
      )}
      {view.starting && (
        <p className="rematch-status" role="status">
          Starting the rematch…
        </p>
      )}
      {view.open && (
        <ul className="rematch-seats" aria-label="Who is coming">
          {view.seats.map((seat) => (
            <li key={seat.playerId} className={`is-${seat.status}`}>
              <span className="rematch-name">
                {seat.name}
                {seat.bot && <BotMarker />}
              </span>
              <span className="rematch-note">{seat.note}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** S30: the new room before the rematch starts (it starts itself, within seconds) — never the ordinary lobby. */
function RematchStarting({ display }: { readonly display: SessionDisplay }) {
  const players = Object.entries(display.players ?? {});
  return (
    <section className="lobby-panel rematch-starting" aria-busy="true">
      <h1 className="topbar-title">
        Fortune <span className="accent">District</span>
      </h1>
      <p className="lobby-pitch">Starting your rematch…</p>
      <ul className="lobby-roster">
        {players.map(([id, p]) => (
          <li key={id}>
            <span>
              {id === display.playerId ? 'You' : p.displayName}
              {p.bot && <BotMarker />}
            </span>
            <span>here</span>
          </li>
        ))}
      </ul>
      <p className="status-line" style={{ padding: 0 }}>
        It starts as soon as everyone is here, or within 10 seconds — a bot takes any seat still empty.
      </p>
    </section>
  );
}

function ResultEntry({ entry, place, revealed = true, isSelf, isBot, name, propertyCount }: { readonly entry: MatchRankingEntry; readonly place: number; readonly revealed?: boolean; readonly isSelf: boolean; readonly isBot: boolean; readonly name: string; readonly propertyCount: number | null }) {
  const classes = ['result-entry'];
  if (place === 1) classes.push('is-winner');
  // S17: hidden (space kept — nothing reflows) until its turn in the reveal.
  classes.push(revealed ? 'is-revealed' : 'is-pending');
  if (isSelf) classes.push('is-self');
  return (
    <li className={classes.join(' ')} style={{ ['--seat-color' as string]: seatColorHex(entry.player) }}>
      <span className="result-place">{place}</span>
      <span className="result-body">
        <span className="result-name">
          {isSelf ? 'You' : name}
          {isBot && <BotMarker />}
          {place === 1 && <span className="result-winner-tag">Winner</span>}
        </span>
        <span className="result-meta">
          {propertyCount ?? 0} {propertyCount === 1 ? 'district' : 'districts'}
        </span>
      </span>
      <span className="result-networth">
        {CURRENCY_SYMBOL}
        {entry.netWorth.toLocaleString('en-US')}
      </span>
    </li>
  );
}

const THEME_LABEL: Readonly<Record<ThemePref, string>> = { light: 'Light', dark: 'Dark', system: 'System' };

/** S27d: one side of a City Pulse event — "▲ ◆ Technology ×1.5" (filled while active, outlined while it is the next one). */
function PulseChip({ role, network, next }: { readonly role: PulseRole; readonly network: NetworkId; readonly next: boolean }) {
  return (
    <span className={`pulse-chip is-${role}${next ? ' is-next' : ''}`} style={{ ['--category-color' as string]: categoryColorVar(network) }} title={`${network} landing income ${pulseFactorText(role)}${next ? ' from the next event' : ''}`}>
      <span className="pulse-chip-arrow" aria-hidden="true">
        {role === 'boost' ? (next ? '△' : '▲') : next ? '▽' : '▼'}
      </span>
      {network}
      <span className="pulse-chip-factor">{pulseFactorText(role)}</span>
    </span>
  );
}

/**
 * S27d: City Pulse in the top bar, beside the round — the active event and, just as legibly, the NEXT one with the
 * round it lands (the telegraph is the point of the mechanic: it is known a full round ahead). The next group
 * re-mounts when a new event is announced, so its heads-up flash plays exactly once.
 */
function CityPulseReadout({ pulse }: { readonly pulse: NonNullable<SessionDisplay['cityPulse']> }) {
  if (!pulse.active && !pulse.next) return null;
  return (
    <div className="pulse-readout" role="group" aria-label="City Pulse">
      {pulse.active && (
        <span className="pulse-group is-active">
          <span className="pulse-label">Pulse</span>
          <PulseChip role="boost" network={pulse.active.boosted} next={false} />
          <PulseChip role="suppress" network={pulse.active.suppressed} next={false} />
        </span>
      )}
      {pulse.next && (
        <span key={pulse.next.round} className="pulse-group is-next">
          <span className="pulse-label">Next · round {pulse.next.round}</span>
          <PulseChip role="boost" network={pulse.next.boosted} next />
          <PulseChip role="suppress" network={pulse.next.suppressed} next />
        </span>
      )}
    </div>
  );
}

/** S25: the theme switch — three states in the top bar beside mute; System follows the device's light/dark setting. */
function ThemeSwitch({ pref, onChange }: { readonly pref: ThemePref; readonly onChange: (pref: ThemePref) => void }) {
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Colour theme">
      {THEME_PREFS.map((p) => (
        <button key={p} type="button" role="radio" aria-checked={pref === p} className={`theme-switch-option${pref === p ? ' is-selected' : ''}`} title={p === 'system' ? 'Follow the device setting' : `${THEME_LABEL[p]} theme`} onClick={() => onChange(p)}>
          {THEME_LABEL[p]}
        </button>
      ))}
    </div>
  );
}

/** S29: the "?" control — in the lobby and in the match top bar — that opens the rules card. */
function RulesButton({ onClick }: { readonly onClick: () => void }) {
  return (
    <button type="button" className="rules-toggle" aria-label="How to play" title="How to play" aria-haspopup="dialog" onClick={onClick}>
      ?
    </button>
  );
}

/**
 * S29: the rules card — one screen (fits 1280×800 without scrolling), every figure from engine-v2's constants
 * (adapters/rulesCard.ts). A modal dialog over whatever is on screen: Escape, the backdrop or the button closes it,
 * and focus returns to where it was. A match keeps running underneath — the server's clock does not pause.
 */
function RulesCard({ onClose }: { readonly onClose: () => void }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      previous?.focus();
    };
  }, []);
  const sections = useMemo(() => rulesSections(), []);
  return (
    <div className="rules-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="rules-card" role="dialog" aria-modal="true" aria-labelledby="rules-title">
        <header className="rules-head">
          <h2 id="rules-title">How to play</h2>
          <button type="button" className="rules-close" aria-label="Close the rules" onClick={onClose}>
            ×
          </button>
        </header>
        <div className="rules-grid">
          {sections.map((section) => (
            <section key={section.id} className={`rules-section rules-${section.id}${section.key ? ' is-key' : ''}`}>
              <h3>{section.title}</h3>
              {section.lines.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </section>
          ))}
        </div>
        <footer className="rules-foot">
          <button ref={closeRef} type="button" className="action-button primary" onClick={onClose}>
            Got it
          </button>
        </footer>
      </div>
    </div>
  );
}

function TopBar({
  display,
  room,
  remainingSeconds,
  muted = false,
  onToggleMute,
  themePref,
  onThemeChange,
  onOpenRules,
}: {
  readonly display: SessionDisplay;
  readonly room: RoomInfo | null;
  readonly remainingSeconds: number | null;
  /** S29: the rules card, from a "?" beside the theme switch. */
  readonly onOpenRules?: (() => void) | undefined;
  /** S17: sound on/off — the choice persists (ui/controls.ts). */
  readonly muted?: boolean;
  readonly onToggleMute?: () => void;
  /** S25: the theme choice — Light / Dark / System (persisted like mute; System follows prefers-color-scheme). */
  readonly themePref?: ThemePref;
  readonly onThemeChange?: (pref: ThemePref) => void;
}) {
  const districtCode = room ? room.roomId.slice(0, 4).toUpperCase() : '····';

  // B2.5 §3/13/14: the same authoritative helpers BoardScene's center HUD uses (boardData.ts) — one definition of
  // "final round"/"match complete" shared by both surfaces, so they can never say different things.
  const matchComplete = isMatchComplete(display.gamePhase);
  const finalRound = isFinalRound(display.round, ROUND_COUNT);
  const roundText = matchComplete ? 'Match complete' : finalRound ? 'Final round' : `Round ${display.round ?? '—'} / ${ROUND_COUNT}`;

  return (
    <header className="topbar">
      <div className="topbar-brand">
        <span className="topbar-brand-name">
          Fortune <span className="accent">District</span>
        </span>
        <span className="topbar-brand-code">District // {districtCode}</span>
      </div>

      <div className="topbar-centre">
        <span className={`topbar-round${matchComplete || finalRound ? ' is-emphasized' : ''}`}>{roundText}</span>
        {!matchComplete && display.cityPulse && <CityPulseReadout pulse={display.cityPulse} />}
      </div>

      <div className="topbar-right">
        {onOpenRules && <RulesButton onClick={onOpenRules} />}
        {themePref && onThemeChange && <ThemeSwitch pref={themePref} onChange={onThemeChange} />}
        {onToggleMute && (
          <button type="button" className={`mute-toggle${muted ? ' is-muted' : ''}`} aria-pressed={muted} aria-label={muted ? 'Sound is off — turn it on' : 'Sound is on — mute'} title={muted ? 'Sound off' : 'Sound on'} onClick={onToggleMute}>
            {muted ? '🔇' : '🔊'}
          </button>
        )}
        {remainingSeconds !== null && (
          <span className={`topbar-timer${isLowTime(remainingSeconds) ? ' is-low' : ''}`} role="timer" aria-live={isLowTime(remainingSeconds) ? 'polite' : 'off'}>
            {`${Math.floor(remainingSeconds / 60)}:${String(remainingSeconds % 60).padStart(2, '0')}`}
          </span>
        )}
      </div>
    </header>
  );
}

function PropertyCard({ property }: { readonly property: OwnedProperty }) {
  const classes = ['property-card', 'state-mine'];
  if (property.completedNetwork) classes.push('state-completed');
  if (property.pledged) classes.push('state-pledged');

  return (
    <li className={classes.join(' ')} style={{ ['--category-color' as string]: categoryColorVar(property.network) }}>
      <span className="property-glyph">{categoryGlyph(property.network)}</span>
      <span className="property-body">
        <div className="property-name">
          {property.name}
          {property.pledged && <span title="Pledged — not tradeable, no income until recovered"> 🔒</span>}
        </div>
        <div className="property-meta">
          {property.network} · {CURRENCY_SYMBOL}
          {property.price}
        </div>
      </span>
      <span className="upgrade-dots" aria-label={`development level ${property.developmentLevel} of ${MAX_DEVELOPMENT_LEVEL}`}>
        {Array.from({ length: MAX_DEVELOPMENT_LEVEL }, (_, i) => (
          <span key={i} className={`upgrade-dot${i < property.developmentLevel ? ' filled' : ''}`} />
        ))}
      </span>
    </li>
  );
}

function PlayerCard({
  id,
  name,
  cash,
  propertyCount,
  debt,
  seatColor,
  isSelf,
  isTurn,
  isBot,
}: {
  readonly id: PlayerId;
  readonly name: string;
  readonly cash: number | null;
  readonly propertyCount: number | null;
  readonly debt: number | null;
  readonly seatColor: string;
  readonly isSelf: boolean;
  readonly isTurn: boolean;
  readonly isBot: boolean;
}) {
  const cashFlash = useRecentlyChanged(isSelf ? cash : null);
  const debtFlash = useRecentlyChanged(isSelf ? debt : null);
  const classes = ['player-card'];
  if (isSelf) classes.push('is-self');
  if (isTurn) classes.push(isSelf ? 'is-turn' : 'is-active-turn');

  return (
    <li className={classes.join(' ')} style={{ ['--seat-color' as string]: seatColor }} data-player-id={id}>
      <div className="player-card-head">
        <span className="player-card-name">
          {isSelf ? '● YOU' : name}
          {isBot && <BotMarker />}
        </span>
      </div>
      <div className={`player-card-cash${cashFlash ? ' flash' : ''}`}>
        {CURRENCY_SYMBOL}
        {cash?.toLocaleString('en-US') ?? '—'}
      </div>
      <div className="player-card-meta">
        <span className="player-card-property-dot" />
        {propertyCount ?? 0} {propertyCount === 1 ? 'district' : 'districts'}
      </div>
      {/* Persistent, non-compounding debt (v0.2 Core Rule Decisions point 5) — its own row/color, never folded into or presented as spendable cash. No separate Leverage credit line exists in engine-v2 (RETAINED as a future v1.1 feature, not implemented — see the Stage 4 report). */}
      {debt !== null && debt > 0 && (
        <div className={`player-card-debt${debtFlash ? ' flash' : ''}`}>
          Debt {CURRENCY_SYMBOL}
          {debt.toLocaleString('en-US')}
        </div>
      )}
    </li>
  );
}

function PlayerPanel({ display }: { readonly display: SessionDisplay }) {
  const players = display.players ?? {};
  const entries = Object.entries(players) as [PlayerId, (typeof players)[PlayerId]][];
  const netWorthFlash = useRecentlyChanged(display.netWorth);

  return (
    <aside className="panel player-panel">
      {display.playerId && (
        <div className="hero-value">
          <p className="hero-value-label">Net worth</p>
          <p className={`hero-value-number secondary${netWorthFlash ? ' flash' : ''}`}>
            {CURRENCY_SYMBOL}
            {display.netWorth?.toLocaleString('en-US') ?? '—'}
          </p>
        </div>
      )}

      {/* S15: network progress first — the information that makes someone want to trade, never below the fold. */}
      <NetworkProgress display={display} />

      <p className="panel-label">Players</p>
      <ul className="player-list">
        {entries.map(([id]) => (
          <PlayerCard
            key={id}
            id={id}
            name={players[id]?.displayName ?? id}
            cash={display.playerCash?.[id] ?? null}
            propertyCount={display.propertyCounts?.[id] ?? null}
            debt={display.playerDebt?.[id] ?? null}
            seatColor={seatColorHex(id)}
            isSelf={id === display.playerId}
            isTurn={id === display.activePlayer}
            isBot={players[id]?.bot === true}
          />
        ))}
      </ul>

      {display.ownedProperties && display.ownedProperties.length > 0 && (
        <div className="districts-section">
          <p className="panel-label">Districts · {display.ownedProperties.length}</p>
          {/* S15: the one part of this panel that scrolls, and only when the list is genuinely long. */}
          <ul className="property-list">
            {display.ownedProperties.map((p) => (
              <PropertyCard key={p.tileIndex} property={p} />
            ))}
          </ul>
        </div>
      )}
    </aside>
  );
}

/**
 * S13c: the reason to trade at all — every network the viewer is one district away from, as "2 of 3 — Living",
 * naming the missing district and who holds it. The same districts carry a ★ on the board.
 */
function NetworkProgress({ display }: { readonly display: SessionDisplay }) {
  const focus = useContext(TileFocusContext);
  if (!display.playerId || !display.boardOwnership) return null;
  const oneAway = networksOneAway(display.boardOwnership, display.playerId);
  const complete = new Set((display.ownedProperties ?? []).filter((p) => p.completedNetwork).map((p) => p.network));
  const nameOf = (id: PlayerId): string => display.players?.[id]?.displayName ?? id;
  return (
    <section className="network-progress" aria-label="Your networks">
      <p className="panel-label">Your networks</p>
      {oneAway.length === 0 && complete.size === 0 && <p className="network-progress-legend">Own all 3 districts of a colour for ×1.25 income and {CURRENCY_SYMBOL}31 a round.</p>}
      <ul className="network-progress-list">
        {[...complete].map((network) => (
          <li key={network} className="network-progress-row is-complete" style={{ ['--category-color' as string]: categoryColorVar(network) }}>
            <span className="network-progress-count">
              {categoryGlyph(network)} {network} — complete ✓
            </span>
          </li>
        ))}
        {oneAway.map((n) => {
          const missing = display.board?.[n.missing];
          return (
            // S15: hover shows the missing district on the board; click selects it (its card appears in the action panel).
            <li
              key={n.network}
              className="network-progress-row is-actionable"
              style={{ ['--category-color' as string]: categoryColorVar(n.network) }}
              tabIndex={0}
              onMouseEnter={() => focus?.hover(n.missing)}
              onMouseLeave={() => focus?.hover(null)}
              onFocus={() => focus?.hover(n.missing)}
              onBlur={() => focus?.hover(null)}
              onClick={() => focus?.select(n.missing)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') focus?.select(n.missing);
              }}
            >
              <span className="network-progress-count">
                {categoryGlyph(n.network)} 2 of 3 — {n.network}
              </span>
              <span className="network-progress-missing">
                {n.completable ? '★ ' : ''}Needs <strong>{missing?.name ?? `tile #${n.missing}`}</strong> · {n.missingOwner ? `owned by ${nameOf(n.missingOwner)}` : 'unowned'}
                {!n.completable && ' · a pledged district must be recovered first'}
              </span>
            </li>
          );
        })}
      </ul>
      {oneAway.length > 0 && <p className="network-progress-legend">★ marks it on the board — hover a row to find it.</p>}
    </section>
  );
}

/** S15: lets panels outside the board (network progress) point at a district on it — hover highlights, click selects. */
const TileFocusContext = createContext<{ readonly hover: (tileIndex: number | null) => void; readonly select: (tileIndex: number) => void } | null>(null);

/**
 * S13c: trading lives in the right-hand action panel (it used to sit at the bottom of the left panel, off-screen).
 * `TradesSection` sits right under the turn banner: every offer addressed to the viewer as a full card (both sides,
 * cash included, what it completes for either side, when it expires) and the viewer's own outstanding offer. The
 * propose flow is `ProposeTradeForm`, opened from the action panel's "Propose a trade" button during the viewer's
 * own action step. Cash choices are the LOCKED tiers (TRADE_CASH_TIERS above); each side is at most one unpledged
 * district, optionally with a cash tier beside it — the shape engine-v2 accepts since S13b — and the engine's own
 * `validateTradeOffer` (via tradeInsight.proposalProblem) gates Send, so the form cannot send an offer the server
 * would refuse.
 */

/**
 * S26: one district as a CARD — the same card everywhere a trade shows a district (choosing it in the form, reading
 * it in an offer): name, network, development level and price. A pressable button while choosing; `hint` names what
 * taking or giving it would complete (S13c). S35: nothing on it is ever cut — every line wraps instead of ending in an
 * ellipsis, the level and the value are each kept whole, and the tier word (Entry/Growth/Premium) is gone: it was what
 * crowded the price off the line. The value is the district's NET-WORTH value (price + development spend, half price
 * while pledged — the engine's own count), labelled "worth" so it is never mistaken for the list price shown on the
 * board; hovering it gives the breakdown. That is what a player actually gives up — a developed district is worth
 * more than its list price (the S14c bot exploit turned on exactly that).
 */
function TradeDistrict({ facts, selected = false, onSelect, hint = null }: { readonly facts: DistrictFacts; readonly selected?: boolean; readonly onSelect?: () => void; readonly hint?: { readonly text: string; readonly yours: boolean } | null }) {
  const style = { ['--category-color' as string]: categoryColorVar(facts.network) };
  const body = (
    <>
      <span className="trade-district-name">{facts.name}</span>
      <span className="trade-district-meta">
        {categoryGlyph(facts.network)} {facts.network}
      </span>
      <span className="trade-district-meta trade-district-value" title={valueBreakdown(facts, CURRENCY_SYMBOL)}>
        <span className="trade-district-level">L{facts.level}</span> ·{' '}
        <span className="trade-district-price">
          <span className="trade-district-worth">worth</span> {CURRENCY_SYMBOL}
          {facts.value.toLocaleString('en-US')}
        </span>
      </span>
      {hint && <span className={`trade-district-hint${hint.yours ? ' is-yours' : ' is-theirs'}`}>{hint.text}</span>}
    </>
  );
  if (!onSelect) return <span className="trade-district" style={style}>{body}</span>;
  return (
    <button type="button" className={`trade-district is-choice${selected ? ' is-selected' : ''}`} style={style} aria-pressed={selected} onClick={onSelect}>
      {body}
    </button>
  );
}

/** S26: a party's name in their seat colour — "You give", "Bot 1 gives". A long name truncates; the verb (the direction) never does. */
function TradeParty({ seat, label }: { readonly seat: string; readonly label: string }) {
  const cut = label.lastIndexOf(' ');
  const name = cut > 0 ? label.slice(0, cut) : label;
  const verb = cut > 0 ? label.slice(cut + 1) : '';
  return (
    <span className="trade-side-label" style={{ ['--seat-color' as string]: seat }} title={label}>
      <span className="trade-party-dot" aria-hidden="true" />
      <span className="trade-party-name">{name}</span>
      {verb && <span className="trade-party-verb">{verb}</span>}
    </span>
  );
}

/** S13c: one side of a trade in full — the district AND any cash beside it (a district-plus-cash side never hides the cash). S26: headed by the party, as a card. */
function TradeSideView({ display, side, label, party }: { readonly display: SessionDisplay; readonly side: TradeOfferView; readonly label: string; readonly party: PlayerId }) {
  const facts = side.tileIndex !== null ? districtFacts(display.board, display.boardOwnership, side.tileIndex) : null;
  return (
    <div className="trade-side" style={{ ['--seat-color' as string]: seatColorHex(party) }}>
      <TradeParty seat={seatColorHex(party)} label={label} />
      {facts && <TradeDistrict facts={facts} />}
      {side.cash > 0 && (
        <span className="trade-cash">
          {facts ? '+ ' : ''}
          {CURRENCY_SYMBOL}
          {side.cash}
        </span>
      )}
      {!facts && side.cash === 0 && <span className="trade-cash is-none">Nothing</span>}
    </div>
  );
}

/** S26: the two sides of a deal facing each other — the proposer always on the left, so an offer reads the way it was built. */
function TradeColumns({ left, right }: { readonly left: React.ReactNode; readonly right: React.ReactNode }) {
  return (
    <div className="trade-sides">
      {left}
      <span className="trade-exchange" aria-label="in exchange for">
        ⇄
      </span>
      {right}
    </div>
  );
}

/** S13c: what a trade completes — for the viewer and for the other party. The reason to trade at all (S26: shown prominently). */
function CompletionTags({ forYou, forThem, themName }: { readonly forYou: readonly NetworkId[]; readonly forThem: readonly NetworkId[]; readonly themName: string }) {
  if (forYou.length === 0 && forThem.length === 0) return <p className="trade-completion-none">Completes no network for either side</p>;
  return (
    <div className="trade-completions">
      {forYou.map((n) => (
        <span key={`you-${n}`} className="trade-completion is-yours">
          ★ Completes your {n}
        </span>
      ))}
      {forThem.map((n) => (
        <span key={`them-${n}`} className="trade-completion is-theirs">
          ⚠ Completes {themName}&apos;s {n}
        </span>
      ))}
    </div>
  );
}

function TradesSection({ display, onCommand }: { readonly display: SessionDisplay; readonly onCommand: (cmd: Command) => void }) {
  const incoming = display.incomingTradeOffers ?? [];
  const mine = display.myPendingTrade;
  const liveIds = incoming.filter((o) => o.expiredReason === undefined).map((o) => o.tradeId);
  const liveKey = liveIds.join(',');
  const sectionRef = useRef<HTMLElement | null>(null);
  // S26: your own pending offer is compact by default — you built it; "Details" shows its two sides.
  const [showMine, setShowMine] = useState(false);
  // A NEW offer for the viewer brings this section into view inside the (internally scrolling) action panel.
  const seenRef = useRef<ReadonlySet<number>>(new Set());
  useEffect(() => {
    const fresh = liveIds.some((id) => !seenRef.current.has(id));
    seenRef.current = new Set(liveIds);
    if (fresh) sectionRef.current?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [liveKey]);

  if (!mine && incoming.length === 0) return null;

  const tileName = (tileIndex: TileIndex | null): string => {
    if (tileIndex === null) return '';
    const t = display.board?.[tileIndex];
    return t ? t.name : `tile #${tileIndex}`;
  };
  const nameOf = (id: PlayerId): string => display.players?.[id]?.displayName ?? id;
  const legal = display.legalCommandList ?? [];
  const canAccept = (tradeId: number): boolean => legal.some((c) => c.type === 'ACCEPT_TRADE' && c.tradeId === tradeId);
  const canCancel = (tradeId: number): boolean => legal.some((c) => c.type === 'CANCEL_TRADE' && c.tradeId === tradeId);
  const waitNote = display.gamePhase === 'auction' ? 'You can answer once the auction closes.' : display.gamePhase === 'obligation' ? 'You can answer once the payment is settled.' : 'You can’t answer this right now.';
  // S11: an offer the engine's ACCEPT re-check would now refuse (`expiredReason`, sessionDisplay.ts) is shown as
  // expired, never as accept-able. The wording is from the viewer's side; the verdict itself is the engine's.
  const expiredDetail = (offer: IncomingTradeOfferView): string => {
    const owned = display.boardOwnership ?? {};
    if (offer.give.tileIndex !== null) {
      const entry = owned[offer.give.tileIndex];
      if (entry?.owner !== offer.proposer) return `${nameOf(offer.proposer)} no longer owns ${tileName(offer.give.tileIndex)}.`;
      if (entry.pledged) return `${tileName(offer.give.tileIndex)} is now pledged.`;
    }
    if (offer.receive.tileIndex !== null) {
      const entry = owned[offer.receive.tileIndex];
      if (entry?.owner !== display.playerId) return `You no longer own ${tileName(offer.receive.tileIndex)}.`;
      if (entry.pledged) return `Your ${tileName(offer.receive.tileIndex)} is now pledged.`;
    }
    if (offer.give.cash > (display.playerCash?.[offer.proposer] ?? 0)) return `${nameOf(offer.proposer)} can no longer afford ${CURRENCY_SYMBOL}${offer.give.cash}.`;
    if (offer.receive.cash > (display.cash ?? 0)) return `You can no longer afford ${CURRENCY_SYMBOL}${offer.receive.cash}.`;
    return offer.expiredReason ?? '';
  };
  const sideOf = (o: TradeOfferView): TradeSide => ({ district: o.tileIndex, cash: o.cash });

  return (
    <section className={`trades-section${incoming.length + (mine ? 1 : 0) > 1 ? ' is-multi' : ''}`} aria-label="Trades" ref={sectionRef}>
      <p className="panel-label">
        Trades
        {liveIds.length > 0 && (
          <span className="trade-badge">
            {liveIds.length} offer{liveIds.length === 1 ? '' : 's'} for you
          </span>
        )}
      </p>

      {incoming.map((offer) =>
        offer.expiredReason !== undefined ? (
          <div className="trade-card trade-card-expired" key={offer.tradeId}>
            <div className="trade-card-head">
              <span className="trade-card-title">Offer from {nameOf(offer.proposer)}</span>
            </div>
            <TradeColumns
              left={<TradeSideView display={display} side={offer.give} label={`${nameOf(offer.proposer)} gives`} party={offer.proposer} />}
              right={<TradeSideView display={display} side={offer.receive} label="You give" party={display.playerId ?? ""} />}
            />
            <p className="trade-expired-note" role="status">
              <span className="trade-expired-tag">Expired</span> {expiredDetail(offer)}
            </p>
            {canCancel(offer.tradeId) && (
              <button type="button" className="action-button secondary" onClick={() => display.playerId && onCommand({ type: 'CANCEL_TRADE', by: display.playerId, tradeId: offer.tradeId })}>
                Dismiss
              </button>
            )}
          </div>
        ) : (
          <IncomingOfferCard
            key={offer.tradeId}
            display={display}
            offer={offer}
            proposerName={nameOf(offer.proposer)}
            completions={display.playerId ? tradeCompletions(display.board, display.boardOwnership, offer.proposer, display.playerId, sideOf(offer.give), sideOf(offer.receive)) : { forProposer: [], forCounterparty: [] }}
            canAccept={canAccept(offer.tradeId)}
            canDecline={canCancel(offer.tradeId)}
            waitNote={waitNote}
            onCommand={onCommand}
          />
        ),
      )}

      {mine && display.playerId && (
        <div className={`trade-card trade-card-mine${display.gamePhase !== 'turn' ? ' is-waiting' : ''}${showMine ? '' : ' is-compact'}`}>
          {(display.gamePhase !== 'turn' || !showMine) && (
            <p className="trade-brief">
              {[mine.give.tileIndex !== null ? tileName(mine.give.tileIndex) : null, mine.give.cash > 0 ? `${CURRENCY_SYMBOL}${mine.give.cash}` : null].filter(Boolean).join(' + ')} for{' '}
              {[mine.receive.tileIndex !== null ? tileName(mine.receive.tileIndex) : null, mine.receive.cash > 0 ? `${CURRENCY_SYMBOL}${mine.receive.cash}` : null].filter(Boolean).join(' + ')}
            </p>
          )}
          <div className="trade-card-head">
            <span className="trade-card-title">Your offer to {nameOf(mine.counterparty)}</span>
            <span className="trade-expiry">{expiryText('you', true, display.activePlayer === display.playerId, mine.survivedProposerTurnEnd === true)}</span>
          </div>
          <TradeColumns
            left={<TradeSideView display={display} side={mine.give} label="You give" party={display.playerId} />}
            right={<TradeSideView display={display} side={mine.receive} label={`${nameOf(mine.counterparty)} gives`} party={mine.counterparty} />}
          />
          {display.gamePhase === 'turn' && (
            <button type="button" className="trade-details-toggle" aria-expanded={showMine} onClick={() => setShowMine((v) => !v)}>
              {showMine ? 'Hide details' : 'Details'}
            </button>
          )}
          {(() => {
            const c = tradeCompletions(display.board, display.boardOwnership, display.playerId, mine.counterparty, sideOf(mine.give), sideOf(mine.receive));
            return <CompletionTags forYou={c.forProposer} forThem={c.forCounterparty} themName={nameOf(mine.counterparty)} />;
          })()}
          {display.gamePhase === 'turn' && (
            <button type="button" className="action-button secondary" onClick={() => display.playerId && onCommand({ type: 'CANCEL_TRADE', by: display.playerId, tradeId: mine.tradeId })}>
              Cancel offer
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** S15: the one-line stand-in for TradesSection while the propose form is open. */
function TradesSummary({ display }: { readonly display: SessionDisplay }) {
  const live = (display.incomingTradeOffers ?? []).filter((o) => o.expiredReason === undefined).length;
  if (live === 0 && !display.myPendingTrade) return null;
  return (
    <p className="trades-summary" role="status">
      ⇄ {live > 0 ? `${live} offer${live === 1 ? '' : 's'} waiting for you` : ''}
      {live > 0 && display.myPendingTrade ? ' · ' : ''}
      {display.myPendingTrade ? 'your offer is pending' : ''} — shown again when you close the form
    </p>
  );
}

/** S13c: a live offer addressed to the viewer. Accept/Decline appear only when the engine would take them (never during an auction or an obligation). */
function IncomingOfferCard({
  display,
  offer,
  proposerName,
  completions,
  canAccept,
  canDecline,
  waitNote,
  onCommand,
}: {
  readonly display: SessionDisplay;
  readonly offer: IncomingTradeOfferView;
  readonly proposerName: string;
  readonly completions: { readonly forProposer: readonly NetworkId[]; readonly forCounterparty: readonly NetworkId[] };
  readonly canAccept: boolean;
  readonly canDecline: boolean;
  readonly waitNote: string;
  readonly onCommand: (cmd: Command) => void;
}) {
  // S15: while it can't be answered (auction / obligation) the card shrinks to its title, a one-line summary and why.
  const waiting = !canAccept && !canDecline;
  const brief = (o: TradeOfferView): string => [o.tileIndex !== null ? (display.board?.[o.tileIndex]?.name ?? `tile #${o.tileIndex}`) : null, o.cash > 0 ? `${CURRENCY_SYMBOL}${o.cash}` : null].filter(Boolean).join(' + ');
  return (
    <div className={`trade-card trade-card-incoming${waiting ? ' is-waiting' : ''}`}>
      {waiting && (
        <p className="trade-brief">
          {brief(offer.give)} for your {brief(offer.receive)}
        </p>
      )}
      <div className="trade-card-head">
        <span className="trade-card-title">Offer from {proposerName}</span>
        <span className="trade-expiry">{expiryText(proposerName, false, display.activePlayer === offer.proposer, offer.survivedProposerTurnEnd === true)}</span>
      </div>
      <TradeColumns
        left={<TradeSideView display={display} side={offer.give} label={`${proposerName} gives`} party={offer.proposer} />}
        right={<TradeSideView display={display} side={offer.receive} label="You give" party={display.playerId ?? ""} />}
      />
      <CompletionTags forYou={completions.forCounterparty} forThem={completions.forProposer} themName={proposerName} />
      {canAccept || canDecline ? (
        <div className="action-group trade-actions">
          {canAccept && (
            <button type="button" className="action-button primary" onClick={() => display.playerId && onCommand({ type: 'ACCEPT_TRADE', by: display.playerId, tradeId: offer.tradeId })}>
              Accept
            </button>
          )}
          {canDecline && (
            <button type="button" className="action-button secondary" onClick={() => display.playerId && onCommand({ type: 'CANCEL_TRADE', by: display.playerId, tradeId: offer.tradeId })}>
              Decline
            </button>
          )}
        </div>
      ) : (
        <p className="trade-wait-note">{waitNote}</p>
      )}
    </div>
  );
}

/** S26: the four LEGAL cash tiers as a segmented control (never a free amount — the engine refuses anything else). */
function CashTiers({ value, onChange, label }: { readonly value: number; readonly onChange: (cash: number) => void; readonly label: string }) {
  return (
    <div className="trade-cash-tiers" role="radiogroup" aria-label={label}>
      {[0, ...TRADE_CASH_TIERS].map((t) => (
        <button key={t} type="button" role="radio" aria-checked={value === t} className={`trade-cash-tier${value === t ? ' is-selected' : ''}`} onClick={() => onChange(t)}>
          {CURRENCY_SYMBOL}
          {t}
        </button>
      ))}
    </div>
  );
}

/**
 * S26: the trade builder — the two sides of the deal facing each other, each a party (name and seat colour), a set of
 * district CARDS to pick from (tap again to take it back) and the four legal cash tiers. What the deal completes for
 * either side is shown as it takes shape; Send is the one strong action, disabled with a plain-language reason until
 * the engine would accept the offer (proposalProblem → validateTradeOffer still gates it). The card lists scroll
 * inside the form and the form takes only the height the action panel has left, so it always fits.
 */
function ProposeTradeForm({ display, onProposeTrade, onClose }: { readonly display: SessionDisplay; readonly onProposeTrade: (input: ProposeTradeInput) => void; readonly onClose: () => void }) {
  const me = display.playerId ?? '';
  const others = Object.keys(display.players ?? {}).filter((id) => id !== display.playerId);
  const [counterparty, setCounterparty] = useState<PlayerId>(others[0] ?? '');
  const [giveDistrict, setGiveDistrict] = useState<TileIndex | null>(null);
  const [giveCash, setGiveCash] = useState<number>(0);
  const [receiveDistrict, setReceiveDistrict] = useState<TileIndex | null>(null);
  const [receiveCash, setReceiveCash] = useState<number>(0);

  const myDistricts = (display.ownedProperties ?? []).filter((p) => !p.pledged).map((p) => p.tileIndex);
  const theirDistricts = Object.entries(display.boardOwnership ?? {})
    .filter(([, entry]) => entry.owner === counterparty && !entry.pledged)
    .map(([tileIndex]) => Number(tileIndex));

  // S11: a chosen counterparty district that drops out of the refreshed list (traded away, or pledged) is cleared,
  // never sent, and the player is told why. Switching counterparty clears the choice silently instead.
  const receiveStillOffered = receiveDistrict !== null && theirDistricts.includes(receiveDistrict);
  const [lostDistrict, setLostDistrict] = useState<{ readonly tileIndex: TileIndex; readonly owner: PlayerId; readonly pledged: boolean } | null>(null);
  useEffect(() => {
    if (receiveDistrict === null || receiveStillOffered) return;
    const entry = display.boardOwnership?.[receiveDistrict];
    setLostDistrict({ tileIndex: receiveDistrict, owner: counterparty, pledged: entry?.owner === counterparty && entry.pledged });
    setReceiveDistrict(null);
  }, [receiveDistrict, receiveStillOffered, counterparty, display.boardOwnership]);
  // My own chosen district can drop out too (pledged in a rescue): just clear it.
  useEffect(() => {
    if (giveDistrict !== null && !myDistricts.includes(giveDistrict)) setGiveDistrict(null);
  }, [giveDistrict, myDistricts]);

  const giveSide: TradeSide = { district: giveDistrict, cash: giveCash };
  const receiveSide: TradeSide = { district: receiveDistrict, cash: receiveCash };
  const themName = display.players?.[counterparty]?.displayName ?? counterparty;
  // The engine's own verdict (validateTradeOffer) gates Send; proposalBlocker words the usual cases from the player's side.
  const engineProblem = counterparty !== '' ? proposalProblem(display.boardOwnership, display.playerCash, me, counterparty, giveSide, receiveSide) : null;
  const blocker = proposalBlocker({ hasCounterparty: counterparty !== '', give: giveSide, receive: receiveSide, myCash: display.playerCash?.[me] ?? 0, theirCash: display.playerCash?.[counterparty] ?? 0, themName, engineProblem });
  const canSubmit = blocker === null && engineProblem === null && (receiveDistrict === null || receiveStillOffered);

  const submit = () => {
    if (!canSubmit) return;
    onProposeTrade({ counterparty, give: giveSide, receive: receiveSide });
  };

  const tileLabel = (tileIndex: TileIndex): string => display.board?.[tileIndex]?.name ?? `tile #${tileIndex}`;
  /** S13c: what taking / giving THIS district would complete, given the other side's current choice. */
  const hintFor = (tileIndex: TileIndex, side: 'give' | 'get'): { readonly text: string; readonly yours: boolean } | null => {
    const c =
      side === 'get'
        ? networksCompletedFor(display.board, display.boardOwnership, me, [tileIndex], giveDistrict !== null ? [giveDistrict] : [])
        : networksCompletedFor(display.board, display.boardOwnership, counterparty, [tileIndex], receiveDistrict !== null ? [receiveDistrict] : []);
    if (c.length === 0) return null;
    return side === 'get' ? { text: `★ completes your ${c.join(', ')}`, yours: true } : { text: `⚠ completes ${themName}'s ${c.join(', ')}`, yours: false };
  };
  const anyDistrict = giveDistrict !== null || receiveDistrict !== null;
  const completions = anyDistrict && counterparty !== '' ? tradeCompletions(display.board, display.boardOwnership, me, counterparty, giveSide, receiveSide) : null;
  const cards = (tiles: readonly TileIndex[], chosen: TileIndex | null, choose: (t: TileIndex | null) => void, side: 'give' | 'get') =>
    tiles.map((tileIndex) => {
      const f = districtFacts(display.board, display.boardOwnership, tileIndex);
      if (!f) return null;
      return <TradeDistrict key={tileIndex} facts={f} selected={chosen === tileIndex} onSelect={() => choose(chosen === tileIndex ? null : tileIndex)} hint={hintFor(tileIndex, side)} />;
    });

  return (
    <section className="trade-form" aria-label="Propose a trade">
      <div className="trade-form-head">
        <p className="panel-label">Propose a trade</p>
        <button type="button" className="trade-form-cancel" onClick={onClose}>
          Cancel
        </button>
      </div>

      <div className="trade-with" role="radiogroup" aria-label="Trade with">
        {others.map((id) => (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={counterparty === id}
            className={`trade-with-option${counterparty === id ? ' is-selected' : ''}`}
            style={{ ['--seat-color' as string]: seatColorHex(id) }}
            onClick={() => {
              setCounterparty(id);
              setReceiveDistrict(null);
              setLostDistrict(null);
            }}
          >
            <span className="trade-party-dot" aria-hidden="true" />
            {display.players?.[id]?.displayName ?? id}
          </button>
        ))}
      </div>

      <div className="trade-sides trade-builder">
        <div className="trade-side is-builder" style={{ ['--seat-color' as string]: seatColorHex(me) }}>
          <TradeParty seat={seatColorHex(me)} label="You give" />
          <div className="trade-choices" role="group" aria-label="Your district">
            {cards(myDistricts, giveDistrict, setGiveDistrict, 'give')}
            {myDistricts.length === 0 && <p className="trade-choices-empty">No district you can trade</p>}
          </div>
          <CashTiers value={giveCash} onChange={setGiveCash} label="Cash you add" />
        </div>
        <span className="trade-exchange" aria-label="in exchange for">
          ⇄
        </span>
        <div className="trade-side is-builder" style={{ ['--seat-color' as string]: seatColorHex(counterparty) }}>
          <TradeParty seat={seatColorHex(counterparty)} label={`${themName} gives`} />
          <div className="trade-choices" role="group" aria-label={`${themName}'s district`}>
            {cards(
              theirDistricts,
              receiveDistrict,
              (t) => {
                setReceiveDistrict(t);
                setLostDistrict(null);
              },
              'get',
            )}
            {theirDistricts.length === 0 && <p className="trade-choices-empty">No district they can trade</p>}
          </div>
          <CashTiers value={receiveCash} onChange={setReceiveCash} label="Cash you ask for" />
        </div>
      </div>

      {lostDistrict && (
        <p className="trade-cleared-note" role="status">
          {lostDistrict.pledged
            ? `${tileLabel(lostDistrict.tileIndex)} is now pledged and can't be traded`
            : `${display.players?.[lostDistrict.owner]?.displayName ?? lostDistrict.owner} no longer owns ${tileLabel(lostDistrict.tileIndex)}`}{' '}
          — your choice was cleared.
        </p>
      )}
      {completions && <CompletionTags forYou={completions.forProposer} forThem={completions.forCounterparty} themName={themName} />}

      <button type="button" className="action-button primary trade-send" onClick={submit} disabled={!canSubmit}>
        Send offer to {themName || '…'}
      </button>
      {blocker && (
        <p className="trade-problem" role="status">
          {blocker}
        </p>
      )}
    </section>
  );
}

/**
 * The district currently under consideration (buy/decline, the active auction, or a board click), shown as a
 * compact context header — never a modal, §12. `label` distinguishes an actionable context ("Available") from a
 * plain board-selection readout ("Selected"). S6: identifies the district by its engine name — the same name the
 * board tiles, districts panel, activity log and command labels all use.
 */
function PropertyContextCard({
  name,
  network,
  price,
  label,
  priceCaption,
  owner,
  costSummary,
  developmentPreview,
  pledged,
  compact = false,
}: {
  /** S15: a one-line strip (the "Landed on" reminder on the action step) instead of the full card. */
  readonly compact?: boolean;
  readonly name: string;
  readonly network: string;
  readonly price: number;
  readonly label: string;
  readonly priceCaption: string;
  readonly owner: OwnershipBadge;
  readonly costSummary?: { readonly balance: number; readonly afterPurchase: number | null } | null;
  readonly developmentPreview?: DevelopmentPreview | null;
  readonly pledged?: boolean;
}) {
  if (compact) {
    return (
      <div className="context-card is-compact" style={{ ['--category-color' as string]: categoryColorVar(network as Parameters<typeof categoryColorVar>[0]) }}>
        <span className="context-card-label">{label}</span>
        <span className="context-card-name">
          {name}
          {pledged && <span title="Pledged"> 🔒</span>}
        </span>
        <span className="context-card-meta">
          {categoryGlyph(network as Parameters<typeof categoryGlyph>[0])} {network}
        </span>
        {owner.kind !== 'unowned' && <span className="context-card-owner-inline">{owner.kind === 'mine' ? 'yours' : `owned by ${owner.label}`}</span>}
      </div>
    );
  }
  return (
    <div className="context-card" style={{ ['--category-color' as string]: categoryColorVar(network as Parameters<typeof categoryColorVar>[0]) }}>
      <div className="context-card-label">{label}</div>
      <div className="context-card-name">
        {name}
        {pledged && <span title="Pledged"> 🔒</span>}
      </div>
      <div className="context-card-meta">
        {categoryGlyph(network as Parameters<typeof categoryGlyph>[0])} {network.toUpperCase()}
      </div>
      <div className="context-card-price">
        {priceCaption} <span className="value">{CURRENCY_SYMBOL}{price}</span>
      </div>
      {owner.kind !== 'unowned' && (
        <div className="context-card-owner">
          <span className="context-card-owner-dot" style={{ background: owner.kind === 'mine' ? 'var(--accent)' : owner.color }} />
          Owned by {owner.kind === 'mine' ? 'you' : owner.label}
        </div>
      )}
      {costSummary && (
        <div className="context-card-cost">
          <div className="context-card-cost-row">
            <span>Your balance</span>
            <span className="value">{CURRENCY_SYMBOL}{costSummary.balance.toLocaleString('en-US')}</span>
          </div>
          {costSummary.afterPurchase !== null && (
            <div className="context-card-cost-row context-card-cost-after">
              <span>After purchase</span>
              <span className="value">{CURRENCY_SYMBOL}{costSummary.afterPurchase.toLocaleString('en-US')}</span>
            </div>
          )}
        </div>
      )}
      {developmentPreview && (
        <div className="context-card-cost">
          <div className="context-card-cost-row">
            <span>Development cost</span>
            <span className="value">{CURRENCY_SYMBOL}{developmentPreview.cost.toLocaleString('en-US')}</span>
          </div>
          <div className="context-card-cost-row context-card-cost-after">
            <span>Income</span>
            <span className="value">
              {CURRENCY_SYMBOL}
              {developmentPreview.currentIncome.toLocaleString('en-US')} → {CURRENCY_SYMBOL}
              {developmentPreview.incomeAfter.toLocaleString('en-US')}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * The real result of the most recent income event (landing payment or passive network yield) the viewer was
 * actually involved in (`SessionDisplay.lastIncomeEvent`), briefly shown only then — answers "why did my money
 * change?" without needing the history rail. Flashes for ~3.2s keyed on the event's real `seq`, then disappears.
 */
function YieldResultBanner({ display }: { readonly display: SessionDisplay }) {
  const event = display.lastIncomeEvent;
  const me = display.playerId;
  // S17: a landing payment that involved the viewer — including one the 25% cap split (paid now / owed / to debt).
  const pm = display.paymentMoment && me !== null && (display.paymentMoment.payer === me || display.paymentMoment.owner === me) ? display.paymentMoment : null;
  const usePayment = pm !== null && (event === null || pm.seq >= event.seq);
  const involvesMe = usePayment || (event !== null && me !== null && (event.payer === me || event.owner === me));
  // Re-flashes when the shortfall later becomes debt, so the split is seen when it is settled too.
  const flash = useRecentlyChanged(usePayment && pm ? `p${pm.seq}:${pm.toDebt}` : involvesMe && event ? event.seq : null, 3200);
  if (!flash || !involvesMe) return null;

  if (usePayment && pm) {
    const isRecipient = pm.owner === me;
    const other = isRecipient ? pm.payer : pm.owner;
    const otherName = display.players?.[other]?.displayName ?? other;
    const tileName = display.board?.[pm.tileIndex]?.name ?? null;
    return (
      <div className={`yield-banner${isRecipient ? ' is-gain' : ' is-loss'}`} aria-live="polite">
        <div className="yield-banner-label">{isRecipient ? 'Income received' : 'Payment made'}</div>
        <div className="yield-banner-amount">
          {isRecipient ? '+' : '−'}
          {CURRENCY_SYMBOL}
          {pm.paid.toLocaleString('en-US')}
        </div>
        <div className="yield-banner-detail">
          {tileName ? `${tileName} · ` : ''}
          {isRecipient ? `from ${otherName}` : `to ${otherName}`}
        </div>
        {pm.owed > 0 && (
          <div className="yield-banner-split">
            {paymentSplitText(pm, CURRENCY_SYMBOL)} <span className="yield-banner-cap">· 25% payment cap</span>
          </div>
        )}
      </div>
    );
  }

  if (!event) return null;
  const isRecipient = event.owner === me;
  const otherId = event.payer;
  const otherName = otherId ? (display.players?.[otherId]?.displayName ?? otherId) : null;
  const tileName = event.tileIndex !== null ? (display.board?.[event.tileIndex]?.name ?? null) : null;
  const isPassive = event.payer === null;

  return (
    <div className={`yield-banner${isRecipient ? ' is-gain' : ' is-loss'}`} aria-live="polite">
      <div className="yield-banner-label">{isPassive ? 'Passive yield' : isRecipient ? 'Income received' : 'Payment made'}</div>
      <div className="yield-banner-amount">
        {isRecipient ? '+' : '−'}
        {CURRENCY_SYMBOL}
        {event.amount.toLocaleString('en-US')}
      </div>
      <div className="yield-banner-detail">
        {tileName ? `${tileName} · ` : ''}
        {isPassive ? 'network yield' : isRecipient ? `from ${otherName}` : `to ${otherName}`}
      </div>
    </div>
  );
}

/**
 * S18: a toast for every transfer of money between the viewer and another player — rent, trade cash, a rescue payment
 * toward rent owed — "Bot 2 paid you ₡80" / "You paid Bot 2 ₡80". Each shows once (never replayed on mount); rent waits
 * for the pawn to arrive (`held`, the S10 landing gate), the rest show at once. Auto-dismiss after TOAST_MS, click to
 * dismiss; fixed overlay (no layout change).
 */
function MoneyToasts({ display, held }: { readonly display: SessionDisplay; readonly held: boolean }) {
  const moves = display.moneyMoves ?? [];
  const seenRef = useRef<number>(moves.length > 0 ? moves[moves.length - 1]!.seq : -1);
  const [toasts, setToasts] = useState<{ readonly key: string; readonly text: string; readonly detail: string; readonly gain: boolean }[]>([]);
  useEffect(() => {
    const fresh: typeof toasts = [];
    let seen = seenRef.current;
    for (const [i, m] of moves.entries()) {
      if (m.seq <= seenRef.current) continue;
      if (m.reason === 'rent' && held) break; // wait for the pawn; later transfers wait behind it to keep order
      const t = moneyMoveText(
        m,
        display.playerId,
        (id) => display.players?.[id]?.displayName ?? id,
        (tile) => display.board?.[tile]?.name ?? null,
        CURRENCY_SYMBOL,
      );
      if (t) fresh.push({ key: `${m.seq}:${i}`, ...t });
      seen = m.seq;
    }
    seenRef.current = seen;
    if (fresh.length > 0) setToasts((current) => [...current, ...fresh].slice(-3));
  }, [moves, held, display.playerId, display.players, display.board]);
  useEffect(() => {
    if (toasts.length === 0) return undefined;
    const t = setTimeout(() => setToasts((current) => current.slice(1)), TOAST_MS);
    return () => clearTimeout(t);
  }, [toasts]);
  if (toasts.length === 0) return null;
  return (
    <div className="money-toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <button key={t.key} type="button" className={`money-toast${t.gain ? ' is-gain' : ' is-loss'}`} onClick={() => setToasts((current) => current.filter((x) => x.key !== t.key))}>
          <span className="money-toast-text">{t.text}</span>
          <span className="money-toast-detail">{t.detail}</span>
        </button>
      ))}
    </div>
  );
}

/** S18: how long a money toast stays up. */
const TOAST_MS = 4000;

/**
 * S17: rent the viewer paid or was paid travels from the payer's player card to the owner's (≤ 600 ms), then the
 * owner's cash pops. Waits for the pawn (`held`, the S10 landing gate); a fixed-position overlay, so nothing in the
 * layout moves. Any click or Escape skips it; reduced motion skips the travel (the banner and cash still show it).
 */
function PaymentFlight({ display, held }: { readonly display: SessionDisplay; readonly held: boolean }) {
  const pm = display.paymentMoment;
  const me = display.playerId;
  const seenRef = useRef<number | null>(pm?.seq ?? null); // never replays an old payment on mount
  const [flight, setFlight] = useState<{ readonly from: { x: number; y: number }; readonly to: { x: number; y: number }; readonly text: string; readonly owner: string; readonly flying: boolean } | null>(null);

  useEffect(() => {
    if (!pm || held || me === null || pm.seq === seenRef.current) return;
    seenRef.current = pm.seq;
    if ((pm.payer !== me && pm.owner !== me) || pm.paid <= 0 || prefersReducedMotion()) return;
    const fromEl = document.querySelector(`[data-player-id="${pm.payer}"]`);
    const toEl = document.querySelector(`[data-player-id="${pm.owner}"]`);
    if (!fromEl || !toEl) return;
    const centre = (r: DOMRect) => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
    setFlight({ from: centre(fromEl.getBoundingClientRect()), to: centre(toEl.getBoundingClientRect()), text: `${CURRENCY_SYMBOL}${pm.paid.toLocaleString('en-US')}`, owner: pm.owner, flying: false });
  }, [pm, held, me]);

  useEffect(() => {
    if (!flight) return undefined;
    const land = (): void => {
      const cash = document.querySelector(`[data-player-id="${flight.owner}"] .player-card-cash`);
      cash?.animate?.([{ transform: 'scale(1)' }, { transform: 'scale(1.22)', color: 'var(--accent)' }, { transform: 'scale(1)' }], { duration: 360, easing: 'ease-out' });
      setFlight(null);
    };
    const raf = requestAnimationFrame(() => setFlight((f) => (f && !f.flying ? { ...f, flying: true } : f)));
    const timer = setTimeout(land, PAYMENT_FLIGHT_MS);
    const skip = (e: Event): void => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      land();
    };
    window.addEventListener('pointerdown', skip);
    window.addEventListener('keydown', skip);
    return () => {
      cancelAnimationFrame(raf);
      clearTimeout(timer);
      window.removeEventListener('pointerdown', skip);
      window.removeEventListener('keydown', skip);
    };
    // only (re)arm for a new flight, not for the flying flip
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flight?.owner, flight?.from.x, flight?.from.y]);

  if (!flight) return null;
  const dx = flight.to.x - flight.from.x;
  const dy = flight.to.y - flight.from.y;
  return (
    <div className="payment-flight" aria-hidden="true" style={{ left: flight.from.x, top: flight.from.y, transform: flight.flying ? `translate(-50%, -50%) translate(${dx}px, ${dy}px)` : 'translate(-50%, -50%)' }}>
      {flight.text}
    </div>
  );
}

/** S17: how long the rent amount takes to travel between the cards. */
const PAYMENT_FLIGHT_MS = 550;

/**
 * The bid control for a player who can bid now. S18b (ascending auctions): `minimumBid` is the NEXT bid — the opening
 * bid, then one more than the current high bid — so the default "Bid ₡next" is the one-tap raise, and it follows the
 * price up as others bid (an amount below the new minimum is clamped up to it). The steps, Min and exact entry make a
 * jump bid. `maxCash` is the viewer's own real `display.cash` — exactly the bound the engine validates against.
 * Clamping here is presentation convenience only (`clampBidAmount`, boardData.ts) — the server independently
 * re-validates the submitted amount; a rejection (e.g. someone else bid first) surfaces through the existing global
 * `lastRejected` alert, not assumed success.
 */
/** S15: steps that match the economy (BID_STEPS, ui/controls.ts), a reset to the minimum, and an exact entry. */
function AuctionBidControl({ minimumBid, maxCash, onSubmit }: { readonly minimumBid: number; readonly maxCash: number; readonly onSubmit: (amount: number) => void }) {
  const [amount, setAmount] = useState(minimumBid);
  const clamp = (next: number) => clampBidAmount(next, minimumBid, maxCash);
  const finalAmount = clamp(amount);
  // S18b: the amount follows the price up; right after it rises, a click is ignored rather than paying the new price unseen.
  const priceJustRose = useRecentlyChanged(minimumBid, BID_CHANGE_GUARD_MS);

  return (
    <div className="auction-bid">
      <div className="auction-bid-head">
        <span className="context-card-label">Your bid</span>
        <span className="auction-bid-range">
          min {CURRENCY_SYMBOL}
          {minimumBid.toLocaleString('en-US')} · cash {CURRENCY_SYMBOL}
          {maxCash.toLocaleString('en-US')}
        </span>
      </div>
      <div className="auction-bid-steps" role="group" aria-label="Adjust your bid">
        <button type="button" className="auction-bid-step" aria-label="Reset to the minimum bid" onClick={() => setAmount(minimumBid)} disabled={finalAmount <= minimumBid}>
          Min
        </button>
        {BID_STEPS.map((step) => (
          <button key={step} type="button" className="auction-bid-step" aria-label={`Raise bid by ${step}`} onClick={() => setAmount(clamp(finalAmount + step))} disabled={finalAmount >= maxCash}>
            +{step}
          </button>
        ))}
      </div>
      <div className="auction-bid-input-row">
        <label className="auction-bid-exact">
          <span aria-hidden="true">{CURRENCY_SYMBOL}</span>
          <input
            type="number"
            inputMode="numeric"
            className="auction-bid-input"
            aria-label="Your bid amount"
            value={amount}
            min={minimumBid}
            max={maxCash}
            step={1}
            onChange={(e) => {
              const next = e.target.valueAsNumber;
              setAmount(Number.isFinite(next) ? next : minimumBid); // free typing while focused; clamped on blur/submit so a mid-keystroke value never blocks input
            }}
            onBlur={() => setAmount(finalAmount)}
          />
        </label>
        <button type="button" className={`action-button primary auction-bid-submit${priceJustRose ? ' is-guarded' : ''}`} aria-disabled={priceJustRose} onClick={() => !priceJustRose && onSubmit(finalAmount)} autoFocus>
          <span>Bid</span>
          <span className="value">
            {CURRENCY_SYMBOL}
            {finalAmount.toLocaleString('en-US')}
          </span>
        </button>
      </div>
    </div>
  );
}

/** S18b: what the live auction means for the viewer, in a few words. */
function standingText(standing: AuctionStanding, auction: NonNullable<SessionDisplay['auction']>, nameOf: (id: PlayerId) => string, cash: number | null): string {
  const others = stillBidding(auction).length - 1;
  switch (standing) {
    case 'winning':
      return others > 0 ? `You're winning — ${others === 1 ? '1 rival' : `${others} rivals`} can still raise` : "You're winning";
    case 'outbid':
      return `Outbid by ${nameOf(auction.highBid!.bidder)} — raise or drop out`;
    case 'open':
      return auction.highBid ? `Beat ${nameOf(auction.highBid.bidder)} with ${CURRENCY_SYMBOL}${auction.nextBid.toLocaleString('en-US')}` : `Open the bidding at ${CURRENCY_SYMBOL}${auction.nextBid.toLocaleString('en-US')}`;
    case 'cannot-afford':
      return `The next bid is ${CURRENCY_SYMBOL}${auction.nextBid.toLocaleString('en-US')} — more than your ${CURRENCY_SYMBOL}${(cash ?? 0).toLocaleString('en-US')}`;
    case 'dropped':
      return 'You dropped out';
    case 'watching':
      return `${stillBidding(auction).length} still bidding`;
  }
}

/**
 * S18b: the live, ascending auction — the current high bid and who holds it, the clock (reset to 5 s by every bid;
 * when it runs out the high bidder wins), where the viewer stands, and who is still in. Everyone sees it, bidder or
 * not. The bar drains on the real server deadline (`deadline.endsAt`, clock-offset aware via `remainingMs`).
 */
function AuctionLive({ display, remainingSeconds, remainingMs }: { readonly display: SessionDisplay; readonly remainingSeconds: number | null; readonly remainingMs: () => number | null }) {
  const auction = display.auction!;
  const me = display.playerId;
  const canBid = display.legalCommandList?.some((c) => c.type === 'SUBMIT_BID') ?? false;
  const standing = auctionStanding(auction, me, canBid);
  const nameOf = (id: PlayerId): string => (id === me ? 'You' : (display.players?.[id]?.displayName ?? id));
  const bumped = useRecentlyChanged(auction.highBid ? `${auction.highBid.bidder}:${auction.highBid.amount}` : null, 600);
  const deadline = display.deadline?.kind === 'auction' ? display.deadline : null;
  // One CSS drain per armed clock: keyed by its end time, started part-way through if this view arrived late.
  const drain = useMemo(() => {
    if (!deadline) return null;
    const left = Math.max(0, Math.min(deadline.totalMs, remainingMs() ?? deadline.totalMs));
    return { key: deadline.endsAt, style: { animationDuration: `${deadline.totalMs}ms`, animationDelay: `-${deadline.totalMs - left}ms` } };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deadline?.endsAt, deadline?.totalMs]);
  const urgent = isAuctionUrgent(remainingSeconds);
  const high = auction.highBid;

  return (
    <section className={`auction-live standing-${standing}${urgent ? ' is-urgent' : ''}`} aria-label="Live auction">
      <div className="auction-live-head">
        <span className="context-card-label">Live auction</span>
        {remainingSeconds !== null && deadline && (
          <span className="auction-live-clock" role="timer" aria-live={urgent ? 'assertive' : 'off'}>
            {remainingSeconds}s
          </span>
        )}
      </div>
      {drain && (
        <div className="auction-live-bar" aria-hidden="true">
          <span key={drain.key} style={drain.style} />
        </div>
      )}
      <div className={`auction-live-high${bumped ? ' is-bumped' : ''}`} aria-live="polite">
        {high ? (
          <>
            <span className="auction-live-amount">
              {CURRENCY_SYMBOL}
              {high.amount.toLocaleString('en-US')}
            </span>
            <span className="auction-live-holder" style={{ ['--seat-accent' as string]: seatColorHex(high.bidder), ['--seat-fill' as string]: seatFillHex(high.bidder) }}>
              {nameOf(high.bidder)}
            </span>
          </>
        ) : (
          <>
            <span className="auction-live-amount is-none">No bids yet</span>
            <span className="auction-live-holder">
              opening {CURRENCY_SYMBOL}
              {auction.minimumBid.toLocaleString('en-US')}
            </span>
          </>
        )}
      </div>
      <p className="auction-live-standing">{standingText(standing, auction, nameOf, display.cash)}</p>
      <div className="auction-live-bidders" aria-label="Still bidding">
        {auction.eligible.map((id) => (
          <span key={id} className={`auction-live-bidder${auction.passed.includes(id) ? ' is-out' : ''}${high?.bidder === id ? ' is-high' : ''}`} style={{ ['--seat-accent' as string]: seatColorHex(id), ['--seat-fill' as string]: seatFillHex(id) }}>
            {nameOf(id)}
          </span>
        ))}
      </div>
    </section>
  );
}

/** A stable no-op (a fresh inline default would re-run DevelopList's clear-on-unmount effect every render). */
const NO_HOVER = (): void => undefined;
const NO_PROPOSE = (): void => undefined;
const NO_REMAINING = (): number | null => null;

function ActionPanel({
  display,
  selectedTileIndex,
  rollCommand,
  onRoll,
  onCommand,
  onProposeTrade = NO_PROPOSE,
  landingPending,
  hoveredDevelopTile = null,
  onHoverDevelopTile = NO_HOVER,
  remainingSeconds = null,
  remainingMs = NO_REMAINING,
}: {
  readonly display: SessionDisplay;
  /** S18b: the live auction's clock — the shared ticking seconds, and the precise milliseconds left. */
  readonly remainingSeconds?: number | null;
  readonly remainingMs?: () => number | null;
  readonly selectedTileIndex: number | null;
  /** S12: the develop row currently hovered (its district is highlighted on the board), and the setter rows call. */
  readonly hoveredDevelopTile?: number | null;
  readonly onHoverDevelopTile?: (tileIndex: number | null) => void;
  /** S10: a pawn is still on its way — hold every landing outcome (income, buy/decline, develop, obligation, auction) until it arrives. Pre-roll (the Roll Dice button) is unaffected. */
  readonly landingPending: boolean;
  /** The real, already-legal ADVANCE command (built by `buildBoardRenderData` in `boardData.ts`). S1: this panel's Roll Dice button is the ONLY roll control; its `onRoll` also drives the centre HUD's dice tumble. */
  readonly rollCommand: Command | null;
  readonly onRoll: () => void;
  readonly onCommand: (cmd: Command) => void;
  /** S13c: sends a PROPOSE_TRADE in its real wire shape (see ProposeTradeInput). */
  readonly onProposeTrade?: (input: ProposeTradeInput) => void;
}) {
  const yourTurn = display.gamePhase === 'turn' && display.activePlayer === display.playerId;
  // S19: "Propose a trade" whenever the engine allows it — any step of any player's turn, never during an obligation or
  // an auction — with no offer of the viewer's still outstanding (S13c). If not, say why. S22: never held by pawn
  // movement — trading is not a landing outcome (proposeControls only holds a reason that would reveal the landing).
  const proposeState = proposeAvailability({
    gamePhase: display.gamePhase,
    viewer: display.playerId,
    obligationPayer: display.obligation?.payer ?? null,
    payerName: display.obligation ? `${display.players?.[display.obligation.payer]?.displayName ?? display.obligation.payer}'s` : null,
    hasOutstandingOffer: display.myPendingTrade !== null,
  });
  const { canPropose, blockedReason: proposeBlockedReason } = proposeControls(proposeState, display.gamePhase, landingPending);
  const [composing, setComposing] = useState(false);
  useEffect(() => {
    if (!canPropose) setComposing(false);
  }, [canPropose]);
  const showTradeForm = composing && canPropose;
  const isObligated = display.gamePhase === 'obligation' && display.obligation?.payer === display.playerId;
  const canRespondToAuction = display.legalCommandList?.some((c) => c.type === 'SUBMIT_BID' || c.type === 'PASS_BID') ?? false;
  // ADVANCE is handled by the dedicated Roll Dice button below; SUBMIT_BID/PASS_BID are handled by the dedicated
  // AuctionBidControl/Pass button below; ACCEPT_TRADE/CANCEL_TRADE/PROPOSE_TRADE have their own dedicated controls
  // in the sidebar's TradeSection — all filtered out here so none is ever offered twice via the generic list.
  const descriptors = buildActionDescriptors(
    (display.legalCommandList ?? []).filter((c) => c.type !== 'ADVANCE' && c.type !== 'SUBMIT_BID' && c.type !== 'PASS_BID' && c.type !== 'ACCEPT_TRADE' && c.type !== 'CANCEL_TRADE'),
    display.board,
    display.developmentPreviews,
  );
  const activeName = display.activePlayer ? (display.players?.[display.activePlayer]?.displayName ?? display.activePlayer) : null;

  // B2.2 §11/12: "Waiting for X" — the exact language used by the center HUD, so both surfaces describe an opponent's turn the same way.
  const inAuction = display.gamePhase === 'auction' && display.auction !== null;
  const headerText = isObligated ? 'Resolve your obligation' : yourTurn ? 'Your turn' : canRespondToAuction ? 'Your bid' : inAuction ? 'Auction' : activeName ? `Waiting for ${activeName}` : 'Waiting…';

  // Contextual header (§7): buy/decline shows the pending district; an open auction shows the auctioned district;
  // S12: on the viewer's own action step it describes the district they LANDED on (their real board position) —
  // never a development target. Developing is the separate develop list below, one named row per district.
  let contextTile: { readonly tileIndex: number; readonly name: string; readonly network: string; readonly price: number } | null = null;
  let contextIsLanded = false;
  if (display.turnStep === 'buy_or_decline' && display.pendingProperty) {
    contextTile = display.pendingProperty;
  } else if (display.gamePhase === 'auction' && display.auction && display.board) {
    const t = display.board[display.auction.tileIndex];
    if (t && t.kind === 'district') contextTile = { tileIndex: t.index, name: t.name, network: t.network, price: t.price };
  } else if (yourTurn && display.turnStep === 'actions' && display.playerId && display.board) {
    const position = display.playerPositions?.[display.playerId];
    const t = position !== undefined ? display.board[position] : undefined;
    if (t && t.kind === 'district') {
      contextTile = { tileIndex: t.index, name: t.name, network: t.network, price: t.price };
      contextIsLanded = true;
    }
  }
  if (showTradeForm) contextTile = null; // S13c: the trade form takes this space while it is open
  const developOptions = showTradeForm ? [] : (display.developOptions ?? []);

  // B2.3: the card's own label/wording must reflect the REAL ownership state, not just which branch above
  // populated `contextTile`.
  const contextOwnerBadge = contextTile ? resolveOwnershipBadge(contextTile.tileIndex, display) : { kind: 'unowned' as const };
  const contextIsAvailable = contextOwnerBadge.kind === 'unowned';
  const contextPledged = contextTile ? (display.boardOwnership?.[contextTile.tileIndex]?.pledged ?? false) : false;

  // Read-only board-selection readout (§ "PROPERTY SELECTION" — the visual bridge only, no new command). Suppressed
  // when it would just repeat the actionable context card above (e.g. the player clicked the tile they can already buy).
  let selectedTile: { readonly name: string; readonly network: string; readonly price: number } | null = null;
  if (!showTradeForm && selectedTileIndex !== null && selectedTileIndex !== contextTile?.tileIndex && display.board) {
    const t = display.board[selectedTileIndex];
    if (t && t.kind === 'district') selectedTile = { name: t.name, network: t.network, price: t.price };
  }

  return (
    <aside className="panel action-panel">
      <div className={`turn-banner${yourTurn || canRespondToAuction || isObligated ? ' is-active' : ''}`}>{headerText}</div>
      {!yourTurn && !canRespondToAuction && !isObligated && !inAuction && <p className="waiting-note">Watch the district…</p>}

      {/* S13c: offers for the viewer, and their own outstanding offer — right under the banner, never gated on the pawn (they aren't a landing outcome). */}
      {/* S15: while the trade form is open it needs the room — offers collapse to a one-line summary until it closes. */}
      {showTradeForm ? <TradesSummary display={display} /> : <TradesSection display={display} onCommand={onCommand} />}

      {!landingPending && <YieldResultBanner display={display} />}

      {/* The obligation phase has no safe automatic default (LOCKED timeout policy) — the player must explicitly choose one of the real, strictly-ordered legal rescue commands below (LIQUIDATE_DEVELOPMENT, then PLEDGE_DISTRICT, then DRAW_EMERGENCY_CREDIT). Nothing here auto-selects or invents a "skip"/"ignore" option the engine does not expose. */}
      {!landingPending && isObligated && display.obligation && (
        <p className="waiting-note economy-note" role="alert">
          You owe {CURRENCY_SYMBOL}
          {display.obligation.amountRemaining} to {display.players?.[display.obligation.owedTo]?.displayName ?? display.obligation.owedTo}
          {' for landing on '}
          {display.board?.[display.obligation.tileIndex]?.name ?? `tile #${display.obligation.tileIndex}`}.
        </p>
      )}

      {/* The ONE authoritative roll action (S1: the only roll control anywhere), visually dominant. */}
      {rollCommand && (
        <button type="button" className="action-button primary roll-dice-button" onClick={onRoll}>
          <span>🎲 Roll Dice</span>
        </button>
      )}

      {!landingPending && contextTile && (
        <PropertyContextCard
          name={contextTile.name}
          network={contextTile.network}
          price={contextTile.price}
          label={contextIsLanded ? 'Landed on' : contextIsAvailable ? 'Available' : 'District'}
          priceCaption={contextIsAvailable ? 'for' : 'Price'}
          owner={contextOwnerBadge}
          pledged={contextPledged}
          costSummary={contextIsAvailable && display.turnStep === 'buy_or_decline' && display.cash !== null ? { balance: display.cash, afterPurchase: purchaseConsequence(display.cash, contextTile.price) } : null}
          compact={contextIsLanded}
        />
      )}
      {selectedTile && selectedTileIndex !== null && (
        <PropertyContextCard name={selectedTile.name} network={selectedTile.network} price={selectedTile.price} label="Selected" priceCaption="Price" owner={resolveOwnershipBadge(selectedTileIndex, display)} />
      )}

      {showTradeForm && <ProposeTradeForm display={display} onProposeTrade={onProposeTrade} onClose={() => setComposing(false)} />}

      {!landingPending && inAuction && <AuctionLive display={display} remainingSeconds={remainingSeconds} remainingMs={remainingMs} />}
      {!landingPending && canRespondToAuction && display.auction && display.cash !== null && display.legalCommandList?.some((c) => c.type === 'SUBMIT_BID') && (
        <AuctionBidControl key={display.auction.tileIndex} minimumBid={display.auction.nextBid} maxCash={display.cash} onSubmit={(amount) => display.playerId && onCommand({ type: 'SUBMIT_BID', by: display.playerId, tileIndex: display.auction!.tileIndex, amount })} />
      )}

      {landingPending && <p className="waiting-note landing-wait">Moving…</p>}
      {!landingPending && developOptions.length > 0 && (
        <DevelopList options={developOptions} display={display} hovered={hoveredDevelopTile} onHover={onHoverDevelopTile} onCommand={onCommand} />
      )}
      {/* S22: the action group stays mounted while a pawn walks — trading is not a landing outcome; only the landing
          outcomes inside it (the empty note, buy/decline/end and the other turn actions, dropping out) wait for arrival. */}
      <div className="action-group">
        {!landingPending && descriptors.length === 0 && developOptions.length === 0 && !canRespondToAuction && !rollCommand && !inAuction && !canPropose && !proposeBlockedReason && <p className="empty-note">No actions available right now</p>}
        {canPropose && !composing && (
          <button type="button" className="action-button neutral propose-trade-button" onClick={() => setComposing(true)}>
            <span>⇄ Propose trade</span>
          </button>
        )}
        {proposeBlockedReason && (
          <p className="waiting-note trade-unavailable" role="status">
            ⇄ {proposeBlockedReason}
          </p>
        )}
        {/* S12: developments are the named rows of DevelopList above — never bare buttons here. Tiers are still assigned over the full list, so a development keeps the dominant slot and nothing else is promoted into it. */}
        {!landingPending && descriptors.filter((d) => d.command.type !== 'DEVELOP_DISTRICT').map((d, i) => {
          const isBuyDistrict = d.command.type === 'BUY_DISTRICT';
          return (
            // eslint-disable-next-line react/no-array-index-key
            <button
              key={`${d.command.type}-${i}`}
              type="button"
              className={`action-button ${d.tier}${isBuyDistrict ? ' buy-property-button' : ''}`}
              onClick={() => onCommand(d.command)}
            >
              <span>{d.label}</span>
              {d.value && <span className="value">{d.value}</span>}
            </button>
          );
        })}
        {!landingPending && canRespondToAuction && display.playerId && display.auction && (
          <button type="button" className="action-button secondary auction-drop-out" onClick={() => onCommand({ type: 'PASS_BID', by: display.playerId!, tileIndex: display.auction!.tileIndex })}>
            Drop out
          </button>
        )}
      </div>
    </aside>
  );
}

/**
 * S12: the develop list — one row per district the viewer could develop now, each naming its district, network,
 * level change, income change and cost. A row the viewer cannot afford stays visible but disabled, with the reason
 * on hover/focus. Hovering (or focusing) a row highlights its district on the board. Its own scroll area, so any
 * number of rows never resizes the panel or the board (S10's fixed layout).
 */
function DevelopList({
  options,
  display,
  hovered,
  onHover,
  onCommand,
}: {
  readonly options: readonly DevelopOption[];
  readonly display: SessionDisplay;
  readonly hovered: number | null;
  readonly onHover: (tileIndex: number | null) => void;
  readonly onCommand: (cmd: Command) => void;
}) {
  // A highlight must never outlive its row: clear it when the hovered row disappears (developed, turn over) or the list unmounts.
  const hoveredStillListed = hovered === null || options.some((o) => o.tileIndex === hovered);
  useEffect(() => {
    if (!hoveredStillListed) onHover(null);
  }, [hoveredStillListed, onHover]);
  useEffect(() => () => onHover(null), [onHover]);

  const cash = display.cash ?? 0;
  // S15: the list takes the panel's remaining height. S35: every row shows without interaction — when the rows do not
  // all fit at their normal size, they are drawn compact (smaller type and padding, nothing left out). Only if even
  // compact rows cannot fit does the list scroll inside itself, and then a "N more" cue (in its own strip, reserved
  // only while the list overflows) says how many rows are below and scrolls to them — a row is never silently hidden.
  const sectionRef = useRef<HTMLElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const [density, setDensity] = useState<'normal' | 'compact' | 'dense'>('normal');
  const [overflowing, setOverflowing] = useState(false);
  const [hiddenBelow, setHiddenBelow] = useState(0);
  const countBelow = (list: HTMLElement): number => {
    const bottom = list.scrollTop + list.clientHeight + 2;
    return [...list.children].filter((row) => (row as HTMLElement).offsetTop + (row as HTMLElement).offsetHeight / 2 > bottom).length;
  };
  const overflows = (list: HTMLElement): boolean => list.scrollHeight > list.clientHeight + 1;
  /**
   * Pick the largest row size at which every row fits: normal (two lines), compact (two lines, smaller), dense (one
   * line each). Classes are tried on the DOM first (a synchronous layout read), then committed through state, so
   * React's className always ends up matching.
   */
  const fit = (): void => {
    const section = sectionRef.current;
    const list = listRef.current;
    if (!section || !list) return;
    section.classList.remove('is-compact', 'is-dense', 'has-more');
    let nowDensity: 'normal' | 'compact' | 'dense' = 'normal';
    if (overflows(list)) {
      section.classList.add('is-compact');
      nowDensity = 'compact';
    }
    if (overflows(list)) {
      section.classList.add('is-dense');
      nowDensity = 'dense';
    }
    const nowOverflowing = overflows(list);
    if (nowOverflowing) section.classList.add('has-more');
    setDensity(nowDensity);
    setOverflowing(nowOverflowing);
    setHiddenBelow(nowOverflowing ? countBelow(list) : 0);
  };
  const onScroll = (): void => {
    const list = listRef.current;
    if (list) setHiddenBelow(overflows(list) ? countBelow(list) : 0);
  };
  useLayoutEffect(fit, [options]);
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(list);
    return () => ro.disconnect();
  }, []);
  return (
    <section ref={sectionRef} className={`develop-section${options.length > 1 ? ' is-long' : ''}${density !== 'normal' ? ' is-compact' : ''}${density === 'dense' ? ' is-dense' : ''}${overflowing ? ' has-more' : ''}`} aria-label="Develop a district">
      <p className="panel-label">Develop</p>
      <div className="develop-list" ref={listRef} onScroll={onScroll}>
        {options.map((o) => {
          const disabledReason = o.command ? null : cash < o.cost ? `Need ${CURRENCY_SYMBOL}${o.cost}, you have ${CURRENCY_SYMBOL}${cash}` : 'Not available right now';
          return (
            <div
              key={o.tileIndex}
              className={`develop-row${disabledReason ? ' is-disabled' : ''}${hovered === o.tileIndex ? ' is-hovered' : ''}`}
              style={{ ['--category-color' as string]: categoryColorVar(o.network) }}
              title={disabledReason ?? undefined}
              tabIndex={disabledReason ? 0 : undefined}
              onMouseEnter={() => onHover(o.tileIndex)}
              onMouseLeave={() => onHover(null)}
              onFocus={() => onHover(o.tileIndex)}
              onBlur={() => onHover(null)}
            >
              <div className="develop-row-head">
                <span className="develop-name">{o.name}</span>
                <span className="develop-level">
                  L{o.level} → L{o.nextLevel}
                </span>
                <button
                  type="button"
                  className="develop-cost"
                  disabled={disabledReason !== null}
                  aria-label={`Develop ${o.name} for ${CURRENCY_SYMBOL}${o.cost}`}
                  onClick={() => o.command && onCommand(o.command)}
                >
                  {CURRENCY_SYMBOL}
                  {o.cost.toLocaleString('en-US')}
                </button>
              </div>
              <div className="develop-row-foot">
                <span className="develop-meta">
                  <span aria-hidden="true">{categoryGlyph(o.network)}</span> <span className="develop-network">{o.network}</span>
                </span>
                <span className="develop-income">
                  <span className="develop-income-label">Income</span> {CURRENCY_SYMBOL}
                  {o.currentIncome.toLocaleString('en-US')} → {CURRENCY_SYMBOL}
                  {o.incomeAfter.toLocaleString('en-US')}
                </span>
              </div>
              {disabledReason && (
                <span className="develop-reason" role="note">
                  {disabledReason}
                </span>
              )}
            </div>
          );
        })}
      </div>
      {hiddenBelow > 0 && (
        <button type="button" className="develop-more" onClick={() => listRef.current?.scrollBy({ top: listRef.current.clientHeight * 0.8, behavior: 'smooth' })}>
          ▾ {hiddenBelow} more
        </button>
      )}
    </section>
  );
}

function BottomBar({ display }: { readonly display: SessionDisplay }) {
  const completedNetworks = new Set((display.ownedProperties ?? []).filter((p) => p.completedNetwork).map((p) => p.network));
  const propertyCount = display.ownedProperties?.length ?? 0;

  const meaningful = (display.recentEvents ?? []).filter((e) => MEANINGFUL_EVENT_TYPES.has(e.type)).slice(-ACTIVITY_FEED_LIMIT);
  const liveOffers = (display.incomingTradeOffers ?? []).filter((o) => o.expiredReason === undefined);

  return (
    <footer className="bottombar">
      <div className="bottombar-stats">
        <span>
          {CURRENCY_SYMBOL}
          {display.cash?.toLocaleString('en-US') ?? '—'} <span className="label">CASH</span>
        </span>
        <span className="sep">|</span>
        <span>
          {propertyCount} <span className="label">DISTRICTS</span>
        </span>
        <span className="sep">|</span>
        <span>
          {completedNetworks.size} <span className="label">COMPLETE NETWORK{completedNetworks.size === 1 ? '' : 'S'}</span>
        </span>
      </div>

      <div className="activity-log" aria-live="polite">
        <span className="label">Activity</span>
        {/* S13c: a live offer for the viewer stays pinned here until it is answered or expires — it never scrolls away. */}
        {liveOffers.map((o) => (
          <span key={`offer-${o.tradeId}`} className="log-entry trade-alert">
            ⇄ Trade offer from {display.players?.[o.proposer]?.displayName ?? o.proposer} — see Trades
          </span>
        ))}
        {meaningful.length === 0 && liveOffers.length === 0 && <span className="empty-note">No activity yet</span>}
        {meaningful.map((e) => (
          <span key={e.seq} className="log-entry">
            {describeEvent(e, display.players)}
          </span>
        ))}
      </div>
    </footer>
  );
}
