/** Unit tests for the boardData mapping layer (Phase B1). Pure — builds real SessionDisplay values by hand rather than driving a live session, same style as session-display.test.ts. Rewritten for Stage 4 (engine-v2 migration). */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, districtsOf, projectForPlayer } from '../src/engine.ts';
import type { Command, GameState, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView } from '../src/protocol.ts';
import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import { buildBoardRenderData, clampBidAmount, evaluateRollDispatch, isAcquisitionTransition, isFinalRound, isMatchComplete, isPurchaseEligible, isRoundTransition, purchaseConsequence, resolveOwnershipBadge } from '../src/game/boardData.ts';
import type { BoardRenderData, BoardTileRenderData } from '../src/game/boardData.ts';
import { TILE_COUNT } from '../src/game/boardGeometry.ts';

function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

function startedState(): GameState {
  const initial = createInitialState({ matchId: 'm1', seed: 1, players: [{ id: 'p1', displayName: 'Maya' }, { id: 'p2', displayName: 'Ravi' }] });
  const result = applyCommand(initial, { type: 'START_MATCH', by: 'host' });
  assert.ok(result.ok);
  return result.ok ? result.state : initial;
}

function displayFor(state: GameState, viewer: string) {
  const view = toClientView(projectForPlayer(state, viewer));
  const snapshot: SessionSnapshot = { connectionState: 'connected', playerId: viewer, envelope: { playerView: view, presence: { phase: 'playing', creator: 'p1', players: { p1: { displayName: 'Maya', connected: true, ready: true }, p2: { displayName: 'Ravi', connected: true, ready: true } } }, deadline: null }, lastRejected: null };
  return deriveSessionDisplay(snapshot);
}

test('buildBoardRenderData: returns null before any real board state exists', () => {
  const snapshot: SessionSnapshot = { connectionState: 'connecting', playerId: null, envelope: null, lastRejected: null };
  assert.equal(buildBoardRenderData(deriveSessionDisplay(snapshot)), null);
});

test('buildBoardRenderData: produces exactly TILE_COUNT tiles, matching the real board\'s kind/name/network/price', () => {
  const state = startedState();
  const display = displayFor(state, 'p1');
  const render = buildBoardRenderData(display);
  assert.ok(render);
  assert.equal(render.tiles.length, TILE_COUNT);
  for (const tile of render.tiles) {
    const real = state.board[tile.tileIndex]!;
    assert.equal(tile.kind, real.kind === 'district' ? 'district' : 'special');
    if (real.kind === 'district') {
      assert.equal(tile.name, real.name);
      assert.equal(tile.network, real.network);
      assert.equal(tile.price, real.price);
    }
  }
});

test('buildBoardRenderData: an owned tile carries the real owner, development level and isMine flag for the viewer specifically', () => {
  const started = startedState();
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: 'p2' }, development: { ...started.development, [districtTile.index]: 1 } };

  const asOwner = buildBoardRenderData(displayFor(state, 'p2'))!;
  const tileForOwner = asOwner.tiles.find((t) => t.tileIndex === districtTile.index)!;
  assert.equal(tileForOwner.ownerId, 'p2');
  assert.equal(tileForOwner.isMine, true);
  assert.equal(tileForOwner.developmentLevel, 1);
  assert.equal(tileForOwner.pledged, false);

  const asOther = buildBoardRenderData(displayFor(state, 'p1'))!;
  const tileForOther = asOther.tiles.find((t) => t.tileIndex === districtTile.index)!;
  assert.equal(tileForOther.ownerId, 'p2');
  assert.equal(tileForOther.isMine, false); // same real tile, correctly not "mine" from p1's point of view
});

test('buildBoardRenderData: a pledged tile is surfaced on BoardTileRenderData.pledged — no v0.1 equivalent', () => {
  const started = startedState();
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: 'p1' }, pledged: { ...started.pledged, [districtTile.index]: true } };
  const render = buildBoardRenderData(displayFor(state, 'p1'))!;
  const tile = render.tiles.find((t) => t.tileIndex === districtTile.index)!;
  assert.equal(tile.pledged, true);
});

test('buildBoardRenderData: tokens reflect every seated player\'s real position, with the viewer/active player flagged correctly', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const render = buildBoardRenderData(displayFor(state, 'p1'))!;

  assert.equal(render.tokens.length, state.players.length);
  for (const token of render.tokens) {
    const real = state.players.find((p) => p.id === token.playerId)!;
    assert.equal(token.tileIndex, real.position);
    assert.equal(token.isSelf, token.playerId === 'p1');
    assert.equal(token.isActive, token.playerId === activePlayer);
  }
});

test('buildBoardRenderData: rollCommand is the real, already-legal ADVANCE command only for the active player at the roll step, null otherwise', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const other = state.players.map((p) => p.id).find((id) => id !== activePlayer)!;

  const activeRender = buildBoardRenderData(displayFor(state, activePlayer))!;
  assert.deepEqual(activeRender.rollCommand, { type: 'ADVANCE', by: activePlayer });
  assert.equal(activeRender.isMyTurn, true);

  const otherRender = buildBoardRenderData(displayFor(state, other))!;
  assert.equal(otherRender.rollCommand, null);
  assert.equal(otherRender.isMyTurn, false);
});

test('buildBoardRenderData: every tile\'s display name is the engine\'s own tile name — no client-side name layer (S6)', () => {
  const started = startedState();
  const render = buildBoardRenderData(displayFor(started, 'p1'))!;
  for (const tile of render.tiles) {
    assert.equal(tile.name, started.board[tile.tileIndex]!.name, `tile ${tile.tileIndex} shows the engine name`);
    assert.ok(!('location' in tile), `tile ${tile.tileIndex} carries no location metadata`);
  }
});

test('buildBoardRenderData: EVERY real district tile has a non-empty engine name (S6 — the single display name for a district)', () => {
  const render = buildBoardRenderData(displayFor(startedState(), 'p1'))!;
  const districtTiles = render.tiles.filter((t) => t.kind === 'district');
  assert.equal(districtTiles.length, 18); // the real board's fixed district count
  for (const tile of districtTiles) {
    assert.ok(tile.name.length > 0, `district tile ${tile.tileIndex} should have its engine name`);
  }
});

test('buildBoardRenderData: an owned tile carries the real owner\'s display name, not just their id', () => {
  const started = startedState();
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: 'p2' } };
  const render = buildBoardRenderData(displayFor(state, 'p1'))!;
  const tile = render.tiles.find((t) => t.tileIndex === districtTile.index)!;
  assert.equal(tile.ownerName, 'Ravi'); // the real displayName from presence, not the raw id
});

test('buildBoardRenderData: exposes the real current round and the fixed real match length, never fabricated', () => {
  const state = startedState();
  const render = buildBoardRenderData(displayFor(state, 'p1'))!;
  assert.equal(render.round, state.round);
  assert.equal(render.roundCount > 0, true);
});

test('isPurchaseEligible (B2.2): true only for an unowned district tile — false for an owned district and false for any special tile', () => {
  const started = startedState();
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const specialTile = started.board.find((t) => t.kind !== 'district')!;
  const owned: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: 'p2' } };

  const unownedRender = buildBoardRenderData(displayFor(started, 'p1'))!;
  const unownedTile = unownedRender.tiles.find((t) => t.tileIndex === districtTile.index)!;
  assert.equal(isPurchaseEligible(unownedTile), true);

  const ownedRender = buildBoardRenderData(displayFor(owned, 'p1'))!;
  const ownedRenderTile = ownedRender.tiles.find((t) => t.tileIndex === districtTile.index)!;
  assert.equal(isPurchaseEligible(ownedRenderTile), false);

  const specialRenderTile = unownedRender.tiles.find((t) => t.tileIndex === specialTile.index)!;
  assert.equal(isPurchaseEligible(specialRenderTile), false);
});

test('buildBoardRenderData: seat p1/p2/p3/p4 map to the four distinct Fortune District characters (founder/runner/engineer/explorer)', () => {
  const initial = createInitialState({ matchId: 'm4', seed: 1, players: [{ id: 'p1', displayName: 'A' }, { id: 'p2', displayName: 'B' }, { id: 'p3', displayName: 'C' }, { id: 'p4', displayName: 'D' }] });
  const started = applyCommand(initial, { type: 'START_MATCH', by: 'host' });
  assert.ok(started.ok);
  const state = started.ok ? started.state : initial;
  const render = buildBoardRenderData(displayFor(state, 'p1'))!;

  const characterOf = (id: string) => {
    const visual = render.tokens.find((t) => t.playerId === id)?.visual;
    return visual?.kind === 'character' ? visual.characterId : null;
  };
  assert.equal(characterOf('p1'), 'founder');
  assert.equal(characterOf('p2'), 'runner');
  assert.equal(characterOf('p3'), 'engineer');
  assert.equal(characterOf('p4'), 'explorer');
});

test('resolveOwnershipBadge (B2.3): unowned tile → {kind:"unowned"}', () => {
  const state = startedState();
  const districtTile = state.board.find((t) => t.kind === 'district')!;
  assert.deepEqual(resolveOwnershipBadge(districtTile.index, displayFor(state, 'p1')), { kind: 'unowned' });
});

test('resolveOwnershipBadge (B2.3): a tile the VIEWER owns → {kind:"mine"} regardless of viewer identity elsewhere', () => {
  const started = startedState();
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: 'p1' } };
  assert.deepEqual(resolveOwnershipBadge(districtTile.index, displayFor(state, 'p1')), { kind: 'mine' });
  // The SAME real tile, viewed by the OTHER player, must never also read as "mine" — ownership is per-viewer, not global.
  const otherView = resolveOwnershipBadge(districtTile.index, displayFor(state, 'p2'));
  assert.notEqual(otherView.kind, 'mine');
});

test('resolveOwnershipBadge (B2.3): a tile owned by another player → {kind:"opponent"} with their real display name and real seat color, never a fabricated label', () => {
  const started = startedState();
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: 'p2' } };
  const badge = resolveOwnershipBadge(districtTile.index, displayFor(state, 'p1'));
  assert.equal(badge.kind, 'opponent');
  if (badge.kind === 'opponent') {
    assert.equal(badge.label, 'Ravi'); // the real displayName from presence (see displayFor's fixture), not the raw id
    assert.equal(typeof badge.color, 'string');
    assert.ok(badge.color.startsWith('#'));
  }
});

test('purchaseConsequence (B2.3): returns cash - price when affordable', () => {
  assert.equal(purchaseConsequence(1500, 375), 1125);
  assert.equal(purchaseConsequence(375, 375), 0); // exactly affordable — still a real, valid consequence
});

test('purchaseConsequence (B2.3): returns null when NOT affordable — never a fabricated negative balance', () => {
  assert.equal(purchaseConsequence(100, 375), null);
  assert.equal(purchaseConsequence(0, 1), null);
});

/** A minimal, valid BoardTileRenderData for isAcquisitionTransition's pure before/after comparison — only ownerId ever varies across these tests. */
function tile(ownerId: string | null, overrides: Partial<BoardTileRenderData> = {}): BoardTileRenderData {
  return { tileIndex: 1, kind: 'district', name: 'Haven', network: 'Living', price: 125, ownerId, ownerName: ownerId, isMine: false, developmentLevel: 0, completedNetwork: false, pledged: false, ...overrides };
}

test('isAcquisitionTransition (B2.4): true only for a genuine unowned → owned transition', () => {
  assert.equal(isAcquisitionTransition(tile(null), tile('p1')), true);
});

test('isAcquisitionTransition (B2.4): false when there is no previous tile at all (e.g. the very first render)', () => {
  assert.equal(isAcquisitionTransition(null, tile('p1')), false);
  assert.equal(isAcquisitionTransition(undefined, tile('p1')), false);
});

test('isAcquisitionTransition (B2.4): false when ownership is unchanged (unowned→unowned, or the same owner both times) — never replays on a re-render', () => {
  assert.equal(isAcquisitionTransition(tile(null), tile(null)), false);
  assert.equal(isAcquisitionTransition(tile('p1'), tile('p1')), false);
});

test('isAcquisitionTransition (B2.4): false for an ownership change that is NOT "unowned → owned" (e.g. already owned, development-only change) — an owner never changes hands via development in this game, but the function must not assume that; it only fires on the specific unowned→owned shape', () => {
  assert.equal(isAcquisitionTransition(tile('p1', { developmentLevel: 0 }), tile('p1', { developmentLevel: 1 })), false);
});

/** A minimal, valid BoardRenderData for isRoundTransition's pure before/after comparison — only round ever varies across these tests. */
function boardData(round: number | null, overrides: Partial<BoardRenderData> = {}): BoardRenderData {
  return { tiles: [], tokens: [], activePlayer: null, activePlayerName: null, isMyTurn: false, rollCommand: null, lastDiceRoll: null, round, roundCount: 12, gamePhase: 'turn', ...overrides };
}

test('isRoundTransition (B2.5): true only for a genuine round increment', () => {
  assert.equal(isRoundTransition(boardData(3), boardData(4)), true);
});

test('isRoundTransition (B2.5): false when there is no previous render at all (e.g. the very first render)', () => {
  assert.equal(isRoundTransition(null, boardData(1)), false);
  assert.equal(isRoundTransition(undefined, boardData(1)), false);
});

test('isRoundTransition (B2.5): false when the round is unchanged — never replays on an unrelated re-render', () => {
  assert.equal(isRoundTransition(boardData(4), boardData(4)), false);
});

test('isRoundTransition (B2.5): false when round is null on either side (no match started yet)', () => {
  assert.equal(isRoundTransition(boardData(null), boardData(1)), false);
  assert.equal(isRoundTransition(boardData(1), boardData(null)), false);
});

test('isFinalRound (B2.5): true only when the real current round equals the real round count', () => {
  assert.equal(isFinalRound(12, 12), true);
  assert.equal(isFinalRound(11, 12), false);
  assert.equal(isFinalRound(null, 12), false);
});

test('isMatchComplete (B2.5): true only for the engine\'s own "ended" phase — never inferred from round number alone', () => {
  assert.equal(isMatchComplete('ended'), true);
  assert.equal(isMatchComplete('turn'), false);
  assert.equal(isMatchComplete('auction'), false);
  assert.equal(isMatchComplete('obligation'), false);
  assert.equal(isMatchComplete('lobby'), false);
  assert.equal(isMatchComplete(null), false);
});

test('clampBidAmount (B2.6): a value inside [minimumBid, maxCash] passes through unchanged (integer bids only)', () => {
  assert.equal(clampBidAmount(120, 80, 500), 120);
});

test('clampBidAmount (B2.6): below the real minimum clamps up to the minimum — presentation convenience only, never a legality decision (the server independently re-validates the submitted amount)', () => {
  assert.equal(clampBidAmount(10, 80, 500), 80);
});

test('clampBidAmount (B2.6): above the real maximum (the bidder\'s own cash) clamps down to it', () => {
  assert.equal(clampBidAmount(9999, 80, 500), 500);
});

test('clampBidAmount (B2.6): non-finite input (e.g. a cleared/invalid text field) falls back to the minimum rather than crashing or submitting NaN', () => {
  assert.equal(clampBidAmount(Number.NaN, 80, 500), 80);
  assert.equal(clampBidAmount(Number.POSITIVE_INFINITY, 80, 500), 80);
});

test('clampBidAmount (B2.6): rounds a fractional input to the nearest integer (bids are integer-only)', () => {
  assert.equal(clampBidAmount(120.6, 80, 500), 121);
});

test('clampBidAmount (B2.6): never returns below minimumBid even if maxCash is somehow lower than it (defensive — real auctions never reach this state since legalCommands already requires cash >= minimumBid)', () => {
  assert.equal(clampBidAmount(50, 80, 60), 80);
});

test('sanity: districtsOf is usable to build a full-network ownership fixture (used by session-display.test.ts)', () => {
  assert.equal(districtsOf('Living').length, 3);
});

// --- evaluateRollDispatch (Stage 4 duplicate-roll-dispatch regression) ------
//
// Covers the adapter/action boundary App.tsx's MatchScreen actually calls
// (`handleRollRequest`), not the React component itself — no mocked
// application, no rendering. The known bug: clicking either the center
// Phaser Roll button or the side-panel React Roll button more than once
// against the SAME view produced more than one ADVANCE command. The fix is
// reference equality against the single rollCommand object a given view
// produces, carried forward by the caller via `next`.

const ADVANCE_A = { type: 'ADVANCE', by: 'p1' } as const;
const ADVANCE_B = { type: 'ADVANCE', by: 'p1' } as const; // a structurally-identical but distinct object — simulates a fresh VIEW's new rollCommand

test('evaluateRollDispatch: dispatches on the first call for a real rollCommand, with no prior dispatch', () => {
  const result = evaluateRollDispatch(null, ADVANCE_A);
  assert.equal(result.shouldDispatch, true);
  assert.equal(result.next, ADVANCE_A);
});

test('evaluateRollDispatch: a second call with the SAME object (no new view has arrived) is a no-op — this is the actual regression', () => {
  const first = evaluateRollDispatch(null, ADVANCE_A);
  const second = evaluateRollDispatch(first.next, ADVANCE_A);
  assert.equal(second.shouldDispatch, false);
  assert.equal(second.next, ADVANCE_A, 'the guard stays armed for this same command, not reset');
});

test('evaluateRollDispatch: simulates one real click → one dispatch, repeated clicks before a new view → no further dispatches', () => {
  let lastDispatched: Command | null = null;
  let dispatchCount = 0;
  const click = () => {
    const { shouldDispatch, next } = evaluateRollDispatch(lastDispatched, ADVANCE_A);
    lastDispatched = next;
    if (shouldDispatch) dispatchCount++;
  };
  click(); // the center Phaser button
  click(); // the side-panel React button, clicked again before any new VIEW arrived
  click(); // a third, rapid click
  assert.equal(dispatchCount, 1, 'exactly one ADVANCE must be sent no matter how many times either control fires against the same view');
});

test('evaluateRollDispatch: a genuinely new view (a new rollCommand object) re-arms dispatch, even with identical field values', () => {
  const first = evaluateRollDispatch(null, ADVANCE_A);
  const second = evaluateRollDispatch(first.next, ADVANCE_B);
  assert.equal(second.shouldDispatch, true, 'a new object from a fresh VIEW must dispatch again, even though the fields are identical');
  assert.equal(second.next, ADVANCE_B);
});

test('evaluateRollDispatch: null rollCommand (no legal ADVANCE right now) never dispatches, and leaves the last-dispatched marker untouched', () => {
  const result = evaluateRollDispatch(ADVANCE_A, null);
  assert.equal(result.shouldDispatch, false);
  assert.equal(result.next, ADVANCE_A);
});

test('evaluateRollDispatch: null rollCommand with no prior dispatch either is also a no-op', () => {
  const result = evaluateRollDispatch(null, null);
  assert.equal(result.shouldDispatch, false);
  assert.equal(result.next, null);
});

// --- F1: unified dispatch + dice-presentation trigger -----------------------
//
// App.tsx's handleRollRequest (shared by the center Phaser button and the side-panel React button) now sets its
// `rollRequested` React state to the dispatched Command in the SAME branch, and only in that branch, that
// `evaluateRollDispatch` reports a real dispatch. These tests model that exact shape — using `evaluateRollDispatch`
// directly, the same function App.tsx actually calls — to prove the invariant the whole fix depends on: a
// presentation trigger can never fire without a real dispatch, and never fires more than once per real dispatch,
// regardless of which control (or how many, or how often) calls the shared handler. This does not touch
// BoardScene/Phaser (never unit-tested in this codebase — see board-geometry.test.ts/board-styles.test.ts, which
// only ever exercise plain logic modules); it proves the decision the fix is built on, at the layer this
// codebase's own architecture makes testable.

/** Mirrors App.tsx's MatchScreen.handleRollRequest exactly: one shared handler, called by either Roll Dice control. */
function simulateHandleRollRequest(
  state: { lastDispatched: Command | null; rollRequested: Command | null },
  rollCommand: Command | null,
): { dispatchCount: number; presentationCount: number } {
  const { shouldDispatch, next } = evaluateRollDispatch(state.lastDispatched, rollCommand);
  state.lastDispatched = next;
  let dispatchCount = 0;
  let presentationCount = 0;
  if (shouldDispatch && rollCommand) {
    dispatchCount = 1;
    state.rollRequested = rollCommand;
    presentationCount = 1;
  }
  return { dispatchCount, presentationCount };
}

test('F1: a single click on either control dispatches exactly once and triggers presentation exactly once', () => {
  const state = { lastDispatched: null as Command | null, rollRequested: null as Command | null };
  const result = simulateHandleRollRequest(state, ADVANCE_A);
  assert.equal(result.dispatchCount, 1);
  assert.equal(result.presentationCount, 1);
  assert.equal(state.rollRequested, ADVANCE_A, 'the presentation signal is the exact dispatched command object');
});

test("F1: clicking the center button then the side-panel button for the SAME roll (no new view yet) dispatches once and presents once — not duplicated by using both controls", () => {
  const state = { lastDispatched: null as Command | null, rollRequested: null as Command | null };
  const centerClick = simulateHandleRollRequest(state, ADVANCE_A); // represents the center Phaser button
  const sideClick = simulateHandleRollRequest(state, ADVANCE_A); // represents the side-panel React button, same rollCommand object
  assert.equal(centerClick.dispatchCount + sideClick.dispatchCount, 1, 'exactly one real dispatch total, regardless of which control(s) were used');
  assert.equal(centerClick.presentationCount + sideClick.presentationCount, 1, 'exactly one presentation trigger total — this is the bug this fix removes: the side control used to produce 0, and a stray center click after it could produce an orphaned extra tumble');
});

test('F1: repeated clicks on the same control before a new view arrives never re-trigger presentation', () => {
  const state = { lastDispatched: null as Command | null, rollRequested: null as Command | null };
  let totalDispatches = 0;
  let totalPresentations = 0;
  for (let i = 0; i < 5; i++) {
    const r = simulateHandleRollRequest(state, ADVANCE_A);
    totalDispatches += r.dispatchCount;
    totalPresentations += r.presentationCount;
  }
  assert.equal(totalDispatches, 1);
  assert.equal(totalPresentations, 1);
});

test('F1: a genuinely new roll (fresh rollCommand object from a new VIEW) re-arms both dispatch and presentation', () => {
  const state = { lastDispatched: null as Command | null, rollRequested: null as Command | null };
  const first = simulateHandleRollRequest(state, ADVANCE_A);
  const second = simulateHandleRollRequest(state, ADVANCE_B); // a new VIEW's fresh rollCommand object
  assert.equal(first.dispatchCount, 1);
  assert.equal(first.presentationCount, 1);
  assert.equal(second.dispatchCount, 1, 'a real second roll must still dispatch');
  assert.equal(second.presentationCount, 1, 'and must still present — this is not a one-shot latch');
  assert.equal(state.rollRequested, ADVANCE_B);
});

test('F1: no legal roll right now (rollCommand null) never dispatches and never triggers presentation', () => {
  const state = { lastDispatched: null as Command | null, rollRequested: null as Command | null };
  const result = simulateHandleRollRequest(state, null);
  assert.equal(result.dispatchCount, 0);
  assert.equal(result.presentationCount, 0);
  assert.equal(state.rollRequested, null);
});
