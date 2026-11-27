/**
 * landingGate — S10: the action panel's landing outcome (buy/decline, develop, obligation, auction, income) waits for
 * the pawn to arrive. Pure, testable decision; BoardScene reports arrival, App.tsx holds the panel until then.
 *
 * A move is identified by its authoritative `PLAYER_MOVED` seq (SessionDisplay.lastMoveRoll.seq — the same signal
 * BoardScene's dice/movement gate keys on since S5). The panel's landing content is held from the render in which a
 * new move seq first appears until the board reports that move's presentation complete (dice settled, held pawn
 * released, walk finished). It is never held forever: the board resolves interruptions itself (S3: hidden tab,
 * watchdog, teardown), and the panel releases on its own after LANDING_GATE_FAILSAFE_MS regardless.
 */

/** Longest a landing outcome is ever held, even if the board never reports arrival (the slowest real presentation — a 3 s tumble safety stop, settle, hold, a 12-tile walk — is well under this). */
export const LANDING_GATE_FAILSAFE_MS = 6000;

/** True while the latest move (`currentMoveSeq`) has not yet been reported arrived by the board (`arrivedMoveSeq`). No move yet → never pending. */
export function isLandingPending(currentMoveSeq: number | null, arrivedMoveSeq: number | null): boolean {
  return currentMoveSeq !== null && currentMoveSeq !== arrivedMoveSeq;
}
