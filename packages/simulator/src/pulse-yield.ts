/**
 * S27f — MEASUREMENT ONLY: City Pulse applied to PASSIVE NETWORK YIELD, modelled in the simulator, not the engine.
 *
 * engine-v2 pays passive yield in `endRound` (turn.ts) immediately after `ROUND_ENDED` and BEFORE that boundary's City
 * Pulse step, so the event in force for the round that just ended is the pre-step state's `cityPulse.active`. This
 * module corrects the owner's cash after the engine step by `fraction(amount, rate) − amount` (the engine's own
 * round-down) for a network that event boosts or suppresses. Landing income keeps the engine's treatment.
 *
 * The one place the engine looks at cash inside that same step is the round-12 `endMatch` ranking; when the step
 * ended the match, the ranking is recomputed by the engine's rule (`netWorthFor`, descending, ties in seat order —
 * a stable sort over `players`) and the `ended` phase and `MATCH_ENDED` event are rewritten to match. A state edited
 * here no longer replays from its commands alone — `replay`/`checkDeterminism` do not use this model.
 */
import { fraction, netWorthFor } from './engine-v2.ts';
import type { GameEvent, GameState, NetworkId, PlayerId } from './engine-v2.ts';

export interface Rate {
  readonly numerator: number;
  readonly denominator: number;
}
export interface PulseYieldModel {
  readonly boost: Rate;
  readonly suppress: Rate;
}
/** The engine's own City Pulse rates (×3/2, ×3/5), applied to passive yield. */
export const PULSE_YIELD_ENGINE_RATES: PulseYieldModel = { boost: { numerator: 3, denominator: 2 }, suppress: { numerator: 3, denominator: 5 } };
/** The stronger variant: ×2, ×1/2. */
export const PULSE_YIELD_STRONG: PulseYieldModel = { boost: { numerator: 2, denominator: 1 }, suppress: { numerator: 1, denominator: 2 } };

/** The model's rate on `network` while `event` is in force (null: not touched). */
export function yieldRateFor(model: PulseYieldModel, event: { readonly boosted: NetworkId; readonly suppressed: NetworkId } | null, network: NetworkId): Rate | null {
  if (event === null) return null;
  if (event.boosted === network) return model.boost;
  if (event.suppressed === network) return model.suppress;
  return null;
}

export interface YieldAdjustment {
  readonly player: PlayerId;
  readonly network: NetworkId;
  /** The round whose end paid the yield. */
  readonly round: number;
  readonly amount: number;
  readonly delta: number;
}

/**
 * The state after one engine step, with the model applied to any passive yield that step paid. `before` is the
 * state the command was applied to (its `cityPulse.active` is the event in force for the round just ended).
 */
export function applyPulseYield(before: GameState, after: GameState, events: readonly GameEvent[], model: PulseYieldModel): { readonly state: GameState; readonly adjustments: readonly YieldAdjustment[] } {
  const active = before.cityPulse?.active ?? null;
  if (active === null) return { state: after, adjustments: [] };
  const adjustments: YieldAdjustment[] = [];
  const cash = new Map<PlayerId, number>();
  for (const e of events) {
    if (e.type !== 'PASSIVE_YIELD_PAID') continue;
    const rate = yieldRateFor(model, active, e.network);
    if (rate === null) continue;
    const delta = fraction(e.amount, rate.numerator, rate.denominator) - e.amount;
    if (delta === 0) continue;
    cash.set(e.player, (cash.get(e.player) ?? 0) + delta);
    adjustments.push({ player: e.player, network: e.network, round: before.round, amount: e.amount, delta });
  }
  if (adjustments.length === 0) return { state: after, adjustments };
  let state: GameState = { ...after, players: after.players.map((p) => (cash.has(p.id) ? { ...p, cash: p.cash + cash.get(p.id)! } : p)) };
  if (state.phase.kind === 'ended') {
    const ranking = state.players.map((p) => ({ player: p.id, netWorth: netWorthFor(state, p.id).total })).sort((a, b) => b.netWorth - a.netWorth);
    const winner = ranking[0]!.player;
    const log = state.eventLog.map((e) => (e.type === 'MATCH_ENDED' ? { ...e, winner, ranking } : e));
    state = { ...state, phase: { kind: 'ended', winner }, eventLog: log };
  }
  return { state, adjustments };
}
