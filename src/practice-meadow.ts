// An untimed, obstacle-free slope. Only the Practice button selects it. Replays
// reuse the same scene and leaving the menu's page cannot turn this into a race.
import { CANONICAL_START_Z, CANONICAL_FINISH_Z } from './descent.js';

export const MEADOW_GRADE = 0.22;
const MEADOW_HALF_WIDTH = 40;

/** A smooth green pitch at every point, including when crossing the hill. */
export function meadowHeight(z: number): number {
  return 20 + MEADOW_GRADE * (z - CANONICAL_START_Z);
}

/** Four gentle arcs through the three banners. The marks are entirely optional. */
export function meadowLine(z: number): number {
  const progress = (CANONICAL_START_Z - z) / (CANONICAL_START_Z - CANONICAL_FINISH_Z);
  return 6 * Math.sin(4 * Math.PI * progress);
}

/**
 * Ease a sustained outward traverse into a downhill glide at either shoulder.
 * Even a held turn cannot take a learner off the mountain. Braking and turning
 * back in are always free. The velocity cap is distance-based, per physics step.
 */
export function meadowVelocityX(x: number, vx: number): number {
  if (x * vx <= 0) return vx;
  const room = Math.max(0, MEADOW_HALF_WIDTH - Math.abs(x));
  return Math.sign(vx) * Math.min(Math.abs(vx), room * 1.5);
}
