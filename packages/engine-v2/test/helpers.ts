/**
 * Test helpers. State is plain data, so scenarios are built by patching a
 * started state rather than by scripting dozens of commands. Mirrors
 * packages/engine/test/helpers.ts's conventions, adapted to this slice's
 * smaller command set (no auctions, no round concept).
 */

import { applyCommand, createInitialState } from '../src/engine.ts';
import type { AuctionReturn, Command, DevelopmentLevel, GameEvent, GameState, PlayerId, PlayerState, TileIndex, TradeOffer, TurnStep } from '../src/index.ts';

export const P = ['a', 'b', 'c', 'd'] as const;

export function lobby(n = 3, seed = 42): GameState {
  return createInitialState({
    matchId: 'test',
    seed,
    players: P.slice(0, n).map((id) => ({ id, displayName: id.toUpperCase() })),
  });
}

export function started(n = 3, seed = 42): GameState {
  return must(applyCommand(lobby(n, seed), { type: 'START_MATCH', by: 'host' })).state;
}

export function must(result: ReturnType<typeof applyCommand>): { state: GameState; events: readonly GameEvent[] } {
  if (!result.ok) throw new Error(`expected ok, got ${result.error.code}: ${result.error.message}`);
  return result;
}

export function mustFail(result: ReturnType<typeof applyCommand>): string {
  if (result.ok) throw new Error('expected a RuleViolation, got ok');
  return result.error.code;
}

export function apply(state: GameState, ...commands: Command[]): { state: GameState; events: GameEvent[] } {
  let s = state;
  const events: GameEvent[] = [];
  for (const c of commands) {
    const r = must(applyCommand(s, c));
    s = r.state;
    events.push(...r.events);
  }
  return { state: s, events };
}

export function player(state: GameState, id: PlayerId): PlayerState {
  const p = state.players.find((x) => x.id === id);
  if (!p) throw new Error(`no player ${id}`);
  return p;
}

export function active(state: GameState): PlayerId {
  if (state.phase.kind !== 'turn') throw new Error(`not a turn phase: ${state.phase.kind}`);
  return state.phase.activePlayer;
}

export function patchPlayer(state: GameState, id: PlayerId, patch: Partial<PlayerState>): GameState {
  return { ...state, players: state.players.map((p) => (p.id === id ? { ...p, ...patch } : p)) };
}

export function setStep(state: GameState, step: TurnStep): GameState {
  return { ...state, phase: { kind: 'turn', activePlayer: active(state), step } };
}

export function withDice(state: GameState, dice: readonly [number, number]): GameState {
  return setStep(state, { kind: 'roll', dice });
}

export function actionsStep(state: GameState, developmentsThisTurn = 0): GameState {
  return setStep(state, { kind: 'actions', developmentsThisTurn });
}

/**
 * PROPOSED/TEMPORARY foundational state (Phase C2) — directly opens an
 * obligation phase, independent of how it was reached. Also zeroes the
 * payer's cash (unless overridden): in real play cash is always fully
 * exhausted before this phase opens (§25.6 step 1 always runs first), so
 * this matches the phase's actual invariant rather than leaving a
 * directly-constructed test state with unrealistic spare cash.
 * `emergencyCreditUsed` defaults to `false` (§25.6 step 4, Phase C5) —
 * matching a freshly-opened crisis — but can be overridden to construct a
 * state where this crisis has already drawn its one allowed credit draw.
 */
export function inObligation(
  state: GameState,
  payer: PlayerId,
  owedTo: PlayerId,
  tileIndex: TileIndex,
  amountRemaining: number,
  payerCash = 0,
  emergencyCreditUsed = false,
): GameState {
  return patchPlayer({ ...state, phase: { kind: 'obligation', payer, owedTo, tileIndex, amountRemaining, emergencyCreditUsed } }, payer, { cash: payerCash });
}

export function own(state: GameState, id: PlayerId, tileIndex: TileIndex, level: DevelopmentLevel = 0, developmentSpend = 0): GameState {
  return {
    ...state,
    ownership: { ...state.ownership, [tileIndex]: id },
    development: { ...state.development, [tileIndex]: level },
    developmentSpend: { ...state.developmentSpend, [tileIndex]: developmentSpend },
  };
}

/** PROPOSED/TEMPORARY foundational state (Phase C1) — directly sets a district's pledged flag, independent of ownership. */
export function pledge(state: GameState, tileIndex: TileIndex, pledged = true): GameState {
  return { ...state, pledged: { ...state.pledged, [tileIndex]: pledged } };
}

/**
 * PROPOSED/TEMPORARY foundational state (Phase C7) — directly opens an
 * auction phase for an unowned district, independent of how it was reached
 * (normally bankruptcy's release or a decline, see engine.ts). `returnTo`
 * defaults to the first eligible player and the `'startTurn'` resume mode
 * (a bankruptcy-style cascade — a fresh turn begins once it resolves),
 * matching every existing caller's intent; pass `resumeTo` for a
 * decline-style scenario (the SAME player's turn resuming at `'actions'`
 * instead — Phase C10, see `AuctionReturn` in types.ts). Does not touch
 * `ownership`/`development` — callers are responsible for leaving the
 * target tile unowned, exactly as a real release/decline already
 * guarantees.
 */
export function inAuction(
  state: GameState,
  tileIndex: TileIndex,
  eligible: readonly PlayerId[],
  minimumBid: number,
  queue: readonly TileIndex[] = [],
  returnTo?: PlayerId,
  resumeTo?: { player: PlayerId; developmentsThisTurn: number },
): GameState {
  const resume: AuctionReturn = resumeTo
    ? { kind: 'resumeActions', player: resumeTo.player, developmentsThisTurn: resumeTo.developmentsThisTurn }
    : { kind: 'startTurn', player: returnTo ?? eligible[0]! };
  return { ...state, phase: { kind: 'auction', tileIndex, eligible, minimumBid, bids: {}, passed: [], queue, returnTo: resume } };
}

/** Directly places a pending trade for `proposer`, independent of how it was reached (normally PROPOSE_TRADE, see engine.ts). Does not touch ownership/cash — callers are responsible for a consistent underlying state. `id` defaults to an arbitrary fixed value; override it to test stale-`tradeId` scenarios. `survivedProposerTurnEnd` defaults to `false` (freshly proposed) — pass `true` to construct an offer that is one proposer-TURN_ENDED away from expiring. */
export function withPendingTrade(
  state: GameState,
  proposer: PlayerId,
  counterparty: PlayerId,
  give: TradeOffer,
  receive: TradeOffer,
  id = 1,
  survivedProposerTurnEnd = false,
): GameState {
  return { ...state, pendingTrades: { ...state.pendingTrades, [proposer]: { id, proposer, counterparty, give, receive, survivedProposerTurnEnd } } };
}

export function offer(districts: readonly TileIndex[] = [], cash = 0): TradeOffer {
  return { districts, cash };
}

export function eventsOf<T extends GameEvent['type']>(events: readonly GameEvent[], type: T): Extract<GameEvent, { type: T }>[] {
  return events.filter((e): e is Extract<GameEvent, { type: T }> => e.type === type);
}

/**
 * Land the active player on tile (from + steps) by fixing two dice whose sum
 * is `steps`. Two dice sum to at least 2, so for steps < 2 the start tile is
 * moved back and the sum raised to 2 — the destination is unchanged.
 */
export function moveBy(state: GameState, from: TileIndex, steps: number): { state: GameState; events: GameEvent[] } {
  const id = active(state);
  let start = from;
  let total = steps;
  if (total < 2) {
    start = (from - (2 - total) + 24) % 24;
    total = 2;
  }
  if (total > 12) throw new Error('two dice sum to at most 12');
  const a = Math.min(6, total - 1);
  const dice: readonly [number, number] = [a, total - a];
  const s = withDice(patchPlayer(state, id, { position: start }), dice);
  return apply(s, { type: 'ADVANCE', by: id });
}
