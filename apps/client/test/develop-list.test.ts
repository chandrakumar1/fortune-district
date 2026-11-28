/**
 * S12: every develop row names its district and says what developing it does (name, network, level → level,
 * income → income, cost). An unaffordable district keeps a disabled row with the reason on hover; hovering a row
 * highlights the district on the board; the context card keeps describing the landed tile, visually separate from
 * the list; and the list scrolls inside its own area (S10's fixed layout). The adapter is tested directly; the
 * React/Phaser wiring and the CSS at source level (no DOM or Phaser under node:test), like the other UI guards.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { applyCommand, createInitialState, developmentCostFor, incomeFor, projectForPlayer } from '../src/engine.ts';
import type { DevelopmentLevel, GameState, PlayerId, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView, Envelope } from '../src/protocol.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';
import type { SessionDisplay } from '../src/adapters/sessionDisplay.ts';

const src = resolve(import.meta.dirname, '..', 'src');
const read = (rel: string): string => readFileSync(resolve(src, rel), 'utf8');

function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

function started(): GameState {
  const lobby = createInitialState({ matchId: 'm1', seed: 1, players: [{ id: 'p1', displayName: 'Maya' }, { id: 'p2', displayName: 'Ravi' }] });
  const r = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(r.ok);
  return r.ok ? r.state : lobby;
}

function displayFor(state: GameState, viewer: PlayerId): SessionDisplay {
  const envelope: Envelope = { playerView: toClientView(projectForPlayer(state, viewer)), presence: { phase: 'playing', creator: 'p1', players: {} }, deadline: null };
  const snapshot: SessionSnapshot = { connectionState: 'connected', playerId: viewer, envelope, lastRejected: null };
  return deriveSessionDisplay(snapshot);
}

/** `me` on their action step owning four districts: A at L0, B at L2, C at max (L3), D at L1 — with `cash`. */
function fixture(cash: number, developmentsThisTurn = 0) {
  const s = started();
  const me = s.players[0]!.id;
  const [a, b, c, d] = s.board.filter((t) => t.kind === 'district').map((t) => t.index);
  const levels: Record<number, DevelopmentLevel> = { [a!]: 0, [b!]: 2, [c!]: 3, [d!]: 1 };
  const state: GameState = {
    ...s,
    players: s.players.map((p) => (p.id === me ? { ...p, cash } : p)),
    ownership: { [a!]: me, [b!]: me, [c!]: me, [d!]: me },
    development: { ...s.development, ...levels },
    phase: { kind: 'turn', activePlayer: me, step: { kind: 'actions', developmentsThisTurn } },
  };
  return { state, me, other: s.players[1]!.id, a: a!, b: b!, c: c!, d: d! };
}

// --- the adapter --------------------------------------------------------------------

test('S12 options: one row per developable district — name, network, level → next level, income before → after, cost', () => {
  const { state, me, a, b, d } = fixture(10_000);
  const options = displayFor(state, me).developOptions!;
  assert.deepEqual(options.map((o) => o.tileIndex), [a, b, d], 'board order; the max-level district has no row');
  for (const o of options) {
    const tile = state.board[o.tileIndex]!;
    assert.ok(tile.kind === 'district');
    assert.equal(o.name, tile.name);
    assert.equal(o.network, tile.network);
    assert.equal(o.nextLevel, o.level + 1);
    assert.equal(o.cost, developmentCostFor(o.level));
    assert.equal(o.currentIncome, incomeFor(state, o.tileIndex));
    assert.equal(o.incomeAfter, incomeFor({ ...state, development: { ...state.development, [o.tileIndex]: o.nextLevel } }, o.tileIndex));
    assert.ok(o.incomeAfter > o.currentIncome, 'developing raises income');
    assert.deepEqual(o.command, { type: 'DEVELOP_DISTRICT', by: me, tileIndex: o.tileIndex }, 'affordable → the engine\'s own legal command');
  }
  assert.deepEqual(options.map((o) => [o.level, o.nextLevel]), [[0, 1], [2, 3], [1, 2]]);
});

test('S12 options: a district the player cannot afford keeps its row, with no command (the engine does not offer it)', () => {
  const { state, me, a, b, d } = fixture(150); // L0→L1 costs 90; L1→L2 and L2→L3 cost more
  const options = displayFor(state, me).developOptions!;
  assert.deepEqual(options.map((o) => o.tileIndex), [a, b, d]);
  const byTile = new Map(options.map((o) => [o.tileIndex, o]));
  assert.ok(byTile.get(a)!.command, 'affordable');
  assert.equal(byTile.get(b)!.command, null, `₡${byTile.get(b)!.cost} > ₡150`);
  assert.equal(byTile.get(d)!.command, null, `₡${byTile.get(d)!.cost} > ₡150`);
  // The rows agree exactly with the engine's own legal list.
  const legalDevelops = displayFor(state, me).legalCommandList!.filter((c) => c.type === 'DEVELOP_DISTRICT');
  assert.deepEqual(legalDevelops, options.filter((o) => o.command).map((o) => o.command));
});

test('S12 options: no rows when it is not the viewer\'s action step, or this turn\'s development is used', () => {
  const { state, me, other } = fixture(10_000);
  assert.deepEqual(displayFor(state, other).developOptions, [], 'someone else\'s turn');
  assert.deepEqual(displayFor(fixture(10_000, 1).state, me).developOptions, [], 'DEVELOPMENTS_PER_TURN reached');
  const rollStep: GameState = { ...state, phase: { kind: 'turn', activePlayer: me, step: { kind: 'roll' } } as GameState['phase'] };
  assert.deepEqual(displayFor(rollStep, me).developOptions, [], 'before moving');
});

// --- the panel -------------------------------------------------------------------------

const app = read('App.tsx');
const developList = app.slice(app.indexOf('function DevelopList('), app.indexOf('function BottomBar('));

test('S12 panel: developments are never bare buttons — the generic action list skips them; DevelopList renders the named rows', () => {
  assert.match(app, /descriptors\.filter\(\(d\) => d\.command\.type !== 'DEVELOP_DISTRICT'\)\.map\(/);
  assert.match(app, /\{!landingPending && developOptions\.length > 0 && \(\s*<DevelopList /, 'held while the pawn is still moving (S10)');
  // S35: the level change moved up beside the name (so the income line is never clipped); the network keeps line two.
  for (const part of ['{o.name}', '<span className="develop-network">{o.network}</span>', 'L{o.level} → L{o.nextLevel}', '{o.currentIncome.toLocaleString', '{o.incomeAfter.toLocaleString', '{o.cost.toLocaleString(']) {
    assert.ok(developList.includes(part), `each row shows ${part}`);
  }
  assert.match(developList, /aria-label=\{`Develop \$\{o\.name\} for /, 'the button names its district for assistive tech too');
});

test('S12 panel: an unaffordable row is disabled with the reason ("Need ₡X, you have ₡Y") on hover and as its title', () => {
  assert.match(developList, /cash < o\.cost \? `Need \$\{CURRENCY_SYMBOL\}\$\{o\.cost\}, you have \$\{CURRENCY_SYMBOL\}\$\{cash\}`/);
  assert.match(developList, /disabled=\{disabledReason !== null\}/);
  assert.match(developList, /title=\{disabledReason \?\? undefined\}/);
  assert.match(developList, /<span className="develop-reason"/);
});

test('S12 panel: hovering or focusing a row highlights its district on the board, and the highlight never outlives the row', () => {
  assert.match(developList, /onMouseEnter=\{\(\) => onHover\(o\.tileIndex\)\}/);
  assert.match(developList, /onMouseLeave=\{\(\) => onHover\(null\)\}/);
  assert.match(developList, /onFocus=\{\(\) => onHover\(o\.tileIndex\)\}/);
  assert.match(developList, /if \(!hoveredStillListed\) onHover\(null\);/);
  assert.match(developList, /useEffect\(\(\) => \(\) => onHover\(null\), \[onHover\]\);/);
  assert.match(app, /highlightedTileIndex=\{landingPending \? null : hoveredDevelopTile\}/);
  assert.match(read('game/BoardHost.tsx'), /handleRef\.current\?\.setHighlightedTile\(highlightedTileIndex\);/);
  assert.match(read('game/BoardGame.ts'), /setHighlightedTile: \(tileIndex\) => scene\.setHighlightedTile\(tileIndex\),/);
  const scene = read('game/BoardScene.ts');
  assert.match(scene, /setHighlightedTile\(tileIndex: number \| null\): void \{[\s\S]*?if \(this\.#tilesLayer\) this\.#redrawTiles\(\);/);
  assert.match(scene, /const isHighlighted = tile\.tileIndex === this\.#highlightedTileIndex;/);
});

test('S12 panel: the context card describes the landed tile on the action step — never a development target', () => {
  assert.match(app, /const position = display\.playerPositions\?\.\[display\.playerId\];/);
  assert.match(app, /label=\{contextIsLanded \? 'Landed on' :/);
  assert.ok(!app.includes('contextIsDevelopment'), 'the old "first develop target" card is gone');
});

// --- layout --------------------------------------------------------------------------------

test('S12 layout: the develop list is a separate bordered section that scrolls inside its own area', () => {
  const css = read('theme.css');
  const rule = (sel: string): string => css.match(new RegExp(`(^|\\n)${sel.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))![2]!;
  assert.match(rule('.develop-section'), /border-top:\s*1px solid/);
  assert.match(rule('.develop-list'), /max-height:\s*\d+px;/);
  assert.match(rule('.develop-list'), /overflow-y:\s*auto;/);
  assert.match(rule('.develop-reason'), /visibility:\s*hidden;/, 'revealing the reason never shifts the rows below');
  assert.match(rule('.app-shell'), /(^|\n)\s*height:\s*100vh;/, 'S10 fixed page height intact');
});
