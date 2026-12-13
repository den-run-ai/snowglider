// @ts-check
// Drive Expert's actual triangle-interpolated terrain through the real kernel.
// No forced height drops. Full-course obstacle and avalanche tests run separately.
const assert = require('node:assert/strict');
const g = /** @type {any} */ (globalThis);
g.window = { location: { search: '' }, matchMedia: () => ({ matches: false }) };

(async () => {
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { courseLineFor } = await import('../src/course-line.ts');
  const T = await import('../src/mountains/terrain.ts');
  const { Snowman } = await import('../src/snowman.ts');
  const { AIR_DRAG, LIP_MAX } = await import('../src/snowman/physics.ts');
  const { fakeSnowman, makeRng } = await import('./helpers/tier-descent.mjs');
  const { FIXED_DT: dt } = await import('../src/game/main-loop.ts');
  const config = getDifficultyConfig('expert');
  const line = courseLineFor(config);
  const coast = { left: false, right: false, up: false, down: false, jump: false };
  const tuck = { ...coast, up: true };
  const savedRandom = Math.random;

  function rider(x, z, forward, { lateral = 0, cooldown = 0, tuning = config.ski } = {}) {
    const model = fakeSnowman();
    const pos = { x, z, y: T.getTerrainHeight(x, z) };
    const velocity = { x: lateral, z: -forward };
    let state = { isInAir: false, verticalVelocity: 0, lastTerrainHeight: pos.y,
      airTime: 0, jumpCooldown: cooldown, turnPhase: 0, currentTurnDirection: 0, turnChangeCooldown: 3 };
    function step(input = coast) {
      const next = Snowman.updateSnowman(model, dt, pos, velocity, state.isInAir, state.verticalVelocity,
        state.lastTerrainHeight, state.airTime, state.jumpCooldown, input, state.turnPhase,
        state.currentTurnDirection, state.turnChangeCooldown, 3, T.getTerrainHeight,
        T.getTerrainGradient, T.getDownhillDirection, [], false, () => {}, [], undefined, tuning);
      state = next;
      return next;
    }
    return { pos, velocity, data: model.userData, step };
  }

  try {
    Math.random = makeRng(12345);
    T.setTerrainCorridor({ line, params: config.terrain });
    T.setTerrainKickers(config.features, line);
    assert.equal(config.features.length, 3);
    for (const lip of config.features) {
      const x = line.laneX(lip.z);
      for (const speed of [13, 15, 18, 20, 25]) {
        const label = `lip ${lip.z}, ${speed} m/s`;
        const { pos, velocity, data, step } = rider(x, lip.z + 1, speed);
        const release = rider(x, lip.z + 1, speed);
        let tookOff = false, landed = false;
        for (let frame = 0; frame < 240; frame++) {
          const previousZ = pos.z;
          const state = step(tuck); // keep Up pressed through touchdown
          const released = release.step(tookOff ? coast : tuck);
          if (state.isInAir) assert.equal(data.trickFlip, 0, label);
          if (pos.z >= lip.z) assert.ok(!state.isInAir, `${label}: early pop`);
          if (previousZ >= lip.z && pos.z < lip.z) {
            assert.ok(!tookOff && state.isInAir, `${label}: must launch on crossing`);
            assert.equal(state.technique, 'air');
            assert.equal(data.playerJump, false);
            assert.equal(data.freestyleAir, true);
            assert.equal(data.trickFlip, 0, 'the approach tuck should not start a flip');
            assert.ok(state.airTime > 0 && state.airTime <= dt);
            // Recover the airborne fraction independently from the end velocity
            // and traveled distance under linear air drag. The horizontal heading
            // remains unchanged from the intersection until the next input step.
            const distanceOverEndSpeed = (pos.z - lip.z) / velocity.z;
            const afterLip = Math.log1p(AIR_DRAG * distanceOverEndSpeed) / AIR_DRAG;
            const lipX = pos.x - velocity.x * distanceOverEndSpeed;
            assert.ok(Math.abs(state.airTime - afterLip) < 1e-9);
            const expectedY = T.getTerrainHeight(lipX, lip.z)
              + (state.verticalVelocity + 0.5 * config.ski.airGravity * afterLip) * afterLip;
            assert.ok(Math.abs(pos.y - expectedY) < 1e-9, 'start at crest height');
            assert.ok(state.verticalVelocity > 0 && state.verticalVelocity <= LIP_MAX);
            tookOff = true;
          }
          if (state.justLanded) {
            assert.ok(tookOff && !state.isInAir, `${label}: missing air phase`);
            assert.equal(pos.y, T.getTerrainHeight(pos.x, pos.z), `${label}: touchdown seated on terrain`);
            assert.ok(state.landingForce > 0 && state.landingAirTime > dt, label);
            assert.ok(state.landingQuality && state.landingQuality !== 'wipeout', label);
            assert.equal(state.landingQuality, released.landingQuality, label);
            assert.equal(state.airScoreDelta, released.airScoreDelta, label);
            assert.equal(state.trickName, null, 'held tuck grants no trick');
            assert.equal(data.freestyleAir, false);
            assert.equal(data.heldAtTakeoff, 0);
            assert.ok(!step().isInAir, `${label}: re-launched on landing`);
            landed = true;
            break;
          }
        }
        assert.ok(landed, `${label}: missing touchdown`);
      }
    }

    const lip = config.features[0];
    const z = lip.z;
    const x = line.laneX(z);
    const width = lip.halfWidth;
    // A step ending on the crest leaves it to the following step. Sideways
    // crossings use the intersection, even when both endpoints are outside.
    assert.equal(T.crossedKickerLip(x, z + 1, x, z), null);
    assert.equal(T.crossedKickerLip(x, z, x, z - 1).rise, lip.height);
    assert.equal(T.crossedKickerLip(x, z - 1, x, z + 1), null);
    assert.equal(T.crossedKickerLip(x - 8, z + 1, x + 8, z - 1).rise, lip.height);
    for (const sign of [-1, 1]) {
      const edge = x + sign * width;
      assert.equal(T.crossedKickerLip(edge, z, edge, z - 1), null);
      assert.equal(rider(edge + sign, z, 18).step().isInAir, false);
      assert.equal(rider(edge - sign, z, 18).step().isInAir, false, 'shoulder');
    }
    const center = rider(x, z, 14).step();
    const side = rider(x + width / 2, z, 14).step();
    assert.ok(side.isInAir && center.verticalVelocity > side.verticalVelocity, 'rise scales lift');
    assert.ok(rider(x, z, 18).step().verticalVelocity > center.verticalVelocity, 'speed scales lift');
    assert.equal(rider(x, z, 6).step().isInAir, false, 'slow approach');
    assert.equal(rider(x, z, 6, { lateral: 16 }).step().isInAir, false, 'side skid');
    assert.equal(rider(x, z, 16, { cooldown: 0.2 }).step().isInAir, false, 'cooldown');
    for (const tuning of [{ ...config.ski, autoJump: false }, { ...config.ski, lipLaunch: false }]) {
      assert.equal(rider(x, z, 16, { tuning }).step().isInAir, false);
    }
    const manual = rider(x, z, 16);
    assert.ok(manual.step({ ...coast, jump: true }).isInAir);
    assert.equal(manual.data.playerJump, true, 'manual jump has priority');
    const flip = rider(x, z, 16);
    flip.step({ ...tuck, jump: true });
    assert.ok(flip.data.trickFlip > 0, 'manual jump still accepts an immediate flip');
    const hop = rider(x, z, 16);
    assert.equal(hop.step({ ...coast, left: true, jump: true }).technique, 'hop');
    assert.equal(hop.data.freestyleAir, false);
    const grab = rider(x, z, 16);
    grab.step();
    grab.step({ ...coast, jump: true });
    assert.ok(grab.data.trickGrabbing, 'first midair grab must work');

    const turning = rider(x, z, 16);
    const approach = { ...tuck, right: true };
    assert.ok(turning.step(approach).isInAir);
    const initialX = turning.velocity.x;
    turning.step(approach);
    assert.ok(turning.velocity.x > initialX, 'air steering remains active');
    assert.equal(turning.data.trickSpin, 0);
    assert.equal(turning.data.trickFlip, 0);
    turning.step(tuck); // release steering only
    turning.step(approach);
    assert.ok(turning.data.trickSpin > 0, 'fresh steering starts a spin');
    assert.equal(turning.data.trickFlip, 0, 'holding Up still cannot flip');
    turning.step({ ...approach, down: true });
    assert.ok(turning.data.trickFlip < 0, 'fresh opposite button starts a backflip');
    turning.step();
    turning.step(tuck);
    turning.step(tuck);
    assert.ok(turning.data.trickFlip > 0, 're-pressed tuck starts a frontflip');

    // Reach the first lip from spawn using only the public steering/tuck inputs.
    const run = rider(0, -15, 3);
    let airborne = false, landed = false;
    for (let i = 0; i < 720; i++) {
      const { pos, velocity: v } = run;
      // Allow the edge to transfer through neutral before the next bend.
      const err = pos.x + 0.5 * v.x - line.laneX(pos.z + 0.95 * v.z);
      const before = pos.z;
      const state = run.step({ ...coast, left: err > 0.5, right: err < -0.5, up: !airborne && -v.z < 7.5 });
      if (!airborne && state.isInAir) assert.ok(before >= z && pos.z < z);
      if (state.justLanded) {
        assert.equal(state.landingQuality, 'clean');
        landed = true;
        break;
      }
      airborne = state.isInAir;
    }
    assert.ok(landed, 'Expert ramp must be reachable and landable from spawn');
    T.setTerrainKickers(null);
    assert.equal(rider(x, z, 16).step().isInAir, false, 'no stale lip after tier change');
    console.log('Expert kickers passed 15 centered launches and landings, a run from spawn and edge cases.');
  } finally {
    Math.random = savedRandom;
    T.setTerrainKickers(null);
    T.setTerrainCorridor(null);
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
