/**
 * Builds the frozen { playerView, presence, deadline } envelope for ONE
 * recipient (decision 8 / D3 / D7). The playerView is the engine's own
 * projection — rng removed, other players' sealed bids replaced by myBid —
 * so gameplay redaction lives in the engine, not here.
 *
 * One thing the engine deliberately keeps (deterministic replay depends on it)
 * must not cross the client boundary: `config.seed` (K-B2). The RNG is a pure
 * function of (seed, counter), so a client holding the seed could predict every
 * future die roll and Pulse reroll. It is stripped here, on the way out — the
 * authoritative GameState and the server-side replay record keep it.
 */

import { projectForPlayer } from './engine.ts';
import type { GameState, PlayerId } from './engine.ts';
import type { ClientPlayerView, Deadline, Envelope, Presence } from './messages.ts';

/** `projectForPlayer` for a client: the engine projection with `config.seed` removed. */
export function projectForClient(state: GameState, recipient: PlayerId): ClientPlayerView {
  const view = projectForPlayer(state, recipient);
  const { seed: _seed, ...config } = view.state.config;
  void _seed;
  return { ...view, state: { ...view.state, config } };
}

export function buildEnvelope(state: GameState | null, recipient: PlayerId, presence: Presence, deadline: Deadline | null): Envelope {
  return {
    playerView: state ? projectForClient(state, recipient) : null,
    presence,
    deadline,
  };
}
