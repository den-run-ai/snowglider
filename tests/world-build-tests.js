// @ts-check
// Compare optimized world buffers against Three's own builders. Collision
// summits depend on both vertex order and rounding before the jitter pass.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createCollisionGeometry } = await import('../src/mountains/rock-template.js');
  const { terrainIndices } = await import('../src/mountains/grid-indices.js');
  const { batchStaticRocks } = await import('../src/mountains/rock-batches.js');
  const { applySmoothShadingNormals } = await import('../src/mountains/snow-surface.js');

  for (const cliff of [false, true]) {
    for (const size of [0.15, 0.501, 1, Math.sqrt(2), 2.2, Math.PI, 7.125]) {
      const actual = createCollisionGeometry(size, cliff);
      const reference = new THREE.DodecahedronGeometry(size, cliff ? 0 : 1);
      const points = actual.getAttribute('position').array;
      assert.deepEqual(points, reference.getAttribute('position').array, 'exact ordered collision vertices');
      assert.deepEqual(Object.keys(actual.attributes), ['position'], 'no unused normals or UVs');
      points.fill(0); // Jittering one rock must leave the template intact.
      const another = createCollisionGeometry(size, cliff);
      assert.deepEqual(another.getAttribute('position').array, reference.getAttribute('position').array);
    }
  }

  assert.deepEqual(terrainIndices(3, 2, 'downhill').array,
    new Uint16Array([0, 1, 3, 3, 1, 4, 1, 2, 4, 4, 2, 5]));
  assert(terrainIndices(255, 257, 'uphill').array instanceof Uint16Array);
  const wide = terrainIndices(256, 256, 'uphill').array;
  assert(wide instanceof Uint32Array);
  assert.equal(wide[wide.length - 2], 65535, 'last vertex does not alias primitive restart');

  // A flat tilted plane has identical raw and smoothed normals away from the
  // edges. A zero-pass reference checks every vertex, including the edges.
  const g = new THREE.PlaneGeometry(12, 8, 6, 4).rotateX(-Math.PI / 2);
  const p = g.getAttribute('position');
  for (let i = 0; i < p.count; i++) p.setY(i, p.getZ(i) - 2 * p.getX(i));
  const positions = p.array.slice(), indices = g.index.array.slice();
  g.computeVertexNormals();
  const normals = g.getAttribute('normal').array.slice();
  g.deleteAttribute('normal');
  applySmoothShadingNormals(g, 7, 5, 0);
  assert.deepEqual(g.getAttribute('normal').array, normals);
  applySmoothShadingNormals(g, 7, 5, 2);
  assert.deepEqual(g.getAttribute('position').array, positions);
  assert.deepEqual(g.index.array, indices);
  assert(g.getAttribute('normal').array.every(Number.isFinite));

  // The packed transform must leave an unsupported family untouched.
  const scene = new THREE.Scene(), material = new THREE.MeshStandardMaterial();
  const rocks = [0, 1].map(x => {
    const rock = new THREE.Mesh(g.clone(), material);
    rock.position.x = x;
    rock.userData.isRock = true;
    scene.add(rock);
    return rock;
  });
  rocks[1].geometry.deleteAttribute('normal');
  batchStaticRocks(scene);
  assert.deepEqual(scene.children, rocks);
  assert.deepEqual(rocks[0].geometry.getAttribute('position').array, positions);
  // Load an independent copy of the original private stream. A two-rock
  // batch used two geometry copies plus the output geometry and its mesh.
  const { withPrivateThreeRandom } = await import('../src/scenery/scenery-rng.js');
  /** @type {typeof import('../src/scenery/scenery-rng.js')} */
  const baseline = await import('../src/scenery/scenery-rng.ts' + '?original-batch');
  const expected = baseline.withPrivateThreeRandom(() => {
    for (let i = 0; i < 4; i++) THREE.MathUtils.generateUUID();
    return Math.random();
  });
  rocks[1].geometry.setAttribute('normal', g.getAttribute('normal').clone());
  batchStaticRocks(scene);
  assert.equal(scene.children.length, 1);
  assert.equal(withPrivateThreeRandom(() => Math.random()), expected, 'crash debris retains its original random stream');
  console.log('World build parity, independent templates, index limits and layout fallback passed.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
