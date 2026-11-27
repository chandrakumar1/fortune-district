/**
 * S25: the theme store — the player's choice (Light / Dark / System), the theme it resolves to, and applying it: the
 * `data-theme` attribute theme.css switches its tokens on, and the board's live colour tables (boardStyles.ts).
 * Initialised once in main.tsx before the first render (no flash of the wrong theme). React reads it through
 * `useTheme` (useSyncExternalStore); the board repaints when the resolved theme it is given changes (BoardHost).
 */
import { useSyncExternalStore } from 'react';

import { applyBoardTheme } from '../game/boardStyles.ts';
import type { ThemePref } from './controls.ts';
import { readThemePref, resolveTheme, writeThemePref } from './controls.ts';

export interface ThemeState {
  readonly pref: ThemePref;
  readonly resolved: 'light' | 'dark';
}

const listeners = new Set<() => void>();
let state: ThemeState = { pref: 'system', resolved: 'light' };
let media: MediaQueryList | null = null;

function systemPrefersDark(): boolean {
  return media?.matches ?? false;
}

function apply(pref: ThemePref): void {
  const resolved = resolveTheme(pref, systemPrefersDark());
  state = { pref, resolved };
  if (typeof document !== 'undefined') document.documentElement.dataset.theme = resolved;
  applyBoardTheme(resolved);
  for (const l of listeners) l();
}

/** Read the stored choice, apply it, and follow the system preference while the choice is System. Call once. */
export function initTheme(): void {
  media = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  media?.addEventListener('change', () => {
    if (state.pref === 'system') apply('system');
  });
  apply(readThemePref());
}

export function setThemePref(pref: ThemePref): void {
  writeThemePref(pref);
  apply(pref);
}

export function themeState(): ThemeState {
  return state;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): ThemeState {
  return useSyncExternalStore(subscribe, themeState, themeState);
}
