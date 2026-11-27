/**
 * S10: the action panel's landing outcome waits for the pawn, and nothing on screen reflows when a phase changes.
 * The decision is pure (landingGate.ts); the board/React wiring and the layout are checked at source level (no
 * Phaser or DOM under node:test), like the other UI guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { MIN_TUMBLE_MS } from '../src/game/diceTumble.ts';
import { LANDING_GATE_FAILSAFE_MS, isLandingPending } from '../src/game/landingGate.ts';
import { DICE_SETTLE_HOLD_MS, HELD_MOVEMENT_WATCHDOG_MS, MOVE_STEP_MS } from '../src/game/movementGate.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');

// --- the decision -------------------------------------------------------------

test('S10 gate: no move yet → nothing is held', () => {
  assert.equal(isLandingPending(null, null), false);
});

test('S10 gate: a new move is held until the board reports that same move arrived', () => {
  assert.equal(isLandingPending(42, null), true, 'first move of the match, not yet arrived');
  assert.equal(isLandingPending(42, 37), true, 'a newer move than the last arrival');
  assert.equal(isLandingPending(42, 42), false, 'arrived');
});

test('S10 gate: an arrival report for an OLDER move never releases a newer one', () => {
  assert.equal(isLandingPending(50, 42), true);
});

test('S10 gate: the failsafe outlasts the slowest real presentation and the board\'s own watchdog — it only ever catches a stuck board', () => {
  const slowestWalk = MIN_TUMBLE_MS + 260 /* settle wobble */ + DICE_SETTLE_HOLD_MS + 110 /* squash */ + 12 * MOVE_STEP_MS;
  assert.ok(LANDING_GATE_FAILSAFE_MS > slowestWalk, `${LANDING_GATE_FAILSAFE_MS} > ${slowestWalk}`);
  assert.ok(LANDING_GATE_FAILSAFE_MS > HELD_MOVEMENT_WATCHDOG_MS, 'the board resolves a stuck hold itself first');
  assert.ok(LANDING_GATE_FAILSAFE_MS > 3000 + 260 + DICE_SETTLE_HOLD_MS, 'and outlasts the 3 s tumble safety stop path');
});

// --- board → React wiring -----------------------------------------------------

test('S10 wiring: the board reports a move arrived only when nothing about it is still presenting', () => {
  const scene = read('game/BoardScene.ts');
  const busy = scene.match(/#presentationBusy\(\): boolean \{\s*return ([^;]+);/);
  assert.ok(busy, '#presentationBusy exists');
  for (const part of ['this.#tumbling', 'this.#deferredSettleTimer !== null', 'this.#gate.inFlight', 'this.#gate.hasHeld', 'this.#movingTokens.size > 0']) {
    assert.ok(busy[1]!.includes(part), `busy covers ${part}`);
  }
  assert.match(scene, /override update\(\): void \{[\s\S]*?if \(this\.#presentationBusy\(\)\) return;[\s\S]*?this\.#onMoveSettled\?\.\(this\.#lastDiceSeq\);/);
  assert.match(read('game/BoardHost.tsx'), /handle\.setOnMoveSettled\(\(seq\) => onMoveSettledRef\.current\(seq\)\);/);
});

test('S10 wiring: the panel holds every landing outcome while pending — but never the Roll Dice button', () => {
  const app = read('App.tsx');
  assert.match(app, /const landingPending = isLandingPending\(moveSeq, arrivedMoveSeq\);/);
  assert.match(app, /onMoveSettled=\{setArrivedMoveSeq\}/);
  assert.match(app, /setTimeout\(\(\) => setArrivedMoveSeq\(moveSeq\), LANDING_GATE_FAILSAFE_MS\)/, 'the failsafe release');
  for (const held of [
    '{!landingPending && <YieldResultBanner display={display} />}',
    '{!landingPending && isObligated && display.obligation && (',
    '{!landingPending && contextTile && (',
    '{!landingPending && canRespondToAuction && display.auction && display.cash !== null',
    // S22: the action group itself stays mounted (trading is not a landing outcome); its landing outcomes are held one by one.
    '{!landingPending && inAuction && <AuctionLive',
    '{!landingPending && developOptions.length > 0 && (',
    '{!landingPending && descriptors.length === 0 && developOptions.length === 0',
    "{!landingPending && descriptors.filter((d) => d.command.type !== 'DEVELOP_DISTRICT').map(",
    '{!landingPending && canRespondToAuction && display.playerId && display.auction && (',
  ]) assert.ok(app.includes(held), `held while pending: ${held.slice(0, 50)}`);
  assert.ok(app.includes('{rollCommand && (\n        <button type="button" className="action-button primary roll-dice-button"'), 'Roll Dice is not gated');
});

// --- layout never reflows -----------------------------------------------------

test('S10 layout: the page is exactly the viewport, the grid row is fixed, and the history panel has a fixed share', () => {
  const css = read('theme.css');
  const rule = (sel: string): string => css.match(new RegExp(`(^|\\n)${sel.replace('.', '\\.')}\\s*\\{([^}]*)\\}`))![2]!;
  assert.match(rule('.app-shell'), /(^|\n)\s*height:\s*100vh;/, 'height, not just min-height');
  assert.ok(!/min-height:\s*100vh/.test(rule('.app-shell')));
  assert.match(rule('.main-layout'), /grid-template-rows:\s*minmax\(0,\s*1fr\);/);
  assert.match(rule('.history-rail'), /flex:\s*0 0 \d+%;/, 'a fixed basis, not content-sized');
});
