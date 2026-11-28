/**
 * S15 — UI fixes from real play: the develop list is never silently cut off; network progress sits at the top of the
 * left panel and points at the missing district on the board; auction bid steps match the economy; a gentle low-time
 * warning on the timer; and the side panels fit 1280×800 / 1440×900 without scrolling — only genuinely long lists
 * (history, districts, develop rows, several offers) scroll, each inside its own area. Source-level checks (no DOM or
 * layout engine under node:test); the fit itself was measured in a real browser.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { BID_STEPS, LOW_TIME_SECONDS, isLowTime } from '../src/ui/controls.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const app = readFileSync(resolve(src, 'App.tsx'), 'utf8');
const css = readFileSync(resolve(src, 'theme.css'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};
/** Every rule body for an exact selector, joined (later rules override earlier ones). */
const rules = (selector: string): string => {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...css.matchAll(new RegExp(`(^|\\n)${esc}\\s*\\{([^}]*)\\}`, 'g'))].map((m) => m[2]).join('\n');
};

// --- 4. bid steps ----------------------------------------------------------------------------------------------------

test('S15 bids: steps of +10 / +25 / +50 / +100, a reset to the minimum, and an exact entry', () => {
  assert.deepEqual([...BID_STEPS], [10, 25, 50, 100]);
  const bid = fn('AuctionBidControl');
  assert.match(bid, /BID_STEPS\.map\(\(step\) =>/);
  assert.match(bid, /onClick=\{\(\) => setAmount\(clamp\(finalAmount \+ step\)\)\}/, 'each step raises the current (clamped) bid');
  assert.match(bid, /aria-label="Reset to the minimum bid" onClick=\{\(\) => setAmount\(minimumBid\)\}/);
  assert.match(bid, /aria-label="Your bid amount"[\s\S]*?step=\{1\}/, 'exact entry, any whole amount');
  assert.match(bid, /onSubmit\(finalAmount\)/, 'the submitted amount is still clamped to [minimum, cash]');
});

// --- 5. low-time warning -------------------------------------------------------------------------------------------

test('S15 timer (S18c: threshold 5 → 3 s, matching the auction panel): the low-time state starts at 3 seconds and ends at 0', () => {
  assert.equal(LOW_TIME_SECONDS, 3);
  assert.equal(isLowTime(null), false);
  assert.equal(isLowTime(6), false);
  assert.equal(isLowTime(5), false, 'the auction clock\'s reset value is not a warning');
  assert.equal(isLowTime(4), false);
  assert.equal(isLowTime(3), true);
  assert.equal(isLowTime(1), true);
  assert.equal(isLowTime(0), false, 'expired — nothing left to warn about');
});

test('S15 timer: a colour shift and a slow pulse — no layout change, and none under reduced motion', () => {
  assert.match(fn('TopBar'), /className=\{`topbar-timer\$\{isLowTime\(remainingSeconds\) \? ' is-low' : ''\}`\}/);
  const low = rules('.topbar-timer.is-low');
  assert.match(low, /color:\s*var\(--low-time\)/);
  assert.match(low, /animation:\s*timer-low-pulse 1\.2s ease-in-out infinite/);
  assert.match(css, /@keyframes timer-low-pulse\s*\{[^}]*opacity[^}]*transform: scale/, 'opacity + transform only');
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)\s*\{\s*\.topbar-timer\.is-low \{ animation: none; \}/);
});

// --- 2/3. network progress -----------------------------------------------------------------------------------------

test('S15 networks: "Your networks" is the first thing in the left panel after net worth — above the players and districts', () => {
  const panel = fn('PlayerPanel');
  const at = (s: string) => panel.indexOf(s);
  assert.ok(at('<NetworkProgress display={display} />') > at('hero-value'), 'after net worth');
  assert.ok(at('<NetworkProgress display={display} />') < at('<ul className="player-list">'), 'before the player cards');
  assert.ok(at('<NetworkProgress display={display} />') < at('districts-section'), 'before the district list');
});

test('S15 networks: each "2 of 3" row names the missing district and its holder, highlights it on the board on hover, and selects it on click', () => {
  const np = fn('NetworkProgress');
  assert.match(np, /2 of 3 — \{n\.network\}/);
  assert.match(np, /Needs <strong>\{missing\?\.name/);
  assert.match(np, /owned by \$\{nameOf\(n\.missingOwner\)\}` : 'unowned'/);
  assert.match(np, /onMouseEnter=\{\(\) => focus\?\.hover\(n\.missing\)\}/);
  assert.match(np, /onClick=\{\(\) => focus\?\.select\(n\.missing\)\}/);
  assert.match(np, /onKeyDown=/, 'keyboard reachable');
  const screen = fn('MatchScreen');
  assert.match(screen, /const hoveredDevelopTile = developHover \?\? networkHover;/, 'feeds the same board highlight as the develop list');
  assert.match(screen, /const tileFocus = useMemo\(\(\) => \(\{ hover: setNetworkHover, select: setSelectedTileIndex \}\), \[\]\);/);
  assert.match(screen, /<TileFocusContext\.Provider value=\{tileFocus\}>/);
});

// --- 1. develop list ---------------------------------------------------------------------------------------------------

test('S15 develop: the list takes the space left, scrolls inside itself, and a "N more" cue says how many rows are below (and scrolls to them)', () => {
  const dl = fn('DevelopList');
  assert.match(dl, /setHiddenBelow\(/);
  assert.match(dl, /onScroll=\{onScroll\}/);
  assert.match(dl, /new ResizeObserver\(fit\)/, 'S35: re-fitted (row size, then the cue) whenever the list\'s space changes');
  assert.match(dl, /\{hiddenBelow > 0 && \(\s*<button type="button" className="develop-more"/);
  assert.match(dl, /▾ \{hiddenBelow\} more/);
  assert.match(rules('.action-panel .develop-section'), /flex:\s*0 1 auto;/, 'shrinks to the space left');
  assert.match(rules('.action-panel .develop-section.has-more'), /padding-bottom:\s*22px;/, 'the cue has its own strip — it never covers a row (S35: reserved only while the list overflows)');
  assert.match(rules('.action-panel .develop-section.is-long'), /min-height:\s*128px;/, 'a long list always shows at least two rows');
  assert.match(rules('.action-panel .develop-list'), /overflow-y|min-height:\s*0/);
  assert.match(rules('.action-panel .develop-reason'), /position:\s*absolute;/, 'the disabled reason overlays — no height change');
});

// --- 6. fit ------------------------------------------------------------------------------------------------------------

test('S15 fit: the side panels never need to scroll — only the district list, the develop list, several offers and the history do', () => {
  assert.match(rules('.action-panel > *'), /flex-shrink:\s*0;/, 'action panel blocks keep their size…');
  assert.match(rules('.districts-section'), /flex:\s*1 1 auto;[\s\S]*min-height:\s*0;/, '…the district list takes what is left of the left panel');
  assert.match(rules('.player-panel .property-list'), /overflow-y:\s*auto;/);
  assert.match(rules('.action-panel .trades-section.is-multi'), /overflow-y:\s*auto;/, 'two or more offers share one scroll area');
  assert.match(rules('.action-panel .trades-section.is-multi'), /max-height:\s*46%;/, 'capped at about half the panel');
  assert.match(rules('.history-rail-text'), /white-space:\s*nowrap;[\s\S]*text-overflow:\s*ellipsis;/, 'one line per history entry');
  assert.match(rules('.history-rail'), /flex:\s*0 0 28%;/, 'the history keeps a fixed share (S10), now 28%');
  assert.match(rules('.app-shell'), /height:\s*100vh;/, 'S10 fixed page height intact');
});

test('S15 fit: compact forms of the bulkiest blocks — a one-line "Landed on" strip, an offer that cannot be answered yet, and the form\'s offer summary', () => {
  assert.match(app, /compact=\{contextIsLanded\}/);
  assert.match(fn('PropertyContextCard'), /if \(compact\) \{[\s\S]*?className="context-card is-compact"/);
  assert.match(fn('IncomingOfferCard'), /const waiting = !canAccept && !canDecline;/);
  assert.match(rules('.trade-card-incoming.is-waiting .trade-sides,\n.trade-card-incoming.is-waiting .trade-completions,\n.trade-card-incoming.is-waiting .trade-completion-none'), /display:\s*none;/);
  assert.match(fn('ActionPanel'), /\{showTradeForm \? <TradesSummary display=\{display\} \/> : <TradesSection display=\{display\} onCommand=\{onCommand\} \/>\}/);
});
