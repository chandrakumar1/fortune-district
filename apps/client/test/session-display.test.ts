/** Unit tests for the deriveSessionDisplay adapter (Phase 4 Slice 4, adapter D). Pure — no live server, no React. Rewritten for Stage 4 (engine-v2 migration) against the real v2 semantics. */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { applyCommand, createInitialState, developmentCostFor, districtsOf, incomeFor, projectForPlayer } from '../src/engine.ts';
import type { DistrictTile, GameState, PlayerId, PlayerView } from '../src/engine.ts';
import type { ClientPlayerView, Envelope, Presence, RejectedMessage } from '../src/protocol.ts';
import type { SessionSnapshot } from '../src/net/session.ts';
import { deriveSessionDisplay } from '../src/adapters/sessionDisplay.ts';

/** What the server's projection actually does (Stage 3): strip `rng` AND `config.seed`. Reimplemented locally, same as view-to-state.test.ts/board-data.test.ts, so this test never imports apps/server. */
function toClientView(view: PlayerView): ClientPlayerView {
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

function lobbyState(): GameState {
  return createInitialState({
    matchId: 'm1',
    seed: 1,
    players: [
      { id: 'p1', displayName: 'Maya' },
      { id: 'p2', displayName: 'Ravi' },
    ],
  });
}

function startedState(): GameState {
  const result = applyCommand(lobbyState(), { type: 'START_MATCH', by: 'host' });
  assert.ok(result.ok, 'START_MATCH must be accepted for this fixture');
  return result.ok ? result.state : lobbyState();
}

function presence(overrides: Partial<Presence> = {}): Presence {
  return { phase: 'lobby', creator: 'p1', players: { p1: { displayName: 'Maya', connected: true, ready: false } }, ...overrides };
}

function snapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return { connectionState: 'connected', playerId: null, envelope: null, lastRejected: null, ...overrides };
}

function envelope(playerView: ClientPlayerView | null, presenceOverrides: Partial<Presence> = {}): Envelope {
  return { playerView, presence: presence(presenceOverrides), deadline: null };
}

test('deriveSessionDisplay: before any VIEW has arrived, everything view-derived is null but connectionState/playerId pass through', () => {
  const d = deriveSessionDisplay(snapshot({ connectionState: 'connecting', playerId: null }));
  assert.equal(d.connectionState, 'connecting');
  assert.equal(d.playerId, null);
  assert.equal(d.roomPhase, null);
  assert.equal(d.gamePhase, null);
  assert.equal(d.activePlayer, null);
  assert.equal(d.round, null);
  assert.equal(d.turnInRound, null);
  assert.equal(d.cash, null);
  assert.equal(d.legalCommandTypes, null);
  assert.equal(d.lastRejected, null);
});

test('deriveSessionDisplay: an envelope with playerView null (e.g. presence-only) still surfaces roomPhase from presence, nothing else', () => {
  const d = deriveSessionDisplay(snapshot({ envelope: envelope(null, { phase: 'lobby' }) }));
  assert.equal(d.roomPhase, 'lobby');
  assert.equal(d.gamePhase, null);
  assert.equal(d.cash, null);
  assert.equal(d.legalCommandTypes, null);
});

test('deriveSessionDisplay: lobby-phase playerView surfaces gamePhase/cash and an empty legal-command list for a non-host viewer', () => {
  const view = toClientView(projectForPlayer(lobbyState(), 'p1'));
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(view, { phase: 'lobby' }) }));

  assert.equal(d.gamePhase, 'lobby');
  assert.equal(d.activePlayer, null);
  assert.equal(d.cash, 1500); // STARTING_CASH
  assert.deepEqual(d.legalCommandTypes, []); // engine-v2 legalCommands: 'lobby' phase offers START_MATCH only to 'host', never a seated player
});

test('deriveSessionDisplay: turn-phase playerView surfaces activePlayer/round and the real legalCommands() output for the viewer', () => {
  const state = startedState();
  assert.equal(state.phase.kind, 'turn');
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.roomPhase, 'playing');
  assert.equal(d.gamePhase, 'turn');
  assert.equal(d.activePlayer, activePlayer);
  assert.equal(d.round, 1);
  assert.equal(d.turnInRound, 0);
  assert.equal(d.cash, 1500);
  assert.deepEqual(d.legalCommandTypes, ['ADVANCE']); // fresh turn: 'roll' step offers only ADVANCE
});

test('deriveSessionDisplay: a non-active viewer in turn phase gets an empty legal-command list, not a crash', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const other = state.players.map((p) => p.id).find((id) => id !== activePlayer)!;
  const view = toClientView(projectForPlayer(state, other));
  const d = deriveSessionDisplay(snapshot({ playerId: other, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.activePlayer, activePlayer);
  assert.deepEqual(d.legalCommandTypes, []);
});

test('deriveSessionDisplay: lastRejected passes through unchanged', () => {
  const rejected: RejectedMessage = { type: 'REJECTED', commandType: 'ADVANCE', code: 'NOT_YOUR_TURN', message: 'not your turn' };
  const d = deriveSessionDisplay(snapshot({ lastRejected: rejected }));
  assert.deepEqual(d.lastRejected, rejected);
});

test('deriveSessionDisplay: lastDiceRoll reflects the most recent real DICE_ROLLED event in the log, both die values included', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const state: GameState = { ...started, eventLog: [...started.eventLog, { seq: started.nextSeq, type: 'DICE_ROLLED', player: activePlayer, dice: [3, 5] }], nextSeq: started.nextSeq + 1 };
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.deepEqual(d.lastDiceRoll, { seq: started.nextSeq, player: activePlayer, dice: [3, 5] });
});

test('deriveSessionDisplay: lastDiceRoll is null when no dice have been rolled yet', () => {
  const view = toClientView(projectForPlayer(lobbyState(), 'p1'));
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(view, { phase: 'lobby' }) }));
  assert.equal(d.lastDiceRoll, null);
});

test('deriveSessionDisplay: turnStep is \'roll\' at the start of a fresh turn, with no pendingProperty', () => {
  const state = startedState();
  assert.equal(state.phase.kind, 'turn');
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.turnStep, 'roll');
  assert.equal(d.pendingProperty, null);
});

test('deriveSessionDisplay: turnStep/pendingProperty reflect a real buy_or_decline step, looked up from the real board', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, phase: { kind: 'turn', activePlayer, step: { kind: 'buy_or_decline', tileIndex: districtTile.index } } };
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.turnStep, 'buy_or_decline');
  assert.equal(districtTile.kind, 'district');
  const expected = districtTile.kind === 'district' ? { tileIndex: districtTile.index, name: districtTile.name, network: districtTile.network, price: districtTile.price } : null;
  assert.deepEqual(d.pendingProperty, expected);
});

test('deriveSessionDisplay: an obligation phase surfaces payer/owedTo/tileIndex/amountRemaining, and the real strictly-ordered legal rescue commands', () => {
  const started = startedState();
  const [p1, p2] = [started.players[0]!.id, started.players[1]!.id];
  const districtTile = started.board.find((t) => t.kind === 'district' && t.network === 'Living')!;
  const state: GameState = {
    ...started,
    ownership: { ...started.ownership, [districtTile.index]: p1 },
    development: { ...started.development, [districtTile.index]: 1 },
    phase: { kind: 'obligation', payer: p1, owedTo: p2, tileIndex: districtTile.index, amountRemaining: 50, emergencyCreditUsed: false },
  };
  const view = toClientView(projectForPlayer(state, p1));
  const d = deriveSessionDisplay(snapshot({ playerId: p1, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.gamePhase, 'obligation');
  assert.deepEqual(d.obligation, { payer: p1, owedTo: p2, tileIndex: districtTile.index, amountRemaining: 50 });
  // The payer owns a developed district: LIQUIDATE_DEVELOPMENT must be the (only) legal option offered — the
  // engine's own strict priority order (liquidate, then pledge, then credit) — never auto-selected, never invented.
  assert.ok(d.legalCommandList?.every((c) => c.type === 'LIQUIDATE_DEVELOPMENT'));
  assert.ok((d.legalCommandList?.length ?? 0) > 0);
});

test('deriveSessionDisplay: propertyCounts covers every seated player from real ownership, not just the viewer', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const other = started.players.map((p) => p.id).find((id) => id !== activePlayer)!;
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const state: GameState = { ...started, ownership: { ...started.ownership, [districtTile.index]: other } };
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.propertyCounts?.[activePlayer], 0);
  assert.equal(d.propertyCounts?.[other], 1);
});

test('deriveSessionDisplay (B2.4): propertyCounts updates when the underlying authoritative ownership changes — never a locally-maintained counter that could drift', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const districtTiles = started.board.filter((t) => t.kind === 'district');

  const before = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(toClientView(projectForPlayer(started, activePlayer)), { phase: 'playing' }) }));
  assert.equal(before.propertyCounts?.[activePlayer], 0);

  const afterFirst: GameState = { ...started, ownership: { ...started.ownership, [districtTiles[0]!.index]: activePlayer } };
  const afterSecond: GameState = { ...afterFirst, ownership: { ...afterFirst.ownership, [districtTiles[1]!.index]: activePlayer } };

  const midway = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(toClientView(projectForPlayer(afterFirst, activePlayer)), { phase: 'playing' }) }));
  assert.equal(midway.propertyCounts?.[activePlayer], 1);

  const after = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(toClientView(projectForPlayer(afterSecond, activePlayer)), { phase: 'playing' }) }));
  assert.equal(after.propertyCounts?.[activePlayer], 2);
});

test('deriveSessionDisplay: deadline passes through the envelope unchanged', () => {
  const deadline = { kind: 'turn' as const, actor: 'p1', endsAt: 5000, totalMs: 20000, serverNow: 3000 };
  const d = deriveSessionDisplay(snapshot({ envelope: { playerView: null, presence: presence(), deadline } }));
  assert.deepEqual(d.deadline, deadline);
});

test('deriveSessionDisplay: boardOwnership covers every owned tile for every player, with a real completedNetwork per owner', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const other = started.players.map((p) => p.id).find((id) => id !== activePlayer)!;
  const network = started.board.find((t) => t.kind === 'district')!.network;
  const tiles = districtsOf(network);
  const [first, ...rest] = tiles;
  const state: GameState = { ...started, ownership: { ...started.ownership, [first!]: activePlayer, ...Object.fromEntries(rest.map((i) => [i, other])) } };
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.boardOwnership?.[first!]?.owner, activePlayer);
  assert.equal(d.boardOwnership?.[first!]?.completedNetwork, false); // only 1 of the network's tiles is theirs
  for (const i of rest) assert.equal(d.boardOwnership?.[i]?.owner, other);
  // an unowned tile has no entry at all
  const unowned = started.board.find((t) => t.kind === 'district' && !tiles.includes(t.index))!;
  assert.equal(d.boardOwnership?.[unowned.index], undefined);
});

test('deriveSessionDisplay: playerPositions covers every seated player from real PlayerState.position, once a match has started', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const view = toClientView(projectForPlayer(started, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  for (const p of started.players) assert.equal(d.playerPositions?.[p.id], p.position);
});

test('deriveSessionDisplay: creator and players pass through from presence unchanged, for a lobby roster of two', () => {
  const twoPlayerPresence: Partial<Presence> = {
    phase: 'lobby',
    creator: 'p1',
    players: {
      p1: { displayName: 'Maya', connected: true, ready: true },
      p2: { displayName: 'Ravi', connected: true, ready: false },
    },
  };
  const d = deriveSessionDisplay(snapshot({ envelope: envelope(null, twoPlayerPresence) }));
  assert.equal(d.creator, 'p1');
  assert.deepEqual(d.players, twoPlayerPresence.players);
});

test('deriveSessionDisplay: legalCommandList is the full concrete Command array; legalCommandTypes is its deduped type list', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.deepEqual(d.legalCommandList, [{ type: 'ADVANCE', by: activePlayer }]);
  assert.deepEqual(d.legalCommandTypes, ['ADVANCE']);
});

test('deriveSessionDisplay: a SUBMIT_BID the viewer cannot afford is filtered out of legalCommandList/legalCommandTypes — the known engine-v2 affordability quirk must not reach the UI', () => {
  const started = startedState();
  const p1: PlayerId = started.players[0]!.id;
  const p2: PlayerId = started.players[1]!.id;
  const districtTile = started.board.filter((t): t is DistrictTile => t.kind === 'district').find((t) => t.price >= 375)!; // a Premium tile
  const state: GameState = {
    ...started,
    players: started.players.map((p) => (p.id === p1 ? { ...p, cash: 10 } : p)), // far below the minimum bid
    phase: { kind: 'auction', tileIndex: districtTile.index, eligible: [p1, p2], minimumBid: Math.floor(districtTile.price / 2), bids: {}, passed: [], queue: [], returnTo: { kind: 'resumeActions', player: p1, developmentsThisTurn: 0 } },
  };
  const view = toClientView(projectForPlayer(state, p1));
  const d = deriveSessionDisplay(snapshot({ playerId: p1, envelope: envelope(view, { phase: 'playing' }) }));

  assert.ok(!d.legalCommandTypes?.includes('SUBMIT_BID'), 'an unaffordable SUBMIT_BID must never reach the UI');
  assert.ok(d.legalCommandTypes?.includes('PASS_BID'), 'PASS_BID remains legal regardless of cash');
});

test('deriveSessionDisplay: ownedProperties lists only the viewer\'s own district tiles, by name, network and development level', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const districtTile = state.board.find((t) => t.kind === 'district')!;
  const owned: GameState = { ...state, ownership: { ...state.ownership, [districtTile.index]: activePlayer } };
  const view = toClientView(projectForPlayer(owned, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(districtTile.kind, 'district');
  const expected = districtTile.kind === 'district' ? [{ tileIndex: districtTile.index, name: districtTile.name, network: districtTile.network, price: districtTile.price, developmentLevel: 0, completedNetwork: false, pledged: false }] : [];
  assert.deepEqual(d.ownedProperties, expected);
});

test('deriveSessionDisplay: netWorth/board are populated once a real view arrives', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const view = toClientView(projectForPlayer(state, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.netWorth, 1500); // starting cash, no districts yet
  assert.equal(d.board?.length, 24);
});

test('deriveSessionDisplay: completedNetwork is true only once the viewer owns every district in that network (ownsFullNetwork)', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const network = state.board.find((t) => t.kind === 'district')!.network;
  const tiles = districtsOf(network);
  const owned: GameState = { ...state, ownership: { ...state.ownership, ...Object.fromEntries(tiles.map((i) => [i, activePlayer])) } };
  const view = toClientView(projectForPlayer(owned, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.equal(d.ownedProperties?.length, tiles.length);
  assert.ok(d.ownedProperties?.every((p) => p.completedNetwork === true));
});

test('deriveSessionDisplay: auction view — before any bid the next bid is the opening bid and nobody holds the high bid', () => {
  const state = startedState();
  const activePlayer = state.phase.kind === 'turn' ? state.phase.activePlayer : 'p1';
  const withAuction: GameState = { ...state, phase: { kind: 'auction', tileIndex: 3, eligible: [activePlayer], minimumBid: 100, bids: {}, passed: [], queue: [], returnTo: { kind: 'resumeActions', player: activePlayer, developmentsThisTurn: 0 } } };
  const view = toClientView(projectForPlayer(withAuction, activePlayer));
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(view, { phase: 'playing' }) }));

  assert.deepEqual(d.auction, { tileIndex: 3, eligible: [activePlayer], minimumBid: 100, passed: [], myBid: null, highBid: null, nextBid: 100 });
});

test('deriveSessionDisplay (S18b): auction view — the public high bid and its holder; the next bid must beat it; the high bidder is offered no bid, a challenger is', () => {
  const state = startedState();
  const [p1, p2] = [state.players[0]!.id, state.players[1]!.id];
  const withAuction: GameState = { ...state, phase: { kind: 'auction', tileIndex: 3, eligible: [p1, p2], minimumBid: 100, bids: { [p1]: 100, [p2]: 130 }, passed: [], queue: [], returnTo: { kind: 'resumeActions', player: p1, developmentsThisTurn: 0 } } };
  const asP1 = deriveSessionDisplay(snapshot({ playerId: p1, envelope: envelope(toClientView(projectForPlayer(withAuction, p1)), { phase: 'playing' }) }));
  const asP2 = deriveSessionDisplay(snapshot({ playerId: p2, envelope: envelope(toClientView(projectForPlayer(withAuction, p2)), { phase: 'playing' }) }));
  for (const d of [asP1, asP2]) {
    assert.deepEqual(d.auction?.highBid, { bidder: p2, amount: 130 });
    assert.equal(d.auction?.nextBid, 131);
  }
  assert.equal(asP1.auction?.myBid, 100);
  assert.equal(asP2.auction?.myBid, 130);
  assert.deepEqual(asP1.legalCommandList?.find((c) => c.type === 'SUBMIT_BID'), { type: 'SUBMIT_BID', by: p1, tileIndex: 3, amount: 131 });
  assert.ok(!asP2.legalCommandTypes?.includes('SUBMIT_BID') && !asP2.legalCommandTypes?.includes('PASS_BID'), 'the high bidder just waits');
});

test('deriveSessionDisplay (B2.5): matchResult is null before the match has actually ended', () => {
  const state = startedState();
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(toClientView(projectForPlayer(state, 'p1')), { phase: 'playing' }) }));
  assert.equal(d.matchResult, null);
});

test('deriveSessionDisplay (B2.5): matchResult carries the real MATCH_ENDED ranking once the engine phase reaches "ended" — never recomputed/re-sorted here', () => {
  const started = startedState();
  const ranking = [
    { player: 'p2', netWorth: 1500 },
    { player: 'p1', netWorth: 900 },
  ];
  const ended: GameState = {
    ...started,
    phase: { kind: 'ended', winner: 'p2' },
    eventLog: [...started.eventLog, { seq: started.nextSeq, type: 'MATCH_ENDED', winner: 'p2', ranking }],
  };
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(toClientView(projectForPlayer(ended, 'p1')), { phase: 'finished' }) }));
  assert.deepEqual(d.matchResult, { ranking });
});

test('deriveSessionDisplay (Stage 4): debt is exposed for every seated player, not just the viewer — same public visibility as cash. No creditLine/leverageTokens exist in engine-v2.', () => {
  const started = startedState();
  const withDebt: GameState = { ...started, players: started.players.map((p) => (p.id === 'p2' ? { ...p, debt: 50 } : p)) };
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(toClientView(projectForPlayer(withDebt, 'p1')), { phase: 'playing' }) }));

  assert.equal(d.debt, 0); // the viewer's own (p1) real value, untouched
  assert.equal(d.playerDebt?.p2, 50); // p2's real value, visible to p1 — public state, never redacted
  assert.ok(!('creditLine' in d));
  assert.ok(!('leverageTokens' in d));
});

test('deriveSessionDisplay (Stage 4): lastIncomeEvent is null before any real income event exists', () => {
  const started = startedState();
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(toClientView(projectForPlayer(started, 'p1')), { phase: 'playing' }) }));
  assert.equal(d.lastIncomeEvent, null);
});

test('deriveSessionDisplay (Stage 4): lastIncomeEvent carries the real INCOME_PAID payload when the viewer is the owner', () => {
  const started = startedState();
  const withIncome: GameState = { ...started, eventLog: [...started.eventLog, { seq: started.nextSeq, type: 'INCOME_PAID', payer: 'p2', owner: 'p1', tileIndex: 5, amount: 42 }] };
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(toClientView(projectForPlayer(withIncome, 'p1')), { phase: 'playing' }) }));
  assert.deepEqual(d.lastIncomeEvent, { seq: started.nextSeq, payer: 'p2', owner: 'p1', amount: 42, tileIndex: 5 });
});

test('deriveSessionDisplay (Stage 4): lastIncomeEvent also reflects a real PASSIVE_YIELD_PAID event, with payer null (no v0.1 equivalent)', () => {
  const started = startedState();
  const withYield: GameState = { ...started, eventLog: [...started.eventLog, { seq: started.nextSeq, type: 'PASSIVE_YIELD_PAID', player: 'p1', network: 'Living', amount: 31 }] };
  const d = deriveSessionDisplay(snapshot({ playerId: 'p1', envelope: envelope(toClientView(projectForPlayer(withYield, 'p1')), { phase: 'playing' }) }));
  assert.deepEqual(d.lastIncomeEvent, { seq: started.nextSeq, payer: null, owner: 'p1', amount: 31, tileIndex: null });
});

test('deriveSessionDisplay (Stage 4): developmentPreviews has an entry ONLY for tileIndexes with a real, currently-legal DEVELOP_DISTRICT command, using the real authoritative developmentCostFor/incomeFor — never invented legality or a duplicated formula', () => {
  const started = startedState();
  const activePlayer = started.phase.kind === 'turn' ? started.phase.activePlayer : 'p1';
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const owned: GameState = {
    ...started,
    ownership: { ...started.ownership, [districtTile.index]: activePlayer },
    phase: { kind: 'turn', activePlayer, step: { kind: 'actions', developmentsThisTurn: 0 } },
  };
  const d = deriveSessionDisplay(snapshot({ playerId: activePlayer, envelope: envelope(toClientView(projectForPlayer(owned, activePlayer)), { phase: 'playing' }) }));

  const legalTileIndexes = (d.legalCommandList ?? []).filter((c) => c.type === 'DEVELOP_DISTRICT').map((c) => c.tileIndex);
  assert.ok(legalTileIndexes.includes(districtTile.index));
  assert.deepEqual(Object.keys(d.developmentPreviews ?? {}).map(Number).sort((a, b) => a - b), legalTileIndexes.slice().sort((a, b) => a - b));

  const preview = d.developmentPreviews?.[districtTile.index];
  assert.ok(preview);
  assert.equal(preview.cost, developmentCostFor(0));
  assert.equal(preview.currentIncome, incomeFor(owned, districtTile.index));
  const afterOneLevel: GameState = { ...owned, development: { ...owned.development, [districtTile.index]: 1 } };
  assert.equal(preview.incomeAfter, incomeFor(afterOneLevel, districtTile.index));
});

test("deriveSessionDisplay (Stage 4): incomingTradeOffers reads state.pendingTrades directly — the engine's own redaction already scopes it to offers where the viewer is the counterparty", () => {
  const started = startedState();
  const [p1, p2] = [started.players[0]!.id, started.players[1]!.id];
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const withTrade: GameState = {
    ...started,
    ownership: { ...started.ownership, [districtTile.index]: p2 },
    pendingTrades: { [p2]: { id: 7, proposer: p2, counterparty: p1, give: { districts: [districtTile.index], cash: 0 }, receive: { districts: [], cash: 125 }, survivedProposerTurnEnd: false } },
  };
  const viewOfRecipient = toClientView(projectForPlayer(withTrade, p1));
  const d1 = deriveSessionDisplay(snapshot({ playerId: p1, envelope: envelope(viewOfRecipient, { phase: 'playing' }) }));
  assert.deepEqual(d1.incomingTradeOffers, [{ tradeId: 7, proposer: p2, give: { tileIndex: districtTile.index, cash: 0 }, receive: { tileIndex: null, cash: 125 } }]);

  // The proposer's OWN view never contains their own offer back (LOCKED: "recipient only") — confirmed at the
  // engine/protocol layer already; this adapter must not invent it either.
  const viewOfProposer = toClientView(projectForPlayer(withTrade, p2));
  const d2 = deriveSessionDisplay(snapshot({ playerId: p2, envelope: envelope(viewOfProposer, { phase: 'playing' }) }));
  assert.deepEqual(d2.incomingTradeOffers, []);
});

test('deriveSessionDisplay (Stage 4): myPendingTrade is derived from the viewer\'s own TRADE_PROPOSED event, NOT from state.pendingTrades (which never contains the proposer\'s own offer back)', () => {
  const started = startedState();
  const [p1, p2] = [started.players[0]!.id, started.players[1]!.id];
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const withTrade: GameState = {
    ...started,
    ownership: { ...started.ownership, [districtTile.index]: p1 },
    pendingTrades: { [p1]: { id: 9, proposer: p1, counterparty: p2, give: { districts: [districtTile.index], cash: 0 }, receive: { districts: [], cash: 250 }, survivedProposerTurnEnd: false } },
    eventLog: [...started.eventLog, { seq: started.nextSeq, type: 'TRADE_PROPOSED', tradeId: 9, proposer: p1, counterparty: p2, give: { districts: [districtTile.index], cash: 0 }, receive: { districts: [], cash: 250 } }],
  };
  const view = toClientView(projectForPlayer(withTrade, p1));
  const d = deriveSessionDisplay(snapshot({ playerId: p1, envelope: envelope(view, { phase: 'playing' }) }));

  assert.deepEqual(d.myPendingTrade, { tradeId: 9, counterparty: p2, give: { tileIndex: districtTile.index, cash: 0 }, receive: { tileIndex: null, cash: 250 } });
});

test('deriveSessionDisplay (Stage 4): myPendingTrade is null once the viewer\'s own trade has been cancelled or resolved', () => {
  const started = startedState();
  const [p1, p2] = [started.players[0]!.id, started.players[1]!.id];
  const districtTile = started.board.find((t) => t.kind === 'district')!;
  const afterCancel: GameState = {
    ...started,
    eventLog: [
      ...started.eventLog,
      { seq: started.nextSeq, type: 'TRADE_PROPOSED', tradeId: 9, proposer: p1, counterparty: p2, give: { districts: [districtTile.index], cash: 0 }, receive: { districts: [], cash: 250 } },
      { seq: started.nextSeq + 1, type: 'TRADE_CANCELLED', tradeId: 9, cancelledBy: p1 },
    ],
  };
  const view = toClientView(projectForPlayer(afterCancel, p1));
  const d = deriveSessionDisplay(snapshot({ playerId: p1, envelope: envelope(view, { phase: 'playing' }) }));
  assert.equal(d.myPendingTrade, null);
});
