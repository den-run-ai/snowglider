// @ts-check
// Exercise the actual EZ-Tree provider, then run the same per-pass callbacks
// used by WebGLRenderer. No fake camera distance or alternate LOD algorithm.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { ensureEzArchetypes, resetEzForest } = await import('../src/mountains/ez-forest.js');
  const { splitForestMesh } = await import('../src/mountains/forest-chunks.js');
  const { Sky } = await import('../src/sky.js');
  const scene = new THREE.Scene();
  const eye = new THREE.PerspectiveCamera(75, 1, 0.1, 500);
  const sun = new THREE.OrthographicCamera(-20, 20, 20, -20, 1, 500);
  sun.position.set(0, 60, 0);
  sun.lookAt(0, 0, 0);
  sun.updateMatrixWorld();
  const depth = new THREE.MeshDepthMaterial();
  const color = new THREE.MeshStandardMaterial();
  const group = new THREE.Group();
  const renderer = /** @type {import('three').WebGLRenderer} */ ({});
  const archetypes = await ensureEzArchetypes();
  assert.equal(archetypes.length, 6);
  for (const tree of archetypes) {
    for (const leaves of [true, false]) {
      const geometry = leaves ? tree.leaves : tree.branches;
      const original = geometry.index.array.slice();
      const source = new THREE.InstancedMesh(geometry, color, 2);
      source.userData.forestPart = leaves ? 'ezLeaves' : 'ezBranches';
      source.castShadow = true;
      const size = 10 / tree.height;
      source.setMatrixAt(0, new THREE.Matrix4().makeScale(size, size, size));
      source.setMatrixAt(1, new THREE.Matrix4().makeScale(size, size, size).setPosition(90, 0, 0));
      const chunks = splitForestMesh(source, 1.2);
      const mesh = chunks[0].mesh;
      const index = mesh.geometry.index;
      assert.equal(index, chunks[1].mesh.geometry.index, 'one static index per family');
      assert.deepEqual(original, geometry.index.array, 'pooled source unchanged');
      const triangles = array => {
        const faces = [];
        for (let i = 0; i < array.length; i += 3) faces.push(array.slice(i, i + 3).join(','));
        return faces.sort();
      };
      assert.deepEqual(triangles(index.array), triangles(original), 'full draw keeps every original face and winding');

      function draw(z, shadow) {
        eye.position.set(0, 5, z);
        eye.updateMatrixWorld();
        const before = { ...mesh.geometry.drawRange };
        if (shadow) mesh.onBeforeShadow(renderer, scene, eye, sun, mesh.geometry, depth, group);
        else mesh.onBeforeRender(renderer, scene, eye, mesh.geometry, color, group);
        assert.equal(mesh.count, 1, 'tree remains visible in both passes');
        const count = Math.min(mesh.geometry.drawRange.count, index.count);
        if (shadow) mesh.onAfterShadow(renderer, scene, eye, sun, mesh.geometry, depth, group);
        else mesh.onAfterRender(renderer, scene, eye, mesh.geometry, color, group);
        assert.deepEqual(mesh.geometry.drawRange, before, 'restore caller draw range');
        return count;
      }

      for (const shadow of [true, false]) {
        const full = draw(8, shadow);
        assert.equal(full, original.length);
        let last = full;
        const levels = new Set();
        for (let z = 9; z <= 135; z++) {
          const count = draw(z, shadow);
          assert.ok(count <= last && count >= full * 0.35);
          assert.ok(last - count < full * 0.05, 'no whole-stand switch');
          levels.add(count);
          last = count;
        }
        assert.ok(levels.size >= 15, 'progressively thins through many detail levels');
        assert.ok(last <= full * 0.5);
        if (leaves) {
          const sprays = new Set();
          for (let i = 0; i < last; i += 6) sprays.add(Math.floor(index.getX(i) / 8));
          assert.equal(sprays.size, full / 12, 'a quad from every needle pair survives');
        } else {
          const trunk = tree.detail === 'near' ? 6 * 8 * 6 : 4 * 5 * 6;
          assert.deepEqual(index.array.slice(0, trunk), original.slice(0, trunk), 'full trunk survives');
          assert.equal(last - trunk, (full - trunk) / 3, 'each bough keeps its base');
        }
        assert.equal(draw(8, shadow), full, 'the same frame can return to full detail');
      }
      assert.ok(draw(46, true) < draw(46, false), 'sun pass simplifies before the color pass');
      mesh.geometry.setDrawRange(0, 12);
      assert.equal(draw(135, true), 12);
      mesh.geometry.setDrawRange(6, 24);
      assert.equal(draw(135, false), 24);
      for (const chunk of chunks) { chunk.mesh.geometry.dispose(); chunk.mesh.dispose(); }
      source.dispose();
    }
  }
  depth.dispose();
  color.dispose();
  resetEzForest();
  Sky.applyGradientSky(scene);
  const light = new THREE.DirectionalLight();
  light.position.set(50, 100, 50);
  Sky.applyAtmosphericSky(scene, light);
  for (const name of ['GradientSky', 'AtmosphericSky']) {
    const sky = scene.getObjectByName(name);
    assert.ok(sky instanceof THREE.Mesh);
    assert.equal(sky.material.transparent, false);
    assert.equal(sky.material.depthWrite, false);
    assert.equal(sky.material.depthTest, true);
    assert.ok(sky.renderOrder > 1, 'far-plane dome follows opaque geometry');
    sky.material.dispose();
    sky.geometry.dispose();
  }
  Sky.teardown();
  console.log('Progressive forest detail and sky order passed for all six EZ pine archetypes.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
