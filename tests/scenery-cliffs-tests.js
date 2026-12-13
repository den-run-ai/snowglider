// @ts-check
// scenery-cliffs-tests.js — headless coverage for the flank cliff outcrops
// (src/scenery/cliff-bands.ts, issue #320 PR 5).
//
// Pin both continuous ridges, including their exposed face normals,
// terrain contact, draw budget and independence from later scenery.
//
// Run via the ts-resolve loader:
//   node --import ./tests/loaders/register-ts-resolve.mjs tests/scenery-cliffs-tests.js
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }

async function main() {
  const THREE = await import('three');
  const { buildCliffBands } = await import('../src/scenery/cliff-bands.ts');
  const { makeSceneryRng } = await import('../src/scenery/scenery-rng.ts');
  const { DEFAULT_SCENERY_BUDGET } = await import('../src/scenery/scenery-budget.ts');

  const { getTerrainHeight } = await import('../src/mountains/terrain.ts');
  const flat = (_x, _z) => 5;
  const ctx = { terrain: null, getTerrainHeight: flat, courseLine: null, difficulty: 'blue', seed: 1 };

  testStructure(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, ctx);
  testFootprints(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, { ...ctx, getTerrainHeight });
  testGrounded(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testSnowCap(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, ctx);
  testShading(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, ctx);
  testMaterial(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, ctx);
  testDeterminism(THREE, buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, ctx);
  testStreamNeutrality(buildCliffBands, makeSceneryRng, DEFAULT_SCENERY_BUDGET, ctx);

  console.log(`\nSCENERY-CLIFFS TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

function cliffMesh(THREE, group) {
  let m = null;
  group.traverse((o) => { if (o.isInstancedMesh) m = o; });
  return m;
}

function testStructure(THREE, build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: structure ---');
  const g = build(makeSceneryRng(4), budget, ctx);
  check('returns a Group named "cliff-bands"', g.isGroup === true && g.name === 'cliff-bands');
  const cliffs = cliffMesh(THREE, g);
  check('one InstancedMesh for both ridges', g.children.length === 1 && cliffs.isInstancedMesh && cliffs.count === 2);
  const triangles = (props) => {
    const mesh = cliffMesh(THREE, build(makeSceneryRng(4), { ...budget, props }, ctx));
    return mesh.count * mesh.geometry.getAttribute('position').count / 3;
  };
  check('crest detail scales with budget and is capped below ten thousand triangles',
    triangles(0) < triangles(budget.props) && triangles(100) < 10000);
  const m = new THREE.Matrix4();
  let finite = true;
  for (let i = 0; i < cliffs.count; i++) { cliffs.getMatrixAt(i, m); if (m.elements.some((v) => !Number.isFinite(v))) finite = false; }
  check('all instance matrices finite', finite);
}

function testFootprints(THREE, build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: full ridge extents and grounding ---');
  const m = new THREE.Matrix4(), p = new THREE.Vector3();
  let grounded = true, inside = true, continuous = true;
  for (const seed of [4, 15, 16, 80]) {
    const cliffs = cliffMesh(THREE, build(makeSceneryRng(seed), budget, ctx));
    const pos = cliffs.geometry.getAttribute('position');
    cliffs.geometry.computeBoundingBox();
    const foot = cliffs.geometry.boundingBox.min.y;
    const sides = new Set();
    for (let i = 0; i < cliffs.count; i++) {
      cliffs.getMatrixAt(i, m);
      const side = Math.sign(m.elements[12]);
      sides.add(side);
      const spans = new Set();
      for (let j = 0; j < pos.count; j++) {
        p.fromBufferAttribute(pos, j).applyMatrix4(m);
        if (!(p.x * side >= 122 && p.x * side <= 150 && p.z >= -200 && p.z <= 200)) inside = false;
        const y = p.y - ctx.getTerrainHeight(p.x, p.z);
        if (pos.getY(j) === foot && !(y < 0)) grounded = false;
        if (y > 5) spans.add(Math.floor(p.z / 10));
      }
      for (let bin = -17; bin < 3; bin++) if (!spans.has(bin)) continuous = false;
    }
    if (sides.size !== 2) inside = false;
  }
  check('every vertex on both sides is on rendered terrain, outside the ski boundary', inside);
  check('the entire skirt is buried under the actual mountain', grounded);
  check('connected relief extends along both flanks of the run', continuous);
}

function testGrounded(THREE, build, makeSceneryRng, budget) {
  console.log('--- buildCliffBands: grounded on the terrain sampler ---');
  let reads = 0;
  const sampler = (x, z) => { reads++; return Number.isFinite(x) && Number.isFinite(z) ? 9 : 0; };
  const ctx = { terrain: null, getTerrainHeight: sampler, courseLine: null, difficulty: 'black', seed: 2 };
  build(makeSceneryRng(2), budget, ctx);
  check('terrain height sampler is read for grounding', reads > 0);
}

function testSnowCap(THREE, build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: snow-capped vertex gradient ---');
  const cliffs = cliffMesh(THREE, build(makeSceneryRng(6), budget, ctx));
  const col = cliffs.geometry.getAttribute('color');
  check('outcrop geometry carries a per-vertex colour attribute', !!col && col.count === cliffs.geometry.getAttribute('position').count);
  const lum = (i) => 0.2126 * col.getX(i) + 0.7152 * col.getY(i) + 0.0722 * col.getZ(i);
  const pos = cliffs.geometry.getAttribute('position');
  const normals = cliffs.geometry.getAttribute('normal');
  let maxL = 0, minL = 1, snowyLedges = 0, bareWalls = 0, snowyWalls = 0;
  for (let i = 0; i < col.count; i++) {
    const l = lum(i);
    maxL = Math.max(maxL, l);
    minL = Math.min(minL, l);
    if (pos.getY(i) > 5 && pos.getY(i) < 15 && normals.getY(i) > 0.7 && l > 0.85) snowyLedges++;
    if (pos.getY(i) > 20 && normals.getY(i) < 0.2) {
      if (l > 0.85) snowyWalls++;
      else bareWalls++;
    }
  }
  check('snow collects on intermediate ledges', snowyLedges > 30);
  check('steep faces remain exposed even high on the cliff', bareWalls > 30 && snowyWalls === 0);
  check('has a bright snow cap (max luminance high)', maxL > 0.85);
  check('has darker rock (a real gradient, not flat)', maxL - minL > 0.15);
}

function testShading(THREE, build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: shading across triangulated ledges ---');
  const mesh = cliffMesh(THREE, build(makeSceneryRng(6), budget, ctx));
  check('the material uses the blended normals', mesh.material.flatShading === false);
  const { position, normal } = mesh.geometry.attributes;
  const raw = mesh.geometry.clone();
  raw.computeVertexNormals();
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  const gap = (attr, i, j) => a.fromBufferAttribute(attr, i).angleTo(b.fromBufferAttribute(attr, j));
  let mild = 0, blended = 0, folds = 0, preserved = 0;
  // Each slab quad is emitted as ABC, ACD. Compare the two copies of
  // each diagonal endpoint with the actual angle between the triangles.
  for (let i = 0; i < position.count; i += 6) {
    if (position.getY(i) <= 0 || position.getY(i + 2) <= 0) continue;
    const original = gap(raw.attributes.normal, i, i + 3);
    const rendered = (gap(normal, i, i + 3) + gap(normal, i + 2, i + 4)) / 2;
    if (original < Math.PI / 5) { mild += original; blended += rendered; }
    if (original > Math.PI / 2) { folds += original; preserved += rendered; }
  }
  check('shallow diagonals shade smoothly', mild > 0 && blended < 0.5 * mild);
  check('sharp changes in direction retain a crease', folds > 0 && preserved > 0.55 * folds);
  raw.dispose();
}

function testMaterial(THREE, build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: lit-but-shadowless fog material ---');
  const cliffs = cliffMesh(THREE, build(makeSceneryRng(4), budget, ctx));
  check('material is MeshStandardMaterial with vertex colours', cliffs.material.isMeshStandardMaterial === true && cliffs.material.vertexColors === true);
  check('material is fog-enabled', cliffs.material.fog === true);
  check('outcrops cast no shadow (cheap)', cliffs.castShadow === false);
  check('outcrops receive no shadow', cliffs.receiveShadow === false);
}

function testDeterminism(THREE, build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: seeded determinism ---');
  const data = (g) => {
    const c = cliffMesh(THREE, g);
    return { mats: Array.from(c.instanceMatrix.array), verts: Array.from(c.geometry.getAttribute('position').array) };
  };
  const a = data(build(makeSceneryRng(15), budget, ctx));
  const b = data(build(makeSceneryRng(15), budget, ctx));
  const c = data(build(makeSceneryRng(16), budget, ctx));
  check('same seed => identical transforms + crag geometry',
    a.mats.every((v, i) => v === b.mats[i]) && a.verts.every((v, i) => v === b.verts[i]));
  check('different seed => different transforms or geometry',
    a.mats.some((v, i) => v !== c.mats[i]) || a.verts.some((v, i) => v !== c.verts[i]));
}

function testStreamNeutrality(build, makeSceneryRng, budget, ctx) {
  console.log('--- buildCliffBands: global Math.random neutrality ---');
  const savedRandom = Math.random;
  let calls = 0;
  Math.random = () => { calls++; return savedRandom(); };
  try {
    const stream = makeSceneryRng(88), previous = makeSceneryRng(88);
    build(stream, budget, ctx);
    for (let i = 0; i < 7 * budget.props + 6; i++) previous();
    check('prop and ambient layers keep their existing RNG sequence', stream() === previous());
    check('builds the outcrop mesh + crag geometry without consuming global Math.random', calls === 0);
  } finally {
    Math.random = savedRandom;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
