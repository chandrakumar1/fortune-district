/**
 * S17 — the moments: network completion, rent (with the 25% cap split), purchase/development, the match-end reveal,
 * and sound with a persistent mute. The facts are pure (moments.ts, controls.ts) and tested directly; the Phaser and
 * React wiring is checked at source level (no canvas or DOM under node:test), like the other UI guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { REVEAL_STEP_MS, latestPaymentMoment, newlyCompletedNetworks, paymentSplitText, revealedCount } from '../src/adapters/moments.ts';
import type { NetworkTileFacts } from '../src/adapters/moments.ts';
import { MUTE_STORAGE_KEY, readMuted, writeMuted } from '../src/ui/controls.ts';
import { AudioController } from '../src/game/audio.ts';
import type { GameEvent } from '../src/engine.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');
const scene = read('game/BoardScene.ts');
const app = read('App.tsx');
const fnIn = (text: string, name: string): string => {
  const start = text.indexOf(name);
  assert.ok(start >= 0, `${name} exists`);
  const next = text.indexOf('\n  #', start + 10);
  const nextTop = text.indexOf('\nfunction ', start + 10);
  const ends = [next, nextTop].filter((n) => n > 0);
  return text.slice(start, ends.length ? Math.min(...ends) : undefined);
};

let seq = 100;
const ev = (e: Record<string, unknown>): GameEvent => ({ seq: seq++, ...e }) as unknown as GameEvent;

// --- rent ----------------------------------------------------------------------------------------------------------

test('S17 rent: a plain landing payment — paid in full, nothing owed', () => {
  const m = latestPaymentMoment([ev({ type: 'PLAYER_MOVED', player: 'p2' }), ev({ type: 'INCOME_PAID', payer: 'p2', owner: 'p1', tileIndex: 5, amount: 80 })])!;
  assert.deepEqual({ payer: m.payer, owner: m.owner, tileIndex: m.tileIndex, paid: m.paid, owed: m.owed, toDebt: m.toDebt }, { payer: 'p2', owner: 'p1', tileIndex: 5, paid: 80, owed: 0, toDebt: 0 });
  assert.equal(paymentSplitText(m), 'Paid ₡80');
});

test('S17 rent: the 25% cap split — paid now, the rest owed, and later what became debt ("Paid ₡80 · ₡163 to debt")', () => {
  const landing = [ev({ type: 'INCOME_PAID', payer: 'p2', owner: 'p1', tileIndex: 5, amount: 80 }), ev({ type: 'OBLIGATION_OPENED', payer: 'p2', owedTo: 'p1', tileIndex: 5, amountRemaining: 163 })];
  const open = latestPaymentMoment(landing)!;
  assert.equal(open.seq, landing[0]!.seq, 'anchored on the landing\'s first event');
  assert.equal(paymentSplitText(open), 'Paid ₡80 · ₡163 still owed');
  const settled = latestPaymentMoment([...landing, ev({ type: 'DEBT_RECORDED', player: 'p2', owedTo: 'p1', tileIndex: 5, amount: 163 }), ev({ type: 'OBLIGATION_SETTLED', payer: 'p2', owedTo: 'p1', tileIndex: 5 })])!;
  assert.equal(settled.seq, open.seq, 'the same moment, now settled');
  assert.equal(paymentSplitText(settled), 'Paid ₡80 · ₡163 to debt');
});

test('S17 rent: a payer with no cash pays nothing on the spot — the moment still exists (owed only)', () => {
  const m = latestPaymentMoment([ev({ type: 'OBLIGATION_OPENED', payer: 'p3', owedTo: 'p1', tileIndex: 9, amountRemaining: 120 })])!;
  assert.equal(m.paid, 0);
  assert.equal(m.owed, 120);
  assert.equal(m.owner, 'p1');
});

test('S17 rent: always the latest landing', () => {
  const m = latestPaymentMoment([ev({ type: 'INCOME_PAID', payer: 'p2', owner: 'p1', tileIndex: 5, amount: 80 }), ev({ type: 'INCOME_PAID', payer: 'p1', owner: 'p4', tileIndex: 12, amount: 40 })])!;
  assert.equal(m.payer, 'p1');
  assert.equal(m.paid, 40);
  assert.equal(latestPaymentMoment([ev({ type: 'TURN_ENDED', player: 'p1' })]), null);
});

// --- network completion -----------------------------------------------------------------------------------------------

const tile = (tileIndex: number, ownerId: string | null, completedNetwork: boolean, network: NetworkTileFacts['network'] = 'Industry'): NetworkTileFacts => ({ tileIndex, network, ownerId, completedNetwork });

test('S17 networks: a network that just became complete is reported once, with its owner and its three tiles', () => {
  const before = [tile(1, 'p1', false), tile(2, 'p1', false), tile(3, null, false), tile(4, 'p2', false, 'Living')];
  const after = [tile(1, 'p1', true), tile(2, 'p1', true), tile(3, 'p1', true), tile(4, 'p2', false, 'Living')];
  assert.deepEqual(newlyCompletedNetworks(before, after), [{ network: 'Industry', owner: 'p1', tiles: [1, 2, 3] }]);
  assert.deepEqual(newlyCompletedNetworks(after, after), [], 'not again on the next update');
  const takenOver = after.map((t) => (t.network === 'Industry' ? { ...t, ownerId: 'p3' } : t));
  assert.deepEqual(newlyCompletedNetworks(after, takenOver).map((n) => n.owner), ['p3'], 'a new owner completing it is a new moment');
});

// --- match end ---------------------------------------------------------------------------------------------------------

test('S17 match end: 4th, then 3rd, then 2nd, then the winner — REVEAL_STEP_MS (~400 ms) apart', () => {
  assert.equal(REVEAL_STEP_MS, 400);
  assert.deepEqual([0, 399, 400, 800, 1200, 5000].map((t) => revealedCount(4, t)), [1, 1, 2, 3, 4, 4]);
  assert.equal(revealedCount(0, 1000), 0);
  const panel = fnIn(app, 'function MatchResultPanel(');
  assert.match(panel, /revealed=\{i >= total - shown\}/, 'counted from the bottom of the ranking: last place first');
  assert.match(panel, /onClick=\{\(\) => setSkipped\(true\)\}/, 'a click shows everything at once');
  assert.match(panel, /useState\(\(\) => prefersReducedMotion\(\)\)/, 'reduced motion: the final standings straight away');
  assert.match(panel, /onWinnerRevealed\?\.\(\)/, 'the winner\'s reveal cues the victory sound');
  assert.match(read('theme.css'), /\.result-entry\.is-pending \{\s*visibility: hidden;/, 'rows keep their space while hidden — no reflow');
});

// --- sound + mute --------------------------------------------------------------------------------------------------------

test('S17 sound: dice settle, purchase, rent, network complete and victory — synthesized, silent (and safe) before any user gesture or while muted', () => {
  const audio = new AudioController();
  for (const play of ['playDiceSettle', 'playPurchase', 'playRent', 'playNetworkComplete', 'playVictory'] as const) {
    assert.equal(typeof audio[play], 'function');
    assert.doesNotThrow(() => audio[play]());
  }
  audio.setMuted(true);
  assert.equal(audio.muted, true);
  assert.ok(!/new Audio\(|\.mp3|\.ogg|\.wav/.test(read('game/audio.ts')), 'no audio files at all — every sound is generated');
});

test('S17 mute: the choice persists per browser, and storage failures never break it', () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(readMuted(storage), false, 'sound on by default');
  writeMuted(true, storage);
  assert.equal(store.get(MUTE_STORAGE_KEY), '1');
  assert.equal(readMuted(storage), true);
  const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
  assert.equal(readMuted(broken), false);
  assert.doesNotThrow(() => writeMuted(true, broken));
  assert.match(app, /const \[muted, setMuted\] = useState<boolean>\(\(\) => readMuted\(\)\);/);
  assert.match(app, /useEffect\(\(\) => writeMuted\(muted\), \[muted\]\);/);
  assert.match(fnIn(app, 'function TopBar('), /className=\{`mute-toggle\$\{muted \? ' is-muted' : ''\}`\} aria-pressed=\{muted\}/);
});

// --- board wiring ---------------------------------------------------------------------------------------------------------

test('S17 board: the network beat dims the board, joins the three tiles, announces "<NETWORK> NETWORK COMPLETE", and holds the game for ~1 s', () => {
  assert.match(scene, /export const NETWORK_BEAT_MS = 1000;/);
  const beat = fnIn(scene, '  #playNetworkBeat(network');
  assert.match(beat, /`\$\{network\.toUpperCase\(\)\} NETWORK COMPLETE`/);
  assert.match(beat, /links\.lineBetween\(a\.x, a\.y, b\.x, b\.y\)/, 'the three tiles are connected');
  assert.match(beat, /this\.#beatActive = true;/);
  assert.match(beat, /this\.time\.delayedCall\(NETWORK_BEAT_MS, end\)/);
  assert.match(beat, /if \(this\.#reducedMotion\) return; \/\/ the same picture, held still/);
  assert.match(fnIn(scene, '#presentationBusy(): boolean'), /\|\| this\.#beatActive;/, 'holds the S10 landing gate while it plays');
});

test('S17 board: moments wait for the pawn, play one at a time, and are all skippable (click/tap or Escape)', () => {
  assert.match(scene, /this\.#pendingMoments\.length > 0 && !this\.#movementBusy\(\) && !this\.#beatActive/);
  assert.match(scene, /this\.input\.on\('pointerdown', this\.#skipMoments, this\);/);
  assert.match(scene, /if \(e\.key === 'Escape'\) this\.#skipMoments\(\);/);
  assert.match(fnIn(scene, '#skipMoments(): void'), /t\.complete\(\)[\s\S]*this\.#endBeat\?\.\(\)/);
  assert.match(fnIn(scene, '#handleHidden = '), /this\.#skipMoments\(\);/, 'a hidden tab never leaves the beat holding the game');
});

test('S17 board: every one-off moment animation is capped at 600 ms (the network beat aside)', () => {
  const durations = [...scene.matchAll(/this\.#momentTween\(\{[^\n]*?duration: (\d+)/g)].map((m) => Number(m[1]));
  assert.ok(durations.length >= 10, `moment tweens found (${durations.length})`);
  for (const d of durations) assert.ok(d <= 600, `${d} ms > 600`);
  for (const holdYoyo of scene.matchAll(/this\.#momentTween\(\{[^\n]*?duration: (\d+), hold: (\d+), yoyo: true/g)) {
    assert.ok(Number(holdYoyo[1]) * 2 + Number(holdYoyo[2]) <= 600, 'in + hold + out ≤ 600 ms');
  }
});

test('S17 board: rent pulses the tile and shows the amount, or the cap split; the sound only when it involves you', () => {
  const pay = fnIn(scene, '  #playPaymentMoment(payment');
  assert.match(pay, /if \(payment\.involvesMe\) this\.#audio\.playRent\(\);/);
  assert.match(pay, /payment\.owed > 0 \? paymentSplitText\(payment\) : `\+₡\$\{payment\.paid/);
  assert.match(read('game/boardData.ts'), /payment: display\.paymentMoment/);
});

test('S17 board: a bought tile takes its owner\'s colour decisively (a flood that settles into a stronger tint), and development grows a structure', () => {
  // S25: the tint strengths live in the board's theme table; the light theme keeps S17's 0.18 / 0.28.
  assert.match(scene, /graphics\.fillStyle\(ownerColor, tile\.completedNetwork \? COLOR\.ownerTintComplete : COLOR\.ownerTint\);/);
  assert.match(read('game/boardStyles.ts'), /const LIGHT_COLOR = \{[\s\S]*?ownerTint: 0\.18,[\s\S]*?ownerTintComplete: 0\.28,/);
  const purchase = fnIn(scene, '#animateTilePurchase(tile: BoardTileRenderData): void {');
  assert.match(purchase, /flood\.fillStyle\(ownerColor, 1\)/);
  const towers = fnIn(scene, '  #buildDevelopmentPips(level');
  assert.match(towers, /const h = unit \* \(1\.4 \+ i \* 0\.9\);/, 'each level a taller tower');
  assert.match(fnIn(scene, '#animateTileUpgrade(tile: BoardTileRenderData): void {'), /scaleY: \{ from: 0, to: 1 \}/, 'the new tower grows from the ground');
});

test('S17 rent travel: from the payer\'s card to the owner\'s, after the pawn arrives, skippable, and not under reduced motion', () => {
  const flight = fnIn(app, 'function PaymentFlight(');
  assert.match(flight, /if \(!pm \|\| held \|\| me === null \|\| pm\.seq === seenRef\.current\) return;/);
  assert.match(flight, /prefersReducedMotion\(\)\) return;/);
  assert.match(flight, /document\.querySelector\(`\[data-player-id="\$\{pm\.payer\}"\]`\)/);
  assert.match(flight, /window\.addEventListener\('pointerdown', skip\);/);
  assert.match(app, /const PAYMENT_FLIGHT_MS = 550;/);
  assert.match(app, /<PaymentFlight display=\{display\} held=\{landingPending\} \/>/);
  assert.match(fnIn(app, 'function YieldResultBanner('), /paymentSplitText\(pm, CURRENCY_SYMBOL\)/, 'the split is spelled out in the payment banner too');
});
