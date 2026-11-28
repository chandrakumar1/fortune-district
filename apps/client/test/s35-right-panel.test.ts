/**
 * S35 — the right panel never hides the numbers that matter: a trade card cuts nothing (no ellipsis anywhere in it;
 * a district's level and price are each kept whole), and every develop row shows without interaction — rows go
 * compact, then one line each, before the list would ever need to scroll.
 *
 * Source-level, like the other React tests here (no DOM). The live check (scratchpad, seeded match) measured: nothing
 * cut in the card at 1280×800 and 1440×900 in both themes, even with a 24-character name; with an offer showing,
 * every develop row visible up to 5 rows at 1280×800 and 8 at 1440×900.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';
import { districtFacts, districtValue, valueBreakdown } from '../src/adapters/tradeInsight.ts';
import { applyCommand, createInitialState, developmentCostFor, netWorthFor, pledgeValueFor, projectForPlayer } from '../src/engine.ts';
import type { GameState, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView } from '../src/protocol.ts';

const app = readFileSync(resolve(import.meta.dirname, '..', 'src', 'App.tsx'), 'utf8');
const css = readFileSync(resolve(import.meta.dirname, '..', 'src', 'theme.css'), 'utf8');
const fn = (name: string): string => {
  const start = app.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const next = app.indexOf('\nfunction ', start + 10);
  return app.slice(start, next < 0 ? undefined : next);
};

/** Top-level CSS blocks in file order: each selector of the list, and the body. (Nested @media blocks are skipped.) */
const blocks = (() => {
  const out: { selectors: string[]; body: string; at: number }[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '{') {
      if (depth === 0) {
        const head = css.slice(start, i).replace(/\/\*[\s\S]*?\*\//g, '').trim();
        const end = css.indexOf('}', i);
        if (!head.startsWith('@')) out.push({ selectors: head.split(',').map((s) => s.trim()), body: css.slice(i + 1, end), at: i });
      }
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0) start = i + 1;
    }
  }
  return out;
})();
const declares = (body: string, prop: string, value: string): boolean => new RegExp(`(^|[;\\s])${prop}:\\s*${value}\\s*;`).test(body);

test('S35 no ellipsis in trade card values: every line wraps; level and price are each whole; the tier word is gone', () => {
  // The district card's value line: level and value, each in a piece that never breaks inside itself.
  const card = fn('TradeDistrict');
  assert.match(card, /<span className="trade-district-level">L\{facts\.level\}<\/span>/);
  assert.match(card, /<span className="trade-district-price">\s*<span className="trade-district-worth">worth<\/span> \{CURRENCY_SYMBOL\}\s*\{facts\.value\.toLocaleString\('en-US'\)\}/);
  assert.doesNotMatch(app, /TIER_LABEL/, 'no Entry/Growth/Premium word on the card');
  for (const sel of ['.trade-district-level', '.trade-district-price']) {
    assert.ok(blocks.some((b) => b.selectors.includes(sel) && declares(b.body, 'white-space', 'nowrap')), `${sel} is kept whole`);
  }

  // Every trade-card rule that ever ellipsised is overridden later in the file to wrap instead — and no other one
  // ellipsises. (A new ellipsis on a trade element fails here until it is made to wrap.)
  const ellipsised = blocks.filter((b) => declares(b.body, 'text-overflow', 'ellipsis')).flatMap((b) => b.selectors.filter((s) => /\.trade-/.test(s)).map((s) => ({ s, at: b.at })));
  assert.deepEqual([...new Set(ellipsised.map((e) => e.s))].sort(), ['.action-panel .trade-expiry', '.trade-district-meta', '.trade-district-name', '.trade-party-name']);
  for (const { s, at } of ellipsised) {
    const fix = blocks.find((b) => b.at > at && b.selectors.includes(s) && declares(b.body, 'text-overflow', 'clip') && declares(b.body, 'white-space', 'normal') && declares(b.body, 'overflow-wrap', 'anywhere'));
    assert.ok(fix, `${s}: overridden later to wrap (white-space: normal; overflow-wrap: anywhere; text-overflow: clip)`);
  }
  // The party label (dot, name, verb) wraps too, rather than forcing one line.
  const label = blocks.filter((b) => b.selectors.includes('.trade-side-label')).at(-1)!;
  assert.ok(declares(label.body, 'white-space', 'normal'));
});

test('S35 all develop rows render without expansion: normal, then compact, then one line each — the cue only if even that cannot fit', () => {
  const dl = fn('DevelopList');
  // Every option is rendered — never a slice of them.
  assert.match(dl, /\{options\.map\(\(o\) => \{/);
  assert.doesNotMatch(dl, /options\.slice\(|options\.filter\(/);

  // The fit: try compact, then dense, while the list still overflows; only then mark it overflowing (the cue's strip).
  const fit = dl.slice(dl.indexOf('const fit = (): void => {'), dl.indexOf('const onScroll'));
  const order = ["section.classList.remove('is-compact', 'is-dense', 'has-more');", "section.classList.add('is-compact');", "section.classList.add('is-dense');", "if (nowOverflowing) section.classList.add('has-more');"].map((step) => {
    const at = fit.indexOf(step);
    assert.ok(at >= 0, `fit: ${step}`);
    return at;
  });
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'reset → compact → dense → only then the cue');
  assert.match(fit, /setHiddenBelow\(nowOverflowing \? countBelow\(list\) : 0\);/, 'no cue unless the list really overflows');
  assert.match(dl, /\$\{density !== 'normal' \? ' is-compact' : ''\}\$\{density === 'dense' \? ' is-dense' : ''\}\$\{overflowing \? ' has-more' : ''\}/, 'React’s className matches what fit chose');
  assert.match(dl, /useLayoutEffect\(fit, \[options\]\);/);
  assert.match(dl, /new ResizeObserver\(fit\)/);

  // The cue's 22px strip is reserved only while the list overflows — otherwise that room goes to the rows.
  for (const b of blocks.filter((x) => x.selectors.includes('.action-panel .develop-section'))) assert.doesNotMatch(b.body, /padding-bottom/);
  assert.ok(blocks.some((b) => b.selectors.includes('.action-panel .develop-section.has-more') && declares(b.body, 'padding-bottom', '22px')));

  // Compact and dense exist, and shrinking never removes a number: the level, income and cost are never display:none
  // in any develop rule; dense takes only the words "Income" and the network name off screen (screen readers keep them).
  assert.ok(blocks.some((b) => b.selectors.some((s) => s.includes('.develop-section.is-compact .develop-row'))));
  const denseRow = blocks.find((b) => b.selectors.includes('.action-panel .develop-section.is-dense .develop-row'));
  assert.ok(denseRow && declares(denseRow.body, 'flex-direction', 'row'), 'dense: one line per row');
  for (const b of blocks.filter((x) => x.selectors.some((s) => /\.develop-(level|income|cost)\b/.test(s)))) assert.doesNotMatch(b.body, /display:\s*none|visibility:\s*hidden/);
  const hiddenWords = blocks.find((b) => b.selectors.includes('.action-panel .develop-section.is-dense .develop-income-label'));
  assert.ok(hiddenWords && hiddenWords.selectors.includes('.action-panel .develop-section.is-dense .develop-network') && /clip-path:\s*inset\(50%\)/.test(hiddenWords.body), 'visually hidden, not removed');
  assert.match(dl, /<span className="develop-income-label">Income<\/span>/);
  assert.match(dl, /<span className="develop-level">\s*L\{o\.level\} → L\{o\.nextLevel\}\s*<\/span>/, 'the level change sits beside the name');
});

/** What the server's projection does: strip `rng` and `config.seed` (same local copy as session-display.test.ts). */
function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

test('S35 a developed district’s trade card shows price plus development spend (its net-worth value), not the list price', () => {
  const started = applyCommand(createInitialState({ matchId: 'm', seed: 1, players: [{ id: 'p1', displayName: 'Maya' }, { id: 'p2', displayName: 'Ravi' }] }), { type: 'START_MATCH', by: 'host' });
  assert.ok(started.ok);
  const CLOUD = 10; // Technology, premium
  const ARENA = 19; // Culture, premium — pledged
  const ROBOTICS = 6; // Technology, growth — neither
  const spend = developmentCostFor(0) + developmentCostFor(1); // developed to L2, the real way it costs
  const state: GameState = {
    ...started.state,
    ownership: { ...started.state.ownership, [CLOUD]: 'p2', [ARENA]: 'p2', [ROBOTICS]: 'p2' },
    development: { ...started.state.development, [CLOUD]: 2 },
    developmentSpend: { ...started.state.developmentSpend, [CLOUD]: spend },
    pledged: { ...started.state.pledged, [ARENA]: true },
  };

  // What p1's client actually receives and derives — the trade card reads these facts for the district p2 offers.
  const display = deriveSessionDisplay({ connectionState: 'connected', playerId: 'p1', lastRejected: null, envelope: { playerView: toClientView(projectForPlayer(state, 'p1')), presence: { phase: 'playing', creator: 'p1', players: {} }, deadline: null } });
  assert.equal(display.boardOwnership?.[CLOUD]?.developmentSpend, spend, 'the spend reaches the client from the public view');

  const cloud = districtFacts(display.board, display.boardOwnership, CLOUD)!;
  assert.equal(cloud.price, 375);
  assert.equal(cloud.value, 375 + spend, 'price + development spend');
  assert.notEqual(cloud.value, cloud.price, 'never the bare list price for a developed district');
  assert.equal(valueBreakdown(cloud, '₡'), `Worth ₡${375 + spend}: list price ₡375 + ₡${spend} spent developing`);

  const arena = districtFacts(display.board, display.boardOwnership, ARENA)!;
  assert.equal(arena.value, pledgeValueFor(375), 'pledged: half its price');
  assert.equal(valueBreakdown(arena, '₡'), `Worth ₡${pledgeValueFor(375)}: half its ₡375 list price (pledged)`);
  const robotics = districtFacts(display.board, display.boardOwnership, ROBOTICS)!;
  assert.equal(robotics.value, robotics.price, 'undeveloped and unpledged: worth its price');
  assert.equal(districtValue(375, true, 90), pledgeValueFor(375) + 90);

  // Exactly the engine's own count: p2's districts' values add up to netWorthFor's asset + development value.
  const nw = netWorthFor(state, 'p2');
  assert.equal(cloud.value + arena.value + robotics.value, nw.assetValue + nw.developmentValue);

  // And the card shows that value, labelled — never the list price.
  const card = fn('TradeDistrict');
  assert.match(card, /\{facts\.value\.toLocaleString\('en-US'\)\}/);
  assert.doesNotMatch(card, /facts\.price/, 'the list price is not on the card');
  assert.match(card, /title=\{valueBreakdown\(facts, CURRENCY_SYMBOL\)\}/, 'hovering gives the breakdown');
});
