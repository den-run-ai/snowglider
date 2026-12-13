// @ts-check
// Follow a grab through physics, the airborne pose, ski flex and the shoulders.
// Measure contact between the mitten and the flexed ski, in world space.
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
  const { leftArmGroup, rightArmGroup, leftSkiTail, rightSkiTail } = ud.parts;
  const { leftMitten, rightMitten, leftPole, rightPole, leftForearm, rightForearm } = ud.parts;
  const world = part => part.getWorldPosition(new THREE.Vector3());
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
      if (tick === 28) {
        const leading = right ? leftArmGroup : rightArmGroup;
        const trailing = right ? rightArmGroup : leftArmGroup;
        assert.ok((leading.rotation.y + trailing.rotation.y > 0) === right &&
          leading.rotation.z * trailing.rotation.z < 0 && Math.abs(leading.rotation.z) > 0.2,
          'both arms tuck and counterbalance the spin before the grab');
      }
      if (ud.airGrab > 0) {
        const positive = ud.airLead === 1;
        const arm = positive ? leftArmGroup : rightArmGroup;
        const elbow = positive ? leftForearm : rightForearm;
        const hand = positive ? leftMitten : rightMitten;
        const pole = positive ? leftPole : rightPole;
        const tail = positive ? rightSkiTail : leftSkiTail;
        const palm = world(hand);
        const tip = pole.localToWorld(new THREE.Vector3(0, -POLE_LENGTH, 0));
        const shaft = new THREE.Line3(palm, tip);
        assert.ok(world(pole).distanceTo(palm) < 1e-8, 'grip stays in the mitten');
        assert.ok(Math.abs(palm.distanceTo(tip) - POLE_LENGTH) < 1e-8, 'shaft length is preserved');

        const vertices = tail.geometry.getAttribute('position');
        tail.updateWorldMatrix(true, false);
        // Measure the ski in the actual mitten ellipsoid from arms.ts.
        const radii = new THREE.Vector3(0.31, 0.36, 0.39);
        const p = new THREE.Vector3(), q = new THREE.Vector3();
        let clearance = Infinity, closest = Infinity;
        for (let i = 0; i < vertices.count; i++) {
          p.fromBufferAttribute(vertices, i).applyMatrix4(tail.matrixWorld);
          clearance = Math.min(clearance, p.distanceTo(shaft.closestPointToPoint(p, true, q)));
          closest = Math.min(closest, hand.worldToLocal(p).divide(radii).length());
        }
        assert.ok(clearance > 0.10, 'pole clears the tail at step ' + tick + ': ' + clearance);
        if (ud.airGrab >= 0.999) {
          sides.add(ud.airLead);
          const up = world(elbow).sub(world(arm)), down = palm.sub(world(elbow));
          assert.ok(up.angleTo(down) > 0.15, 'elbow retains a bend');
          assert.ok(closest > 0.7 && closest < 1, 'palm meets the ski at step ' + tick + ': ' + closest);
          contacts++;
        }
      }
      if (contacts && result.isInAir && !ud.airGrab) {
        assert.deepEqual(shoulders(), neutral, 'release before touchdown');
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
