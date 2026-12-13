// Snowman physics kernel: reset + per-frame movement integration.
import * as THREE from 'three';
import { getSnowmanUserData, type SnowmanUserData } from './user-data.js';
import { crossedKickerLip } from '../mountains/terrain.js';
import {
  AIR_DRAG, airTravel, KICKER_MIN_FORWARD, KICKER_MIN_RISE, FLIP_LAND_TOL_DEG, WIPEOUT_FLIP_RESIDUAL_DEG
} from './flight.js';
import { resetGroundPose } from './pose.js';

import { BLUE_PHYSICS_TUNING, type SnowmanPhysicsTuning } from '../difficulty.js';
import { gameplayRandom, isHeadingTrial } from '../run-context.js';
import type {
  CameraManagerLike,
  LandingQuality,
  PlanarVelocity,
  PlayerPos,
  SkiTechnique,
  SnowmanControls,
  TerrainHeightFn,
  TerrainVecFn,
  UpdateResult
} from './index.js';

// A straight grounded tuck is the low-drag stance advertised by the controls.
// Keep 75% of coast drag so speed still converges; steering, braking, releasing
// Up, and airborne motion immediately use their existing drag models.
export const TUCK_DRAG_FACTOR = 0.75;

export { AIR_DRAG, KICKER_MIN_FORWARD, KICKER_MIN_RISE, FLIP_LAND_TOL_DEG, WIPEOUT_FLIP_RESIDUAL_DEG };
const AIR_TURN_LIMIT = 0.45; // rad/s, trim the line without powered sideways flight
const TRAVERSE_LIMIT = 1.2; // radians either side of downhill
const MANUAL_POP_LIMIT = 14.5; // relative to the slope, enough to clear the 5u tree plane

// --- Manual-jump landing grade (meaningful jumps #47, §3.2/§3.3) -------------
// Tunables, mirrored in PHYSICS.md §10. A *manual* jump's landing is graded by
// `alignment`, the cosine between the horizontal heading and the fall line at
// touchdown (1 = skis pointing straight down the line). Everything here is gated
// behind playerJump provenance, so auto-jump / hop / coasting paths never see it.
// Exported so the plausibility-floor harness (tests/verification/plausibility_floor_harness.js)
// derives the jump-boost bounds it measures against from this single source instead of
// copying the literals — exporting is otherwise inert (no behaviour change).
export const LANDING_CLEAN_ALIGN = 0.85;   // alignment above this = CLEAN (boost)
const LANDING_OK_ALIGN = 0.55;      // CLEAN..this = OK (neutral); below = SKETCHY (scrub)
export const JUMP_BOOST_PER_SEC = 0.04;    // CLEAN forward impulse fraction per second aloft...
export const JUMP_BOOST_CAP = 0.06;        // ...hard-capped so jump-spam can't trivialise the course
const AIR_SCORE_PER_SEC = 100;      // air-score points per second aloft
const AIR_SCORE_CLEAN_BONUS = 50;   // extra points for sticking a CLEAN landing

// --- Impact-consistent landing grade (workstream C / JP-4; MEANINGFUL_JUMPS §8.3) --
// Real landing harshness is the velocity component INTO the landing surface, not
// just how the skis are aimed: touching down on a downslope transition is soft
// (the surface falls away with you) while flatting out from big air is harsh, even
// perfectly aligned. The normal closing speed max(0, −v³ · n) drives absorption
// for every touchdown. The grade and its thresholds apply only to a manual pop
// or a freestyle kicker, as before.
export const LAND_SOFT_NORMAL = 24;    // m/s into the surface; CLEAN additionally requires < this
export const LAND_HARSH_NORMAL = 30;   // above this the landing is forced SKETCHY (deeper scrub)
export const LAND_WIPEOUT_NORMAL = 34; // above this (tuning.wipeouts only) the landing is a crash
const HARSH_SCRUB_FACTOR = 1.5;        // a harsh (forced-SKETCHY) landing scrubs 1.5× the base impact

// --- Lip-consistent launch (jump-system completion JP-6, `tuning.lipLaunch`) --
// When a tier sets `lipLaunch` (Expert), a natural terrain auto-jump's takeoff velocity
// derives from the LIP GEOMETRY the player actually rode off instead of the legacy
// `6 + 0.3·speed` constant: sample the terrain slope along the travel direction just
// behind and just ahead of the lip, take the convexity Δslope = max(0, slopeBehind −
// slopeAhead), and launch at v_y = clamp(speed·Δslope·LIP_K, LIP_MIN, LIP_MAX) —
// stronger changes in slope at higher speed give bigger arcs. Designed kickers
// use their own crest pitch with the same limits. Blue/Bunny/Black keep their
// existing auto-jump constants. Exported for
// the harness's lipLaunch gate check; mirrored in PHYSICS.md §4.3/§10.
export const LIP_SAMPLE_DIST = 2.0; // u along travel the behind/ahead slopes sample over
export const LIP_K = 1.0;           // v_y per (speed × slope-change)
export const LIP_MIN = 4;           // m/s floor — a barely-convex lip still pops a little
export const LIP_MAX = 16;          // m/s ceiling — no super-launches off cliff edges

// Latch each approach button independently. Changing direction can start
// a trick immediately, even if the old button has yet to be released.
const LEFT = 1, RIGHT = 2, UP = 4, DOWN = 8;

function directionButtons(controls: SnowmanControls): number {
  return (controls.left ? LEFT : 0) | (controls.right ? RIGHT : 0)
    | (controls.up ? UP : 0) | (controls.down ? DOWN : 0);
}

/** Passive air supports Expert tricks, but never earns deliberate dodge/clear rewards. */
function beginTerrainJump(ud: SnowmanUserData, freestyle: boolean, controls: SnowmanControls): void {
  ud.playerJump = false;
  ud.freestyleAir = freestyle;
  if (freestyle) {
    ud.heldAtTakeoff = directionButtons(controls);
    ud.trickSpin = 0;
    ud.trickFlip = 0;
    ud.trickGrabTime = 0;
    // No Jump press at a passive takeoff. The first midair press can grab.
    ud.trickGrabArmed = true;
    ud.trickGrabbing = false;
    ud.clearsThisAir = 0;
    ud.clearedObstacles = {};
  }
}

// --- Scored obstacle clears (jump-system completion JP-2, #245 items 1) ------
// A *manual* jump that sails over a tree/rock the run would otherwise have hit
// banks CLEAR_SCORE per obstacle, capped per air phase so a single huge jump over
// dense forest can't print unbounded points. Provenance-gated on playerJump (an
// auto-jump/hop clear banks nothing), deduped per obstacle (one pass over a tree
// spans many overlap frames = ONE clear). Detection lives in collision.ts
// (ObstacleClear); the policy — provenance, dedup, cap, banking — is applied in
// index.ts updateSnowman. Exported for the harness/tests; mirrored in PHYSICS.md §10.
export const CLEAR_SCORE = 75;      // air-score points banked per cleared obstacle
export const CLEAR_MAX_PER_AIR = 3; // max scored clears in one air phase

// --- Freestyle tricks (#32, Expert tier only) --------------------------------
// The in-air trick vocabulary for ANY jump on a tier whose ski tuning sets
// `freestyleTricks` (the ◆◆ Expert tier): steering Left/Right spins (yaw), Up/Down
// flips (front/back somersault), and re-pressing Jump mid-air holds a grab. All of
// it is double-gated — the `freestyleAir` flag AND tuning.freestyleTricks. `freestyleAir`
// is set at a deliberate manual pop AND at an Expert terrain kicker (auto-jump), so a
// sculpted kicker is a full freestyle air phase (the air touch users actually reach) —
// but, unlike `playerJump`, it does NOT mark the phase dodge-worthy, so a passive kicker
// never triggers the deliberate-jump-only avalanche-dodge / obstacle-clear rewards
// (Codex review on #333). Every other tier, its kickers, and every hop / coasting air
// phase stay byte-identical to today (the §5 no-input invariant), because freestyleAir is
// only set on a kicker when the tier sets freestyleTricks. Tricks never touch pos/velocity in the air
// (the existing airControl nudge is unchanged; the rotation itself is cosmetic and
// applied in pose.ts from the userData accumulators). Their one physics consequence
// is at touchdown: landing mid-rotation (under-rotated) spoils the landing — forced
// SKETCHY, today's scrub — no matter how well the skis are aimed, which is the
// freestyle risk/reward. Constants are exported for the headless trick tests.
export const SPIN_RATE_DEG = 360;        // deg/s of yaw while steering in the air
export const FLIP_RATE_DEG = 300;        // deg/s of pitch while holding Up/Down
export const SPIN_SCORE_PER_180 = 40;    // air-score points per completed half spin
export const FLIP_SCORE_PER_360 = 120;   // air-score points per completed somersault
export const GRAB_SCORE_PER_SEC = 60;    // air-score points per second of held grab
export const GRAB_MIN_HOLD = 0.25;       // s a grab must be held before it counts
export const SPIN_LAND_TOL_DEG = 60;     // residual yaw to the nearest 180° that still rides away
const TRICK_UNDER_ROTATED_FACTOR = 0.5;  // an under-rotated trick pays half score

/** The settled outcome of one air phase's tricks, computed at touchdown. */
export interface TrickGrade {
  /** Toast label, e.g. "360", "BACKFLIP + GRAB", "540 + DOUBLE FRONTFLIP"; null when
   *  no trick component completed (a plain jump keeps its plain toast). */
  name: string | null;
  /** Trick points added to this landing's airScoreDelta (already halved if under-rotated). */
  score: number;
  /** Landed mid-rotation: the landing is spoiled (forced SKETCHY) regardless of aim. */
  underRotated: boolean;
}

/** Residual angle (deg) from `deg` to the nearest multiple of `period`. */
function residualToNearest(deg: number, period: number): number {
  const a = Math.abs(deg) % period;
  return Math.min(a, period - a);
}

/**
 * Grade one air phase's accumulated tricks. Pure — exported so the freestyle tests
 * pin the naming/scoring/under-rotation table without stepping the kernel. A spin is
 * credited per completed 180° (landing switch is a trick); a flip only per completed
 * 360° (anything else is not feet-down); a grab needs GRAB_MIN_HOLD of held Jump.
 * Credit counts increments actually reached (within the landing tolerance — a 350°
 * spin credits the 360) but never rounds a half-finished rotation up: landing
 * sideways at 90° credits nothing AND flags under-rotated.
 */
export function gradeFreestyleTrick(spinDeg: number, flipDeg: number, grabTime: number): TrickGrade {
  const spinHalves = Math.floor((Math.abs(spinDeg) + SPIN_LAND_TOL_DEG) / 180);
  const flips = Math.floor((Math.abs(flipDeg) + FLIP_LAND_TOL_DEG) / 360);
  const underRotated = residualToNearest(spinDeg, 180) > SPIN_LAND_TOL_DEG
    || residualToNearest(flipDeg, 360) > FLIP_LAND_TOL_DEG;
  const grabbed = grabTime >= GRAB_MIN_HOLD;

  const parts: string[] = [];
  if (spinHalves >= 1) parts.push(String(spinHalves * 180));
  if (flips >= 1) {
    const flipName = flipDeg > 0 ? 'FRONTFLIP' : 'BACKFLIP';
    parts.push(flips === 1 ? flipName : flips === 2 ? `DOUBLE ${flipName}` : `${flips}x ${flipName}`);
  }
  if (grabbed) parts.push('GRAB');

  let score = spinHalves * SPIN_SCORE_PER_180
    + flips * FLIP_SCORE_PER_360
    + (grabbed ? grabTime * GRAB_SCORE_PER_SEC : 0);
  if (underRotated) score *= TRICK_UNDER_ROTATED_FACTOR;

  return { name: parts.length ? parts.join(' + ') : null, score: Math.round(score), underRotated };
}

export interface SnowmanPhysicsStepOutput {
  terrainHeightAtPosition: number;
  result: UpdateResult;
}

// Reset the snowman to initial position
export function resetSnowman(
  snowman: THREE.Object3D,
  pos: PlayerPos,
  velocity: PlanarVelocity,
  getTerrainHeight: TerrainHeightFn,
  cameraManager: CameraManagerLike
): number {
  const userData = getSnowmanUserData(snowman);
  // Start higher up the mountain (z=-20 instead of -40 for a longer run)
  // With extended terrain, we can start even higher up at z=-15
  pos.x = 0;
  pos.z = -15;
  pos.y = getTerrainHeight(0, -15);
  
  // Smoother initial velocity - reduce the starting velocity to avoid the initial jolt
  velocity.x = 0;
  velocity.z = -3.0;
  
  // Reset user data for smooth motion if it exists
  if (userData) {
    userData.targetRotationY = Math.PI; // Default facing downhill
    userData.currentRotX = 0;
    userData.currentRotZ = 0;
    // Clear edge-engagement state so a new run starts with no locked carve.
    userData.carveCharge = 0;
    userData.edgePressure = 0;
    if (userData.skiHeading !== undefined) userData.skiHeading = undefined;
    userData.lastSteerDir = 0;
    // Clear the snowplow wedge depth so a new run starts with no charged brake.
    userData.plowCharge = 0;
    // Clear jump provenance so a new run never inherits a stale "this air phase was
    // a deliberate jump" flag from the previous run (meaningful jumps #47, §3.1).
    // `freestyleAir` (the trick-input/graded-landing flag, which also covers an Expert
    // kicker) is cleared alongside so a fresh run never inherits a stale trick air phase.
    userData.playerJump = false;
    userData.freestyleAir = false;
    // Clear the freestyle trick slate (#32) so a new run never inherits a mid-air
    // rotation or an armed grab from the previous run. trickCameraYaw is the pose
    // layer's camera-heading correction for the spin (incl. its post-landing
    // ease-out), cleared with the rest so a fresh run's camera starts uncorrected.
    userData.heldAtTakeoff = 0;
    userData.trickSpin = 0;
    userData.trickFlip = 0;
    userData.trickGrabTime = 0;
    userData.trickGrabArmed = false;
    userData.trickGrabbing = false;
    userData.trickCameraYaw = 0;
    userData.trickSpinApplied = 0;
    // Pose-layer spin accumulators (rate + eased bank of the spin-lean flair): clear so
    // a restart taken mid-spin never spawns with a stale body bank (the pivot carries it).
    userData.trickSpinRate = 0;
    userData.spinLean = 0;
    // Clear the scored-obstacle-clear slate (JP-2) so a new run never inherits a
    // previous air phase's dedup set or count.
    userData.clearsThisAir = 0;
    userData.clearedObstacles = {};
    userData.technique = 'glide';
    // Reset the pose-owned transforms as well as their accumulators. Flex and
    // Expression reset only their own child parts; neither restores the ski roots,
    // crouch or flip pivot. Otherwise a restart briefly inherits the previous
    // wedge/edge/flip and eases back toward neutral during the new run.
    if (userData.leftSki) {
      userData.leftSki.position.x = userData.leftSkiBaseX ?? -1;
      userData.leftSki.rotation.y = 0;
      userData.leftSki.rotation.z = 0;
    }
    if (userData.rightSki) {
      userData.rightSki.position.x = userData.rightSkiBaseX ?? 1;
      userData.rightSki.rotation.y = 0;
      userData.rightSki.rotation.z = 0;
    }
    if (userData.flipPivot) {
      userData.flipPivot.rotation.x = 0;
      userData.flipPivot.rotation.z = 0;
    }
  }
  
  // Force all rotations to be explicit - avoid any chance of NaN or unexpected values
  snowman.position.set(pos.x, pos.y, pos.z);
  snowman.rotation.set(0, Math.PI, 0);
  if (snowman.scale) snowman.scale.y = 1;
  
  // Explicitly reset the rotation tracking for snowman tilt
  snowman.rotation.x = 0;
  snowman.rotation.z = 0;
  
  resetGroundPose(snowman, getTerrainHeight);
  cameraManager.initialize(snowman.position, snowman.rotation, velocity);
  
  return getTerrainHeight(0, -15); // Return the terrain height for lastTerrainHeight
}

/** Signed centripetal acceleration expressed as a fraction of a 40° bank.
 * Use the actual fixed-step change of heading, including terrain deflection.
 * Cross/dot keeps the sign through the +/-pi seam. At a stop the tangent is
 * undefined, and a change in speed alone (even on a traverse) carries no load. */
export function signedTurnLoad(vx: number, vz: number, next: PlanarVelocity, dt: number): number {
  const speed = Math.hypot(vx, vz);
  const endSpeed = Math.hypot(next.x, next.z);
  if (dt <= 0 || Math.min(speed, endSpeed) < 0.5) return 0;
  const angle = Math.atan2(vx * next.z - vz * next.x, vx * next.x + vz * next.z);
  const acceleration = (speed + endSpeed) * 0.5 * angle / dt;
  return THREE.MathUtils.clamp(Math.atan2(acceleration, 9.81) / 0.70, -1, 1);
}

export function stepSnowmanPhysics(
  snowman: THREE.Object3D,
  delta: number,
  pos: PlayerPos,
  velocity: PlanarVelocity,
  isInAir: boolean,
  verticalVelocity: number,
  lastTerrainHeight: number,
  airTime: number,
  jumpCooldown: number,
  controls: SnowmanControls,
  turnPhase: number,
  currentTurnDirection: number,
  turnChangeCooldown: number,
  turnAmplitude: number,
  getTerrainHeight: TerrainHeightFn,
  getTerrainGradient: TerrainVecFn,
  getDownhillDirection: TerrainVecFn,
  // Difficulty tuning: defaults to the shipped Blue constants so every existing
  // caller (and the physics-invariant harness, which passes no tuning) is
  // byte-for-byte unchanged. A tier passes its own `config.ski` to vary the feel.
  tuning: SnowmanPhysicsTuning = BLUE_PHYSICS_TUNING
): SnowmanPhysicsStepOutput {
  const userData = getSnowmanUserData(snowman);
  const previousX = velocity.x, previousZ = velocity.z;
  const wasAirborne = isInAir;
  // --- Frame-rate-independent drag (issue: "floor it forward and blow past the
  // obstacles") ----------------------------------------------------------------
  // The coasting/cruising drag below is a *per-frame* multiplier (velocity *= 1-k).
  // The driving forces (gravity, accelerate, turn) are all scaled by `delta`, so as
  // the frame time grows the forces keep up but a fixed per-frame drag does NOT —
  // it is applied fewer times per second. That made terminal speed scale inversely
  // with frame rate: ~8 m/s at 60 FPS but ~32 m/s at 10 FPS (the capped 0.1 s delta),
  // which on a slow/mobile device lets a player just hold Up and rocket straight
  // down the fall line, fast enough to slip between (and at the worst frame times
  // tunnel through) the trees without ever steering.
  //
  // Fix: treat each `1-k` as a 60 Hz per-frame factor and raise it to the number of
  // 60 Hz frames this delta represents, so the drag integrates to the same amount of
  // speed lost per *second* at any frame rate. `dragFactor(k)` is byte-identical at
  // the 60 Hz baseline — delta*60 == 1 exactly when delta === 1/60, and
  // Math.pow(x, 1) === x — so the physics-invariant harness (which steps at 1/60)
  // stays bit-for-bit unchanged; only off-60 Hz frames are corrected.
  const FRICTION_REF_HZ = 60;
  const dragFrames = delta * FRICTION_REF_HZ;
  const dragFactor = (k: number): number => Math.pow(1 - k, dragFrames);

  // Update jump cooldown
  if (jumpCooldown > 0) {
    jumpCooldown -= delta;
  }

  // Outer-scope outputs surfaced in the return value (HUD + camera juice).
  let technique: SkiTechnique = isInAir ? 'air' : 'glide';
  let justLanded = false;
  let landingForce = 0;
  let landingAirTime = 0;
  // Meaningful jumps (#47): graded only when a *manual* jump lands this frame.
  let landingQuality: LandingQuality | null = null;
  let airScoreDelta = 0;
  // Freestyle (#32): non-null only when a manual jump lands with a completed trick.
  let trickName: string | null = null;
  
  let terrainHeightAtPosition = getTerrainHeight(pos.x, pos.z);

  // Use the actual contact point for both scoring and the visible response.
  // This also handles a rider already below the surface on step entry.
  function settleLanding(): void {
    isInAir = false;
    technique = 'glide';
    justLanded = true;
    landingAirTime = airTime;

    // Consume the takeoff provenance: read who launched this air phase, then clear
    // it so the grounded / between-jumps state reads as non-rewarding (#47, §3.1).
    // `freestyleAir` is a SUPERSET of a deliberate jump — it also covers an Expert
    // terrain kicker, whose air accepts tricks and earns a graded landing but which is
    // NOT a deliberate jump, so it must never read as one to the avalanche-dodge /
    // obstacle-clear policies (those stay strictly on `playerJump`; Codex review on
    // #333). Both takeoff flags are consumed here so the grounded state is inert.
    const wasPlayerJump = !!(userData && userData.playerJump);
    const wasFreestyleAir = !!(userData && userData.freestyleAir);
    if (userData) {
      userData.playerJump = false;
      userData.freestyleAir = false;
    }

    const landGrad = getTerrainGradient(pos.x, pos.z);
    const nLen = Math.sqrt(1 + landGrad.x * landGrad.x + landGrad.z * landGrad.z);
    const vImpact = Math.max(0,
      (velocity.x * landGrad.x + velocity.z * landGrad.z - verticalVelocity) / nLen);
    landingForce = vImpact;
    const landingImpact = Math.min(0.5, vImpact * 0.015);

    if (wasPlayerJump || wasFreestyleAir) {
      // A deliberate pop or a freestyle kicker additionally grades alignment.
      const landSpeed = Math.sqrt(velocity.x*velocity.x + velocity.z*velocity.z);
      const landDir = getDownhillDirection(pos.x, pos.z); // unit downhill
      const alignment = landSpeed > 1e-3
        ? (velocity.x*landDir.x + velocity.z*landDir.z) / landSpeed
        : 1;

      // Freestyle (#32): settle this air phase's tricks. On a non-freestyle tier the
      // accumulators were never written, so the grade is the zero grade (no name, no
      // score, not under-rotated) and everything below reduces to the #47 behaviour.
      const ud = userData;
      const trick = gradeFreestyleTrick(
        (ud && ud.trickSpin) || 0,
        (ud && ud.trickFlip) || 0,
        (ud && ud.trickGrabTime) || 0
      );
      trickName = trick.name;

      // Wipeout (JP-4, tuning.wipeouts — Expert only): an extreme landing crashes
      // instead of scrubbing. Two ways in: slamming the surface (vImpact past the
      // wipeout threshold) or landing mid-SOMERSAULT — the flip residual is the only
      // rotation that can exceed 120° (spin residual maxes at 90° to the nearest
      // 180°), i.e. coming down head-first. The run ends via the crash path in
      // updateSnowman (showGameOver → #171 shatter); the kernel just grades it.
      const flipResidual = residualToNearest((ud && ud.trickFlip) || 0, 360);
      if (tuning.wipeouts
          && (vImpact > LAND_WIPEOUT_NORMAL || flipResidual > WIPEOUT_FLIP_RESIDUAL_DEG)) {
        landingQuality = 'wipeout';
        // A crash banks no reward.
        velocity.x *= (1 - landingImpact);
        velocity.z *= (1 - landingImpact);
      } else if (alignment > LANDING_CLEAN_ALIGN && !trick.underRotated
          && vImpact < LAND_SOFT_NORMAL) {
        // CLEAN: replace the scrub with a small, capped forward impulse along the
        // current heading — a well-timed, well-aimed jump becomes a speed tool (§3.3).
        // JP-4: a clean stomp now also has to be SOFT (vImpact under the soft
        // threshold) — aim alone no longer earns the boost off a flat slam.
        landingQuality = 'clean';
        const boost = Math.min(JUMP_BOOST_CAP, airTime * JUMP_BOOST_PER_SEC);
        velocity.x *= (1 + boost);
        velocity.z *= (1 + boost);
      } else if (alignment > LANDING_OK_ALIGN && !trick.underRotated
          && vImpact <= LAND_HARSH_NORMAL) {
        // OK: neither punished nor rewarded — keep your speed, no boost.
        landingQuality = 'ok';
      } else {
        // SKETCHY: badly crossed up, landed mid-rotation on a trick (#32), or came
        // down too hard (JP-4: vImpact past the harsh threshold forces SKETCHY with
        // a deeper scrub — landing harshness is physical, not just aim).
        landingQuality = 'sketchy';
        const harsh = vImpact > LAND_HARSH_NORMAL;
        const scrub = harsh
          ? Math.min(0.5, landingImpact * HARSH_SCRUB_FACTOR)
          : Math.max(0.08, landingImpact); // even a soft, crossed-up landing scrubs
        velocity.x *= (1 - scrub);
        velocity.z *= (1 - scrub);
      }

      // Air score for this jump: time aloft plus a clean-stomp bonus plus any trick
      // points (0 on non-freestyle tiers; already halved if under-rotated). Never
      // negative — and a wipeout banks NOTHING (the landing is a crash, not a score).
      airScoreDelta = landingQuality === 'wipeout' ? 0
        : Math.max(0, Math.round(airTime * AIR_SCORE_PER_SEC
          + (landingQuality === 'clean' ? AIR_SCORE_CLEAN_BONUS : 0)
          + trick.score));

      // Consume the trick state with the landing (mirrors the playerJump lifecycle):
      // the grounded / between-jumps state must never carry a stale rotation.
      if (ud) {
        ud.heldAtTakeoff = 0;
        ud.trickSpin = 0;
        ud.trickFlip = 0;
        ud.trickGrabTime = 0;
        ud.trickGrabArmed = false;
        ud.trickGrabbing = false;
        // Consume the clear slate too (JP-2) — belt-and-suspenders with the fresh
        // slate stamped at the next manual takeoff.
        ud.clearsThisAir = 0;
        ud.clearedObstacles = {};
      }
    } else {
      // Ungraded hops and natural landings shed speed in proportion to impact.
      velocity.x *= (1 - landingImpact);
      velocity.z *= (1 - landingImpact);
    }

    // Reset jump-related variables
    verticalVelocity = 0;
    airTime = 0;
    jumpCooldown = 0.3; // Short cooldown after landing
  }
  
  // Equality may be a takeoff at the very end of a step. Let the next
  // trajectory decide whether the ski is separating or has actually landed.
  if (isInAir && pos.y < terrainHeightAtPosition) {
    pos.y = terrainHeightAtPosition;
    settleLanding();
  }

  // Calculate the downhill direction
  const dir = getDownhillDirection(pos.x, pos.z);
  
  // Get gradient for physics calculations
  const gradient = getTerrainGradient(pos.x, pos.z);
  const steepness = Math.sqrt(gradient.x*gradient.x + gradient.z*gradient.z);
  
  // Detect natural jumps from terrain (like going over moguls)
  const heightDifference = terrainHeightAtPosition - lastTerrainHeight;
  const currentSpeed = Math.sqrt(velocity.x*velocity.x + velocity.z*velocity.z);
  const movingFast = currentSpeed > 12;
  
  // Auto-jump when going downhill after a steep uphill section.
  // Skipped while the player is holding Jump so a deliberate jump input wins over
  // the terrain auto-jump on a combined lip+jump frame (#47, §3.1 takeoff precedence):
  // because the manual / hop branch below is gated on `!isInAir`, an auto-jump that
  // fired here first would otherwise swallow the press and stamp it as a non-player
  // jump. The extra `!controls.jump` term is a no-op on every no-input / coasting
  // frame, so the frozen baseline and all plain auto-jumps stay byte-identical.
  // Per-tier availability (workstream A): `tuning.autoJump` is TRUE on the Blue
  // default, so this extra term is also a no-op for the frozen baseline; Bunny sets
  // it false so lips never loft and the grounded `pos.y = terrain` glues the run.
  const crossedDrop = heightDifference < -0.8 && movingFast;
  if (!isInAir && tuning.autoJump && !controls.jump && crossedDrop && jumpCooldown <= 0) {
    if (tuning.lipLaunch && currentSpeed > 1e-3) {
      // Lip-consistent launch (JP-6): derive v_y from the convexity of the lip the
      // player actually rode off — the approach-ramp pitch minus the slope ahead,
      // clamped. Entirely behind the flag (Expert), so the legacy constant below is
      // byte-identical for every other tier.
      //
      // IMPORTANT (Codex review on #292): by the time heightDifference < -0.8 has
      // fired, `pos` has already crossed PAST the drop — terrainHeightAtPosition is
      // the low post-lip surface. The ramp pitch must therefore be measured
      // entirely from samples BEHIND the current position (two points still on the
      // approach), never against the dropped current height, or slopeBehind reads
      // negative and every kicker collapses to the LIP_MIN floor.
      const ux = velocity.x / currentSpeed;
      const uz = velocity.z / currentSpeed;
      const hBehind1 = getTerrainHeight(pos.x - ux * LIP_SAMPLE_DIST, pos.z - uz * LIP_SAMPLE_DIST);
      const hBehind2 = getTerrainHeight(pos.x - ux * 2 * LIP_SAMPLE_DIST, pos.z - uz * 2 * LIP_SAMPLE_DIST);
      const hAhead = getTerrainHeight(pos.x + ux * LIP_SAMPLE_DIST, pos.z + uz * LIP_SAMPLE_DIST);
      const slopeBehind = (hBehind1 - hBehind2) / LIP_SAMPLE_DIST;               // + = the approach was climbing (a ramp)
      const slopeAhead = (hAhead - terrainHeightAtPosition) / LIP_SAMPLE_DIST;   // − = keeps dropping away ahead
      const dSlope = Math.max(0, slopeBehind - slopeAhead);                      // convexity along travel
      verticalVelocity = Math.min(LIP_MAX, Math.max(LIP_MIN, currentSpeed * dSlope * LIP_K));
    } else {
      verticalVelocity = 6 + (currentSpeed * 0.3);
    }
    isInAir = true;
    beginTerrainJump(userData, tuning.freestyleTricks, controls);
  }

  // Manual jump / hop turn with spacebar or touch (grounded, off cooldown).
  // Plain Jump = a straight pop into the air. Jump WHILE steering Left/Right = a
  // hop turn (issue #48): a quick edge-set pivot that snaps the heading toward the
  // steer direction and scrubs speed — the steep-terrain "hop the skis around and
  // set them down pointing the new way" move. It trades speed (HOP_SPEED_KEEP < 1)
  // for a sharper direction change than carving can give, and lands you on a fresh
  // edge committed to the new direction (carveCharge reset, lastSteerDir set). It
  // is fully gated behind explicit jump+steer input, so the no-input invariant and
  // every plain-steering harness check are untouched.
  // Per-tier availability (workstream A): the whole jump VERB — straight pop and
  // hop turn alike — rides `tuning.manualJump` (true on the Blue default, so every
  // existing caller is unchanged; false on Bunny, where Space/touch does nothing).
  if (tuning.manualJump && controls.jump && !isInAir && jumpCooldown <= 0) {
    const hopSteer = (controls.left ? -1 : 0) + (controls.right ? 1 : 0);
    // A grounded step carries the previous sample's Y. Launch from the current
    // snow surface, except at a sharp drop where the skis just left the high side.
    pos.y = crossedDrop ? Math.max(pos.y, terrainHeightAtPosition) : terrainHeightAtPosition;
    // Inherit the ramp's vertical motion along actual travel. Limit spikes at
    // triangle seams and cliff faces. Horizontal velocity is already in XZ.
    const tangent = THREE.MathUtils.clamp(gradient.x * velocity.x + gradient.z * velocity.z, -10, 6);
    if (hopSteer !== 0) {
      const HOP_PIVOT_ANGLE = 0.4; // rad (~23°) the velocity heading snaps per hop
      const HOP_SPEED_KEEP = 0.82; // a hop turn scrubs ~18% of horizontal speed
      const HOP_POP = 5.0;         // small vertical pop, well below a full jump
      const HOP_COOLDOWN = 0.45;   // s; prevents hop spam
      // Rotate the horizontal velocity toward the steer direction (right => +x).
      const theta = hopSteer * HOP_PIVOT_ANGLE;
      const c = Math.cos(theta), s = Math.sin(theta);
      const nvx = velocity.x * c - velocity.z * s;
      const nvz = velocity.x * s + velocity.z * c;
      velocity.x = nvx * HOP_SPEED_KEEP;
      velocity.z = nvz * HOP_SPEED_KEEP;
      verticalVelocity = tangent + HOP_POP;
      isInAir = true;
      jumpCooldown = HOP_COOLDOWN;
      // Land on a fresh edge committed to the new direction.
      if (userData) {
        userData.carveCharge = 0;
        userData.lastSteerDir = hopSteer;
        // A hop turn is a steering move, not a straight jump — it earns no jump
        // reward, so its landing keeps today's scrub (§3.1) and it is not freestyle air.
        userData.playerJump = false;
        userData.freestyleAir = false;
      }
      technique = 'hop';
    } else {
      const pop = Math.min(MANUAL_POP_LIMIT, 10 + currentSpeed * 0.4);
      // On a simultaneous drop the button must still beat the passive pop.
      const lipPop = crossedDrop ? 7 + currentSpeed * 0.3 : 0;
      verticalVelocity = Math.min(LIP_MAX, Math.max(lipPop, tangent + pop));
      isInAir = true;
      jumpCooldown = 0.5; // Prevent jump spam
      // Deliberate straight jump: mark this air phase player-initiated so the landing
      // can grade it and award the clean-landing boost / air score (§3.1).
      if (userData) {
        userData.playerJump = true;
        // A deliberate jump is ALSO a freestyle air phase on Expert: freestyleAir opts in
        // the trick input + graded landing, while playerJump (above) additionally makes it
        // dodge-worthy / clear-scoring. On non-freestyle tiers freestyleAir stays false.
        userData.freestyleAir = tuning.freestyleTricks;
        // Freestyle (#32): a fresh trick slate for this air phase. The grab is DISARMED
        // until the (still held) Jump key is released mid-air, so the takeoff press can
        // never read as a grab. Input-gated (controls.jump), so coasting never runs this.
        userData.heldAtTakeoff = 0;
        userData.trickSpin = 0;
        userData.trickFlip = 0;
        userData.trickGrabTime = 0;
        userData.trickGrabArmed = false;
        userData.trickGrabbing = false;
        // Scored clears (JP-2): a fresh dedup slate for this air phase, so the cap and
        // the per-obstacle dedup are per-jump, not per-run.
        userData.clearsThisAir = 0;
        userData.clearedObstacles = {};
      }
    }
  }

  // --- Snowplow wedge depth: stop vs. slow-down, and steep-slope failure -----
  // `plowCharge` (0..1) is a hold ramp (mirroring carveCharge): tapping Brake forms a
  // shallow wedge that only trims speed, while holding it deepens into a full wedge
  // that can stop you — on moderate terrain. It is driven by `controls.down` EVERY
  // frame (incl. airborne) so the tap-vs-hold contract survives a jump: releasing Brake
  // in the air relaxes the wedge for the landing, and holding it pre-builds the charge.
  // The actual braking is still applied only while grounded (see the brake block
  // below, gated on `snowplow = down && !isInAir`). It is read/written every frame but
  // only ever alters velocity under a grounded Brake, so the no-input coasting path
  // stays byte-identical to the frozen baseline; resetSnowman clears it between runs.
  const PLOW_BUILD_RATE = 1.6;    // ~0.6s of holding Brake to reach a full wedge
  const PLOW_RELEASE_RATE = 4.0;  // wedge relaxes quickly once you ease off Brake
  {
    const ud = userData;
    const charge = ud.plowCharge || 0;
    ud.plowCharge = controls.down
      ? Math.min(1, charge + delta * PLOW_BUILD_RATE)
      : Math.max(0, charge - delta * PLOW_RELEASE_RATE);
  }

  let skiHeading: number | undefined;
  if (!isInAir) {
    // Update velocity based on gravity, gradient, and an improved friction model
    const gravity = tuning.gravity;

    // Dynamic friction based on speed - less friction at lower speeds for smoother acceleration
    // This prevents the jittery start by reducing initial resistance
    const speedFactor = Math.min(1, currentSpeed / 8);
    const baseFriction = tuning.baseFriction; // Lower base friction for smoother, glidier starts
    const friction = baseFriction + (tuning.frictionRamp * speedFactor); // Blue: max 0.032 at high speeds (faster cruising)
    
    // Apply forces to velocity (gravity pulls along slope direction) with smoother acceleration
    velocity.x += dir.x * steepness * gravity * delta;
    velocity.z += dir.z * steepness * gravity * delta;
    
    // Edge forces only act while setting, holding or releasing a turn. An
    // untouched coast still follows the original gravity, wander and drag.
    const steering = (controls.left ? -1 : 0) + (controls.right ? 1 : 0);
    const snowplow = !!controls.down && !isInAir;

    // Terrain-dependent grip: a touch more bite on moderate pitches, looser when flat.
    const terrainGrip = tuning.gripBase + Math.min(0.4, steepness * 0.5);

    // A signed load moves continuously through neutral on reversal. This is
    // distinct from edge commitment: the old carve loses its grip immediately,
    // but a full opposite input cannot whip the skis across in one frame.
    const ud = userData;
    const pressure = THREE.MathUtils.clamp(ud.edgePressure || 0, -1, 1);
    const response = steering === 0 ? 30 : 17; // per second, faster on release
    const filtered = steering + (pressure - steering) * Math.exp(-response * delta);
    const edge = Math.abs(filtered) < 1e-4 ? 0 : filtered;
    ud.edgePressure = edge;
    const CARVE_LOCK = tuning.carveLock;
    const previousCharge = ud.carveCharge || 0;
    const carveCharge = steering === 0
      ? Math.max(0, previousCharge - delta * tuning.carveRelease)
      : steering === ud.lastSteerDir
        ? Math.min(1, previousCharge + delta * tuning.carveBuild)
        : 0;
    ud.carveCharge = carveCharge;
    ud.lastSteerDir = steering;
    const plowCharge = ud.plowCharge || 0;

    // Forward input / straight-line tuck. Brake overrides accelerate: Up and Down are
    // independent key states, and the accelerate impulse (10) is stronger than even a
    // full wedge's brake cap (5.68), so without this gate holding W+S would accelerate
    // downhill instead of braking. A wedge and a forward push are mutually exclusive
    // anyway, so the snowplow simply ignores Up.
    if (controls.up && !snowplow) {
      // On edge, direct part of the push down the skis. Keeping a downhill
      // component lets a tuck bring the line back around after release.
      const impulse = tuning.tuckAccel * delta;
      const along = 0.45 * Math.abs(edge);
      const scale = impulse * along / Math.max(1, Math.hypot(velocity.x, velocity.z));
      velocity.x += scale * velocity.x;
      velocity.z += scale * velocity.z - impulse * (1 - along);
    }

    // Rotate the velocity so the edge force acts perpendicular to travel,
    // preserving speed even when the other edge is set mid-traverse.
    // R = (v² + v0²) / |a| gives wide fast arcs, finite slow turns, and
    // angular velocity v/R -> 0 at a standstill. Ease off near a traverse so a
    // held direction cannot steer uphill. Gravity and braking stay independent.
    if (edge !== 0) {
      const speed = Math.hypot(velocity.x, velocity.z);
      const grip = 0.8 + 0.4 * terrainGrip;
      const pivot = steering * edge > 0 ? 1 - carveCharge : 0;
      const authority = snowplow ? 24 : grip * (tuning.carveTurnForce
        + (tuning.parallelTurnForce - tuning.carveTurnForce) * pivot);
      const heading = Math.atan2(velocity.x, -velocity.z);
      const room = Math.max(0, TRAVERSE_LIMIT - Math.sign(edge) * heading);
      const lowSpeed = 3; // m/s where the angular response peaks
      const rate = authority * speed / (speed * speed + lowSpeed * lowSpeed);
      const turn = Math.abs(edge) * rate * delta * Math.min(1, room / 0.5);
      const theta = Math.sign(edge) * Math.min(room, turn);
      let motion = theta;
      if (isHeadingTrial() && speed > 0.5 && Math.abs(heading) <= TRAVERSE_LIMIT) {
        // Aim the skis independently. The edge supplies direct turning force
        // while a smaller part of the response follows the tips as they bite.
        const aim = THREE.MathUtils.clamp((ud.skiHeading ?? heading) + theta, -TRAVERSE_LIMIT, TRAVERSE_LIMIT);
        const limit = Math.min(0.26, speed * 0.07); // up to 15° of sideslip
        const slip = THREE.MathUtils.clamp(aim - heading, -limit, limit);
        const bite = snowplow ? 8 : 11 + 30 * carveCharge * carveCharge;
        motion = THREE.MathUtils.lerp(theta, slip * -Math.expm1(-bite * delta), 0.25);
        // Bound slip against the outgoing tangent even on a hard reversal.
        skiHeading = heading + motion + THREE.MathUtils.clamp(slip - motion, -limit, limit);
      }
      const c = Math.cos(motion), s = Math.sin(motion);
      const vx = velocity.x, vz = velocity.z;
      velocity.x = vx * c - vz * s;
      velocity.z = vx * s + vz * c;
    }

    // Snowplow braking: decelerate along the actual direction of travel so it bleeds
    // genuine speed (not just downhill velocity). The deceleration scales with wedge
    // depth (plowCharge): a light wedge (PLOW_MIN_DECEL) only trims speed, a full
    // wedge (PLOW_MAX_DECEL) can stop you. PLOW_MAX_DECEL is the strongest brake there
    // is, so on steep pitches where gravity-along-slope exceeds it even a full wedge
    // can only hold a slow terminal speed — steep-slope failure falls straight out of
    // the force balance, no special-casing. (The old fixed +3 m/s² uphill nudge that
    // used to ride alongside the brake is folded into PLOW_MAX_DECEL: as a constant it
    // applied even to a feather-light wedge, which both stopped you on terrain too
    // steep to wedge and pushed the stop threshold past anything the run actually
    // skis, defeating the gradation and the steep-slope failure.) Clamp the impulse to
    // the current speed so braking can bring the snowman to a stop but never reverse
    // the velocity vector — at low speed an unclamped subtraction would overshoot zero
    // and let players creep/stall the timed course uphill by braking.
    //
    // Thresholds are aligned to the ski-difficulty tiers the Slope HUD shows (PR #201,
    // src/ui/hud.ts boundaries SLOPE_MODERATE 0.32 ≈ 18° and SLOPE_STEEP 0.58 ≈ 30°),
    // so the readout doubles as a "can I stop here?" cue — and "you can't pizza a black
    // diamond" holds literally: on a GREEN run (<18°) even a light wedge stops you; on a
    // BLUE run (18–30°) you need a committed full wedge; on a BLACK-DIAMOND pitch (>30°)
    // even a full wedge can only check your speed, not halt you. Each decel is the slope
    // gravity at a tier edge (steepness × 9.8 m/s²: 0.32→3.14, 0.58→5.68). For the stop
    // boundary to land *exactly* on the tier edge the brake must remove precisely
    // `brakeDecel·delta` along travel, so it is computed from the speed AFTER this
    // frame's gravity, not the stale start-of-frame `currentSpeed`. (Scaling by the
    // stale, smaller pre-gravity speed over-removed velocity as speed dropped, pinning
    // the snowman to a stop well past the cap — ~36° instead of 30° — so a pitch the HUD
    // calls black could still be stopped. Recomputing here keeps the brake honest; the
    // per-frame coast friction below then vanishes as v→0, so it does not shift the
    // boundary.)
    const PLOW_MIN_DECEL = tuning.plowDecelLight;  // light wedge: stops on green (<18°), only slows above
    const PLOW_MAX_DECEL = tuning.plowDecelFull;   // full wedge: stops up to the black-diamond line (~30°), fails above
    const brakeSpeed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z);
    if (snowplow && brakeSpeed > 0.001) {
      const brakeDecel = PLOW_MIN_DECEL + (PLOW_MAX_DECEL - PLOW_MIN_DECEL) * plowCharge;
      const brakeImpulse = Math.min(brakeDecel * delta, brakeSpeed);
      velocity.x -= (velocity.x / brakeSpeed) * brakeImpulse;
      velocity.z -= (velocity.z / brakeSpeed) * brakeImpulse;
    }

    // Edge skid / carve drag: only meaningful while steering. A skidded parallel
    // turn (low carveCharge) washes the edges out sideways and bleeds real speed; a
    // committed carve (carveCharge -> 1) sheds almost all of it and holds speed - so
    // holding a smooth, anticipatory line keeps speed while panicky/abrupt steering
    // scrubs it (the speed-management trade-off, issues #48/#54). Snowplow adds grip
    // so braking through a turn stays controlled. Gated on steering, so the no-input
    // coasting path is untouched and stays byte-identical to the frozen baseline.
    const CARVE_SCRUB_RELIEF = 0.92; // a locked carve sheds ~92% of the edge wash-out
    const SKID_SCRUB = tuning.skidScrubMax;  // base wash-out scrub for an uncommitted (skidded) turn
    const TURN_TAX = 0.008;          // small always-on turn cost, faded out by a carve
    let skidScrub = 0;
    if (steering !== 0 && currentSpeed > 4) {
      const speedFactor2 = Math.min(1, currentSpeed / 22);
      const grip = snowplow ? 1.0 : terrainGrip;
      const edgeScrub = SKID_SCRUB * speedFactor2 * (1 - grip * 0.85) * (1 - CARVE_SCRUB_RELIEF * carveCharge);
      skidScrub = edgeScrub + TURN_TAX * speedFactor2 * (1 - carveCharge);
    }

    // Expose technique for HUD + ski pose. There are exactly two steered turns now
    // (plus the snowplow wedge): an uncommitted, speed-scrubbing skidded **parallel**
    // turn, which locks into a speed-holding **carve** once the edge is committed past
    // CARVE_LOCK. (Real-skiing order: a carve is the mastery form of a parallel turn,
    // not a tier beyond it.)
    technique = 'glide';
    if (isInAir) technique = 'air';
    else if (snowplow) technique = 'snowplow';
    else if (steering !== 0) technique = carveCharge > CARVE_LOCK ? 'carve' : 'parallel';
    else if (controls.up) technique = 'tuck';
    
    // Only use automatic turning if no user input
    if (!controls.left && !controls.right) {
      // Update turn phase and apply automatic turning
      turnPhase += delta * 0.5; // Slower phase advancement for gentler turning
      turnChangeCooldown -= delta;
      
      // More gradual turn direction changes
      if (turnChangeCooldown <= 0) {
        // Instead of completely random direction, bias toward centered movement
        // Higher probability of returning to center line when far from center
        // The draws go through the 'physics' gameplay stream (#400): an unseeded
        // run is a pure Math.random() passthrough (byte-identical to the frozen
        // baseline + the seeded harnesses); a seeded run replays the same
        // auto-turn decisions regardless of render rate or particle activity.
        const centeringBias = Math.min(1, Math.abs(pos.x) / 20) * 0.7;
        const randomFactor = gameplayRandom('physics');
        
        if (pos.x > 5 && randomFactor < (0.6 + centeringBias)) {
          // If we're right of center, bias toward turning left
          currentTurnDirection = -1;
        } else if (pos.x < -5 && randomFactor < (0.6 + centeringBias)) {
          // If we're left of center, bias toward turning right
          currentTurnDirection = 1;
        } else {
          // Otherwise random direction with smooth transition
          currentTurnDirection = gameplayRandom('physics') > 0.5 ? 1 : -1;
        }

        // Longer cooldown for smoother movement
        turnChangeCooldown = 3 + gameplayRandom('physics') * 2;
      }
      
      // Scale turn intensity with speed, but with much gentler effect at low speeds
      const turnIntensity = Math.min(currentSpeed, 10) / 10;
      
      // Use eased sine wave for smoother turning - using 0.3 for smoother transition
      velocity.x += Math.sin(turnPhase * 0.3) * (turnAmplitude * 0.7) * delta * turnIntensity * currentTurnDirection;
    }
    
    // A clean running edge carries momentum without adding energy. As the
    // player accelerates, keep drag at least as high as the straight tuck.
    const carry = controls.up ? 1 - TUCK_DRAG_FACTOR : 0.45;
    const dragScale = snowplow ? 1 : steering !== 0 ? 1 - carry * Math.abs(edge)
      : controls.up ? TUCK_DRAG_FACTOR : 1;
    // A sliding edge loses most speed as it crosses neutral. Continuous
    // pressure reduces that loss, while chattering still pays the full tax.
    const totalFriction = friction * dragScale + skidScrub * (1 - 0.85 * Math.abs(edge));
    const totalDrag = dragFactor(totalFriction);
    velocity.x *= totalDrag;
    velocity.z *= totalDrag;
    
    // Update y position to terrain height when not in air
    pos.y = terrainHeightAtPosition;
  }
  
  let airborneStep = delta;
  // Designed lips are crossed by the *actual* grounded displacement, after drag
  // and steering. A manual jump/hop or a natural launch has already taken priority.
  // Use speed normal to the crest so a fast sideways skid cannot trigger a jump.
  if (!isInAir && tuning.lipLaunch && tuning.autoJump && !controls.jump &&
      jumpCooldown <= 0 && -velocity.z > KICKER_MIN_FORWARD) {
    const lip = crossedKickerLip(pos.x, pos.z, pos.x + velocity.x * delta, pos.z + velocity.z * delta);
    if (lip && lip.rise > KICKER_MIN_RISE) {
      isInAir = true;
      technique = 'air';
      beginTerrainJump(userData, tuning.freestyleTricks, controls);
      // The pre-lip fraction was grounded. Start on the rendered surface at the
      // crest and integrate gravity only over the remainder of this fixed step.
      airborneStep = Math.max(0, delta - (lip.z - pos.z) / velocity.z);
      verticalVelocity = Math.min(LIP_MAX, Math.max(LIP_MIN, -velocity.z * lip.pitch * LIP_K));
      pos.x = lip.x;
      pos.z = lip.z;
      pos.y = getTerrainHeight(lip.x, lip.z);
    }
  }

  if (isInAir) {
    let flightTime = airborneStep;
    if (technique !== 'hop') technique = 'air';
    userData.carveCharge = 0;
    userData.edgePressure = 0;
    // Rotate momentum for a small course correction. A held spin input
    // cannot accelerate the rider, reverse the descent or overcome drag.
    const steer = Number(controls.right) - Number(controls.left);
    if (steer && wasAirborne) {
      const room = Math.max(0, TRAVERSE_LIMIT - steer * Math.atan2(velocity.x, -velocity.z));
      const rate = Math.min(AIR_TURN_LIMIT, tuning.airControl / Math.max(1, currentSpeed));
      const angle = steer * Math.min(room, rate * delta);
      const sin = Math.sin(angle), cos = Math.cos(angle), vx = velocity.x;
      velocity.x = vx * cos - velocity.z * sin;
      velocity.z = vx * sin + velocity.z * cos;
    }

    // Exact ballistic height. Test the new XZ against the actual rendered
    // surface this step, so even a hard landing never spends a frame buried.
    const gravity = tuning.airGravity;
    const travel = airTravel(flightTime);
    const height = pos.y + (verticalVelocity - 0.5 * gravity * flightTime) * flightTime;
    const surface = getTerrainHeight(pos.x + velocity.x * travel, pos.z + velocity.z * travel);
    const contacts = flightTime > 0 && (height < surface
      || (height === surface && verticalVelocity <= gravity * flightTime));
    if (contacts) {
      // Only a landing pays for this search. Resolve airtime, trick inputs
      // and surface normal at impact rather than at the far side of the step.
      let lo = 0, hi = flightTime;
      for (let i = 0; i < 10; i++) {
        const t = (lo + hi) / 2;
        const d = airTravel(t);
        const ground = getTerrainHeight(pos.x + velocity.x * d, pos.z + velocity.z * d);
        if (pos.y + (verticalVelocity - 0.5 * gravity * t) * t > ground) lo = t;
        else hi = t;
      }
      flightTime = hi;
    }
    const displacement = contacts ? airTravel(flightTime) : travel;
    pos.x += velocity.x * displacement;
    pos.z += velocity.z * displacement;
    pos.y = height;
    verticalVelocity -= gravity * flightTime;
    const drag = Math.exp(-AIR_DRAG * flightTime);
    velocity.x *= drag;
    velocity.z *= drag;
    airTime += flightTime;

    // Freestyle tricks (#32): spin / flip / grab accumulate in ANY freestyleAir phase on
    // a freestyle tier (◆◆ Expert) — a manual pop OR an Expert kicker, both of which set
    // freestyleAir. (Gating on freestyleAir, NOT playerJump, is what keeps a passive
    // kicker out of the deliberate-jump-only avalanche-dodge/clear policies — Codex on
    // #333.) Left/Right yaw the body (on top of the airborne trim above),
    // Up/Down somersault it, and re-pressing Jump — it must be RELEASED after the takeoff
    // press first — holds a grab. Pure userData accumulator writes: pos/velocity are never
    // touched here, so the coasting baseline and every non-freestyle tier stay
    // byte-identical; the rotation itself is applied cosmetically in pose.ts, and the
    // landing branch settles the consequences.
    if (tuning.freestyleTricks && userData && userData.freestyleAir) {
      const ud = userData;
      // Keep steering drift above, but don't turn a held tuck, brake or carve
      // into a trick on a passive launch. A release clears only its own bit.
      const held = directionButtons(controls);
      ud.heldAtTakeoff = (ud.heldAtTakeoff ?? 0) & held;
      const tricks = held & ~ud.heldAtTakeoff;
      const spinDir = (tricks & RIGHT ? 1 : 0) - (tricks & LEFT ? 1 : 0); // + = clockwise from above
      if (spinDir !== 0) ud.trickSpin = (ud.trickSpin || 0) + spinDir * SPIN_RATE_DEG * flightTime;
      const flipDir = (tricks & UP ? 1 : 0) - (tricks & DOWN ? 1 : 0); // + = frontflip
      if (flipDir !== 0) ud.trickFlip = (ud.trickFlip || 0) + flipDir * FLIP_RATE_DEG * flightTime;
      if (!controls.jump) {
        ud.trickGrabArmed = true; // takeoff press released — a new press now grabs
        ud.trickGrabbing = false;
      } else if (ud.trickGrabArmed) {
        ud.trickGrabTime = (ud.trickGrabTime || 0) + flightTime;
        ud.trickGrabbing = true;  // pose cue: tuck into the grab while held
      }
    }

    if (contacts) {
      settleLanding();
      const remaining = airborneStep - flightTime;
      pos.x += velocity.x * remaining;
      pos.z += velocity.z * remaining;
    } else terrainHeightAtPosition = surface;
  } else {
    pos.x += velocity.x * delta;
    pos.z += velocity.z * delta;
  }
  if (justLanded) {
    // Seat the rider at the final collision coordinates, including any
    // post-contact travel and a penetration corrected on step entry.
    terrainHeightAtPosition = getTerrainHeight(pos.x, pos.z);
    pos.y = terrainHeightAtPosition;
  }

  // Release the independent edge at a stop, on takeoff (including a lip
  // crossed later in the same step), and before a switch landing.
  if (skiHeading !== undefined && (isInAir || justLanded || Math.hypot(velocity.x, velocity.z) <= 0.5)) {
    skiHeading = undefined;
  }
  if (userData.skiHeading !== skiHeading) userData.skiHeading = skiHeading;

  // Store current terrain height for next frame
  lastTerrainHeight = terrainHeightAtPosition;
  
  return {
    terrainHeightAtPosition,
    result: {
      isInAir,
      verticalVelocity,
      lastTerrainHeight,
      airTime,
      jumpCooldown,
      turnPhase,
      currentTurnDirection,
      turnChangeCooldown,
      currentSpeed,
      technique,
      justLanded,
      turnLoad: isInAir || wasAirborne ? 0 : signedTurnLoad(previousX, previousZ, velocity, delta),
      landingForce,
      landingAirTime,
      landingQuality,
      airScoreDelta,
      trickName,
      // Scored clears (JP-2) are observed by the collision walk AFTER this step, so
      // the kernel step always reports null/0; updateSnowman (index.ts) stamps the
      // type + count when provenance-gated, deduped, in-cap clears score this frame.
      obstacleCleared: null,
      obstaclesClearedCount: 0
    }
  };
}
