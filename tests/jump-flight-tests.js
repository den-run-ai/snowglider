// @ts-check
// Drive the shipped physics with independent plane solutions and measured landings.
const assert = require('node:assert/strict');
globalThis.window = /** @type {any} */ ({ location: { search: '' } });

(async () => {
  const { stepSnowmanPhysics } = await import('../src/snowman/physics.ts');
  const { BLUE_PHYSICS_TUNING: tuning } = await import('../src/difficulty.ts');
  const { Object3D } = await import('three');
  const gravity = tuning.airGravity;
  const coast = { up: false, left: false, right: false, down: false, jump: false };
  const near = (actual, expected, tolerance = 1e-8) =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} expected within ${tolerance} of ${expected}`);

  function rider({ slope = 0, forward = 16, x = 0, y = 0, airborne = false,
    vy = 0, elapsed = 0, dt = 1 / 60 } = {}) {
    const model = new Object3D();
    model.userData.carveCharge = model.userData.edgePressure = 1;
    const pos = { x: 0, y, z: 0 };
    const velocity = { x, z: -forward };
    const height = (_, z) => z * slope;
    let state = { isInAir: airborne, verticalVelocity: vy, airTime: elapsed,
      jumpCooldown: 0, lastTerrainHeight: 0, turnPhase: 0, currentTurnDirection: 0, turnChangeCooldown: 3 };
    function step(controls = {}) {
      const { result } = stepSnowmanPhysics(model, dt, pos, velocity, state.isInAir,
        state.verticalVelocity, state.lastTerrainHeight, state.airTime, state.jumpCooldown,
        { ...coast, ...controls }, state.turnPhase, state.currentTurnDirection, state.turnChangeCooldown,
        3, height, () => ({ x: 0, z: slope }), () => ({ x: 0, z: -1 }));
      assert.ok(pos.y >= height(pos.x, pos.z) - 1e-10, 'no below-surface frame');
      state = result;
      return result;
    }
    return { pos, velocity, data: model.userData, step };
  }

  // Walk across a natural drop in one tick and launch on the next. The
  // collision sample follows the low side, but takeoff retains the high side.
  for (const jump of [false, true]) {
    const model = new Object3D();
    const pos = { x: 0, y: 3, z: 0.1 };
    const velocity = { x: 0, z: -16 };
    const step = (previous, pressed) => stepSnowmanPhysics(model, 1 / 60, pos, velocity,
      false, 0, previous, 0, 0, { ...coast, jump: pressed }, 0, 0, 3, 3,
      (_, z) => z >= 0 ? 3 : 0, () => ({ x: 0, z: 0 }), () => ({ x: 0, z: -1 }));
    const crossing = step(3, false);
    assert.ok(pos.z < 0 && !crossing.result.isInAir);
    assert.equal(crossing.terrainHeightAtPosition, 0);
    assert.equal(pos.y, 0);
    assert.equal(crossing.result.lastTerrainHeight, 3);
    const launch = step(crossing.result.lastTerrainHeight, jump).result;
    assert.ok(launch.isInAir);
    assert.equal(model.userData.playerJump, jump);
    near(pos.y, 3 + (launch.verticalVelocity + 0.5 * gravity / 60) / 60);
  }

  // A launch must begin at this tick's actual snow surface. For a matched
  // approach the tangent shifts with inclination, including its sign.
  const launch = slope => {
    const r = rider({ slope, forward: 10, y: 0.15 });
    const step = r.step({ jump: true });
    assert.equal(step.technique, 'air');
    assert.equal(r.data.edgePressure, 0);
    assert.equal(r.data.carveCharge, 0);
    const lift = step.verticalVelocity + gravity / 60;
    near(r.pos.y, lift / 60 - 0.5 * gravity / 3600);
    return lift;
  };
  const flatLift = launch(0);
  near(launch(0.4), flatLift - 4);
  near(launch(-0.15), flatLift + 1.5);
  const fresh = rider({ airborne: true, vy: 8 });
  assert.equal(fresh.step().isInAir, true, 'leaving a lip at exactly ground height is not a landing');

  // Longitudinal speed and vertical motion must agree at different step sizes.
  // The old per-frame 1% drag left only 54.7% of horizontal speed after 1s.
  for (const hz of [30, 60, 120]) {
    const r = rider({ dt: 1 / hz, x: 4 });
    const popped = r.step({ jump: true });
    const lift = popped.verticalVelocity + gravity / hz;
    for (let tick = 1; tick < hz; tick++) r.step();
    near(r.pos.y, lift - 0.5 * gravity);
    near(r.velocity.z / -16, Math.exp(-0.05));
    near(r.velocity.x / 4, Math.exp(-0.05));
    near(-r.pos.z, 16 * (1 - Math.exp(-0.05)) / 0.05);
    let last = popped;
    for (let i = 0; !last.justLanded && i < 2 * hz; i++) last = r.step();
    assert.equal(last.justLanded, true);
    assert.equal(last.isInAir, false);
    assert.equal(last.landingQuality, 'clean');
    near(last.landingAirTime, 2 * lift / gravity, 4e-5);
    near(last.landingForce, lift, 0.001);
    near(r.pos.y, 0);
    assert.equal(last.airTime, 0);
    assert.equal(r.data.playerJump, false);
    assert.equal(r.step({ jump: true }).justLanded, false, 'only one touchdown impulse');
    assert.equal(r.step().landingForce, 0);
  }

  // Airborne steering trims a course, without adding speed to a held spin.
  const trim = rider({ forward: 8, y: 22, airborne: true });
  for (let tick = 0; tick < 60; tick++) trim.step({ right: true });
  assert.ok(trim.velocity.x > 0 && trim.velocity.z < 0);
  near(Math.hypot(trim.velocity.x, trim.velocity.z), 8 * Math.exp(-0.05));

  // Identical ungraded flights touching different slopes in the SAME frame.
  // Downhill contact should be gentler and carry more speed. Airtime is not
  // an impact surrogate and the grader must not award points for a passive pop.
  const contact = slope => {
    const r = rider({ airborne: true, slope, vy: -16, y: 0.08, elapsed: 0.9 });
    const hit = r.step();
    assert.ok(hit.justLanded && !hit.isInAir && hit.airScoreDelta === 0);
    assert.ok(hit.landingAirTime > 0.9 && hit.landingAirTime < 0.9 + 1 / 60);
    near(r.pos.y, r.pos.z * slope);
    near(hit.landingForce, (16 - 16 * slope) / Math.hypot(1, slope), 0.2);
    return { force: hit.landingForce, speed: -r.velocity.z };
  };
  const steep = contact(0.5), flat = contact(0);
  assert.ok(steep.force < flat.force && steep.speed > flat.speed);
  console.log('Ballistic flight, slope-aware pop and same-step touchdown passed at 30/60/120 Hz.');
})().catch(error => { console.error(error); process.exitCode = 1; });
