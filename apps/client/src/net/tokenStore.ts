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
  // S29: reading `window.sessionStorage` itself throws (SecurityError) when storage is blocked — fall back to memory.
  let storage: Storage | null = null;
  try {
    storage = typeof sessionStorage !== 'undefined' ? sessionStorage : null;
    storage?.getItem(key);
  } catch {
    storage = null;
  }
  if (!storage) return createMemoryTokenStore();
  const store = storage;
  return {
    get: () => store.getItem(key),
    set: (token: string) => store.setItem(key, token),
    clear: () => store.removeItem(key),
  };
}
