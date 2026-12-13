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
  const { CANONICAL_WORLD_SEED, PHYSICS_VERSION, setWorldContext, rewindRunStreams,
    isHeadingTrial, getRunStamp } = await import('../src/run-context.ts');
  const { configureDailySession } = await import('../src/daily-session.ts');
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

  // #244: only an explicit practice world can opt in. Daily runs are also
  // flagged practice by the leaderboard, so check valid and malformed links.
  const trial = '?seed=17&heading=1';
  const daily = '?daily=2026-01-02&level=blue&cv=1&pv=' + PHYSICS_VERSION;
  for (const query of ['', '?heading=1', '?seed=17', '?seed=x&heading=1',
    trial + '&seed=18', trial + '&heading=0', trial + '&play=blue&via=share',
    daily + '&heading=1', daily + '&seed=17&heading=1']) {
    configureDailySession(trial);
    configureDailySession(query, new Date('2026-01-03'));
    assert.equal(isHeadingTrial(), false, query);
  }
  setWorldContext(CANONICAL_WORLD_SEED, false, true);
  assert.equal(isHeadingTrial(), false, 'a ranked world cannot enable the trial');

  // Controlled flat slope, real fixed-step movement + pose, no obstacles.
  function reset(search) {
    configureDailySession(search);
    rewindRunStreams(0);
    Physics.resetPlayer(player, snowman, () => 0, { initialize() {} });
    assert.equal(snowman.userData.skiHeading, undefined, 'fresh edges at restart');
    velocity.z = -10;
  }
  function step(direction, brake = false, jump = false) {
    const controls = { left: direction < 0, right: direction > 0, up: false, down: brake, jump };
    return Physics.stepPlayer(player, {
      snowman, delta: dt, controls, getTerrainHeight: () => 0, getTerrainGradient: () => ({ x: 0, z: 0 }),
      getDownhillDirection: () => ({ x: 0, z: -1 }), gameActive: true, treePositions: [], rockPositions: [],
      tuning: getDifficultyConfig('expert').ski, showGameOver: reason => assert.fail(reason)
    });
  }
  function turn(search, direction, brake = false) {
    reset(search);
    for (let i = 0; i < 20; i++) step(direction, brake);
    return { x: velocity.x, z: velocity.z, yaw: snowman.rotation.y, heading: snowman.userData.skiHeading };
  }
  const standard = turn('', 1);
  assert.deepEqual(turn('?heading=1', 1), standard);
  assert.deepEqual(turn('?seed=17', 1), standard);
  assert.deepEqual(turn(trial + '&play=blue&via=share', 1), standard, 'a shared course keeps normal steering');
  assert.deepEqual(turn(trial, 0), turn('?seed=17', 0), 'untouched coasting is identical');
  const held = turn(trial, 1);
  assert.equal(getRunStamp().practice, true);
  assert.ok(held.x > 0 && held.x < standard.x, 'momentum initially turns less than the tips');
  assert.ok(Math.abs(Math.hypot(held.x, held.z) - Math.hypot(standard.x, standard.z)) < 1e-10,
    'steering alone adds no energy or second skid tax');
  const slip = run => run.heading - Math.atan2(run.x, -run.z);
  assert.ok(slip(held) > 0.03 && Math.abs(held.heading + held.yaw - Math.PI) < 1e-8);
  assert.deepEqual(turn(trial, 1), held, 'replaying after a carve discards the old independent heading');
  assert.ok(Math.abs(slip(turn(trial, -1)) + slip(held)) < 1e-10, 'both edges behave symmetrically');
  const wedge = turn(trial, 1, true);
  assert.ok(slip(wedge) > slip(held) && slip(wedge) <= 0.26, 'steered braking permits a larger bounded skid');
  for (let i = 0; i < 60; i++) step(-1, true);
  assert.equal(snowman.userData.skiHeading, undefined, 'a stop releases both edges');

  turn(trial, 1);
  assert.ok(step(0, false, true).isInAir);
  assert.equal(snowman.userData.skiHeading, undefined);
  let landing;
  for (let i = 0; i < 180 && player.isInAir; i++) {
    landing = step(i < 30 ? 1 : 0);
    assert.equal(snowman.userData.skiHeading, undefined, 'takeoff slip cannot bias a spin or its landing');
  }
  assert.ok(landing?.justLanded && landing.trickName === '180', 'switch landing is still graded');
  assert.deepEqual(turn('', 1), standard, 'leaving practice restores the default kernel');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
