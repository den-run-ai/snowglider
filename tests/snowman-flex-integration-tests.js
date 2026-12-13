// @ts-check
// Measure the visible Three.js rig, including the ski base and hands. A scale
// change alone does not show that the shoulders, waist or hat actually moved.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applySnowmanPose } = await import('../src/snowman/pose.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const rider = createSnowman(new THREE.Scene());
  const { parts, skiFrame } = rider.userData;
  const { hips, torso, headGroup, bottom, middle, head, leftArmGroup, rightArmGroup } = parts;
  const flat = {
    pos: { x: 0, y: 0, z: 0 }, velocity: { x: 0, z: -20 }, delta: 1 / 60,
    getTerrainHeight: () => 0, isInAir: false, verticalVelocity: 0
  };
  const glide = { speed: 20, technique: 'glide', turnRate: 0, isInAir: false, justLanded: false, landingForce: 0 };
  const at = part => part.getWorldPosition(new THREE.Vector3());
  const hand = arm => arm.children[0].localToWorld(new THREE.Vector3(0, 2.5, 0));
  const skiEdges = part => {
    const attr = part.geometry.getAttribute('position');
    // Outer edges of the black base at the broad shovel shoulder.
    return [0, 5].map(edge => new THREE.Vector3()
      .fromBufferAttribute(attr, 11 * 6 + edge).applyMatrix4(part.matrixWorld).y);
  };

  rider.rotation.y = Math.PI;
  rider.userData.carveCharge = 1;
  for (const side of [-1, 1]) {
    for (let frame = 0; frame < 60; frame++) {
      const motion = { ...glide, technique: 'carve', turnRate: side };
      applySnowmanPose(rider, { ...flat, technique: 'carve', turnLoad: side });
      Flex.update(rider, flat.delta, motion);
      Expression.update(rider, flat.delta, motion);
      if (side === 1 && frame === 3) {
        // The gaze and hips have crossed over before the chest follows.
        assert.ok(headGroup.rotation.y < 0 && hips.rotation.z > 0 && torso.rotation.z > 0);
      }
    }
    rider.updateMatrixWorld(true);
    assert.ok(side * at(bottom).x > 0.25 && side * at(middle).x > 1 && side * at(head).x > 1.3);
    assert.ok(side * hips.rotation.z > 0 && side * torso.rotation.z < 0, 'counterbalance at the waist');
    assert.ok(side * headGroup.rotation.y < -0.1, 'look through the turn');
    assert.ok(side * (hand(leftArmGroup).z - hand(rightArmGroup).z) > 1, 'inside hand reaches forward');
    assert.ok(at(head).distanceTo(at(middle)) < 2.55, 'the neck stays seated');
    const verts = bottom.geometry.getAttribute('position');
    let minY = Infinity;
    for (let i = 0; i < verts.count; i++) {
      minY = Math.min(minY, new THREE.Vector3().fromBufferAttribute(verts, i).applyMatrix4(bottom.matrixWorld).y);
    }
    assert.ok(minY > -0.07 && minY < 0.03, 'banked lower ball rests at the soles');
    for (const shovel of [parts.leftSkiTip, parts.rightSkiTip]) {
      const edge = Math.min(...skiEdges(shovel));
      assert.ok(edge > -0.11 && edge < 0.03, 'loaded edge stays near the surface');
    }
  }

  // Start with unloaded skis in flight. A matching no-impact control cancels
  // breathing and isolates the visible effect of the landing springs.
  function sample(impact, seconds, fps = 60) {
    Flex.reset(rider);
    Expression.reset(rider);
    Flex.update(rider, 1, { ...glide, technique: 'air', isInAir: true });
    for (let i = 0; i < fps * seconds; i++) {
      Flex.update(rider, 1 / fps, { ...glide, justLanded: i === 0, landingForce: impact });
    }
    rider.updateMatrixWorld(true);
    const volume = bottom.scale.x * bottom.scale.y * bottom.scale.z;
    assert.ok(Math.abs(volume - 1) < 1e-10, 'lower ball preserves volume');
    assert.ok(Math.abs(skiEdges(parts.leftSkiTip)[0]) < 0.09, 'landing flex keeps the shovel planted');
    return [at(head).y, at(leftArmGroup).y, torso.rotation.x, parts.leftSkiTip.rotation.x, parts.leftSkiTail.rotation.x];
  }

  // Release the edges but continue along a diagonal. All lateral load
  // dissipates, despite the sustained 12 units/s across the mountain.
  for (let i = 0; i < 90; i++) {
    applySnowmanPose(rider, { ...flat, velocity: { x: 12, z: -16 }, technique: 'glide', turnLoad: 0 });
    Flex.update(rider, flat.delta, glide);
    Expression.update(rider, flat.delta, glide);
  }
  assert.ok(Math.abs(hips.rotation.z) + Math.abs(torso.rotation.z) + Math.abs(headGroup.rotation.y) < 1e-4);
  assert.ok(Math.abs(rider.worldToLocal(at(head)).x) < 0.001, 'head centred in a straight traverse');
  rider.updateMatrixWorld(true);
  const before = [rider.matrix.toArray(), skiFrame.matrixWorld.toArray()];
  const drop = (force, time) => sample(0, time)[0] - sample(force, time)[0];
  const early = sample(14, 0.05), relaxed = sample(0, 0.05);
  assert.ok(early[3] > relaxed[3] + 0.02 && early[4] < relaxed[4] - 0.015, 'both ski ends flex first');
  assert.ok(early[1] < relaxed[1] - 0.25 && early[2] > 0.2, 'chest folds and shoulders descend');
  assert.ok(drop(14, 0.1) > 0.5 && drop(14, 0.1) > 2 * drop(5, 0.1), 'harder impact compresses deeper');
  assert.ok(drop(14, 0.2) < drop(14, 0.1) && drop(14, 0.2) > 0.1, 'gradual recovery');
  assert.ok(drop(14, 0.4) < -0.02 && drop(14, 0.4) > -0.1, 'bounded rebound');
  assert.ok(Math.abs(drop(14, 1)) < 0.001, 'recovered within one second');
  assert.deepEqual(sample(25, 0.1), sample(1000, 0.1), 'extreme impact capped');
  for (const time of [1 / 6, 0.5]) {
    const reference = sample(16, time);
    for (const fps of [30, 144]) {
      assert.ok(sample(16, time, fps).every((value, i) => Math.abs(value - reference[i]) < 1e-9),
        'same compression and recovery at ' + fps + ' Hz');
    }
  }
  assert.deepEqual([rider.matrix.toArray(), skiFrame.matrixWorld.toArray()], before,
    'flex leaves camera tracking and terrain contact frames alone');
  sample(18, 0.1);
  Flex.reset(rider);
  assert.equal(torso.rotation.x, 0);
  assert.equal(hips.position.y, 0);
  assert.equal(bottom.scale.y, 1);
  console.log('Snowman turn articulation, ground contact, impact, recovery and reset passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
