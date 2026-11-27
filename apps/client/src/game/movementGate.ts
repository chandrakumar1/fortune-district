/**
 * movementGate — S3: the pure, Phaser-free decision logic that sequences
 * pawn movement AFTER the dice presentation (tumble → settle → short hold).
 *
 * BoardScene owns the timers and tweens; this module owns only the decisions,
 * so the hold / release / stale-data reconciliation rules can be unit-tested
 * without a canvas. It never computes a destination: a held movement records
 * only the tile the pawn is visibly parked on, and the destination is read from
 * the LATEST authoritative data at the moment it resolves, so a stale position
 * can never be replayed.
 *
 * Dice presentation phases:
 *   idle      nothing in flight; movement animates immediately
 *   tumbling  Roll Dice was clicked, the result hasn't arrived yet
 *   settling  a new authoritative roll arrived; the settle animation is playing
 *   holding   the settle finished; a short read-the-number pause before release
 */

/**
 * Pause after the dice settle finishes, before held movement is released, so the player can read the number.
 * S16: 400 → 250 ms (400 read as too long in play). The server's bot pacing contract mirrors this value
 * (its BOT_LANDING_BASE_MS; see docs/SERVER_PROTOCOL.md, "Bot pacing").
 */
export const DICE_SETTLE_HOLD_MS = 250;
/** Per-tile duration of the step-by-step pawn walk. */
export const MOVE_STEP_MS = 120;
/**
 * Wall-clock safety net: if a held movement has not resolved this long after the hold began, it is snapped to the
 * authoritative position. Phaser's scene clock freezes while the tab is hidden, so this uses a real timer.
 */
export const HELD_MOVEMENT_WATCHDOG_MS = 4000;

export type DicePhase = 'idle' | 'tumbling' | 'settling' | 'holding';

/** What to do with one token's position update right now. */
export type MovementDecision =
  | { readonly kind: 'none' }
  | { readonly kind: 'hold' }
  | { readonly kind: 'animate'; readonly from: number; readonly to: number };

/** How a held movement resolves: walk from where the pawn is parked to the latest position, or snap straight there. */
export type MovementResolution =
  | { readonly playerId: string; readonly kind: 'animate'; readonly from: number; readonly to: number }
  | { readonly playerId: string; readonly kind: 'snap'; readonly tile: number };

/** Looks up a player's LATEST authoritative tile, or undefined if that player no longer has a token. */
export type LatestTileLookup = (playerId: string) => number | undefined;

export class MovementGate {
  #phase: DicePhase = 'idle';
  /** playerId → the tile that player's pawn is visibly parked on while its movement is held. */
  readonly #held = new Map<string, number>();
  /** Bumped by every settle and every interrupt, so a stale settle-complete or release callback is ignored. */
  #generation = 0;

  get phase(): DicePhase {
    return this.#phase;
  }

  /** True while any part of the dice presentation (tumble, settle or hold) is still playing. */
  get inFlight(): boolean {
    return this.#phase !== 'idle';
  }

  get hasHeld(): boolean {
    return this.#held.size > 0;
  }

  /** The tile a held pawn is parked on, or undefined if that player's movement isn't held. */
  heldFrom(playerId: string): number | undefined {
    return this.#held.get(playerId);
  }

  /** The local player's roll was dispatched: the tumble starts. No-op if a presentation is already in flight. */
  beginTumble(): void {
    if (this.#phase === 'idle') this.#phase = 'tumbling';
  }

  /** A new authoritative roll arrived and its settle animation is starting. Returns the generation to pass to `settleComplete`/`release`. */
  beginSettle(): number {
    this.#phase = 'settling';
    return ++this.#generation;
  }

  /** The settle animation finished. Returns true if the read-the-number hold should now be scheduled. */
  settleComplete(generation: number): boolean {
    if (generation !== this.#generation || this.#phase !== 'settling') return false;
    this.#phase = 'holding';
    return true;
  }

  /**
   * Decides what one token's update does. `prevTile` is the tile in the previous data (undefined for a new token),
   * `nextTile` the tile in the newly arrived data. `isMoving`: that pawn is mid-walk right now (the walk reconciles
   * to the latest position itself when it ends). `newRollArriving`: this same update carries a new authoritative
   * roll, whose settle is about to start.
   */
  observe(playerId: string, prevTile: number | undefined, nextTile: number, opts: { readonly isMoving: boolean; readonly newRollArriving: boolean }): MovementDecision {
    // A duplicate update with an unchanged position never triggers movement. An existing hold is kept as it is.
    if (prevTile === undefined || prevTile === nextTile) return { kind: 'none' };
    if (opts.isMoving) return { kind: 'none' };
    // Already held: keep the original parked tile; the destination is resolved from the latest data at release.
    if (this.#held.has(playerId)) return { kind: 'hold' };
    if (this.inFlight || opts.newRollArriving) {
      this.#held.set(playerId, prevTile);
      return { kind: 'hold' };
    }
    return { kind: 'animate', from: prevTile, to: nextTile };
  }

  /** Hold a pawn parked at `tile` (used when a walk ends while a newer roll's presentation is in flight). */
  holdAt(playerId: string, tile: number): void {
    if (!this.#held.has(playerId)) this.#held.set(playerId, tile);
  }

  /**
   * The hold after a settle elapsed: release every held movement, resolved against the LATEST authoritative data.
   * Returns null (and changes nothing) if this callback is stale (a newer settle or an interrupt happened since).
   */
  release(generation: number, latestTileOf: LatestTileLookup): MovementResolution[] | null {
    if (generation !== this.#generation || this.#phase !== 'holding') return null;
    this.#phase = 'idle';
    return this.#drain(latestTileOf, false);
  }

  /**
   * The presentation was interrupted (tab hidden, tumble timed out with no result, watchdog, data cleared): every
   * held movement snaps to the latest authoritative tile and the gate returns to idle. Any pending settle-complete
   * or release callback becomes stale.
   */
  interrupt(latestTileOf: LatestTileLookup): MovementResolution[] {
    this.#phase = 'idle';
    this.#generation++;
    return this.#drain(latestTileOf, true);
  }

  /** The tumble's own safety stop fired. Only an interruption if no result ever arrived (still tumbling). */
  tumbleTimedOut(latestTileOf: LatestTileLookup): MovementResolution[] | null {
    return this.#phase === 'tumbling' ? this.interrupt(latestTileOf) : null;
  }

  /** A player's token disappeared; drop any hold for it. */
  forget(playerId: string): void {
    this.#held.delete(playerId);
  }

  /** Scene teardown: drop everything. */
  reset(): void {
    this.#phase = 'idle';
    this.#generation++;
    this.#held.clear();
  }

  #drain(latestTileOf: LatestTileLookup, snap: boolean): MovementResolution[] {
    const out: MovementResolution[] = [];
    for (const [playerId, from] of this.#held) {
      const latest = latestTileOf(playerId);
      if (latest === undefined) continue; // that token is gone; nothing to place
      if (snap || latest === from) out.push({ playerId, kind: 'snap', tile: latest });
      else out.push({ playerId, kind: 'animate', from, to: latest });
    }
    this.#held.clear();
    return out;
  }
}
