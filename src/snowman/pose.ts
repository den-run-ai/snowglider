// Snowman visual pose updates: ski wedge, heading, terrain tilt, jump tilt, and turn lean.
import * as THREE from 'three';
import { crossedKickerLip } from '../mountains/terrain.js';
import { fitGroundSkis, fitSkiFrame, BASE_CLEARANCE } from './ski-contact.js';
import { flipPitch, poseAirSkis, resetAirPose } from './air-pose.js';
import { landingTime, KICKER_MIN_FORWARD, KICKER_MIN_RISE } from './flight.js';
import { SKI_ROOT_Y, skiRootHeight } from './ski.js';
import { getSnowmanUserData } from './user-data.js';

import type { PlanarVelocity, PlayerPos, SkiTechnique, TerrainHeightFn } from './index.js';

interface SnowmanPoseState {
  delta: number;
  pos: PlayerPos;
  velocity: PlanarVelocity;
  isInAir: boolean;
  verticalVelocity: number;
  airTime?: number;
  surfaceY?: number;
  gravity?: number;
  lipLaunch?: boolean;
  technique: SkiTechnique;
  accelerating?: boolean;
  turnLoad: number;
  getTerrainHeight: TerrainHeightFn;
}

/** Seat the new run before its first render, even during a stationary intro. */
export function resetGroundPose(snowman: THREE.Object3D, height: TerrainHeightFn): void {
  const data = getSnowmanUserData(snowman);
  resetAirPose(data);
  data.groundTuck = data.tuckGrace = 0;
  const { bodyPose, skiFrame, flipPivot, leftSki, rightSki } = data;
  if (leftSki?.position.y !== undefined) leftSki.position.y = SKI_ROOT_Y;
  if (rightSki?.position.y !== undefined) rightSki.position.y = SKI_ROOT_Y;
  if (!bodyPose || !skiFrame || !flipPivot) return;
  fitGroundSkis(data, snowman.position, snowman.rotation.y, height);
  bodyPose.scale.y = 1;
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
    technique,
    turnLoad,
    getTerrainHeight
  } = state;

  const { skiFrame, flipPivot } = userData;
  const remaining = isInAir && skiFrame && state.gravity !== undefined
    ? landingTime(pos, velocity, verticalVelocity, state.gravity, getTerrainHeight) : Infinity;
  const landing = 1 - THREE.MathUtils.smoothstep(remaining, 0.035, 0.32);
  if (!isInAir && (userData.technique === 'air' || userData.technique === 'hop')) {
    // Even an abrupt impact on a rising face must start grounded and uncrossed.
    resetAirPose(userData);
  }

  // Show the current technique on the snowman: a snowplow forms a beginner ski
  // wedge ("pizza" — tips together, tails apart); a carve rolls the skis hard onto
  // their edges and draws them together (paired with a deep body lean below); a
  // skidded parallel turn keeps the skis flatter and brushing. Purely cosmetic; none
  // of this touches the physics.
  const turning = technique === 'carve' || technique === 'parallel';
  const grip = turning ? (userData.carveCharge ?? 0) : 0;
  // Steering takes precedence over 'tuck' in the HUD. Keep the posture
  // through a course correction or a short lift of the accelerator. Braking
  // and flight cancel the hold immediately. A loaded carve opens the stance.
  const active = !isInAir && technique !== 'snowplow';
  const wantsTuck = active && (state.accelerating ?? technique === 'tuck');
  const grace = userData.tuckGrace ?? 0;
  userData.tuckGrace = !active ? 0 : wantsTuck ? 0.09 : Math.max(0, grace - delta);
  const target = wantsTuck ? 1 - 0.65 * grip : 0;
  const elapsed = active && !wantsTuck ? Math.max(0, delta - grace) : delta;
  const previous = userData.groundTuck ?? 0;
  const tuck = userData.groundTuck = previous + (target - previous) * -Math.expm1(-(active ? 10 : 18) * elapsed);
  if (userData.leftSki && userData.rightSki) {
    const ls = userData.leftSki, rs = userData.rightSki;
    const lerp = 1 - Math.exp(-(isInAir ? 26 : 12) * delta);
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
    // Roll progressively as the trajectory bends. The turning load passes
    // through zero on a reversal, even with a button held throughout.
    const edge = turning ? turnLoad * (0.27 + 0.25 * grip) : 0;
    const tuckDraw = wantsTuck || userData.tuckGrace > 0 ? 0.22 : 0;
    const draw = Math.max(turning ? 0.08 + 0.30 * grip : 0, tuckDraw);
    const lbx = (userData.leftSkiBaseX ?? -1) + draw;
    const rbx = (userData.rightSkiBaseX ?? 1) - draw;
    ls.rotation.z += (edge - ls.rotation.z) * lerp;
    rs.rotation.z += (edge - rs.rotation.z) * lerp;
    // Clear any previous binding travel before the aerial pose takes over.
    if (ls.position.y !== undefined) ls.position.y = skiRootHeight(ls.rotation.z);
    if (rs.position.y !== undefined) rs.position.y = skiRootHeight(rs.rotation.z);
    ls.position.x += (lbx - ls.position.x) * lerp;
    rs.position.x += (rbx - rs.position.x) * lerp;
    if (isInAir && state.airTime !== undefined) poseAirSkis(userData, delta, state.airTime, remaining);
    userData.technique = technique;
  }

  // Update snowman position and rotation
  snowman.position.set(pos.x, pos.y, pos.z);
  
  // At rest the direction is undefined. Keep the last travel heading.
  if (userData.targetRotationY === undefined) {
    userData.targetRotationY = Math.PI; // Default facing downhill
    userData.currentRotX = 0;
    userData.currentRotZ = 0;
  }
  
  if (velocity.x * velocity.x + velocity.z * velocity.z > 0.25) {
    userData.targetRotationY = Math.atan2(velocity.x, velocity.z);
  }

  // During a freestyle spin the camera stays on the travel line while
  // the rider rotates independently. Apply each spin increment only once.
  const trickSpin = userData.trickSpin || 0;
  if (isInAir && (trickSpin !== 0 || userData.trickSpinApplied)) {
    const spinApplied = userData.trickSpinApplied || 0;
    const spinDeltaRad = (trickSpin - spinApplied) * (Math.PI / 180);
    snowman.rotation.y -= spinDeltaRad;
    userData.trickSpinApplied = trickSpin;
    // Bank from angular speed, including the final increment back through zero.
    userData.trickSpinRate = delta > 0 ? spinDeltaRad / delta : 0;
    // Camera-safe heading (#32, codex on PR #275): accumulate the same yaw so the
    // follow camera can add it back and stay behind the line of travel while the
    // model spins. Accumulated (not assigned) so a new spin launched while a prior
    // landing's correction is still easing out below continues smoothly from it.
    userData.trickCameraYaw =
      (userData.trickCameraYaw || 0) + spinDeltaRad;
  } else {
    userData.trickSpinApplied = 0;
    userData.trickSpinRate = 0;

    // Steer from the unspun heading. Ease a switch landing separately so
    // quick edge changes never whip the camera around a residual half-turn.
    const correction = userData.trickCameraYaw || 0;
    const heading = snowman.rotation.y + correction;
    const error = userData.targetRotationY - heading;
    const deltaYaw = Math.atan2(Math.sin(error), Math.cos(error));
    const follow = 1 - Math.exp(-22 * delta);
    const applied = THREE.MathUtils.clamp(deltaYaw * follow, -4 * delta, 4 * delta);
    let residual = Math.atan2(Math.sin(correction), Math.cos(correction));
    residual -= THREE.MathUtils.clamp(residual * (1 - Math.exp(-3 * delta)), -3 * delta, 3 * delta);
    if (Math.abs(residual) < 1e-3) residual = 0;
    userData.trickCameraYaw = residual;
    snowman.rotation.y = heading + applied - residual;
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
      crouchTarget -= technique === 'snowplow' ? 0.10 * plowCharge : 0.14 * tuck;
      // Load on the approach to an actual launchable crest. A tap elsewhere
      // still takes off immediately, and a slow roll-over stays planted.
      if (state.lipLaunch && -velocity.z > KICKER_MIN_FORWARD && skiFrame) {
        const lip = crossedKickerLip(pos.x, pos.z, pos.x + velocity.x * 0.32, pos.z + velocity.z * 0.32);
        if (lip && lip.rise > KICKER_MIN_RISE) {
          const eta = (lip.z - pos.z) / velocity.z;
          crouchTarget -= 0.13 * (1 - THREE.MathUtils.smoothstep(eta, 0.07, 0.32));
        }
      }
    } else {
      crouchTarget -= 0.13 * (userData.airTuck ?? 0) + 0.07 * (userData.airGrab ?? 0);
    }
    body.scale.y += (crouchTarget - body.scale.y) * -Math.expm1(-(isInAir ? 15 : 8) * delta);
  }

  // Pitch with the flight, then reach for the actual slope with the skis
  // before the body settles. Keep the first part of a launch tangent to
  // its ramp, including a fractional step taken at the lip.
  const jumpTilt = THREE.MathUtils.clamp(-verticalVelocity * 0.025, -0.4, 0.5);
  if (userData.bodyPose && skiFrame && flipPivot) {
    const pivotY = flipPivot.position.y;
    if (isInAir) {
      const ease = -Math.expm1(-8 * Math.min(delta, state.airTime ?? delta));
      const pitch = THREE.MathUtils.lerp(skiFrame.rotation.x, jumpTilt, ease);
      const roll = skiFrame.rotation.z * (1 - ease);
      skiFrame.position.y = -pivotY - BASE_CLEARANCE;
      if (landing > 0 && state.surfaceY !== undefined) {
        // Evaluate the support plane at the footprint below the skier.
        // Subtract only the ski clearance here, never the height of the jump.
        const foot = { x: pos.x, y: state.surfaceY, z: pos.z };
        const twist = skiFrame.rotation.y;
        fitSkiFrame(skiFrame, foot, snowman.rotation.y, pivotY, getTerrainHeight);
        skiFrame.rotation.y = twist;
        skiFrame.rotation.x = THREE.MathUtils.lerp(pitch, skiFrame.rotation.x, landing);
        skiFrame.rotation.z = THREE.MathUtils.lerp(roll, skiFrame.rotation.z, landing);
        skiFrame.position.y = THREE.MathUtils.lerp(-pivotY - BASE_CLEARANCE, skiFrame.position.y, landing);
      } else {
        skiFrame.rotation.x = pitch;
        skiFrame.rotation.z = roll;
      }
      userData.bindingLift = 0;
      body.position.y = skiFrame.position.y + BASE_CLEARANCE;
    } else {
      fitGroundSkis(userData, pos, snowman.rotation.y, getTerrainHeight);
    }
    body.rotation.y = -0.17 * (userData.airLead ?? 0) * (userData.airTuck ?? 0);
  }

  // Inclination responds to the acceleration across the skis. A diagonal
  // traverse has zero lateral load regardless of its velocity along world X.
  const tuckLean = 0.28 * tuck;
  const maxPitchAngle = 0.42 + 0.08 * tuck;
  const maxRollAngle = 0.42;
  const slopeTilt = (skiFrame?.rotation.x ?? 0) * 0.6;
  const targetRotX = isInAir ? THREE.MathUtils.lerp(jumpTilt, slopeTilt, landing) : slopeTilt + tuckLean;
  // Downhill, positive local Z roll leans the head toward world +X.
  // Only a small share of the ski frame's cross-slope cant reaches the torso.
  const targetRotZ = (skiFrame?.rotation.z ?? 0) * 0.24 + turnLoad * (0.19 + 0.17 * grip);
  const tiltSmoothing = 1 - Math.exp(-(isInAir ? 6 : 10) * delta);

  // Use lerp for smooth rotation
  userData.currentRotX = userData.currentRotX || 0;
  userData.currentRotZ = userData.currentRotZ || 0;
  
  // Smoothly transition current rotations toward target
  userData.currentRotX += (targetRotX - userData.currentRotX) * tiltSmoothing;
  userData.currentRotZ += (targetRotZ - userData.currentRotZ) * tiltSmoothing;
  
  // Apply clamped rotations
  body.rotation.x = Math.max(-maxPitchAngle, Math.min(maxPitchAngle, userData.currentRotX));
  body.rotation.z = Math.max(-maxRollAngle, Math.min(maxRollAngle, userData.currentRotZ));

  // Rotate about the centre of mass. Cosmetic tuck timing and the final
  // extension never change the input angle the landing judge will consume.
  const pitch = isInAir ? flipPitch(userData.trickFlip || 0, landing) : 0;
  if (flipPivot) flipPivot.rotation.x = pitch;
  else if (isInAir) snowman.rotation.x += pitch;

  const spinRate = userData.trickSpinRate || 0;
  const leanTarget = THREE.MathUtils.clamp(spinRate / (2 * Math.PI), -1, 1) * 0.4;
  let spinLean = userData.spinLean || 0;
  spinLean += (leanTarget - spinLean) * -Math.expm1(-8 * delta);
  if (Math.abs(spinLean) < 1e-4) spinLean = 0;
  userData.spinLean = spinLean;
  // Move the last of the spin bank into the torso as the skis level out.
  if (flipPivot) {
    flipPivot.rotation.z = isInAir ? spinLean * (1 - landing) : 0;
    if (userData.bodyPose) body.rotation.z += spinLean * (isInAir ? landing : 1);
  } else if (isInAir) snowman.rotation.z += spinLean;
}
