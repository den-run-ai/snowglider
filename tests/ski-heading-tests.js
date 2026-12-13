// @ts-check
// Replay the Blue take's key changes with the live terrain and the actual ski
// transforms. There are no pose or position samples in this fixture.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { Physics } = await import('../src/player-state.ts');
  const { signedTurnLoad } = await import('../src/snowman/physics.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { CANONICAL_WORLD_SEED, setWorldContext, rewindRunStreams } = await import('../src/run-context.ts');
  const { getTerrainHeight, getTerrainGradient, getDownhillDirection } = await import('../src/mountains/terrain.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const dt = 1 / 60;
  const g = /** @type {any} */ (globalThis);
  g.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };
  setWorldContext(CANONICAL_WORLD_SEED, false);
  rewindRunStreams(0);
  const snowman = createSnowman(new THREE.Scene());
  const player = Physics.createPlayerState(getTerrainHeight);
  const { velocity } = player;
  Physics.resetPlayer(player, snowman, getTerrainHeight, { initialize() {} });

  // Equal slopes in velocity space mean no bank, even under acceleration.
  assert.equal(signedTurnLoad(4, -8, { x: 6, z: -12 }, dt), 0);
  assert.equal(signedTurnLoad(0, 0, { x: 1, z: -2 }, dt), 0);
  assert.equal(signedTurnLoad(2, -5, { x: 3, z: -4 }, 0), 0);
  const right = signedTurnLoad(-0.02, -10, { x: 0.02, z: -10 }, dt);
  assert.ok(right > 0 && right < 1, 'short arc through the yaw wrap');
  assert.equal(signedTurnLoad(0.02, -10, { x: -0.02, z: -10 }, dt), -right);
  assert.ok(signedTurnLoad(5, -10, { x: 4, z: -10 }, dt) < 0, 'turning left while still traveling right');

  // Last tick (inclusive) of each input. The long traverse followed by a
  // reversal around tick 804 used to leave yaw nearly 79 degrees off travel.
  // Isolate handling from obstacle layout. The seeded course suite separately
  // requires finishes with actual trees, rocks and the avalanche enabled.
  const segments = /** @type {const} */ ([
    [89, 'u'], [131, 'lu'], [135, 'l'], [147, 'ld'], [264, 'ru'], [268, 'r'],
    [280, 'rd'], [326, 'lu'], [330, 'l'], [342, 'ld'], [348, 'ru'], [359, 'u'],
    [360, 'ru'], [430, 'u'], [494, 'r'], [500, 'rd'], [569, 'lu'], [633, 'l'],
    [639, 'ld'], [708, 'ru'], [772, 'r'], [778, 'rd'], [816, 'l'], [822, 'ld'],
    [852, 'lu'], [919, 'u']
  ]);
  const skiAxis = new THREE.Vector3();
  let tick = 0, peakYaw = 0, minSpeed = Infinity, changes = 0, lastSign = 0;
  const tuning = getDifficultyConfig('blue').ski;
  for (const [end, keys] of segments) {
    const controls = { left: keys.includes('l'), right: keys.includes('r'),
      up: keys.includes('u'), down: keys.includes('d'), jump: false };
    while (tick < end) {
      tick++;
      const result = Physics.stepPlayer(player, {
        snowman, delta: dt, controls, getTerrainHeight, getTerrainGradient, getDownhillDirection,
        gameActive: true, treePositions: [], rockPositions: [], tuning, showGameOver: reason => assert.fail(reason)
      });
      Flex.update(snowman, dt, {
        speed: result.currentSpeed, technique: result.technique, turnRate: result.turnLoad,
        isInAir: result.isInAir, justLanded: result.justLanded, landingForce: result.landingForce
      });
      assert.ok(!result.isInAir);
      if (tick < 90) continue;
      if (Math.abs(velocity.x) > 1 && Math.sign(velocity.x) !== lastSign) {
        changes++;
        lastSign = Math.sign(velocity.x);
      }
      minSpeed = Math.min(minSpeed, Math.hypot(velocity.x, velocity.z));
      // The ski frame follows terrain. Average the two visual axes to
      // exclude the intentional toe-in of the braking wedge.
      const { leftSki, rightSki } = snowman.userData;
      const mid = leftSki.getWorldDirection(skiAxis).clone().add(rightSki.getWorldDirection(skiAxis));
      const diff = Math.atan2(mid.x, mid.z) - Math.atan2(velocity.x, velocity.z);
      peakYaw = Math.max(peakYaw, Math.abs(Math.atan2(Math.sin(diff), Math.cos(diff))));
    }
  }
  const degrees = peakYaw * 180 / Math.PI;
  console.log('Blue reversals', { degrees, minKmh: minSpeed * 3.6, changes });
  assert.ok(changes >= 6, 'the run must actually link turns');
  assert.ok(degrees < 10, 'ski pair stays within 10° of the trajectory');
  assert.ok(minSpeed > 2, 'short edge checks should leave gliding speed');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
