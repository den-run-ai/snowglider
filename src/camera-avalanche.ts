// camera-avalanche.ts — pure framing math that lets the player SEE the avalanche.
//
// Three pieces, all render-only reads of the physics result. Nothing here touches
// the simulation, a random stream, the DOM or a clock, so every function unit-tests
// headlessly (tests/camera-avalanche-tests.js) and the fixed-step sim stays
// byte-identical.
//
//  1. THE CHASE (Auto only). The classic Auto reaction to a slide was to pull the
//     camera BACK. The follow distance is longer than the gap to the slide, so that
//     seated the camera inside the powder: a white screen exactly when the player
//     most needs to read the slope. The chase profile instead drops that pull-back,
//     lifts the camera overhead and slides it to one shoulder, so it rides above the
//     powder with the front of the slide in the bottom of the frame and the way
//     ahead still in shot.
//  2. THE LOOK BACK. A reverse angle from just downhill of the rider: his face in
//     front, the slide pouring down behind him. Reached by sweeping the camera
//     around the rider (never through him) by an eased weight.
//  3. THE RELEASE GLANCE. One short, automatic look back when the slab breaks. It
//     must never cost a run, so it is planned against the time to the nearest
//     obstacle in the rider's lane and abandoned the moment the player steers.
//
// The one impure helper, releaseGlanceWanted(), is the feature's motion/automation
// gate and sits at the bottom of the file.
import { isAutomatedClient } from './analytics-env.js';

/** Positional shape these helpers read (a THREE.Vector3 or a plain literal). */
export interface FramePoint { x: number; y: number; z: number; }

/** A lane obstacle. Trees carry `scale`, rocks carry `size`. */
export interface LaneObstacle { x: number; z: number; scale?: number; size?: number; }

// --- 1. Chase framing -----------------------------------------------------------

/** Slide distance (m) at which the chase framing starts to ease in. */
export const CHASE_FAR = 46;
/** Slide distance (m) at and below which the chase framing is fully engaged. */
export const CHASE_NEAR = 18;
/** Overhead pitch (rad) of the full chase: high enough to ride above the powder. */
export const CHASE_PITCH = 0.74;
/** Upper bound of Auto's transient pitch while a slide is chasing. */
export const CHASE_MAX_AUTOPITCH = 0.86;
/** Shoulder offset (rad) of the full chase, so the slide front crosses the frame. */
export const CHASE_SIDE = 0.3;
/** Widest shoulder Auto may hold (matches the clear-view seats in camera-auto.ts). */
export const CHASE_MAX_YAW = 0.7;
/** Follow-distance scale of the full chase relative to the calm (no-slide) framing. */
export const CHASE_ZOOM_SCALE = 1.0;

function clamp01(value: number): number {
  return value > 0 ? Math.min(value, 1) : 0; // NaN-safe: NaN > 0 is false
}

function smooth01(value: number): number {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
}

/**
 * How strongly the chase framing applies, 0..1, for the nearest-boulder distance.
 * 0 with no slide (Infinity / NaN / beyond {@link CHASE_FAR}), 1 at {@link CHASE_NEAR}
 * and closer, smooth in between so the reframe never steps.
 */
export function avalancheChaseWeight(distance: number): number {
  if (!(distance < CHASE_FAR)) return 0;
  return smooth01((CHASE_FAR - distance) / (CHASE_FAR - CHASE_NEAR));
}

/**
 * Blend Auto's follow profile toward the chase. `danger` is the profile computed WITH
 * the slide (its classic pull-back), `calm` the same frame without it. At full weight
 * the pull-back is gone and the pitch is lifted to at least {@link CHASE_PITCH}; a
 * steeper situational pitch (a jump, an expert drop) is kept, never lowered.
 */
export function chaseFrameTargets(
  danger: { zoom: number; pitch: number }, calm: { zoom: number; pitch: number }, weight: number,
): { zoom: number; pitch: number } {
  const w = clamp01(weight);
  const chasePitch = Math.max(danger.pitch, CHASE_PITCH);
  return {
    zoom: danger.zoom + (calm.zoom * CHASE_ZOOM_SCALE - danger.zoom) * w,
    pitch: danger.pitch + (chasePitch - danger.pitch) * w,
  };
}

/**
 * Which shoulder the chase rides: the side Auto's clear-view choice already leans to,
 * else the outside of the course so the camera looks back in across the slide.
 * Returns +1 or -1; the caller holds it for the whole chase so the view never flips.
 */
export function chaseSide(viewYaw: number, playerX: number): 1 | -1 {
  if (viewYaw > 1e-3) return 1;
  if (viewYaw < -1e-3) return -1;
  return playerX >= 0 ? 1 : -1;
}

/** Auto's shoulder yaw with the chase offset folded in, bounded to the clear-view range. */
export function chaseShoulderYaw(viewYaw: number, side: number, weight: number): number {
  const yaw = viewYaw + (side >= 0 ? 1 : -1) * CHASE_SIDE * clamp01(weight);
  return Math.max(-CHASE_MAX_YAW, Math.min(CHASE_MAX_YAW, yaw));
}

// --- 2. Look-back pose ----------------------------------------------------------

/** Horizontal distance (m) from the rider to the look-back seat. */
export const LOOKBACK_RADIUS = 21;
/** Height (m) of the look-back seat above the rider's feet. */
export const LOOKBACK_HEIGHT = 8.5;
/** Shoulder offset (rad) of the look-back seat, so the rider does not hide the slide. */
export const LOOKBACK_SIDE = 0.22;
/** Height (m) above the rider's feet the look-back view aims at. */
export const LOOKBACK_LOOK_HEIGHT = 5.5;
/** How far (m) uphill of the rider the look-back view aims, toward the slide. */
export const LOOKBACK_LOOK_BEHIND = 3;

/** Camera seat + look target. */
export interface LookBackPose {
  x: number; y: number; z: number;
  lookX: number; lookY: number; lookZ: number;
}

function wrapAngle(angle: number): number {
  const twoPi = Math.PI * 2;
  let r = angle % twoPi;
  if (r > Math.PI) r -= twoPi;
  if (r <= -Math.PI) r += twoPi;
  return r;
}

/**
 * The shoulder a look back that starts now would finish on: the one the short way
 * round from the normal seat `base` arrives at. The camera takes this once, when a
 * look back begins, and holds it (see {@link lookBackPose}).
 */
export function lookBackSide(player: FramePoint, base: FramePoint, aheadYaw: number): 1 | -1 {
  const offX = base.x - player.x, offZ = base.z - player.z;
  if (!(Math.hypot(offX, offZ) > 1e-6)) return 1;
  return wrapAngle(aheadYaw - Math.atan2(offX, offZ)) >= 0 ? 1 : -1;
}

/**
 * Blend the normal camera pose toward the reverse angle. `weight` 0 returns the base
 * pose untouched and 1 the full look-back: a seat {@link LOOKBACK_RADIUS} AHEAD of the
 * rider along `aheadYaw` (his direction of travel, `atan2(vx, vz)`), a shoulder to one
 * side, aimed back uphill past his head. In between the seat ORBITS the rider by the
 * short way round, so the view swings around him and never cuts through him.
 *
 * `side` holds the look back to one shoulder. The normal seat sits almost exactly
 * behind the rider, so the short way round changes sides with any small sideways lag
 * of that seat: left to itself, a look back held through a turn would jump from one
 * shoulder to the other. Without `side` the shoulder is chosen from `base` each call.
 */
export function lookBackPose(
  weight: number, player: FramePoint, base: FramePoint, baseLook: FramePoint,
  aheadYaw: number, out: LookBackPose, side?: 1 | -1,
): LookBackPose {
  const w = smooth01(weight);
  const offX = base.x - player.x, offZ = base.z - player.z;
  const baseRadius = Math.hypot(offX, offZ);
  const baseAngle = baseRadius > 1e-6 ? Math.atan2(offX, offZ) : aheadYaw + Math.PI;
  // Finish on the shoulder the sweep arrives from: a shorter move than a full half
  // turn, and the rider stands beside the slide in frame instead of in front of it.
  const sweep = wrapAngle(aheadYaw - baseAngle);
  const shoulder = side ?? (sweep >= 0 ? 1 : -1);
  const targetAngle = aheadYaw - shoulder * LOOKBACK_SIDE;
  // Keep going round the way the look began, even once the seat has drifted across
  // the rider's tail line and the other way round has become the shorter one.
  let travel = wrapAngle(targetAngle - baseAngle);
  if (travel * shoulder < 0 && Math.abs(travel) > Math.PI / 2) travel += shoulder * Math.PI * 2;
  const angle = baseAngle + travel * w;
  const radius = baseRadius + (LOOKBACK_RADIUS - baseRadius) * w;
  const height = (base.y - player.y) + (LOOKBACK_HEIGHT - (base.y - player.y)) * w;
  out.x = player.x + Math.sin(angle) * radius;
  out.y = player.y + height;
  out.z = player.z + Math.cos(angle) * radius;
  const aimX = player.x - Math.sin(aheadYaw) * LOOKBACK_LOOK_BEHIND;
  const aimY = player.y + LOOKBACK_LOOK_HEIGHT;
  const aimZ = player.z - Math.cos(aheadYaw) * LOOKBACK_LOOK_BEHIND;
  out.lookX = baseLook.x + (aimX - baseLook.x) * w;
  out.lookY = baseLook.y + (aimY - baseLook.y) * w;
  out.lookZ = baseLook.z + (aimZ - baseLook.z) * w;
  return out;
}

/**
 * Advance the linear look-back weight toward `target` (0 or 1) at a constant rate, so
 * a press, a release or a cancel mid-sweep simply reverses direction. `inSeconds` /
 * `outSeconds` are the full 0→1 / 1→0 times; a non-positive time snaps (the
 * reduced-motion cut). Frame-rate independent: a rate times real seconds.
 */
export function stepLookBackWeight(
  weight: number, target: number, dtSeconds: number, inSeconds: number, outSeconds: number,
): number {
  const current = clamp01(weight);
  const goal = target > 0.5 ? 1 : 0;
  if (goal === current) return current;
  const duration = goal > current ? inSeconds : outSeconds;
  if (!(duration > 0)) return goal;
  const step = clamp01(dtSeconds / duration);
  return goal > current ? Math.min(1, current + step) : Math.max(0, current - step);
}

// --- 3. Release glance ----------------------------------------------------------

/** Seconds the glance takes to swing round to the slide. */
export const GLANCE_IN = 0.26;
/** Seconds a full glance holds on the slide. */
export const GLANCE_HOLD = 0.3;
/** Seconds a shortened glance holds on the slide. */
export const GLANCE_SHORT_HOLD = 0.08;
/** Seconds the glance takes to swing back. */
export const GLANCE_OUT = 0.3;
/** Seconds a CANCELLED glance takes to swing back (steering input, air, an obstacle). */
export const GLANCE_CANCEL_OUT = 0.12;
/** Seconds after the release a glance may still start once the lane and input clear. */
export const GLANCE_PENDING = 1.2;
/** Clear seconds ahead needed for the full glance. */
export const GLANCE_FULL_ETA = 3.0;
/** Clear seconds ahead needed for the shortened glance; below this none is taken. */
export const GLANCE_MIN_ETA = 1.8;
/** A running glance is abandoned once an obstacle is this close in seconds. */
export const GLANCE_ABORT_ETA = 1.1;
/** Half width (m) of the lane scanned ahead of the rider: what he would reach by
 *  drifting, without steering (steering itself ends the glance at once). */
export const GLANCE_LANE_HALF_WIDTH = 4.5;
/** Lane widening per unit of tree scale (m): about the trunk and lower canopy. */
export const GLANCE_TREE_REACH = 2;
/** How far ahead (m) the lane is scanned. */
export const GLANCE_SCAN_DISTANCE = 90;

export type GlancePlan = 'full' | 'short' | 'skip';

/** Choose the glance for the clear time ahead: full, shortened, or none. NaN-safe. */
export function planGlance(obstacleEta: number): GlancePlan {
  if (obstacleEta >= GLANCE_FULL_ETA) return 'full';
  if (obstacleEta >= GLANCE_MIN_ETA) return 'short';
  return 'skip';
}

/** Seconds the camera holds on the slide for a plan (0 for 'skip'). */
export function glanceHold(plan: GlancePlan): number {
  return plan === 'full' ? GLANCE_HOLD : plan === 'short' ? GLANCE_SHORT_HOLD : 0;
}

/** Total seconds a plan keeps the camera off its normal pose (0 for 'skip'). */
export function glanceDuration(plan: GlancePlan): number {
  return plan === 'skip' ? 0 : GLANCE_IN + glanceHold(plan) + GLANCE_OUT;
}

/** True while a glance `elapsed` seconds old is still swinging to / holding on the slide. */
export function glanceLooking(elapsed: number, plan: GlancePlan): boolean {
  return plan !== 'skip' && elapsed >= 0 && elapsed < GLANCE_IN + glanceHold(plan);
}

/**
 * Seconds until the rider reaches the nearest tree or rock in the lane ahead, at the
 * current velocity; Infinity when the lane is clear or the rider is barely moving.
 * The lane widens by each obstacle's own size (a tree by its scale, a rock by its size).
 */
export function laneObstacleEta(
  px: number, pz: number, vx: number, vz: number,
  trees: readonly LaneObstacle[] | null | undefined,
  rocks: readonly LaneObstacle[] | null | undefined,
  halfWidth = GLANCE_LANE_HALF_WIDTH, scanDistance = GLANCE_SCAN_DISTANCE,
): number {
  const speed = Math.hypot(vx, vz);
  if (!(speed > 0.5)) return Infinity;
  const dirX = vx / speed, dirZ = vz / speed;
  let nearest = Infinity;
  for (const list of [trees, rocks]) {
    if (!list) continue;
    for (const obstacle of list) {
      const rx = obstacle.x - px, rz = obstacle.z - pz;
      const ahead = rx * dirX + rz * dirZ;
      if (!(ahead > 0) || ahead >= nearest || ahead > scanDistance) continue;
      const lateral = Math.abs(rx * dirZ - rz * dirX);
      const reach = halfWidth +
        (obstacle.scale !== undefined ? obstacle.scale * GLANCE_TREE_REACH : (obstacle.size ?? 1));
      if (lateral < reach) nearest = ahead;
    }
  }
  return nearest / speed;
}

// --- Gate (the only impure helper) ------------------------------------------------

/**
 * Whether the release glance should be armed at all. Never under
 * prefers-reduced-motion (an automatic camera sweep is exactly the motion to spare),
 * and off under automation like the intro, debris and sound effects, so existing
 * suites and render captures keep their framing. A dedicated test opts in with
 * `window.testHooks.avalancheGlanceEnabled`. False without a window (Node).
 */
export function releaseGlanceWanted(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    if (typeof window.matchMedia === 'function' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return false;
    return !isAutomatedClient() || window.testHooks?.avalancheGlanceEnabled === true;
  } catch {
    return false;
  }
}
