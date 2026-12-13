// @ts-check
// Check the real grip and basket positions in the same order as the game loop.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applySnowmanPose } = await import('../src/snowman/pose.ts');
  const { POLE_LENGTH } = await import('../src/snowman/pole-pose.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const rider = createSnowman(new THREE.Scene());
  rider.rotation.y = Math.PI;
  const { parts, skiFrame } = rider.userData;
  rider.userData.carveCharge = 1;
  const where = part => part.getWorldPosition(new THREE.Vector3());
  const tip = pole => pole.localToWorld(new THREE.Vector3(0, -POLE_LENGTH, 0));
  const height = (x, z) => 0.32 * z + 0.08 * x;

  function sample(technique, turnRate, landing = false) {
    const dt = 1 / 60, isInAir = technique === 'air';
    const motion = { speed: 20, technique, turnRate, isInAir, justLanded: landing, landingForce: landing ? 20 : 0 };
    applySnowmanPose(rider, { technique, turnLoad: turnRate, isInAir, delta: dt,
      pos: { x: 0, y: isInAir ? 5 : 0, z: 0 }, velocity: { x: 0, z: -20 },
      getTerrainHeight: height, verticalVelocity: isInAir ? 6 : 0 });
    Flex.update(rider, dt, motion);
    Expression.update(rider, dt, motion);
    return [parts.leftPole, parts.rightPole].map((pole, i) => {
      const hand = where(i ? parts.rightMitten : parts.leftMitten);
      const end = tip(pole);
      assert.ok(hand.distanceTo(where(pole)) < 1e-8, 'grip stays in the mitten');
      assert.ok(Math.abs(end.distanceTo(hand) - POLE_LENGTH) < 1e-8, 'fixed length under compression and tuck');
      const clearance = end.y - height(end.x, end.z);
      assert.ok(clearance >= -1e-6, 'tip stays above the fitted snow plane');
      assert.ok(skiFrame.worldToLocal(end).z <= skiFrame.worldToLocal(hand).z + 1e-6, 'shaft trails the grip');
      return clearance;
    });
  }

  const arm = parts.leftArmGroup;
  const grip = () => arm.worldToLocal(where(parts.leftMitten));
  const neutral = grip();
  assert.equal(parts.leftMitten.geometry, parts.rightMitten.geometry);
  assert.equal(parts.leftPole.geometry, parts.rightPole.geometry);
  for (const turn of [-1, 1]) {
    const inside = turn > 0 ? 1 : 0;
    const contact = [];
    for (let i = 0; i < 80; i++) {
      const clearances = sample('carve', turn);
      if (clearances[inside] < 1e-6) contact.push(i);
      assert.ok(clearances[1 - inside] > 0.1, 'outside pole stays clear');
    }
    assert.ok(contact.length >= 1 && contact.length <= 5 && contact.at(-1) < 15, 'one brief tap on turn entry');
  }

  for (let i = 0; i < 60; i++) sample('tuck', 0);
  const tucked = where(parts.leftMitten);
  for (let i = 0; i < 60; i++) sample('air', 0);
  assert.ok(where(parts.leftMitten).y - 5 > tucked.y + 1, 'hands lift on takeoff');
  for (let i = 0; i < 50; i++) sample('glide', 0, i === 0);

  Flex.reset(rider);
  Expression.reset(rider);
  assert.equal(parts.leftForearm.rotation.x, 0);
  assert.equal(parts.leftPole.scale.y, 1);
  assert.ok(grip().distanceTo(neutral) < 1e-6, 'neutral reach restored');
  // With reduced motion, the bank still changes the height of each grip.
  const g = /** @type {any} */ (globalThis);
  const original = g.window;
  g.window = { matchMedia: () => ({ matches: true }) };
  try {
    for (let i = 0; i < 60; i++) {
      assert.ok(sample('carve', 1).every(y => y > 0.1), 'no taps in reduced motion');
    }
    assert.ok(grip().distanceTo(neutral) < 1e-6, 'reduced motion keeps arms neutral');
  } finally {
    if (original === undefined) delete g.window;
    else g.window = original;
  }
  console.log('Articulated skiing arms, grip attachment and sloped pole plants passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
