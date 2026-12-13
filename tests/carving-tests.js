// @ts-check
// Isolate steering from terrain deflection, wind and obstacles. Use the same
// fixed-step kernel and tier tunings that drive a complete descent.
const assert = require('node:assert/strict');

async function main() {
  const { stepSnowmanPhysics } = await import('../src/snowman/physics.ts');
  const { getDifficultyConfig } = await import('../src/difficulty.ts');
  const { fakeSnowman } = await import('./helpers/tier-descent.mjs');
  const dt = 1 / 60;

  function rider(speed, heading = 0, tier = 'blue', slope = 0) {
    const model = fakeSnowman();
    const pos = { x: 0, z: -15, y: -15 * slope };
    const velocity = { x: speed * Math.sin(heading), z: -speed * Math.cos(heading) };
    const { ski } = getDifficultyConfig(tier);
    function steer(direction, up = false) {
      const controls = { left: direction < 0, right: direction > 0, up, down: false, jump: false };
      const before = Math.atan2(velocity.x, -velocity.z);
      const { result } = stepSnowmanPhysics(model, dt, pos, velocity, false, 0, pos.y,
        0, 0, controls, 0, 0, 3, 0, (_x, z) => z * slope,
        () => ({ x: 0, z: slope }), () => ({ x: 0, z: -1 }), ski);
      assert.ok(!result.isInAir);
      const angle = Math.atan2(velocity.x, -velocity.z);
      return { angle, turn: angle - before, speed: Math.hypot(velocity.x, velocity.z),
        pressure: model.userData.edgePressure, technique: result.technique };
    }
    return steer;
  }

  // The edge turns the velocity vector. With no downhill force, speed after
  // drag is independent of whether the rider traverses into or out of a turn.
  const into = rider(9, 0.5)(1);
  const across = rider(9, -0.5)(1);
  assert.ok(into.turn > 0 && across.turn > 0);
  assert.ok(into.speed < 9 && Math.abs(into.speed - across.speed) < 1e-10);
  assert.equal(rider(0)(1).speed, 0, 'a stationary edge cannot power the skis');
  const radius = speed => speed * dt / rider(speed)(1).turn;
  assert.ok(radius(12) > 3 * radius(6), 'fast turns must open up under the same load');

  const carve = rider(14);
  const start = carve(1);
  const next = carve(1);
  assert.ok(start.turn > 0 && next.turn > start.turn, 'edge engages over multiple steps');
  for (let i = 0; i < 40; i++) carve(1);
  assert.equal(carve(1).technique, 'carve');
  const release = carve(-1);
  assert.equal(release.technique, 'parallel');
  assert.ok(release.turn > 0 && release.pressure < 0.75, 'old edge unloads before reversal');
  assert.ok(Math.abs(carve(-1).pressure) < 0.2, 'transfer passes through neutral');
  assert.ok(carve(-1).turn < 0, 'new edge responds within 50 ms');
  for (let i = 0; i < 20; i++) carve(0);
  assert.equal(carve(0).pressure, 0);
  assert.equal(carve(0).turn, 0, 'released skis travel straight on flat snow');

  for (const tier of ['bunny', 'blue', 'black', 'expert']) {
    const steer = rider(8, 0, tier, 0.32);
    for (const direction of [1, -1, 1, -1, 1, -1]) {
      let end;
      for (let i = 0; i < 60; i++) {
        end = steer(direction, true);
        assert.ok(Math.abs(end.turn) < 0.1 && Math.abs(end.angle) < 1.21,
          tier + ' must steer smoothly without reversing uphill');
        assert.ok(end.speed > 3, tier + ' must carry momentum across the fall line');
      }
      assert.ok(direction * end.angle > 0.15, tier + ' must link alternating arcs');
    }
  }
  console.log('Carving passed for four tiers, including energy, radius, reversals and release.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
