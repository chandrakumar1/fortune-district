/**
 * S5: the pawn must visibly walk through every intermediate tile after the dice settle, never teleport.
 *
 * Root cause found in a real two-browser match: engine-v2 rolls the dice at TURN START (`startTurn` emits
 * DICE_ROLLED), and the Roll Dice click (ADVANCE) only emits PLAYER_MOVED. The board keyed its dice
 * presentation on DICE_ROLLED, so the update that actually moved the pawn carried no "new roll": the roller's
 * held pawn waited until the 3s tumble safety stop snapped it into place, and the watcher's pawn moved without
 * waiting for the dice at all. The board now presents the dice of the last PLAYER_MOVED.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, BOARD_TILE_COUNT, createInitialState, projectForPlayer } from '../src/engine.ts';
import type { GameState, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView, Envelope } from '../src/protocol.ts';
import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';
import type { SessionDisplay } from '../src/adapters/sessionDisplay.ts';
import { buildBoardRenderData } from '../src/game/boardData.ts';
import type { BoardRenderData } from '../src/game/boardData.ts';
import { ringPath, TILE_COUNT } from '../src/game/boardGeometry.ts';

// --- the movement path --------------------------------------------------------

test('S5 path: the board ring has the same tile count as the engine board, so the walk wraps where the engine does', () => {
  assert.equal(TILE_COUNT, BOARD_TILE_COUNT);
});

test('S5 path: a move that wraps past the last tile walks through every intermediate tile, including tile 0', () => {
  assert.deepEqual(ringPath(20, 3), [20, 21, 22, 23, 0, 1, 2, 3]);
  assert.deepEqual(ringPath(23, 0), [23, 0]);
  assert.deepEqual(ringPath(18, 6), [18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6]); // a 12, the largest 2d6 roll
});

test('S5 path: for every start tile and every 2d6 sum, the path contains every intermediate tile exactly once, in order', () => {
  for (let from = 0; from < BOARD_TILE_COUNT; from++) {
    for (let steps = 2; steps <= 12; steps++) {
      const to = (from + steps) % BOARD_TILE_COUNT; // the engine's own moveAndResolve arithmetic
      const path = ringPath(from, to);
      assert.equal(path.length, steps + 1, `${from}→${to}: one hop per step`);
      assert.equal(path[0], from);
      assert.equal(path[path.length - 1], to);
      for (let i = 1; i < path.length; i++) {
        assert.equal(path[i], (path[i - 1]! + 1) % BOARD_TILE_COUNT, `${from}→${to}: hop ${i} skips no tile`);
      }
      if (from + steps >= BOARD_TILE_COUNT) assert.ok(path.includes(0), `${from}→${to}: wraps through tile 0`);
    }
  }
});

// --- the dice signal arrives with the move ------------------------------------

function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

function boardFor(state: GameState, viewer: string): { readonly display: SessionDisplay; readonly board: BoardRenderData } {
  const envelope: Envelope = { playerView: toClientView(projectForPlayer(state, viewer)), presence: { phase: 'playing', creator: 'p1', players: {} }, deadline: null };
  const display = deriveSessionDisplay({ connectionState: 'connected', playerId: viewer, envelope, lastRejected: null });
  return { display, board: buildBoardRenderData(display)! };
}

function startedState(): GameState {
  const lobby = createInitialState({ matchId: 'm1', seed: 1, players: [{ id: 'p1', displayName: 'Maya' }, { id: 'p2', displayName: 'Ravi' }] });
  const result = applyCommand(lobby, { type: 'START_MATCH', by: 'host' });
  assert.ok(result.ok);
  return result.state;
}

test('S5 signal: at turn start the engine has pre-rolled (DICE_ROLLED) but the board shows no new roll yet — nothing is revealed before the click', () => {
  const started = startedState();
  assert.ok(started.eventLog.some((e) => e.type === 'DICE_ROLLED'), 'fixture: engine-v2 rolls at turn start');
  const { display, board } = boardFor(started, 'p1');
  assert.notEqual(display.lastDiceRoll, null, 'the turn-start roll is still surfaced on SessionDisplay.lastDiceRoll');
  assert.equal(display.lastMoveRoll, null);
  assert.equal(board.lastDiceRoll, null, 'the board presents moves, not the pre-roll');
});

test('S5 signal: the update that moves the pawn is the same update that carries the new roll, with the authoritative dice', () => {
  const started = startedState();
  const active = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const dice = started.phase.kind === 'turn' && started.phase.step.kind === 'roll' ? started.phase.step.dice : null;
  assert.ok(dice);
  const moved = applyCommand(started, { type: 'ADVANCE', by: active });
  assert.ok(moved.ok);
  const movedState: GameState = moved.state;

  for (const viewer of ['p1', 'p2']) { // the roller and the watcher see the same signal
    const before: BoardRenderData = boardFor(started, viewer).board;
    const after: BoardRenderData = boardFor(movedState, viewer).board;
    const tileBefore = before.tokens.find((t) => t.playerId === active)!.tileIndex;
    const tileAfter = after.tokens.find((t) => t.playerId === active)!.tileIndex;
    assert.notEqual(tileAfter, tileBefore, 'the pawn moved in this update');
    assert.notEqual(after.lastDiceRoll?.seq, before.lastDiceRoll?.seq ?? null, 'and this same update carries a new roll seq (BoardScene holds the walk behind its settle)');
    assert.deepEqual(after.lastDiceRoll?.dice, dice, 'the dice shown are the authoritative dice that moved the pawn');
    assert.equal(tileAfter, (tileBefore + dice[0] + dice[1]) % BOARD_TILE_COUNT);
  }
});

test('S5 signal: the next turn\'s pre-roll does not change the board\'s dice — only the next real move does', () => {
  const started = startedState();
  const active = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const moved = applyCommand(started, { type: 'ADVANCE', by: active });
  assert.ok(moved.ok);
  const next = moved.state;
  // Simulate the next turn's pre-roll landing in a later update (no movement).
  const preRolled: GameState = { ...next, eventLog: [...next.eventLog, { seq: next.nextSeq, type: 'DICE_ROLLED', player: 'p2', dice: [6, 6] }], nextSeq: next.nextSeq + 1 };
  const afterMove = boardFor(next, 'p1').board;
  const afterPreRoll = boardFor(preRolled, 'p1').board;
  assert.deepEqual(afterPreRoll.lastDiceRoll, afterMove.lastDiceRoll);
});
