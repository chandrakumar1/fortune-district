/**
 * Rejoin-token storage (Phase 4 Slice 3). WELCOME carries a one-time rejoin
 * token (docs/SERVER_PROTOCOL.md §3); the client's only job is to hold onto
 * it long enough to rejoin after a drop — never to invent a new auth
 * mechanism. sessionStorage only: never localStorage, never the URL, never
 * logged. The token itself never appears in `SessionSnapshot`.
 */

const DEFAULT_KEY = 'fortune-district.rejoinToken';

export interface TokenStore {
  get(): string | null;
  set(token: string): void;
  clear(): void;
}

/** In-memory store: used when no real `sessionStorage` is available (tests, non-browser), and directly by tests as a double. */
export function createMemoryTokenStore(): TokenStore {
  let token: string | null = null;
  return {
    get: () => token,
    set: (t: string) => {
      token = t;
    },
    clear: () => {
      token = null;
    },
  };
}

/**
 * Browser sessionStorage-backed store. Falls back to an in-memory store if
 * `sessionStorage` is unavailable (private mode denial, non-browser) rather
 * than throwing — the rejoin token is a convenience, not a requirement.
 */
export function createSessionStorageTokenStore(key: string = DEFAULT_KEY): TokenStore {
  const storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
  if (!storage) return createMemoryTokenStore();
  return {
    get: () => storage.getItem(key),
    set: (token: string) => storage.setItem(key, token),
    clear: () => storage.removeItem(key),
  };
}
