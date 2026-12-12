// @ts-check
// A positive Euler pitch alone cannot prove that the visible skis point down
// the run. Measure the real loft against the same triangles used by physics.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { Physics } = await import('../src/player-state.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applySnowmanPose } = await import('../src/snowman/pose.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { getTerrainHeight, getTerrainGradient, getDownhillDirection, setTerrainCorridor, setTerrainKickers }
    = await import('../src/mountains/terrain.ts');
  const { courseLineFor } = await import('../src/course-line.ts');
  const { CANONICAL_WORLD_SEED, setRunSeed } = await import('../src/run-context.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const g = /** @type {any} */ (globalThis);
  g.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
  setRunSeed(CANONICAL_WORLD_SEED);

  const snowman = createSnowman(new THREE.Scene());
  const player = Physics.createPlayerState(getTerrainHeight);
  const { parts, skiFrame, bodyPose, flipPivot } = snowman.userData;
  const dt = 1 / 60;
  const reset = () => {
    Physics.resetPlayer(player, snowman, getTerrainHeight, { initialize() {} });
    Flex.reset(snowman);
    snowman.updateMatrixWorld(true);
  };
  for (const ball of [parts.head, parts.middle, parts.bottom]) {
    assert.ok(ball.castShadow && ball.receiveShadow, 'sun and forest shadows reach the three snowballs');
  }

  // At each longitudinal station the first and last of the six vertices
  // bound the black ski base. Exclude the intentionally lifted shovel and tail.
  function checkContact(height, tolerance) {
    snowman.updateMatrixWorld(true);
    for (const [arm, station] of /** @type {const} */ ([
      [parts.leftSkiTip, 11], [parts.rightSkiTip, 11],
      [parts.leftSkiTail, 8], [parts.rightSkiTail, 8],
      [parts.leftSkiTail, 19], [parts.rightSkiTail, 19]
    ])) {
      const attr = arm.geometry.getAttribute('position');
      for (const edge of [0, 5]) {
        const p = new THREE.Vector3().fromBufferAttribute(attr, 6 * station + edge).applyMatrix4(arm.matrixWorld);
        const gap = p.y - height(p.x, p.z);
        assert.ok(Math.abs(gap) < tolerance, 'grounded ski gap at station ' + station + ': ' + gap);
      }
    }
  }

  function checkWedge() {
    // Both inner edges must clear the centerline, including the broad shoulder
    // behind each rounded tip. Work in the ski frame to include the actual bend.
    const inv = skiFrame.matrixWorld.clone().invert();
    for (const [arm, sign] of /** @type {const} */ ([[parts.leftSkiTip, -1], [parts.rightSkiTip, 1]])) {
      const attr = arm.geometry.getAttribute('position');
      for (let i = 0; i < attr.count; i++) {
        const p = new THREE.Vector3().fromBufferAttribute(attr, i).applyMatrix4(arm.matrixWorld).applyMatrix4(inv);
        assert.ok(p.x * sign > 0.05, 'shovels must never intersect at full brake');
      }
    }
  }

  // Real Blue progression with a fixed clock and no obstacles.
  const heads = new Map();
  for (const technique of ['glide', 'tuck', 'snowplow']) {
    reset();
    checkContact(getTerrainHeight, 0.09);
    const controls = { up: technique === 'tuck', down: technique === 'snowplow', left: false, right: false, jump: false };
    for (let i = 0; i < 60; i++) {
      const result = Physics.stepPlayer(player, {
        snowman, delta: dt, controls, getTerrainHeight, getTerrainGradient, getDownhillDirection,
        gameActive: true, treePositions: [], rockPositions: [], tuning: getDifficultyConfig('blue').ski,
        showGameOver: reason => assert.fail(reason)
      });
      assert.equal(result.technique, technique);
      assert.equal(player.isInAir, false);
      Flex.update(snowman, dt, {
        speed: result.currentSpeed, technique, turnRate: player.velocity.x / result.currentSpeed,
        isInAir: false, justLanded: false, landingForce: 0
      });
      checkContact(getTerrainHeight, 0.09);
      if (controls.down) checkWedge();
    }
    const head = parts.head.getWorldPosition(new THREE.Vector3());
    heads.set(technique, snowman.position.z - head.z);
    if (controls.down) assert.ok(snowman.userData.leftSki.rotation.y > 0.2, 'braking still visibly wedges');
  }
  assert.ok(heads.get('tuck') > heads.get('glide') + 0.5 && heads.get('glide') > 0,
    'tuck moves the head further downhill than coasting');

  // The shovels and then the bindings overhang each Expert crest before
  // the root launches. Only the tails remain supported through the last step.
  const expert = getDifficultyConfig('expert');
  const line = courseLineFor(expert);
  setTerrainCorridor({ line, params: expert.terrain });
  setTerrainKickers(expert.features, line);
  try {
    assert.equal(expert.features.length, 3);
    for (const lip of expert.features) {
      reset();
      const x = line.laneX(lip.z), z = lip.z + 1;
      Object.assign(player.pos, { x, z, y: getTerrainHeight(x, z) });
      player.lastTerrainHeight = player.pos.y;
      player.velocity.z = -13;
      const controls = { up: true, down: false, left: false, right: false, jump: false };
      for (let tick = 0; tick < 10 && !player.isInAir; tick++) {
        const result = Physics.stepPlayer(player, {
          snowman, delta: dt, controls, getTerrainHeight, getTerrainGradient, getDownhillDirection,
          gameActive: true, treePositions: [], rockPositions: [], tuning: expert.ski,
          showGameOver: reason => assert.fail(reason)
        });
        Flex.update(snowman, dt, {
          speed: result.currentSpeed, technique: result.technique, turnRate: player.velocity.x / result.currentSpeed,
          isInAir: player.isInAir, justLanded: false, landingForce: 0
        });
        snowman.updateMatrixWorld(true);
        const label = 'lip ' + lip.z + ' at ' + player.pos.z;
        assert.ok(skiFrame.rotation.x < -0.25, label + ': point uphill through takeoff');
        assert.equal(player.isInAir, player.pos.z < lip.z, label);
        if (player.isInAir) break;
        for (const ski of [parts.leftSkiTail, parts.rightSkiTail]) {
          const attr = ski.geometry.getAttribute('position');
          for (const station of [8, 19]) {
            const edge = n => new THREE.Vector3().fromBufferAttribute(attr, 6 * station + n);
            const base = edge(0).lerp(edge(5), 0.5).applyMatrix4(ski.matrixWorld);
            const gap = base.y - getTerrainHeight(base.x, base.z);
            if (station === 8) assert.ok(Math.abs(gap) < 0.12, label + ': tail gap ' + gap);
            // The last ramp twists across the two skis. Allow a small
            // mismatch and permit the binding to lift clear after the crest.
            else assert.ok(gap > -0.18 && (base.z < lip.z || gap < 0.18), label + ': binding gap ' + gap);
          }
        }
      }
      assert.ok(player.isInAir && player.verticalVelocity > 0, 'missing launch at ' + lip.z);
    }
  } finally {
    setTerrainKickers(null);
    setTerrainCorridor(null);
  }

  // Enter a full wedge directly from the narrowest stance on either edge.
  // The skis should open their stance as the tips converge, never cross.
  for (const side of [-1, 1]) {
    reset();
    const turn = { pos: { x: 0, y: 0, z: 0 }, velocity: { x: side * 4, z: -12 },
      delta: dt, currentSpeed: 13, isInAir: false, verticalVelocity: 0, getTerrainHeight: () => 0 };
    for (let i = 0; i < 45; i++) {
      applySnowmanPose(snowman, { ...turn, technique: 'carve', steering: side });
    }
    assert.ok(parts.head.getWorldPosition(new THREE.Vector3()).x * side > 1, 'lean follows the turn');
    snowman.userData.plowCharge = 1;
    for (let i = 0; i < 45; i++) {
      applySnowmanPose(snowman, { ...turn, technique: 'snowplow', steering: 0 });
      snowman.updateMatrixWorld(true);
      checkWedge();
    }
  }

  // A cross slope cannot be handled by simply flipping the old X angle.
  // Check a full turn on a tilted plane plus an intentionally lagging root Y.
  const slope = (x, z) => 0.4 * x + 0.6 * z;
  const pos = Object.freeze({ x: 0, y: 0.09, z: 0 });
  function checkHeadings(sampleHeight) {
    for (let angle = 0; angle < 2 * Math.PI; angle += Math.PI / 8) {
      snowman.rotation.y = angle;
      const velocity = Object.freeze({ x: 12 * Math.sin(angle), z: 12 * Math.cos(angle) });
      applySnowmanPose(snowman, {
        pos, velocity, delta: dt, currentSpeed: 12, isInAir: false, verticalVelocity: 0,
        technique: 'glide', steering: 0, getTerrainHeight: sampleHeight
      });
      checkContact(slope, 0.06);
      assert.ok(Math.abs(snowman.rotation.y - angle) < 1e-9, 'terrain pitch cannot steer the camera');
      assert.deepEqual(snowman.position.toArray(), [0, 0.09, 0]);
    }
  }
  checkHeadings(slope);
  // At the exact lip a turn may put any corner over the drop. The skis
  // should still follow the same supporting plane at every heading.
  setTerrainKickers([{ ...expert.features[0], z: 0 }]);
  try {
    checkHeadings((x, z) => {
      assert.ok(z >= 0, 'sampled past the lip at z=' + z);
      return slope(x, z);
    });
  } finally {
    setTerrainKickers(null);
  }

  // Release the surface while airborne, then reacquire it in one step even
  // with an unfinished spin bank. An immediate restart must clear both layers.
  reset();
  const initial = [bodyPose.matrix.toArray(), skiFrame.matrix.toArray()];
  const state = { pos, velocity: { x: 0, z: -12 }, delta: dt, currentSpeed: 12, verticalVelocity: 2, steering: 0 };
  Object.assign(snowman.userData, { trickSpin: 90, trickFlip: 180 });
  applySnowmanPose(snowman, {
    ...state, isInAir: true, technique: 'air', getTerrainHeight: () => assert.fail('air sampled the ground')
  });
  assert.ok(Math.abs(flipPivot.rotation.x - Math.PI) < 1e-9 && flipPivot.rotation.z > 0);
  Object.assign(snowman.userData, { trickSpin: 0, trickFlip: 0 });
  applySnowmanPose(snowman, { ...state, isInAir: false, technique: 'glide', getTerrainHeight: slope });
  checkContact(slope, 0.06);
  reset();
  assert.deepEqual([bodyPose.matrix.toArray(), skiFrame.matrix.toArray()], initial);
  console.log('Snowman contact, Expert crests, tuck, brake clearance, shadow flags, cross slopes, air and reset passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
