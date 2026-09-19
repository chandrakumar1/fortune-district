/**
 * viewToState — Phase 4 Slice 2, adapter A.
 *
 * The server never sends a client anything shaped exactly like a GameState:
 * the engine's own projectForPlayer already strips `rng` and other players'
 * sealed bids, and the server additionally strips `config.seed` (K-B2).
 * Some engine helpers a client legitimately wants to call locally —
 * legalCommands, computeNetWorth, whoseDecision — take a full GameState,
 * though, and docs/SERVER_PROTOCOL.md §7 notes the client's own projection
 * is "sufficient" for computing its own legal commands.
 *
 * This adapter reshapes a ClientPlayerView into an object that satisfies the
 * GameState type, by fabricating only the pieces a ClientPlayerView never
 * carries:
 *
 *   - `rng`          — never sent to any client; a fixed placeholder.
 *   - `config.seed`  — stripped by K-B2; a fixed placeholder, never the real
 *                       seed and never guessed at.
 *   - `auction.bids` — only the viewer's own bid is ever known client-side
 *                       (`myBid`); reconstructed as that one entry, or empty.
 *
 * None of the three are authoritative — they exist only so the result
 * type-checks as a GameState. `ClientState.fabricated` names exactly which
 * ones were fabricated for a given call, so callers can keep them visibly
 * separate from real data. This function performs no game action, generates
 * no command, and touches no randomness — it only reshapes data already
 * present in the view.
 *
 * `ClientState.state` is a client presentation projection, not authoritative
 * state — it must never be treated as a substitute GameState beyond the uses
 * below, and the fabricated `auction.bids` must never be read as the
 * complete bid map or sent back to the server. Per-helper safety:
 *
 *   - `legalCommands(state, viewer)` — safe: the only hidden field it reads
 *     in the auction phase is the actor's own `bids` entry, which is exactly
 *     what `auction.bids` reconstructs from `myBid`. Not verified safe for
 *     any actor other than `viewer`.
 *   - `computeNetWorth(state, player)` — safe: it reads only cash, debt,
 *     creditLine, ownership, pricePaid and upgradeSpend, none of which are
 *     fabricated.
 *   - `whoseDecision(state)` — NOT safe during the `'auction'` phase: it
 *     needs every eligible bidder's status, and `auction.bids` here only
 *     ever contains the viewer's own entry. Do not call it on this state
 *     while `state.phase.kind === 'auction'`.
 */

import type { AuctionState, Credits, GameState, PlayerId, RngState } from '../engine.ts';
import type { ClientPlayerView } from '../protocol.ts';

/** Never real: the client never receives the authoritative RNG state (K-B2). */
const FABRICATED_RNG: RngState = { seed: 0, counter: 0 };

/** Never real: the client never receives the authoritative match seed (K-B2). */
const FABRICATED_SEED: Credits = 0;

export type FabricatedField = 'rng' | 'config.seed' | 'auction.bids';

export interface ClientState {
  readonly viewer: PlayerId;
  /**
   * Structurally a GameState so it can be passed to engine helpers that
   * require the full shape (legalCommands, computeNetWorth, whoseDecision).
   * See `fabricated` below for which parts of it are not authoritative.
   */
  readonly state: GameState;
  /**
   * Field paths on `state` that are fabricated, not authoritative. Never
   * display or send these onward. In particular, `'auction.bids'` means
   * `state.auction.bids` holds at most the viewer's own entry — never treat
   * it as the complete auction bid map.
   */
  readonly fabricated: readonly FabricatedField[];
}

function reconstructAuction(auction: ClientPlayerView['state']['auction'], viewer: PlayerId): AuctionState | null {
  if (!auction) return null;
  const { myBid, ...rest } = auction;
  return { ...rest, bids: myBid !== null ? { [viewer]: myBid } : {} };
}

/**
 * Reshape a client-safe player view into a GameState-shaped object usable by
 * engine helpers that expect the full type. Pure: does not mutate `view`.
 */
export function viewToState(view: ClientPlayerView): ClientState {
  const viewer = view.viewer;
  const { config, auction, ...rest } = view.state;

  const state: GameState = {
    ...rest,
    config: { ...config, seed: FABRICATED_SEED },
    auction: reconstructAuction(auction, viewer),
    rng: FABRICATED_RNG,
  };

  const fabricated: FabricatedField[] = ['rng', 'config.seed'];
  if (auction) fabricated.push('auction.bids');

  return { viewer, state, fabricated };
}
