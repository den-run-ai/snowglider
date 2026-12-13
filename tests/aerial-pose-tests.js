// @ts-check
// Drive the real model and measure the ski meshes. Euler angles alone
// cannot tell whether a cross is visible or the shovels pass through snow.
const assert = require('node:assert/strict');

(async () => {
  let reduced = false;
  globalThis.window = /** @type {any} */ ({ location: { search: '' }, matchMedia: () => ({ matches: reduced }) });
  const THREE = await import('three');
  const { Physics } = await import('../src/player-state.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { landingTime } = await import('../src/snowman/flight.ts');
  const { setTerrainKickers, kickerRampHeight } = await import('../src/mountains/terrain.ts');
  const snowman = createSnowman(new THREE.Scene());
  const ud = snowman.userData;
  const { leftSki, rightSki, parts, skiFrame, bodyPose, flipPivot } = ud;
  const { leftSkiTip, rightSkiTip, leftSkiTail, rightSkiTail } = parts;
  const arms = [leftSkiTip, rightSkiTip, leftSkiTail, rightSkiTail];
  const dt = 1 / 60;
  const flat = () => 0;
  const player = Physics.createPlayerState(flat);
  const noInput = { up: false, left: false, down: false, right: false, jump: false };
  const reset = () => {
    Physics.resetPlayer(player, snowman, flat, { initialize() {} });
    Flex.reset(snowman);
    player.velocity.z = -16;
  };

  function step(controls, slope = 0, tier = 'expert') {
    const tookOff = !player.isInAir;
    const result = Physics.stepPlayer(player, {
      snowman, delta: dt, controls: { ...noInput, ...controls },
      getTerrainHeight: (_, z) => slope * (z + 15),
      getTerrainGradient: () => ({ x: 0, z: slope }), getDownhillDirection: () => ({ x: 0, z: -1 }),
      tuning: getDifficultyConfig(tier).ski, gameActive: true, treePositions: [], rockPositions: [],
      showGameOver: reason => assert.fail(reason)
    });
    Flex.update(snowman, dt, { ...result, speed: result.currentSpeed, turnRate: result.turnLoad, tookOff });
    snowman.updateMatrixWorld(true);
    return result;
  }

  const point = new THREE.Vector3();
  function minGap(slope) {
    let min = Infinity;
    for (const arm of arms) {
      const attr = arm.geometry.getAttribute('position');
      for (let i = 0; i < attr.count; i++) {
        point.fromBufferAttribute(attr, i).applyMatrix4(arm.matrixWorld);
        min = Math.min(min, point.y - slope * (point.z + 15));
      }
    }
    return min;
  }

  function checkCross() {
    // Project the two actual tips into their common frame. Each must
    // extend beyond the other binding. Tails remain on their own sides.
    const inv = skiFrame.matrixWorld.clone().invert();
    for (const [arm, sign, z] of /** @type {const} */ ([
      [leftSkiTip, 1, 3.4], [rightSkiTip, -1, 3.4], [leftSkiTail, -1, -2.8], [rightSkiTail, 1, -2.8]
    ])) {
      point.set(0, 0, z).applyMatrix4(arm.matrixWorld).applyMatrix4(inv);
      assert.ok(point.x * sign > 1, 'ski ends must form an X in the rider frame');
    }
    // Intersect actual triangle edges against the opposing shovel. The
    // air grab puts both skis at a different pitch from a plain flip.
    const ray = new THREE.Raycaster(), end = new THREE.Vector3();
    const attr = leftSkiTip.geometry.getAttribute('position');
    const index = leftSkiTip.geometry.getIndex();
    for (let i = 0; i < index.count; i++) {
      point.fromBufferAttribute(attr, index.getX(i)).applyMatrix4(leftSkiTip.matrixWorld);
      end.fromBufferAttribute(attr, index.getX(i % 3 === 2 ? i - 2 : i + 1)).applyMatrix4(leftSkiTip.matrixWorld);
      ray.far = end.distanceTo(point);
      ray.set(point, end.sub(point).normalize());
      assert.equal(ray.intersectObject(rightSkiTip).length, 0, 'ski meshes must clear each other');
    }
    const belly = parts.bottom.matrixWorld.clone().invert();
    for (const arm of arms) {
      const vertices = arm.geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        point.fromBufferAttribute(vertices, i).applyMatrix4(arm.matrixWorld).applyMatrix4(belly);
        assert.ok(point.length() > 1.95, 'the ski must stay outside the lower snowball');
      }
    }
  }

  for (const [label, input, slope] of /** @type {const} */ ([
    ['straight', {}, 0], ['backflip', { down: true }, 0], ['frontflip', { up: true }, 0.33],
    ['spin', { left: true }, 0.16], ['grab', { right: true, jump: true }, 0.15],
    ['combo', { left: true, up: true }, 0.15]
  ])) {
    reset();
    const takeoff = step({ jump: true }, slope);
    assert.ok(takeoff.isInAir && leftSki.rotation.y === 0, 'no cross on takeoff');
    let lastGap = Infinity, lastPitch = 0, hit = false, twist = 0;
    for (let tick = 1; tick < 150; tick++) {
      const result = step(tick <= 65 ? input : {}, slope);
      if (tick === 42) {
        if (label === 'straight') assert.ok(leftSki.position.z < rightSki.position.z, 'straight pop scissors');
        else checkCross();
      }
      assert.ok(Math.abs(skiFrame.rotation.y - twist) < 0.08, 'no foot twist snap');
      twist = skiFrame.rotation.y;
      if (result.justLanded) {
        assert.ok(lastGap > -0.04 && lastGap < 0.4, label + ' final airborne gap ' + lastGap);
        assert.ok(Math.abs(skiFrame.rotation.x - lastPitch) < 0.06, label + ' slope alignment');
        assert.equal(ud.airLead, 0);
        assert.equal(result.landingQuality, 'clean');
        hit = true;
        break;
      }
      lastGap = minGap(slope);
      lastPitch = skiFrame.rotation.x;
      if (tick > 60 && lastGap < 0.45 && result.verticalVelocity < 0) {
        assert.ok(Math.abs(leftSki.rotation.y) + Math.abs(rightSki.rotation.y) < 0.001, 'open before impact');
        assert.ok(bodyPose.scale.y > 0.98 && Math.abs(Math.sin(flipPivot.rotation.x)) < 0.02);
      }
    }
    assert.ok(hit, label + ' missing contact');
  }

  reset();
  step({ jump: true });
  for (let i = 0; i < 30; i++) step({});
  const before = leftSki.position.clone();
  step({ left: true });
  assert.ok(before.distanceTo(leftSki.position) < 0.05, 'a late spin cannot swap the lead foot instantly');

  // Reversing a spin through exactly zero must apply that last increment.
  reset();
  step({ jump: true });
  for (let i = 0; i < 45; i++) step(i < 15 ? { right: true } : { left: true });
  assert.ok(Math.abs(ud.trickCameraYaw + Math.PI / 2) < 1e-9);
  reset();
  for (const ski of [leftSki, rightSki]) {
    assert.equal(ski.position.z, 1);
    assert.equal(ski.rotation.x, 0);
  }
  assert.equal(ud.airTuck, 0);

  // No decorative cross on a non-freestyle tier or under reduced motion.
  // A deliberate Expert flip remains controllable in either motion setting.
  for (const tier of ['blue', 'expert']) {
    reduced = tier === 'expert';
    reset();
    step({ jump: true }, 0, tier);
    for (let i = 0; i < 42; i++) step({ up: true }, 0, tier);
    assert.equal(ud.airTuck, 0);
    assert.equal(!!ud.trickFlip, tier === 'expert');
  }
  reduced = false;

  setTerrainKickers([{ z: -19, length: 5, halfWidth: 5, height: 3 }]);
  try {
    reset();
    let loaded = 1;
    for (let tick = 0; tick < 30 && !player.isInAir; tick++) {
      step({});
      if (!player.isInAir) loaded = Math.min(loaded, bodyPose.scale.y);
    }
    assert.ok(player.isInAir && ud.freestyleAir && !ud.playerJump, 'automatic launch');
    assert.ok(loaded < 0.93 && bodyPose.scale.y > loaded, 'crouch before the lip and extend off it');
  } finally {
    setTerrainKickers(null);
  }

  // On a falling trajectory the time until contact depends on the runout.
  const pos = { x: 0, y: 2, z: 0 }, v = { x: 0, z: -16 };
  assert.ok(landingTime(pos, v, -8, 16, flat) < 0.22);
  assert.ok(landingTime(pos, v, -8, 16, (_, z) => 0.4 * z) > 0.3);
  setTerrainKickers([{ z: -3, length: 5, halfWidth: 5, height: 3 }]);
  try {
    assert.ok(landingTime(pos, v, 0, 16, kickerRampHeight) < 0.19,
      'anticipate a crest even with the end of the preview over the drop');
  } finally {
    setTerrainKickers(null);
  }
  console.log('Aerial ski separation, release, landing, camera, reset and reduced motion passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
