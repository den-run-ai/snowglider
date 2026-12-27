// snowman-flex.ts — cosmetic "flexible / wiggly snowman" layer (issue #53).
//
// The plant and whole-body bank come from pose.ts. This observer only writes
// the local joints, snowball scales and ski bends. The expression layer poses
// arms relative to these moving shoulders. Reset restores every rest transform.
//
// THREE is imported type-only so this module has no runtime dependency on three and
// stays trivially testable headless with plain `{position,scale,rotation,userData}`
// stand-ins.
import type * as THREE from 'three';

/** Normalized signed curvature is positive when turning right. A straight
 *  traverse has no turn load even when the velocity has a large X component. */
export interface FlexMotion {
  speed: number;
  technique: string;
  turnRate: number;
  justLanded: boolean;
  /** Incoming speed normal to the snow surface, in world units/s. */
  landingForce: number;
  isInAir: boolean;
  /** A manual launch kicks a small crouch and extension toward the apex. */
  tookOff?: boolean;
  /** Apparent wind (wind − player velocity) resolved into the snowman's LOCAL frame and
   *  normalized to ~[-1,1] by the caller, so the scarf streams downwind (issue #253).
   *  `windSway` = sideways component (swings the tail left/right); `windStream` = forward
   *  component (lifts the tail back in a headwind / forward in a tailwind). BOTH DEFAULT
   *  to 0 (absent), so every existing caller/test is byte-identical. */
  windSway?: number;
  windStream?: number;
}

interface XYZ { x: number; y: number; z: number; }
interface BaseTransform { position: XYZ; scale: XYZ; rotation: XYZ; }
interface FlexState {
  t: number;
  hipLoad: number; chestLoad: number; look: number; tuck: number;
  compression: Spring;
  suspension: Spring;
  supportY: number | null;
  hasSupportSpeed: boolean;
  normal?: THREE.Vector3; centre?: THREE.Vector3; inverse?: THREE.Quaternion;
  // Ski flex (issue #189): a smoothed base camber + a landing compression spring.
  skiCamber: number; skiFlex: Spring;
  // Wind (issue #253): smoothed apparent-wind sway/stream so the scarf cloth and the
  // brace lean ease between gusts instead of snapping.
  windSwayS: number; windStreamS: number;
}

const finite = (n: number): number => (Number.isFinite(n) ? n : 0);
const clamp = (n: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, n));

// Give the skis a fast response, then absorb the remaining impact lower
// body first. The closed form of an underdamped spring makes the rebound
// independent of the number of render frames, including slow frames.
interface Spring { x: number; v: number; }
function spring(s: Spring, dt: number, impulse: number, decay: number, frequency: number): number {
  const x = s.x, v = s.v + impulse;
  const envelope = Math.exp(-decay * dt);
  const sin = Math.sin(frequency * dt) / frequency;
  const cos = Math.cos(frequency * dt);
  s.x = finite(envelope * (x * cos + (v + decay * x) * sin));
  s.v = finite(envelope * (v * cos - (decay * v + (frequency ** 2 + decay ** 2) * x) * sin));
  return clamp(s.x, -0.15, 1);
}

// Critically damped relative to a linearly moving support. Carry absolute
// vertical velocity between samples, then solve in the moving frame. This
// rejects a short bump but doesn't leave the rider hanging on a steady slope.
function suspension(fs: FlexState, dt: number, support: unknown): number {
  const s = fs.suspension;
  const prev = fs.supportY;
  fs.supportY = typeof support === 'number' && Number.isFinite(support) ? support : null;
  if (fs.supportY === null || prev === null || dt > 0.25) {
    s.x = s.v = 0;
    fs.hasSupportSpeed = false;
    return 0;
  }
  if (dt === 0) return s.x;
  const speed = (fs.supportY - prev) / dt;
  // On spawn or touchdown the first slope sample is the initial velocity,
  // not a bump from a stationary start.
  if (!fs.hasSupportSpeed) {
    fs.hasSupportSpeed = true;
    s.v = speed;
  }
  const rate = 12;
  const decay = Math.exp(-rate * dt);
  const step = (s.v - speed + rate * s.x) * dt;
  s.x = clamp(finite((s.x + step) * decay), -0.24, 0.24);
  s.v = finite(speed + (s.v - speed - rate * step) * decay);
  return s.x;
}

const SPEED_REF = 18;
const HARD_LANDING = 21;  // m/s into the slope for full travel
const BALLS = ['bottom', 'middle', 'head'] as const;
const TRAVEL_GAIN = [0.20, 0.08, 0] as const;
const SQUASH = [0.17, 0.08, 0.025] as const; // lower ball yields most, face stays readable

// --- wind tuning (issue #253) -----------------------------------------------
// The caller passes apparent wind (wind - velocity) resolved into the snowman's local
// frame, normalized to ~[-1,1]. The scarf streams with it; the body braces lightly into
// a crosswind. All amplitudes are clamped so a gust never throws the pose.
const SCARF_WIND_SWAY = 0.55;   // rad of tail side-swing at full crosswind
const SCARF_WIND_STREAM = 0.35; // rad of tail fore/aft lift at full head/tail wind
const BRACE_LEAN = 0.07;        // rad the head cluster leans INTO a full crosswind
const WIND_SMOOTH = 4;          // per-s lerp easing the (already gust-smooth) wind inputs

// --- ski flex tuning (issue #189) -------------------------------------------
// The skis are split (in model.ts) into a tip arm (extends +z) and a tail arm (extends
// -z) that pivot at the waist. Bending an arm's rotation.x raises/lowers that end:
// for the +z tip a NEGATIVE angle lifts it, for the -z tail a POSITIVE angle lifts it,
// so a positive "camber" lifts BOTH ends into an arch. Landing pushes camber negative
// (reverse-camber compression); a carve adds tip-pressure (the shovel digs down).
const SKI_CAMBER_GLIDE = 0.03;   // loaded arch leaves the running surface near the fitted plane
const SKI_CAMBER_PLOW = 0.025;   // snowplow sits flatter / planted
const SKI_CAMBER_AIR = 0.0;      // airborne ski de-cambers (relaxes flat)
const SKI_TIP_GAIN = 1.0;        // tip-arm angle per unit camber
const SKI_TAIL_GAIN = 0.8;       // tail kicks a little less than the shovel
const SKI_CHATTER_FREQ = 34;     // rad/s of the speed-chatter vibration
const SKI_CHATTER_AMP = 0.002;   // chatter amplitude at full speed
// Press the outside shovel harder and limit the running surface's travel
// under the contact plane, even if a landing and an edge change coincide.
const SKI_TIP_PRESS = 0.032;
const SKI_ARM_CLAMP = 0.035;
const SKI_TIP_PARTS: ReadonlyArray<string> = ['leftSkiTip', 'rightSkiTip'];
const SKI_TAIL_PARTS: ReadonlyArray<string> = ['leftSkiTail', 'rightSkiTail'];

function getState(ud: Record<string, unknown>): FlexState {
  let fs = ud.flex as FlexState | undefined;
  if (!fs) { fs = freshState(); ud.flex = fs; }
  return fs;
}

function freshState(): FlexState {
  return {
    t: 0, hipLoad: 0, chestLoad: 0, look: 0, tuck: 0,
    suspension: { x: 0, v: 0 }, supportY: null, hasSupportSpeed: false,
    compression: { x: 0, v: 0 }, skiFlex: { x: 0, v: 0 }, skiCamber: SKI_CAMBER_GLIDE,
    windSwayS: 0, windStreamS: 0
  };
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// Keep the lowest surface of the squashing ball on the boot cuffs, even
// when the torso banks independently of the skis. Work entirely inside the
// flip pivot, so heading, terrain and somersaults cannot add a second lean.
function seatHips(fs: FlexState, hips: THREE.Object3D, bottom: THREE.Object3D,
  ski: THREE.Object3D, compression: number, lift: number): void {
  const body = hips.parent;
  if (!body) return;
  const n = fs.normal ??= ski.up.clone();
  const centre = fs.centre ??= ski.up.clone();
  const inverse = fs.inverse ??= body.quaternion.clone();

  // Support radius of the deformed sphere along the ski normal. Apply the
  // transpose of each linear transform, including tuck and landing scales.
  n.set(0, 1, 0).applyQuaternion(ski.quaternion)
    .applyQuaternion(inverse.copy(body.quaternion).invert()).multiply(body.scale)
    .applyQuaternion(inverse.copy(hips.quaternion).invert());
  const radius = 2 * n.multiply(bottom.scale).length();
  // Settle into the cuffs on impact. The hips cross the bindings before
  // the chest, but stay between the boots through a fully loaded carve.
  centre.set(-0.48 * fs.hipLoad, radius + 0.66 + lift - 0.20 * compression, 0.59 - 0.16 * compression - 0.08 * fs.tuck)
    .applyQuaternion(ski.quaternion).add(ski.position).sub(body.position)
    .applyQuaternion(inverse.copy(body.quaternion).invert()).divide(body.scale);
  hips.position.copy(centre).sub(n.copy(bottom.position).applyQuaternion(hips.quaternion));
}

/** Animate the snowman's cosmetic flex for one frame. No-ops unless the part registry
 *  (built by createSnowman) is present, so it is safe on any snowman stub. */
function update(snowman: THREE.Object3D, dt: number, m: FlexMotion): void {
  const ud = snowman.userData as Record<string, unknown> | undefined;
  if (!ud || !ud.parts || !ud.partBaseTransforms) return;

  const parts = ud.parts as Record<string, THREE.Object3D>;
  const base = ud.partBaseTransforms as Record<string, BaseTransform>;
  const lift = !m.isInAir && typeof ud.bindingLift === 'number' ? finite(ud.bindingLift) : 0;
  // A rigid rider still needs to be seated on the fitted binding plane.
  if (prefersReducedMotion()) {
    reset(snowman);
    if (parts.hips && parts.bottom && ud.skiFrame) {
      seatHips(getState(ud), parts.hips, parts.bottom, ud.skiFrame as THREE.Object3D, 0, lift);
    }
    return;
  }
  const fs = getState(ud);

  dt = Math.max(0, finite(dt));
  const speed = Math.max(0, finite(m.speed));
  const speedN = clamp(speed / SPEED_REF, 0, 1);
  const turn = clamp(finite(m.turnRate), -1, 1);
  const air = !!m.isInAir;

  // Smooth the apparent-wind inputs (issue #253). Absent => 0, so a caller that doesn't
  // pass wind leaves the scarf/brace byte-identical to before.
  const swayIn = clamp(finite(m.windSway ?? 0), -1, 1);
  const streamIn = clamp(finite(m.windStream ?? 0), -1, 1);
  // Exact exponential relaxation: the scarf reaches the same pose after equal
  // elapsed time at 30/60/144 Hz, including a slow frame without a cloth snap.
  const windEase = -Math.expm1(-dt * WIND_SMOOTH);
  fs.windSwayS += (swayIn - fs.windSwayS) * windEase;
  fs.windStreamS += (streamIn - fs.windStreamS) * windEase;
  fs.windSwayS = finite(fs.windSwayS); fs.windStreamS = finite(fs.windStreamS);

  fs.t += dt;

  const impact = m.justLanded ? clamp(finite(m.landingForce) / HARD_LANDING, 0, 1) : 0;
  // The boot pressure peaks around 55 ms. The body reaches maximum
  // compression around 95 ms and then gently extends past neutral.
  const skiFlex = spring(fs.skiFlex, dt, 40 * impact, 12, 18);
  const shock = spring(fs.compression, dt, 25 * impact + (m.tookOff ? 7 : 0), 7.5, 10);

  // The head turns through the arc ahead of the shoulders. The hips change
  // edges more quickly than the chest, especially during linked S-turns.
  const load = air ? 0 : turn * (m.technique === 'carve' ? 1 : 0.62);
  fs.hipLoad += (load - fs.hipLoad) * -Math.expm1(-14 * dt);
  fs.chestLoad += (load - fs.chestLoad) * -Math.expm1(-8 * dt);
  fs.look += ((air ? 0 : turn) - fs.look) * -Math.expm1(-18 * dt);
  const tuckTarget = air ? 0 : typeof ud.groundTuck === 'number' ? finite(ud.groundTuck)
    : m.technique === 'tuck' ? 1 : 0;
  fs.tuck += (tuckTarget - fs.tuck) * -Math.expm1(-9 * dt);
  const pressure = Math.abs(fs.hipLoad);
  // Fold at the waist during rotation. Open before contact so the landing
  // spring has its full range of travel even when Grab is still held.
  const tuck = air && typeof ud.airTuck === 'number' ? ud.airTuck : 0;
  const compression = clamp(shock + 0.23 * pressure + 0.44 * tuck, -0.15, 1);

  // The lower ball yields first against the cuffs. Share the remaining
  // travel with the chest and a small shift inside the boots. The hip
  // constraint below would cancel any translation of bodyPose alone.
  const travel = suspension(fs, dt, air || m.justLanded ? null : ud.supportY);
  // Conserve each snowball's volume. Idle breathing stays small compared
  // with the change in height under load. Avoid deforming the whole stack.
  for (let i = 0; i < BALLS.length; i++) {
    const p = parts[BALLS[i]!], b = base[BALLS[i]!];
    if (!p || !b) continue;
    const ripple = Math.sin(fs.t * 6 + 1.1 * i) * (air ? 0.008 : 0.016 + 0.01 * speedN);
    const sy = 1 + ripple - SQUASH[i]! * compression + TRAVEL_GAIN[i]! * travel;
    const sxz = 1 / Math.sqrt(sy);
    p.scale.set(b.scale.x * sxz, b.scale.y * sy, b.scale.z * sxz);
  }

  const { hips, torso, neck, bottom, middle } = parts;
  if (hips && torso && neck && bottom && middle && base.bottom && base.torso && base.neck) {
    // Fold at the waist while keeping the chin up to see down the run.
    // Hips move back and the torso folds forward. The neck rides the top of
    // the chest and carries both the scarf and the head pivot.
    hips.rotation.set(-0.12 * compression, 0, 0.09 * fs.hipLoad);
    bottom.position.y = base.bottom.position.y * bottom.scale.y;
    if (ud.skiFrame) seatHips(fs, hips, bottom, ud.skiFrame as THREE.Object3D, compression, lift + 0.18 * travel);
    torso.position.y = base.torso.position.y * bottom.scale.y - 0.14 * compression;
    torso.rotation.set(0.49 * compression + 0.09 * pressure + 0.35 * fs.tuck, -0.15 * fs.chestLoad, -0.19 * fs.chestLoad);
    neck.position.y = base.neck.position.y + 1.5 * (middle.scale.y - 1);
  }

  const hg = parts.headGroup, hb = base.headGroup;
  if (hg && hb) {
    // Brace lightly into the wind and counter the bank of the hips to
    // keep the horizon steady. Positive turns look toward local -X.
    const brace = air ? 0 : -fs.windSwayS * BRACE_LEAN;
    const bob = Math.sin(fs.t * 5) * 0.04 - 0.065; // maintain overlap at the neck
    hg.position.y = hb.position.y + bob;
    hg.rotation.set(
      hb.rotation.x - 0.23 * compression - 0.07 * pressure - 0.42 * fs.tuck,
      hb.rotation.y - 0.21 * fs.look,
      hb.rotation.z - 0.16 * fs.chestLoad + brace
    );
  }

  // Scarf tail trail — present-or-absent (added by the optional scarf follow-up, PR C).
  // It swings with turns, flutters with speed, AND now streams in the apparent wind so a
  // crosswind trails it sideways and a head/tail wind lifts it fore/aft (issue #253).
  const tail = parts.scarfTail, tb = base.scarfTail;
  if (tail && tb) {
    const windSwing = fs.windSwayS * SCARF_WIND_SWAY;
    // Local -Y runs down the cloth. A positive X rotation sweeps it
    // towards -Z (uphill). The hem lags the knot in turns and gusts.
    const windLift = -fs.windStreamS * SCARF_WIND_STREAM;
    const flutter = (0.035 + 0.085 * speedN) * Math.sin(fs.t * 8);
    const swing = clamp(0.44 * fs.hipLoad + windSwing + flutter, -0.8, 0.8);
    const lift = 0.05 + 0.19 * speedN + windLift - 0.35 * fs.tuck - 0.26 * shock;
    tail.rotation.set(tb.rotation.x + lift, tb.rotation.y, tb.rotation.z + swing);
    const hem = parts.scarfHem, hb = base.scarfHem;
    if (hem && hb) {
      const wave = (0.04 + 0.17 * speedN) * Math.sin(fs.t * 8 - 1.5);
      hem.rotation.set(hb.rotation.x + 0.22 * speedN + wave,
        hb.rotation.y + 0.22 * swing, hb.rotation.z + 0.24 * fs.chestLoad + 0.55 * wave);
    }
  }

  // --- Ski flex (issue #189) -------------------------------------------------
  // Bend the tip/tail arms (rotation.x ONLY) for camber, landing compression, and carve
  // tip-pressure. The ski ROOT transform stays untouched (pose.ts owns the snowplow
  // wedge / parallel edge + draw). Present-or-absent: no-ops on a snowman without arms.
  if (parts.leftSkiTip || parts.rightSkiTip) {
    const snowplow = !air && m.technique === 'snowplow';
    // Smooth the resting camber between techniques so changes don't snap.
    const camberTarget = air ? SKI_CAMBER_AIR : (snowplow ? SKI_CAMBER_PLOW : SKI_CAMBER_GLIDE);
    fs.skiCamber += (camberTarget - fs.skiCamber) * -Math.expm1(-6 * dt);

    // Speed-chatter: a fast low-amplitude vibration of the whole arch while gliding.
    const chatter = air ? 0 : Math.sin(fs.t * SKI_CHATTER_FREQ) * SKI_CHATTER_AMP * speedN;
    const camber = fs.skiCamber - 0.036 * skiFlex + chatter;

    for (const key of SKI_TIP_PARTS) {
      // Right ski is at local +X, the outside of a right turn.
      const outside = key === 'rightSkiTip' ? fs.hipLoad : -fs.hipLoad;
      const tipPress = SKI_TIP_PRESS * pressure + 0.009 * outside;
      const p = parts[key]; const b = base[key];
      if (p && b) p.rotation.set(b.rotation.x + clamp(-camber * SKI_TIP_GAIN + tipPress, -SKI_ARM_CLAMP, SKI_ARM_CLAMP), b.rotation.y, b.rotation.z);
    }
    for (const key of SKI_TAIL_PARTS) {
      const p = parts[key]; const b = base[key];
      if (p && b) p.rotation.set(b.rotation.x + clamp(camber * SKI_TAIL_GAIN, -SKI_ARM_CLAMP, SKI_ARM_CLAMP), b.rotation.y, b.rotation.z);
    }
  }
}

/** Snap every flex-animated part back to its neutral transform and clear the flex
 *  state. Called on each run reset/restart so a new run starts from a clean pose. */
function reset(snowman: THREE.Object3D): void {
  const ud = snowman.userData as Record<string, unknown> | undefined;
  if (!ud || !ud.parts || !ud.partBaseTransforms) return;
  const parts = ud.parts as Record<string, THREE.Object3D>;
  const base = ud.partBaseTransforms as Record<string, BaseTransform>;
  for (const key of Object.keys(parts)) {
    const p = parts[key]; const b = base[key];
    if (!p || !b) continue;
    p.position.set(b.position.x, b.position.y, b.position.z);
    p.scale.set(b.scale.x, b.scale.y, b.scale.z);
    p.rotation.set(b.rotation.x, b.rotation.y, b.rotation.z);
  }
  ud.flex = freshState();
}

export const Flex = { update, reset };
