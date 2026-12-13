// @ts-check
// Follow a grab through physics, the airborne pose, ski flex and the shoulders.
// Measure contact between the actual twig and the flexed ski, in world space.
const assert = require('node:assert/strict');
globalThis.window = /** @type {any} */ ({ location: { search: '' } });

(async () => {
  const THREE = await import('three');
  const { Physics } = await import('../src/player-state.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const snowman = createSnowman(new THREE.Scene());
  const ud = snowman.userData;
  const { leftArmGroup, rightArmGroup, leftSkiTail, rightSkiTail } = ud.parts;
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
        assert.ok(leading.rotation.x < trailing.rotation.x - 0.3 && trailing.rotation.x < -1,
          'both arms tuck and counterbalance the spin before the grab');
      }
      if (ud.airGrab >= 0.999) {
        sides.add(ud.airLead);
        const positive = ud.airLead === 1;
        const arm = positive ? leftArmGroup : rightArmGroup;
        const tail = positive ? rightSkiTail : leftSkiTail;
        const twig = arm.children[0];
        assert.ok(twig instanceof THREE.Mesh && twig.geometry instanceof THREE.TubeGeometry);
        const tip = twig.localToWorld(twig.geometry.parameters.path.getPoint(1));
        const vertices = tail.geometry.getAttribute('position');
        tail.updateWorldMatrix(true, false);
        let gap = Infinity;
        const p = new THREE.Vector3();
        for (let i = 0; i < vertices.count; i++) {
          p.fromBufferAttribute(vertices, i).applyMatrix4(tail.matrixWorld);
          gap = Math.min(gap, p.distanceTo(tip));
        }
        assert.ok(gap < 0.08, 'branch misses the lifted ski by ' + gap + ' at step ' + tick);
        contacts++;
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
