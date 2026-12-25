// @ts-check
// camera-avalanche-tests.js — the avalanche view: the Auto chase framing, the
// hold-to-look-back pose and the release glance (src/camera-avalanche.ts), plus how
// the real Camera applies them. Pure math first, then the camera end to end.
//
// What these pin, in the player's terms:
//   - with a slide close, Auto rides HIGHER and no further back (the old pull-back
//     put the camera inside the powder), and none of it survives a restart;
//   - looking back swings round the rider, never through him, and letting go returns
//     exactly where the normal camera would have been;
//   - the release glance is well under a second, never starts while the player is
//     steering or an obstacle is close, and is abandoned at once when that changes.
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

let passed = 0;
function pass(name) {
  passed++;
  console.log(`PASS: ${name}`);
}
const near = (a, b, tolerance = 1e-9) => Math.abs(a - b) <= tolerance;

async function main() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://snowglider.ai/' });
  const g = /** @type {any} */ (globalThis);
  // Before any window exists the gate must be closed (Node, workers).
  const pure = await import('../src/camera-avalanche.ts');
  assert.equal(pure.releaseGlanceWanted(), false, 'no window: no glance');
  g.window = dom.window;
  g.document = dom.window.document;
  const THREE = await import('three');
  const { Camera } = await import('../src/camera.ts');
  const {
    avalancheChaseWeight, chaseFrameTargets, chaseSide, chaseShoulderYaw,
    CHASE_FAR, CHASE_NEAR, CHASE_PITCH, CHASE_SIDE, CHASE_MAX_YAW, CHASE_MAX_AUTOPITCH,
    lookBackPose, lookBackSide, stepLookBackWeight, LOOKBACK_RADIUS, LOOKBACK_HEIGHT,
    planGlance, glanceDuration, glanceHold, glanceLooking, laneObstacleEta, releaseGlanceWanted,
    GLANCE_IN, GLANCE_OUT, GLANCE_CANCEL_OUT, GLANCE_PENDING, GLANCE_FULL_ETA, GLANCE_MIN_ETA,
    GLANCE_ABORT_ETA, GLANCE_LANE_HALF_WIDTH, GLANCE_TREE_REACH,
  } = pure;

  // --- Chase profile (pure) -------------------------------------------------------
  assert.equal(avalancheChaseWeight(Infinity), 0);
  assert.equal(avalancheChaseWeight(NaN), 0, 'a non-finite distance reads as no slide');
  assert.equal(avalancheChaseWeight(CHASE_FAR), 0);
  assert.equal(avalancheChaseWeight(CHASE_FAR + 20), 0);
  assert.equal(avalancheChaseWeight(CHASE_NEAR), 1);
  assert.equal(avalancheChaseWeight(0), 1);
  assert.equal(avalancheChaseWeight(-5), 1);
  let previous = 0;
  for (let d = CHASE_FAR; d >= CHASE_NEAR; d -= 0.5) {
    const w = avalancheChaseWeight(d);
    assert(w >= previous - 1e-12 && w >= 0 && w <= 1, `chase weight rises as the slide closes (${d} m)`);
    previous = w;
  }
  // The slab releases about 25 m behind the rider: the chase must already be engaging.
  assert(avalancheChaseWeight(25) > 0.6, 'the chase is well under way at the release distance');
  pass('chase weight is 0 with no slide, 1 when it is close, monotonic and NaN-safe between');

  const danger = { zoom: 1.6, pitch: 0.1 };
  const calm = { zoom: 1.25, pitch: 0.1 };
  assert.deepEqual(chaseFrameTargets(danger, calm, 0), danger, 'no chase: the classic profile is untouched');
  const full = chaseFrameTargets(danger, calm, 1);
  assert(full.zoom <= calm.zoom + 1e-9, 'the full chase drops the classic pull-back');
  assert(near(full.pitch, CHASE_PITCH), 'the full chase lifts to the chase pitch');
  const half = chaseFrameTargets(danger, calm, 0.5);
  assert(half.zoom < danger.zoom && half.zoom > full.zoom && half.pitch > danger.pitch && half.pitch < full.pitch);
  const airborne = chaseFrameTargets({ zoom: 1.9, pitch: 0.8 }, { zoom: 1.7, pitch: 0.8 }, 1);
  assert(near(airborne.pitch, 0.8), 'a steeper situational pitch (a jump) is kept, never lowered');
  assert.deepEqual(chaseFrameTargets(danger, calm, NaN), danger, 'a NaN weight is no chase');
  assert(CHASE_PITCH <= CHASE_MAX_AUTOPITCH && CHASE_MAX_AUTOPITCH < 1.15, 'chase pitch stays inside the orbit pitch range');
  pass('chase targets trade the pull-back for overhead lift and never lower an existing lift');

  assert.equal(chaseSide(0.35, -9), 1, 'keeps the shoulder Auto already chose');
  assert.equal(chaseSide(-0.7, 9), -1);
  assert.equal(chaseSide(0, 4), 1, 'otherwise the outside of the course');
  assert.equal(chaseSide(0, -4), -1);
  assert(near(chaseShoulderYaw(0, 1, 1), CHASE_SIDE) && near(chaseShoulderYaw(0, -1, 1), -CHASE_SIDE));
  assert.equal(chaseShoulderYaw(0.35, 1, 0), 0.35, 'no chase: the clear-view yaw passes through');
  assert.equal(chaseShoulderYaw(0.7, 1, 1), CHASE_MAX_YAW, 'never wider than the clear-view seats');
  assert.equal(chaseShoulderYaw(-0.7, -1, 1), -CHASE_MAX_YAW);
  pass('the chase shoulder is stable, bounded and neutral without a slide');

  // --- Look-back pose (pure) ------------------------------------------------------
  const rider = { x: 3, y: 100, z: -40 };
  const base = { x: 3, y: 114, z: -20 };       // 20 m behind (uphill, +z), 14 m up
  const baseLook = { x: 3, y: 103, z: -44 };
  const ahead = Math.PI;                       // travelling toward -z
  const out = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 0 };
  lookBackPose(0, rider, base, baseLook, ahead, out);
  assert(near(out.x, base.x) && near(out.y, base.y) && near(out.z, base.z), 'weight 0 is the normal seat');
  assert(near(out.lookX, baseLook.x) && near(out.lookY, baseLook.y) && near(out.lookZ, baseLook.z));
  lookBackPose(1, rider, base, baseLook, ahead, out);
  assert(out.z < rider.z, 'the look-back seat is ahead (downhill) of the rider');
  assert(near(Math.hypot(out.x - rider.x, out.z - rider.z), LOOKBACK_RADIUS, 1e-6));
  assert(near(out.y - rider.y, LOOKBACK_HEIGHT, 1e-6));
  assert(out.lookZ > rider.z, 'and it aims back uphill, past the rider toward the slide');
  assert(Math.abs(out.x - rider.x) > 1, 'from one shoulder, so the rider does not hide the slide');
  let closest = Infinity;
  for (let w = 0; w <= 1.0001; w += 0.02) {
    lookBackPose(w, rider, base, baseLook, ahead, out);
    closest = Math.min(closest, Math.hypot(out.x - rider.x, out.z - rider.z));
    assert(Number.isFinite(out.x + out.y + out.z + out.lookX + out.lookY + out.lookZ));
  }
  assert(closest >= Math.min(20, LOOKBACK_RADIUS) - 1e-6, 'the sweep orbits the rider and never cuts through him');
  // A camera already off one shoulder sweeps round that same side (the short way).
  for (const side of [1, -1]) {
    const shoulder = { x: rider.x + side * 6, y: 114, z: -21 };
    lookBackPose(0.5, rider, shoulder, baseLook, ahead, out);
    assert(Math.sign(out.x - rider.x) === side, 'mid-sweep stays on the side it started from');
  }
  // A held shoulder survives the seat drifting across the rider's tail line: the
  // seat moves by the drift, not from one shoulder to the other.
  for (const side of /** @type {const} */ ([1, -1])) {
    assert.equal(lookBackSide(rider, { x: rider.x + side * 0.01, y: 114, z: -20 }, ahead), side);
    for (const w of [0.5, 1]) {
      const here = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 0 };
      const there = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 0 };
      lookBackPose(w, rider, { x: rider.x - 0.01, y: 114, z: -20 }, baseLook, ahead, here, side);
      lookBackPose(w, rider, { x: rider.x + 0.01, y: 114, z: -20 }, baseLook, ahead, there, side);
      assert(Math.hypot(here.x - there.x, here.z - there.z) < 0.05,
        `a held shoulder does not jump when the seat crosses the tail line (weight ${w})`);
      assert(Math.sign(here.x - rider.x) === Math.sign(there.x - rider.x));
      // Well past the tail line it still goes round the way it began.
      lookBackPose(w, rider, { x: rider.x + side * 8, y: 114, z: -20 }, baseLook, ahead, there, side);
      assert(Math.sign(there.x - rider.x) === Math.sign(here.x - rider.x));
    }
  }
  // Left to choose, the shoulder follows the seat (the look back's first frame).
  {
    const left = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 0 };
    const right = { x: 0, y: 0, z: 0, lookX: 0, lookY: 0, lookZ: 0 };
    lookBackPose(1, rider, { x: rider.x - 0.01, y: 114, z: -20 }, baseLook, ahead, left);
    lookBackPose(1, rider, { x: rider.x + 0.01, y: 114, z: -20 }, baseLook, ahead, right);
    assert(Math.sign(left.x - rider.x) === -Math.sign(right.x - rider.x));
  }
  // A seat directly above the rider has no direction of its own: still finite.
  lookBackPose(0.5, rider, { x: rider.x, y: 120, z: rider.z }, baseLook, ahead, out);
  assert(Number.isFinite(out.x + out.z));
  pass('look-back pose: normal seat at 0, a shoulder ahead of the rider at 1, an orbit in between');

  assert.equal(stepLookBackWeight(0, 1, 0.11, 0.22, 0.24), 0.5);
  assert.equal(stepLookBackWeight(0.9, 1, 1, 0.22, 0.24), 1, 'clamped at 1');
  assert(near(stepLookBackWeight(1, 0, 0.12, 0.22, 0.24), 0.5));
  assert.equal(stepLookBackWeight(0.2, 0, 1, 0.22, 0.24), 0, 'clamped at 0');
  assert.equal(stepLookBackWeight(1, 1, 1 / 60, 0.22, 0.24), 1, 'held at its goal it stays put');
  assert.equal(stepLookBackWeight(0, 0, 1 / 60, 0.22, 0.24), 0);
  assert.equal(stepLookBackWeight(0, 1, 0.001, 0, 0.24), 1, 'a zero duration cuts (reduced motion)');
  assert.equal(stepLookBackWeight(1, 0, 0.001, 0.22, 0), 0);
  assert.equal(stepLookBackWeight(0.4, 1, NaN, 0.22, 0.24), 0.4, 'a NaN frame time moves nothing');
  for (const hz of [30, 60, 144]) {
    let w = 0;
    for (let i = 0; i < Math.round(hz * 0.1); i++) w = stepLookBackWeight(w, 1, 1 / hz, 0.25, 0.25);
    assert(near(w, 0.4, 0.02), `the sweep covers the same ground per second at ${hz} Hz`);
  }
  pass('look-back weight moves at a constant rate, reverses mid-sweep, and is frame-rate independent');

  // --- Release glance (pure) ------------------------------------------------------
  assert.equal(planGlance(Infinity), 'full');
  assert.equal(planGlance(GLANCE_FULL_ETA), 'full');
  assert.equal(planGlance(GLANCE_FULL_ETA - 0.01), 'short');
  assert.equal(planGlance(GLANCE_MIN_ETA), 'short');
  assert.equal(planGlance(GLANCE_MIN_ETA - 0.01), 'skip');
  assert.equal(planGlance(0), 'skip');
  assert.equal(planGlance(NaN), 'skip', 'an unknown lane is not a clear lane');
  assert(glanceDuration('full') < 0.9, 'the whole glance is well under a second');
  assert(glanceDuration('short') < glanceDuration('full') && glanceDuration('short') < 0.7);
  assert.equal(glanceDuration('skip'), 0);
  assert(glanceLooking(0, 'full') && glanceLooking(GLANCE_IN + glanceHold('full') - 0.01, 'full'));
  assert(!glanceLooking(GLANCE_IN + glanceHold('full'), 'full') && !glanceLooking(0.1, 'skip'));
  // The clear time each plan needs covers the time it looks away, with room to react.
  assert(GLANCE_FULL_ETA - glanceDuration('full') > 2, 'two clear seconds remain after a full glance');
  assert(GLANCE_MIN_ETA - glanceDuration('short') > 1, 'a clear second remains after a short glance');
  assert(GLANCE_ABORT_ETA > GLANCE_CANCEL_OUT + 0.9, 'an abandoned glance is back with about a second to spare');
  assert(GLANCE_CANCEL_OUT < GLANCE_OUT && GLANCE_PENDING > GLANCE_IN);
  pass('glance plan: full / short / none by clear time ahead, all well under a second');

  const tree = (x, z, scale = 1) => ({ x, y: 0, z, scale });
  const rock = (x, z, size = 2) => ({ x, y: 0, z, size });
  assert.equal(laneObstacleEta(0, 0, 0, -10, [], []), Infinity, 'an empty lane is clear');
  assert.equal(laneObstacleEta(0, 0, 0, -10, null, undefined), Infinity);
  assert(near(laneObstacleEta(0, 0, 0, -10, [tree(0, -30)], []), 3), 'a tree 30 m ahead at 10 m/s is 3 s away');
  assert(near(laneObstacleEta(0, 0, 0, -10, [tree(0, -30)], [rock(1, -12)]), 1.2), 'the nearest obstacle wins');
  assert.equal(laneObstacleEta(0, 0, 0, -10, [tree(0, 30)], []), Infinity, 'obstacles behind do not count');
  assert.equal(laneObstacleEta(0, 0, 0, -10, [tree(GLANCE_LANE_HALF_WIDTH + GLANCE_TREE_REACH + 0.5, -20)], []), Infinity, 'outside the lane');
  assert(Number.isFinite(laneObstacleEta(0, 0, 0, -10, [tree(GLANCE_LANE_HALF_WIDTH + GLANCE_TREE_REACH - 0.5, -20)], [])), 'a tree widens its own lane');
  assert(Number.isFinite(laneObstacleEta(0, 0, 0, -10, [tree(GLANCE_LANE_HALF_WIDTH + GLANCE_TREE_REACH + 0.5, -20, 2)], [])), 'a bigger tree widens it further');
  assert.equal(laneObstacleEta(0, 0, 0, -10, [], [rock(GLANCE_LANE_HALF_WIDTH + 2.5, -20, 2)]), Infinity, 'a rock beside the lane');
  assert(Number.isFinite(laneObstacleEta(0, 0, 0, -10, [], [rock(GLANCE_LANE_HALF_WIDTH + 1.5, -20, 2)])), 'a rock widens the lane by its size');
  assert.equal(laneObstacleEta(0, 0, 0, -10, [tree(0, -200)], []), Infinity, 'beyond the scan distance');
  assert.equal(laneObstacleEta(0, 0, 0, 0, [tree(0, -5)], []), Infinity, 'a stopped rider reaches nothing');
  assert(near(laneObstacleEta(0, 0, 10, 0, [tree(40, 0)], []), 4), 'the lane follows travel, not the -z axis');
  pass('lane scan: time to the nearest tree or rock ahead in the rider\'s lane');

  // --- The gate ---------------------------------------------------------------------
  assert.equal(releaseGlanceWanted(), true, 'a real player gets the glance');
  dom.window.isTestMode = true;
  assert.equal(releaseGlanceWanted(), false, 'off under automation');
  dom.window.testHooks = { avalancheGlanceEnabled: true };
  assert.equal(releaseGlanceWanted(), true, 'a dedicated test opts back in');
  dom.window.matchMedia = () => /** @type {any} */ ({ matches: true });
  assert.equal(releaseGlanceWanted(), false, 'never under prefers-reduced-motion, even opted in');
  delete (/** @type {any} */ (dom.window)).matchMedia;
  delete dom.window.testHooks;
  dom.window.isTestMode = false;
  pass('glance gate: players yes; automation and reduced motion no; testHooks opts in');

  // --- The real camera --------------------------------------------------------------
  const player = new THREE.Vector3(0, 1000, -50);
  const velocity = { x: 0, z: -8 };
  const rotation = new THREE.Euler(0, Math.PI, 0);
  const flat = () => 0;
  function create(mode = 'auto') {
    const cam = new Camera(new THREE.Scene());
    if (mode !== 'auto') cam.setMode(/** @type {any} */ (mode));
    cam.initialize(player, rotation, velocity);
    cam.update(player, rotation, velocity, flat);
    return cam;
  }
  function run(cam, seconds, context = {}, hz = 60) {
    for (let i = 0; i < Math.round(hz * seconds); i++) {
      cam.update(player, rotation, velocity, flat, { ...context, frameDt: 1 / hz });
    }
  }
  const followDistance = (cam) => Math.hypot(cam.camera.position.x - player.x, cam.camera.position.z - player.z);

  // Chase: higher, on one shoulder, and no further back than the calm view.
  const calmCam = create(), chaseCam = create();
  run(calmCam, 4);
  run(chaseCam, 4, { avalancheDistance: 13 });
  assert(chaseCam.camera.position.y > calmCam.camera.position.y + 6, 'the chase rides well above the calm view');
  assert(followDistance(chaseCam) < followDistance(calmCam) + 0.5, 'and not further back, where the powder is');
  assert(Math.abs(chaseCam.camera.position.x - player.x) > 2, 'off one shoulder');
  assert(near(chaseCam.autoPitch, CHASE_PITCH, 0.02), 'Auto eased to the chase pitch');
  assert(chaseCam.zoom === 1 && chaseCam.orbitPitch === 0 && chaseCam.orbitYaw === 0,
    'the persisted manual zoom / orbit were never written');
  const farCam = create();
  run(farCam, 4, { avalancheDistance: CHASE_FAR + 10 });
  assert(Math.abs(farCam.autoPitch - calmCam.autoPitch) < 1e-9 && Math.abs(farCam.autoYaw) < 1e-9,
    'a distant slide adds no chase lift or shoulder');
  assert(farCam.autoZoom > calmCam.autoZoom + 1e-3, 'but it still widens out, as before');
  pass('Auto chase: above the powder on one shoulder, never further back, manual view untouched');

  // The chase is a transient: gone on restart, on leaving Auto, and when the slide passes.
  chaseCam.initialize(player, rotation, velocity);
  assert(chaseCam.autoPitch === 0 && chaseCam.autoZoom === 1 && chaseCam.autoYaw === 0, 'a restart re-seats on the neutral view');
  run(chaseCam, 4, { avalancheDistance: 13 });
  chaseCam.setMode('follow');
  assert(chaseCam.autoPitch === 0 && chaseCam.autoZoom === 1 && chaseCam.autoYaw === 0, 'leaving Auto drops the chase');
  const passedCam = create();
  run(passedCam, 4, { avalancheDistance: 13 });
  const sideWhileChasing = Math.sign(passedCam.autoYaw);
  run(passedCam, 6);
  assert(Math.abs(passedCam.autoPitch - calmCam.autoPitch) < 0.01 && Math.abs(passedCam.autoYaw) < 0.01,
    'once the slide is gone the view eases back');
  assert(sideWhileChasing !== 0);
  for (const mode of ['follow', 'orbit']) {
    const plain = create(mode), slide = create(mode);
    run(plain, 3);
    run(slide, 3, { avalancheDistance: 13 });
    assert(plain.camera.position.distanceTo(slide.camera.position) < 1e-9, `${mode} keeps the player's own framing`);
  }
  pass('the chase never outlives a restart, a mode change or the slide, and only Auto takes it');

  // Chase easing is frame-rate independent (the camera runs on the render frame).
  const at30 = create(), at144 = create();
  run(at30, 1.5, { avalancheDistance: 13 }, 30);
  run(at144, 1.5, { avalancheDistance: 13 }, 144);
  assert(Math.abs(at30.autoPitch - at144.autoPitch) < 0.01 && Math.abs(at30.autoYaw - at144.autoYaw) < 0.01,
    'the chase eases the same per second at 30 and 144 Hz');
  pass('chase easing does not depend on the refresh rate');

  // Look back: round to the front of the rider, then exactly back.
  const looker = create(), twin = create();
  run(looker, 2); run(twin, 2);
  looker.setLookBack(true);
  assert.equal(looker.isLookingBack(), true);
  run(looker, 0.11); run(twin, 0.11);
  const midWeight = looker.getLookBackWeight();
  assert(midWeight > 0.3 && midWeight < 0.7, 'the sweep is under way, not a cut');
  run(looker, 0.6); run(twin, 0.6);
  assert.equal(looker.getLookBackWeight(), 1);
  assert(looker.camera.position.z < player.z, 'held: the camera is ahead of the rider');
  const facing = new THREE.Vector3();
  looker.camera.getWorldDirection(facing);
  assert(facing.z > 0.5, 'and looks back up the hill');
  assert(twin.camera.position.z > player.z, 'the untouched twin is still behind him');
  looker.setLookBack(false);
  run(looker, 0.5); run(twin, 0.5);
  assert.equal(looker.getLookBackWeight(), 0);
  assert(looker.camera.position.distanceTo(twin.camera.position) < 1e-9,
    'released: exactly where the normal camera is (the smoothing never saw the look-back seat)');
  assert(looker.camera.quaternion.angleTo(twin.camera.quaternion) < 1e-9);
  assert(looker.zoom === 1 && looker.orbitYaw === 0 && looker.orbitPitch === 0, 'looking back is not a manual orbit');
  pass('hold to look back swings to the reverse angle and releases exactly onto the normal view');

  // Held through S-turns the look back keeps one shoulder. The normal seat's small
  // sideways lag used to re-pick the shoulder each frame and throw the camera across.
  for (const mode of ['follow', 'auto', 'orbit']) {
    for (const slide of mode === 'auto' ? [undefined, 40, 12] : [undefined]) {
      const cam = new Camera(new THREE.Scene());
      if (mode !== 'auto') cam.setMode(/** @type {any} */ (mode));
      const rider = new THREE.Vector3(0, 0, 0);
      const heading = new THREE.Euler(0, Math.PI, 0);
      const travel = { x: 0, z: -12 };
      cam.initialize(rider, heading, travel);
      let last = null, widest = 0, flips = 0, shoulder = 0;
      for (let frame = 0; frame < 900; frame++) {
        if (frame === 120) cam.setLookBack(true);
        travel.x = 8 * Math.sin((frame / 60) * 1.6);
        rider.x += travel.x / 60; rider.z += travel.z / 60;
        heading.y = Math.atan2(travel.x, travel.z);
        cam.update(rider, heading, travel, flat, { frameDt: 1 / 60, avalancheDistance: slide });
        if (frame < 150) continue; // past the sweep in
        const seat = { x: cam.camera.position.x - rider.x, z: cam.camera.position.z - rider.z };
        const side = Math.sign(seat.x * travel.z - seat.z * travel.x);
        if (last) {
          widest = Math.max(widest, Math.hypot(seat.x - last.x, seat.z - last.z));
          if (side !== shoulder) flips++;
        }
        last = seat; shoulder = side;
      }
      assert.equal(cam.getLookBackWeight(), 1);
      assert.equal(flips, 0, `${mode}: a held look back keeps its shoulder through turns`);
      assert(widest < 1, `${mode}: the held seat moves smoothly, largest step ${widest.toFixed(2)} m`);
    }
  }
  pass('a look back held through turns keeps one shoulder in Follow, Auto and Orbit');

  // Reduced motion: a cut, both ways.
  const cutter = create();
  run(cutter, 1);
  cutter.setLookBack(true, true);
  run(cutter, 1 / 60);
  assert.equal(cutter.getLookBackWeight(), 1, 'reduced motion cuts to the reverse angle');
  cutter.setLookBack(false, true);
  run(cutter, 1 / 60);
  assert.equal(cutter.getLookBackWeight(), 0, 'and cuts back');
  pass('reduced motion: look back cuts instead of sweeping');

  // Modes: Auto / Follow / Orbit honour it; First Person and the cinematic follows do not.
  for (const mode of ['follow', 'orbit']) {
    const cam = create(mode);
    run(cam, 1);
    cam.setLookBack(true);
    run(cam, 0.5);
    assert.equal(cam.getLookBackWeight(), 1, `${mode} looks back`);
    assert(cam.camera.position.z < player.z);
  }
  for (const mode of ['firstPerson', 'cameraman', 'drone']) {
    const cam = create(mode), same = create(mode);
    run(cam, 1); run(same, 1);
    cam.setLookBack(true);
    assert.equal(cam.isLookingBack(), false, `${mode} ignores the control`);
    cam.armAvalancheGlance();
    run(cam, 0.6, { avalancheDistance: 13 }); run(same, 0.6, { avalancheDistance: 13 });
    assert.equal(cam.getLookBackWeight(), 0);
    assert(cam.camera.position.distanceTo(same.camera.position) < 1e-9, `${mode} keeps its own framing`);
  }
  pass('look back works in Auto / Follow / Orbit; First Person, Cameraman and Drone keep their framing');

  // A held look-back does not survive a mode change or a restart.
  const holder = create();
  run(holder, 1);
  holder.setLookBack(true);
  run(holder, 0.5);
  holder.setMode('follow');
  assert.equal(holder.isLookingBack(), false);
  assert.equal(holder.getLookBackWeight(), 0, 'a mode change drops the look-back');
  holder.setLookBack(true);
  run(holder, 0.5);
  holder.initialize(player, rotation, velocity);
  assert.equal(holder.getLookBackWeight(), 0, 'a restart drops the look-back');
  assert(holder.camera.position.z > player.z, 'and re-seats behind the rider');
  holder.setLookBack(true);
  holder.resetView();
  assert.equal(holder.isLookingBack(), false, 'a view reset drops it too');
  pass('look back is dropped on mode change, restart and view reset');

  // Release glance: one short look back, then exactly the normal view again.
  const glancer = create(), steady = create();
  run(glancer, 2); run(steady, 2);
  glancer.armAvalancheGlance();
  let peak = 0, away = 0, total = 0;
  const hz = 120;
  for (let i = 0; i < hz * 1.5; i++) {
    glancer.update(player, rotation, velocity, flat, { frameDt: 1 / hz, avalancheDistance: 25 });
    steady.update(player, rotation, velocity, flat, { frameDt: 1 / hz, avalancheDistance: 25 });
    const w = glancer.getLookBackWeight();
    peak = Math.max(peak, w);
    if (w > 0) total += 1 / hz;
    if (w > 0.5) away += 1 / hz;
  }
  assert.equal(peak, 1, 'a clear lane gets the full glance');
  assert(total > 0.7 && total < 0.9, `the whole glance lasts ${total.toFixed(2)} s: well under a second`);
  assert(away < 0.65, `and looks away for ${away.toFixed(2)} s`);
  assert.equal(glancer.getLookBackWeight(), 0);
  assert(glancer.camera.position.distanceTo(steady.camera.position) < 1e-9, 'after the glance the view is exactly the normal one');
  pass('release glance: a full look back and return in under a second on a clear lane');

  // It never starts while the player is steering / braking / jumping, in the air,
  // stopped, or mid manual-view nudge; and the offer expires.
  for (const [why, context, setup] of /** @type {Array<[string, object, ((c: any) => void) | null]>} */ ([
    ['steering input', { steerInput: true }, null],
    ['airborne', { isInAir: true }, null],
    ['a manual view nudge', {}, (c) => c.orbit(0.2)],
  ])) {
    const cam = create();
    run(cam, 2);
    if (setup) setup(cam);
    cam.armAvalancheGlance();
    let seen = 0;
    for (let i = 0; i < 60 * (GLANCE_PENDING + 0.3); i++) {
      cam.update(player, rotation, velocity, flat, { frameDt: 1 / 60, ...context });
      if (setup) setup(cam);
      seen = Math.max(seen, cam.getLookBackWeight());
    }
    assert.equal(seen, 0, `no glance during ${why}`);
    run(cam, 1);
    assert.equal(cam.getLookBackWeight(), 0, `and the offer has expired after ${why}`);
  }
  const waiting = create();
  run(waiting, 2);
  waiting.armAvalancheGlance();
  run(waiting, 0.4, { steerInput: true });
  assert.equal(waiting.getLookBackWeight(), 0);
  run(waiting, 0.2);
  assert(waiting.getLookBackWeight() > 0, 'input released inside the window: the glance still happens');
  pass('the glance never starts over a manoeuvre, waits briefly for a clear moment, then gives up');

  // Any steering / brake / jump input abandons a running glance at once.
  const interrupted = create();
  run(interrupted, 2);
  interrupted.armAvalancheGlance();
  run(interrupted, GLANCE_IN + 0.1);
  assert.equal(interrupted.getLookBackWeight(), 1);
  run(interrupted, 1 / 60, { steerInput: true });
  assert(interrupted.getLookBackWeight() < 1, 'the first steering frame starts the return');
  run(interrupted, GLANCE_CANCEL_OUT, { steerInput: true });
  assert.equal(interrupted.getLookBackWeight(), 0, `the view is back within ${GLANCE_CANCEL_OUT} s`);
  run(interrupted, 1);
  assert.equal(interrupted.getLookBackWeight(), 0, 'and the glance does not resume');
  pass('steering abandons the glance at once and it does not come back');

  // Obstacles: close ahead means no glance, a nearer-than-comfortable one a short glance,
  // and one that comes close mid-glance abandons it.
  const obstacleAt = (seconds) => [{ x: player.x, y: 1000, z: player.z - Math.hypot(velocity.x, velocity.z) * seconds, scale: 1 }];
  const blocked = create();
  run(blocked, 2);
  blocked.armAvalancheGlance();
  let blockedPeak = 0;
  for (let i = 0; i < 60 * (GLANCE_PENDING + 0.3); i++) {
    blocked.update(player, rotation, velocity, flat, { frameDt: 1 / 60, treePositions: obstacleAt(GLANCE_MIN_ETA - 0.3) });
    blockedPeak = Math.max(blockedPeak, blocked.getLookBackWeight());
  }
  assert.equal(blockedPeak, 0, 'an obstacle close ahead: no glance at all');
  const shortened = create();
  run(shortened, 2);
  shortened.armAvalancheGlance();
  let shortTotal = 0;
  for (let i = 0; i < 120 * 1.5; i++) {
    shortened.update(player, rotation, velocity, flat, { frameDt: 1 / 120, rockPositions: [{ x: player.x, y: 1000, z: player.z - 8 * (GLANCE_MIN_ETA + 0.4), size: 2 }] });
    if (shortened.getLookBackWeight() > 0) shortTotal += 1 / 120;
  }
  assert(shortTotal > 0.3 && shortTotal < total - 0.1, `an obstacle a little further off shortens the glance (${shortTotal.toFixed(2)} s)`);
  const overtaken = create();
  run(overtaken, 2);
  overtaken.armAvalancheGlance();
  run(overtaken, GLANCE_IN + 0.05);
  assert.equal(overtaken.getLookBackWeight(), 1);
  run(overtaken, GLANCE_CANCEL_OUT + 1 / 60, { treePositions: obstacleAt(GLANCE_ABORT_ETA - 0.2) });
  assert.equal(overtaken.getLookBackWeight(), 0, 'an obstacle closing in mid-glance abandons it');
  pass('obstacles ahead skip, shorten or abandon the glance');

  // The glance is Auto-only, and a restart or mode change cancels an armed or running one.
  const follower = create('follow');
  run(follower, 1);
  follower.armAvalancheGlance();
  run(follower, 1);
  assert.equal(follower.getLookBackWeight(), 0, 'Follow never glances on its own');
  const restarted = create();
  run(restarted, 2);
  restarted.armAvalancheGlance();
  run(restarted, 0.2);
  assert(restarted.getLookBackWeight() > 0);
  restarted.initialize(player, rotation, velocity);
  run(restarted, 1);
  assert.equal(restarted.getLookBackWeight(), 0, 'a restart cancels the glance for good');
  const switched = create();
  run(switched, 2);
  switched.armAvalancheGlance();
  switched.setMode('orbit');
  run(switched, 1);
  assert.equal(switched.getLookBackWeight(), 0, 'a mode change cancels an armed glance');
  pass('the glance is Auto-only and never survives a restart or a mode change');

  // The glance timeline does not depend on the refresh rate.
  const timeline = (rate) => {
    const cam = create();
    run(cam, 2);
    cam.armAvalancheGlance();
    const samples = [];
    for (let i = 1; i <= rate; i++) {
      cam.update(player, rotation, velocity, flat, { frameDt: 1 / rate });
      if (i % (rate / 10) === 0) samples.push(cam.getLookBackWeight());
    }
    return samples;
  };
  const slow = timeline(30), fast = timeline(120);
  slow.forEach((w, i) => assert(Math.abs(w - fast[i]) < 0.14, `glance weight at ${(i + 1) / 10} s matches at 30 and 120 Hz`));
  pass('the glance runs on real seconds, not frames');

  console.log(`\ncamera-avalanche-tests: ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
