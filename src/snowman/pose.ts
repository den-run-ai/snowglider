// Snowman visual pose updates: ski wedge, heading, terrain tilt, jump tilt, and turn lean.
import * as THREE from 'three';
import { crossedKickerLip } from '../mountains/terrain.js';
import { getSnowmanUserData } from './user-data.js';

import type { PlanarVelocity, PlayerPos, SkiTechnique, TerrainHeightFn } from './index.js';

interface SnowmanPoseState {
  delta: number;
  pos: PlayerPos;
  velocity: PlanarVelocity;
  isInAir: boolean;
  verticalVelocity: number;
  currentSpeed: number;
  technique: SkiTechnique;
  steering: number;
  getTerrainHeight: TerrainHeightFn;
}

// Four corners of the running surface, in the skier's yaw frame. The bindings
// sit 0.9 units ahead of the foot origin. Fit inside the curved shovel and tail
// so that their intentional rise doesn't enter the slope estimate.
const REAR = -0.8;
const FRONT = 2.4;
const HALF_WIDTH = 0.85;
const BASE_CLEARANCE = 0.07; // root height .10 + waist camber .04 - base thickness .07

/** Rotate local +Z along the fall of the snow, then roll around that tangent.
 * The yaw stays on the parent. In particular, a positive local pitch lowers the
 * front of the skis even at the spawn yaw of PI. No physics position is changed. */
function fitSkiFrame(frame: THREE.Object3D, pos: PlayerPos, yaw: number,
  pivotY: number, height: TerrainHeightFn): void {
  const sin = Math.sin(yaw), cos = Math.cos(yaw);
  const dx = cos * HALF_WIDTH, dz = -sin * HALF_WIDTH;
  const frontX = pos.x + FRONT * sin, frontZ = pos.z + FRONT * cos;
  const rearX = pos.x + REAR * sin, rearZ = pos.z + REAR * cos;
  // A shovel can overhang a kicker before the rider leaves it. The low
  // landing side can't support the skis. Fit the last strip of ramp in the
  // world's X/Z axes so even the downhill edge of a turned ski stays on
  // the approach, then project that plane back into the rider's heading.
  const lip = crossedKickerLip(pos.x, pos.z, pos.x, Math.min(frontZ, rearZ) - Math.abs(dz));
  let forward: number, across: number, center: number;
  if (lip) {
    const left = pos.x - HALF_WIDTH, right = pos.x + HALF_WIDTH;
    const back = pos.z - REAR;
    const fl = height(left, lip.z), fr = height(right, lip.z);
    const rl = height(left, back), rr = height(right, back);
    const gx = (fr + rr - fl - rl) / (4 * HALF_WIDTH);
    const gz = (rl + rr - fl - fr) / (2 * (back - lip.z));
    forward = gx * sin + gz * cos;
    across = gx * cos - gz * sin;
    center = (rl + rr) / 2 + REAR * gz;
  } else {
    const fl = height(frontX - dx, frontZ - dz), fr = height(frontX + dx, frontZ + dz);
    const rl = height(rearX - dx, rearZ - dz), rr = height(rearX + dx, rearZ + dz);
    forward = (fl + fr - rl - rr) / (2 * (FRONT - REAR));
    across = (fr + rr - fl - rl) / (4 * HALF_WIDTH);
    center = (rl + rr) / 2 - REAR * forward;
  }
  const pitch = Math.atan(-forward);
  frame.rotation.set(pitch, 0, Math.atan(across * Math.cos(pitch)));
  // Correct the visual height at the foot, including the old-position Y from
  // the fixed step. A bound keeps a sharp lip from pulling the rig off the rider.
  // A local vertical gap measured along the normal maps to a larger vertical
  // gap on a slope by 1 / normal.y. Keep the bases in contact at steep angles.
  frame.position.y = -pivotY + THREE.MathUtils.clamp(center - pos.y, -0.5, 0.5)
    - BASE_CLEARANCE * Math.sqrt(1 + forward * forward + across * across);
}

/** Seat the new run before its first render, even during a stationary intro. */
export function resetGroundPose(snowman: THREE.Object3D, height: TerrainHeightFn): void {
  const { bodyPose, skiFrame, flipPivot } = getSnowmanUserData(snowman);
  if (!bodyPose || !skiFrame || !flipPivot) return;
  fitSkiFrame(skiFrame, snowman.position, snowman.rotation.y, flipPivot.position.y, height);
  bodyPose.scale.y = 1;
  bodyPose.position.y = skiFrame.position.y + BASE_CLEARANCE;
  bodyPose.rotation.set(0, 0, 0);
}

export function applySnowmanPose(snowman: THREE.Object3D, state: SnowmanPoseState): void {
  const userData = getSnowmanUserData(snowman);
  const {
    delta,
    pos,
    velocity,
    isInAir,
    verticalVelocity,
    currentSpeed,
    technique,
    steering,
    getTerrainHeight
  } = state;

  // Show the current technique on the snowman: a snowplow forms a beginner ski
  // wedge ("pizza" — tips together, tails apart); a carve rolls the skis hard onto
  // their edges and draws them together (paired with a deep body lean below); a
  // skidded parallel turn keeps the skis flatter and brushing. Purely cosmetic; none
  // of this touches the physics.
  if (!isInAir && userData && userData.leftSki && userData.rightSki) {
    const ls = userData.leftSki, rs = userData.rightSki;
    const lerp = Math.min(1, delta * 10);
    // Wedge depth tracks how hard the player is braking (plowCharge, set in physics):
    // a light wedge for a quick speed check that opens into a deep "pizza" for a full
    // stop, so the snowplow's stop-vs-slow-down intent reads on the skis (issue #54).
    const plowCharge = userData.plowCharge || 0;
    // Leave clearance along the entire shovel at full brake. At z=3,
    // 3.0 * sin(.24) + .19 * cos(.24) stays inside the 1-unit half stance.
    const wedge = technique === 'snowplow' ? 0.10 + 0.14 * plowCharge : 0;
    // Each ski's tip is at local +z and the skis sit at x = ∓1, so a POSITIVE
    // rotation.y swings the left ski's tip toward center and a NEGATIVE one swings
    // the right ski's tip toward center — tips converge, tails splay out (a real
    // snowplow). The opposite signs would splay the tips out (a reverse wedge).
    ls.rotation.y += ((wedge) - ls.rotation.y) * lerp;
    rs.rotation.y += ((-wedge) - rs.rotation.y) * lerp;
    // Make the two steered turns read clearly differently on the snowman:
    //   - CARVE: skis rolled hard onto their edges into the turn and drawn tight
    //     together (angulation) — paired below with a deep body inclination. The
    //     signature "on a rail" carve look.
    //   - PARALLEL (skidded): skis stay flatter and at roughly neutral width, brushing
    //     across the snow rather than knifing in.
    // Purely cosmetic; none of this touches the physics.
    let edge = 0.0, draw = 0.0;
    if (technique === 'carve') { edge = steering * 0.5; draw = 0.4; }
    else if (technique === 'parallel') { edge = steering * 0.1; draw = 0.05; }
    // TUCK: skis stay flat (edge 0) but draw parallel and slightly narrow under the
    // body for a clean aerodynamic stance — paired with the forward fold + crouch below.
    else if (technique === 'tuck') { draw = 0.22; }
    const lbx = (userData.leftSkiBaseX ?? -1) + draw;
    const rbx = (userData.rightSkiBaseX ?? 1) - draw;
    ls.rotation.z += (edge - ls.rotation.z) * lerp;
    rs.rotation.z += (edge - rs.rotation.z) * lerp;
    ls.position.x += (lbx - ls.position.x) * lerp;
    rs.position.x += (rbx - rs.position.x) * lerp;
    userData.technique = technique;
  }

  // Update snowman position and rotation
  snowman.position.set(pos.x, pos.y, pos.z);
  
  // More sophisticated rotation handling with smoothing
  const movementDir = { x: velocity.x, z: velocity.z };
  
  // Add persistent rotation value for smoother transitions
  if (userData.targetRotationY === undefined) {
    userData.targetRotationY = Math.PI; // Default facing downhill
    userData.currentRotX = 0;
    userData.currentRotZ = 0;
  }
  
  if (currentSpeed > 0.5) { // Only rotate if moving with significant speed
    // Calculate target rotation - keep existing if below threshold
    userData.targetRotationY = Math.atan2(movementDir.x, movementDir.z);
  }
  
  // Freestyle spin (#32): while a trick air phase carries yaw (userData.trickSpin,
  // degrees, + = clockwise from above — physics accumulates it only on the Expert
  // tier during a manual jump), the spin drives the heading directly and the smoothed
  // velocity-facing interpolation below pauses (it would fight the spin at its capped
  // ~180°/s). Incremental application against `trickSpinApplied` so each physics
  // degree turns the model exactly once; when the phase settles (trickSpin reset to 0
  // on landing) the tracker clears WITHOUT unwinding — a completed rotation is a
  // multiple of 180° so the smoothing only has to recover the residual, which is the
  // ride-away-switch / crossed-up look the landing grade just charged for. Cosmetic
  // only; with no trick state this whole branch is the unchanged smoothing path.
  const trickSpin = userData.trickSpin || 0;
  if (isInAir && trickSpin !== 0) {
    const spinApplied = userData.trickSpinApplied || 0;
    const spinDeltaRad = (trickSpin - spinApplied) * (Math.PI / 180);
    snowman.rotation.y -= spinDeltaRad;
    userData.trickSpinApplied = trickSpin;
    // Stash this frame's spin RATE (signed radians) so the spin-lean flair below can
    // bank the body proportionally to how fast it is whipping around (dynamic look).
    userData.trickSpinRate = spinDeltaRad;
    // Camera-safe heading (#32, codex on PR #275): accumulate the same yaw so the
    // follow camera can add it back and stay behind the line of travel while the
    // model spins. Accumulated (not assigned) so a new spin launched while a prior
    // landing's correction is still easing out below continues smoothly from it.
    userData.trickCameraYaw =
      (userData.trickCameraYaw || 0) + spinDeltaRad;
  } else {
    userData.trickSpinApplied = 0;
    userData.trickSpinRate = 0;

    // Ease any leftover camera correction out instead of dropping it (codex on
    // PR #275, round 2): at touchdown the physics clears trickSpin while the root
    // rotation.y still carries the spun residual (a switch landing is ~180° off the
    // travel line), so zeroing the correction here would snap the follow camera to
    // the spun side for the ~1 s the heading smoothing below needs to recover.
    // Instead: drop whole turns (a completed 360 needs no correction), then decay
    // the residual with the SAME smoothing factor + max rate the heading recovery
    // uses — the two motions cancel per-frame, so `rotation.y + trickCameraYaw`
    // (the camera's heading) holds the travel line while the body swings back.
    // Guarded on a non-zero value, so every non-trick frame is untouched.
    let camYaw = userData.trickCameraYaw || 0;
    if (camYaw !== 0) {
      camYaw = camYaw % (Math.PI * 2);
      if (camYaw > Math.PI) camYaw -= Math.PI * 2;
      if (camYaw < -Math.PI) camYaw += Math.PI * 2;
      const camSmoothing = Math.min(1, Math.max(0.05, delta * 2.5));
      const camMaxRate = delta * 3;
      camYaw -= Math.max(-camMaxRate, Math.min(camMaxRate, camYaw * camSmoothing));
      if (Math.abs(camYaw) < 1e-3) camYaw = 0;
      userData.trickCameraYaw = camYaw;
    }

    // Apply rotation with smoothing - more stability at higher speeds
    const rotationSmoothingY = Math.min(1, Math.max(0.05, delta * 2.5));

    // Interpolate toward target rotation - never rotate more than 15 degrees at once
    const currentRotY = snowman.rotation.y;
    const targetRotY = userData.targetRotationY;

    // Determine the shortest rotation direction (handle wrapping at 2pi)
    let deltaRotation = targetRotY - currentRotY;
    if (deltaRotation > Math.PI) deltaRotation -= Math.PI * 2;
    if (deltaRotation < -Math.PI) deltaRotation += Math.PI * 2;

    // Apply smoothed rotation with a max rate to prevent spinning
    const maxRotationRate = delta * 3; // Max ~180deg per second
    const appliedDelta = Math.max(-maxRotationRate, Math.min(maxRotationRate, deltaRotation * rotationSmoothingY));
    snowman.rotation.y += appliedDelta;
  }

  // Normalize rotation to 0-2pi range
  snowman.rotation.y = snowman.rotation.y % (Math.PI * 2);
  if (snowman.rotation.y < 0) snowman.rotation.y += Math.PI * 2;

  // The real model has separate body and ski frames below the flip pivot.
  // Structural test rigs without either frame retain the root pose fallback.
  const body = userData.bodyPose ?? snowman;
  if (body.scale) {
    const plowCharge = userData.plowCharge || 0;
    let crouchTarget = 1.0;
    if (!isInAir) {
      if (technique === 'tuck') crouchTarget = 0.86;                            // deep aero crouch
      else if (technique === 'snowplow') crouchTarget = 1.0 - 0.10 * plowCharge; // squat into the wedge
    } else if (userData.trickGrabbing) {
      crouchTarget = 0.80; // freestyle grab (#32): fold into the board-grab tuck mid-air
    }
    body.scale.y += (crouchTarget - body.scale.y) * Math.min(1, delta * 8);
  }

  // Add more dramatic jump rotation - lean forward during jumps
  let jumpTilt = 0;
  if (isInAir) {
    // More dramatic tilt during jumps, especially on takeoff
    if (verticalVelocity > 0) {
      // Lean back on ascent
      jumpTilt = -Math.min(0.4, verticalVelocity * 0.03);
    } else {
      // Lean forward on descent, more as you fall faster
      jumpTilt = Math.min(0.5, -verticalVelocity * 0.025);
    }
  }
  
  const { skiFrame, flipPivot } = userData;
  if (userData.bodyPose && skiFrame && flipPivot) {
    if (isInAir) {
      // Release the surface at takeoff. Following the gradient below a jump
      // would tip the skis as the rider flies over a bump.
      const ease = Math.min(1, delta * 8);
      skiFrame.rotation.x += (jumpTilt - skiFrame.rotation.x) * ease;
      skiFrame.rotation.z *= 1 - ease;
      skiFrame.position.y = body.position.y = -flipPivot.position.y;
    } else {
      fitSkiFrame(skiFrame, pos, snowman.rotation.y, flipPivot.position.y, getTerrainHeight);
      body.position.y = skiFrame.position.y + BASE_CLEARANCE;
    }
  }

  // Add more controlled turning tilt with speed-based scaling
  const turnTiltFactor = Math.min(0.3, currentSpeed / 25); // Less tilt at lower speeds
  // A committed carve inclines the whole body hard into the turn (angulation/
  // inclination) — the signature carve look, and the strongest cue separating it
  // from a flatter, upright skidded parallel turn. Amplify the lean and raise the
  // clamp during a carve; every other technique keeps the original gentle lean.
  const isCarve = technique === 'carve';
  const isTuck = technique === 'tuck';
  const turnTilt = velocity.x * turnTiltFactor * (isCarve ? 2.0 : 1.0);
  // A TUCK folds the body forward into the fall line (nose-down = +rotation.x, the
  // same sign as the descent jump lean) on top of the terrain pitch — the "going
  // fast" cue that pairs with the crouch + drawn-in skis above. No-steer technique,
  // so the roll axis stays ~0 here.
  const tuckLean = isTuck ? 0.28 : 0.0; // ~16° forward fold over the terrain pitch

  // Limit maximum tilt angles to prevent unrealistic leaning. Pitch (rotation.x) and
  // roll (rotation.z) are clamped separately so a technique only relaxes the axis it
  // needs: a carve inclines the body hard into the turn (roll), a tuck folds it
  // forward (pitch). Carve/jump/coast pitch+roll are unchanged at 0.25 (0.42 carve).
  const maxPitchAngle = isTuck ? 0.5 : (isCarve ? 0.42 : 0.25); // ~29° tuck fold, else as before
  const maxRollAngle = isCarve ? 0.42 : 0.25;                   // ~24° into a carve, ~14° otherwise

  // Apply smoothing and clamping to rotation values
  const targetRotX = (isInAir ? jumpTilt : (skiFrame?.rotation.x ?? 0) * 0.6) + tuckLean;
  // The skier's +X points toward world -X when facing downhill. Positive
  // local roll puts the head to world +X on a right turn, like the ski edges.
  const targetRotZ = (skiFrame?.rotation.z ?? 0) * 0.6 + turnTilt;
  
  // Significantly improve tilt smoothing
  const tiltSmoothing = isInAir ? 0.05 : 0.08; // Lower values for smoother transitions
  
  // Use lerp for smooth rotation
  userData.currentRotX = userData.currentRotX || 0;
  userData.currentRotZ = userData.currentRotZ || 0;
  
  // Smoothly transition current rotations toward target
  userData.currentRotX += (targetRotX - userData.currentRotX) * tiltSmoothing;
  userData.currentRotZ += (targetRotZ - userData.currentRotZ) * tiltSmoothing;
  
  // Apply clamped rotations
  body.rotation.x = Math.max(-maxPitchAngle, Math.min(maxPitchAngle, userData.currentRotX));
  body.rotation.z = Math.max(-maxRollAngle, Math.min(maxRollAngle, userData.currentRotZ));

  // Freestyle flip (#32): the somersault angle (userData.trickFlip, degrees,
  // + = frontflip/nose-down) rides ON TOP of the clamped jump/terrain tilt, so the
  // body rotates through the full flip while the underlying smoothed tilt state stays
  // sane for the landing. A completed flip is a multiple of 360° — visually identical
  // to no offset — so when the physics settles the trick on touchdown (trickFlip back
  // to 0) a stomped flip snaps seamlessly and only an under-rotated one visibly
  // rights itself (the landing the grade just charged for). Zero-trick frames add
  // nothing and are byte-identical to the clamped assignment above.
  //
  // JP-5 (§6.1): the rotation is applied at the model's COM pivot (userData.flipPivot,
  // a child group at the mass-weighted center, y ≈ 3.1) so a somersault orbits the
  // body's center of mass instead of the feet — and the ROOT keeps position/yaw,
  // so the follow camera (which reads the root) stays steady through the flip. The
  // legacy root-pitch fallback covers snowmen without the pivot (the headless test
  // fakes and any externally-built model); yaw spins are unaffected either way (the
  // body is stacked on the vertical axis, so base-yaw is already correct).
  const trickFlip = userData.trickFlip || 0;
  if (flipPivot) {
    // Assign (not accumulate): trickFlip is the absolute somersault angle, and it is
    // zeroed by the physics on landing, which also rights the pivot instantly.
    flipPivot.rotation.x = isInAir && trickFlip !== 0 ? trickFlip * (Math.PI / 180) : 0;
  } else if (isInAir && trickFlip !== 0) {
    snowman.rotation.x += trickFlip * (Math.PI / 180);
  }

  // Freestyle spin flair (#32): a spinning skier BANKS off-vertical into the whip
  // instead of turning like a stiff turntable — the cue that makes a big Expert spin
  // read as athletic and dynamic. Purely cosmetic: a roll proportional to the current
  // spin RATE (stashed above), smoothed so it eases in as the spin winds up and back to
  // level as it stops / on landing. Applied as a roll on the COM flip pivot so it
  // composes cleanly with any somersault AND leaves the ROOT — hence the follow camera,
  // which reads the root — perfectly steady; folded onto the root for the pivot-less
  // test fakes. Never touches physics, the trick grade, or rotation.y (the heading the
  // camera correction tracks), so the spin/camera continuity invariant is untouched.
  const SPIN_LEAN_MAX = 0.4;   // rad (~23°) of bank at a full-rate (360°/s) spin
  const SPIN_LEAN_GAIN = 3.5;  // rad of bank per rad/frame of spin (≈ max at full rate)
  const spinRate = userData.trickSpinRate || 0; // signed rad/frame
  const leanTarget = Math.max(-SPIN_LEAN_MAX, Math.min(SPIN_LEAN_MAX, spinRate * SPIN_LEAN_GAIN));
  let spinLean = userData.spinLean || 0;
  spinLean += (leanTarget - spinLean) * Math.min(1, delta * 8);
  if (Math.abs(spinLean) < 1e-4) spinLean = 0;
  userData.spinLean = spinLean;
  // On touchdown let the body finish the bank without taking the skis with it.
  if (flipPivot) {
    flipPivot.rotation.z = isInAir ? spinLean : 0;
    if (!isInAir && userData.bodyPose) body.rotation.z += spinLean;
  } else if (isInAir) snowman.rotation.z += spinLean;
}
