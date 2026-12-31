// camera.ts - Camera management for SnowGlider
//
// Phase 2.3 (issue #84): converted off the classic global model. `THREE` and the
// pure terrain samplers now come from real ES-module imports instead of the
// CDN global / window bridge, and the class is `export`ed.
// Loaded via the bundle entry (src/main.js).
//
// Phase 3.2 (issue #84): renamed `.js` -> `.ts`. The `@ts-check` pragma is gone
// (implied for a real `.ts` file) and the camera's state is now expressed as
// explicit, typed class fields plus typed method signatures. Behaviour is
// unchanged — every edit is type-only/erasable, so esbuild (Vite) and Node's
// native type-stripping both run it exactly as before.
import * as THREE from 'three';
import { crossedKickerLip, getTerrainGradientUncached } from './mountains/terrain.js';
import { KICKER_MIN_FORWARD, KICKER_MIN_RISE } from './snowman/flight.js';
import { prefersReducedMotion } from './intro.js';
import { seatCameraAboveTerrain } from './camera-terrain.js';
import { chooseAutoView, previewAutoTerrain, type CameraTree, type CameraRock } from './camera-auto.js';
import {
  avalancheChaseWeight, chaseFrameTargets, chaseSide, chaseShoulderYaw, CHASE_MAX_AUTOPITCH,
  lookBackPose, lookBackSide, stepLookBackWeight, laneObstacleEta, planGlance, glanceDuration, glanceLooking,
  GLANCE_IN, GLANCE_OUT, GLANCE_CANCEL_OUT, GLANCE_PENDING, GLANCE_ABORT_ETA,
  type GlancePlan, type LookBackPose,
} from './camera-avalanche.js';

/**
 * Camera viewpoint modes (issue #305, cinematic modes #315). Manual/auto third-person
 * variants, a head cam, then two cinematic follow cameras:
 *  - `auto`        — smart default: orbit auto-centers behind travel, and the follow
 *                    distance/pitch adapt situationally to speed, terrain steepness, jumps,
 *                    avalanche danger and screen aspect. Best hands-off view for casual play.
 *  - `follow`      — classic chase: always behind the player, honoring manual zoom.
 *  - `orbit`       — free 360° orbit: player fully controls yaw/pitch/zoom, held put.
 *  - `firstPerson` — over the head, easing out to show the skier and landing on jumps.
 *  - `cameraman`   — cinematic ski-film chase: low, close, side-trailing, with a gentle
 *                    handheld weave. Pulls back + lifts on steep/expert lines and jumps
 *                    (profile EASED, never stepped). Follows the snowman's ACTUAL travelled
 *                    path (issue #357), not its instantaneous model yaw, and frames from the
 *                    path's distance-windowed average direction — so neither a yaw flip nor
 *                    ordinary carved turns swing it around the rider: it holds its lane while
 *                    the rider turns, coming around only when the new direction persists.
 *  - `drone`       — cinematic aerial chase: high, far, slowly circling overhead. Also
 *                    pulls back + lifts harder on steep/expert terrain and jumps.
 * `V` cycles them in this order; the legacy toggle (controls.ts / lifecycle) maps to
 * the same cycle via the `toggleCameraMode()` compatibility wrapper.
 */
export const CAMERA_MODES = ['auto', 'follow', 'orbit', 'firstPerson', 'cameraman', 'drone'] as const;
export type CameraMode = typeof CAMERA_MODES[number];

/** The two cinematic follow cameras (issue #315) drive their own framing every frame. */
export function isCinematic(mode: CameraMode): boolean {
  return mode === 'cameraman' || mode === 'drone';
}

/** Every mode except the head cam shares the follow/orbit smoothing + terrain-clamp rig. */
export function isThirdPerson(mode: CameraMode): boolean {
  return mode !== 'firstPerson';
}

/**
 * Modes whose MANUAL orbit/zoom view controls apply (issue #315). Auto/Follow/Orbit honor
 * the player's orbit yaw/pitch/zoom (Auto eases back after a manual-hold window); First
 * Person and the cinematic follows drive their own framing, so the tray orbit/zoom widgets
 * and the Q/E/±/wheel/drag hotkeys are inert there.
 */
export function usesOrbitControls(mode: CameraMode): boolean {
  return mode === 'auto' || mode === 'follow' || mode === 'orbit';
}

// --- View-control tuning (issue #305) ---
// Reference easing at 60 Hz. The camera runs per render frame (outside fixed
// physics), so every clock/ease below scales by the supplied render delta.
const AUTO_FRAME_EASE = 0.06;
// Frames a manual orbit/zoom nudge suppresses auto-frame easing for, so the chosen
// framing holds briefly before the smart camera eases back (~1.5s @ 60fps).
const MANUAL_HOLD_FRAMES = 90;

// Start opening the head view just before a likely takeoff. The same move
// starts at liftoff for a manual jump or an unexpected drop.
const JUMP_PREVIEW_SECONDS = 0.7;
const JUMP_PULLBACK_SECONDS = 0.6;
const JUMP_RETURN_SECONDS = 0.75;

function approachingKicker(player: THREE.Vector3, velocity: PlanarVelocity, speed: number): boolean {
  // A skier carving onto the ramp can still be straightening out. Use total
  // speed for the preview, but ignore traverses and uphill travel. Physics
  // checks the actual downhill component at the lip to decide takeoff.
  if (speed <= KICKER_MIN_FORWARD || -velocity.z < Math.abs(velocity.x)) return false;
  const lip = crossedKickerLip(player.x, player.z,
    player.x + velocity.x * JUMP_PREVIEW_SECONDS, player.z + velocity.z * JUMP_PREVIEW_SECONDS);
  return !!lip && lip.rise > KICKER_MIN_RISE;
}

// --- Situational Auto framing (issue #305, P3+) ---
// Auto builds a target follow profile from cosmetic-only signals and EASES toward it
// (never snaps), so a reframe reads as a smooth camera move. Every term is additive on
// top of the base speed pull-back; all are 0 in the neutral case, so calm cruising on
// gentle terrain still reduces to the classic follow framing. Emphasis (per the tracking
// issue's guardrails + the request): expert/steep terrain and jumps get the biggest
// pull-back and overhead lift so the drop and the landing zone stay in shot.
//
// Auto already widens and lifts for speed, terrain, hazards and jumps. Once
// cruising, keep its base seat close enough that snow still rushes past the
// rider. The other views retain the full 15–25 m distance adjustment.
const AUTO_BASE_DISTANCE_LIMIT = 17.5;
// Zoom terms (multiplier on the follow distance; > 1 pulls the camera back):
const AUTO_SPEED_ZOOM = 0.2;      // extra pull-back at top speed — more of the run ahead in shot
const AUTO_SLOPE_ZOOM = 0.35;     // extra pull-back on the steepest (expert) fall lines
const AUTO_AIR_ZOOM = 0.45;       // extra pull-back off a jump so the landing stays framed
const AUTO_TURN_ZOOM_OUT = 0.10;  // keep the turn exit visible during tight carves
const AUTO_PORTRAIT_ZOOM = 0.3;   // pull back on tall/portrait screens for vertical context
const AUTO_DANGER_ZOOM = 0.4;     // widen out when an avalanche is bearing down
// Overhead-pitch terms (radians added to the follow pitch; + lifts the camera up/over so
// it looks further down the slope). Only steep terrain and airtime raise it — that is
// where seeing the ground *below/ahead* matters most:
const AUTO_SLOPE_PITCH = 0.28;    // lift overhead on steep terrain to reveal the drop below
const AUTO_AIR_PITCH = 0.35;      // lift overhead in the air to keep the landing zone framed
// Normalization references — the signal value treated as "fully engaged" (factor 1):
const AUTO_SLOPE_REF = 0.8;       // terrain gradient (rise/run ≈ tan θ) counted as fully expert
const AUTO_TURN_REF = 0.06;       // per-frame travel-heading change (rad) counted as a hard carve
const AUTO_SKY_TILT = THREE.MathUtils.degToRad(9);
const AUTO_DANGER_REF = 60;       // distance (world units) to the nearest avalanche boulder = max danger
// Slope framing is gated on ACTUAL downhill motion: the spawn/parked spot sits on a steep
// gradient (~0.7), so an ungated slope term would pull back + lift the camera before the
// player is even skiing, drifting Auto off the neutral spawn/slow framing the transient
// reset is meant to preserve. Below this speed slope framing fades to nothing; a gentle
// cruise (well under the top-speed `speedThreshold`) already re-engages it fully.
const AUTO_MOTION_REF = 6;
// Bounds on the combined transient multipliers so a stack of signals can't crash the
// camera into the player or fling it to the horizon:
const AUTO_MIN_AUTOZOOM = 0.75;
const AUTO_MAX_AUTOZOOM = 1.9;
const AUTO_MAX_AUTOPITCH = AUTO_SLOPE_PITCH + AUTO_AIR_PITCH;

// --- Look back (hold B / the tray button) -----------------------------------
// Seconds the held look-back takes to swing round to the slide and back. The pose and
// the release glance that reuses it live in camera-avalanche.ts.
const LOOKBACK_IN = 0.22;
const LOOKBACK_OUT = 0.24;

// --- Cinematic follow modes (cameraman + drone, issue #315) ---
// Both frame the run like a ski film and lean into steep/expert terrain and jumps — the
// tracking issue's emphasis. The oscillation/circle CLOCK is the camera's own `frameCount`
// (never a wall-clock), and slope/air are read from the per-frame physics result, so these
// stay deterministic and leave the fixed-timestep sim byte-identical. Shared references:
const CINE_SLOPE_REF = 0.8;   // gradient (rise/run ≈ tan θ) counted as fully expert (matches Auto)
const CINE_MOTION_REF = 6;    // fade the slope/air pull-back in with real downhill motion (matches Auto)

// Drone: a high, far, slowly-circling aerial chase.
const DRONE_BASE_PITCH = 0.72;    // radians overhead at rest (well above the classic follow)
const DRONE_SLOPE_PITCH = 0.22;   // extra overhead lift on the steepest (expert) fall lines
const DRONE_AIR_PITCH = 0.28;     // extra overhead lift over a jump so the landing stays framed
const DRONE_BASE_DIST = 1.7;      // follow-distance multiplier — sits well back
const DRONE_SLOPE_DIST = 0.5;     // extra pull-back on expert terrain
const DRONE_AIR_DIST = 0.5;       // extra pull-back over a jump
const DRONE_ORBIT_SPEED = 0.004;  // radians/frame — a slow continuous circle (~24s/rev @ 60fps)

// Cameraman: a low, close, side-trailing handheld chase (fellow-skier-with-a-camera feel).
const CAMERAMAN_BASE_PITCH = 0.14;   // radians — low, near the rider's level
const CAMERAMAN_SLOPE_PITCH = 0.22;  // lift on expert terrain so the drop below stays in shot
const CAMERAMAN_AIR_PITCH = 0.30;    // lift over a jump to keep the landing framed
const CAMERAMAN_SIDE = 0.5;          // radians — trails off to one side of the line of travel
const CAMERAMAN_WEAVE_AMOUNT = 0.22; // radians — gentle side-to-side "handheld" life
const CAMERAMAN_WEAVE_SPEED = 0.03;  // radians/frame — weave clock
const CAMERAMAN_BASE_DIST = 0.9;     // follow-distance multiplier — closer than the classic follow
const CAMERAMAN_SLOPE_DIST = 0.6;    // pull back on expert terrain
const CAMERAMAN_AIR_DIST = 0.55;     // pull back over a jump

// --- Cameraman path-follow (issue #357) ---
// The cameraman trails the snowman's ACTUAL recorded path like a fellow skier with a camera,
// rather than orbiting its instantaneous model yaw. This is the fix for the "teleport" feel:
// when terrain/pose logic snaps `playerRotation.y`, an orbit-derived offset (`yaw + angle`)
// whipped the camera to the opposite lane around the rider; a path-sampled trail point does
// not move when the yaw flips. Samples are spaced by travelled DISTANCE (frame-rate
// independent, like SnowTrails), the framing heading averages the path over a distance
// window (see below), and the look-at is eased so the view direction glides too.
const CAMERAMAN_SAMPLE_SPACING = 0.75;        // world units of travel between recorded path samples
const CAMERAMAN_HISTORY_DISTANCE = 120;       // max travelled distance of path history retained
const CAMERAMAN_LOOK_EASE = 0.10;             // 60 fps-equivalent ease of the smoothed look-at target
const CAMERAMAN_HEADING_EASE = 0.06;          // 60 fps-equivalent ease of the side/trail framing heading
const CAMERAMAN_MIN_SPEED_FOR_HEADING = 1.0;  // below this, derive heading from the position delta
const CAMERAMAN_MAX_SAMPLES_PER_FRAME = 64;   // backstop against an unbounded insert on a teleport-sized jump
// --- Cameraman turn stability (the "cameraman should stay in place while the rider turns" fix) ---
// PR #356 stopped the camera reading the instantaneous model yaw, but the framing heading still
// eased toward the LOCAL path tangent (τ ≈ 0.27 s at 60 fps) — short enough that ordinary S-turn
// carving swept nearly the full turn angle into the side basis, swinging the camera around the
// trail point on every turn. The heading now comes from the CHORD of the last
// CAMERAMAN_HEADING_WINDOW units of recorded path (average direction of travel, distance-based so
// frame-rate independent): quick carves and yaw wiggles cancel out inside the window and the
// cameraman holds its lane, coming around only when a new direction PERSISTS for ~a window of
// travel. When the chord collapses (hairpin returning past the window point, or a near-stop) the
// heading simply holds — exactly the stay-put behaviour a real cameraman has.
const CAMERAMAN_HEADING_WINDOW = 40;          // world units of path the framing heading averages over
const CAMERAMAN_HEADING_MIN_CHORD = 4;        // below this chord length, hold the current heading
// The situational profile (slope/speed → follow distance + pitch) is EASED for the cameraman the
// way Auto eases autoZoom/autoPitch. Applied raw (as before), a terrain-gradient change re-scaled
// the follow distance up to ~1.7× within a frame and the target surged several units — the camera
// lunged back/forth even on a straight run.
const CAMERAMAN_PROFILE_EASE = 0.04;          // 60 fps-equivalent ease of the distance/pitch profile
// NOTE (codex review, PR #379): Camera.update runs on the RENDER frame, not the fixed physics
// grid, so a constant per-call ease factor would converge frame-rate dependently (~71%/s at
// 30 Hz vs ~99.7%/s at 144 Hz). The cameraman eases (profile / heading / look) are therefore
// dt-scaled via easeFor() using the loop-provided `AutoFrameContext.frameDt`: at exactly 60 fps
// the factor equals the constant above, and other refresh rates converge identically per
// wall-second. Omitted frameDt (headless tests, older callers) falls back to the 60 fps step.

/** Clamp `v` to [lo, hi]. */
function clampNum(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/**
 * Frame-rate-independent per-call ease factor (codex review, PR #379): closes the same
 * fraction of the remaining gap PER WALL-SECOND regardless of refresh rate. `base` is the
 * factor at exactly 60 fps; `dtFrames` is the render frame expressed in 60ths of a second
 * (frameDt · 60). A 144 Hz frame applies less per call, a 30 Hz frame more, so one second
 * of easing converges identically everywhere.
 */
function easeFor(base: number, dtFrames: number): number {
  return 1 - Math.pow(1 - base, dtFrames);
}

/** Render delta in reference 60 Hz frames; preserve legacy calls with no delta. */
function cameraFrameUnits(context: AutoFrameContext): number {
  const frames = context.frameDt === undefined ? 1 : context.frameDt * 60;
  return Number.isFinite(frames) && frames > 0 ? frames : 1;
}

/** Wrap an angle to (-π, π] so easing toward 0 always takes the short way round. */
function wrapAngle(a: number): number {
  const twoPi = Math.PI * 2;
  let r = a % twoPi;
  if (r > Math.PI) r -= twoPi;
  if (r <= -Math.PI) r += twoPi;
  return r;
}

/** Terrain sampler signature (the live game injects `Snow.getTerrainHeight`). */
export type TerrainHeightFn = (x: number, z: number) => number;

/**
 * Horizontal velocity the camera reads. Only x/z are used (for follow distance
 * and look-ahead), so this accepts both a real `THREE.Vector3` and the plain
 * `{ x, z }` velocity the game loop tracks.
 */
interface PlanarVelocity {
  x: number;
  z: number;
}

/**
 * Cosmetic-only, per-frame signals the game loop feeds the camera so Auto can frame the
 * action situationally (issue #305, P3+). Everything here is a READ of the physics result,
 * never `pos`/`velocity`, so the deterministic fixed-timestep sim is unaffected. All fields
 * are optional — an omitted context leaves Auto on its speed-only behaviour, and the other
 * situational inputs (slope, turn rate, screen aspect) the camera derives itself.
 */
export interface AutoFrameContext {
  /** Evening blend, 0..1. Only Auto makes extra room above the ridge. */
  auroraStrength?: number;
  /** Fraction down the screen where the Jump or Brake pad starts, if shown. */
  lowerPadTop?: number | undefined;
  /** True while the player is airborne (a jump): pull back + lift so the landing stays framed. */
  isInAir?: boolean;
  /** World-unit distance to the nearest active avalanche boulder; Infinity/omitted = safe. */
  avalancheDistance?: number;
  /**
   * Real render-frame delta in SECONDS. Scales every camera clock, hold and ease;
   * the camera updates on the render frame, not the fixed physics grid.
   * Omitted / non-finite / non-positive falls back
   * to the 60 fps step (1/60), which keeps headless tests and older callers byte-identical.
   */
  frameDt?: number;
  /** Existing gameplay obstacle positions, read only for sightline selection. */
  treePositions?: readonly CameraTree[];
  rockPositions?: readonly CameraRock[];
  /**
   * True while the player holds a steering, brake or jump input. The release glance
   * never starts while it is set and is abandoned the frame it becomes set, so an
   * automatic look away can never cover a manoeuvre.
   */
  steerInput?: boolean;
}

/** Reusable vectors that carry smoothing state between frames. */
interface SmoothingVectors {
  lastPosition: THREE.Vector3;
  targetPosition: THREE.Vector3;
  lookAtPosition: THREE.Vector3;
  /** Per-frame scratch: the DESIRED look target the smoothed `lookAtPosition` eases toward. */
  desiredLookAt: THREE.Vector3;
}

/**
 * One recorded sample of the snowman's travelled path, used only by the cameraman follow
 * (issue #357). `s` is the cumulative horizontal distance along the path; `heading` is the
 * travel heading (`atan2(dx, dz)`) at this sample. Plain object (no THREE construction), so
 * recording draws no UUID randomness and stays seeded-RNG-neutral.
 */
interface CameraPathSample {
  x: number;
  y: number;
  z: number;
  s: number;
  heading: number;
}

export class Camera {
  camera: THREE.PerspectiveCamera;
  smoothingVectors: SmoothingVectors;
  smoothing: number;
  minDistance: number;
  maxDistance: number;
  speedThreshold: number;
  frameCount: number;
  isFirstFrame: boolean;
  mode: CameraMode;

  // --- Orbit / zoom view controls (issue #305) ---
  // These layer on top of the third-person follow and are all neutral at their
  // defaults, so the framing at spawn is identical to the classic camera.
  orbitYaw: number;        // horizontal orbit offset added to the follow angle (radians, full 360°)
  orbitPitch: number;      // vertical orbit offset (radians); 0 = default framing, + = more overhead
  zoom: number;            // MANUAL follow-distance multiplier (>1 pulls back, <1 moves in). Persisted.
  autoZoom: number;        // TRANSIENT situational multiplier Auto eases; never persisted into `zoom`
  chaseHeading: number | null; // behind travel in Auto/Follow, retained at near-stops
  autoYaw: number;           // transient clear-shoulder offset, never a manual preference
  entryDistance: number; // initialize/first update share the same live-speed seat
  private skyTilt: number;     // Auto only, eased toward level for landings and hazards
  private jumpView = 0;        // 0 at the head, 1 at the first-person jump's widest view
  private readonly cameraSpaceFeet = new THREE.Vector3();
  autoPitch: number;       // TRANSIENT situational overhead pitch (radians) Auto eases; additive on orbitPitch
  lastTravelHeading: number | null; // previous frame's travel heading, for the Auto turn-rate signal
  manualHoldFrames: number;// frames left before auto/follow centering resumes after a manual nudge
  minZoom: number;
  maxZoom: number;
  minPitch: number;
  maxPitch: number;

  // --- Avalanche chase + look back (camera-avalanche.ts) ---
  // All transient: none of it is a manual preference, so initialize() / setMode() /
  // resetView() drop every field and a restart or mode change starts on the normal view.
  /** Shoulder the Auto chase rides while a slide is close; 0 = no chase running. */
  private chaseSideLock: 0 | 1 | -1 = 0;
  /** The player is holding the look-back control. */
  private lookBackHeld = false;
  /** Cut instead of sweeping (prefers-reduced-motion). */
  private lookBackInstant = false;
  /** Linear 0..1 progress toward the reverse angle; the pose eases it. */
  private lookBackWeight = 0;
  /** Shoulder the current look back keeps from start to finish; 0 = none running. */
  private lookBackShoulder: 0 | 1 | -1 = 0;
  /** Seconds the current return to the normal view takes. */
  private lookBackOutSeconds = LOOKBACK_OUT;
  /** A running release glance, or null. */
  private glance: { elapsed: number; plan: GlancePlan } | null = null;
  /** Seconds left in which an armed release glance may still start; 0 = none armed. */
  private glancePending = 0;
  /** The look-back pose was written over the camera seat this frame. */
  private lookBackApplied = false;
  /** The smoothed seat the look-back pose replaced, restored before the next update. */
  private readonly lookBackBase = new THREE.Vector3();
  private readonly lookBackLook = new THREE.Vector3();
  private readonly lookBackScratch: LookBackPose = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 0 };

  // --- Cameraman path-follow state (issue #357) ---
  // Recorded snowman path + the eased framing heading the cameraman follow reads instead of
  // the instantaneous player yaw. All cleared on initialize/mode-(re)entry so a restart or a
  // return to cameraman never samples a stale, far-away trail point (state-leak guard).
  cameramanPath: CameraPathSample[];
  cameramanPathDistance: number;
  cameramanHeading: number | null;
  // Continuous travelled distance of the RIDER along the recorded path: the latest sample's `s`
  // plus the sub-spacing residual to the rider's current position. Trail sampling keys off this
  // (not the sample-quantized `cameramanPathDistance`) so the trail point advances smoothly at
  // the rider's speed instead of freezing between sample inserts and jumping a full spacing
  // (0.75 u in one frame = a 45 u/s target stutter at 60 fps).
  cameramanTravel: number;
  // Eased situational profile (follow distance / pitch) — see CAMERAMAN_PROFILE_EASE. `null`
  // until the first cameraman frame seeds them from the instantaneous profile, which keeps the
  // entry pose and the first steady frame identical (the PR #356 no-snap guarantee).
  cameramanDist: number | null;
  cameramanPitch: number | null;

  // `_scene` is accepted to match the call site (`new Camera(scene)`) and kept for
  // parity with the other managers, though the camera reads terrain via the
  // imported `Mountains` sampler rather than the scene graph (hence the
  // underscore: deliberately unused).
  constructor(_scene: THREE.Scene) {
    // Create the camera
    this.camera = new THREE.PerspectiveCamera(75, window.innerWidth/window.innerHeight, 0.1, 1000);
    
    // Initialize camera vectors for smoothing
    this.smoothingVectors = {
      lastPosition: new THREE.Vector3(),
      targetPosition: new THREE.Vector3(),
      lookAtPosition: new THREE.Vector3(),
      desiredLookAt: new THREE.Vector3()
    };
    
    // Camera parameters
    this.smoothing = 0.08; // Lower value for smoother camera
    this.minDistance = 15;
    this.maxDistance = 25;
    this.speedThreshold = 20; // Speed at which we reach max distance
    this.frameCount = 0;
    this.isFirstFrame = true;
    
    // Camera mode - "auto" is the smart default (see CAMERA_MODES).
    this.mode = "auto";

    // View controls: neutral defaults (behind the player, default distance).
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.zoom = 1;
    this.autoZoom = 1;
    this.autoPitch = 0;
    this.skyTilt = 0;
    this.chaseHeading = null;
    this.autoYaw = 0;
    this.entryDistance = this.minDistance;
    this.lastTravelHeading = null;
    this.manualHoldFrames = 0;
    this.minZoom = 0.5;
    this.maxZoom = 2.5;
    this.minPitch = -0.35; // a little below level
    this.maxPitch = 1.15;  // near top-down

    // Cameraman path-follow state (issue #357): starts empty; filled while in cameraman mode.
    this.cameramanPath = [];
    this.cameramanPathDistance = 0;
    this.cameramanHeading = null;
    this.cameramanTravel = 0;
    this.cameramanDist = null;
    this.cameramanPitch = null;
  }

  // Entry, obstruction tests and the moving seat must agree on one distance.
  private baseDistance(speed: number): number {
    const distance = this.minDistance + Math.min(1, speed / this.speedThreshold) * (this.maxDistance - this.minDistance);
    return this.mode === 'auto' ? Math.min(distance, AUTO_BASE_DISTANCE_LIMIT) : distance;
  }

  // The offset angle points FROM skier TO camera. The model faces its local +Z,
  // so a neutral orbit faces downhill when its base angle is model yaw minus π.
  followOffset(distance: number, yaw: number): THREE.Vector3 {
    const d = distance * this.zoom * this.autoZoom;
    const angle = yaw + this.orbitYaw;
    // Manual orbit pitch plus Auto's transient situational lift, clamped to the same sane
    // range. autoPitch is 0 outside Auto (and in the neutral case), so this reduces to the
    // classic offset at the defaults.
    const pitch = clampNum(this.orbitPitch + this.autoPitch, this.minPitch, this.maxPitch);
    const horiz = d * Math.cos(pitch);
    const height = 8 + d * Math.sin(pitch);
    return new THREE.Vector3(Math.sin(angle) * horiz, height, Math.cos(angle) * horiz);
  }

  /**
   * Orbit the third-person camera around the player. `dYaw`/`dPitch` are radian
   * deltas; yaw wraps a full 360°, pitch is clamped to a sane range. Registers manual
   * input so auto-frame easing pauses briefly and the chosen angle holds.
   */
  orbit(dYaw: number, dPitch: number = 0): void {
    this.orbitYaw = wrapAngle(this.orbitYaw + dYaw);
    this.orbitPitch = clampNum(this.orbitPitch + dPitch, this.minPitch, this.maxPitch);
    this.manualHoldFrames = MANUAL_HOLD_FRAMES;
  }

  /** Set the orbit yaw to an absolute angle (radians, wrapped). Used by the 360° slider. */
  setOrbitYaw(angle: number): void {
    this.orbitYaw = wrapAngle(angle);
    this.manualHoldFrames = MANUAL_HOLD_FRAMES;
  }

  /** Recenter the orbit behind the player (yaw + pitch to 0), keeping the current zoom. */
  recenter(): void {
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.manualHoldFrames = 0;
  }

  /**
   * Zoom by multiplying the follow distance. `factor` < 1 moves the camera in, > 1
   * pulls it back; the result is clamped to [minZoom, maxZoom]. Returns the new zoom.
   */
  adjustZoom(factor: number): number {
    this.zoom = clampNum(this.zoom * factor, this.minZoom, this.maxZoom);
    this.manualHoldFrames = MANUAL_HOLD_FRAMES;
    return this.zoom;
  }

  /** Jump straight to a mode (used by the on-screen camera tray). Returns it. */
  setMode(mode: CameraMode): CameraMode {
    if (this.mode !== mode) { this.chaseHeading = null; this.autoYaw = 0; }
    if (mode !== 'firstPerson') this.jumpView = 0;
    this.mode = mode;
    this.dropLookBack();
    // Neither chase view should inherit a side/front manual orbit from another
    // mode. The player's preferred zoom remains in effect.
    if (mode === 'auto' || mode === 'follow') this.recenter();
    // Only Auto applies the situational zoom/pitch; drop both transients when leaving Auto
    // so Follow/Orbit/FP don't inherit a transient reframe as if it were manual.
    if (mode !== 'auto') { this.autoZoom = 1; this.autoPitch = 0; this.skyTilt = 0; }
    // Entering cameraman fresh: clear any stale path from a previous stint so the trail is
    // rebuilt from the current position rather than sampling a far-away, out-of-date point.
    if (mode === 'cameraman') this.resetCameramanPath();
    return this.mode;
  }

  /** Advance to the next mode in the cycle (auto → follow → orbit → firstPerson → auto). */
  cycleMode(): CameraMode {
    const i = CAMERA_MODES.indexOf(this.mode);
    return this.setMode(CAMERA_MODES[(i + 1) % CAMERA_MODES.length]!);
  }

  /**
   * Backward-compatible view toggle. controls.ts (the `V` key) and lifecycle call
   * this by name; it now advances the mode cycle instead of flipping two modes.
   */
  toggleCameraMode(): CameraMode {
    const mode = this.cycleMode();
    console.log(`Camera mode switched to: ${mode}`);
    return mode;
  }

  /** Recenter the orbit behind the player and reset zoom to the default framing. */
  resetView(): void {
    this.jumpView = 0;
    this.orbitYaw = 0;
    this.orbitPitch = 0;
    this.zoom = 1;
    this.autoZoom = 1;
    this.autoPitch = 0;
    this.skyTilt = 0;
    this.chaseHeading = null;
    this.autoYaw = 0;
    this.lastTravelHeading = null;
    this.manualHoldFrames = 0;
    this.dropLookBack();
    this.resetCameramanPath();
  }

  /**
   * Hold (or release) the look-back view: while held the camera swings round to face
   * back up the hill at the rider with the slide behind him; on release it returns.
   * Honoured in the modes with manual view controls (Auto / Follow / Orbit); First
   * Person and the cinematic follows keep their own framing. `instant` cuts instead
   * of sweeping (prefers-reduced-motion). Render-only: never a persisted preference.
   */
  setLookBack(held: boolean, instant = false): void {
    this.lookBackHeld = held && usesOrbitControls(this.mode);
    this.lookBackInstant = instant;
  }

  /** True while the look-back control is held in a mode that honours it. */
  isLookingBack(): boolean {
    return this.lookBackHeld;
  }

  /**
   * Arm the release glance: one short automatic look back at a slab that has just
   * broken. Auto only. It starts within the next moments only if the rider is on the
   * snow, the player is holding no steering/brake/jump input and the lane ahead is
   * clear for long enough (shortened when an obstacle is nearer), and it is abandoned
   * the instant any of that changes. The caller decides WHETHER a glance is wanted
   * (never under reduced motion or automation); this only makes it safe.
   */
  armAvalancheGlance(): void {
    if (this.mode !== 'auto') return;
    this.glancePending = GLANCE_PENDING;
  }

  /** 0..1 progress of the look-back / glance sweep (diagnostics and tests). */
  getLookBackWeight(): number {
    return this.lookBackWeight;
  }

  /** Drop every avalanche-view transient (restart, mode change, view reset). */
  private dropLookBack(): void {
    this.chaseSideLock = 0;
    this.lookBackHeld = false;
    this.lookBackWeight = 0;
    this.lookBackShoulder = 0;
    this.lookBackOutSeconds = LOOKBACK_OUT;
    this.glance = null;
    this.glancePending = 0;
    if (this.lookBackApplied) {
      this.camera.position.copy(this.lookBackBase);
      this.lookBackApplied = false;
    }
  }

  /**
   * Clear the cameraman path history (issue #357). Called on restart (`initialize`), a full
   * `resetView`, and whenever cameraman mode is (re)entered, so the follow never samples a
   * stale, far-away trail point from a previous run or a previous cameraman stint.
   */
  resetCameramanPath(): void {
    this.cameramanPath = [];
    this.cameramanPathDistance = 0;
    this.cameramanHeading = null;
    this.cameramanTravel = 0;
    this.cameramanDist = null;
    this.cameramanPitch = null;
  }

  /**
   * Record the snowman's travelled path for the cameraman follow (issue #357). Samples are
   * spaced by travelled DISTANCE (`CAMERAMAN_SAMPLE_SPACING`), never one-per-frame, so the trail
   * is frame-rate independent. A long frame (low FPS / high speed) that covers several spacings
   * lays each missed sample ALONG the segment and carries the sub-spacing residual to the next
   * frame — mirroring `SnowTrails` (codex review, PR #356); otherwise the spacing would collapse
   * to the render-frame distance and the sampled trail/heading would differ at 60/120/144 Hz.
   * Each sample stores the cumulative horizontal distance `s` and the travel `heading` (from
   * velocity while moving, else the position delta). The FIRST sample seeds its heading from
   * velocity too when the skier is already moving, so entering/restarting cameraman with a
   * temporarily-flipped model yaw doesn't start the camera on the wrong lane (codex review, PR
   * #356). Old samples beyond `CAMERAMAN_HISTORY_DISTANCE` are dropped so the buffer stays
   * bounded (teardown-neutral — plain objects, freed with the Camera). Reads only the per-frame
   * physics result, never mutating it, so the deterministic sim is unaffected.
   */
  recordCameramanPath(playerPosition: THREE.Vector3, velocity: PlanarVelocity, fallbackYaw: number): void {
    const speed = Math.hypot(velocity.x, velocity.z);
    const last = this.cameramanPath[this.cameramanPath.length - 1];
    if (!last) {
      // Seed heading from real travel when moving; only fall back to the model yaw when there is
      // no travel signal (so a flipped-yaw entry mid-run doesn't seat the camera on the wrong side).
      const seedHeading = speed > CAMERAMAN_MIN_SPEED_FOR_HEADING ? Math.atan2(velocity.x, velocity.z) : fallbackYaw;
      this.cameramanPath.push({ x: playerPosition.x, y: playerPosition.y, z: playerPosition.z, s: 0, heading: seedHeading });
      this.cameramanPathDistance = 0;
      this.cameramanTravel = 0;
      if (this.cameramanHeading === null) this.cameramanHeading = seedHeading;
      return;
    }
    const dx = playerPosition.x - last.x;
    const dz = playerPosition.z - last.z;
    const step = Math.hypot(dx, dz);
    if (step >= CAMERAMAN_SAMPLE_SPACING) {
      const rawHeading = speed > CAMERAMAN_MIN_SPEED_FOR_HEADING
        ? Math.atan2(velocity.x, velocity.z)
        : Math.atan2(dx, dz);
      // Lay each missed sample evenly along the segment travelled this frame (not all at the
      // endpoint), stopping the last one within a spacing of the endpoint so the leftover distance
      // carries to the next frame. Capped so a teleport-sized jump can't insert unboundedly.
      const invStep = 1 / step;
      const baseX = last.x, baseY = last.y, baseZ = last.z, baseS = last.s;
      const dy = playerPosition.y - baseY;
      let dist = CAMERAMAN_SAMPLE_SPACING;
      let inserted = 0;
      while (dist <= step && inserted < CAMERAMAN_MAX_SAMPLES_PER_FRAME) {
        const t = dist * invStep;
        this.cameramanPathDistance = baseS + dist;
        this.cameramanPath.push({
          x: baseX + dx * t,
          y: baseY + dy * t,
          z: baseZ + dz * t,
          s: this.cameramanPathDistance,
          heading: rawHeading,
        });
        dist += CAMERAMAN_SAMPLE_SPACING;
        inserted++;
      }
      while (this.cameramanPath.length > 2 && this.cameramanPathDistance - this.cameramanPath[0]!.s > CAMERAMAN_HISTORY_DISTANCE) {
        this.cameramanPath.shift();
      }
    }
    // Continuous rider-travel parameter: latest sample's s + the sub-spacing residual to the
    // rider. Sample inserts keep this continuous (the new latest sample lies ON the segment
    // toward the rider), so the trail point never freezes-then-jumps a full spacing.
    const newLast = this.cameramanPath[this.cameramanPath.length - 1]!;
    this.cameramanTravel = newLast.s +
      Math.hypot(playerPosition.x - newLast.x, playerPosition.z - newLast.z);
  }

  /**
   * Sample a point `distanceBehind` world-units back along the recorded cameraman path,
   * linearly interpolating between the two bracketing samples (issue #357). With no history
   * yet it returns the oldest/only sample, so the first cameraman frame degrades to "beside
   * the rider" and the trailing offset grows in as the path fills.
   */
  sampleCameramanTrail(distanceBehind: number): CameraPathSample {
    const samples = this.cameramanPath;
    const latest = samples[samples.length - 1];
    // Behind the rider's CONTINUOUS travelled distance (cameramanTravel), not the last sample's
    // quantized s — otherwise the trail point stalls between sample inserts and then jumps a
    // full CAMERAMAN_SAMPLE_SPACING in a single frame.
    const targetS = this.cameramanTravel - distanceBehind;
    for (let i = samples.length - 1; i > 0; i--) {
      const b = samples[i]!;
      const a = samples[i - 1]!;
      if (a.s <= targetS) {
        const t = clampNum((targetS - a.s) / Math.max(0.0001, b.s - a.s), 0, 1);
        return {
          x: a.x + (b.x - a.x) * t,
          y: a.y + (b.y - a.y) * t,
          z: a.z + (b.z - a.z) * t,
          s: targetS,
          heading: b.heading,
        };
      }
    }
    return samples[0] ?? latest ?? { x: 0, y: 0, z: 0, s: 0, heading: 0 };
  }

  /**
   * Pure situational-framing profile (issue #305, P3+). Given the current cosmetic signals,
   * returns the follow multiplier (`zoom`) and overhead lift (`pitch`) Auto should ease
   * toward. No side effects and no `this` state mutated, so it unit-tests directly.
   *
   *  - `speed`      — base speed pull-back (bomb the fall line → see more ahead).
   *  - `slope`      — terrain gradient magnitude (rise/run); steep/expert lines pull back AND lift,
   *                   but only once actually skiing (gated on motion so a parked/slow snowman on the
   *                   steep spawn keeps the neutral framing).
   *  - `turnRate`   — |travel-heading change| per frame; hard carves widen the view to keep the turn exit visible.
   *  - `aspect`     — camera aspect; tall/portrait screens pull back for vertical context.
   *  - `isInAir`    — a jump pulls back AND lifts so the landing zone stays framed.
   *  - `avalancheDistance` — nearer boulders widen the shot so the slide is visible.
   */
  autoFrameTargets(
    speed: number, slope: number, turnRate: number, aspect: number,
    isInAir: boolean, avalancheDistance: number, terrainRelief = 0, obstaclePressure = 0,
  ): { zoom: number; pitch: number } {
    const speedFactor = clampNum(speed / this.speedThreshold, 0, 1);
    // Fade slope framing in with motion so a parked/slow snowman on the steep spawn keeps
    // the neutral framing (the base speed term still handles the "you're moving" pull-back).
    const motionFactor = clampNum(speed / AUTO_MOTION_REF, 0, 1);
    const slopeFactor = clampNum(slope / AUTO_SLOPE_REF, 0, 1) * motionFactor;
    const turnFactor = clampNum(turnRate / AUTO_TURN_REF, 0, 1);
    const portraitFactor = aspect < 1 ? clampNum(1 - aspect, 0, 1) : 0;
    const dangerFactor = clampNum(1 - avalancheDistance / AUTO_DANGER_REF, 0, 1);

    const zoom = clampNum(
      1
        + speedFactor * AUTO_SPEED_ZOOM
        + slopeFactor * AUTO_SLOPE_ZOOM
        + (isInAir ? AUTO_AIR_ZOOM : 0)
        + portraitFactor * AUTO_PORTRAIT_ZOOM
        + dangerFactor * AUTO_DANGER_ZOOM
        + turnFactor * AUTO_TURN_ZOOM_OUT
        + clampNum(terrainRelief, 0, 1) * 0.2
        + clampNum(obstaclePressure, 0, 1) * 0.15,
      AUTO_MIN_AUTOZOOM, AUTO_MAX_AUTOZOOM,
    );
    const pitch = clampNum(
      slopeFactor * AUTO_SLOPE_PITCH + (isInAir ? AUTO_AIR_PITCH : 0)
        + clampNum(terrainRelief, 0, 1) * 0.18
        + clampNum(obstaclePressure, 0, 1) * 0.15,
      0, AUTO_MAX_AUTOPITCH,
    );
    return { zoom, pitch };
  }

  // Ease the orbit back behind the direction of travel and the TRANSIENT autoZoom/autoPitch
  // toward the situational target above, so the camera dynamically re-frames the action when
  // the player isn't actively steering the view. Writes only the transients (`autoZoom`,
  // `autoPitch`), never the persisted manual `zoom`/`orbitPitch`, so a run can't leak framing
  // into the next run's spawn or into Follow/Orbit (codex review, PR #306). Called once per
  // third-person frame while Auto is on and no recent manual nudge is holding. `slope`,
  // `turnRate` and `aspect` are derived by `update()`; `ctx` carries the loop-only signals.
  applyAutoFrame(currentSpeed: number, slope = 0, turnRate = 0, aspect = 1, ctx: AutoFrameContext = {}, dtFrames = cameraFrameUnits(ctx), terrainRelief = 0, obstaclePressure = 0): void {
    const ease = dtFrames === 1 ? AUTO_FRAME_EASE : easeFor(AUTO_FRAME_EASE, dtFrames);
    this.orbitYaw += (0 - this.orbitYaw) * ease;
    this.orbitPitch += (0 - this.orbitPitch) * ease;
    const slideDistance = ctx.avalancheDistance === undefined ? Infinity : ctx.avalancheDistance;
    let { zoom, pitch } = this.autoFrameTargets(
      currentSpeed, slope, turnRate, aspect,
      ctx.isInAir === true, slideDistance, terrainRelief, obstaclePressure,
    );
    // Avalanche chase: the classic pull-back seats the camera INSIDE the powder (the
    // follow distance exceeds the gap to the slide). Blend it out and lift overhead
    // instead, so the camera rides above the cloud. See camera-avalanche.ts.
    const chase = avalancheChaseWeight(slideDistance);
    if (chase > 0) {
      const calm = this.autoFrameTargets(
        currentSpeed, slope, turnRate, aspect, ctx.isInAir === true, Infinity, terrainRelief, obstaclePressure,
      );
      ({ zoom, pitch } = chaseFrameTargets({ zoom, pitch }, calm, chase));
      pitch = Math.min(pitch, CHASE_MAX_AUTOPITCH);
    }
    this.autoZoom += (zoom - this.autoZoom) * ease;
    this.autoPitch += (pitch - this.autoPitch) * ease;
  }

  /**
   * Pure cinematic-framing profile for the `cameraman`/`drone` modes (issue #315). Given the
   * deterministic frame clock and the cosmetic-only slope/speed/air signals, returns the
   * angle offset (radians, added to the player yaw), the camera pitch, and the follow-distance
   * multiplier the mode should sit at this frame. No side effects and no `this` state mutated,
   * so it unit-tests directly.
   *
   *  - Drone circles slowly overhead; cameraman trails off to one side with a handheld weave.
   *  - Steep/expert terrain and airtime add pull-back AND overhead lift for BOTH modes so the
   *    drop below the rider and the landing zone stay in shot — the tracking issue's emphasis.
   *  - The slope/air pull-back is gated on real downhill motion, so a parked snowman on the
   *    steep spawn keeps a neutral cinematic pose (mirrors Auto's spawn-neutrality).
   */
  cinematicTargets(
    mode: CameraMode, phase: number, slope: number, speed: number, isInAir: boolean,
  ): { angle: number; pitch: number; distMult: number } {
    const motionFactor = clampNum(speed / CINE_MOTION_REF, 0, 1);
    const slopeFactor = clampNum(slope / CINE_SLOPE_REF, 0, 1) * motionFactor;
    const airFactor = isInAir ? motionFactor : 0;
    if (mode === 'drone') {
      const angle = phase * DRONE_ORBIT_SPEED; // slow continuous circle around the rider
      const pitch = clampNum(
        DRONE_BASE_PITCH + slopeFactor * DRONE_SLOPE_PITCH + airFactor * DRONE_AIR_PITCH,
        this.minPitch, this.maxPitch,
      );
      const distMult = DRONE_BASE_DIST + slopeFactor * DRONE_SLOPE_DIST + airFactor * DRONE_AIR_DIST;
      return { angle, pitch, distMult };
    }
    // cameraman: fixed side trail + a gentle handheld weave.
    const weave = Math.sin(phase * CAMERAMAN_WEAVE_SPEED) * CAMERAMAN_WEAVE_AMOUNT;
    const angle = CAMERAMAN_SIDE + weave;
    const pitch = clampNum(
      CAMERAMAN_BASE_PITCH + slopeFactor * CAMERAMAN_SLOPE_PITCH + airFactor * CAMERAMAN_AIR_PITCH,
      this.minPitch, this.maxPitch,
    );
    const distMult = CAMERAMAN_BASE_DIST + slopeFactor * CAMERAMAN_SLOPE_DIST + airFactor * CAMERAMAN_AIR_DIST;
    return { angle, pitch, distMult };
  }

  /**
   * Cinematic follow offset from the player for the `cameraman`/`drone` modes (issue #315).
   * Mirrors `followOffset()`'s math (same `8 + d·sin(pitch)` base height) so the terrain-floor
   * clamp and look-ahead in `update()` behave identically; only the angle/pitch/distance come
   * from `cinematicTargets()` instead of the manual orbit/zoom state (which is inert here).
   */
  cinematicOffset(
    mode: CameraMode, distance: number, yaw: number, phase: number,
    slope: number, speed: number, isInAir: boolean,
  ): THREE.Vector3 {
    const { angle, pitch, distMult } = this.cinematicTargets(mode, phase, slope, speed, isInAir);
    const d = distance * distMult;
    const a = yaw + angle;
    const horiz = d * Math.cos(pitch);
    const height = 8 + d * Math.sin(pitch);
    return new THREE.Vector3(Math.sin(a) * horiz, height, Math.cos(a) * horiz);
  }

  /**
   * The entry/snap offset shared by `initialize()` and `update()`'s first-frame branch. For
   * the cinematic modes this seats the camera DIRECTLY at the cinematic pose on entry, so
   * switching to Cam/Drone (via `V` or a tray chip) frames the advertised low-side / aerial
   * view immediately instead of rendering one frame at the classic Follow pose and then easing
   * from it — which read as a visible snap/lag (codex review, PR #319). Auto and
   * Follow use the live velocity from reset or mode entry. The model yaw faces
   * FORWARD, so use its opposite when there is no reliable motion signal.
   *
   * For CAMERAMAN the entry offset is built with the SAME decomposition the steady-state
   * path-follow uses on its first frame — side + up, with NO trailing-behind term — instead of
   * `cinematicOffset`'s single behind/side vector. On the first steady frame the freshly-seeded
   * path sample sits at the rider, so the sampled trail point IS the rider and the behind
   * component is zero, growing in only as the path fills. Seating the entry a full `horiz` behind
   * (or, before this, in front) made the position smoothing swing the camera around the rider on
   * the next frame — a visible snap (codex review, PR #356). The framing heading comes from
   * velocity when moving (yaw-flip immune) and falls back to the model yaw when stopped.
   */
  entryOffset(distance: number, yaw: number, playerPosition: THREE.Vector3, velocity?: PlanarVelocity, context: AutoFrameContext = {}): THREE.Vector3 {
    if (this.mode === 'auto' || this.mode === 'follow') {
      // Reuse this heading on the first render so it matches the intro handoff.
      this.chaseHeading ??= velocity && Math.hypot(velocity.x, velocity.z) > 1
        ? Math.atan2(-velocity.x, -velocity.z)
        : yaw - Math.PI;
      return this.followOffset(distance, this.chaseHeading + this.autoYaw);
    }
    if (this.mode === 'orbit') return this.followOffset(distance, yaw - Math.PI);
    const speed = velocity ? Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z) : 0;
    const grad = getTerrainGradientUncached(playerPosition.x, playerPosition.z);
    const slope = Math.sqrt(grad.x * grad.x + grad.z * grad.z);
    if (this.mode === 'cameraman') {
      const heading = (velocity && speed > CAMERAMAN_MIN_SPEED_FOR_HEADING)
        ? Math.atan2(velocity.x, velocity.z)
        : yaw;
      const { angle, pitch, distMult } = this.cinematicTargets('cameraman', this.frameCount, slope, speed, context.isInAir === true);
      const d = distance * distMult;
      const horiz = d * Math.cos(pitch);
      const height = 8 + d * Math.sin(pitch);
      const sideDistance = horiz * Math.sin(angle);
      // Right-hand perpendicular to the travel heading (forward = (sin h, cos h)); side + up only.
      return new THREE.Vector3(Math.cos(heading) * sideDistance, height, -Math.sin(heading) * sideDistance);
    }
    // Drone: unchanged orbit-style entry (its steady-state is also cinematicOffset, so no snap).
    return this.cinematicOffset(this.mode, distance, yaw, this.frameCount, slope, speed, context.isInAir === true);
  }

  // Reset, intro handoff and mode changes pass the actual velocity, including
  // the initial downhill push. Before a run the model may still be stationary.
  initialize(playerPosition: THREE.Vector3, playerRotation: THREE.Euler, velocity?: PlanarVelocity) {
    this.jumpView = 0;
    // Spawn framing is driven by the persisted manual `zoom` only; clear the transient
    // situational autoZoom/autoPitch (and the turn-rate memory) so a restart after a
    // steep/fast/airborne Auto run re-seats at the neutral view.
    this.autoZoom = 1;
    this.autoPitch = 0;
    this.skyTilt = 0;
    this.chaseHeading = null;
    this.autoYaw = 0;
    this.lastTravelHeading = null;
    this.dropLookBack();
    // A moving Auto/Follow entry starts at its live-speed follow distance. Keeping the
    // same value for the first update avoids a sudden correction through
    // the fast entry ease on the next frame. With no velocity, spawn stays neutral.
    const entrySpeed = velocity ? Math.hypot(velocity.x, velocity.z) : 0;
    this.entryDistance = (this.mode === 'auto' || this.mode === 'follow') && Number.isFinite(entrySpeed)
      ? this.baseDistance(entrySpeed)
      : this.minDistance;
    // Clear the cameraman path so a restart never trails a stale point from the prior run.
    this.resetCameramanPath();
    // Reset the frame clock up front so entryOffset() reads phase 0 for the cinematic
    // modes (matching update()'s first-frame snap); also reset at the end for parity.
    this.frameCount = 0;
    if (this.mode === "firstPerson") {
      this.frameHeadView(playerPosition, playerRotation.y, entrySpeed);
    } else {
      // Original third-person camera initialization
      // Auto/Follow start at the live-speed distance; other modes keep their original
      // minDistance entry. entryOffset() folds in the current orbit/zoom (neutral by default) for
      // auto/follow/orbit, and the cinematic pose directly for cameraman/drone so a mode
      // switch seats at the advertised framing rather than the Follow pose (codex, PR #319).
      const camOffset = this.entryOffset(this.entryDistance, playerRotation.y, playerPosition, velocity);

      // Place camera exactly where it should be in its final position
      const initialPos = new THREE.Vector3(playerPosition.x, playerPosition.y, playerPosition.z).add(camOffset);
      this.camera.position.copy(initialPos);
      this.smoothingVectors.lookAtPosition.set(playerPosition.x, playerPosition.y, playerPosition.z);
    }

    // Entry and reentry must obey the same terrain constraints as a regular frame.
    // Otherwise a retained orbit/zoom can render underground before the next clamp.
    seatCameraAboveTerrain(this.camera.position, this.smoothingVectors.lookAtPosition);
    this.camera.lookAt(this.smoothingVectors.lookAtPosition);
    this.smoothingVectors.targetPosition.copy(this.camera.position);
    this.smoothingVectors.lastPosition.copy(this.camera.position);
    
    // Reset frame counter
    this.frameCount = 0;
    this.isFirstFrame = true;
  }

  // Update camera position based on player position, rotation, and velocity.
  // `_getTerrainHeight` is accepted for call-site parity but unused: the camera
  // samples via the pure leaf APIs so render interpolation cannot populate a
  // gameplay cache with samples from between fixed physics steps.
  // `context` carries the loop's cosmetic-only situational signals (jump /
  // avalanche) for Auto framing; omitted (or `{}`) it falls back to speed-only Auto.
  update(playerPosition: THREE.Vector3, playerRotation: THREE.Euler, velocity: PlanarVelocity, _getTerrainHeight: TerrainHeightFn, context: AutoFrameContext = {}) {
    // A reference-frame clock, not a count of monitor refreshes. The same elapsed
    // seconds must produce the same drone orbit/weave and hold duration.
    const dtFrames = cameraFrameUnits(context);
    const previousFrame = this.frameCount;
    this.frameCount += dtFrames;
    // The look-back pose is laid over the finished frame, never fed back into the
    // smoothing below: put the smoothed seat back before this frame eases from it.
    if (this.lookBackApplied) {
      this.camera.position.copy(this.lookBackBase);
      this.lookBackApplied = false;
    }
    
    if (this.mode === "firstPerson") {
      this.updateFirstPerson(playerPosition, playerRotation, velocity, context, dtFrames);
      return;
    }
    
    // Third-person camera mode (original implementation)
    
    // Special handling for the first frame to ensure proper initialization
    if (this.isFirstFrame) {
      this.isFirstFrame = false;
      this.frameCount = 0;
      
      // Calculate the exact position where the camera should be based on the player's
      // rotation and the current framing: the orbit/zoom (neutral by default -> classic
      // offset) for auto/follow/orbit, or the cinematic pose directly for cameraman/drone so
      // the first rendered frame is already the advertised view, not the Follow pose then an
      // ease from it (codex review, PR #319).
      const camOffset = this.entryOffset(this.entryDistance, playerRotation.y, playerPosition, velocity, context);

      // Set camera directly to its final position
      const camPos = new THREE.Vector3().copy(playerPosition).add(camOffset);
      this.camera.position.copy(camPos);
      
      // Ensure all vectors are properly set to match this position
      this.smoothingVectors.lookAtPosition.copy(playerPosition);
      seatCameraAboveTerrain(this.camera.position, this.smoothingVectors.lookAtPosition);
      this.smoothingVectors.lastPosition.copy(this.camera.position);
      this.smoothingVectors.targetPosition.copy(this.camera.position);
      
      // Look at the player
      this.camera.lookAt(this.smoothingVectors.lookAtPosition);
      return;
    }
    
    // Calculate current speed for dynamic camera positioning
    const currentSpeed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z);

    // Travel-heading turn rate for the Auto situational profile: how hard the line is
    // curving this frame (tight carves widen the view toward the exit). Tracked every
    // third-person frame — including during a manual hold — so the delta is current when
    // Auto resumes. Only meaningful while actually moving; a near-stop clears the memory
    // so the first heading after it doesn't read as a huge jump.
    let turnRate = 0;
    if (currentSpeed > 1) {
      const heading = Math.atan2(velocity.x, velocity.z);
      if (this.lastTravelHeading !== null) {
        turnRate = Math.abs(wrapAngle(heading - this.lastTravelHeading)) / dtFrames;
      }
      this.lastTravelHeading = heading;
    } else {
      this.lastTravelHeading = null;
    }

    // Both chase modes stay behind travel through tricks and hold their heading
    // near a stop. Follow steers its target immediately (the camera position
    // itself is smoothed below). Auto additionally eases the angle and can choose
    // a clear shoulder view. Orbit remains attached to the rider's facing.
    const behindPose = playerRotation.y - Math.PI;
    if (this.mode === 'auto' || this.mode === 'follow') {
      const behind = currentSpeed > 1 ? Math.atan2(-velocity.x, -velocity.z) : (this.chaseHeading ?? behindPose);
      this.chaseHeading = this.mode === 'auto' && this.chaseHeading !== null
        ? this.chaseHeading + wrapAngle(behind - this.chaseHeading) * easeFor(0.07, dtFrames)
        : behind;
    }
    const chaseYaw = this.chaseHeading ?? behindPose;
    let terrainPreview: ReturnType<typeof previewAutoTerrain> | null = null;
    let viewChoice = { yaw: 0, pressure: 0 };
    // Avalanche chase (Auto only): ride above the powder on one shoulder while a slide
    // is close. The shoulder is chosen once and held until the slide is gone.
    const chase = this.mode === 'auto' ? avalancheChaseWeight(context.avalancheDistance ?? Infinity) : 0;
    const dynamicDistance = this.baseDistance(currentSpeed);
    if (this.mode === 'auto') {
      terrainPreview = previewAutoTerrain(playerPosition, velocity);
      const d = dynamicDistance * this.zoom * this.autoZoom;
      const pitch = clampNum(this.orbitPitch + this.autoPitch, this.minPitch, this.maxPitch);
      if (currentSpeed > 1 || context.isInAir) {
        viewChoice = chooseAutoView(playerPosition, chaseYaw,
          d * Math.cos(pitch), 8 + d * Math.sin(pitch), this.autoYaw,
          context.treePositions, context.rockPositions);
      }
    }

    // Per-mode view easing (runs once a recent manual nudge has expired):
    //  - auto:      recenter the orbit behind travel AND ease the situational zoom/pitch profile.
    //  - follow:    recenter the orbit behind travel, but leave the player's zoom alone.
    //  - orbit:     no easing — the player's yaw/pitch/zoom are held exactly as set.
    //  - cinematic: no orbit/zoom easing — cameraman/drone compute their own framing below.
    const cinematic = isCinematic(this.mode);
    const heldFrames = Math.min(this.manualHoldFrames, dtFrames);
    if (!cinematic) this.manualHoldFrames = Math.max(0, this.manualHoldFrames - heldFrames);
    const easingFrames = dtFrames - heldFrames;
    if (cinematic) {
      // Nothing to ease: the manual orbit/zoom state is inert; framing comes from cinematicOffset.
    } else if (easingFrames <= 1e-10) {
      // This whole render frame remains within the manual-view hold window.
    } else if (this.mode === 'auto') {
      // Terrain steepness under the player (gradient magnitude, rise/run ≈ tan θ) drives the
      // expert-terrain pull-back + overhead lift; the loop's context adds jump / avalanche.
      const grad = getTerrainGradientUncached(playerPosition.x, playerPosition.z);
      const slope = Math.max(Math.sqrt(grad.x * grad.x + grad.z * grad.z), terrainPreview?.slope ?? 0);
      this.applyAutoFrame(currentSpeed, slope, turnRate, this.camera.aspect, context, easingFrames,
        terrainPreview?.relief ?? 0, viewChoice.pressure);
      if (chase > 0) {
        if (this.chaseSideLock === 0) this.chaseSideLock = chaseSide(viewChoice.yaw, playerPosition.x);
      } else {
        this.chaseSideLock = 0;
      }
      const viewYaw = chase > 0 ? chaseShoulderYaw(viewChoice.yaw, this.chaseSideLock, chase) : viewChoice.yaw;
      this.autoYaw += (viewYaw - this.autoYaw) * easeFor(0.045, easingFrames);
    } else if (this.mode === 'follow') {
      const ease = easingFrames === 1 ? AUTO_FRAME_EASE : easeFor(AUTO_FRAME_EASE, easingFrames);
      this.orbitYaw += (0 - this.orbitYaw) * ease;
      this.orbitPitch += (0 - this.orbitPitch) * ease;
    }

    if (cinematic) {
      // Cinematic modes (issue #315): terrain steepness under the player drives the expert-terrain
      // pull-back + overhead lift, the loop's context adds the jump framing, and the camera's own
      // frameCount is the deterministic oscillation/circle clock.
      const grad = getTerrainGradientUncached(playerPosition.x, playerPosition.z);
      const slope = Math.sqrt(grad.x * grad.x + grad.z * grad.z);
      if (this.mode === 'cameraman') {
        // Cameraman follows the snowman's ACTUAL recorded path like a fellow skier with a camera
        // (issue #357). It samples a point a fixed distance BACK along the trail and sits just off
        // to one side of it. Crucially the side/trail basis comes from the path's distance-windowed
        // average direction (below), NOT the snowman's instantaneous playerRotation.y — so a sudden
        // terrain/pose yaw flip no longer whips the camera to the opposite lane around the rider
        // the way `yaw + angle` did. The per-mode pitch/side/distance profile is still the shared
        // cinematic one, so the "low, close, side-trailing, handheld weave" identity is kept.
        this.recordCameramanPath(playerPosition, velocity, playerRotation.y);
        const { angle, pitch, distMult } = this.cinematicTargets(
          'cameraman', this.frameCount, slope, currentSpeed, context.isInAir === true,
        );
        // dt-scale of this frame for the cameraman eases (codex review, PR #379): the camera
        // updates on the render frame, so a constant per-call factor would converge much faster
        // at 144 Hz than 30 Hz. Non-finite / non-positive / omitted → the 60 fps step.
        // Ease the situational distance/pitch profile (CAMERAMAN_PROFILE_EASE) instead of
        // applying it raw: a terrain-gradient or speed change now glides the framing the way
        // Auto's autoZoom/autoPitch do, rather than surging the target several units in a frame.
        // Seeded from the instantaneous profile on the first cameraman frame, so the entry pose
        // still matches the first steady frame exactly (PR #356's no-snap guarantee).
        const profileEase = easeFor(CAMERAMAN_PROFILE_EASE, dtFrames);
        const dTarget = dynamicDistance * distMult;
        this.cameramanDist = this.cameramanDist === null
          ? dTarget
          : this.cameramanDist + (dTarget - this.cameramanDist) * profileEase;
        this.cameramanPitch = this.cameramanPitch === null
          ? pitch
          : this.cameramanPitch + (pitch - this.cameramanPitch) * profileEase;
        const d = this.cameramanDist;
        const easedPitch = this.cameramanPitch;
        const horiz = d * Math.cos(easedPitch);
        const height = 8 + d * Math.sin(easedPitch); // vertical offset above the trail point (as followOffset)
        const trailDistance = horiz * Math.cos(angle);
        const sideDistance = horiz * Math.sin(angle);
        const trail = this.sampleCameramanTrail(trailDistance);
        // Framing heading = the AVERAGE direction of travel over the last CAMERAMAN_HEADING_WINDOW
        // units of recorded path (chord from the window-back trail point to the rider), eased.
        // The local tangent (trail.heading) swept the side basis through every ordinary S-turn,
        // swinging the camera around the rider on each carve; the windowed chord cancels quick
        // turns out, so the cameraman HOLDS ITS LANE while the rider turns and only comes around
        // when the new direction persists for ~a window of travel. A collapsed chord (hairpin
        // doubling back past the window point, or a near-stop) holds the current heading — the
        // stay-put behaviour a real cameraman has. Distance-based, so frame-rate independent.
        const windowBack = this.sampleCameramanTrail(CAMERAMAN_HEADING_WINDOW);
        const chordX = playerPosition.x - windowBack.x;
        const chordZ = playerPosition.z - windowBack.z;
        const desiredHeading = Math.hypot(chordX, chordZ) >= CAMERAMAN_HEADING_MIN_CHORD
          ? Math.atan2(chordX, chordZ)
          : (this.cameramanHeading ?? trail.heading);
        this.cameramanHeading = this.cameramanHeading === null
          ? desiredHeading
          : this.cameramanHeading + wrapAngle(desiredHeading - this.cameramanHeading) * easeFor(CAMERAMAN_HEADING_EASE, dtFrames);
        const h = this.cameramanHeading;
        // Right-hand perpendicular to the travel heading (forward = (sin h, cos h)).
        const rightX = Math.cos(h);
        const rightZ = -Math.sin(h);
        // Anchor the target height to the TRAIL point's elevation, not the player's. The trail
        // point is uphill of the rider on a descent (higher terrain); anchoring to the lower
        // playerPosition.y would seat the target at/below the terrain at trail.x/z, so the floor
        // clamp would drag the camera along the ground instead of holding the elevated low-side
        // pose (codex review, PR #356). trail.y is the rider's recorded elevation at that point.
        this.smoothingVectors.targetPosition.set(
          trail.x + rightX * sideDistance,
          trail.y + height,
          trail.z + rightZ * sideDistance,
        );
      } else {
        // Drone: still a slow overhead circle around the rider (unchanged).
        const camOffset = this.cinematicOffset(
          this.mode, dynamicDistance, playerRotation.y, this.frameCount,
          slope, currentSpeed, context.isInAir === true,
        );
        this.smoothingVectors.targetPosition.copy(playerPosition).add(camOffset);
      }
    } else {
      const yaw = this.mode === 'orbit' ? behindPose : chaseYaw + this.autoYaw;
      const camOffset = this.followOffset(dynamicDistance, yaw);
      this.smoothingVectors.targetPosition.copy(playerPosition).add(camOffset);
    }
    
    // For the first 2 frames, use a higher smoothing factor to quickly snap to position if needed
    const snapFrames = Math.min(dtFrames, Math.max(0, 2 - previousFrame));
    const regularFrames = dtFrames - snapFrames;
    // Split a frame crossing the two-reference-frame entry window, so a 144 Hz
    // sample cannot shorten the initial correction compared with a 30 Hz sample.
    const effectiveSmoothingFactor = dtFrames === 1
      ? (this.frameCount <= 2 ? 0.5 : this.smoothing)
      : 1 - Math.pow(0.5, snapFrames) * Math.pow(1 - this.smoothing, regularFrames);
    
    // Apply smoothing - interpolate current position toward target
    this.camera.position.lerp(this.smoothingVectors.targetPosition, effectiveSmoothingFactor);
    
    // Smooth the lookAt point, focusing slightly ahead of the player in the movement direction.
    // Build the DESIRED look target (player + a small speed-based look-ahead) into a dedicated
    // scratch vector, then ease the persisted `lookAtPosition` toward it. For every mode except
    // cameraman the ease is 1.0 — i.e. a straight copy, byte-identical to the old behaviour.
    // Cameraman eases the SUBJECT framing (CAMERAMAN_LOOK_EASE) so the view direction glides
    // instead of snapping the instant the recorded target moves (the old code claimed to smooth
    // the lookAt but copied playerPosition and looked at it immediately).
    const desiredLookAt = this.smoothingVectors.desiredLookAt.copy(playerPosition);
    const speedMagnitude = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z);
    if (speedMagnitude > 1) {
      const lookAheadFactor = this.mode === 'auto'
        ? Math.min(10, speedMagnitude * 0.38) : Math.min(5, speedMagnitude * 0.3);
      desiredLookAt.x += (velocity.x / speedMagnitude) * lookAheadFactor;
      desiredLookAt.z += (velocity.z / speedMagnitude) * lookAheadFactor;
    }
    if (this.mode === 'auto' && (currentSpeed > 1 || context.isInAir)) {
      // Keep the body in frame while revealing the near landing/drop. The preview
      // is deliberately blended and vertically bounded, so a cliff cannot pull
      // the look target far below the skier or make the view lurch at a crest.
      const terrainY = terrainPreview?.lookHeight ?? playerPosition.y;
      desiredLookAt.y += 3 + clampNum((terrainY - playerPosition.y) * 0.18, -4, 3);
    }
    // Cameraman's look-at ease is dt-scaled like its other eases (codex review, PR #379);
    // every other mode keeps the exact 1.0 copy, so this stays byte-identical outside cameraman.
    let lookEase = 1.0;
    if (this.mode === 'cameraman') {
      lookEase = easeFor(CAMERAMAN_LOOK_EASE, dtFrames);
    } else if (this.mode === 'auto') {
      lookEase = easeFor(0.16, dtFrames);
    }
    this.smoothingVectors.lookAtPosition.lerp(desiredLookAt, lookEase);
    // Run after BOTH position and look-target smoothing: checking the intended
    // unsmoothed ray does not protect the ray that is actually rendered.
    seatCameraAboveTerrain(this.camera.position, this.smoothingVectors.lookAtPosition);
    if (this.mode === 'auto') {
      // A clear look-ahead ray alone does not guarantee the rider is visible over
      // an intervening ridge. Protect the body sightline independently as well.
      seatCameraAboveTerrain(this.camera.position, {
        x: playerPosition.x, y: playerPosition.y + 4, z: playerPosition.z,
      });
    }
    this.camera.lookAt(this.smoothingVectors.lookAtPosition);
    // Give the skyline room on gentle runs. Yield to the overhead framing
    // for a steep drop, a landing, a nearby slide or a manual camera nudge.
    // Check the final sightline too, since terrain clearance can lift the seat.
    if (this.mode === 'auto' && context.auroraStrength) {
      const look = this.smoothingVectors.lookAtPosition;
      const seat = this.camera.position;
      const down = (seat.y - look.y) / Math.max(1, seat.distanceTo(look));
      const steep = Math.max(
        THREE.MathUtils.smoothstep(this.autoPitch, 0.18, AUTO_SLOPE_PITCH),
        THREE.MathUtils.smoothstep(down, 0.53, 0.64), // roughly 32° to 40° down
      );
      const focus = context.isInAir || (context.avalancheDistance ?? Infinity) < AUTO_DANGER_REF || heldFrames > 0;
      let limit = AUTO_SKY_TILT;
      if (context.lowerPadTop !== undefined) {
        // A local X rotation adds exactly this angle to the rider's vertical
        // angle in camera space. Leave 2% of the frame above Jump or Brake.
        this.camera.updateMatrixWorld();
        const feet = this.cameraSpaceFeet.copy(playerPosition).applyMatrix4(this.camera.matrixWorldInverse);
        const padAngle = Math.atan((2 * (context.lowerPadTop - 0.02) - 1) / this.camera.projectionMatrix.elements[5]);
        limit = clampNum(padAngle - Math.atan2(-feet.y, -feet.z), 0, AUTO_SKY_TILT);
      }
      const target = focus ? 0 : limit * context.auroraStrength * (1 - steep);
      this.skyTilt += (target - this.skyTilt) * easeFor(target < this.skyTilt ? 0.10 : 0.07, dtFrames);
      // Honour a new pad position immediately when a phone rotates or resizes.
      this.skyTilt = Math.min(this.skyTilt, limit);
      this.camera.rotateX(this.skyTilt);
    } else {
      this.skyTilt = 0;
    }
    
    // Save current position for next frame
    this.smoothingVectors.lastPosition.copy(this.camera.position);

    this.applyLookBack(playerPosition, playerRotation, velocity, context, dtFrames / 60, currentSpeed);
  }

  /**
   * Lay the look-back / release-glance view over the finished frame. Runs last, on
   * the already-smoothed seat, and only swaps the camera's rendered pose: the seat it
   * replaces is restored at the top of the next update, so the follow smoothing never
   * eases from a look-back position and letting go returns exactly where the normal
   * camera would have been. Deterministic (a rate times render seconds, no clock).
   */
  private applyLookBack(
    playerPosition: THREE.Vector3, playerRotation: THREE.Euler, velocity: PlanarVelocity,
    context: AutoFrameContext, dtSeconds: number, speed: number,
  ): void {
    const manual = this.lookBackHeld && usesOrbitControls(this.mode);
    let glancing = false;
    if (this.glance || this.glancePending > 0) {
      // Any reason the player needs the normal view right now.
      const blocked = this.mode !== 'auto' || manual || context.steerInput === true ||
        context.isInAir === true || this.manualHoldFrames > 0 || !(speed > 1);
      const eta = blocked ? 0 : laneObstacleEta(
        playerPosition.x, playerPosition.z, velocity.x, velocity.z, context.treePositions, context.rockPositions);
      if (this.glance) {
        this.glance.elapsed += dtSeconds;
        if (blocked || eta < GLANCE_ABORT_ETA) {
          this.glance = null;
          this.lookBackOutSeconds = GLANCE_CANCEL_OUT;
        } else if (this.glance.elapsed >= glanceDuration(this.glance.plan)) {
          this.glance = null;
        } else {
          glancing = glanceLooking(this.glance.elapsed, this.glance.plan);
        }
      } else {
        this.glancePending = Math.max(0, this.glancePending - dtSeconds);
        const plan = blocked ? 'skip' : planGlance(eta);
        if (plan !== 'skip') {
          this.glance = { elapsed: 0, plan };
          this.glancePending = 0;
          this.lookBackOutSeconds = GLANCE_OUT;
          glancing = true;
        }
      }
    }
    if (manual) this.lookBackOutSeconds = this.lookBackInstant ? 0 : LOOKBACK_OUT;
    const inSeconds = manual ? (this.lookBackInstant ? 0 : LOOKBACK_IN) : GLANCE_IN;
    this.lookBackWeight = stepLookBackWeight(
      this.lookBackWeight, manual || glancing ? 1 : 0, dtSeconds, inSeconds, this.lookBackOutSeconds);
    if (!(this.lookBackWeight > 0)) {
      this.lookBackShoulder = 0;
      return;
    }

    // Ahead of TRAVEL (the eased chase heading), not the model yaw: a trick spin or a
    // pose flip must not whip the reverse angle around the rider.
    const aheadYaw = (this.chaseHeading ?? (playerRotation.y - Math.PI)) + Math.PI;
    // One shoulder per look back, chosen as it starts (as the chase holds its side).
    if (this.lookBackShoulder === 0) {
      this.lookBackShoulder = lookBackSide(playerPosition, this.camera.position, aheadYaw);
    }
    const pose = lookBackPose(this.lookBackWeight, playerPosition, this.camera.position,
      this.smoothingVectors.lookAtPosition, aheadYaw, this.lookBackScratch, this.lookBackShoulder);
    this.lookBackBase.copy(this.camera.position);
    this.lookBackApplied = true;
    this.camera.position.set(pose.x, pose.y, pose.z);
    this.lookBackLook.set(pose.lookX, pose.lookY, pose.lookZ);
    seatCameraAboveTerrain(this.camera.position, this.lookBackLook);
    this.camera.lookAt(this.lookBackLook);
    // The skyline tilt belongs to the forward view: fade it out with the sweep.
    if (this.skyTilt !== 0) this.camera.rotateX(this.skyTilt * (1 - this.lookBackWeight));
  }
  
  // Look over the crown instead of through it. A camera 2.5 units aft
  // put the top hat across the centre of the course during a turn or jump.
  // Use the binding centreline, independent of cosmetic head tilt and bounce.
  private frameHeadView(player: THREE.Vector3, yaw: number, speed: number): void {
    const height = 11.85;
    // Preserve the old horizontal sightline length and four-unit drop.
    const ahead = THREE.MathUtils.clamp(Number.isFinite(speed) ? 2.5 + speed * 0.5 : 8.5, 8.5, 12.5);
    this.camera.position.set(player.x, player.y + height, player.z);
    this.smoothingVectors.lookAtPosition.set(
      player.x + Math.sin(yaw) * ahead, player.y + height - 4, player.z + Math.cos(yaw) * ahead
    );
  }

  updateFirstPerson(playerPosition: THREE.Vector3, playerRotation: THREE.Euler, velocity: PlanarVelocity,
    context: AutoFrameContext = {}, dtFrames = cameraFrameUnits(context)) {
    const yaw = playerRotation.y;
    const speed = Math.hypot(velocity.x, velocity.z);
    this.frameHeadView(playerPosition, yaw, speed);
    const jumping = context.isInAir || approachingKicker(playerPosition, velocity, speed);
    if (jumping || this.jumpView > 0) {
      const rate = jumping ? 1 / JUMP_PULLBACK_SECONDS : -1 / JUMP_RETURN_SECONDS;
      this.jumpView = prefersReducedMotion() ? 0 : clampNum(this.jumpView + rate * dtFrames / 60, 0, 1);
      // Ease both ends, including a gentle start for short hops. Rise above
      // the hat and move to one shoulder so it doesn't hide the landing.
      // The loop already removes trick spins from yaw. Leave speed FOV alone.
      const t = THREE.MathUtils.smoothstep(this.jumpView, 0, 1);
      const fx = Math.sin(yaw), fz = Math.cos(yaw);
      const side = 5.5 * Math.min(1, this.camera.aspect);
      this.camera.position.x += (side * fz - 11.5 * fx) * t;
      this.camera.position.y += 10 * t;
      this.camera.position.z -= (side * fx + 11.5 * fz) * t;
      // On touch screens the Jump and Brake pads occupy the lower centre.
      // Aim at the rider's middle there so the controls stay below the skis.
      const target = this.smoothingVectors.desiredLookAt;
      if (context.lowerPadTop !== undefined) {
        target.set(playerPosition.x, playerPosition.y + 4, playerPosition.z);
      } else {
        target.set(playerPosition.x + fx * 8.5, playerPosition.y + 5.6, playerPosition.z + fz * 8.5);
      }
      this.smoothingVectors.lookAtPosition.lerp(target, t);
    }
    seatCameraAboveTerrain(this.camera.position, this.smoothingVectors.lookAtPosition);
    this.camera.lookAt(this.smoothingVectors.lookAtPosition);
    this.smoothingVectors.lastPosition.copy(this.camera.position);
  }

  // Standalone callers default to the window. The game supplies its visible surface.
  handleResize(width = window.innerWidth, height = window.innerHeight) {
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  // Get camera for rendering
  getCamera(): THREE.PerspectiveCamera {
    return this.camera;
  }
}

// Camera is imported directly by snowglider.js (issue #84).
