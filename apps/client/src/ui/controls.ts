/**
 * S15 — small, pure presentation constants for the match controls (kept out of App.tsx so its module only exports
 * components, which Vite's Fast Refresh requires).
 */

/** Auction bid steps that match the economy (district prices ₡125/₡250/₡375), beside a reset to the minimum and an exact entry. */
export const BID_STEPS = [10, 25, 50, 100] as const;

/**
 * The top-bar timer's low-time warning threshold — a colour shift and a slow pulse, never an alarm. S18c: 3 s (was 5),
 * the same as the live auction panel (AUCTION_URGENT_SECONDS). The auction clock resets to 5 s on every bid, so at 5 s
 * the top bar sat in warning colour for most of a contested auction.
 */
export const LOW_TIME_SECONDS = 3;

export function isLowTime(remainingSeconds: number | null): boolean {
  return remainingSeconds !== null && remainingSeconds > 0 && remainingSeconds <= LOW_TIME_SECONDS;
}

/**
 * S18b: the live auction's clock turns urgent in its last 3 seconds — below the 5 s every bid resets it to. S18c: one
 * threshold for both timers, so the top bar and the auction panel always warn together.
 */
export const AUCTION_URGENT_SECONDS = LOW_TIME_SECONDS;

export function isAuctionUrgent(remainingSeconds: number | null): boolean {
  return remainingSeconds !== null && remainingSeconds > 0 && remainingSeconds <= AUCTION_URGENT_SECONDS;
}

/**
 * S18b: after the price rises (someone else bid), the Bid button ignores clicks for this long, so a click aimed at
 * the old amount never lands on the new, higher one. It stays focused (not `disabled`), so Enter works right after.
 */
export const BID_CHANGE_GUARD_MS = 400;

/** S17: the sound on/off choice persists per browser. Storage can be unavailable (private mode, blocked) — default on. */
export const MUTE_STORAGE_KEY = 'fortune-district:muted';

/**
 * S29: the browser's `localStorage`. Merely reading `window.localStorage` throws (SecurityError) when storage is
 * blocked, so every caller looks it up INSIDE its own try — never in a default parameter, which runs outside it
 * (before S29 that crashed the app at start-up with storage blocked). Passing a store, or null, is unchanged.
 */
function browserStorage(): Storage | null {
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

export function readMuted(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    return (storage === undefined ? browserStorage() : storage)?.getItem(MUTE_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeMuted(muted: boolean, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    (storage === undefined ? browserStorage() : storage)?.setItem(MUTE_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // not persisted this time — the in-memory choice still applies
  }
}

/**
 * S29: the rules card opens by itself the first time someone opens the game; dismissing it is remembered per browser,
 * exactly like mute and theme. An unreadable store (blocked storage) never blocks the game: the card is then NOT
 * opened automatically — a dismissal could never be remembered, so it would reappear on every visit — and the "?"
 * control still opens it. An unwritable store just means it shows again next time.
 */
export const RULES_SEEN_STORAGE_KEY = 'fortune-district:rules-seen';

export function shouldShowRulesOnFirstRun(storage?: Pick<Storage, 'getItem'> | null): boolean {
  try {
    const s = storage === undefined ? browserStorage() : storage;
    return s !== null && s.getItem(RULES_SEEN_STORAGE_KEY) !== '1';
  } catch {
    return false;
  }
}

export function writeRulesSeen(storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    const s = storage === undefined ? browserStorage() : storage;
    s?.setItem(RULES_SEEN_STORAGE_KEY, '1');
  } catch {
    // not persisted this time — it simply opens again on the next visit
  }
}

/** S17: the player's reduced-motion preference — every moment keeps its information but drops its motion. */
export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * S25: the colour theme — Light, Dark, or System (follow prefers-color-scheme). Persisted per browser exactly like
 * mute; an unreadable or unwritable store (private mode, blocked storage) falls back to System and the in-memory choice.
 */
export type ThemePref = 'light' | 'dark' | 'system';
export const THEME_PREFS: readonly ThemePref[] = ['light', 'dark', 'system'];
export const THEME_STORAGE_KEY = 'fortune-district:theme';

export function readThemePref(storage?: Pick<Storage, 'getItem'> | null): ThemePref {
  try {
    const v = (storage === undefined ? browserStorage() : storage)?.getItem(THEME_STORAGE_KEY);
    return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function writeThemePref(pref: ThemePref, storage?: Pick<Storage, 'setItem'> | null): void {
  try {
    (storage === undefined ? browserStorage() : storage)?.setItem(THEME_STORAGE_KEY, pref);
  } catch {
    // not persisted this time — the in-memory choice still applies
  }
}

/** The theme actually shown: the explicit choice, or the system's preference for System. */
export function resolveTheme(pref: ThemePref, systemPrefersDark: boolean): 'light' | 'dark' {
  return pref === 'system' ? (systemPrefersDark ? 'dark' : 'light') : pref;
}
