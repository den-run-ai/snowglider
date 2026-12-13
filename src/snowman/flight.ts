// Shared ballistic travel and the short look-ahead used to prepare for contact.
import type { PlanarVelocity, PlayerPos, TerrainHeightFn } from './index.js';

// Air drag is a rate per SECOND, independent of the ground friction model.
// Integrate dv/dt = −kv analytically, retaining ~95% of momentum after 1 s.
// expm1 keeps the displacement accurate even for a sliver of a crest crossing.
export const AIR_DRAG = 0.05;
export const airTravel = (dt: number) => -Math.expm1(-AIR_DRAG * dt) / AIR_DRAG;

// The winding approaches scrub speed. A line rider crosses the lips at ~5–10
// m/s downhill. A committed run clears 7, while a paced line can roll over them.
// Ignore the low, smoothly tapered shoulders even at speed.
export const KICKER_MIN_FORWARD = 7;
export const KICKER_MIN_RISE = 0.8;

// The animation starts to show a missed flip at the same angle as the judge.
export const FLIP_LAND_TOL_DEG = 75;
export const WIPEOUT_FLIP_RESIDUAL_DEG = 120;

// Match the 60 Hz physics grid over the next ~0.42 s. Cache the drag
// integral so the preview only needs terrain samples and arithmetic.
const preview = Array.from({ length: 25 }, (_, i) => {
  const t = (i + 1) / 60;
  return { t, travel: airTravel(t) };
});

/** First contact on the current course. Recompute after steering. A flight
 * can meet a bank and clear a later drop, so a positive gap at the end of
 * the preview does not imply open air. Physics still owns the actual grade. */
export function landingTime(pos: PlayerPos, velocity: PlanarVelocity, vy: number,
  gravity: number, height: TerrainHeightFn): number {
  const gap = (t: number, d: number) =>
    pos.y + (vy - 0.5 * gravity * t) * t - height(pos.x + velocity.x * d, pos.z + velocity.z * d);
  let lo = 0;
  for (const { t, travel } of preview) {
    if (gap(t, travel) <= 0) {
      // Refine only the first intersected tick, to about two milliseconds.
      let hi = t;
      for (let i = 0; i < 3; i++) {
        const mid = (lo + hi) / 2;
        if (gap(mid, airTravel(mid)) > 0) lo = mid;
        else hi = mid;
      }
      return (lo + hi) / 2;
    }
    lo = t;
  }
  return Infinity;
}
