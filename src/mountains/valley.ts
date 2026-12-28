// The ground beside a winding run: a valley between two ridges.
//
// The run's floor is the mountain's own surface (this term is exactly 0 within
// `channelHalfWidth` of the line, in height and in gradient). Off the floor the
// ground climbs a wall to a shoulder, on to a ridge crest, and falls away again to
// open slopes cut by ribs and chutes. Wall height, wall pitch, floor width, crest
// and outer level all change along the descent and differ between the two sides, and
// the rim wanders against the line, so nothing runs parallel to the course for long.
//
// One formula for mesh and gameplay: `corridorWallHeight` in terrain.ts returns this,
// and both the mesh builder and the height sampler add it. Pure and deterministic
// (fixed-seed lattice noise, no `Math.random`).
import { terrainValueNoise } from './noise.js';

/** Typical cross-section of the valley (the `terrain` block of a difficulty). */
export interface ValleyParams {
  /** Half-width of the floor at its narrowest. The term is 0 within this of the line. */
  channelHalfWidth: number;
  /** Typical width of the wall between floor and shoulder. */
  wallRamp: number;
  /** Typical height of the shoulder above the floor. */
  wallHeight: number;
  /** Which valley: shifts every signal below, so two levels get different mountains. */
  relief?: number;
}

/** Steepest mean pitch of a wall (rise over run). The old uniform wall was 10 / 9. */
const MAX_WALL_PITCH = 1.15;
/** One change of character per this many metres of descent. */
const REACH = 46;
/** How far the rim wanders sideways against the line. */
const RIM_WANDER = 3.2;
/** Open slopes: height of a rib above its chute, rib spacing across the slope, how far
 *  a rib drifts sideways, and the clear strip left along the foot of the ridge. */
const RIB_HEIGHT = 5, RIB_SPACING = 26, RIB_DRIFT = 3.5, RIB_APRON = 5;
/** The valley fades out above the start so the summit stays a clean peak. */
const HEAD_FULL_Z = -12, HEAD_NONE_Z = 22;

function smooth3(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * (3 - 2 * t);
}

function smooth5(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/** Smooth [0, 1] signal along the descent, one per side and per `lane`. */
function along(z: number, side: number, lane: number, which: number, stretch = 1): number {
  return 0.5 + 0.5 * terrainValueNoise(z / (REACH * stretch) + lane * 17.3, side * 23.9 + lane * 5.1 + which * 101.7);
}

/**
 * Height added to the mountain at (x, z) for a run whose line is at `laneX` here.
 * 0 on the floor; never negative.
 */
export function valleyRelief(x: number, z: number, laneX: number, p: ValleyParams): number {
  const floor = p.channelHalfWidth;
  const offset = x - laneX;
  const raw = offset < 0 ? -offset : offset;
  if (raw <= floor) return 0;
  const head = 1 - smooth3((z - HEAD_FULL_Z) / (HEAD_NONE_Z - HEAD_FULL_Z));
  if (head <= 0) return 0;
  const side = offset < 0 ? -1 : 1;
  const which = p.relief ?? 0;

  // The rim wanders: shift the cross-section by a field that ignores the line.
  const wander = RIM_WANDER * terrainValueNoise(x * 0.043 + 31.7 + which * 57.1, z * 0.043 - 12.3) * smooth3((raw - floor) / 6);
  const d = raw + wander;

  // Character of this side at this depth.
  const bowl = Math.max(0, along(z, side, 1, which) * 2 - 1);           // 0..1, half the time 0
  const halfWidth = floor + 4.5 * bowl;                          // floor widens into bowls
  const shoulder = p.wallHeight * (0.55 + 0.8 * along(z, side, 2, which, 1.3));   // 5.5..13.5 for 10
  const ramp = Math.max(shoulder / MAX_WALL_PITCH, p.wallRamp * (0.7 + 0.8 * along(z, side, 3, which, 0.9)));
  const crestRise = p.wallHeight * (0.1 + 0.4 * along(z, side, 4, which, 1.1));   // 1..5
  const crestOut = 8 + 11 * along(z, side, 5, which, 0.8);              // crest 8..19 m past the shoulder
  const fall = 20 + 18 * along(z, side, 6, which, 1.2);                 // back slope 20..38 m
  const outer = p.wallHeight * (0.15 + 0.3 * along(z, side, 7, which, 1.6));      // open slopes 1.5..4.5

  let h: number;
  const t = d - halfWidth;
  if (t <= 0) return 0;
  if (t < ramp) {
    h = shoulder * smooth5(t / ramp);
  } else if (t < ramp + crestOut) {
    h = shoulder + crestRise * smooth3((t - ramp) / crestOut);
  } else {
    const crest = shoulder + crestRise;
    h = crest + (outer - crest) * smooth3((t - ramp - crestOut) / fall);
  }

  // Open slopes: ribs that run with the fall line, with chutes between them at the
  // slope's own level. A rib only adds height, keeps its place across the slope all the
  // way down (it drifts sideways by less than 0.07 per metre), and stops short of the
  // foot of the ridge, so a chute always drains: down between its ribs, then along the
  // foot. Nothing here can dam snow or a stopped rider.
  const open = t - ramp - crestOut - fall - RIB_APRON;
  if (open > 0) {
    const drift = RIB_DRIFT * terrainValueNoise(z / 150 + 7.7 + which * 3.1, 0.5);
    const across = terrainValueNoise((x + drift) / RIB_SPACING + which * 43.3, 41.9);
    const rib = smooth3(1 - 2 * Math.abs(across));
    const size = RIB_HEIGHT * (0.55 + 0.45 * terrainValueNoise(x / 83 - 19.1 + which * 11.7, z / 140 + 2.9));
    h += size * rib * smooth3(open / 22);
  }
  const lifted = h * head;
  return lifted > 0 ? lifted : 0;
}
