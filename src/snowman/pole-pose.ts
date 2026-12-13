import type * as THREE from 'three';

export const POLE_LENGTH = 5.05;
const SPLAY = 0.65;
const MAX_DROP = Math.sqrt(POLE_LENGTH ** 2 - SPLAY ** 2);
const SNOW_Y = 0.07; // running surface in the ski frame (pose.ts BASE_CLEARANCE)

// Reused scratch only. No references to the rider survive scene teardown.
let transform: THREE.Matrix4 | undefined;
let axis: THREE.Vector3 | undefined;

/** Aim a pole from its grip in the fitted ski plane. On turn entry the inside
 * tip touches down if it can reach, then sweeps aft. No terrain queries or
 * forces. Keeping the pole under the mitten also handles spins and resets. */
export function posePoles(parts: Record<string, THREE.Object3D>, skiFrame: THREE.Object3D | undefined,
  left = 0, right = 0, trail = 0): void {
  if (!skiFrame || !parts.leftPole || !parts.rightPole) return;
  skiFrame.updateWorldMatrix(true, false);
  posePole(parts.leftPole, skiFrame, 1, left, trail);
  posePole(parts.rightPole, skiFrame, -1, right, trail);
}

function posePole(pole: THREE.Object3D, skiFrame: THREE.Object3D,
  side: number, plant: number, trail: number): void {
  const hand = pole.parent;
  if (!hand) return;
  transform ??= hand.matrixWorld.clone();
  axis ??= hand.position.clone();
  hand.updateWorldMatrix(true, false);
  transform.copy(skiFrame.matrixWorld).invert().multiply(hand.matrixWorld);
  const height = Math.max(0, transform.elements[13] - SNOW_Y);
  const glideDrop = Math.max(0, Math.min(height - 0.36, POLE_LENGTH * (0.8 - 0.48 * trail)));
  const drop = glideDrop + plant * (Math.min(MAX_DROP, height) - glideDrop);
  const aft = Math.sqrt(Math.max(0, MAX_DROP ** 2 - drop ** 2));

  // The mesh points down -Y, so aim +Y opposite the tip. Undo the complete
  // parent transform (including the reflected arm and the non-uniform tuck
  // scale), preserving shaft length even under landing compression.
  axis.set(-side * SPLAY, drop, aft).applyMatrix4(transform.invert().setPosition(0, 0, 0));
  pole.scale.y = axis.length() / POLE_LENGTH;
  pole.quaternion.setFromUnitVectors(pole.up, axis.normalize());
}
