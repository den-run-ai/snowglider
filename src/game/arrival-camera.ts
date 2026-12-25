import * as THREE from 'three';
import { seatCameraAboveTerrain } from '../camera-terrain.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';
import { ARRIVAL_CAMERA_SECONDS, ARRIVAL_WIDE_ASPECT, fitArrivalFrame } from './arrival-timeline.js';

/** Seat distance from the stop. A tall screen stands back to fit his arms. */
const SEAT_DISTANCE_WIDE = 12.5;
const SEAT_DISTANCE_TALL = 16;
/** His middle, the top of the hat at the peak of its pop, and his pole tips. */
const CENTRE_HEIGHT = 4.8;
const HAT_TOP = 9.3;
const HALF_WIDTH = 5.2;
const SKI_REACH = 2.7;
/** Room above the hat for the time when no banner hangs over him. */
const HEADROOM = 2.6;
/** The seat looks along the snow, low enough to see his hat under the banner. */
const SEAT_CLEARANCE = 4.2;
const MIN_CLEARANCE = 2.2;
/** The chase camera's own clearance, eased out as the seat comes near. */
const CHASE_CLEARANCE = 5;
const SIGHT_SAMPLES = 12;
const SIGHT_CLEARANCE = 0.6;

/** The finish banner as the shot sees it: a band at `z`, between the poles. */
export interface ArrivalArch {
  x: number;
  z: number;
  halfWidth: number;
  bottom: number;
  top: number;
}

interface ArrivalShot {
  /** Where the camera settles, on the ground plane. */
  seat: { x: number; z: number };
  /** Where he comes to rest. */
  stop: { x: number; y: number; z: number };
  /** State at the line, for the first-person cutaway. */
  position: THREE.Vector3;
  velocity: { x: number; z: number };
  headView: boolean;
  arch: ArrivalArch;
  ground: (x: number, z: number) => number;
}

/** How far up the hill the camera stands, for a screen of this shape. */
export function arrivalSeatDistance(aspect: number): number {
  return aspect >= ARRIVAL_WIDE_ASPECT ? SEAT_DISTANCE_WIDE : SEAT_DISTANCE_TALL;
}

/**
 * Where a camera at `from`, looking at the stop, sees the banner: the share of
 * the way to him at which the sight line passes under it, or 0 when the banner
 * is not between them.
 */
export function bannerCrossing(from: { x: number; z: number }, stop: { x: number; z: number }, arch: ArrivalArch): number {
  if (!(from.z > arch.z && stop.z < arch.z)) return 0;
  const share = (from.z - arch.z) / (from.z - stop.z);
  const x = from.x + (stop.x - from.x) * share;
  return Math.abs(x - arch.x) < arch.halfWidth ? share : 0;
}

/**
 * Swing a copy of the live camera round to his face, up the hill from the
 * stop, without changing the camera a restart or a level change will use.
 * A head view cuts to a trailing camera first, as the crash recap does.
 */
export function createArrivalCamera(camera: THREE.PerspectiveCamera, shotAt: ArrivalShot):
  (seconds: number, rider: THREE.Vector3) => THREE.PerspectiveCamera {
  const { arch, ground, stop } = shotAt;
  const shot = withPrivateThreeRandom(() => camera.clone());
  const centre = new THREE.Vector3(stop.x, stop.y + CENTRE_HEIGHT, stop.z);
  if (shotAt.headView) {
    const direction = new THREE.Vector3(shotAt.velocity.x, 0, shotAt.velocity.z);
    if (!direction.lengthSq()) direction.z = -1;
    const start = shotAt.position.clone();
    start.y += 4;
    shot.position.copy(shotAt.position).addScaledVector(direction.normalize(), -18);
    shot.position.y += 12;
    seatCameraAboveTerrain(shot.position, start);
    shot.lookAt(start);
  }
  const startQuaternion = shot.quaternion.clone();
  const startFov = shot.fov;

  /** Raise `position` until it clears the snow and still sees `target`. */
  function liftAboveSnow(position: THREE.Vector3, target: THREE.Vector3, clearance: number): void {
    let y = Math.max(position.y, ground(position.x, position.z) + clearance);
    for (let i = 1; i < SIGHT_SAMPLES; i++) {
      const t = i / SIGHT_SAMPLES;
      const snow = ground(THREE.MathUtils.lerp(target.x, position.x, t),
        THREE.MathUtils.lerp(target.z, position.z, t)) + SIGHT_CLEARANCE;
      y = Math.max(y, target.y + (snow - target.y) / t);
    }
    if (Number.isFinite(y)) position.y = y;
  }

  // The banner hangs between the seat and him. Sit low enough to see the hat
  // under it, but never down in the snow.
  const seatGround = ground(shotAt.seat.x, shotAt.seat.z);
  const under = bannerCrossing(shotAt.seat, stop, arch);
  let seatY = seatGround + SEAT_CLEARANCE;
  if (under > 0 && under < 1) {
    seatY = Math.min(seatY, (arch.bottom - 0.15 - under * (stop.y + HAT_TOP)) / (1 - under));
  }
  const clearance = THREE.MathUtils.clamp(seatY - seatGround, MIN_CLEARANCE, SEAT_CLEARANCE);
  const end = new THREE.Vector3(shotAt.seat.x, Number.isFinite(seatGround) ? seatGround + clearance : centre.y, shotAt.seat.z);
  liftAboveSnow(end, centre, clearance);

  // Orbit about the stop: a straight line from an orbit or drone view in
  // front of him would pass through his body.
  const startOffset = shot.position.clone().sub(centre);
  const startAngle = Math.atan2(startOffset.x, startOffset.z);
  const startRadius = Math.hypot(startOffset.x, startOffset.z);
  const endOffset = end.clone().sub(centre);
  const endAngle = Math.atan2(endOffset.x, endOffset.z);
  const endRadius = Math.hypot(endOffset.x, endOffset.z);
  const sweep = Math.atan2(Math.sin(endAngle - startAngle), Math.cos(endAngle - startAngle));
  const follow = new THREE.Vector3();
  const look = new THREE.Vector3();
  const aim = new THREE.Quaternion();

  return (seconds, rider) => {
    const t = THREE.MathUtils.smootherstep(seconds, 0.05, ARRIVAL_CAMERA_SECONDS);
    shot.aspect = camera.aspect;
    const angle = startAngle + sweep * t;
    const radius = THREE.MathUtils.lerp(startRadius, endRadius, t);
    shot.position.set(centre.x + Math.sin(angle) * radius,
      centre.y + THREE.MathUtils.lerp(startOffset.y, endOffset.y, t), centre.z + Math.cos(angle) * radius);
    follow.set(rider.x, rider.y + CENTRE_HEIGHT, rider.z).lerp(centre, t);
    liftAboveSnow(shot.position, follow, THREE.MathUtils.lerp(CHASE_CLEARANCE, clearance, t));

    // Fit him from his skis to the banner above (or to room for the time),
    // standing clear of where the recap will come in.
    const reach = Math.max(1e-3, Math.hypot(stop.x - shot.position.x, stop.z - shot.position.z));
    const banner = bannerCrossing(shot.position, stop, arch);
    const hat = Math.atan2(stop.y + HAT_TOP + (banner ? 0 : HEADROOM) - shot.position.y, reach);
    const up = banner ? Math.max(hat, Math.atan2(arch.top - shot.position.y, reach * banner)) : hat;
    // His ski tips point at the camera, nearer and lower on screen than his feet.
    const down = Math.atan2(stop.y - 0.2 - shot.position.y, Math.max(1, reach - SKI_REACH));
    const frame = fitArrivalFrame(up, down, Math.atan2(HALF_WIDTH, reach), shot.aspect);
    shot.fov = THREE.MathUtils.lerp(startFov, frame.fov, t);

    // Follow him through the stop, then settle on the framed standing shot.
    const bearing = Math.atan2(stop.x - shot.position.x, stop.z - shot.position.z) - frame.aside;
    const level = Math.cos(frame.pitch) * reach;
    look.set(shot.position.x + Math.sin(bearing) * level, shot.position.y + Math.sin(frame.pitch) * reach,
      shot.position.z + Math.cos(bearing) * level);
    follow.lerp(look, t);
    shot.lookAt(follow);
    aim.copy(shot.quaternion);
    shot.quaternion.slerpQuaternions(startQuaternion, aim, THREE.MathUtils.smoothstep(seconds, 0, 0.5));
    shot.updateProjectionMatrix();
    return shot;
  };
}
