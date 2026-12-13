// Fit the visual ski frame at the soles. This doesn't move the physics root.
import * as THREE from 'three';
import { crossedKickerLip } from '../mountains/terrain.js';
import type { PlayerPos, TerrainHeightFn } from './index.js';

// Four corners of the running surface, in the skier's yaw frame. The bindings
// sit 0.9 units ahead of the foot origin. Fit inside the curved shovel and tail
// so that their intentional rise doesn't enter the slope estimate.
const REAR = -0.8;
const FRONT = 2.4;
const HALF_WIDTH = 0.85;
// The tail extends 1.9 units behind the foot. Keep its support while a
// grounded skier rolls over a crest, ending before the curved tail kick.
const ROLLOVER = 1.8;
export const BASE_CLEARANCE = 0.07; // root height .10 + waist camber .04 - base thickness .07

/** Rotate local +Z along the fall of the snow, then roll around that tangent.
 * The yaw stays on the parent. In particular, a positive local pitch lowers the
 * front of the skis even at the spawn yaw of PI. No physics position is changed. */
export function fitSkiFrame(frame: THREE.Object3D, pos: PlayerPos, yaw: number,
  pivotY: number, height: TerrainHeightFn): void {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const dx = cos * HALF_WIDTH, dz = -sin * HALF_WIDTH;
  const frontX = pos.x + FRONT * sin, frontZ = pos.z + FRONT * cos;
  const rearX = pos.x + REAR * sin, rearZ = pos.z + REAR * cos;
  // With the shovels ahead of a crest, seat the running surface on the
  // approach. If a slow skier rolls over without launching, keep a share
  // of that support until the tails clear the edge.
  const lip = crossedKickerLip(pos.x, pos.z + ROLLOVER, pos.x, Math.min(frontZ, rearZ) - Math.abs(dz));
  let forward = 0, across = 0, center = 0;
  if (!lip || pos.z < lip.z) {
    const fl = height(frontX - dx, frontZ - dz), fr = height(frontX + dx, frontZ + dz);
    const rl = height(rearX - dx, rearZ - dz), rr = height(rearX + dx, rearZ + dz);
    forward = (fl + fr - rl - rr) / (2 * (FRONT - REAR));
    across = (fr + rr - fl - rl) / (4 * HALF_WIDTH);
    center = (rl + rr) / 2 - REAR * forward;
  }
  let maxLift = 0.5;
  if (lip) {
    // Sample both sides in world X/Z so a turned ski can't pull its
    // partner off the ramp. Convert the gradients into the yaw frame.
    const left = pos.x - HALF_WIDTH, right = pos.x + HALF_WIDTH;
    const back = Math.max(pos.z, lip.z) - REAR;
    const fl = height(left, lip.z), fr = height(right, lip.z);
    const rl = height(left, back), rr = height(right, back);
    const gx = (fr + rr - fl - rl) / (4 * HALF_WIDTH);
    const gz = (rl + rr - fl - fr) / (2 * (back - lip.z));
    const t = Math.max(0, (lip.z - pos.z) / ROLLOVER);
    forward = THREE.MathUtils.lerp(gx * sin + gz * cos, forward, t);
    across = THREE.MathUtils.lerp(gx * cos - gz * sin, across, t);
    if (t === 0) {
      center = (rl + rr) / 2 + REAR * gz;
    } else {
      // Rotate about the lip, not the lower terrain under the boots.
      // Ease back onto the downhill surface as the tail unloads.
      const support = (fl + fr) / 2 + (pos.z - lip.z) * (forward * cos - across * sin);
      const weight = 1 - THREE.MathUtils.smoothstep(t, 0.5, 1);
      center += weight * Math.max(0, support - center);
      maxLift += 0.8 * weight;
    }
  }
  const pitch = Math.atan(-forward);
  frame.rotation.set(pitch, 0, Math.atan(across * Math.cos(pitch)));
  // Correct the visual height at the foot, including the old-position Y from
  // the fixed step. A bound keeps a sharp lip from pulling the rig off the rider.
  // A local vertical gap measured along the normal maps to a larger vertical
  // gap on a slope by 1 / normal.y. Keep the bases in contact at steep angles.
  frame.position.y = -pivotY + THREE.MathUtils.clamp(center - pos.y, -0.5, maxLift)
    - BASE_CLEARANCE * Math.sqrt(1 + forward * forward + across * across);
}
