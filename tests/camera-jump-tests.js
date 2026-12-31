// @ts-check
// First-person framing, measured through the rendered PerspectiveCamera.
const assert = require('node:assert/strict');

async function main() {
  let reduced = false;
  const g = /** @type {any} */ (globalThis);
  g.window = { innerWidth: 1280, innerHeight: 720, matchMedia: () => ({ matches: reduced }) };
  const THREE = await import('three');
  const { Camera } = await import('../src/camera.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { courseLineFor } = await import('../src/course-line.ts');
  const terrain = await import('../src/mountains/terrain.ts');
  const height = terrain.getTerrainHeightUncached;
  const downhill = new THREE.Euler(0, Math.PI, 0);
  const velocity = { x: 0, z: -15 };
  const player = new THREE.Vector3(0, 100, -30);
  const cam = new Camera(new THREE.Scene());
  cam.setMode('firstPerson');
  cam.adjustZoom(1.4);
  const seat = cam.camera.position;
  function advance(seconds, air, hz = 60, travel = velocity) {
    for (let i = 0; i < Math.round(seconds * hz); i++) {
      cam.update(player, downhill, travel, height, { isInAir: air, frameDt: 1 / hz });
    }
  }

  // No designed ramp. Manual jumps and natural drops start at liftoff.
  cam.initialize(player, downhill, velocity);
  const head = seat.clone(), gaze = cam.camera.quaternion.clone();
  const poses = [30, 60, 144].map(hz => {
    cam.initialize(player, downhill, velocity);
    advance(1 / 6, true, hz);
    const opening = seat.clone();
    advance(0.5, true, hz);
    const wide = seat.clone();
    assert(opening.z > head.z && opening.z < wide.z && wide.y > head.y);
    advance(1 / 3, false, hz);
    const returning = seat.clone();
    assert(returning.z < wide.z && returning.z > head.z);
    advance(0.5, false, hz);
    assert(seat.equals(head) && cam.camera.quaternion.angleTo(gaze) < 1e-6);
    assert.equal(cam.mode, 'firstPerson');
    assert.equal(cam.zoom, 1.4);
    return [opening, wide, returning];
  });
  for (const pose of poses) pose.forEach((p, i) => assert(p.distanceTo(poses[0][i]) < 1e-8));
  assert.deepEqual(player.toArray(), [0, 100, -30]);
  assert.deepEqual(velocity, { x: 0, z: -15 });

  for (const reset of [
    () => cam.initialize(player, downhill, velocity),
    () => { cam.setMode('follow'); cam.setMode('firstPerson'); },
    () => cam.resetView(),
  ]) {
    advance(0.5, true);
    reset();
    advance(1 / 60, false);
    assert(seat.equals(head), 'stale first-person jump after a reset or mode switch');
  }
  reduced = true;
  advance(1, true);
  assert(seat.equals(head) && cam.camera.quaternion.angleTo(gaze) < 1e-6);
  reduced = false;
  console.log('PASS: first-person jump and recovery at 30/60/144 Hz, resets and reduced motion');

  const expert = getDifficultyConfig('expert');
  const line = courseLineFor(expert);
  terrain.setTerrainCorridor({ line, params: expert.terrain });
  terrain.setTerrainKickers(expert.features, line);
  try {
    for (const lip of expert.features) {
      const x = line.laneX(lip.z);
      const z = lip.z + 4;
      player.set(x + lip.halfWidth + 1, height(x + lip.halfWidth + 1, z), z);
      cam.initialize(player, downhill, velocity);
      const bypass = seat.clone();
      advance(0.5, false);
      assert(seat.equals(bypass), 'fast line beside the ramp moved the view');

      player.set(x, height(x, z), z);
      cam.initialize(player, downhill, velocity);
      const neutral = seat.clone();
      for (const travel of [{ x: 0, z: -6 }, { x: 0, z: 15 }, { x: 16, z: -6 }]) {
        advance(0.5, false, 60, travel);
        assert(seat.equals(neutral), 'slow, uphill or sideways approach moved the view');
      }
      // Entering the ramp in a carve. The skier straightens before takeoff.
      advance(1 / 6, false, 60, { x: 4.76, z: -6.31 });
      assert(seat.z > neutral.z, 'waiting for full downhill speed crops the skis at takeoff');
      for (const [width, screenHeight] of [[390, 844], [1280, 720]]) {
        cam.handleResize(width, screenHeight);
        cam.initialize(player, downhill, velocity);
        for (let i = 40; i > 0; i--) {
          const approachZ = lip.z + i * -velocity.z / 60;
          player.set(x, height(x, approachZ), approachZ);
          advance(1 / 60, false);
        }
        assert(seat.z > player.z + 8, 'camera must open before leaving the lip');
        player.set(x, height(x, lip.z) + 5, lip.z);
        advance(0.5, true);
        cam.camera.updateMatrixWorld();
        const landing = new THREE.Vector3(x, height(x, lip.z - 10), lip.z - 10);
        for (const point of [player.clone().add(new THREE.Vector3(0, 0, 3)),
          player.clone().add(new THREE.Vector3(0, 9.5, 0)), landing]) {
          const screen = point.project(cam.camera);
          assert(Math.abs(screen.x) < 0.95 && Math.abs(screen.y) < 0.95 && Math.abs(screen.z) < 1,
            'ski tails, crown and landing must all fit the jump view');
        }
        assert(seat.y >= height(seat.x, seat.z) + 5);
        const lowerPadTop = 0.60;
        cam.update(player, downhill, velocity, height, { isInAir: true, lowerPadTop });
        cam.camera.updateMatrixWorld();
        const feet = player.clone().project(cam.camera);
        assert((1 - feet.y) / 2 < lowerPadTop, 'touch pad covers the bindings');
      }
    }
  } finally {
    terrain.setTerrainKickers(null);
    terrain.setTerrainCorridor(null);
  }
  console.log('PASS: all three Expert jumps are framed in portrait and landscape');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
