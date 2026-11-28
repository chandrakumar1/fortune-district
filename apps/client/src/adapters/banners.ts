/**
 * S33 — transient error banners. Pure: no React, timers or networking (App owns the timers and the dispatch).
 *
 * Two classes, one slot each, so a new error of a class REPLACES the previous one of that class and at most two
 * banners are ever on screen:
 *   - 'connection': joining, rejoining or following a rematch failed;
 *   - 'action': the server rejected something this player tried (REJECTED).
 * Every banner leaves after BANNER_TIMEOUT_MS, when the player dismisses it, or when the next VIEW arrives from the
 * server (if we are connected and receiving views, a stale error is a lie) — except one raised with `keepOnView`
 * (S34: the rematch-could-not-be-joined notice, which arrives just before the replacement lobby's first VIEW), which
 * leaves only by timeout, dismissal or replacement.
 */
import type { ConnectionState, SessionSnapshot } from '../net/session.ts';

export const BANNER_TIMEOUT_MS = 6000;
/** One slot per class, so this is the most ever shown. */
export const MAX_BANNERS = 2;

export type BannerKind = 'connection' | 'action';
/** Display order, top to bottom. */
const KIND_ORDER: readonly BannerKind[] = ['connection', 'action'];

export interface Banner {
  readonly id: number;
  readonly kind: BannerKind;
  readonly message: string;
  /** Client clock (ms) when raised; the banner expires BANNER_TIMEOUT_MS later. */
  readonly raisedAt: number;
  /** S34: survives the clear-on-VIEW rule (still times out, is dismissable, and is replaced by its class). */
  readonly keepOnView?: true;
}

export interface BannerState {
  readonly banners: readonly Banner[];
  readonly nextId: number;
}

export const NO_BANNERS: BannerState = { banners: [], nextId: 1 };

export type BannerAction =
  | { readonly type: 'raise'; readonly kind: BannerKind; readonly message: string; readonly now: number; readonly keepOnView?: boolean }
  | { readonly type: 'dismiss'; readonly id: number }
  | { readonly type: 'viewReceived' };

export function bannersReducer(state: BannerState, action: BannerAction): BannerState {
  switch (action.type) {
    case 'raise': {
      const raised: Banner = { id: state.nextId, kind: action.kind, message: action.message, raisedAt: action.now, ...(action.keepOnView ? { keepOnView: true as const } : {}) };
      const others = state.banners.filter((b) => b.kind !== action.kind); // same class: replace, never stack
      const banners = [...others, raised].sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)).slice(0, MAX_BANNERS);
      return { banners, nextId: state.nextId + 1 };
    }
    case 'dismiss': {
      const banners = state.banners.filter((b) => b.id !== action.id);
      return banners.length === state.banners.length ? state : { ...state, banners };
    }
    case 'viewReceived': {
      const banners = state.banners.filter((b) => b.keepOnView);
      return banners.length === state.banners.length ? state : { ...state, banners };
    }
  }
}

/** How long a banner has left on screen (0 once it is due to go). */
export function msUntilExpiry(banner: Banner, now: number): number {
  return Math.max(0, banner.raisedAt + BANNER_TIMEOUT_MS - now);
}

/**
 * What one session change means for the banners. ClientSession notifies once per server message, and a VIEW always
 * replaces `envelope` wholesale (a new object), so a changed envelope while connected is exactly "a VIEW arrived";
 * a changed, non-null `lastRejected` is exactly "a REJECTED arrived".
 */
export function bannerActionsFor(previous: SessionSnapshot | null, next: SessionSnapshot, now: number): BannerAction[] {
  const actions: BannerAction[] = [];
  if (next.connectionState === 'connected' && next.envelope !== null && next.envelope !== previous?.envelope) actions.push({ type: 'viewReceived' });
  if (next.lastRejected !== null && next.lastRejected !== previous?.lastRejected) actions.push({ type: 'raise', kind: 'action', message: next.lastRejected.message, now });
  return actions;
}

export function applyBannerActions(state: BannerState, actions: readonly BannerAction[]): BannerState {
  return actions.reduce(bannersReducer, state);
}

/**
 * S34: is this already a complete sentence — a capital first letter and closing punctuation (". ! ?", optionally
 * followed by a closing bracket or quote)? Raw server/SDK texts ("Failed to fetch", `room "x" is locked`) are not.
 */
export function isCompleteSentence(text: string): boolean {
  const t = text.trim();
  return /^[A-Z]/.test(t) && /[.!?]["')\]]?$/.test(t);
}

/** S34: what a banner says. A connection error gets the "Connection error:" prefix unless its text is a sentence already. */
export function bannerText(banner: Pick<Banner, 'kind' | 'message'>): string {
  if (banner.kind === 'connection' && !isCompleteSentence(banner.message)) return `Connection error: ${banner.message}`;
  return banner.message;
}

/**
 * S34: has the connection failed for good — a join or rejoin failed (`connectError`, which any VIEW clears) and no
 * live room? Then every screen offers "Back to main menu". While a rejoin is still in flight there is no error yet,
 * so a brief drop that recovers never shows it.
 */
export function isConnectionLost(connectError: string | null, connectionState: ConnectionState | undefined): boolean {
  return connectError !== null && connectionState !== 'connected';
}
