import { useEffect, useRef } from 'react';

import { mountBoard } from './BoardGame.ts';
import type { BoardHandle } from './BoardGame.ts';
import type { BoardRenderData } from './boardData.ts';
import type { BoardTheme } from './boardStyles.ts';
import type { Command } from '../engine.ts';

/**
 * BoardHost — the one place React and Phaser meet. Mounts a Phaser game
 * into a plain div on mount, tears it down on unmount, and otherwise only
 * ever calls `setBoardData`/`setOnTileSelect`/`beginRollPresentation` on the
 * existing instance — it never recreates the Phaser game just because new
 * data arrived (every VIEW message would otherwise thrash the canvas).
 * Resizing is handled entirely inside BoardGame.ts via ResizeObserver.
 */
export function BoardHost({
  data,
  remainingSeconds,
  onTileSelect,
  onMoveSettled,
  highlightedTileIndex = null,
  muted = false,
  theme = 'light',
  victoryCue = null,
  rollRequested,
}: {
  /** S17: sound off (the app persists the choice). */
  readonly muted?: boolean;
  /** S25: the resolved theme (light or dark) — the board repaints when it changes. */
  readonly theme?: BoardTheme;
  /** S17: changes (to a new number) when the match-end reveal reaches the winner — plays the victory sound once. */
  readonly victoryCue?: number | null;
  readonly data: BoardRenderData | null;
  /** B2.2: the real, server-authoritative turn/auction countdown (App.tsx's existing `useRemainingSeconds`) — updated via its own dedicated path, never bundled into `data` (see BoardHandle.setRemainingSeconds's doc comment for why). */
  readonly remainingSeconds: number | null;
  readonly onTileSelect: (tileIndex: number) => void;
  /** S10: the board finished presenting the move with this PLAYER_MOVED seq (its pawn has arrived). */
  readonly onMoveSettled: (seq: number) => void;
  /** S12: the district a hovered develop row names — highlighted on the board; null for none. */
  readonly highlightedTileIndex?: number | null;
  /**
   * F1 roll-sequencing fix: the exact `Command` App.tsx's `handleRollRequest` just dispatched, or null before any
   * roll has been requested. A NEW object reference (never a deep-equal one — real rollCommands from different
   * VIEWs are always distinct objects, mirroring `evaluateRollDispatch`'s own identity-based signal in
   * boardData.ts) tells this effect exactly once that a genuinely new roll was just sent, so it can start the
   * board's dice presentation from the single authoritative dispatch point rather than from a raw click
   * (S1: the board itself has no roll button; the ActionPanel's is the only one) — see BoardScene.beginRollPresentation's doc comment for why that mattered.
   */
  readonly rollRequested: Command | null;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const handleRef = useRef<BoardHandle | null>(null);
  const onTileSelectRef = useRef(onTileSelect);
  onTileSelectRef.current = onTileSelect;
  const onMoveSettledRef = useRef(onMoveSettled);
  onMoveSettledRef.current = onMoveSettled;

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return undefined;
    const handle = mountBoard(el);
    handleRef.current = handle;
    handle.setOnTileSelect((tileIndex) => onTileSelectRef.current(tileIndex));
    handle.setOnMoveSettled((seq) => onMoveSettledRef.current(seq));
    return () => {
      handle.destroy();
      handleRef.current = null;
    };
  }, []);

  useEffect(() => {
    handleRef.current?.setBoardData(data);
  }, [data]);

  useEffect(() => {
    handleRef.current?.setHighlightedTile(highlightedTileIndex);
  }, [highlightedTileIndex]);

  useEffect(() => {
    handleRef.current?.setMuted(muted);
  }, [muted]);

  useEffect(() => {
    handleRef.current?.setTheme(theme);
  }, [theme]);

  useEffect(() => {
    if (victoryCue !== null) handleRef.current?.playVictory();
  }, [victoryCue]);

  useEffect(() => {
    handleRef.current?.setRemainingSeconds(remainingSeconds);
  }, [remainingSeconds]);

  useEffect(() => {
    if (rollRequested) handleRef.current?.beginRollPresentation();
  }, [rollRequested]);

  return <div ref={containerRef} className="board-host" />;
}
