// Aerial articulation below the centre-of-mass pivot. Only transforms change.
// Trick eligibility, rotation totals, points and collision geometry stay in physics.
import * as THREE from 'three';
import { SKI_ROOT_Y, SKI_ROOT_Z } from './ski.js';
import { FLIP_LAND_TOL_DEG, WIPEOUT_FLIP_RESIDUAL_DEG } from './flight.js';
import type { SnowmanUserData } from './user-data.js';

const { smoothstep, clamp } = THREE.MathUtils;

export function resetAirPose(ud: SnowmanUserData): void {
  ud.airLead = ud.airTrickStart = ud.airGrabProgress = ud.airGrab = ud.airTuck = 0;
  if (ud.bodyPose) ud.bodyPose.rotation.y = 0;
  for (const ski of [ud.leftSki, ud.rightSki]) {
    if (!(ski instanceof THREE.Object3D)) continue;
    ski.rotation.set(0, 0, 0);
    ski.position.set(ski === ud.leftSki ? ud.leftSkiBaseX ?? -1 : ud.rightSkiBaseX ?? 1,
      SKI_ROOT_Y, SKI_ROOT_Z);
  }
}

/** Give a straight pop a small scissor kick. On a flip, spin or grab, draw
 * the bindings in and cross the shovels, staggering their heights BEFORE
 * they overlap. Keep the upper ski on the same side even if spin reverses. */
export function poseAirSkis(ud: SnowmanUserData, dt: number, elapsed: number, remaining: number): void {
  const { leftSki, rightSki, skiFrame } = ud;
  if (!(leftSki instanceof THREE.Object3D && rightSki instanceof THREE.Object3D && skiFrame)) return;
  const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const launch = smoothstep(elapsed, 0.12, 0.39);
  const flight = reduced ? 0 : launch * smoothstep(remaining, 0.12, 0.41);
  const spin = ud.trickSpin || 0, flip = ud.trickFlip || 0;
  if (!ud.airLead && (spin || flip || ud.trickGrabbing)) {
    ud.airLead = Math.sign(spin || flip || 1);
    ud.airTrickStart = elapsed;
  }
  const lead = ud.airLead || 1;
  const grabProgress = clamp((ud.airGrabProgress ?? 0) + (ud.trickGrabbing ? dt : -dt) / 0.18, 0, 1);
  ud.airGrabProgress = grabProgress;
  // A brief steering correction should only nudge the skis. Commit to
  // the cross as the rotation develops or the hand closes on a grab.
  const reach = smoothstep(grabProgress, 0, 1);
  const rotation = smoothstep(Math.max(Math.abs(spin), Math.abs(flip)), 0, 65);
  const trick = smoothstep(elapsed - (ud.airTrickStart ?? elapsed), 0, 0.23) * Math.max(rotation, reach);
  const cross = flight * trick;
  const grab = ud.airGrab = cross * reach;
  ud.airTuck = cross;
  const kick = flight * (1 - trick) * (ud.playerJump || ud.freestyleAir ? 1 : 0);
  // Twist the feet against the shoulders. The camera still follows travel.
  skiFrame.rotation.y = lead * (0.26 * cross - 0.13 * grab);

  // Let the previous edge or braking wedge unwind before taking over.
  if (!launch) return;
  for (let side = -1; side <= 1; side += 2) {
    const ski = side < 0 ? leftSki : rightSki;
    const high = side === lead;
    const baseX = side < 0 ? ud.leftSkiBaseX ?? -1 : ud.rightSkiBaseX ?? 1;
    // A late left trick must blend out of the original straight kick
    // without swapping the feet instantaneously on its first tick.
    const stagger = side * 0.28 * kick;
    ski.position.set(baseX + side * (0.06 * kick - 0.16 * cross + (high ? 0.16 : 0.06) * grab),
      SKI_ROOT_Y + (high ? 0.10 : -0.04) * cross - (high ? 0.09 : 0.02) * grab + (side > 0 ? 0.1 : 0) * kick,
      SKI_ROOT_Z + stagger - 0.13 * cross + (high ? 0.07 : -0.20) * grab);
    // The upper tail folds toward the reaching hand. Keep an extra pitch
    // differential so the shovels pass over one another throughout the grab.
    ski.rotation.set(
      (side > 0 ? -0.14 : 0.09) * kick + (high ? -0.06 : 0.22) * cross + (high ? 0.57 : 0.40) * grab,
      side * (0.13 * kick - 0.74 * cross - 0.06 * grab),
      side * 0.15 * cross
    );
  }
}

/** Slow at extension, accelerate through inversion. Align a near-complete
 * rotation progressively with the landing, keeping failed flips visible. */
export function flipPitch(degrees: number, landing: number): number {
  const angle = degrees * Math.PI / 180;
  const residual = Math.atan2(Math.sin(angle), Math.cos(angle));
  const upright = 1 - smoothstep(Math.abs(residual) * 180 / Math.PI, FLIP_LAND_TOL_DEG, WIPEOUT_FLIP_RESIDUAL_DEG);
  return angle - THREE.MathUtils.lerp(0.17 * Math.sin(angle), residual, landing * upright);
}
