// @ts-check
// Follow a grab through physics, the airborne pose, ski flex and the shoulders.
// Measure contact between the actual mitten and the flexed ski, in world space.
const assert = require('node:assert/strict');
globalThis.window = /** @type {any} */ ({ location: { search: '' } });

(async () => {
  const THREE = await import('three');
  const { Physics } = await import('../src/player-state.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { POLE_LENGTH } = await import('../src/snowman/pole-pose.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const snowman = createSnowman(new THREE.Scene());
  const ud = snowman.userData;
  const { torso, leftArmGroup, rightArmGroup, leftSkiTail, rightSkiTail,
    leftMitten, rightMitten, leftPole, rightPole } = ud.parts;
  const grips = [[leftMitten, leftPole], [rightMitten, rightPole]];
  const where = part => part.getWorldPosition(new THREE.Vector3());
  const palm = new THREE.Vector3(), edge = new THREE.Vector3();
  // Only the last section of the ski counts. Compare the two rendered
  // surfaces rather than the wrist pivot, which is inside the mitten.
  function contactGap(mitten, tail) {
    const glove = mitten.geometry.getAttribute('position');
    const ski = tail.geometry.getAttribute('position');
    let gapSq = Infinity;
    for (let i = 0; i < ski.count; i++) {
      if (Math.abs(ski.getZ(i) + 2.36) > 0.27) continue;
      edge.fromBufferAttribute(ski, i).applyMatrix4(tail.matrixWorld);
      for (let j = 0; j < glove.count; j++) {
        palm.fromBufferAttribute(glove, j).applyMatrix4(mitten.matrixWorld);
        gapSq = Math.min(gapSq, palm.distanceToSquared(edge));
      }
    }
    return Math.sqrt(gapSq);
  }
  const shoulders = () => [leftArmGroup, rightArmGroup].map(arm => [arm.position.clone(), arm.scale.clone()]);
  const neutral = shoulders();
  const height = (_, z) => 0.15 * z;
  const player = Physics.createPlayerState(height);
  const dt = 1 / 60;
  const sides = new Set();

  for (const right of [false, true]) {
    Physics.resetPlayer(player, snowman, height, { initialize() {} });
    Flex.reset(snowman);
    Expression.reset(snowman);
    player.velocity.z = -16;
    let contacts = 0;
    let released = false;
    for (let tick = 0; tick < 150; tick++) {
      const spin = tick >= 1 && tick <= 60;
      const result = Physics.stepPlayer(player, {
        snowman, delta: dt, getTerrainHeight: height, getTerrainGradient: () => ({ x: 0, z: 0.15 }),
        getDownhillDirection: () => ({ x: 0, z: -1 }), tuning: getDifficultyConfig('expert').ski,
        controls: { left: spin && !right, right: spin && right, up: false, down: false,
          jump: tick === 0 || (tick >= 30 && (right || tick < 65)) },
        gameActive: true, treePositions: [], rockPositions: [], showGameOver: reason => assert.fail(reason)
      });
      const motion = { ...result, speed: result.currentSpeed, turnRate: result.turnLoad, tookOff: tick === 0 };
      Flex.update(snowman, dt, motion);
      Expression.update(snowman, dt, motion);
      snowman.updateMatrixWorld(true);
      for (const [mitten, pole] of grips) {
        const hand = where(mitten);
        const tip = pole.localToWorld(new THREE.Vector3(0, -POLE_LENGTH, 0));
        assert.ok(hand.distanceTo(where(pole)) < 1e-8, 'pole stays in the mitten');
        assert.ok(Math.abs(tip.distanceTo(hand) - POLE_LENGTH) < 1e-8, 'pole length at step ' + tick);
      }
      if (tick === 28) {
        const leading = torso.worldToLocal(where(right ? leftMitten : rightMitten));
        const trailing = torso.worldToLocal(where(right ? rightMitten : leftMitten));
        assert.ok(leading.z < 0 && trailing.z < 0 && leading.y < trailing.y - 0.1,
          'both arms tuck and counterbalance the spin before the grab');
      }
      const positive = ud.airLead === 1;
      const mitten = positive ? leftMitten : rightMitten;
      const tail = positive ? rightSkiTail : leftSkiTail;
      if (ud.airGrab >= 0.999) {
        sides.add(ud.airLead);
        const gap = contactGap(mitten, tail);
        assert.ok(gap < 0.08, 'mitten misses the lifted tail by ' + gap + ' at step ' + tick);
        contacts++;
      }
      if (contacts && result.isInAir && !ud.airGrab) {
        assert.deepEqual(shoulders(), neutral, 'release before touchdown');
        assert.ok(contactGap(mitten, tail) > 0.3, 'mitten clears the tail before touchdown');
        released = true;
      }
      if (result.justLanded) {
        assert.match(result.trickName, /GRAB/);
        assert.deepEqual(shoulders(), neutral, 'release both shoulders');
        break;
      }
    }
    assert.ok(contacts > 15, 'sustained contact through the rotation');
    assert.ok(released && !player.isInAir, 'released the grab and landed');
  }
  assert.equal(sides.size, 2, 'opposite spins lift opposite skis');
  console.log('Both Expert grab directions reach the moving tail and release on landing.');
})().catch(error => { console.error(error); process.exitCode = 1; });
