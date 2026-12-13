// A short, render-only close-up. Leave the live camera, its view selection
// and its smoothing history alone so the next run can reuse them.
import * as THREE from 'three';
import { seatCameraAboveTerrain } from '../camera-terrain.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';

/** Frame the impact, including the head and tumbling skis on portrait screens. */
export function createCrashCamera(
  camera: THREE.PerspectiveCamera, position: THREE.Vector3,
  velocity: { x: number; z: number }, headView: boolean
): (seconds: number) => THREE.PerspectiveCamera {
  const shot = withPrivateThreeRandom(() => camera.clone());
  const center = position.clone();
  center.y += 4;

  // A stoppage in first person leaves the skier behind the lens. Cut to a
  // trailing camera instead, above the same terrain triangles as the live rig.
  if (headView) {
    const direction = new THREE.Vector3(velocity.x, 0, velocity.z);
    if (!direction.lengthSq()) direction.z = -1;
    shot.position.copy(position).addScaledVector(direction.normalize(), -18);
    shot.position.y += 12;
    seatCameraAboveTerrain(shot.position, center);
    shot.lookAt(center);
  }

  const start = shot.quaternion.clone();
  shot.lookAt(center);
  const end = shot.quaternion.clone();
  const distance = shot.position.distanceTo(center);
  return seconds => {
    // Ease out of the previous look-ahead. Narrow a distant drone view, and
    // leave enough room on the short axis for the lateral scatter.
    const t = THREE.MathUtils.smoothstep(seconds, 0, 0.44);
    shot.aspect = camera.aspect;
    const halfHeight = 9.5 / Math.min(1, shot.aspect);
    const fov = THREE.MathUtils.radToDeg(2 * Math.atan2(halfHeight, distance));
    shot.fov = THREE.MathUtils.lerp(camera.fov, THREE.MathUtils.clamp(fov, 16, 100), t);
    shot.quaternion.slerpQuaternions(start, end, t);
    shot.updateProjectionMatrix();
    return shot;
  };
}
