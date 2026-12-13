// @ts-check
// Check the rendered contact surfaces after the entire pose stack, including
// cross-slope tilts, weight transfers, wind and a hard landing.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applySnowmanPose } = await import('../src/snowman/pose.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { Expression } = await import('../src/snowman-expression.ts');
  const rider = createSnowman(new THREE.Scene());
  const { parts, leftSki, rightSki } = rider.userData;
  const { bottom, hatBase, hatTop, scarfTail, scarfHem } = parts;
  const boots = [leftSki, rightSki].map(ski => {
    const boot = ski.getObjectByName('skiBoot');
    assert.ok(boot instanceof THREE.Mesh);
    return boot;
  });
  for (const arm of [parts.leftSkiTip, parts.leftSkiTail]) {
    const normals = arm.geometry.getAttribute('normal');
    assert.ok(normals.getZ(normals.count - 2) < -0.99 && normals.getZ(normals.count - 1) > 0.99,
      'front-sided ski caps face away from the loft');
  }
  const crownAnchor = new THREE.Vector3(0, 0.55, 0);
  const v = new THREE.Vector3();
  const m = new THREE.Matrix4();
  const local = new THREE.Matrix4();
  const dt = 1 / 60;
  rider.rotation.y = Math.PI;
  rider.userData.carveCharge = rider.userData.plowCharge = 1;
  const basePose = {
    pos: { x: 0, y: 0, z: 0 }, velocity: { x: 0, z: -15 }, delta: dt,
    getTerrainHeight: (x, z) => 0.42 * z + 0.18 * x
  };
  const steps = /** @type {const} */ (['glide', 'carve', 'parallel', 'snowplow', 'tuck', 'air', 'glide']);
  let minFold = Infinity, maxFold = -Infinity;
  for (const [step, technique] of steps.entries()) {
    for (let tick = 0; tick < 65; tick++) {
      const isInAir = technique === 'air';
      const turnLoad = technique === 'carve' ? 1 : technique === 'parallel' ? -1 : 0;
      const landed = tick === 0 && steps[step - 1] === 'air';
      applySnowmanPose(rider, { ...basePose, technique, turnLoad, isInAir, verticalVelocity: 8 - 0.25 * tick });
      const motion = { speed: 18, technique, turnRate: turnLoad, isInAir, justLanded: landed,
        landingForce: landed ? 20 : 0, windStream: -0.7, windSway: Math.sin(tick / 10) };
      Flex.update(rider, dt, motion);
      Expression.update(rider, dt, motion);
      rider.updateMatrixWorld(true);

      // A shaft leaning independently of the body must still seat inside
      // the snow. Measure actual vertices in the undeformed ball's space.
      local.copy(bottom.matrixWorld).invert();
      for (const boot of boots) {
        m.multiplyMatrices(local, boot.matrixWorld);
        const vertices = boot.geometry.getAttribute('position');
        let nearest = Infinity;
        for (let i = 0; i < vertices.count; i++) {
          nearest = Math.min(nearest, v.fromBufferAttribute(vertices, i).applyMatrix4(m).length());
        }
        assert.ok(nearest < 2, 'boot detached during ' + technique + ' at frame ' + tick + ': ' + nearest);
      }
      for (const [button, radius] of /** @type {const} */ ([
        [parts.button1, 1.5], [parts.button2, 1.5], [parts.button3, 2]
      ])) {
        assert.ok(Math.abs(button.position.length() - radius) < 1e-8, 'button sits on the sphere');
        assert.ok(v.set(0, 0, 1).applyQuaternion(button.quaternion).dot(button.position) > radius - 1e-8);
      }
      hatBase.worldToLocal(hatTop.getWorldPosition(v));
      assert.ok(v.distanceTo(crownAnchor) < 1e-8, 'crown and brim stay together');
      minFold = Math.min(minFold, scarfHem.rotation.x);
      maxFold = Math.max(maxFold, scarfHem.rotation.x);
    }
  }
  assert.ok(maxFold - minFold > 0.3, 'the hem flexes independently in the wind');
  assert.equal(scarfHem.parent, scarfTail);
  Flex.reset(rider);
  assert.equal(scarfHem.rotation.x, rider.userData.partBaseTransforms.scarfHem.rotation.x);
  console.log('Boot contact, buttons, hat and trailing scarf passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
