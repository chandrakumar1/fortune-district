/**
 * viewToState — Phase 4 Slice 2, adapter A. Rewritten for Stage 4 (engine-v2
 * client migration) against the real v2 `ClientPlayerView`.
 *
 * The server never sends a client anything shaped exactly like a GameState:
 * engine-v2's own `projectForPlayer` adds the viewer's own `myBid` to an
 * auction phase (S18b: the bids themselves are public) and redacts
 * `pendingTrades` down to counterparty-only entries; the server additionally strips `rng` and `config.seed` before relaying the
 * envelope (the server-side projection step's own header explains why
 * engine-v2's projection alone is not wire-safe — it does NOT strip `rng`,
 * unlike v0.1's engine did).
 *
 * Some engine helpers a client legitimately wants to call locally —
 * `legalCommands`, `netWorthFor` — take a full `GameState`. This adapter
 * reshapes a `ClientPlayerView` into an object that satisfies the `GameState`
 * type, by fabricating only the ONE piece a `ClientPlayerView` never
 * carries at all: `rng` (a fixed placeholder, never guessed at). Unlike
 * v0.1's version of this file, there is no `config.seed` field to fabricate
 * separately (engine-v2's `MatchConfig` has no `seed` field on the client's
 * own schema distinction — the real `MatchConfig.seed` is simply omitted
 * from `ClientPlayerView.state.config`, not nulled/replaced), and
 * `pendingTrades` needs NO reconstruction at all — unlike v0.1's `auction`
 * field (a `null | AuctionState` sibling of `phase`), engine-v2's trade
 * visibility redaction already leaves `pendingTrades` in exactly the shape
 * `legalCommands` needs (full entries for trades where the viewer is the
 * counterparty; absent entries otherwise) with no placeholder required.
 *
 * `auction.bids` (nested directly in `state.phase` when
 * `phase.kind === 'auction'`) needs NO reconstruction since S18b: auctions
 * are ascending and open, so the view carries the full public `bids` map
 * (every player's latest bid) plus the viewer's own `myBid`, which is simply
 * dropped here.
 *
 * None of the fabricated pieces are authoritative. `ClientState.fabricated`
 * names exactly which ones were fabricated for a given call, so callers can
 * keep them visibly separate from real data. This function performs no game
 * action, generates no command, and touches no randomness — it only
 * reshapes data already present in the view.
 *
 * (`config.seed` is also fabricated, same as `rng` — `GameState.config` is a
 * required `MatchConfig` with a required `seed` field, but the server strips
 * it before the view ever reaches the client, so a placeholder is needed
 * purely to satisfy the type; see `FABRICATED_SEED` below.)
 *
 * `ClientState.state` is a client presentation projection, not authoritative
 * state — it must never be treated as a substitute GameState beyond the uses
 * below, and the fabricated fields must never be sent back to the server. Per-helper safety:
 *
 *   - `legalCommands(state, viewer)` — safe for `viewer`'s own commands
 *     (in the `'auction'` phase it reads the public `bids` map to find the
 *     high bid and the next minimum bid). Not verified safe for any actor
 *     other than `viewer` (e.g. do not call this to determine what a
 *     DIFFERENT player's legal commands are).
 *   - `netWorthFor(state, player)` — safe for ANY player, not just the
 *     viewer: it reads only `board`, `ownership`, `pledged`,
 *     `developmentSpend`, and `players[].{cash,debt}` — all of which are
 *     real, unredacted, public state (confirmed against
 *     `packages/engine-v2/src/wealth.ts`), untouched by the fabricated
 *     fields (`rng`, `config.seed`) this adapter introduces.
 */

import type { Credits, GameState, PlayerId, RngState } from '../engine.ts';
import type { ClientPlayerView } from '../protocol.ts';

/** Never real: the client never receives the authoritative RNG state. */
const FABRICATED_RNG: RngState = { seed: 0, counter: 0 };

/** Never real: the client never receives the authoritative match seed — the server strips it before the view is ever sent. A fixed placeholder purely to satisfy `MatchConfig`'s required `seed` field; never the real seed and never guessed at. */
const FABRICATED_SEED: Credits = 0;

export type FabricatedField = 'rng' | 'config.seed';

export interface ClientState {
  readonly viewer: PlayerId;
  /**
   * Structurally a GameState so it can be passed to engine helpers that
   * require the full shape (`legalCommands`). See `fabricated` below for
   * which parts of it are not authoritative.
   */
  readonly state: GameState;
  /**
   * Field paths on `state` that are fabricated, not authoritative. Never
   * display or send these onward.
   */
  readonly fabricated: readonly FabricatedField[];
}

/**
 * Reshape a client-safe player view into a GameState-shaped object usable by
 * engine helpers that expect the full type. Pure: does not mutate `view`.
 */
export function viewToState(view: ClientPlayerView): ClientState {
  const viewer = view.viewer;
  const { phase: viewedPhase, config, ...rest } = view.state;

  const fabricated: FabricatedField[] = ['rng', 'config.seed'];
  let phase: GameState['phase'];
  if (viewedPhase.kind === 'auction') {
    const { myBid: _myBid, ...restOfPhase } = viewedPhase; // S18b: `bids` is the real, public map — kept as-is
    void _myBid;
    phase = restOfPhase;
  } else {
    phase = viewedPhase;
  }

  const state: GameState = { ...rest, phase, config: { ...config, seed: FABRICATED_SEED }, rng: FABRICATED_RNG };

  return { viewer, state, fabricated };
}
