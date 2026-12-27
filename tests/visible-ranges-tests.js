// @ts-check
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { limitTerrainRows, trimTreeDraw } = await import('../src/mountains/visible-ranges.ts');
  const ground = new THREE.Mesh(new THREE.PlaneGeometry(100, 180, 50, 90), new THREE.MeshStandardMaterial());
  ground.geometry.rotateX(-Math.PI / 2);
  ground.position.set(1, 2, -20);
  ground.updateMatrixWorld();
  limitTerrainRows(ground, 51);
  const view = new THREE.PerspectiveCamera(62, 1.7, 0.1, 150);
  const light = new THREE.OrthographicCamera(-15, 15, 15, -15, 1, 100);
  const trees = new THREE.InstancedMesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), 3);
  for (const [i, z] of [-30, 30, 60].entries()) trees.setMatrixAt(i, new THREE.Matrix4().makeTranslation(0, 0, z));
  trimTreeDraw(trees, 1.2);
  const scene = new THREE.Scene();
  const renderer = /** @type {import('three').WebGLRenderer} */ ({});
  const group = new THREE.Group();
  const index = ground.geometry.index;
  const triangle = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
  const range = ground.geometry.drawRange;
  let shortened = 0;
  for (const z of [-160, -80, -20, 0, 20, 60, 160]) {
    for (const direction of [-1, 1]) {
      view.position.set(0, 4, z);
      view.lookAt(0, 0, z + 20 * direction);
      view.updateMatrixWorld();
      const vp = new THREE.Matrix4().multiplyMatrices(view.projectionMatrix, view.matrixWorldInverse);
      const frustum = new THREE.Frustum().setFromProjectionMatrix(vp);
      ground.onBeforeRender(renderer, scene, view, ground.geometry, ground.material, group);
      if (range.count < index.count) shortened++;
      // A triangle can cross the view even when no vertex lies inside it.
      // For every skipped triangle one plane must exclude all three points.
      assert.ok(range.start >= 0 && range.start + range.count <= index.count);
      assert.equal(range.start % 300, 0);
      assert.equal(range.count % 300, 0);
      for (let i = 0; i < index.count; i += 3) {
        if (i >= range.start && i < range.start + range.count) continue;
        for (let j = 0; j < 3; j++) {
          triangle[j].fromBufferAttribute(ground.geometry.attributes.position, index.getX(i + j))
            .applyMatrix4(ground.matrixWorld);
        }
        assert.ok(frustum.planes.some(plane => triangle.every(p => plane.distanceToPoint(p) < 0)),
          'dropped triangle could intersect this view');
      }
      ground.onAfterRender(renderer, scene, view, ground.geometry, ground.material, group);
      assert.deepEqual(range, { start: 0, count: Infinity });
    }
  }
  assert.ok(shortened > 5);
  view.position.set(0, 0, 0);
  view.lookAt(0, 0, -30);
  view.updateMatrixWorld();
  light.position.set(0, 20, 60);
  light.lookAt(0, 0, 60);
  light.updateMatrixWorld();
  const depth = new THREE.MeshDepthMaterial();
  trees.onBeforeRender(renderer, scene, view, trees.geometry, trees.material, group);
  assert.equal(trees.count, 1);
  trees.onAfterRender(renderer, scene, view, trees.geometry, trees.material, group);
  assert.equal(trees.count, 3);
  trees.onBeforeShadow(renderer, scene, view, light, trees.geometry, depth, group);
  assert.equal(trees.count, 3);
  trees.onAfterShadow(renderer, scene, view, light, trees.geometry, depth, group);
  assert.equal(trees.count, 3);
  // The wind-motion pixel probe isolates one pine after the chunk is built.
  // No view may reveal extra instances or undo that cap on the next pass.
  trees.count = 1;
  for (const cull of [true, false]) {
    trees.frustumCulled = cull;
    trees.onBeforeShadow(renderer, scene, view, light, trees.geometry, depth, group);
    assert.equal(trees.count, cull ? 0 : 1); // the light sees only tree #3
    trees.onAfterShadow(renderer, scene, view, light, trees.geometry, depth, group);
    assert.equal(trees.count, 1);
    trees.onBeforeRender(renderer, scene, view, trees.geometry, trees.material, group);
    assert.equal(trees.count, 1);
    trees.onAfterRender(renderer, scene, view, trees.geometry, trees.material, group);
    assert.equal(trees.count, 1);
  }
  trees.frustumCulled = true;
  trees.count = 3;

  // Intersect each live terrain range with the visible rows. Keep both
  // boundaries when the caller requests a smaller interval than the camera.
  view.position.set(0, 4, 0);
  view.lookAt(0, 0, -30);
  view.updateMatrixWorld();
  ground.onBeforeRender(renderer, scene, view, ground.geometry, ground.material, group);
  const end = range.start + range.count;
  assert.ok(range.count > 600 && end + 300 <= index.count);
  ground.onAfterRender(renderer, scene, view, ground.geometry, ground.material, group);
  for (const [start, count, expected] of [[end - 300, 600, 300], [end - 600, 90, 90], [end, 300, 0]]) {
    ground.geometry.setDrawRange(start, count);
    for (const cull of [true, false]) {
      ground.frustumCulled = cull;
      ground.onBeforeRender(renderer, scene, view, ground.geometry, ground.material, group);
      assert.deepEqual(range, { start, count: cull ? expected : count });
      ground.onAfterRender(renderer, scene, view, ground.geometry, ground.material, group);
      assert.deepEqual(range, { start, count });
    }
  }
  // Moving only the shadow camera must invalidate its planes, even during
  // another render in this frame. Its last potentially visible tree is #2.
  light.position.set(0, 20, 30);
  light.lookAt(0, 0, 30);
  light.updateMatrixWorld();
  trees.onBeforeShadow(renderer, scene, view, light, trees.geometry, depth, group);
  assert.equal(trees.count, 2);
  trees.onAfterShadow(renderer, scene, view, light, trees.geometry, depth, group);
  assert.equal(trees.count, 3);

  // Vary projection only, then model transform only. The first tree is
  // 30 units away and 0.5 units deep, with 1.2 additional sway allowance.
  for (const [far, x, expected] of [[28, 0, 0], [29, 0, 1], [29, 100, 0], [29, 0, 1]]) {
    view.far = far;
    view.updateProjectionMatrix();
    trees.position.x = x;
    trees.updateMatrixWorld();
    trees.onBeforeRender(renderer, scene, view, trees.geometry, trees.material, group);
    assert.equal(trees.count, expected);
    trees.onAfterRender(renderer, scene, view, trees.geometry, trees.material, group);
    assert.equal(trees.count, 3);
  }
  console.log('Terrain and forest ranges passed in both camera directions and the shadow pass.');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
