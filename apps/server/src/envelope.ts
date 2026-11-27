/**
 * Builds the frozen { playerView, presence, deadline } envelope for ONE
 * recipient (decision 8 / D3 / D7). The playerView is the engine's own
 * projection — the recipient's own myBid added to an auction phase (S18b:
 * the bids themselves are public), pending trades redacted to recipient-only — so gameplay redaction lives in the engine,
 * not here.
 *
 * Stage 3 finding (not present in v0.1): engine-v2's own `projectForPlayer`
 * does NOT strip `rng` — its own doc comment says this is deliberate
 * ("nothing in the v0.2 design says this is required"). `GameState.rng`
 * (`{seed, counter}`) is a direct, literal PRNG state a client could use to
 * predict every future dice roll — stripped here, same as v0.1's single
 * `config.seed` redaction, but now covering two fields instead of one. The
 * authoritative GameState and the server-side replay record keep both.
 */

import { projectForPlayer } from './engine.ts';
import type { GameState, PlayerId } from './engine.ts';
import type { ClientPlayerView, Deadline, Envelope, Presence } from './protocol.ts';

/** `projectForPlayer` for a client: the engine projection with `rng` and `config.seed` removed. */
export function projectForClient(state: GameState, recipient: PlayerId): ClientPlayerView {
  const view = projectForPlayer(state, recipient);
  const { rng: _rng, config, ...rest } = view.state;
  void _rng;
  const { seed: _seed, ...safeConfig } = config;
  void _seed;
  return { ...view, state: { ...rest, config: safeConfig } };
}

export function buildEnvelope(state: GameState | null, recipient: PlayerId, presence: Presence, deadline: Deadline | null): Envelope {
  return {
    playerView: state ? projectForClient(state, recipient) : null,
    presence,
    deadline,
  };
}
