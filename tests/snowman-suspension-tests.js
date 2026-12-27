// @ts-check
// Measure the assembled rig after the hip constraint. Filtering bodyPose alone
// can look correct numerically while leaving the rendered head totally rigid.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applySnowmanPose, resetGroundPose } = await import('../src/snowman/pose.ts');
  const { fitGroundSkis } = await import('../src/snowman/ski-contact.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const rider = createSnowman(new THREE.Scene());
  const data = rider.userData;
  const { leftSki, rightSki, parts, bodyPose } = data;
  const y = part => part.getWorldPosition(new THREE.Vector3()).y;
  const flat = () => 0;
  function reset() {
    rider.position.set(0, 0, 0);
    rider.rotation.set(0, Math.PI, 0);
    data.currentRotX = data.currentRotZ = 0;
    resetGroundPose(rider, flat);
    Flex.reset(rider);
    Expression.reset(rider);
  }
  function sample(dt, height, technique = 'glide', accelerating = false, z = 0) {
    const isInAir = technique === 'air';
    const pos = Object.freeze({ x: 0, y: isInAir ? 3 : height(0, z), z });
    const motion = { technique, isInAir, speed: 18, justLanded: false, landingForce: 0, turnRate: 0 };
    applySnowmanPose(rider, { delta: dt, pos, velocity: { x: 0, z: -18 }, turnLoad: 0, isInAir,
      technique: /** @type {import('../src/snowman/index.ts').SkiTechnique} */ (technique),
      accelerating, verticalVelocity: 0, getTerrainHeight: height });
    Flex.update(rider, dt, motion);
    Expression.update(rider, dt, motion);
    assert.deepEqual(rider.position.toArray(), [pos.x, pos.y, pos.z]);
    return [y(parts.bottom), y(parts.head), y(parts.hips)];
  }

  const dt = 1 / 60;
  reset();
  // A narrow bump directly below just one waist, missed by the four
  // corners of the common support plane. Heading PI puts the left ski at +X.
  for (const side of [1, -1]) {
    const bump = (x, z) => side * x > 0.5 && Math.abs(z + 0.9) < 0.3 ? 0.12 : 0;
    sample(dt, bump);
    const [loaded, other] = side > 0 ? [leftSki, rightSki] : [rightSki, leftSki];
    const base = ski => ski.localToWorld(new THREE.Vector3(0, -0.03, -0.1)).y;
    assert.ok(Math.abs(base(loaded) - 0.12) < 1e-8 && Math.abs(base(other)) < 1e-8);
    // A second render at the same position cannot accumulate travel.
    fitGroundSkis(data, rider.position, rider.rotation.y, bump);
    assert.ok(Math.abs(base(loaded) - 0.12) < 1e-8);
    fitGroundSkis(data, { x: 0, y: 0, z: -0.5 }, rider.rotation.y, bump);
    assert.ok(Math.abs(base(loaded)) < 1e-8, 'sample at the displayed footprint');
  }

  // Match a reference run to subtract breathing, then raise both skis.
  // The lower ball follows partway, with less motion reaching the head.
  function step(fps, rise) {
    reset();
    for (let i = 0; i < fps / 2; i++) sample(1 / fps, flat);
    const first = sample(1 / fps, () => rise);
    let settled = first;
    for (let i = 1; i < fps; i++) settled = sample(1 / fps, () => rise);
    return { first, settled };
  }
  for (const fps of [30, 60, 120, 144]) {
    const control = step(fps, 0), bump = step(fps, 0.15);
    const lower = bump.first[0] - control.first[0], head = bump.first[1] - control.first[1];
    assert.ok(lower > 0 && lower < 0.11 && Math.abs(head) < lower, 'progressive suspension at ' + fps);
    assert.ok(Math.abs(bump.settled[1] - control.settled[1] - 0.15) < 0.001, 'settle without drift');
  }

  // Starting on a constant grade must not produce a false rebound.
  reset();
  const incline = (_, z) => 0.6 * z;
  for (let i = 0; i < 30; i++) {
    sample(dt, incline, 'glide', false, -18 * i * dt);
    const rest = 1 + 0.026 * Math.sin((i + 1) * dt * 6);
    assert.ok(Math.abs(parts.bottom.scale.y - rest) < 1e-9);
  }

  // The speed controller alternates quick taps and short steering
  // corrections. The game can still report every technique change.
  reset();
  for (let i = 0; i < 90; i++) sample(dt, incline, 'tuck', true);
  const pitch = bodyPose.rotation.x, fold = parts.torso.rotation.x;
  for (let i = 0; i < 120; i++) {
    const technique = ['tuck', 'parallel', 'glide'][Math.floor(i / 4) % 3];
    sample(dt, incline, technique, technique !== 'glide');
    assert.equal(data.technique, technique);
    assert.ok(bodyPose.scale.y < 0.865 && Math.abs(bodyPose.rotation.x - pitch) < 0.002);
    assert.ok(Math.abs(parts.torso.rotation.x - fold) < 0.002);
  }
  for (let i = 0; i < 60; i++) sample(dt, incline);
  assert.ok(bodyPose.scale.y > 0.99 && parts.torso.rotation.x < 0.01, 'release on sustained glide');
  sample(dt, flat, 'tuck', true);
  sample(dt, flat, 'snowplow');
  assert.equal(data.tuckGrace, 0);
  sample(dt, () => assert.fail('air sampled the ground'), 'air');
  assert.equal(data.bindingLift, 0);
  reset();
  assert.equal(data.groundTuck, 0);
  assert.equal(bodyPose.scale.y, 1);
  console.log('Independent boot contact, progressive suspension, steady slopes and tuck transitions passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
