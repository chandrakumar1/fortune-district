/**
 * BoardGame — Phaser bootstrap/mount lifecycle. The only file that
 * constructs `new Phaser.Game(...)`. React (BoardHost.tsx) owns calling
 * `mountBoard`/`.destroy()` inside a `useEffect`; this file owns nothing
 * about React and knows nothing about application/session state — it only
 * ever receives already-mapped `BoardRenderData` via `setBoardData`.
 *
 * PART A/N fix: Phaser 4 has no built-in `resolution`/devicePixelRatio
 * config (confirmed against its own type definitions — GameConfig,
 * RenderConfig and ScaleConfig have no such field), so a canvas sized 1:1
 * to its CSS box renders soft/blurry on any HiDPI display. The fix used
 * here is the standard one: the Phaser "game size" is the CSS container
 * size multiplied by `devicePixelRatio` (so text/shapes are drawn with that
 * many real pixels of detail), while the canvas's own CSS `width`/`height`
 * are pinned back down to the actual container size — the browser then
 * downscales a crisper backing store instead of upscaling a blurry one.
 * `Phaser.Scale.NONE` is used (not `RESIZE`) so this file is the single,
 * deterministic driver of sizing via its own `ResizeObserver` — Phaser's
 * own automatic resize heuristics never fight it, and the container is
 * only ever resized (`game.scale.resize`), never recreated.
 *
 * B1.6 PART 24 fix: a continuous window drag-resize can fire many
 * ResizeObserver callbacks per second; each one used to synchronously call
 * `game.scale.resize()`, which made BoardScene fully destroy and rebuild
 * every tile container on every single callback — visible as the board
 * "vanishing" for a moment during a resize. The observer callback now only
 * records the latest size and schedules a single `requestAnimationFrame`;
 * if more resize events land before that frame fires, they just overwrite
 * the pending size — so a resize burst still produces at most one real
 * `applySize` (and therefore one tile rebuild) per animation frame.
 */

import * as Phaser from 'phaser';

import { BoardScene } from './BoardScene.ts';
import type { BoardRenderData } from './boardData.ts';
import { COLOR, applyBoardTheme } from './boardStyles.ts';
import type { BoardTheme } from './boardStyles.ts';

export interface BoardHandle {
  setBoardData(data: BoardRenderData | null): void;
  setOnTileSelect(cb: ((tileIndex: number) => void) | null): void;
  /** S10: called once per move (its PLAYER_MOVED seq) when the board has finished presenting it — the pawn has arrived. */
  setOnMoveSettled(cb: ((seq: number) => void) | null): void;
  /** S17: sound on/off (persisted by the app). */
  setMuted(muted: boolean): void;
  /** S25: switch the board's theme — refills the live colour tables and repaints, keeping match state and animations. */
  setTheme(theme: BoardTheme): void;
  /** S17: the match-end reveal's winner moment. */
  playVictory(): void;
  /** S12: highlight one district (a hovered develop row), or none. */
  setHighlightedTile(tileIndex: number | null): void;
  /**
   * B2.2: the real, server-authoritative turn/auction countdown (the same value TopBar already ticks via
   * ClientSession.remainingMs() — see App.tsx's `useRemainingSeconds`), surfaced in the center HUD too. A
   * dedicated setter, deliberately NOT folded into `setBoardData`: the countdown ticks every ~250ms while the
   * rest of the board only changes on a real server update, so routing it through the full setBoardData path
   * would force a full tile/token redraw many times a second for a purely cosmetic number — this only ever
   * touches the countdown's own Text object.
   */
  setRemainingSeconds(seconds: number | null): void;
  /** F1: starts the pre-result dice tumble presentation. Called by BoardHost.tsx exactly once per genuinely new roll dispatch (see BoardScene.beginRollPresentation's own doc comment) — never on every click, and never implied by a VIEW arriving on its own. */
  beginRollPresentation(): void;
  destroy(): void;
}

function currentSize(parent: HTMLElement): { readonly cssWidth: number; readonly cssHeight: number; readonly dpr: number } {
  const cssWidth = Math.max(1, Math.round(parent.clientWidth));
  const cssHeight = Math.max(1, Math.round(parent.clientHeight));
  const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
  return { cssWidth, cssHeight, dpr };
}

function applySize(game: Phaser.Game, parent: HTMLElement): void {
  const { cssWidth, cssHeight, dpr } = currentSize(parent);
  game.scale.resize(cssWidth * dpr, cssHeight * dpr);
  // Phaser's ScaleManager sets canvas.style to match the *game* size; pin it back to the real CSS size
  // so the larger backing store is downscaled by the browser (crisp), never upscaled (blurry).
  game.canvas.style.width = `${cssWidth}px`;
  game.canvas.style.height = `${cssHeight}px`;
}

/**
 * S17a: every board timing runs on ELAPSED WALL-CLOCK TIME, not frame count. Phaser's default `smoothStep` caps each
 * frame's delta at one 60fps frame (16.7 ms) while the game is unfocused and for its first 120 frames after a start or
 * resume, and replaces any frame gap over 200 ms with an earlier one — so on a slow, busy or unfocused frame rate its
 * clock (all tweens and scene timers: the dice settle, the read-the-number hold, the pawn walk, every S17 moment and
 * the network beat) fell behind real time: a 1 s beat measured 2.6 s at ~21 fps. With smoothing off, each frame
 * advances the clock by the real time elapsed: a 1 s beat is 1 s at 17 fps and at 144 fps, just choppier when slow.
 * Phaser still resets its reference time when the loop resumes after a hidden tab, so there is no catch-up jump.
 */
export const BOARD_FPS_CONFIG = { smoothStep: false } as const;

/** Creates and mounts one Phaser game into `parent`, sized crisply to fill it and tracking its real size via ResizeObserver — never recreated. */
export function mountBoard(parent: HTMLElement): BoardHandle {
  const scene = new BoardScene();
  const { cssWidth, cssHeight, dpr } = currentSize(parent);

  const game = new Phaser.Game({
    type: Phaser.AUTO,
    parent,
    backgroundColor: `#${COLOR.boardSurface.toString(16).padStart(6, '0')}`,
    scale: { mode: Phaser.Scale.NONE, width: cssWidth * dpr, height: cssHeight * dpr },
    scene: [scene],
    banner: false,
    antialiasGL: true,
    fps: BOARD_FPS_CONFIG,
  });
  applySize(game, parent);

  // Coalesce a resize burst into at most one real `applySize` per animation frame.
  let rafHandle: number | null = null;
  const scheduleApplySize = (): void => {
    if (rafHandle !== null) return; // already scheduled — the eventual frame will use parent's *latest* size
    rafHandle = requestAnimationFrame(() => {
      rafHandle = null;
      applySize(game, parent);
    });
  };

  let resizeObserver: ResizeObserver | null = null;
  if (typeof ResizeObserver !== 'undefined') {
    resizeObserver = new ResizeObserver(scheduleApplySize);
    resizeObserver.observe(parent);
  } else if (typeof window !== 'undefined') {
    // Fallback for an environment without ResizeObserver: at least track window resizes.
    window.addEventListener('resize', scheduleApplySize);
  }

  return {
    setBoardData: (data) => scene.setBoardData(data),
    setOnTileSelect: (cb) => scene.setOnTileSelect(cb),
    setOnMoveSettled: (cb) => scene.setOnMoveSettled(cb),
    setHighlightedTile: (tileIndex) => scene.setHighlightedTile(tileIndex),
    setMuted: (muted) => scene.setMuted(muted),
    setTheme: (theme) => {
      applyBoardTheme(theme);
      scene.applyTheme();
    },
    playVictory: () => scene.playVictory(),
    setRemainingSeconds: (seconds) => scene.setRemainingSeconds(seconds),
    beginRollPresentation: () => scene.beginRollPresentation(),
    destroy: () => {
      resizeObserver?.disconnect();
      if (rafHandle !== null) cancelAnimationFrame(rafHandle);
      game.destroy(true);
    },
  };
}
