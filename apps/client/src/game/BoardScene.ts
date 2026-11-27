/**
 * BoardScene — the Phaser scene owning board geometry, tile visuals,
 * ownership/upgrade rendering, player tokens, hover/selection, the center
 * "command center" HUD (turn state + two-dice rolling), and all board-local
 * animation. It never touches game rules or decides an authoritative
 * result — `setBoardData` is the only way real data enters (fed by React
 * from `boardData.ts`). It has no roll control of its own (S1): the only
 * Roll Dice button is the React ActionPanel's, and this scene just presents
 * the tumble via `beginRollPresentation()`; the dice values shown once "settled"
 * are the real `lastDiceRoll` from the authoritative event log, never
 * generated here.
 *
 * Animation helpers (PART S): animateDiceRoll (tumble→settle),
 * animatePlayerMovement (tile-by-tile, ring-path), animateTilePurchase,
 * animateTileUpgrade, plus hover/selection handled inline per tile. Change
 * detection (PART T) compares `#previousData` against each new
 * `BoardRenderData` so these only ever fire for a genuine change, never a
 * replay of the same state.
 *
 * B1.6 additions: rounded-hex tile silhouette (visual only — the click
 * hit-area stays the original sharp hexagon, PART 23), webfont-readiness
 * redraw (PART 5), a tile-scale "pop" on purchase (PART 9), bigger/crisper
 * 2.5D dice (PART 10), an explicit dice-settle → pause → movement
 * sequencing gate (PART 11/12), slightly faster tile-hop movement with
 * per-hop procedural audio (PART 13/14), an ambient layer, and a secondary
 * round indicator (PART 19).
 *
 * B1.7 additions: tile centers now come from `computeBoardLayout`'s true
 * hexagonal-perimeter geometry (boardGeometry.ts), not a circular ring —
 * the old circular "orbit" stroke is gone, replaced by an extremely subtle
 * hexagonal perimeter glow through the 6 corner (special) tiles. Property
 * tiles carry a small low-opacity per-category decorative motif behind the
 * text. (S6: the B1.7 city/country/flag layer was removed — district tiles
 * now show the engine's own name, the single display name everywhere.)
 * Ownership now tints and glows the WHOLE tile (never a border alone), with
 * an opponent's own seat color used for their border/tint (previously the
 * tile's category color was used for any non-owned-by-me border, which
 * didn't actually identify WHICH opponent owned it). Special tiles get a
 * small glyph + a permanent subtle accent treatment so they read as
 * intentional corner landmarks.
 *
 * B1.8 (visual QA pass, using real rendered screenshots — see the B1.8
 * report): fixed a real, reproducible bug where a long single-word city
 * name could render fine at one
 * devicePixelRatio but get an ugly mid-character wrap at another — Phaser's
 * `getWrappedText` character-splits a word that doesn't fit the given
 * width, and canvas text-measurement rounding right at that threshold can
 * differ by DPR. `#wrapNameText` now shrinks the font instead of ever
 * accepting a split word (PART 4). Also fixed real token-overlap issues
 * confirmed in screenshots: two tokens sharing a tile (guaranteed at match
 * start, since every player begins on District Hub) visually overlapped
 * because the fan-out step was smaller than a token's own diameter, and the
 * token's vertical offset put it close enough to the city text to encroach
 * on it, especially with the active-player halo (PART E).
 *
 * B2.2 (turn experience / player interaction polish): the center HUD's turn
 * glow and every active-player token ring now carry the ACTING player's own
 * seat color (mint stays reserved for "it's YOUR turn" specifically), with a
 * permanent whisper-subtle local-seat-color edge on the panel itself; the
 * real server-authoritative countdown (already ticking in the TopBar) is
 * now also surfaced here via a dedicated `setRemainingSeconds` path that
 * never triggers a full board redraw; the Roll Dice button gained a hover/
 * press/idle-breathing presentation layer; dice settling gained a tiny
 * rotation wobble and a brief glow; movement gained a short anticipation
 * squash before the hop sequence and a seat-colored landing ripple; and
 * landing on a genuinely unowned property (the LOCAL player's own token
 * only) gives that tile a brief "you can act here" emphasis, distinct from
 * the existing ownership-change purchase animation.
 */

import * as Phaser from 'phaser';

import { clipPolygonAboveY, computeBoardLayout, hexPoints, ringPath, roundedHexPoints } from './boardGeometry.ts';
import type { Point, TileLayout } from './boardGeometry.ts';
import { CATEGORY_CODE, CATEGORY_COLOR, COLOR, FONT_HEADING, FONT_MONO, SEAT_COLOR, SEAT_LINE, SPECIAL_GLYPH, TEXT, TILE, seatIndexOf } from './boardStyles.ts';
import { MAX_DEVELOPMENT_LEVEL, PULSE_BOOST, PULSE_SUPPRESS } from '../engine.ts';
import type { TokenVisual } from './boardData.ts';
import { isAcquisitionTransition, isMatchComplete, isPurchaseEligible } from './boardData.ts';
import type { BoardRenderData, BoardTileRenderData, BoardTokenRenderData } from './boardData.ts';
import { AudioController } from './audio.ts';
import { newlyCompletedNetworks, paymentSplitText } from '../adapters/moments.ts';
import { DICE_SETTLE_HOLD_MS, HELD_MOVEMENT_WATCHDOG_MS, MOVE_STEP_MS, MovementGate } from './movementGate.ts';
import { walkPose, walkTotalMs } from './walkTimeline.ts';
import type { MovementResolution } from './movementGate.ts';
import { authoritativeSettleDice, planSettle } from './diceTumble.ts';
import { CHARACTER_DEFS, HEAD_COLOR } from './characters.ts';
import type { CharacterDef } from './characters.ts';

function toVectors(points: readonly Point[]): Phaser.Math.Vector2[] {
  return points.map((p) => new Phaser.Math.Vector2(p.x, p.y));
}

function hex(color: number): string {
  return `#${color.toString(16).padStart(6, '0')}`;
}

/** True iff every wrapped line is made of whole words from `original`, in order — false the moment a "word" in `lines` doesn't match one from the source text, which is exactly what Phaser's advanced word-wrap produces when it splits a single word mid-character because it doesn't fit the given width. */
function wordsIntact(lines: readonly string[], original: string): boolean {
  const words = original.split(' ');
  let wi = 0;
  for (const line of lines) {
    for (const w of line.split(' ')) {
      if (words[wi] !== w) return false;
      wi++;
    }
  }
  return wi === words.length;
}

const PIP_LAYOUT: Readonly<Record<number, readonly [number, number][]>> = {
  1: [[0, 0]],
  2: [[-1, -1], [1, 1]],
  3: [[-1, -1], [0, 0], [1, 1]],
  4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]],
  6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
};

export class BoardScene extends Phaser.Scene {
  #data: BoardRenderData | null = null;
  #previousData: BoardRenderData | null = null;
  #hasReceivedFirstData = false;
  #selectedTileIndex: number | null = null;
  /** S12: the district a develop-list row is hovered over, highlighted from the panel (null = none). Separate from the click selection. */
  #highlightedTileIndex: number | null = null;
  #onTileSelect: ((tileIndex: number) => void) | null = null;
  /** S10: told once per move (by its PLAYER_MOVED seq) when that move's whole presentation — dice, hold, walk — has finished. */
  #onMoveSettled: ((seq: number) => void) | null = null;
  #reportedSettledSeq: number | null = null;
  #reducedMotion = false;
  #audio = new AudioController();
  #destroyed = false;

  #ambientLayer!: Phaser.GameObjects.Container;
  #tilesLayer!: Phaser.GameObjects.Container;
  #tokensLayer!: Phaser.GameObjects.Container;
  #effectsLayer!: Phaser.GameObjects.Container;
  #centerLayer!: Phaser.GameObjects.Container;
  /** S17: topmost layer for the network-complete beat (it dims everything beneath it, the centre HUD included). */
  #momentLayer!: Phaser.GameObjects.Container;
  /** S17: feedback moments waiting for the pawn to arrive (they run in update() once the move has finished presenting). */
  #pendingMoments: (() => void)[] = [];
  /** S17: tweens of the moments now playing — a click or Escape completes them all at once (every moment is skippable). */
  readonly #momentTweens = new Set<Phaser.Tweens.Tween>();
  /** S17: the network-complete beat in progress — it holds the game (#presentationBusy) for NETWORK_BEAT_MS — and how to end it early. */
  #beatActive = false;
  #endBeat: (() => void) | null = null;

  #layout!: ReturnType<typeof computeBoardLayout>;
  #tileContainers = new Map<number, Phaser.GameObjects.Container>();
  #tokenContainers = new Map<string, Phaser.GameObjects.Container>();
  #movingTokens = new Set<string>();
  /** S17a: each walking pawn's single time-driven walk tween (stopped on interrupt / removal / shutdown). */
  readonly #walkTweens = new Map<string, Phaser.Tweens.Tween>();
  /** S17a: when the held walk SHOULD start on the wall clock (settle start + wobble + hold) — a late frame is absorbed by the walk. */
  #walkAnchor: number | null = null;
  /** S3: sequences pawn movement after the dice presentation (tumble → settle → hold). Pure logic; see movementGate.ts. */
  #gate = new MovementGate();
  /** S3: wall-clock safety net for a held movement (the Phaser scene clock freezes while the tab is hidden). */
  #holdWatchdog: ReturnType<typeof setTimeout> | null = null;
  #indicatorTweens = new Map<string, Phaser.Tweens.Tween>();
  /** B2.1: the character's subtle idle-bob tween, keyed by playerId — a separate map from `#indicatorTweens` (the active-turn ring) since a token can have both running at once. */
  #idleTweens = new Map<string, Phaser.Tweens.Tween>();
  #ambientTweens: Phaser.Tweens.Tween[] = [];

  #centerBg!: Phaser.GameObjects.Graphics;
  #centerShadow!: Phaser.GameObjects.Graphics;
  #centerEdge!: Phaser.GameObjects.Graphics;
  #turnGlow!: Phaser.GameObjects.Graphics;
  #turnGlowTween: Phaser.Tweens.Tween | null = null;
  #turnGlowSignature: string | null = null;
  /** S24: the hub's ONE status line — shown only when something needs saying at the dice ("Your roll", "Match complete"). */
  #centerStatus!: Phaser.GameObjects.Text;
  /** S24: the die size the hub lays out for — the settle redraws at exactly this size (it used to recompute an unclamped one). */
  #dieSize = 46;
  /** B2.2: the real countdown, still delivered via `setRemainingSeconds` — S24: the top bar shows it; the hub no longer repeats it. */
  #remainingSeconds: number | null = null;
  #dieContainers: [Phaser.GameObjects.Container, Phaser.GameObjects.Container] | null = null;
  #diePips: [Phaser.GameObjects.Graphics, Phaser.GameObjects.Graphics] | null = null;
  #dieValues: [number, number] = [1, 1];
  #lastDiceSeq: number | null = null;
  #tumbleTimer: ReturnType<typeof setInterval> | null = null;
  #tumbleSafetyTimer: ReturnType<typeof setTimeout> | null = null;
  /** S4: click time (performance.now) of the tumble currently spinning, or null when none is (incl. reduced motion). */
  #tumbleStartedAt: number | null = null;
  /** S4: a result that arrived before MIN_TUMBLE_MS is held here until the minimum is reached. */
  #deferredSettleTimer: ReturnType<typeof setTimeout> | null = null;
  #tumbling = false;

  constructor() {
    super('BoardScene');
  }

  create(): void {
    this.#reducedMotion = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    this.cameras.main.setBackgroundColor(COLOR.boardSurface);

    this.#ambientLayer = this.add.container(0, 0);
    this.#tilesLayer = this.add.container(0, 0);
    this.#tokensLayer = this.add.container(0, 0);
    this.#effectsLayer = this.add.container(0, 0);
    this.#centerLayer = this.add.container(0, 0);
    this.#momentLayer = this.add.container(0, 0);

    this.#buildCenterHud();
    this.#recomputeLayout();
    // B1.8: React can call setBoardData() before create() finishes booting (Phaser boots a scene
    // asynchronously relative to `new Phaser.Game(...)`, but BoardHost.tsx's effect calls setBoardData
    // synchronously after mount). That early call's own guard (`if (!this.#tilesLayer) return`) correctly
    // skips its redraw, but DOES still store the real data on `this.#data` before returning. The board's
    // TILES/TOKENS happened to still render at first mount because #redrawTiles/#syncTokens read #data
    // directly — but #updateCenterHud and #syncDice are ONLY ever called from inside setBoardData, so the
    // center HUD's round/turn text and dice silently stayed at their blank/default initial values until
    // the next real gameplay update ever arrived (confirmed via real screenshots + console tracing: the
    // center panel showed just the brand + blank space + dice frozen at 1/1 until the first roll).
    // Re-invoking setBoardData with whatever data is already stored — now that #tilesLayer exists — performs
    // one consistent, complete initial render through the exact same code path a real update uses, instead of
    // duplicating pieces of its logic here.
    this.setBoardData(this.#data);
    this.#positionCenterHud();
    this.#startAmbient();

    this.scale.on('resize', this.#handleResize, this);
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.#handleShutdown, this);
    // S17: every feedback moment is skippable — any click/tap on the board, or Escape anywhere.
    this.input.on('pointerdown', this.#skipMoments, this);
    if (typeof window !== 'undefined') window.addEventListener('keydown', this.#handleSkipKey);
    // S3: Phaser pauses its loop (and so every scene timer/tween) while the tab is hidden — resolve any in-flight
    // dice presentation and pawn movement to the authoritative state instead of leaving it frozen mid-sequence.
    this.game.events.on(Phaser.Core.Events.HIDDEN, this.#handleHidden, this);

    // PART 5: Phaser rasterizes Text at creation time. If the Google Fonts
    // (Space Grotesk / IBM Plex Mono) haven't finished loading yet, the
    // browser's canvas text API silently substitutes a fallback font for
    // that first raster — and Phaser never re-renders existing Text objects
    // when a webfont finishes loading later. Once fonts are actually ready,
    // force one redraw so labels pick up the real typeface.
    const fonts = typeof document !== 'undefined' ? (document as Document & { fonts?: { ready: Promise<unknown> } }).fonts : undefined;
    if (fonts?.ready) {
      void fonts.ready.then(() => {
        // Best-effort only: guard on both #destroyed and #tilesLayer (belt-and-braces — a real, reproducible
        // uncaught exception surfaced here under React StrictMode's dev-only double-mount, where this callback
        // could still be pending against an already-torn-down scene instance; confirmed absent from an actual
        // production build/preview, but swallowing a failure in a purely cosmetic redraw is always safe).
        if (this.#destroyed || !this.#tilesLayer) return;
        try {
          this.#redrawTiles();
          this.#positionCenterHud();
        } catch {
          // Cosmetic-only redraw; nothing meaningful to recover, and nothing left to keep consistent if this scene is already gone.
        }
      });
    }
  }

  // -------------------------------------------------------------------
  // Public API (called by BoardHost.tsx)
  // -------------------------------------------------------------------

  setBoardData(data: BoardRenderData | null): void {
    this.#previousData = this.#data;
    this.#data = data;
    if (!this.#tilesLayer) return; // create() hasn't run yet — #data is still stored above; create() re-runs setBoardData(this.#data) itself once it has, so nothing is lost

    // PART 12: if this update carries a genuinely new authoritative dice
    // result, hold off animating any resulting token movement until the
    // dice-settle presentation has had its moment — `#syncTokens` below is
    // told to *queue* rather than immediately animate a position change.
    // S5: `lastDiceRoll` here is the dice of the last real MOVE (PLAYER_MOVED — see boardData.ts), so this "new
    // roll" signal arrives in the same update as the position change it caused.
    const rollSeq = data?.lastDiceRoll?.seq ?? null;
    const isNewRoll = this.#hasReceivedFirstData && rollSeq !== null && rollSeq !== this.#lastDiceSeq;

    // S3: board data cleared (e.g. connection lost) — nothing to present; resolve any held movement now.
    if (!data && (this.#gate.inFlight || this.#gate.hasHeld)) this.#interruptPresentation(false);

    this.#redrawTiles();
    this.#syncTokens(false, isNewRoll);
    this.#updateCenterHud();
    this.#syncDice();
    if (this.#hasReceivedFirstData) this.#detectOwnershipChanges();
    if (this.#hasReceivedFirstData) this.#detectMoments();
    // S24: the B2.5 round-transition beat lived on the hub's round line, which is gone (the top bar shows the round).
    this.#hasReceivedFirstData = true;
  }

  setOnTileSelect(cb: ((tileIndex: number) => void) | null): void {
    this.#onTileSelect = cb;
  }

  setOnMoveSettled(cb: ((seq: number) => void) | null): void {
    this.#onMoveSettled = cb;
  }

  /**
   * S10: Phaser's per-frame hook. Reports the latest move (`#lastDiceSeq`, its PLAYER_MOVED seq) as arrived exactly
   * once, on the first frame where nothing about it is still presenting. Read-only with respect to the S3–S5 gate:
   * it only observes the tumble, the deferred settle, the movement gate and the walking tokens.
   */
  override update(): void {
    // S17: queued moments (rent, network complete) play once the pawn has arrived — never mid-walk — one beat at a time.
    if (this.#tilesLayer && this.#pendingMoments.length > 0 && !this.#movementBusy() && !this.#beatActive) {
      const next = this.#pendingMoments.shift()!;
      next();
    }
    if (!this.#tilesLayer || this.#lastDiceSeq === null || this.#lastDiceSeq === this.#reportedSettledSeq) return;
    if (this.#presentationBusy()) return;
    this.#reportedSettledSeq = this.#lastDiceSeq;
    this.#onMoveSettled?.(this.#lastDiceSeq);
  }

  /** S10: any part of a move's presentation still in flight — tumbling, a result held for the minimum tumble, the gate settling/holding, a held pawn, or a pawn mid-walk. */
  #presentationBusy(): boolean {
    return this.#tumbling || this.#deferredSettleTimer !== null || this.#gate.inFlight || this.#gate.hasHeld || this.#movingTokens.size > 0 || this.#beatActive;
  }

  /** S17: the dice/pawn part of #presentationBusy only (moments wait for this; the network beat itself is excluded). */
  #movementBusy(): boolean {
    return this.#tumbling || this.#deferredSettleTimer !== null || this.#gate.inFlight || this.#gate.hasHeld || this.#movingTokens.size > 0;
  }

  /** S17: sound on/off from the UI (the app persists the choice). */
  setMuted(muted: boolean): void {
    this.#audio.setMuted(muted);
  }

  /** S17: the match-end reveal's winner moment (cued by the app so it lands with the winner's row). */
  playVictory(): void {
    this.#audio.playVictory();
  }

  #handleSkipKey = (e: KeyboardEvent): void => {
    if (e.key === 'Escape') this.#skipMoments();
  };

  /** S17: complete every moment now (their onComplete handlers clean up), and end a network beat early. */
  #skipMoments(): void {
    for (const t of [...this.#momentTweens]) t.complete();
    this.#momentTweens.clear();
    this.#endBeat?.();
  }

  /** S17: a tween that belongs to a feedback moment — tracked so it can be skipped. */
  #momentTween(config: Phaser.Types.Tweens.TweenBuilderConfig): Phaser.Tweens.Tween {
    const onComplete = config.onComplete;
    const tween: Phaser.Tweens.Tween = this.tweens.add({
      ...config,
      onComplete: (...args: Parameters<NonNullable<Phaser.Types.Tweens.TweenBuilderConfig['onComplete']>>) => {
        this.#momentTweens.delete(tween);
        if (typeof onComplete === 'function') onComplete.apply(this, args);
      },
    });
    this.#momentTweens.add(tween);
    return tween;
  }

  /**
   * S25: repaint everything drawn from the live colour tables after `applyBoardTheme` refilled them — the same redraws
   * a resize or a state update already performs, so match state, pawn positions and in-flight walks/tumbles are
   * untouched (a pawn's re-render swaps only its graphics; its container keeps walking). Short-lived moment objects
   * already on screen (a rent pill, a purchase flash, the network banner) finish in the colours they were born with.
   */
  applyTheme(): void {
    if (!this.#tilesLayer) return; // before create(): the first draw reads the live tables anyway
    this.cameras.main.setBackgroundColor(COLOR.boardSurface);
    this.#redrawTiles();
    for (const token of this.#data?.tokens ?? []) {
      const container = this.#tokenContainers.get(token.playerId);
      if (container) this.#renderTokenVisual(container, token);
    }
    this.#positionCenterHud();
    this.#centerStatus.setColor(TEXT.accentInk);
    this.#turnGlowSignature = null; // force the glow to redraw in the new table's colours
    this.#updateCenterHud();
  }

  /** S12: highlight one district from outside the board (a hovered develop row). Redraws tiles only; never touches tokens, dice or the movement gate. */
  setHighlightedTile(tileIndex: number | null): void {
    if (this.#highlightedTileIndex === tileIndex) return;
    this.#highlightedTileIndex = tileIndex;
    if (this.#tilesLayer) this.#redrawTiles(); // before create(), the first draw picks it up
  }

  setSelectedTile(tileIndex: number | null): void {
    if (this.#selectedTileIndex === tileIndex) return;
    this.#selectedTileIndex = tileIndex;
    this.#redrawTiles();
  }

  // -------------------------------------------------------------------
  // Layout / resize
  // -------------------------------------------------------------------

  #handleResize = (): void => {
    this.#recomputeLayout();
    this.#redrawTiles();
    this.#syncTokens(true); // snap to the re-laid-out positions — a resize is never a movement event
    this.#positionCenterHud();
  };

  #recomputeLayout(): void {
    const width = Math.max(1, this.scale.width);
    const height = Math.max(1, this.scale.height);
    this.#layout = computeBoardLayout(width, height);
  }

  #handleShutdown = (): void => {
    this.#destroyed = true;
    if (typeof window !== 'undefined') window.removeEventListener('keydown', this.#handleSkipKey);
    this.#skipMoments();
    this.scale.off('resize', this.#handleResize, this);
    for (const t of this.#ambientTweens) t.stop();
    for (const t of this.#indicatorTweens.values()) t.stop();
    for (const t of this.#idleTweens.values()) t.stop();
    this.#ambientTweens = [];
    this.#indicatorTweens.clear();
    this.#idleTweens.clear();
    this.#turnGlowTween?.stop();
    this.#turnGlowTween = null;
    this.#stopTumble();
    this.#clearHoldWatchdog();
    this.#gate.reset();
    this.game.events.off(Phaser.Core.Events.HIDDEN, this.#handleHidden, this);
    this.#audio.dispose();
    this.#tileContainers.clear();
    this.#tokenContainers.clear();
    for (const t of this.#walkTweens.values()) t.stop();
    this.#walkTweens.clear();
    this.#movingTokens.clear();
  };

  // -------------------------------------------------------------------
  // Ambient background (PART 21) — slow, low-alpha drifting glows plus a
  // sparse handful of tiny static light points. Created once; repositioned
  // (not recreated) on layout changes. Deliberately restrained — never
  // competes with tile text.
  // -------------------------------------------------------------------

  #ambientGlows: Phaser.GameObjects.Graphics[] = [];
  #ambientPoints: Phaser.GameObjects.Graphics[] = [];

  #startAmbient(): void {
    if (this.#reducedMotion) return;
    for (let i = 0; i < 3; i++) {
      const g = this.add.graphics();
      const radius = 60 + i * 40;
      g.fillStyle(i % 2 === 0 ? COLOR.accent : CATEGORY_COLOR.Technology, 0.014);
      g.fillCircle(0, 0, radius);
      this.#ambientLayer.add(g);
      this.#ambientGlows.push(g);
      const tween = this.tweens.add({
        targets: g,
        x: { from: -40 - i * 15, to: 40 + i * 15 },
        y: { from: 20 * (i - 1), to: -20 * (i - 1) },
        alpha: { from: 0.5, to: 1 },
        duration: 9000 + i * 2500,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
      this.#ambientTweens.push(tween);
    }

    // A sparse handful of tiny drifting light points — cheap (plain Graphics, no particle system), very low alpha.
    for (let i = 0; i < 6; i++) {
      const p = this.add.graphics();
      const r = 1.4 + (i % 3) * 0.6;
      p.fillStyle(COLOR.accent, 0.09);
      p.fillCircle(0, 0, r);
      this.#ambientLayer.add(p);
      this.#ambientPoints.push(p);
      const tween = this.tweens.add({
        targets: p,
        alpha: { from: 0.05, to: 0.35 },
        duration: 4000 + i * 900,
        delay: i * 500,
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
      this.#ambientTweens.push(tween);
    }

    this.#repositionAmbient();
  }

  #repositionAmbient(): void {
    this.#ambientGlows.forEach((g, i) => g.setPosition(this.#layout.centerX + (i - 1) * this.#layout.ringRadius * 0.5, this.#layout.centerY));
    // Spread the light points loosely around the ring interior — a fixed, deterministic layout (no RNG), just varied angles/radii.
    this.#ambientPoints.forEach((p, i) => {
      const angle = (i / this.#ambientPoints.length) * Math.PI * 2 + 0.4;
      const r = this.#layout.ringRadius * (0.25 + 0.5 * ((i * 37) % 100) / 100);
      p.setPosition(this.#layout.centerX + Math.cos(angle) * r, this.#layout.centerY + Math.sin(angle) * r);
    });
  }

  // -------------------------------------------------------------------
  // Tiles (PART B/C/G/H, redesigned B1.6 PART 1-8)
  // -------------------------------------------------------------------

  #redrawTiles(): void {
    this.#tilesLayer.removeAll(true);
    this.#tileContainers.clear();
    this.#repositionAmbient();

    // B1.7: no circular orbit — the hexagonal ARRANGEMENT of the 24 tiles now defines the board's own shape.
    // The only frame drawn here is an extremely subtle hexagonal perimeter glow through the 6 corner (special)
    // tiles, so the board reads as one coherent object without reintroducing a circular silhouette.
    const corners = [0, 4, 8, 12, 16, 20].map((i) => this.#layout.tiles[i]).filter((p): p is TileLayout => p !== undefined);
    if (corners.length === 6) {
      const glow = this.add.graphics();
      glow.lineStyle(10, COLOR.accent, 0.02);
      glow.strokePoints(toVectors(corners), true, true);
      glow.lineStyle(1, COLOR.border, 0.35);
      glow.strokePoints(toVectors(corners), true, true);
      this.#tilesLayer.add(glow);
    }

    if (!this.#data) return; // no real state yet — nothing further is drawn, never a fabricated board
    for (const tile of this.#data.tiles) {
      const pos = this.#layout.tiles[tile.tileIndex];
      if (pos) this.#drawTile(tile, pos);
    }
  }

  /**
   * The one place a tile's real owner resolves to a drawable color (tile ring/glow/tint, the owner symbol, the
   * acquisition celebration ring). S7: always the owner's own SEAT colour — the same colour as their token's seat
   * badge — including for the local player. B2.4 used mint for "mine", but seat 1's seat colour is also mint, so for
   * any other seat "mine" and "seat 1's" were indistinguishable, and the tile's owner symbol didn't match the
   * pawn's. "Mine" is now carried by the thicker ring and stronger glow instead. `COLOR.textDim` for unowned.
   */
  #ownerColorFor(tile: BoardTileRenderData): number {
    if (!tile.ownerId) return COLOR.textDim;
    return SEAT_LINE[seatIndexOf(tile.ownerId)] ?? COLOR.textDim; // S25: the theme's stroke colour (rings, tints, towers)
  }

  /** S25: the owner's seat colour as a FILL carrying white text (the owner symbol, the rent pill) — identical in both themes. */
  #ownerFillFor(tile: BoardTileRenderData): number {
    if (!tile.ownerId) return COLOR.textDim;
    return SEAT_COLOR[seatIndexOf(tile.ownerId)] ?? COLOR.textDim;
  }

  #drawTile(tile: BoardTileRenderData, pos: TileLayout): void {
    const hexRadius = this.#layout.hexRadius;
    const container = this.add.container(pos.x, pos.y);
    const roundedPoints = toVectors(roundedHexPoints(0, 0, hexRadius, TILE.cornerRadiusRatio));
    const hitPoints = hexPoints(0, 0, hexRadius); // click hit-area stays the plain sharp hex — never changed by the visual redesign (PART 23)
    const categoryColor = tile.network ? CATEGORY_COLOR[tile.network] : COLOR.border;
    const isSelected = tile.tileIndex === this.#selectedTileIndex;
    const isHighlighted = tile.tileIndex === this.#highlightedTileIndex;
    const ownerColor = this.#ownerColorFor(tile);

    // PART 6: a soft offset shadow behind the tile for a touch of depth.
    if (isHighlighted) {
      // S12: a hovered develop row's district — a soft accent halo behind the tile, plus the thick ring drawn below.
      const halo = this.add.graphics();
      halo.fillStyle(COLOR.accent, 0.22);
      halo.fillPoints(toVectors(roundedHexPoints(0, 0, hexRadius * 1.3, TILE.cornerRadiusRatio)), true);
      container.add(halo);
    }

    // S23a: a card resting on the table — a soft, slightly offset drop shadow (districts lift more than special tiles).
    const isDistrict = tile.kind === 'district' && tile.network !== null;
    // S24: softer — a wide, faint penumbra plus a tight contact shadow, instead of one hard-edged offset copy.
    const shadow = this.add.graphics();
    if (isDistrict) {
      shadow.fillStyle(0x0a1813, 0.12);
      shadow.fillPoints(toVectors(roundedHexPoints(hexRadius * 0.02, hexRadius * 0.12, hexRadius * 1.07, TILE.cornerRadiusRatio)), true);
      shadow.fillStyle(0x0a1813, 0.22);
      shadow.fillPoints(toVectors(roundedHexPoints(hexRadius * 0.01, hexRadius * 0.05, hexRadius * 1.0, TILE.cornerRadiusRatio)), true);
    } else {
      shadow.fillStyle(0x0a1813, 0.14);
      shadow.fillPoints(toVectors(roundedHexPoints(0, hexRadius * 0.04, hexRadius * 1.01, TILE.cornerRadiusRatio)), true);
    }
    container.add(shadow);

    const graphics = this.add.graphics();
    const apothem = (hexRadius * Math.sqrt(3)) / 2; // flat-top tile: half its height
    // S7 owner ring (part 1): a soft outer glow in the owner's seat colour, strongest for the local player. The ring
    // itself is the thick border stroke drawn below.
    if (tile.ownerId) {
      graphics.lineStyle(tile.isMine ? 7 : 5, ownerColor, tile.isMine ? 0.22 : 0.14);
      graphics.strokePoints(roundedPoints, true, true);
    }
    // S7: districts sit on a slightly raised plate so their text always has a solid backdrop; special tiles stay on
    // the bare board surface — the quieter treatment, so they never compete with districts. S23a: districts are warm
    // ivory cards; special tiles a quiet, slightly raised patch of the green felt.
    graphics.fillStyle(isDistrict ? COLOR.panel : COLOR.specialPlate, 1);
    graphics.fillPoints(roundedPoints, true);
    if (tile.ownerId) {
      // A light owner tint over the whole plate (stronger once the network is complete) — kept low so the name
      // and price on top stay high-contrast.
      // S17: stronger (0.09 → 0.18; completed 0.16 → 0.28) so a bought tile reads as its owner's at a glance.
      graphics.fillStyle(ownerColor, tile.completedNetwork ? COLOR.ownerTintComplete : COLOR.ownerTint); // S25: per theme
      graphics.fillPoints(roundedPoints, true);
    }
    if (isDistrict) {
      // S7 category band: exactly the top slice of the tile's own rounded outline, in the network's colour.
      const bandBottom = -apothem + hexRadius * BoardScene.#BAND_HEIGHT;
      graphics.fillStyle(categoryColor, 0.92);
      graphics.fillPoints(toVectors(clipPolygonAboveY(roundedHexPoints(0, 0, hexRadius, TILE.cornerRadiusRatio), bandBottom)), true);
    }

    // S7 owner ring (part 2): the border is neutral on unowned districts and special tiles, and a thick stroke in the
    // owner's seat colour on owned ones — colour on a tile's edge now means "owned", never "category".
    const borderWidth = tile.ownerId ? (tile.isMine ? 3.2 : 2.6) : tile.kind === 'special' ? 1.2 : 1.4;
    const borderColor = tile.ownerId ? ownerColor : tile.kind === 'special' ? COLOR.onTableDim : COLOR.border;
    const borderAlpha = tile.ownerId ? 1 : tile.kind === 'special' ? 0.35 : 1;
    graphics.lineStyle(borderWidth, borderColor, borderAlpha);
    graphics.strokePoints(roundedPoints, true, true);
    if (tile.ownerId && COLOR.ringEdgeAlpha > 0) {
      // S25 (dark theme): a thin light edge just outside the owner ring, so a deep seat colour reads on a dark card.
      graphics.lineStyle(1, COLOR.ringEdge, COLOR.ringEdgeAlpha);
      graphics.strokePoints(toVectors(roundedHexPoints(0, 0, hexRadius + borderWidth / 2 + 0.6, TILE.cornerRadiusRatio)), true, true);
    }
    if (isDistrict && !tile.ownerId) {
      // S24: a faint light line just inside an unowned card's edge — paper catching the light.
      graphics.lineStyle(1, COLOR.cardHighlight, COLOR.cardHighlightAlpha);
      graphics.strokePoints(toVectors(roundedHexPoints(0, 0, hexRadius - 2.2, TILE.cornerRadiusRatio)), true, true);
    } else if (tile.kind === 'special') {
      // S24: special tiles read as designed medallions on the felt, not empty patches — an inner rim.
      graphics.lineStyle(1.2, COLOR.onTableDim, 0.3);
      graphics.strokePoints(toVectors(roundedHexPoints(0, 0, hexRadius * 0.8, TILE.cornerRadiusRatio)), true, true);
    }

    if (isSelected) {
      graphics.lineStyle(2, COLOR.accent, 0.95);
      graphics.strokePoints(toVectors(roundedHexPoints(0, 0, hexRadius + 4, TILE.cornerRadiusRatio)), true, true);
    }
    if (isHighlighted) {
      graphics.lineStyle(4, COLOR.accent, 1);
      graphics.strokePoints(toVectors(roundedHexPoints(0, 0, hexRadius + 6, TILE.cornerRadiusRatio)), true, true);
    }
    container.add(graphics);

    if (isDistrict && tile.network) {
      // 3. Category code, centred in the band — dark on the network colour (backs up the colour for colour-blind players).
      const bandCenterY = -apothem + (hexRadius * BoardScene.#BAND_HEIGHT) / 2;
      const code = this.add
        .text(0, bandCenterY, CATEGORY_CODE[tile.network], { fontFamily: FONT_MONO, fontSize: `${Math.max(7, hexRadius * 0.18)}px`, fontStyle: '700', color: TEXT.onFill })
        .setOrigin(0.5);
      container.add(code);
      // S27d: City Pulse on the strip — a filled badge while the ACTIVE event boosts (▲, gold) or suppresses (▼, slate)
      // this network; an outlined one (△ / ▽) while the telegraphed NEXT event will. (A network is never in both: the
      // engine never repeats one into the very next event.)
      const role = tile.pulse ?? tile.pulseNext ?? null;
      if (role) this.#buildPulseBadge(container, role, tile.pulse ? 'active' : 'next', hexRadius, bandCenterY);

      // 1. Name — the dominant element: largest type on the tile, shrinking only as far as a long name needs to fit
      // on one line (district names are single words, so they never wrap).
      const nameFontSize = Math.max(12, hexRadius * 0.38);
      const nameText = this.add
        .text(0, -hexRadius * 0.12, '', {
          fontFamily: FONT_HEADING,
          fontSize: `${nameFontSize}px`,
          fontStyle: '800',
          color: TEXT.ink,
          align: 'center',
          lineSpacing: 1,
          wordWrap: { width: hexRadius * 1.62, useAdvancedWrap: true },
        })
        .setOrigin(0.5);
      nameText.setText(this.#wrapNameText(nameText, tile.name.toUpperCase(), nameFontSize, Math.max(9, hexRadius * 0.22)).join('\n'));
      container.add(nameText);

      // 2. Price — clearly readable second; monospace digits, so every figure is tabular.
      const price = this.add
        .text(0, hexRadius * 0.25, `₡${tile.price}`, { fontFamily: FONT_MONO, fontSize: `${Math.max(10, hexRadius * 0.27)}px`, fontStyle: '600', color: tile.ownerId ? TEXT.ink : TEXT.inkDim }) // S23a: full ink on an owner-tinted card (ink-dim drops below 4.5:1 there)
        .setOrigin(0.5);
      container.add(price);

      // Bottom row: pledge lock (left) · 4. development pips (centre) · 5. owner symbol (right).
      const rowY = hexRadius * 0.57;
      if (tile.ownerId) {
        const structure = this.#buildDevelopmentPips(tile.developmentLevel, hexRadius, rowY, ownerColor);
        container.add(structure);
        container.setData('devStructure', structure);
        this.#buildOwnerSymbol(container, tile, hexRadius, this.#ownerFillFor(tile), rowY);
      }
      if (tile.pledged) this.#buildPledgeBadge(container, hexRadius, rowY);
      if (tile.completesMyNetwork) this.#buildNetworkCompleterMark(container, hexRadius, apothem);
    } else {
      // Special tile (HUB, EXCHANGE, EVENT, MARKET, JUNCTION, PULSE): a quieter landmark — dim glyph and label on the
      // bare board surface with a neutral border, so it never competes with a district for attention.
      const dim = hex(COLOR.onTableDim); // S23a: light, on the felt (4.8:1)
      // S24: more presence — a larger glyph in the felt's ivory, a bolder label — still quieter than a district card.
      const glyph = this.add.text(0, -hexRadius * 0.18, SPECIAL_GLYPH[tile.name] ?? '◇', { fontSize: `${Math.max(14, hexRadius * 0.4)}px`, color: hex(COLOR.onTable) }).setOrigin(0.5).setAlpha(0.85);
      const label = this.add
        .text(0, hexRadius * 0.3, tile.name.toUpperCase(), { fontFamily: FONT_HEADING, fontSize: `${Math.max(8, hexRadius * 0.17)}px`, fontStyle: '800', color: dim, align: 'center', wordWrap: { width: hexRadius * 1.5 } })
        .setOrigin(0.5);
      container.add([glyph, label]);
    }

    container.setSize(hexRadius * 2, hexRadius * 2);
    container.setInteractive(new Phaser.Geom.Polygon(toVectors(hitPoints)), Phaser.Geom.Polygon.Contains);
    const baseY = pos.y;
    container.on('pointerover', () => {
      this.input.setDefaultCursor('pointer');
      const glow = this.add.graphics();
      glow.fillStyle(categoryColor, 0.1);
      glow.fillPoints(toVectors(roundedHexPoints(0, 0, hexRadius * 1.25, TILE.cornerRadiusRatio)), true);
      container.addAt(glow, 0);
      container.setData('hoverGlow', glow);
      if (this.#reducedMotion) {
        container.setScale(1.03);
        container.y = baseY - 3;
      } else {
        this.tweens.add({ targets: container, scale: 1.03, y: baseY - 4, duration: 130, ease: 'Sine.easeOut' });
      }
    });
    container.on('pointerout', () => {
      this.input.setDefaultCursor('default');
      const glow = container.getData('hoverGlow') as Phaser.GameObjects.Graphics | undefined;
      glow?.destroy();
      if (this.#reducedMotion) {
        container.setScale(1);
        container.y = baseY;
      } else {
        this.tweens.add({ targets: container, scale: 1, y: baseY, duration: 130, ease: 'Sine.easeOut' });
      }
    });
    container.on('pointerdown', () => {
      this.#audio.unlock(); // a real user gesture — safe to unlock audio here too, not just on Roll Dice
      this.setSelectedTile(tile.tileIndex);
      this.#onTileSelect?.(tile.tileIndex);
    });

    this.#tilesLayer.add(container);
    this.#tileContainers.set(tile.tileIndex, container);
  }

  /**
   * B1.8: wraps `label` onto the given `text` object at `startFontPx`, shrinking the font size one pixel at a
   * time (down to `minFontPx`) until the result fits in at most 2 lines with every line made of WHOLE words —
   * never accepting a line Phaser's advanced word-wrap produced by splitting a single word mid-character. Real
   * QA screenshots showed exactly that split (e.g. "ROTTERDA" / "M") appearing at one devicePixelRatio and not
   * another for the same text/tile — canvas text-measurement rounding right at the wrap threshold differs by
   * DPR, so fitting by construction (never accepting a split) is DPR-stable in a way a fixed width/size isn't.
   * Only truncates with an ellipsis as an absolute last resort, at the font-size floor.
   */
  #wrapNameText(text: Phaser.GameObjects.Text, label: string, startFontPx: number, minFontPx: number): string[] {
    let fontPx = startFontPx;
    let wrapped: string[] = [];
    for (; fontPx >= minFontPx; fontPx -= 1) {
      text.setFontSize(fontPx);
      wrapped = text.getWrappedText(label);
      if (wrapped.length <= 2 && wordsIntact(wrapped, label)) return wrapped;
    }
    text.setFontSize(fontPx + 1); // the loop always overshoots by 1 on exit
    wrapped = text.getWrappedText(label);
    if (wrapped.length > 2) {
      const kept = wrapped.slice(0, 2);
      kept[1] = `${(kept[1] ?? '').replace(/\s+$/, '')}…`;
      return kept;
    }
    return wrapped;
  }

  /**
   * S7 owner symbol: the owner's seat number in a circle of their seat colour — the exact symbol their token
   * carries (see #renderTokenVisual's badge), so "whose is it" reads the same on a tile as on the pawn. Bottom-right
   * of the tile, beside the development pips.
   */
  #buildOwnerSymbol(tileContainer: Phaser.GameObjects.Container, tile: BoardTileRenderData, hexRadius: number, color: number, rowY: number): void {
    if (!tile.ownerId) return;
    const radius = Math.max(6, hexRadius * 0.13);
    const bg = this.add.graphics();
    bg.fillStyle(color, 1);
    bg.lineStyle(1, 0xffffff, 0.85);
    bg.fillCircle(0, 0, radius);
    bg.strokeCircle(0, 0, radius);
    const text = this.add.text(0, 0, String(seatIndexOf(tile.ownerId) + 1), { fontFamily: FONT_MONO, fontSize: `${Math.max(8, radius * 1.15)}px`, fontStyle: 'bold', color: TEXT.onSeat }).setOrigin(0.5);
    const symbol = this.add.container(hexRadius * 0.42, rowY);
    symbol.add([bg, text]);
    tileContainer.add(symbol);
  }

  /**
   * Stage 4 (engine-v2 migration): a minimal pledged-district indicator — a small lock glyph pill, mirrored to the
   * ownership badge's position on the opposite corner, in the same muted danger tone used elsewhere for financial
   * distress (COLOR.danger). Pledging has no v0.1 equivalent; this reuses the existing small-badge visual language
   * rather than introducing a new indicator system.
   */
  /**
   * S13c: this district would complete one of the viewer's networks — a gold ring just outside the tile plus a gold
   * ★ badge on its upper-right edge (the network-progress panel explains the ★). Drawn inside the tile container, so
   * it never touches tokens, dice or the movement gate.
   */
  #buildNetworkCompleterMark(tileContainer: Phaser.GameObjects.Container, hexRadius: number, apothem: number): void {
    const ring = this.add.graphics();
    ring.lineStyle(2, BoardScene.#COMPLETER_GOLD, 0.9);
    ring.strokePoints(toVectors(roundedHexPoints(0, 0, hexRadius + 2, TILE.cornerRadiusRatio)), true, true);
    tileContainer.add(ring);
    const r = Math.max(6, hexRadius * 0.17);
    const bg = this.add.graphics();
    bg.fillStyle(BoardScene.#COMPLETER_GOLD, 1);
    bg.fillCircle(0, 0, r);
    bg.lineStyle(1.5, COLOR.text, 0.9);
    bg.strokeCircle(0, 0, r);
    const star = this.add.text(0, 0, '★', { fontFamily: FONT_HEADING, fontSize: `${Math.round(r * 1.35)}px`, color: TEXT.onFill }).setOrigin(0.5);
    const badge = this.add.container(hexRadius * 0.62, -apothem * 0.72);
    badge.add([bg, star]);
    tileContainer.add(badge);
  }

  static readonly #COMPLETER_GOLD = COLOR.gold;

  /** S27d: the City Pulse badge on a district's category strip (left of the network code). */
  #buildPulseBadge(tileContainer: Phaser.GameObjects.Container, role: 'boost' | 'suppress', state: 'active' | 'next', hexRadius: number, y: number): void {
    const r = Math.max(6, hexRadius * 0.15);
    const bg = this.add.graphics();
    const fill = role === 'boost' ? COLOR.gold : COLOR.pulseDown;
    if (state === 'active') {
      // An active event also underlines the whole strip in its colour, so a hot (or cold) tile reads at a glance.
      const bandBottom = y + hexRadius * BoardScene.#BAND_HEIGHT * 0.5;
      const under = this.add.graphics();
      under.lineStyle(Math.max(2.5, hexRadius * 0.06), fill, 1);
      under.lineBetween(-hexRadius * 0.6, bandBottom, hexRadius * 0.6, bandBottom);
      tileContainer.add(under);
      bg.fillStyle(fill, 1);
      bg.fillCircle(0, 0, r);
      bg.lineStyle(1, 0x1f1a14, 0.6);
      bg.strokeCircle(0, 0, r);
    } else {
      bg.lineStyle(1.5, 0x1f1a14, 0.85);
      bg.strokeCircle(0, 0, r);
    }
    const glyph = state === 'active' ? (role === 'boost' ? '▲' : '▼') : role === 'boost' ? '△' : '▽';
    const color = state === 'active' && role === 'suppress' ? '#ffffff' : TEXT.onFill;
    const arrow = this.add.text(0, role === 'boost' ? -r * 0.06 : r * 0.06, glyph, { fontFamily: FONT_HEADING, fontSize: `${Math.round(r * 1.25)}px`, fontStyle: '800', color }).setOrigin(0.5);
    const badge = this.add.container(-hexRadius * 0.38, y, [bg, arrow]);
    tileContainer.add(badge);
  }

  #buildPledgeBadge(tileContainer: Phaser.GameObjects.Container, hexRadius: number, rowY: number): void {
    const text = this.add.text(0, 0, '🔒', { fontSize: `${Math.max(7, hexRadius * 0.16)}px` }).setOrigin(0.5);
    const pad = Math.max(2, hexRadius * 0.07);
    const size = Math.max(text.width, text.height) + pad * 2;

    const bg = this.add.graphics();
    bg.fillStyle(COLOR.danger, 0.85);
    bg.fillCircle(0, 0, size / 2);

    const badge = this.add.container(-hexRadius * 0.42, rowY); // S7: bottom-left, mirroring the owner symbol
    badge.add([bg, text]);
    tileContainer.add(badge);
  }

  /**
   * S7: development level as small pips — MAX_DEVELOPMENT_LEVEL slots, filled up to the real level. Drawn only on
   * owned districts (an unowned district can't be developed), centred in the tile's bottom row.
   */
  /**
   * S17: development as a small skyline that GROWS — one tower per level, each taller than the last, in the owner's
   * colour, rising from the tile's bottom row (empty slots stay as faint footings). Each tower is its own Graphics
   * drawn upward from its base, so an upgrade can grow the new one from the ground (#animateTileUpgrade).
   */
  #buildDevelopmentPips(level: number, hexRadius: number, rowY: number, ownerColor: number = COLOR.text): Phaser.GameObjects.Container {
    const structure = this.add.container(0, 0);
    const w = Math.max(3, hexRadius * 0.09);
    const gap = w * 0.55;
    const unit = Math.max(3, hexRadius * 0.075);
    const baseY = rowY + unit * 0.9;
    const startX = -((MAX_DEVELOPMENT_LEVEL - 1) * (w + gap)) / 2;
    const towers: Phaser.GameObjects.Graphics[] = [];
    for (let i = 0; i < MAX_DEVELOPMENT_LEVEL; i++) {
      const tower = this.add.graphics({ x: startX + i * (w + gap), y: baseY });
      if (i < level) {
        const h = unit * (1.4 + i * 0.9);
        tower.fillStyle(ownerColor, 1);
        tower.fillRect(-w / 2, -h, w, h);
        tower.fillStyle(0xffffff, 0.55);
        tower.fillRect(-w / 2, -h, w, Math.max(1, h * 0.18));
      } else {
        tower.lineStyle(1, COLOR.textDim, 0.8);
        tower.lineBetween(-w / 2, 0, w / 2, 0);
      }
      towers.push(tower);
      structure.add(tower);
    }
    structure.setData('towers', towers);
    return structure;
  }

  // -------------------------------------------------------------------
  // Tokens (PART D/E)
  // -------------------------------------------------------------------

  #tileCenter(tileIndex: number): Point {
    return this.#layout.tiles[tileIndex] ?? { x: this.#layout.centerX, y: this.#layout.centerY };
  }

  /**
   * How far above a tile's centre a resting token sits, in hexRadii. B1.8: 0.78 → 0.98. S7: now TILE.tokenYOffset
   * (1.2), shared with computeBoardLayout's fit so a token resting on the top tile always stays on the canvas — at
   * 0.98 the token's seat badge sat directly on the district name.
   */
  static readonly #TOKEN_Y_OFFSET = TILE.tokenYOffset;
  /** S7: height of a district tile's category band, in hexRadii, measured down from the tile's top edge. */
  static readonly #BAND_HEIGHT = 0.26;
  /**
   * B1.8: bumped from 0.5 to 1.0 — every match starts with ALL players stacked on tile 0 (District Hub), so
   * this is not a rare edge case. A token's own diameter is `2 * TILE.tokenSizeRatio * hexRadius` (~0.94 ×
   * hexRadius) — the old 0.5 step put immediately-adjacent siblings closer together than their own diameter,
   * so two tokens on the same tile visibly overlapped (confirmed in a real screenshot). 1.0 clears that with margin.
   */
  static readonly #TOKEN_FAN_STEP = 1.0;

  #tokenWorldPos(token: BoardTokenRenderData): Point {
    const c = this.#tileCenter(token.tileIndex);
    const siblings = (this.#data?.tokens ?? []).filter((t) => t.tileIndex === token.tileIndex);
    const idx = Math.max(0, siblings.findIndex((t) => t.playerId === token.playerId));
    const fan = siblings.length > 1 ? (idx - (siblings.length - 1) / 2) * (this.#layout.hexRadius * BoardScene.#TOKEN_FAN_STEP) : 0;
    return { x: c.x + fan, y: c.y - this.#layout.hexRadius * BoardScene.#TOKEN_Y_OFFSET };
  }

  #tokenTransitPos(tileIndex: number): Point {
    const c = this.#tileCenter(tileIndex);
    return { x: c.x, y: c.y - this.#layout.hexRadius * BoardScene.#TOKEN_Y_OFFSET };
  }

  /**
   * Syncs token containers to the current data. `newRollArriving` (PART 12 / S3): this update carries a new
   * authoritative roll. Whether a detected position change animates now or is HELD until the dice presentation
   * (tumble → settle → DICE_SETTLE_HOLD_MS) finishes is decided by `#gate` (movementGate.ts); a held pawn stays
   * parked on its old tile and is released by `#releaseHeldMovement`, resolved against the latest data then.
   */
  #syncTokens(snap: boolean, newRollArriving = false): void {
    const data = this.#data;
    const known = new Set<string>();
    if (data) {
      for (const token of data.tokens) {
        known.add(token.playerId);
        let container = this.#tokenContainers.get(token.playerId);
        if (!container) {
          container = this.add.container(0, 0);
          const start = this.#tokenWorldPos(token);
          container.setPosition(start.x, start.y);
          this.#tokensLayer.add(container);
          this.#tokenContainers.set(token.playerId, container);
          this.#renderTokenVisual(container, token);
          continue;
        }

        this.#renderTokenVisual(container, token);

        const heldFrom = this.#gate.heldFrom(token.playerId);
        if (snap) {
          if (heldFrom !== undefined) {
            // Re-laid-out, but still held: stay parked on the old tile until the dice presentation releases it.
            const parked = this.#tokenTransitPos(heldFrom);
            container.setPosition(parked.x, parked.y);
          } else if (!this.#movingTokens.has(token.playerId)) {
            const pos = this.#tokenWorldPos(token);
            container.setPosition(pos.x, pos.y);
          }
          continue;
        }

        const prevToken = this.#hasReceivedFirstData ? this.#previousData?.tokens.find((t) => t.playerId === token.playerId) : undefined;
        const decision = this.#gate.observe(token.playerId, prevToken?.tileIndex, token.tileIndex, {
          isMoving: this.#movingTokens.has(token.playerId),
          newRollArriving,
        });
        if (decision.kind === 'animate') {
          this.#animatePlayerMovement(token.playerId, decision.from, decision.to);
        } else if (decision.kind === 'hold') {
          this.#ensureHoldWatchdog();
        } else if (!this.#movingTokens.has(token.playerId) && heldFrom === undefined) {
          const pos = this.#tokenWorldPos(token);
          container.setPosition(pos.x, pos.y);
        }
      }
    }
    for (const [id, container] of this.#tokenContainers) {
      if (!known.has(id)) {
        this.#indicatorTweens.get(id)?.stop();
        this.#indicatorTweens.delete(id);
        this.#idleTweens.get(id)?.stop();
        this.#idleTweens.delete(id);
        container.destroy();
        this.#tokenContainers.delete(id);
        this.#walkTweens.get(id)?.stop();
        this.#walkTweens.delete(id);
        this.#movingTokens.delete(id);
        this.#gate.forget(id);
      }
    }
  }

  /** S3: the latest authoritative tile for a player, read from the current data at the moment it is needed. */
  #latestTileOf = (playerId: string): number | undefined => this.#data?.tokens.find((t) => t.playerId === playerId)?.tileIndex;

  /** S3: applies held-movement resolutions — a step-by-step walk to the latest tile, or a snap straight there. */
  #applyResolutions(resolutions: readonly MovementResolution[]): void {
    for (const r of resolutions) {
      if (r.kind === 'animate') {
        if (!this.#movingTokens.has(r.playerId)) this.#animatePlayerMovement(r.playerId, r.from, r.to);
        continue;
      }
      this.#snapTokenToLatest(r.playerId);
    }
  }

  #snapTokenToLatest(playerId: string): void {
    const container = this.#tokenContainers.get(playerId);
    const latest = this.#data?.tokens.find((t) => t.playerId === playerId);
    if (!container || !latest) return;
    const pos = this.#tokenWorldPos(latest);
    container.setPosition(pos.x, pos.y);
  }

  /** S3: called DICE_SETTLE_HOLD_MS after the settle animation completed. A no-op if a newer settle or an interrupt superseded it. */
  #releaseHeldMovement(generation: number): void {
    const resolutions = this.#gate.release(generation, this.#latestTileOf);
    if (resolutions === null) return;
    this.#clearHoldWatchdog();
    this.#applyResolutions(resolutions);
    this.#walkAnchor = null; // only walks released by THIS hold start against its anchor
  }

  /**
   * S3: the dice presentation was interrupted (tab hidden, tumble timed out with no result, watchdog, data
   * cleared). Every held pawn snaps to its LATEST authoritative tile; nothing is left held or replayed later.
   * `snapMovingTokens` (tab hidden): mid-walk pawns are snapped too, since their tweens are frozen with the loop.
   */
  #interruptPresentation(snapMovingTokens: boolean): void {
    this.#stopTumble();
    this.#clearHoldWatchdog();
    const roll = this.#data?.lastDiceRoll;
    if (roll && roll.seq === this.#lastDiceSeq) {
      // Show the real result rather than whatever face the interrupted tumble stopped on.
      this.#dieValues = [roll.dice[0], roll.dice[1]];
      this.#drawDieFaces(this.#dieSize /* S26: the hub's own die size — never the raw layout (undefined before create(), and unclamped) */);
    }
    this.#applyResolutions(this.#gate.interrupt(this.#latestTileOf));
    if (!snapMovingTokens) return;
    for (const playerId of [...this.#movingTokens]) {
      const container = this.#tokenContainers.get(playerId);
      if (container) {
        this.tweens.killTweensOf(container);
        container.setScale(1);
      }
      this.#walkTweens.get(playerId)?.stop();
      this.#walkTweens.delete(playerId);
      this.#movingTokens.delete(playerId);
      this.#snapTokenToLatest(playerId);
    }
  }

  #handleHidden = (): void => {
    this.#skipMoments(); // S17: a hidden tab pauses timers — never leave a moment (or the network beat's hold) stuck
    if (this.#destroyed || !this.#tilesLayer) return;
    this.#interruptPresentation(true);
  };

  #ensureHoldWatchdog(): void {
    if (this.#holdWatchdog !== null) return;
    this.#holdWatchdog = setTimeout(() => {
      this.#holdWatchdog = null;
      if (this.#destroyed) return;
      if (this.#gate.hasHeld || this.#gate.inFlight) this.#interruptPresentation(false);
    }, HELD_MOVEMENT_WATCHDOG_MS);
  }

  #clearHoldWatchdog(): void {
    if (this.#holdWatchdog === null) return;
    clearTimeout(this.#holdWatchdog);
    this.#holdWatchdog = null;
  }

  /**
   * B2.1: token composition is now shadow → always-on subtle seat-color
   * identity ring → (if active) a stronger pulsing seat-colored ring → the
   * character itself (in its own sub-container, so the idle bob below can
   * target just that) → the existing seat-numbered badge, unchanged. The
   * B1.8 vertical-offset/fan-out fixes (`#tokenWorldPos`) are untouched —
   * this method only changes what's drawn INSIDE the token container, not
   * where that container is placed.
   */
  #renderTokenVisual(container: Phaser.GameObjects.Container, token: BoardTokenRenderData): void {
    this.#indicatorTweens.get(token.playerId)?.stop();
    this.#indicatorTweens.delete(token.playerId);
    this.#idleTweens.get(token.playerId)?.stop();
    this.#idleTweens.delete(token.playerId);
    container.removeAll(true);

    const size = Math.max(14, this.#layout.hexRadius * TILE.tokenSizeRatio);
    const color = SEAT_COLOR[token.seatColorIndex] ?? COLOR.text; // S25: fills (character accent, badge) — stable
    const line = SEAT_LINE[token.seatColorIndex] ?? color; // S25: strokes (identity and active rings) — per theme

    const shadow = this.add.graphics();
    shadow.fillStyle(0x0a1813, 0.3);
    shadow.fillEllipse(0, size * 0.7, size * 1.35, size * 0.5);
    container.add(shadow);

    // Always-on, subtle seat-color identity ring (Token Composition #2) — present regardless of whose turn it
    // is, so "which player" reads even before you check the badge/panel.
    const identityRing = this.add.graphics();
    identityRing.lineStyle(1.6, line, 0.4);
    identityRing.strokeCircle(0, 0, size * 1.05);
    container.add(identityRing);

    // S24: a constant light halo behind every pawn — an ivory disc with a white rim — so a dark pawn reads on the
    // green felt of a special tile as well as on an ivory card. No seat colour changes.
    const halo = this.add.graphics();
    halo.fillStyle(COLOR.halo, 0.88);
    halo.fillCircle(0, 0, size * 0.98);
    halo.lineStyle(1.5, 0xffffff, 0.95);
    halo.strokeCircle(0, 0, size * 0.98);
    container.add(halo);

    if (token.isActive) {
      // The same seat color, amplified — "stronger presence", not a separate universal color. The board's own
      // "whose turn" signal is this per-player intensification; the center HUD's mint accent remains the
      // separate "is it MY turn" signal and is untouched by this.
      const ring = this.add.graphics();
      ring.lineStyle(2.6, line, 0.92);
      ring.strokeCircle(0, 0, size * 1.24);
      container.add(ring);
      if (!this.#reducedMotion) {
        // B2.2 Phase 2: lengthened from B2.1's 850ms to a calmer "breathing" cadence (matches the center HUD's
        // own 1500ms turn-glow pulse) — a slow pulse rather than a rapid flash, with a touch more alpha/scale
        // range so it still reads as "stronger" without needing to move faster.
        const tween = this.tweens.add({ targets: ring, alpha: { from: 0.28, to: 1 }, scale: { from: 1, to: 1.3 }, duration: 1500, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
        this.#indicatorTweens.set(token.playerId, tween);
      }
    }

    // The character sits in its own small sub-container so the idle-bob tween below can move it a couple of
    // pixels without touching the shadow/rings/badge siblings.
    const charGroup = this.add.container(0, 0);
    const shape = this.add.graphics();
    shape.lineStyle(token.isSelf ? 2.6 : 1.6, 0x0a0f18, 0.9);
    this.#drawTokenShape(shape, token.visual, size, color);
    charGroup.add(shape);
    container.add(charGroup);

    // IDLE: a very small, slow vertical bob — skipped for a token currently mid-hop (its container's own x/y are
    // already being tweened by #animatePlayerMovement) and under prefers-reduced-motion.
    if (!this.#reducedMotion && !this.#movingTokens.has(token.playerId)) {
      const tween = this.tweens.add({
        targets: charGroup,
        y: { from: -size * 0.05, to: size * 0.05 },
        duration: 1900 + token.seatColorIndex * 220, // slightly de-synced per seat so same-tile characters don't bob in lockstep
        yoyo: true,
        repeat: -1,
        ease: 'Sine.easeInOut',
      });
      this.#idleTweens.set(token.playerId, tween);
    }

    const badgeY = size * 1.4;
    const badge = this.add.graphics();
    badge.fillStyle(color, 1);
    badge.lineStyle(1, 0xffffff, 0.85);
    badge.fillCircle(0, badgeY, size * 0.44);
    badge.strokeCircle(0, badgeY, size * 0.44);
    // B1.8: the seat number, not the display name's first letter — real screenshots showed two default-named
    // players ("Player-123", "Player-543", the app's own auto-generated names) both rendering "P", making the
    // badge useless for telling them apart. Seat number is always distinct and always available.
    const initial = this.add.text(0, badgeY, String(token.seatColorIndex + 1), { fontFamily: FONT_MONO, fontSize: `${Math.max(8, size * 0.5)}px`, fontStyle: 'bold', color: TEXT.onSeat }).setOrigin(0.5);
    container.add([badge, initial]);
  }

  /**
   * Draws the token's current visual. `'geometry'` (the original B1
   * shapes) is kept as a variant — never constructed by boardData.ts
   * anymore, but it's exactly the extension point this union was built
   * for, so removing it would just make a future variant harder to add
   * the same way. `'character'` (B2.1) is what every real token uses today.
   */
  #drawTokenShape(g: Phaser.GameObjects.Graphics, visual: TokenVisual, size: number, seatColor: number): void {
    switch (visual.kind) {
      case 'geometry':
        g.fillStyle(seatColor, 1);
        switch (visual.shape) {
          case 'diamond': {
            const pts = toVectors([{ x: 0, y: -size }, { x: size, y: 0 }, { x: 0, y: size }, { x: -size, y: 0 }]);
            g.fillPoints(pts, true);
            g.strokePoints(pts, true, true);
            break;
          }
          case 'triangle':
            g.fillTriangle(0, -size, size * 0.9, size * 0.62, -size * 0.9, size * 0.62);
            g.strokeTriangle(0, -size, size * 0.9, size * 0.62, -size * 0.9, size * 0.62);
            break;
          case 'circle':
            g.fillCircle(0, 0, size * 0.8);
            g.strokeCircle(0, 0, size * 0.8);
            break;
          case 'square':
            g.fillRect(-size * 0.74, -size * 0.74, size * 1.48, size * 1.48);
            g.strokeRect(-size * 0.74, -size * 0.74, size * 1.48, size * 1.48);
            break;
        }
        break;
      case 'character':
        this.#drawCharacter(g, CHARACTER_DEFS[visual.characterId], size, seatColor);
        break;
    }
  }

  /**
   * B2.1: the one generic interpreter for every character definition
   * (characters.ts) — walks its `parts` back-to-front, resolving each
   * part's fill color by role (`'body'`/`'shade'` are the character's own
   * fixed tones, `'head'` is the shared neutral visor tone, `'accent'` is
   * the ONE seat-colored role). This is what keeps character identity and
   * seat identity as separate concepts without scattering seat-specific
   * conditionals through the rest of BoardScene.
   */
  #drawCharacter(g: Phaser.GameObjects.Graphics, def: CharacterDef, size: number, seatColor: number): void {
    for (const part of def.parts) {
      const color = part.role === 'body' ? def.bodyColor : part.role === 'shade' ? def.shadeColor : part.role === 'head' ? HEAD_COLOR : seatColor;
      g.fillStyle(color, 1);
      switch (part.kind) {
        case 'polygon': {
          const pts = toVectors(part.points.map(([x, y]) => ({ x: x * size, y: y * size })));
          g.fillPoints(pts, true);
          g.strokePoints(pts, true, true);
          break;
        }
        case 'circle':
          g.fillCircle(part.cx * size, part.cy * size, part.r * size);
          g.strokeCircle(part.cx * size, part.cy * size, part.r * size);
          break;
        case 'rect': {
          const x = part.x * size;
          const y = part.y * size;
          const w = part.w * size;
          const h = part.h * size;
          if (part.radius) {
            g.fillRoundedRect(x, y, w, h, part.radius * size);
            g.strokeRoundedRect(x, y, w, h, part.radius * size);
          } else {
            g.fillRect(x, y, w, h);
            g.strokeRect(x, y, w, h);
          }
          break;
        }
      }
    }
  }

  /** Tile-by-tile movement along the real ring path (PART K, retimed B1.6 PART 13) — presentation only; the destination always comes from real state, never computed here. */
  #animatePlayerMovement(playerId: string, from: number, to: number): void {
    const container = this.#tokenContainers.get(playerId);
    if (!container) return;
    const path = ringPath(from, to);
    if (path.length <= 1) return;

    if (this.#reducedMotion) {
      const latest = this.#data?.tokens.find((t) => t.playerId === playerId);
      if (latest) {
        const pos = this.#tokenWorldPos(latest);
        container.setPosition(pos.x, pos.y);
      }
      return;
    }

    const seatColor = SEAT_LINE[this.#data?.tokens.find((t) => t.playerId === playerId)?.seatColorIndex ?? -1] ?? COLOR.accent;
    this.#movingTokens.add(playerId);
    // S3: ~MOVE_STEP_MS (120ms) per traversed tile, capped so a rare very-long move never drags on.
    const perTileMs = MOVE_STEP_MS;
    const maxTotalMs = 2200;
    const hops = path.length - 1;
    const stepMs = Math.max(90, Math.min(perTileMs, maxTotalMs / hops));
    // S17a: the anticipation squash (B2.2 Phase 7: 110 ms out, 110 ms back) and every hop are ONE tween driven by
    // elapsed time — it used to be a chain of per-hop tweens, each starting on the frame after the last finished,
    // which lost up to a frame per hop (a 7-tile walk ran ~550 ms long at 19 fps). If this walk was released by a
    // dice hold, it starts against the hold's wall-clock anchor, so a late frame there is absorbed too.
    const plan = { hops, stepMs, squashMs: WALK_SQUASH_MS * 2 };
    const totalMs = walkTotalMs(plan);
    const anchor = this.#walkAnchor;
    const lateBy = anchor !== null ? performance.now() - anchor : 0;
    const startMs = lateBy > 0 && lateBy < totalMs / 2 ? lateBy : 0;
    const from0 = { x: container.x, y: container.y };
    const transit = path.map((tileIndex, k) => (k === 0 ? from0 : this.#tokenTransitPos(tileIndex)));
    let hopsDone = 0;
    const onHopDone = (hop: number): void => {
      const isFinalHop = hop === hops;
      const targetTile = path[hop]!;
      this.#audio.playStep(hop === 1 ? 'first' : isFinalHop ? 'final' : 'middle');
      if (!isFinalHop || this.#reducedMotion) return;
      this.tweens.add({ targets: container, scale: { from: 1.18, to: 1 }, duration: 220, ease: 'Back.easeOut' });
      // B2.2 Phase 7: a small seat-colored ripple, behind the character, quick fade — confirms "you arrived" without a persistent effect.
      this.#animateLandingRipple(container, seatColor);
      // B2.2 Phase 8: if this is the local player's own token landing on a genuinely unowned property, give the tile itself a brief "you can act here" emphasis.
      const token = this.#data?.tokens.find((t) => t.playerId === playerId);
      const landedTile = this.#data?.tiles.find((t) => t.tileIndex === targetTile);
      if (token?.isSelf && landedTile) {
        if (isPurchaseEligible(landedTile)) this.#animateLandingEmphasis(landedTile);
        // B2.5 §11/12: landing on a special tile is "something happened here" — see #animateSpecialTileEmphasis.
        else if (landedTile.kind === 'special') this.#animateSpecialTileEmphasis(landedTile);
      }
    };
    const apply = (t: number): void => {
      const pose = walkPose(plan, t); // S17a: a pure function of elapsed time (walkTimeline.ts)
      if (t < plan.squashMs) {
        // B2.2 Phase 7: a brief anticipation squash right before the hop sequence begins.
        container.setScale(1 + 0.12 * pose.squash, 1 - 0.14 * pose.squash);
        return;
      }
      container.setScale(1);
      while (hopsDone < pose.hopsDone) onHopDone(++hopsDone);
      const a = transit[pose.hop]!;
      const b = transit[pose.hop + 1]!;
      container.setPosition(a.x + (b.x - a.x) * pose.eased, a.y + (b.y - a.y) * pose.eased);
    };
    const finish = (): void => {
      this.#walkTweens.delete(playerId);
      apply(totalMs);
      while (hopsDone < hops) onHopDone(++hopsDone);
      this.#movingTokens.delete(playerId);
      // Reconcile with whatever the LATEST authoritative position is — another update may have
      // arrived mid-animation; never leave the token stuck at a stale intermediate tile.
      const latest = this.#data?.tokens.find((t) => t.playerId === playerId);
      if (latest && latest.tileIndex !== to && this.#gate.inFlight) {
        // S3: the newer position belongs to a roll whose dice are still presenting — park here and let the
        // gate release it (resolved against the latest data again at that point).
        this.#gate.holdAt(playerId, to);
        this.#ensureHoldWatchdog();
      } else if (latest && latest.tileIndex !== to) {
        this.#animatePlayerMovement(playerId, to, latest.tileIndex);
      } else if (latest) {
        const pos = this.#tokenWorldPos(latest);
        this.tweens.add({ targets: container, x: pos.x, y: pos.y, duration: 90, ease: 'Sine.easeOut' });
      }
    };
    apply(startMs);
    this.#walkTweens.get(playerId)?.stop();
    this.#walkTweens.set(
      playerId,
      this.tweens.addCounter({ from: startMs, to: totalMs, duration: totalMs - startMs, ease: 'Linear', onUpdate: (tween) => apply(tween.getValue() ?? totalMs), onComplete: finish }),
    );
  }

  /** B2.2 Phase 7: a small seat-colored ripple centered on a just-landed token — inserted as the container's FIRST child (`addAt(..., 0)`) so it always renders behind the character/rings/badge, never in front. Low alpha, quick fade, no persistent effect. */
  #animateLandingRipple(container: Phaser.GameObjects.Container, color: number): void {
    const size = Math.max(14, this.#layout.hexRadius * TILE.tokenSizeRatio);
    const ripple = this.add.graphics();
    ripple.lineStyle(2, color, 0.55);
    ripple.strokeCircle(0, 0, size * 0.6);
    container.addAt(ripple, 0);
    this.tweens.add({ targets: ripple, scale: { from: 1, to: 2.2 }, alpha: { from: 0.55, to: 0 }, duration: 450, ease: 'Sine.easeOut', onComplete: () => ripple.destroy() });
  }

  /**
   * B2.2 Phase 8: "I landed here, this is available" — a brief tile-local emphasis fired ONLY when the LOCAL
   * player's own token lands on a genuinely unowned property (checked by the caller via the shared, pure
   * `isPurchaseEligible`). Distinct from `#animateTilePurchase` (B1.6), which fires on an OWNERSHIP CHANGE — this
   * fires on LANDING, before any buy/decline decision has been made. Mint-colored (the board's existing
   * "actionable" language), never a new color introduced for this alone.
   */
  #animateLandingEmphasis(tile: BoardTileRenderData): void {
    const pos = this.#tileCenter(tile.tileIndex);
    const tileContainer = this.#tileContainers.get(tile.tileIndex);
    if (tileContainer && !this.#reducedMotion) {
      this.tweens.add({ targets: tileContainer, scale: { from: 1, to: 1.05 }, duration: 160, yoyo: true, ease: 'Sine.easeOut' });
    }
    const glow = this.add.graphics();
    glow.lineStyle(2.5, COLOR.accent, 0.85);
    glow.strokePoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius, TILE.cornerRadiusRatio)), true, true);
    this.#effectsLayer.add(glow);
    if (this.#reducedMotion) {
      glow.destroy();
      return;
    }
    this.#momentTween({ targets: glow, scale: { from: 1, to: 1.12 }, alpha: { from: 0.85, to: 0 }, duration: 600, ease: 'Sine.easeOut', onComplete: () => glow.destroy() }); // S17: ≤ 600 ms, skippable
  }

  /**
   * B2.5 §11/12: "you landed on something special" — fired only for the LOCAL player's own token landing on a
   * special tile (District Hub / Audit / Windfall / Exchange / Pulse Relay). Deliberately the same mint "notable"
   * language as `#animateLandingEmphasis` (no new color introduced), but scaled up slightly — bigger tile pop,
   * thicker/brighter ring, longer expand — so it reads as one step stronger in the landing→purchase→special
   * hierarchy without inventing a new visual vocabulary.
   */
  #animateSpecialTileEmphasis(tile: BoardTileRenderData): void {
    const pos = this.#tileCenter(tile.tileIndex);
    const tileContainer = this.#tileContainers.get(tile.tileIndex);
    if (tileContainer && !this.#reducedMotion) {
      this.tweens.add({ targets: tileContainer, scale: { from: 1, to: 1.08 }, duration: 200, yoyo: true, ease: 'Sine.easeOut' });
    }
    const glow = this.add.graphics();
    glow.lineStyle(3, COLOR.accent, 0.9);
    glow.strokePoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius + 1, TILE.cornerRadiusRatio)), true, true);
    this.#effectsLayer.add(glow);
    if (this.#reducedMotion) {
      glow.destroy();
      return;
    }
    this.#momentTween({ targets: glow, scale: { from: 1, to: 1.22 }, alpha: { from: 0.9, to: 0 }, duration: 600, ease: 'Sine.easeOut', onComplete: () => glow.destroy() }); // S17: ≤ 600 ms, skippable
  }

  // -------------------------------------------------------------------
  // Center command HUD (PART I) + two-dice rolling (PART J), redesigned
  // as a compact "glass" console for B1.6 (PART 18).
  // -------------------------------------------------------------------

  #buildCenterHud(): void {
    this.#centerShadow = this.add.graphics();
    this.#centerLayer.add(this.#centerShadow);
    this.#turnGlow = this.add.graphics();
    this.#centerLayer.add(this.#turnGlow);
    this.#centerBg = this.add.graphics();
    this.#centerLayer.add(this.#centerBg);
    // B2.2 Phase 3: a permanent, very subtle local-seat-color edge — "this is your view of the board", always
    // present regardless of whose turn it is, layered on top of #centerBg's own border. Drawn/colored in
    // #positionCenterHud once the local player's seat is known; a plain Graphics with nothing drawn yet is harmless.
    this.#centerEdge = this.add.graphics();
    this.#centerLayer.add(this.#centerEdge);

    // S24: the hub no longer repeats the top bar (round, timer, turn status) — no brand line, no round dots. The dice
    // are its subject, with at most one short status line above them.
    this.#centerStatus = this.add.text(0, 0, '', { fontFamily: FONT_HEADING, fontSize: '15px', fontStyle: '800', color: TEXT.accentInk, align: 'center' }).setOrigin(0.5);
    this.#centerLayer.add(this.#centerStatus);

    this.#dieContainers = [this.add.container(0, 0), this.add.container(0, 0)];
    this.#diePips = [this.add.graphics(), this.add.graphics()];
    for (let i = 0; i < 2; i++) {
      const dieBg = this.add.graphics();
      const dieShadow = this.add.graphics();
      this.#dieContainers[i]!.add(dieShadow);
      this.#dieContainers[i]!.add(dieBg);
      this.#dieContainers[i]!.add(this.#diePips[i]!);
      this.#centerLayer.add(this.#dieContainers[i]!);
    }
    this.#drawDieFaces(46);

    // S1 roll-control consolidation: the centre panel deliberately has NO roll button. The right ActionPanel's
    // Roll Dice button (App.tsx) is the only roll control; this panel only presents the dice, which still tumble
    // via `beginRollPresentation()` whenever that single control dispatches a real roll.
  }

  #positionCenterHud(): void {
    const { centerX, centerY, ringRadius } = this.#layout;
    const panelRadius = Math.max(90, Math.min(ringRadius * 0.58, 170));

    // S23a: the centre hub is a raised circular stage — the place the dice land. An ivory disc in the frame's green,
    // lifted off the felt by a soft drop shadow, with a lighter inner rim. S24: the dice are centred on it; the one
    // status line sits above them.
    const stageR = panelRadius * 0.9;
    const stageY = centerY;
    this.#centerShadow.clear();
    this.#centerShadow.fillStyle(0x0a1813, 0.35);
    this.#centerShadow.fillCircle(centerX + stageR * 0.02, stageY + stageR * 0.06, stageR * 1.01);

    this.#centerBg.clear();
    this.#centerBg.fillStyle(COLOR.forestDeep, 1);
    this.#centerBg.fillCircle(centerX, stageY, stageR);
    this.#centerBg.fillStyle(COLOR.panel, 1);
    this.#centerBg.fillCircle(centerX, stageY, stageR * 0.94);
    this.#centerBg.lineStyle(1.5, COLOR.border, 0.9);
    this.#centerBg.strokeCircle(centerX, stageY, stageR * 0.88);

    // B2.2 Phase 3: a permanent, whisper-subtle local-seat-color edge — "this is your view" — just inside the rim.
    this.#centerEdge.clear();
    const mySeatColor = this.#data?.tokens.find((t) => t.isSelf)?.seatColorIndex;
    if (mySeatColor !== undefined) {
      this.#centerEdge.lineStyle(2, SEAT_LINE[mySeatColor] ?? COLOR.accent, 0.35);
      this.#centerEdge.strokeCircle(centerX, stageY, stageR * 0.94);
    }

    // The settle pops a die to 1.25× — the status line clears even that.
    this.#dieSize = Math.max(42, panelRadius * 0.42);
    const diceY = centerY + panelRadius * 0.06;
    this.#drawDieFaces(this.#dieSize);
    this.#dieContainers?.[0]?.setPosition(centerX - this.#dieSize * 0.8, diceY);
    this.#dieContainers?.[1]?.setPosition(centerX + this.#dieSize * 0.8, diceY);
    const statusY = diceY - this.#dieSize * 0.65 - 16;
    this.#centerStatus.setPosition(centerX, statusY);
    this.#turnGlow.setPosition(centerX, statusY);
  }

  /** Rounded-square 2.5D die: base fill, a lighter inset "bevel" highlight, a darker inset bottom edge for shadow, then crisp pips. */
  #drawDieFaces(size: number): void {
    if (!this.#dieContainers || !this.#diePips) return;
    for (let i = 0; i < 2; i++) {
      const shadow = this.#dieContainers[i]!.list[0] as Phaser.GameObjects.Graphics;
      const bg = this.#dieContainers[i]!.list[1] as Phaser.GameObjects.Graphics;
      shadow.clear();
      shadow.fillStyle(0x0a1813, 0.28);
      shadow.fillRoundedRect(-size / 2, -size / 2 + size * 0.06, size, size, size * 0.2);

      bg.clear();
      bg.fillStyle(COLOR.dice, 1);
      bg.fillRoundedRect(-size / 2, -size / 2, size, size, size * 0.2);
      // Bevel: a lighter inset panel near the top, a darker inset strip near the bottom.
      bg.fillStyle(0xffffff, 0.5);
      bg.fillRoundedRect(-size * 0.42, -size * 0.42, size * 0.84, size * 0.4, size * 0.14);
      bg.fillStyle(0x6b5a3e, 0.08);
      bg.fillRoundedRect(-size * 0.42, size * 0.06, size * 0.84, size * 0.34, size * 0.12);
      bg.lineStyle(1.5, COLOR.border, 1);
      bg.strokeRoundedRect(-size / 2, -size / 2, size, size, size * 0.2);
      this.#drawPips(this.#diePips[i]!, this.#dieValues[i]!, size);
    }
  }

  #drawPips(g: Phaser.GameObjects.Graphics, value: number, size: number): void {
    g.clear();
    const r = size * 0.1;
    const offset = size * 0.27;
    for (const [dx, dy] of PIP_LAYOUT[value] ?? PIP_LAYOUT[1]!) {
      g.fillStyle(0x000000, 0.12);
      g.fillCircle(dx * offset, dy * offset + size * 0.02, r);
      g.fillStyle(COLOR.pip, 1);
      g.fillCircle(dx * offset, dy * offset, r);
    }
  }

  #updateCenterHud(): void {
    const data = this.#data;
    const matchComplete = isMatchComplete(data?.gamePhase ?? null);
    // B2.5 §14: the strongest state this HUD communicates — supersedes the normal YOUR TURN/WAITING language the
    // instant the engine's own phase actually reaches 'ended'. The detailed ranked result lives in the React side
    // panel (MatchResultPanel, App.tsx) — this line just states plainly that the match is over.
    // B2.2 Phase 3/11/12: "WAITING FOR X" — the exact language the right-side ActionPanel now uses too (App.tsx),
    // so both surfaces describe an opponent's turn identically instead of two different phrasings.
    // S24: one short status line, only when something needs saying at the dice. Whose turn it is, the round and the
    // timer are the top bar's and the action panel's — the hub no longer repeats them.
    const status = matchComplete ? 'Match complete' : data?.rollCommand ? 'Your roll' : '';
    this.#centerStatus.setText(status);

    // B2.2 Phase 3: the glow's color signals WHO is acting — mint when it's the local player, the active
    // player's own seat color (quieter) otherwise — the same "seat color as accent, mint stays the primary
    // language" split the token rings already use.
    // S24: the glow sits behind the status line, so it shows only when that line does (the viewer's roll).
    this.#setTurnGlow(status !== '' && !matchComplete, null);
  }

  /**
   * B2.2 Phase 4: the real, server-authoritative turn/auction countdown (App.tsx's existing `useRemainingSeconds`
   * — same ClientSession.remainingMs() value TopBar already ticks), surfaced here too. A dedicated, narrow update
   * path — see BoardHandle.setRemainingSeconds's own doc comment for why this never goes through setBoardData.
   */
  setRemainingSeconds(seconds: number | null): void {
    this.#remainingSeconds = seconds; // S24: kept for the BoardHandle contract; the hub no longer draws a countdown
  }

  /** A subtle animated glow behind the turn text (PART 17, extended B2.2 Phase 3) — color/size communicate who's acting; started/stopped only on an actual change, never a distracting always-on animation. */
  #setTurnGlow(isMyTurn: boolean, activeSeatColorIndex: number | null): void {
    const active = isMyTurn || activeSeatColorIndex !== null;
    const color = isMyTurn ? COLOR.accent : activeSeatColorIndex !== null ? (SEAT_LINE[activeSeatColorIndex] ?? COLOR.accent) : COLOR.accent;
    const signature = `${active}:${color}`;
    if (signature === this.#turnGlowSignature) return;
    this.#turnGlowSignature = signature;
    this.#turnGlowTween?.stop();
    this.#turnGlowTween = null;
    this.#turnGlow.clear();
    if (!active) return;
    // Mine reads stronger (bigger, brighter); an opponent's turn stays quieter — hierarchy, not noise.
    const alpha = isMyTurn ? 0.12 : 0.07;
    const width = isMyTurn ? 130 : 110;
    this.#turnGlow.fillStyle(color, alpha);
    this.#turnGlow.fillEllipse(0, 0, width, 34);
    if (this.#reducedMotion) return;
    // A slow breathing pulse (Phase 2/3) rather than a rapid flash — lengthened from B2.1's 850ms token-ring pulse for a calmer feel.
    this.#turnGlowTween = this.tweens.add({ targets: this.#turnGlow, alpha: { from: alpha * 0.6, to: alpha * 1.7 }, duration: 1500, yoyo: true, repeat: -1, ease: 'Sine.easeInOut' });
  }

  // -------------------------------------------------------------------
  // Dice roll animation (PART J): tumble immediately on click, settle once
  // the real result (lastDiceRoll, keyed by its event `seq`) arrives, then
  // (B1.6 PART 12) a short pause before any queued movement starts.
  // -------------------------------------------------------------------

  /**
   * F1 roll-sequencing fix: the one, authoritative way to start the pre-result tumble presentation — called by
   * BoardHost.tsx exactly once per genuinely new roll dispatch (S1: the ActionPanel's Roll Dice button is now the
   * only roll control; it resolves to App.tsx's single `handleRollRequest`/`evaluateRollDispatch` gate; this method is invoked only when
   * that gate reports a real, new dispatch, never on every click). Previously the center button's own pointerdown
   * handler called `#startTumble()` directly, so the side-panel button — which fires the identical real ADVANCE
   * command through the same shared handler — never triggered any dice presentation at all, and a user clicking
   * the center button shortly after the side button could start a tumble for a roll whose result had already
   * arrived (and already been consumed by `#syncDice`'s own once-per-seq guard), leaving it to spin uselessly
   * until `#startTumble`'s own 3-second safety stop — i.e. movement from the real roll completing while the center
   * dice still appeared to be "resolving" a roll that was, in fact, already over. Routing the trigger through the
   * same single dispatch gate both controls already share removes that possibility: there is now exactly one
   * decision of "did a new roll just get requested," and both the real command and the presentation it drives are
   * downstream of it. `#startTumble()` remains internally idempotent (`if (this.#tumbling) return;`), so calling
   * this more than once for the same in-flight roll is always a safe no-op.
   */
  beginRollPresentation(): void {
    // S1: with the centre button gone, this is the board's remaining roll-time hook into a player's own click on
    // the ActionPanel's Roll Dice button — unlock audio here so the dice-settle sound still plays (idempotent).
    this.#audio.unlock();
    this.#gate.beginTumble();
    this.#startTumble();
  }

  #startTumble(): void {
    if (this.#tumbling) return;
    this.#tumbling = true;
    // S4: the minimum tumble is measured from here (the click). No spin under reduced motion, so nothing to extend.
    this.#tumbleStartedAt = this.#reducedMotion ? null : performance.now();
    if (!this.#reducedMotion) {
      // settle() below still applies the real values without the spin under reduced motion
      const size = this.#dieSize /* S26: the hub's own die size — never the raw layout (undefined before create(), and unclamped) */;
      this.#tumbleTimer = setInterval(() => {
        this.#dieValues = [1 + Math.floor(Math.random() * 6), 1 + Math.floor(Math.random() * 6)];
        this.#drawDieFaces(size);
      }, 80);
    }
    // Safety stop in case no real result ever arrives (e.g. the command was actually rejected). S3: if a pawn's
    // movement was held behind this tumble, the gate snaps it to the authoritative tile rather than holding forever.
    this.#tumbleSafetyTimer = setTimeout(() => {
      this.#tumbleSafetyTimer = null;
      if (this.#destroyed) return;
      this.#stopTumble();
      const resolutions = this.#gate.tumbleTimedOut(this.#latestTileOf);
      if (resolutions) {
        this.#clearHoldWatchdog();
        this.#applyResolutions(resolutions);
      }
    }, 3000);
  }

  #stopTumble(): void {
    if (this.#tumbleTimer) {
      clearInterval(this.#tumbleTimer);
      this.#tumbleTimer = null;
    }
    if (this.#tumbleSafetyTimer) {
      clearTimeout(this.#tumbleSafetyTimer);
      this.#tumbleSafetyTimer = null;
    }
    if (this.#deferredSettleTimer) {
      clearTimeout(this.#deferredSettleTimer);
      this.#deferredSettleTimer = null;
    }
    this.#tumbleStartedAt = null;
    this.#tumbling = false;
  }

  #syncDice(): void {
    const roll = this.#data?.lastDiceRoll ?? null;
    if (!this.#hasReceivedFirstData) {
      this.#lastDiceSeq = roll?.seq ?? null; // don't animate a roll that happened before this client connected
      this.#dieValues = roll ? [...roll.dice] as [number, number] : [1, 1];
      this.#drawDieFaces(this.#dieSize /* S26: the hub's own die size — never the raw layout (undefined before create(), and unclamped) */);
      return;
    }
    if (roll && roll.seq !== this.#lastDiceSeq) {
      this.#lastDiceSeq = roll.seq;
      // S4: a held result is already waiting for the minimum tumble; it reads the latest roll when it fires.
      if (this.#deferredSettleTimer !== null) return;
      const plan = planSettle(this.#tumbling ? this.#tumbleStartedAt : null, performance.now());
      if (plan.kind === 'now') {
        this.#settleDice(roll.dice);
        return;
      }
      // The result arrived before MIN_TUMBLE_MS: keep tumbling, then settle on the authoritative value. Any held
      // pawn movement stays held (the gate is still 'tumbling'); hidden tab / teardown cancel this via #stopTumble.
      this.#deferredSettleTimer = setTimeout(() => {
        this.#deferredSettleTimer = null;
        if (this.#destroyed) return;
        this.#settleDice(authoritativeSettleDice(this.#data?.lastDiceRoll ?? null, roll));
      }, plan.delayMs);
    }
  }

  animateDiceRoll(dice: readonly [number, number]): void {
    this.#settleDice(dice);
  }

  #settleDice(dice: readonly [number, number]): void {
    this.#stopTumble();
    const generation = this.#gate.beginSettle();
    let settleCompleteHooked = false;
    this.#dieValues = [dice[0], dice[1]];
    const size = this.#dieSize; // S24: exactly the laid-out size (it used to be recomputed without the hub's clamp)
    this.#drawDieFaces(size);
    this.#audio.playDiceSettle();
    if (!this.#reducedMotion && this.#dieContainers) {
      for (const die of this.#dieContainers) {
        // B2.2 Phase 6: the existing scale bounce, plus a tiny rotation wobble and a brief soft glow behind the
        // die — a short, satisfying settle moment, not a casino-style flourish. Rotation is reset to 0 first in
        // case a previous settle's wobble somehow hadn't fully returned (defensive; normally it always does).
        die.setRotation(0);
        this.tweens.add({ targets: die, scale: { from: 1.25, to: 1 }, duration: 220, ease: 'Back.easeOut' });
        // S3: the settle's longest motion (the 260ms wobble) is the dice-settle completion signal.
        const onComplete = settleCompleteHooked ? (): void => {} : (): void => this.#onDiceSettled(generation);
        // S17a: the walk this settle releases is due at settle start + wobble + hold, on the wall clock.
        if (!settleCompleteHooked) this.#walkAnchor = performance.now() + DICE_SETTLE_WOBBLE_MS + DICE_SETTLE_HOLD_MS;
        settleCompleteHooked = true;
        this.tweens.add({ targets: die, rotation: { from: Phaser.Math.DegToRad(-6), to: 0 }, duration: 260, ease: 'Sine.easeOut', onComplete });

        const glow = this.add.graphics();
        glow.fillStyle(COLOR.accent, 0.35);
        glow.fillRoundedRect(-size / 2, -size / 2, size, size, size * 0.2);
        glow.setPosition(die.x, die.y);
        this.#centerLayer.add(glow);
        this.tweens.add({ targets: glow, alpha: { from: 0.35, to: 0 }, scale: { from: 1, to: 1.35 }, duration: 380, ease: 'Sine.easeOut', onComplete: () => glow.destroy() });
      }
    }
    // Reduced motion (or no dice yet): there is no settle animation, so the settle is complete right away.
    if (!settleCompleteHooked) this.#onDiceSettled(generation);
  }

  /**
   * S3: dice-settle completion callback. Holds for DICE_SETTLE_HOLD_MS so the player can read the number, then
   * releases any held pawn movement. Stale callbacks (a newer settle or an interrupt since) are ignored by the gate.
   */
  #onDiceSettled(generation: number): void {
    if (this.#destroyed || !this.#gate.settleComplete(generation)) return;
    this.time.delayedCall(DICE_SETTLE_HOLD_MS, () => this.#releaseHeldMovement(generation));
  }

  // -------------------------------------------------------------------
  // Purchase / upgrade feedback (PART L, extended B1.6 PART 9)
  // -------------------------------------------------------------------

  #detectOwnershipChanges(): void {
    const prev = this.#previousData;
    const data = this.#data;
    if (!prev || !data) return;
    for (const tile of data.tiles) {
      const prevTile = prev.tiles.find((t) => t.tileIndex === tile.tileIndex);
      if (!prevTile) continue;
      // B2.4: the pure, tested isAcquisitionTransition (boardData.ts) — the one definition of "this is a real
      // acquisition", so BoardScene never re-derives its own copy of this condition.
      if (isAcquisitionTransition(prevTile, tile)) {
        this.#animateTilePurchase(tile);
      } else if (tile.ownerId && tile.developmentLevel > prevTile.developmentLevel) {
        this.#animateTileUpgrade(tile);
      }
    }
  }

  animateTilePurchase(tile: BoardTileRenderData): void {
    this.#animateTilePurchase(tile);
  }

  #animateTilePurchase(tile: BoardTileRenderData): void {
    const pos = this.#tileCenter(tile.tileIndex);
    const categoryColor = tile.network ? CATEGORY_COLOR[tile.network] : COLOR.accent;
    // B2.4 §12: the real BUYER's own seat color — the tile was already redrawn in it (#redrawTiles runs before
    // #detectOwnershipChanges). S17: it now takes that colour DECISIVELY — a full owner-colour flood that settles into
    // the (stronger, S17) owner tint the tile then holds.
    const ownerColor = this.#ownerColorFor(tile);
    this.#audio.playPurchase();

    const label = tile.ownerName ? `${tile.ownerName.toUpperCase()} BOUGHT ${tile.name.toUpperCase()}` : `SOLD: ${tile.name.toUpperCase()}`;
    if (this.#reducedMotion) return; // no motion: the redrawn tile already shows the new owner's colour and ring

    const flood = this.add.graphics();
    flood.fillStyle(ownerColor, 1);
    flood.fillPoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius, TILE.cornerRadiusRatio)), true);
    this.#effectsLayer.add(flood);
    this.#momentTween({ targets: flood, alpha: { from: 0.65, to: 0 }, duration: 500, ease: 'Quad.easeIn', onComplete: () => flood.destroy() });

    // PART 9: the tile itself pops — 1.00 -> 1.08 -> 1.00.
    const tileContainer = this.#tileContainers.get(tile.tileIndex);
    if (tileContainer) this.#momentTween({ targets: tileContainer, scale: { from: 1, to: 1.08 }, duration: 160, yoyo: true, ease: 'Sine.easeOut', onComplete: () => tileContainer.setScale(1) });

    // B2.4 §12: the owner ring expanding from the tile's edge (WHO), and the category ripple (WHAT). S17: ≤ 600 ms.
    const ownerRing = this.add.graphics();
    ownerRing.lineStyle(3, ownerColor, 0.95);
    ownerRing.strokePoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius + 2, TILE.cornerRadiusRatio)), true, true);
    this.#effectsLayer.add(ownerRing);
    this.#momentTween({ targets: ownerRing, scale: { from: 1, to: 1.35 }, alpha: { from: 0.95, to: 0 }, duration: 420, ease: 'Sine.easeOut', onComplete: () => ownerRing.destroy() });

    const ripple = this.add.graphics();
    ripple.lineStyle(2, categoryColor, 0.9);
    ripple.strokePoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius, TILE.cornerRadiusRatio)), true, true);
    this.#effectsLayer.add(ripple);
    this.#momentTween({ targets: ripple, scale: { from: 1, to: 1.7 }, alpha: { from: 0.9, to: 0 }, duration: 600, ease: 'Sine.easeOut', onComplete: () => ripple.destroy() });

    // Small rounded-pill notification, spatially attached to the purchased tile (S6: the engine name).
    const note = this.#pill(label, categoryColor, pos.x, pos.y - this.#layout.hexRadius * 1.55);
    this.#momentTween({ targets: note, alpha: { from: 0, to: 1 }, y: pos.y - this.#layout.hexRadius * 1.9, duration: 180, hold: 240, yoyo: true, onComplete: () => note.destroy() });
  }

  /** A small rounded pill label on the effects layer (alpha 0 until tweened in). */
  #pill(text: string, bg: number, x: number, y: number, fg = TEXT.onFill): Phaser.GameObjects.Container {
    const t = this.add.text(0, 0, text, { fontFamily: FONT_HEADING, fontSize: '11px', fontStyle: '700', color: fg, align: 'center' }).setOrigin(0.5);
    const padX = 10;
    const padY = 6;
    const g = this.add.graphics();
    g.fillStyle(bg, 0.95);
    g.fillRoundedRect(-t.width / 2 - padX, -t.height / 2 - padY, t.width + padX * 2, t.height + padY * 2, 10);
    const pill = this.add.container(x, y, [g, t]).setAlpha(0);
    this.#effectsLayer.add(pill);
    return pill;
  }

  animateTileUpgrade(tile: BoardTileRenderData): void {
    this.#animateTileUpgrade(tile);
  }

  #animateTileUpgrade(tile: BoardTileRenderData): void {
    const pos = this.#tileCenter(tile.tileIndex);
    const categoryColor = tile.network ? CATEGORY_COLOR[tile.network] : COLOR.accent;
    this.#audio.playUpgrade();
    if (this.#reducedMotion) return; // no motion: the redrawn tile already shows the taller structure

    // S17: the new tower GROWS from the ground (the structure, not just a pip) — the rest of the skyline stays put.
    const structure = this.#tileContainers.get(tile.tileIndex)?.getData('devStructure') as Phaser.GameObjects.Container | undefined;
    const towers = structure?.getData('towers') as Phaser.GameObjects.Graphics[] | undefined;
    const tower = towers?.[tile.developmentLevel - 1];
    if (tower) this.#momentTween({ targets: tower, scaleY: { from: 0, to: 1 }, duration: 420, ease: 'Back.easeOut', onComplete: () => tower.setScale(1) });

    const pulse = this.add.graphics();
    pulse.fillStyle(categoryColor, 0.25);
    pulse.fillPoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius, TILE.cornerRadiusRatio)), true);
    this.#effectsLayer.add(pulse);
    this.#momentTween({ targets: pulse, alpha: { from: 0.5, to: 0 }, duration: 500, ease: 'Sine.easeOut', onComplete: () => pulse.destroy() });
  }

  // -------------------------------------------------------------------
  // S17 moments — network complete, rent paid
  // -------------------------------------------------------------------

  /** Compares the new board with the previous one and queues the moments it implies (they play once the pawn has arrived). */
  #detectMoments(): void {
    const prev = this.#previousData;
    const data = this.#data;
    if (!prev || !data) return;
    const payment = data.payment ?? null;
    if (payment && payment.seq !== (prev.payment?.seq ?? null)) this.#pendingMoments.push(() => this.#playPaymentMoment(payment));
    for (const done of newlyCompletedNetworks(prev.tiles, data.tiles)) this.#pendingMoments.push(() => this.#playNetworkBeat(done.network, done.owner, done.tiles));
    // S27d: City Pulse — once per real event (keyed by its seq), never replayed on (re)join.
    const pulse = data.cityPulse ?? null;
    if (pulse?.active && pulse.activatedSeq !== null && pulse.activatedSeq !== (prev.cityPulse?.activatedSeq ?? null)) {
      const event = pulse.active;
      this.#pendingMoments.push(() => this.#playPulseActivation(event));
    }
    if (pulse?.next && pulse.telegraphedSeq !== null && pulse.telegraphedSeq !== (prev.cityPulse?.telegraphedSeq ?? null)) {
      const event = pulse.next;
      this.#pendingMoments.push(() => this.#playPulseTelegraph(event));
    }
  }

  /**
   * S27d: a City Pulse event activates — the one moment all four players experience at once, so it lands like the
   * network beat and takes the SAME documented exception to S17's 600 ms cap: it holds for NETWORK_BEAT_MS (1000 ms)
   * so the banner can be read. The board dims, the affected districts light up in a quick sweep (boosted in gold with
   * ▲, suppressed in slate with ▼), and the centre announces "CITY PULSE · ▲ TECHNOLOGY ×1.5 · ▼ INDUSTRY ×0.6".
   * A click or Escape ends it early; reduced motion shows the same picture, still, for the same time.
   */
  #playPulseActivation(event: NonNullable<NonNullable<BoardRenderData['cityPulse']>['active']>): void {
    const affected = (this.#data?.tiles ?? []).filter((t) => t.network === event.boosted || t.network === event.suppressed);
    const order = [...affected].sort((a, b) => (a.network === event.boosted ? 0 : 1) - (b.network === event.boosted ? 0 : 1) || a.tileIndex - b.tileIndex);
    const objects: Phaser.GameObjects.GameObject[] = [];
    const dim = this.add.rectangle(0, 0, this.scale.width, this.scale.height, COLOR.forestDeep, 0.5).setOrigin(0, 0);
    objects.push(dim);
    const lights: Phaser.GameObjects.Container[] = [];
    for (const tile of order) {
      const c = this.#tileCenter(tile.tileIndex);
      const boost = tile.network === event.boosted;
      const color = boost ? COLOR.gold : COLOR.pulseDown;
      const g = this.add.graphics();
      g.fillStyle(color, 0.38);
      g.fillPoints(toVectors(roundedHexPoints(0, 0, this.#layout.hexRadius * 1.1, TILE.cornerRadiusRatio)), true);
      g.lineStyle(4, color, 1);
      g.strokePoints(toVectors(roundedHexPoints(0, 0, this.#layout.hexRadius * 1.1, TILE.cornerRadiusRatio)), true, true);
      const arrow = this.add.text(0, -this.#layout.hexRadius * 0.05, boost ? '▲' : '▼', { fontFamily: FONT_HEADING, fontSize: `${Math.round(this.#layout.hexRadius * 0.7)}px`, fontStyle: '800', color: boost ? '#1f1a14' : '#ffffff' }).setOrigin(0.5);
      const plate = this.add.circle(0, 0, this.#layout.hexRadius * 0.42, color, 0.95);
      const light = this.add.container(c.x, c.y, [g, plate, arrow]);
      lights.push(light);
      objects.push(light);
    }
    const factor = (f: { numerator: number; denominator: number }) => (f.numerator / f.denominator).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const title = this.add.text(0, -10, 'CITY PULSE', { fontFamily: FONT_HEADING, fontSize: `${Math.max(16, this.#layout.hexRadius * 0.42)}px`, fontStyle: '800', color: hex(COLOR.onTable), align: 'center' }).setOrigin(0.5);
    const sub = this.add
      .text(0, title.height / 2 + 6, `▲ ${event.boosted.toUpperCase()} ×${factor(PULSE_BOOST)}  ·  ▼ ${event.suppressed.toUpperCase()} ×${factor(PULSE_SUPPRESS)}`, { fontFamily: FONT_MONO, fontSize: '11px', color: hex(COLOR.gold) })
      .setOrigin(0.5);
    const w = Math.max(title.width, sub.width) + 40;
    const h = title.height + sub.height + 30;
    const plate = this.add.graphics();
    plate.fillStyle(COLOR.forestDeep, 0.96);
    plate.fillRoundedRect(-w / 2, -h / 2 - 4, w, h, 12);
    plate.lineStyle(2, COLOR.gold, 1);
    plate.strokeRoundedRect(-w / 2, -h / 2 - 4, w, h, 12);
    const banner = this.add.container(this.#layout.centerX, this.#layout.centerY, [plate, title, sub]);
    objects.push(banner);
    this.#momentLayer.add(objects);

    this.#beatActive = true;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      timer.remove(false);
      for (const o of objects) o.destroy();
      this.#beatActive = false;
      this.#endBeat = null;
    };
    this.#endBeat = end;
    const timer = this.time.delayedCall(NETWORK_BEAT_MS, end);
    if (this.#reducedMotion) return; // the same picture, held still
    this.#momentTween({ targets: dim, alpha: { from: 0, to: 1 }, duration: 160 });
    // The sweep: each affected district lights up in turn — boosted first, then suppressed — all within 400 ms.
    const step = Math.min(70, 400 / Math.max(1, lights.length));
    lights.forEach((light, i) => this.#momentTween({ targets: light, alpha: { from: 0, to: 1 }, scale: { from: 0.7, to: 1 }, delay: i * step, duration: 200, ease: 'Back.easeOut' }));
    this.#momentTween({ targets: banner, alpha: { from: 0, to: 1 }, scale: { from: 0.85, to: 1 }, duration: 220, ease: 'Back.easeOut' });
    this.#momentTween({ targets: [dim, banner, ...lights], alpha: 0, delay: NETWORK_BEAT_MS - 200, duration: 180 });
  }

  /**
   * S27d: the next City Pulse event is announced a round ahead — a heads-up, not an event: no dim, no hold. A small
   * pill near the top of the board ("NEXT CITY PULSE · ROUND 7  ▲ CULTURE  ▼ TRANSIT") and a soft outline flash on the
   * districts it will affect (which keep their outlined △ / ▽ badges afterwards). ≤ 600 ms, skippable; reduced motion
   * shows the pill still for the same time.
   */
  #playPulseTelegraph(event: NonNullable<NonNullable<BoardRenderData['cityPulse']>['next']>): void {
    const text = `NEXT CITY PULSE · ROUND ${event.round}   ▲ ${event.boosted.toUpperCase()}   ▼ ${event.suppressed.toUpperCase()}`;
    const pill = this.#pill(text, COLOR.gold, this.#layout.centerX, Math.max(16, this.#layout.centerY - this.#layout.ringRadius - this.#layout.hexRadius * 0.6), TEXT.onFill);
    if (this.#reducedMotion) {
      pill.setAlpha(1);
      this.time.delayedCall(600, () => pill.destroy());
      return;
    }
    for (const tile of this.#data?.tiles ?? []) {
      if (tile.network !== event.boosted && tile.network !== event.suppressed) continue;
      const c = this.#tileCenter(tile.tileIndex);
      const ring = this.add.graphics();
      ring.lineStyle(3, tile.network === event.boosted ? COLOR.gold : COLOR.pulseDown, 0.95);
      ring.strokePoints(toVectors(roundedHexPoints(c.x, c.y, this.#layout.hexRadius * 1.08, TILE.cornerRadiusRatio)), true, true);
      this.#effectsLayer.add(ring);
      this.#momentTween({ targets: ring, alpha: { from: 1, to: 0 }, duration: 600, ease: 'Sine.easeIn', onComplete: () => ring.destroy() });
    }
    this.#momentTween({ targets: pill, alpha: { from: 0, to: 1 }, duration: 160, hold: 280, yoyo: true, onComplete: () => pill.destroy() }); // S17: ≤ 600 ms
  }

  /**
   * S17: rent — the paid-for tile pulses in its owner's colour and the amount rises off it ("+₡80"), with the split
   * spelled out when the 25% cap left some owed ("Paid ₡80 · ₡163 still owed"). ≤ 600 ms; reduced motion shows the label
   * still for the same time.
   */
  #playPaymentMoment(payment: NonNullable<BoardRenderData['payment']>): void {
    const tile = this.#data?.tiles.find((t) => t.tileIndex === payment.tileIndex);
    if (!tile) return;
    const pos = this.#tileCenter(tile.tileIndex);
    const ownerColor = this.#ownerColorFor(tile);
    if (payment.involvesMe) this.#audio.playRent();
    const text = payment.owed > 0 ? paymentSplitText(payment) : `+₡${payment.paid.toLocaleString('en-US')}`;
    const label = this.#pill(text, this.#ownerFillFor(tile), pos.x, pos.y - this.#layout.hexRadius * 1.2, TEXT.onSeat);
    if (this.#reducedMotion) {
      label.setAlpha(1);
      this.time.delayedCall(600, () => label.destroy());
      return;
    }
    const pulse = this.add.graphics();
    pulse.fillStyle(ownerColor, 1);
    pulse.fillPoints(toVectors(roundedHexPoints(pos.x, pos.y, this.#layout.hexRadius, TILE.cornerRadiusRatio)), true);
    this.#effectsLayer.add(pulse);
    this.#momentTween({ targets: pulse, alpha: { from: 0.5, to: 0 }, duration: 450, ease: 'Sine.easeOut', onComplete: () => pulse.destroy() });
    const tileContainer = this.#tileContainers.get(tile.tileIndex);
    if (tileContainer) this.#momentTween({ targets: tileContainer, scale: { from: 1, to: 1.06 }, duration: 150, yoyo: true, onComplete: () => tileContainer.setScale(1) });
    this.#momentTween({ targets: label, alpha: { from: 0, to: 1 }, y: pos.y - this.#layout.hexRadius * 1.65, duration: 180, hold: 240, yoyo: true, onComplete: () => label.destroy() });
  }

  /**
   * S17: THE moment — a player's third district locks in a network. The board dims, the three tiles light up in the
   * network's colour and are joined by a line, and "INDUSTRY NETWORK COMPLETE" (with the owner) is announced in the
   * centre. It holds the game for NETWORK_BEAT_MS (#presentationBusy, so the action panel's landing outcome waits);
   * a click or Escape ends it early. Reduced motion: the same picture, still, for the same time.
   */
  #playNetworkBeat(network: NonNullable<BoardTileRenderData['network']>, owner: string, tiles: readonly number[]): void {
    const color = CATEGORY_COLOR[network];
    const ownerTile = this.#data?.tiles.find((t) => t.tileIndex === tiles[0]);
    const ownerName = ownerTile?.isMine ? 'YOU' : (ownerTile?.ownerName ?? owner).toUpperCase();
    const centres = [...tiles].sort((a, b) => a - b).map((i) => this.#tileCenter(i));
    const objects: Phaser.GameObjects.GameObject[] = [];
    this.#audio.playNetworkComplete();

    const dim = this.add.rectangle(0, 0, this.scale.width, this.scale.height, COLOR.forestDeep, 0.55).setOrigin(0, 0);
    const links = this.add.graphics();
    links.lineStyle(Math.max(4, this.#layout.hexRadius * 0.12), color, 0.95);
    for (let i = 0; i < centres.length; i++) {
      const a = centres[i]!;
      const b = centres[(i + 1) % centres.length]!;
      links.lineBetween(a.x, a.y, b.x, b.y);
    }
    links.lineStyle(2, 0xffffff, 0.7);
    for (let i = 0; i < centres.length; i++) {
      const a = centres[i]!;
      const b = centres[(i + 1) % centres.length]!;
      links.lineBetween(a.x, a.y, b.x, b.y);
    }
    const lit = this.add.graphics();
    for (const c of centres) {
      lit.fillStyle(color, 0.35);
      lit.fillPoints(toVectors(roundedHexPoints(c.x, c.y, this.#layout.hexRadius * 1.08, TILE.cornerRadiusRatio)), true);
      lit.lineStyle(4, color, 1);
      lit.strokePoints(toVectors(roundedHexPoints(c.x, c.y, this.#layout.hexRadius * 1.08, TILE.cornerRadiusRatio)), true, true);
    }
    const centre = { x: this.#layout.centerX, y: this.#layout.centerY };
    const title = this.add
      .text(0, -10, `${network.toUpperCase()} NETWORK COMPLETE`, { fontFamily: FONT_HEADING, fontSize: `${Math.max(16, this.#layout.hexRadius * 0.42)}px`, fontStyle: '800', color: hex(COLOR.onTable), align: 'center' })
      .setOrigin(0.5);
    const sub = this.add.text(0, title.height / 2 + 6, `${ownerName} · ×1.25 INCOME · ₡31 A ROUND`, { fontFamily: FONT_MONO, fontSize: '11px', color: hex(COLOR.gold) }).setOrigin(0.5);
    const w = Math.max(title.width, sub.width) + 40;
    const h = title.height + sub.height + 30;
    const plate = this.add.graphics();
    plate.fillStyle(COLOR.forestDeep, 0.96);
    plate.fillRoundedRect(-w / 2, -h / 2 - 4, w, h, 12);
    plate.lineStyle(2, color, 1);
    plate.strokeRoundedRect(-w / 2, -h / 2 - 4, w, h, 12);
    const banner = this.add.container(centre.x, centre.y, [plate, title, sub]);
    objects.push(dim, links, lit, banner);
    this.#momentLayer.add(objects);

    this.#beatActive = true;
    let ended = false;
    const end = (): void => {
      if (ended) return;
      ended = true;
      timer.remove(false);
      for (const o of objects) o.destroy();
      this.#beatActive = false;
      this.#endBeat = null;
    };
    this.#endBeat = end;
    const timer = this.time.delayedCall(NETWORK_BEAT_MS, end);
    if (this.#reducedMotion) return; // the same picture, held still
    this.#momentTween({ targets: [dim, links, lit], alpha: { from: 0, to: 1 }, duration: 180 });
    this.#momentTween({ targets: banner, alpha: { from: 0, to: 1 }, scale: { from: 0.85, to: 1 }, duration: 220, ease: 'Back.easeOut' });
    this.#momentTween({ targets: [dim, links, lit, banner], alpha: 0, delay: NETWORK_BEAT_MS - 200, duration: 180 });
  }
}

/** S17a: the settle wobble (the 260 ms rotation tween in #settleDice — the dice-settle completion signal). */
const DICE_SETTLE_WOBBLE_MS = 260;
/** S17a: each half of the anticipation squash before a walk (out, then back): 110 ms. */
const WALK_SQUASH_MS = 110;

/** S17: how long the network-complete beat holds the game. */
export const NETWORK_BEAT_MS = 1000;
