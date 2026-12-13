// Shared ballistic travel and the short look-ahead used to prepare for contact.
import { crossedKickerLip } from '../mountains/terrain.js';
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

/** Preview the next fraction of a second along the current flight path. Recompute
 * after steering. The kernel still resolves the actual contact and grade itself.
 * A fall over a drop can be descending for a long time before the skis need to open. */
export function landingTime(pos: PlayerPos, velocity: PlanarVelocity, vy: number,
  gravity: number, height: TerrainHeightFn): number {
  let lo = 0, hi = 0.42;
  const gap = (t: number) => {
    const d = airTravel(t);
    return pos.y + (vy - 0.5 * gravity * t) * t - height(pos.x + velocity.x * d, pos.z + velocity.z * d);
  };
  // Usually a single height sample. A short bracketed solve handles transitions,
  // cross slopes and closing on a rising face even while still climbing.
  // The horizon may already be past the drop while the near side of
  // a kicker intersects the flight. Test the crest before the runout.
  const travel = airTravel(hi);
  const lip = crossedKickerLip(pos.x, pos.z, pos.x + velocity.x * travel, pos.z + velocity.z * travel);
  if (lip && pos.z > lip.z) {
    const atLip = -Math.log1p(-AIR_DRAG * (lip.z - pos.z) / velocity.z) / AIR_DRAG;
    const crestY = pos.y + (vy - 0.5 * gravity * atLip) * atLip;
    if (crestY <= height(lip.x, lip.z)) hi = atLip;
    else if (gap(hi) > 0) return Infinity;
  } else if (gap(hi) > 0) return Infinity;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2;
    if (gap(mid) > 0) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}
