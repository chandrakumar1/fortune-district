/**
 * walkTimeline — S17a: the pawn walk as a pure function of ELAPSED TIME. Given how long the walk has been running,
 * it says where the pawn is (squashing, or between which two tiles and how far along) and how many hops have
 * finished. Frame rate never enters into it: sample it at 144 fps or at 8 fps and the pose at any instant is the
 * same, and the walk ends at exactly `totalMs`.
 */

export interface WalkPlan {
  /** Number of tile-to-tile hops (path length − 1). */
  readonly hops: number;
  /** Duration of one hop. */
  readonly stepMs: number;
  /** The anticipation squash before the first hop (out + back). */
  readonly squashMs: number;
}

export interface WalkPose {
  /** 0…1…0 squash intensity while squashing, else 0. */
  readonly squash: number;
  /** The hop in progress (0-based; `from` tile index into the path), clamped to the last hop. */
  readonly hop: number;
  /** Eased progress through that hop (Sine.easeInOut), 0…1. */
  readonly eased: number;
  /** Hops completed so far. */
  readonly hopsDone: number;
}

export function walkTotalMs(plan: WalkPlan): number {
  return plan.squashMs + plan.hops * plan.stepMs;
}

export function walkPose(plan: WalkPlan, elapsedMs: number): WalkPose {
  const t = Math.max(0, Math.min(elapsedMs, walkTotalMs(plan)));
  if (t < plan.squashMs) return { squash: Math.sin((t / plan.squashMs) * Math.PI), hop: 0, eased: 0, hopsDone: 0 };
  const walked = t - plan.squashMs;
  const hopsDone = Math.min(plan.hops, Math.floor(walked / plan.stepMs + 1e-9));
  const hop = Math.min(plan.hops - 1, hopsDone);
  const frac = Math.min(1, (walked - hop * plan.stepMs) / plan.stepMs);
  return { squash: 0, hop, eased: 0.5 - 0.5 * Math.cos(Math.PI * frac), hopsDone };
}
