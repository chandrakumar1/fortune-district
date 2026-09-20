/** Unit tests for rejoin-token storage (Phase 4 Slice 3): sessionStorage only, never localStorage. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createMemoryTokenStore, createSessionStorageTokenStore } from '../src/net/tokenStore.ts';

class FakeStorage {
  #map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.#map.has(key) ? this.#map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.#map.set(key, value);
  }
  removeItem(key: string): void {
    this.#map.delete(key);
  }
  get size(): number {
    return this.#map.size;
  }
}

/** Runs `fn` with fake `sessionStorage`/`localStorage` globals installed, then always restores the prior state. */
function withFakeWebStorage(fn: (session: FakeStorage, local: FakeStorage) => void): void {
  const g = globalThis as unknown as { sessionStorage?: unknown; localStorage?: unknown };
  const hadSession = 'sessionStorage' in g;
  const hadLocal = 'localStorage' in g;
  const prevSession = g.sessionStorage;
  const prevLocal = g.localStorage;
  const session = new FakeStorage();
  const local = new FakeStorage();
  g.sessionStorage = session;
  g.localStorage = local;
  try {
    fn(session, local);
  } finally {
    if (hadSession) g.sessionStorage = prevSession;
    else delete g.sessionStorage;
    if (hadLocal) g.localStorage = prevLocal;
    else delete g.localStorage;
  }
}

test('createMemoryTokenStore: get/set/clear round-trip, starts empty', () => {
  const store = createMemoryTokenStore();
  assert.equal(store.get(), null);
  store.set('abc123');
  assert.equal(store.get(), 'abc123');
  store.clear();
  assert.equal(store.get(), null);
});

test('rejoin token is stored in sessionStorage, and reads back correctly', () => {
  withFakeWebStorage((session) => {
    const store = createSessionStorageTokenStore();
    assert.equal(store.get(), null);
    store.set('the-rejoin-token');
    assert.equal(session.size, 1, 'exactly one key written to sessionStorage');
    assert.equal(store.get(), 'the-rejoin-token');
  });
});

test('rejoin token is never written to localStorage', () => {
  withFakeWebStorage((session, local) => {
    const store = createSessionStorageTokenStore();
    store.set('the-rejoin-token');
    assert.equal(local.size, 0, 'localStorage must stay untouched');
    assert.equal(session.size, 1);
  });
});

test('clear() removes the token from sessionStorage', () => {
  withFakeWebStorage((session) => {
    const store = createSessionStorageTokenStore();
    store.set('token-to-clear');
    assert.equal(session.size, 1);
    store.clear();
    assert.equal(session.size, 0);
    assert.equal(store.get(), null);
  });
});

test('falls back to an in-memory store (does not throw) when sessionStorage is unavailable', () => {
  const g = globalThis as unknown as { sessionStorage?: unknown };
  const had = 'sessionStorage' in g;
  const prev = g.sessionStorage;
  delete g.sessionStorage;
  try {
    const store = createSessionStorageTokenStore();
    assert.doesNotThrow(() => store.set('x'));
    assert.equal(store.get(), 'x');
  } finally {
    if (had) g.sessionStorage = prev;
  }
});
