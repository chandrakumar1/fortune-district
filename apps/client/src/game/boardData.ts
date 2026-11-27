/**
 * boardData — transforms the existing `SessionDisplay` (../adapters/sessionDisplay.ts)
 * into render-ready data for the Phaser board. This is a mapping layer only:
 * every fact here already exists on SessionDisplay, itself derived from
 * real, non-fabricated server state — no gameplay rule is re-derived, no
 * position, ownership or dice result is invented. S6: a district's display
 * name is the engine's own `tile.name` — there is no client-side name layer.
 *
 * Stage 4 (engine-v2 migration): `category`/`upgradeLevel` renamed to
 * `network`/`developmentLevel` throughout, matching engine-v2's real field
 * names (`DistrictTile.network`, `GameState.development`); a new `pledged`
 * flag surfaces engine-v2's pledge state, which has no v0.1 equivalent.
 */

import { pulseRoleFor } from '../adapters/cityPulse.ts';
import type { CityPulseView, PulseRole } from '../adapters/cityPulse.ts';
import { networkCompletingDistricts } from '../adapters/tradeInsight.ts';
import type { NetworkId, PlayerId, TileIndex } from '../engine.ts';
import type { Command } from '../engine.ts';
import type { DiceRollView, SessionDisplay } from '../adapters/sessionDisplay.ts';
import { CHARACTER_ORDER } from './characters.ts';
import type { CharacterId } from './characters.ts';
import { seatColorHex, seatIndexOf } from './boardStyles.ts';

/** The fixed real match length (engine-v2 ROUND_COUNT) — a constant, not per-session state, re-exported here so BoardScene never needs its own engine import for it. */
const ROUND_COUNT = 12;

export interface BoardTileRenderData {
  readonly tileIndex: TileIndex;
  readonly kind: 'district' | 'special';
  readonly name: string;
  readonly network: NetworkId | null;
  readonly price: number | null;
  readonly ownerId: PlayerId | null;
  readonly ownerName: string | null;
  readonly isMine: boolean;
  readonly developmentLevel: number;
  readonly completedNetwork: boolean;
  /** Real engine-v2 pledge state (`GameState.pledged[tileIndex]`) — no v0.1 equivalent. False for an unowned or special tile. */
  readonly pledged: boolean;
  /** S13c: acquiring this district would complete one of the VIEWER's networks (tradeInsight.networkCompletingDistricts) — the board marks it. */
  readonly completesMyNetwork?: boolean;
  /** S27d: the ACTIVE City Pulse boosts / suppresses this district's network (null: neither). */
  readonly pulse?: PulseRole | null;
  /** S27d: the telegraphed NEXT City Pulse will boost / suppress this district's network. */
  readonly pulseNext?: PulseRole | null;
}

/**
 * One player's board token. `visual` is the pluggable rendering description
 * BoardScene actually draws. B2.1: seats now map to one of the four
 * Fortune District character identities (characters.ts) rather than a
 * plain geometric shape — `'geometry'` is kept as a variant (not deleted)
 * since it's exactly the extension point this union was built for; a
 * future `{kind:'sprite', key}` variant could still be added the same way,
 * without any other board-state code changing.
 */
export type TokenVisual = { readonly kind: 'geometry'; readonly shape: 'diamond' | 'triangle' | 'circle' | 'square' } | { readonly kind: 'character'; readonly characterId: CharacterId };

export interface BoardTokenRenderData {
  readonly playerId: PlayerId;
  readonly name: string;
  readonly tileIndex: TileIndex;
  readonly seatColorIndex: number;
  readonly visual: TokenVisual;
  readonly isSelf: boolean;
  readonly isActive: boolean;
}

export interface BoardRenderData {
  readonly tiles: readonly BoardTileRenderData[];
  readonly tokens: readonly BoardTokenRenderData[];
  readonly activePlayer: PlayerId | null;
  readonly activePlayerName: string | null;
  readonly isMyTurn: boolean;
  /** The real, already-legal ADVANCE command for the viewer, or null if rolling isn't currently legal for them — never fabricated, straight from legalCommandList. */
  readonly rollCommand: Command | null;
  /** S5: the dice of the most recent real move (SessionDisplay.lastMoveRoll, from PLAYER_MOVED) — arrives in the same update as the position change, so BoardScene's dice settle and pawn walk share one signal. */
  readonly lastDiceRoll: DiceRollView | null;
  /** Real current round number, or null before a match has started — for the center HUD's secondary round indicator (B1.6, PART 19). Never a fabricated level/rank. */
  readonly round: number | null;
  /** The fixed real match length (ROUND_COUNT) — a constant, not per-session state, but exposed here so BoardScene never needs its own import of engine constants. */
  readonly roundCount: number;
  /** B2.5: the engine's own phase.kind, straight from SessionDisplay.gamePhase — so BoardScene can detect match completion (`isMatchComplete`) without a second phase-tracking path or new prop-threading (setBoardData is already the one way real data enters the scene). */
  readonly gamePhase: string | null;
  /**
   * S17: the most recent landing payment (SessionDisplay.paymentMoment) — the board pulses the tile and shows what was
   * paid, and the split when the 25% cap left some owed. `involvesMe`: the viewer paid or was paid (plays the sound).
   */
  readonly payment?: { readonly seq: number; readonly tileIndex: TileIndex; readonly paid: number; readonly owed: number; readonly toDebt: number; readonly involvesMe: boolean } | null;
  /** S27d: City Pulse — the board marks affected districts and plays the activation / telegraph moments once per seq. */
  readonly cityPulse?: CityPulseView | null;
}

/**
 * B2.2: true iff a token landing here would actually be a real buy/decline opportunity — an unowned district
 * tile. Pure, and the one place this fact is derived, so the board's "landing emphasis" animation (BoardScene.ts)
 * and any future presentation code agree with each other rather than re-deriving it separately.
 *
 * B2.3 note: this is a PRESENTATIONAL heuristic only ("is this tile the kind of thing you could buy"), used to
 * drive the landing-glow cue — it does NOT mean the BUY_DISTRICT command is currently legal (the real engine
 * also requires the active player to afford the price). The React BUY DISTRICT action never uses this function to
 * decide whether to render itself; it only ever reads the real, already-priced `legalCommandList`, which is the
 * one place affordability is actually decided. Duplicating that check here would risk drifting out of sync with
 * the real rule.
 */
export function isPurchaseEligible(tile: BoardTileRenderData): boolean {
  return tile.kind === 'district' && tile.ownerId === null;
}

/**
 * B2.3: a tile's real ownership, resolved into a small discriminated union the property context card renders
 * directly — centralizes what was previously a private App.tsx helper (`ownerInfoFor`) so it's pure/testable and
 * has one 'unowned' | 'mine' | 'opponent' shape instead of a nullable `{label,color}` pair. Reads only the
 * existing `boardOwnership`/`players` state — never infers ownership from token position, never a second
 * ownership source.
 */
export type OwnershipBadge = { readonly kind: 'unowned' } | { readonly kind: 'mine' } | { readonly kind: 'opponent'; readonly label: string; readonly color: string };

export function resolveOwnershipBadge(tileIndex: TileIndex, display: SessionDisplay): OwnershipBadge {
  const entry = display.boardOwnership?.[tileIndex];
  if (!entry) return { kind: 'unowned' };
  if (entry.owner === display.playerId) return { kind: 'mine' };
  return { kind: 'opponent', label: display.players?.[entry.owner]?.displayName ?? entry.owner, color: seatColorHex(entry.owner) };
}

/**
 * B2.4 §12/13: true only for a genuine unowned→owned transition between two real renders of the SAME tile — the
 * one condition BoardScene.ts's `#detectOwnershipChanges` uses to decide whether to play the acquisition
 * celebration. Pure and exported specifically so it's independently testable without any Phaser/tween machinery;
 * BoardScene.ts calls this rather than re-deriving the same condition inline, so there's exactly one definition
 * of "this is a real acquisition" (never a re-render, never merely landing on an already-owned tile, never a
 * double-trigger against some other event-driven path — there isn't one; this diff IS the one detection mechanism).
 */
export function isAcquisitionTransition(previous: BoardTileRenderData | null | undefined, current: BoardTileRenderData): boolean {
  if (!previous) return false;
  return previous.ownerId === null && current.ownerId !== null;
}

/**
 * B2.3: the real balance the local player would have immediately after paying `price` from `cash` — both
 * already-authoritative numbers (SessionDisplay.cash, the tile's real price). Returns null when the purchase
 * isn't actually affordable, so a caller never renders a fabricated/negative "after purchase" figure — the real
 * BUY_DISTRICT command wouldn't be legal in that case anyway (see isPurchaseEligible's doc comment).
 */
export function purchaseConsequence(cash: number, price: number): number | null {
  return cash >= price ? cash - price : null;
}

/**
 * B2.5 §5/25: true only for a genuine round increment between two real renders — the one condition BoardScene's
 * round-transition celebration is gated on, mirroring `isAcquisitionTransition`'s shape/reasoning exactly (pure,
 * independently testable, the single definition of "this is a real round transition" so it can never be re-derived
 * differently in two places or replayed on an unrelated re-render).
 */
export function isRoundTransition(previous: BoardRenderData | null | undefined, current: BoardRenderData): boolean {
  if (!previous) return false;
  if (previous.round === null || current.round === null) return false;
  return current.round > previous.round;
}

/** B2.5 §13: true iff `round` is the real, authoritative final round of the match — never a guess, always compared against the real `roundCount` (ROUND_COUNT) passed alongside it. */
export function isFinalRound(round: number | null, roundCount: number): boolean {
  return round !== null && round === roundCount;
}

/**
 * B2.5 §14/16: true only once the engine's own phase has actually reached `'ended'` — the one authoritative
 * "has the match actually finished" check, so the center HUD and any result UI never infer completion from round
 * number, timers, or any other proxy. Deliberately takes the raw `gamePhase` string (not a whole SessionDisplay)
 * so it can be reused from BoardRenderData.gamePhase without importing SessionDisplay into this module's tests.
 */
export function isMatchComplete(gamePhase: string | null): boolean {
  return gamePhase === 'ended';
}

/**
 * B2.6: PRESENTATIONAL ONLY — clamps a candidate bid amount into the real `[minimumBid, maxCash]` range so the
 * number input/stepper control never visually shows an obviously-illegal value while the player is still typing.
 * This is a UI convenience, never a legality decision: the real bid is still validated server-side by the engine
 * (`amount >= minimumBid && amount <= player.cash`, engine-v2's `auctionCommand`) when the SUBMIT_BID command is
 * actually sent — this function's output is never treated as "the bid is legal now." Always returns an integer
 * (bids are integer-only).
 */
export function clampBidAmount(amount: number, minimumBid: number, maxCash: number): number {
  if (!Number.isFinite(amount)) return minimumBid;
  const rounded = Math.round(amount);
  return Math.max(minimumBid, Math.min(rounded, Math.max(minimumBid, maxCash)));
}

/**
 * Stage 4 duplicate-roll-dispatch fix, the adapter half: the ONE authoritative decision of whether a roll request
 * (from either the center Phaser button or the side-panel React button — both route through the same caller) should
 * actually send an ADVANCE command. `lastDispatched` is whatever this same function returned as `next` last time;
 * the caller (`App.tsx`'s `MatchScreen`) just stores it in a ref and feeds it back in, rather than re-implementing
 * this comparison itself. `rollCommand` is always a brand-new object (or null) once a fresh VIEW arrives — see
 * `buildBoardRenderData`'s own `rollCommand` field — so comparing by reference (not deep equality) is exactly right:
 * it naturally resets the guard only when genuinely new state arrives, regardless of how many times either control
 * is clicked against the SAME view. Pure: makes no decision about whether rolling is currently legal — that is
 * entirely `rollCommand`'s own presence (null means "no legal ADVANCE right now").
 */
export function evaluateRollDispatch(lastDispatched: Command | null, rollCommand: Command | null): { readonly shouldDispatch: boolean; readonly next: Command | null } {
  if (!rollCommand || lastDispatched === rollCommand) return { shouldDispatch: false, next: lastDispatched };
  return { shouldDispatch: true, next: rollCommand };
}

/** Pure. Returns null before any real board state exists (e.g. still in the lobby, no playerView yet). */
export function buildBoardRenderData(display: SessionDisplay): BoardRenderData | null {
  if (!display.board) return null;
  const completers = networkCompletingDistricts(display.boardOwnership, display.playerId);

  const tiles: BoardTileRenderData[] = display.board.map((tile) => {
    if (tile.kind === 'district') {
      const ownership = display.boardOwnership?.[tile.index] ?? null;
      const ownerName = ownership ? (display.players?.[ownership.owner]?.displayName ?? ownership.owner) : null;
      return {
        tileIndex: tile.index,
        kind: 'district',
        name: tile.name,
        network: tile.network,
        price: tile.price,
        ownerId: ownership?.owner ?? null,
        ownerName,
        isMine: ownership?.owner !== undefined && ownership?.owner === display.playerId,
        developmentLevel: ownership?.developmentLevel ?? 0,
        completedNetwork: ownership?.completedNetwork ?? false,
        pledged: ownership?.pledged ?? false,
        completesMyNetwork: completers.has(tile.index),
        pulse: pulseRoleFor(display.cityPulse?.active ?? null, tile.network),
        pulseNext: pulseRoleFor(display.cityPulse?.next ?? null, tile.network),
      };
    }
    return { tileIndex: tile.index, kind: 'special', name: tile.name, network: null, price: null, ownerId: null, ownerName: null, isMine: false, developmentLevel: 0, completedNetwork: false, pledged: false, completesMyNetwork: false };
  });

  const tokens: BoardTokenRenderData[] = [];
  if (display.playerPositions) {
    for (const [playerId, tileIndex] of Object.entries(display.playerPositions)) {
      const seatColorIndex = seatIndexOf(playerId);
      tokens.push({
        playerId,
        name: display.players?.[playerId]?.displayName ?? playerId,
        tileIndex,
        seatColorIndex,
        visual: { kind: 'character', characterId: CHARACTER_ORDER[seatColorIndex]! },
        isSelf: playerId === display.playerId,
        isActive: playerId === display.activePlayer,
      });
    }
  }

  const rollCommand = display.legalCommandList?.find((c) => c.type === 'ADVANCE') ?? null;

  return {
    tiles,
    tokens,
    activePlayer: display.activePlayer,
    activePlayerName: display.activePlayer ? (display.players?.[display.activePlayer]?.displayName ?? display.activePlayer) : null,
    isMyTurn: display.gamePhase === 'turn' && display.activePlayer === display.playerId,
    rollCommand,
    // S5: the board presents the dice of the last real MOVE (PLAYER_MOVED), not the turn-start DICE_ROLLED — engine-v2
    // rolls at turn start, so keying on DICE_ROLLED revealed the roll before the click and left the move's own update
    // with no "new roll" signal (the held pawn then sat until the tumble safety stop snapped it into place).
    lastDiceRoll: display.lastMoveRoll,
    round: display.round,
    roundCount: ROUND_COUNT,
    gamePhase: display.gamePhase,
    cityPulse: display.cityPulse,
    payment: display.paymentMoment
      ? {
          seq: display.paymentMoment.seq,
          tileIndex: display.paymentMoment.tileIndex,
          paid: display.paymentMoment.paid,
          owed: display.paymentMoment.owed,
          toDebt: display.paymentMoment.toDebt,
          involvesMe: display.playerId !== null && (display.paymentMoment.payer === display.playerId || display.paymentMoment.owner === display.playerId),
        }
      : null,
  };
}
