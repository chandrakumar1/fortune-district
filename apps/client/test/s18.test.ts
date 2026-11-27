/**
 * S18 (client items): every money transfer between the viewer and another player is spelled out ("Bot 2 paid you
 * ₡80" / "You paid Bot 2 ₡80"); sound starts on the first user gesture anywhere (not the first roll); and the results
 * screen leads back to the main menu. The facts are pure and tested directly; the wiring is checked at source level.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { moneyMoveText, moneyMoves } from '../src/adapters/moments.ts';
import { AudioController, installAudioUnlock, primeAudio, resetSharedAudioForTests } from '../src/game/audio.ts';
import type { GameEvent } from '../src/engine.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');
const app = read('App.tsx');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};

let seq = 1;
const ev = (e: Record<string, unknown>): GameEvent => ({ seq: seq++, ...e }) as unknown as GameEvent;

// --- 3. money notifications ------------------------------------------------------------------------------------------

test('S18 money: rent, trade cash (either side) and rescue payments toward rent owed are transfers between players; bank payments are not', () => {
  const moves = moneyMoves([
    ev({ type: 'INCOME_PAID', payer: 'p2', owner: 'p1', tileIndex: 5, amount: 80 }),
    ev({ type: 'DISTRICT_PURCHASED', player: 'p1', tileIndex: 7, price: 250 }),
    ev({ type: 'TRADE_RESOLVED', tradeId: 1, proposer: 'p1', counterparty: 'p3', give: { districts: [2], cash: 125 }, receive: { districts: [9], cash: 0 } }),
    ev({ type: 'TRADE_RESOLVED', tradeId: 2, proposer: 'p4', counterparty: 'p1', give: { districts: [3], cash: 0 }, receive: { districts: [], cash: 250 } }),
    ev({ type: 'OBLIGATION_OPENED', payer: 'p1', owedTo: 'p2', tileIndex: 11, amountRemaining: 163 }),
    ev({ type: 'DISTRICT_PLEDGED', player: 'p1', tileIndex: 4, pledgeValue: 62, appliedToObligation: 62 }),
    ev({ type: 'PASSIVE_YIELD_PAID', player: 'p1', network: 'Living', amount: 31 }),
  ]);
  assert.deepEqual(moves.map((m) => [m.from, m.to, m.amount, m.reason]), [
    ['p2', 'p1', 80, 'rent'],
    ['p1', 'p3', 125, 'trade'],
    ['p1', 'p4', 250, 'trade'],
    ['p1', 'p2', 62, 'owed'],
  ]);
});

test('S18 money: the message is from the viewer\'s side — "Bot 2 paid you ₡80" / "You paid Bot 2 ₡80" — and nothing for transfers between others', () => {
  const [rent] = moneyMoves([ev({ type: 'INCOME_PAID', payer: 'p2', owner: 'p1', tileIndex: 5, amount: 80 })]);
  const name = (id: string) => (id === 'p2' ? 'Bot 2' : id);
  const tile = () => 'Foundry';
  assert.deepEqual(moneyMoveText(rent!, 'p1', name, tile), { text: 'Bot 2 paid you ₡80', detail: 'rent · Foundry', gain: true });
  assert.deepEqual(moneyMoveText(rent!, 'p2', (id) => (id === 'p1' ? 'Bot 1' : id), tile), { text: 'You paid Bot 1 ₡80', detail: 'rent · Foundry', gain: false });
  assert.equal(moneyMoveText(rent!, 'p3', name, tile), null);
});

test('S18 money wiring: each transfer toasts once (never replayed on mount); rent waits for the pawn; a fixed overlay', () => {
  const toasts = fn('MoneyToasts');
  assert.match(toasts, /const seenRef = useRef<number>\(moves\.length > 0 \? moves\[moves\.length - 1\]!\.seq : -1\);/);
  assert.match(toasts, /if \(m\.reason === 'rent' && held\) break;/);
  assert.match(toasts, /setTimeout\(\(\) => setToasts\(\(current\) => current\.slice\(1\)\), TOAST_MS\)/);
  assert.match(app, /<MoneyToasts display=\{display\} held=\{landingPending\} \/>/);
  assert.match(read('theme.css'), /\.money-toasts \{\s*position: fixed;/);
  assert.match(read('adapters/sessionDisplay.ts'), /moneyMoves\(state\.eventLog\)\.filter\(\(m\) => m\.from === view\.viewer \|\| m\.to === view\.viewer\)/);
});

// --- 4. sound on start ---------------------------------------------------------------------------------------------------

class FakeAudioContext {
  static created = 0;
  state: 'suspended' | 'running' = 'suspended';
  currentTime = 0;
  destination = {};
  oscillators = 0;
  constructor() {
    FakeAudioContext.created++;
  }
  resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
  createOscillator() {
    this.oscillators++;
    return { type: 'sine', frequency: { value: 0 }, connect() {}, start() {}, stop() {} };
  }
  createGain() {
    return { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
  }
}

test('S18 sound: the first gesture anywhere starts the shared audio context — so the very first dice settle plays, with no board click needed', () => {
  resetSharedAudioForTests();
  const listeners = new Map<string, () => void>();
  installAudioUnlock({ addEventListener: (type: string, cb: EventListenerOrEventListenerObject) => void listeners.set(type, cb as () => void) });
  assert.deepEqual([...listeners.keys()].sort(), ['keydown', 'pointerdown', 'touchstart']);
  const g = globalThis as unknown as { window?: unknown };
  const had = 'window' in g;
  const prev = g.window;
  g.window = { AudioContext: FakeAudioContext };
  try {
    const audio = new AudioController();
    audio.playDiceSettle();
    listeners.get('pointerdown')!(); // e.g. the lobby's "Start with bots" click
    const ctx = primeAudio(g.window as Window & typeof globalThis) as unknown as FakeAudioContext;
    assert.equal(ctx.state, 'running');
    assert.equal(FakeAudioContext.created, 1, 'one shared context');
    audio.playDiceSettle(); // never unlock()-ed by the board — it still plays
    assert.equal(ctx.oscillators, 1);
    audio.setMuted(true);
    audio.playDiceSettle();
    assert.equal(ctx.oscillators, 1, 'muted: silent');
  } finally {
    if (had) g.window = prev;
    else delete g.window;
    resetSharedAudioForTests();
  }
  assert.match(read('main.tsx'), /installAudioUnlock\(\);/);
});

// --- 5. back to the main menu ----------------------------------------------------------------------------------------------

test('S18 match end: "Back to main menu" leaves the finished room (and its rejoin token) and joins a fresh lobby', () => {
  assert.match(app, /\}, \[connection\]\);/, 'the connection effect re-runs');
  const back = app.slice(app.indexOf('const backToLobby = () => {'), app.indexOf('const backToLobby = () => {') + 260);
  assert.match(back, /sessionRef\.current\?\.clearRejoinToken\(\);/);
  assert.match(back, /setConnection\(\(c\) => c \+ 1\);/);
  const panel = fn('MatchResultPanel');
  assert.match(panel, /\{winnerShown && onBackToLobby && \(/);
  assert.match(panel, /Back to main menu/);
  assert.match(app, /\{connectError && display\?\.gamePhase === 'ended' && \(/, 'also offered after the server closes the finished room');
});
