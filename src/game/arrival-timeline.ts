// Timeline and pose math for the finish arrival: a hockey stop just past the
// arch, then a turn to the camera. Every value is a pure function of the
// seconds since the line, so one finish plays the same at any frame rate.
// No scene, DOM, clock or random source is read here.

/** Arms go up, the grin lands and the hat pops. */
export const ARRIVAL_CELEBRATE_AT = 1;
/** The camera has settled on his face by now. */
export const ARRIVAL_CAMERA_SECONDS = 1.3;
/** The finish time lands on the arch. */
export const ARRIVAL_TIME_AT = 1.4;
/** The first snow-confetti burst of a personal best. */
export const ARRIVAL_BEST_AT = 1.8;
/** The recap comes in. */
export const ARRIVAL_REVEAL_AT = 3;
/** The last frame. The picture then stands still behind the recap. */
export const ARRIVAL_END_AT = 4.6;
/** A screen at least this wide docks the recap on the right (see main.css). */
export const ARRIVAL_WIDE_ASPECT = 1.25;

/** Longest a confetti flake lives. Every burst has landed by ARRIVAL_END_AT. */
export const ARRIVAL_CONFETTI_LIFE = 2.2;
/** Personal-best bursts: from his left, from his right, then both behind him. */
export const ARRIVAL_CONFETTI: readonly { at: number; side: -1 | 0 | 1; count: number }[] = [
  { at: ARRIVAL_BEST_AT, side: -1, count: 58 },
  { at: ARRIVAL_BEST_AT + 0.16, side: 1, count: 58 },
  { at: ARRIVAL_BEST_AT + 0.5, side: 0, count: 46 },
];

/** He stands this far past the line when the ground allows: clear of the banner. */
const STOP_ADVANCE = 3.3;
/** The curve overshoots its end by this factor before hooking back. */
const STOP_OVERSHOOT = 1.024;
const HOOK = 0.7;
const BODY_RADIUS = 2.2;
const SIGHT_MARGIN = 3;
/** The curve's control point sits this share of the way to its far end. */
const CONTROL_SHARE = 0.85;
/** Shorter slides tried, in order, when a full one would leave the ground. */
const ADVANCE_SHARES = [1, 0.92, 0.84, 0.76, 0.68];
/** Camera seats, in degrees round from straight up the hill. Hook side first. */
const SEAT_AZIMUTHS = [30, 18, 42, 6, -6, -18, -30, -42];

export interface ArrivalObstacle { x: number; z: number; radius: number; }

/** The displayed state at the line, plus the ground he may stop on. */
export interface ArrivalEntry {
  x: number;
  z: number;
  vx: number;
  vz: number;
  /** Displayed heading. Yaw PI faces down the hill (-z). */
  yaw: number;
  /** Rendered ground available to his centre. */
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  obstacles?: readonly ArrivalObstacle[];
  /** Middle of the finish arch: turn toward it when both sides are clear. */
  towardX?: number;
  /** Distance from the stop to the camera seat. */
  seatDistance?: number;
}

/** A quadratic curve from the line to the stop, and the turn that goes with it. */
export interface ArrivalPlan {
  x0: number; z0: number;
  cx: number; cz: number;
  x1: number; z1: number;
  /** Heading at the line and the signed turn that ends facing the camera. */
  yaw0: number;
  turn: number;
  /** +1 hooks to the right of the travel line, -1 to the left. */
  side: 1 | -1;
  /** Seconds from the line to a standstill. */
  duration: number;
  /** Planar speed at the line. */
  speed: number;
  /** Curve parameter rate at the line, so the first frame keeps that speed. */
  launch: number;
  /** 0.4 to 1: how hard a stop this speed deserves. Scales spray and lean. */
  power: number;
  /** Where the camera stands, on the ground plane. */
  seat: { x: number; z: number };
}

export interface ArrivalPose {
  x: number;
  z: number;
  yaw: number;
  /** Displayed planar velocity of the stop. Zero once he stands. */
  vx: number;
  vz: number;
  /** 0 to 1: how hard the edges are scraping. Drives edge, lean and spray. */
  skid: number;
  /** Ski roll and body lean in radians, signed toward the uphill edges. */
  edge: number;
  lean: number;
  /** Body height scale: a squat into the stop, then a small pop. */
  crouch: number;
}

function finite(value: number, fallback = 0): number {
  return Number.isFinite(value) ? value : fallback;
}

function clamp(value: number, min: number, max: number): number {
  return value > min ? Math.min(value, max) : min; // a NaN falls to min
}

function smooth(value: number): number {
  const t = clamp(value, 0, 1);
  return t * t * (3 - 2 * t);
}

/** Distance from a point to the segment a-b on the ground plane. */
function segmentDistance(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az;
  const length = dx * dx + dz * dz;
  const t = length > 0 ? clamp(((px - ax) * dx + (pz - az) * dz) / length, 0, 1) : 0;
  return Math.hypot(px - ax - dx * t, pz - az - dz * t);
}

type Curve = Pick<ArrivalPlan, 'x0' | 'z0' | 'cx' | 'cz' | 'x1' | 'z1'>;

function curvePoint(plan: Curve, u: number): { x: number; z: number } {
  const a = (1 - u) * (1 - u), b = 2 * u * (1 - u), c = u * u;
  return { x: a * plan.x0 + b * plan.cx + c * plan.x1, z: a * plan.z0 + b * plan.cz + c * plan.z1 };
}

/**
 * Smallest gap between the curve and anything he could visibly ski through.
 * A curve that leaves the rendered ground has no clearance at all.
 */
function curveClearance(curve: Curve, bounds: ArrivalEntry['bounds'], obstacles: readonly ArrivalObstacle[]): number {
  const { minX, maxX, minZ, maxZ } = bounds;
  let clearance = Infinity;
  for (let i = 1; i <= 8; i++) {
    const p = curvePoint(curve, i / 8);
    if (Math.min(p.x - minX, maxX - p.x, p.z - minZ, maxZ - p.z) < -1e-6) return -Infinity;
    for (const obstacle of obstacles) {
      clearance = Math.min(clearance, Math.hypot(p.x - obstacle.x, p.z - obstacle.z) - obstacle.radius - BODY_RADIUS);
    }
  }
  return clearance;
}

/** Ground left along the travel line before his centre leaves `bounds`. */
function groundAhead(x: number, z: number, fx: number, fz: number, bounds: ArrivalEntry['bounds']): number {
  let ahead = Infinity;
  if (fx > 0) ahead = Math.min(ahead, (bounds.maxX - x) / fx);
  if (fx < 0) ahead = Math.min(ahead, (bounds.minX - x) / fx);
  if (fz > 0) ahead = Math.min(ahead, (bounds.maxZ - z) / fz);
  if (fz < 0) ahead = Math.min(ahead, (bounds.minZ - z) / fz);
  return clamp(ahead, 0, Infinity);
}

/**
 * Plan the stop from the state at the line. He carries on a few units, hooks
 * across the hill away from anything in the way, and ends facing a camera
 * seat with a clear view from up the hill. The whole curve stays on `bounds`,
 * the rendered ground, however fast he crossed.
 */
export function planArrival(entry: ArrivalEntry): ArrivalPlan {
  const x0 = finite(entry.x), z0 = finite(entry.z);
  const yaw0 = finite(entry.yaw, Math.PI);
  const speed = Math.hypot(finite(entry.vx), finite(entry.vz));
  let fx = Math.sin(yaw0), fz = Math.cos(yaw0);
  if (speed > 0.5) { fx = finite(entry.vx) / speed; fz = finite(entry.vz) / speed; }

  // Every crossing stands at the same mark, clear of the banner: a slow one
  // glides on to it, a fast one scrubs its speed to stop there.
  const reach = Math.min(STOP_ADVANCE, groundAhead(x0, z0, fx, fz, entry.bounds) / STOP_OVERSHOOT);
  const rightX = -fz, rightZ = fx;

  function curveFor(side: 1 | -1, advance: number, lateral: number): Curve {
    const control = advance / CONTROL_SHARE;
    return {
      x0, z0,
      cx: x0 + fx * control, cz: z0 + fz * control,
      x1: x0 + fx * advance + rightX * side * lateral,
      z1: z0 + fz * advance + rightZ * side * lateral,
    };
  }
  const toward = finite(entry.towardX ?? x0, x0) - x0;
  const preferred: 1 | -1 = toward * rightX < 0 ? -1 : 1;
  const other: 1 | -1 = preferred === 1 ? -1 : 1;
  // What he has already passed, or is brushing as he crosses (an arch pole
  // on the line), cannot be steered round any more.
  const inPath = (entry.obstacles ?? []).filter(o => (o.x - x0) * fx + (o.z - z0) * fz > 0
    && Math.hypot(o.x - x0, o.z - z0) > o.radius + BODY_RADIUS);

  /** The longest hook to `side` that stays on the ground, and its clearance.
   * Crossing at an angle, a hook can swing past the last row: slide less far. */
  function fit(side: 1 | -1): { side: 1 | -1; advance: number; gap: number } {
    for (const share of ADVANCE_SHARES) {
      const advance = reach * share;
      const gap = curveClearance(curveFor(side, advance, advance * HOOK), entry.bounds, inPath);
      if (gap > -Infinity) return { side, advance, gap };
    }
    return { side, advance: reach, gap: -Infinity };
  }
  const first = fit(preferred), second = fit(other);
  const chosen = first.gap >= 1 || first.gap >= second.gap ? first : second;
  const { side } = chosen;
  // With no room on either side, stop on the travel line and only turn.
  const hooked = Math.max(first.gap, second.gap) > 0;
  const advance = hooked ? chosen.advance : reach;
  const control = advance / CONTROL_SHARE;
  const curve = curveFor(side, advance, hooked ? advance * HOOK : 0);

  // Stand up the hill on the side he turns to, so the arch and the valley
  // sit behind him and he comes round to the camera the short way.
  const distance = finite(entry.seatDistance ?? 12.5, 12.5);
  const hookSign = rightX * side < 0 ? -1 : 1;
  let seat = { x: curve.x1, z: curve.z1 + distance };
  for (const [index, degrees] of SEAT_AZIMUTHS.entries()) {
    const azimuth = hookSign * degrees * Math.PI / 180;
    const candidate = { x: curve.x1 + Math.sin(azimuth) * distance, z: curve.z1 + Math.cos(azimuth) * distance };
    if (index === 0) seat = candidate;
    const inside = candidate.x > entry.bounds.minX + 5 && candidate.x < entry.bounds.maxX - 5
      && candidate.z < entry.bounds.maxZ - 5;
    const blocked = (entry.obstacles ?? []).some(obstacle =>
      segmentDistance(obstacle.x, obstacle.z, candidate.x, candidate.z, curve.x1, curve.z1)
        < obstacle.radius + SIGHT_MARGIN);
    if (inside && !blocked) { seat = candidate; break; }
  }

  // Heading (sin yaw, cos yaw) swings toward the hook side as yaw falls for
  // side +1 and rises for side -1. Carry on that way round to face the seat.
  const yaw1 = Math.atan2(seat.x - curve.x1, seat.z - curve.z1);
  const full = Math.PI * 2;
  let swing = (((yaw1 - yaw0) * -side) % full + full) % full;
  if (swing < 0.35) swing += full; // never a twitch: always come round
  // A slow crossing takes a little longer, a fast one scrubs its speed hard.
  const duration = clamp(2 * advance / Math.max(speed, 1e-6), 0.75, 1.3);
  return {
    ...curve, yaw0, turn: -side * swing, side, duration, speed,
    launch: clamp(speed * duration / (2 * control), 0, 2.6),
    power: clamp(speed / 6, 0.4, 1),
    seat,
  };
}

/** The rider at `seconds` after the line. Clamped at both ends of the timeline. */
export function arrivalPose(plan: ArrivalPlan, seconds: number): ArrivalPose {
  const t = Math.max(0, finite(seconds));
  const tau = clamp(t / plan.duration, 0, 1);
  // Leave the line at his own speed, then scrub all of it by `duration`: a
  // cubic from slope `launch` to slope zero, monotonic for a launch under 3.
  const u = plan.launch * (tau * tau * tau - 2 * tau * tau + tau) + tau * tau * (3 - 2 * tau);
  const rate = tau < 1
    ? (plan.launch * (3 * tau * tau - 4 * tau + 1) + 6 * tau * (1 - tau)) / plan.duration : 0;
  const { x, z } = curvePoint(plan, u);
  const dx = 2 * (1 - u) * (plan.cx - plan.x0) + 2 * u * (plan.x1 - plan.cx);
  const dz = 2 * (1 - u) * (plan.cz - plan.z0) + 2 * u * (plan.z1 - plan.cz);

  // Throw the skis across the travel line at once, hold them there while the
  // edges scrape, then come the rest of the way round as he settles.
  const across = 1 - (1 - clamp(t / (0.34 * plan.duration), 0, 1)) ** 2;
  const settle = smooth((t - 0.55 * plan.duration) / (0.45 * plan.duration + 0.15));
  const yaw = plan.yaw0 + plan.turn * (0.56 * across + 0.44 * settle);

  const skid = smooth(t / 0.1) * (1 - tau) ** 0.7;
  const pop = Math.sin(Math.PI * clamp((t - ARRIVAL_CELEBRATE_AT) / 0.34, 0, 1));
  const lean = plan.side * (0.3 + 0.2 * plan.power) * skid;
  return {
    x, z, yaw,
    vx: dx * rate, vz: dz * rate,
    skid,
    edge: lean,
    lean: lean * 0.62,
    crouch: 1 - 0.13 * smooth(t / 0.14) * (1 - smooth((t - 0.6 * plan.duration) / 0.25)) + 0.05 * pop,
  };
}

/** Repeatable 0 to 1 value for particle `index`, channel `channel`. */
export function sprayHash(index: number, channel: number): number {
  const value = Math.sin(index * 127.1 + channel * 311.7) * 43758.5453;
  return value - Math.floor(value);
}

/** Spray particles thrown per second at this skid, for a stop of this `power`. */
export function sprayRate(skid: number, power: number): number {
  return 520 * clamp(skid, 0, 1) * clamp(finite(power), 0, 1);
}

/**
 * Lens and aim that fit him on screen from one camera position. Angles are
 * radians from the camera: `up` to the highest thing to keep in frame, `down`
 * to his skis (both elevations), `half` across his raised arms. The top sits
 * near the top edge; the skis stay above a bottom sheet on a tall screen, and
 * he stands left of a docked sheet on a wide one.
 */
export function fitArrivalFrame(up: number, down: number, half: number, aspect: number):
  { fov: number; pitch: number; aside: number } {
  const limit = 1.5;
  const high = clamp(finite(up), -limit, limit);
  const low = clamp(finite(down), high - 1.4, high - 0.05);
  const shape = clamp(finite(aspect, 1), 0.2, 5);
  const wide = shape >= ARRIVAL_WIDE_ASPECT;
  const top = 0.9, bottom = wide ? -0.86 : -0.14;
  const centre = wide ? -0.28 : 0, room = wide ? 0.6 : 0.9;

  // tan(high - pitch) = k top and tan(low - pitch) = k bottom, for the pitch.
  let a = low, b = high;
  for (let i = 0; i < 40; i++) {
    const pitch = (a + b) / 2;
    if (Math.tan(high - pitch) * bottom - Math.tan(low - pitch) * top < 0) a = pitch;
    else b = pitch;
  }
  let pitch = (a + b) / 2;
  const fit = Math.max(Math.tan(high - pitch) / top, Math.tan(clamp(finite(half), 0, limit)) / (shape * room));
  const k = clamp(fit, Math.tan(15 * Math.PI / 180), Math.tan(42 * Math.PI / 180));
  // A lens set by his width or by a limit keeps the top where it belongs.
  if (Math.abs(k * top - Math.tan(high - pitch)) > 1e-9) pitch = high - Math.atan(k * top);
  return { fov: 2 * Math.atan(k) * 180 / Math.PI, pitch, aside: Math.atan(-centre * k * shape) };
}
