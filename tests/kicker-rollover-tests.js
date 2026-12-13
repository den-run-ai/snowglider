// @ts-check
// A slow Expert crest crossing stays grounded. The back of the skis is still
// resting on the ramp when the physics origin first moves over the lip.
const assert = require('node:assert/strict');

(async () => {
  const THREE = await import('three');
  const { Physics } = await import('../src/player-state.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { courseLineFor } = await import('../src/course-line.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { CANONICAL_WORLD_SEED, setRunSeed } = await import('../src/run-context.ts');
  const { getTerrainHeight, getTerrainGradient, getDownhillDirection, setTerrainCorridor, setTerrainKickers }
    = await import('../src/mountains/terrain.ts');
  globalThis.window = /** @type {any} */ ({ location: { search: '' }, matchMedia: () => ({ matches: false }) });
  setRunSeed(CANONICAL_WORLD_SEED);
  const expert = getDifficultyConfig('expert');
  const line = courseLineFor(expert);
  const delta = 1 / 60;
  const controls = { up: true, down: false, left: false, right: false, jump: false };
  const snowman = createSnowman(new THREE.Scene());
  const { skiFrame, parts: { bottom } } = snowman.userData;
  const vertices = bottom.geometry.getAttribute('position');
  const point = new THREE.Vector3();
  const player = Physics.createPlayerState(getTerrainHeight);

  setTerrainCorridor({ line, params: expert.terrain });
  setTerrainKickers(expert.features, line);
  try {
    assert.equal(expert.features.length, 3);
    for (const lip of expert.features) {
      for (const speed of [4.5, 6]) {
        Physics.resetPlayer(player, snowman, getTerrainHeight, { initialize() {} });
        Flex.reset(snowman);
        const x = line.laneX(lip.z), z = lip.z + 1;
        Object.assign(player.pos, { x, z, y: getTerrainHeight(x, z) });
        player.lastTerrainHeight = player.pos.y;
        player.velocity.z = -speed;
        let lastPitch;
        for (let tick = 0; tick < 60 && player.pos.z > lip.z - 2; tick++) {
          const result = Physics.stepPlayer(player, {
            snowman, delta, controls, getTerrainHeight, getTerrainGradient, getDownhillDirection,
            gameActive: true, treePositions: [], rockPositions: [], tuning: expert.ski,
            showGameOver: reason => assert.fail(reason)
          });
          assert.ok(!result.isInAir && !result.justLanded, 'a slow crossing cannot earn a jump');
          Flex.update(snowman, delta, {
            speed: result.currentSpeed, technique: result.technique, turnRate: result.turnLoad,
            isInAir: false, justLanded: false, landingForce: 0
          });
          const label = `lip ${lip.z}, speed ${speed}, z ${player.pos.z}`;
          // A one-step flip from the rising ramp to the drop was 67–79°.
          if (lastPitch !== undefined) {
            assert.ok(Math.abs(skiFrame.rotation.x - lastPitch) < 0.2, label + ': pitch snapped');
          }
          lastPitch = skiFrame.rotation.x;
          if (player.pos.z >= lip.z) continue;
          snowman.updateMatrixWorld(true);
          let gap = Infinity;
          for (let i = 0; i < vertices.count; i++) {
            point.fromBufferAttribute(vertices, i).applyMatrix4(bottom.matrixWorld);
            gap = Math.min(gap, point.y - getTerrainHeight(point.x, point.z));
          }
          // Permit the base to settle into the snow by less than a tenth of
          // the ball radius. The old fit buried up to a third of the radius.
          assert.ok(gap > -0.2, label + ': lower snowball gap ' + gap);
        }
        assert.ok(player.pos.z <= lip.z - 2, 'the tails must clear the crest');
      }
    }
    console.log('All three Expert ramps rolled over smoothly below launch speed.');
  } finally {
    setTerrainKickers(null);
    setTerrainCorridor(null);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
