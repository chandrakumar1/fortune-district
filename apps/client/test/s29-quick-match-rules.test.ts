/**
 * S29 — Quick match and the rules card: the card's figures come from engine-v2's constants; the first-run memory
 * behaves like mute and theme and never blocks the game when storage is unreadable (including the existing mute,
 * theme and rejoin-token stores, which crashed start-up with storage blocked before S29); Quick match chains the
 * existing protocol (create a room, READY, START with bots). Source-level checks for the React wiring, as elsewhere.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { rulesSections, networkYieldText } from '../src/adapters/rulesCard.ts';
import { RULES_SEEN_STORAGE_KEY, readMuted, readThemePref, shouldShowRulesOnFirstRun, writeMuted, writeRulesSeen, writeThemePref } from '../src/ui/controls.ts';
import { createMatch } from '../src/net/connect.ts';
import { ClientSession } from '../src/net/session.ts';
import { createMemoryTokenStore, createSessionStorageTokenStore } from '../src/net/tokenStore.ts';
import type { ClientLike, RoomLike } from '../src/net/transport.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const app = readFileSync(resolve(src, 'App.tsx'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};
const text = (): string => rulesSections().flatMap((s) => [s.title, ...s.lines]).join('\n');

test('S29 rules card: the seven topics, networks marked as the main way to win', () => {
  assert.deepEqual(rulesSections().map((s) => s.id), ['turn', 'networks', 'trading', 'auctions', 'debt', 'pulse', 'scoring']);
  const key = rulesSections().filter((s) => s.key);
  assert.equal(key.length, 1);
  assert.equal(key[0]!.id, 'networks');
  assert.match(key[0]!.title, /main way to win/);
});

test('S29 rules card: every figure is the engine’s — ×1.25, ₡31 a round, 25% cap, cash tiers, 50% opening, City Pulse, 12 rounds', () => {
  const t = text();
  assert.equal(networkYieldText(), '₡31');
  for (const s of ['×1.25', '₡31 at the end of every round', 'more than 25% of your cash', '₡125, ₡250 or ₡400', 'at most one district', 'starting at 50% of its price', 'rounds 4, 7 and 10', '×1.5', '×0.6', 'a round ahead', 'After 12 rounds, the highest net worth wins', 'Nobody is ever knocked out', '(50% while pledged)', '− debt']) assert.ok(t.includes(s), `mentions “${s}”`);
  assert.ok(!t.includes('₵'), 'the game’s own currency sign (₡), not v0.1’s ₵');
});

test('S29 first run: shown until dismissed, remembered like mute and theme; an unreadable store never opens it or throws', () => {
  const data = new Map<string, string>();
  const store = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
  assert.equal(shouldShowRulesOnFirstRun(store), true);
  writeRulesSeen(store);
  assert.equal(data.get(RULES_SEEN_STORAGE_KEY), '1');
  assert.equal(shouldShowRulesOnFirstRun(store), false);
  const broken = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(shouldShowRulesOnFirstRun(broken), false);
  assert.doesNotThrow(() => writeRulesSeen(broken));
  assert.equal(shouldShowRulesOnFirstRun(null), false);
});

test('S29: with browser storage blocked (reading window.localStorage / sessionStorage throws), nothing throws at start-up', () => {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of ['localStorage', 'sessionStorage']) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, {
      configurable: true,
      get() {
        throw new Error('SecurityError: The operation is insecure.');
      },
    });
  }
  try {
    assert.equal(readMuted(), false);
    assert.equal(readThemePref(), 'system');
    assert.equal(shouldShowRulesOnFirstRun(), false);
    assert.doesNotThrow(() => writeMuted(true));
    assert.doesNotThrow(() => writeThemePref('dark'));
    assert.doesNotThrow(() => writeRulesSeen());
    const tokens = createSessionStorageTokenStore();
    tokens.set('t');
    assert.equal(tokens.get(), 't', 'falls back to memory');
  } finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as Record<string, unknown>)[k];
    }
  }
});

test('S29 createMatch: always a new room via the client’s create (never joinOrCreate), attached to the session', async () => {
  const calls: string[] = [];
  const room: RoomLike = { roomId: 'r1', sessionId: 's1', reconnection: { enabled: true }, send: () => undefined, onMessage: () => undefined, onLeave: () => undefined, leave: async () => 0 };
  const client: ClientLike = {
    joinOrCreate: async () => {
      calls.push('joinOrCreate');
      return room;
    },
    joinById: async () => room,
    create: async (name, options) => {
      calls.push(`create:${name}:${JSON.stringify(options)}`);
      return room;
    },
  };
  const session = new ClientSession({ tokenStore: createMemoryTokenStore() });
  assert.equal(await createMatch(client, session, { displayName: 'Ana' }), room);
  assert.deepEqual(calls, ['create:match:{"displayName":"Ana"}']);
  await assert.rejects(createMatch({ joinOrCreate: client.joinOrCreate, joinById: client.joinById }, session));
});

test('S29 Quick match: one button on the landing screen; the existing protocol — READY then START with bots — no ready toggle', () => {
  const lobby = fn('Lobby');
  assert.match(lobby, /className="action-button primary quick-match-button" onClick=\{onQuickMatch\}/);
  assert.match(lobby, /Play with friends/);
  assert.match(lobby, /Ready up/, 'the friends path is unchanged');
  assert.match(lobby, /Start with bots/);
  const appFn = fn('App');
  assert.match(appFn, /\(quick \? createMatch : joinMatch\)\(client, session, \{ displayName \}\)/);
  assert.match(appFn, /if \(quick\) \{\s*joined\.send\('READY', \{ ready: true \}\);\s*joined\.send\('START', \{ fillWithBots: true \}\);/);
  assert.match(appFn, /if \(roomRef\.current && ownLobby\) \{\s*sendReady\(true\);\s*sendStartWithBots\(\);/, 'alone in your own lobby: start it as it is');
});

test('S29 rules card: a "?" in the lobby and the match top bar; a modal dialog that Escape closes', () => {
  assert.match(fn('Lobby'), /\{onOpenRules && <RulesButton onClick=\{onOpenRules\} \/>\}/);
  assert.match(fn('TopBar'), /\{onOpenRules && <RulesButton onClick=\{onOpenRules\} \/>\}/);
  const card = fn('RulesCard');
  assert.match(card, /role="dialog" aria-modal="true" aria-labelledby="rules-title"/);
  assert.match(card, /e\.key === 'Escape'/);
  assert.match(fn('App'), /useState<boolean>\(\(\) => shouldShowRulesOnFirstRun\(\)\)/);
  assert.match(fn('App'), /setRulesOpen\(false\);\s*writeRulesSeen\(\);/);
});
