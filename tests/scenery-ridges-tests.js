// @ts-check
// scenery-ridges-tests.js — headless coverage for the distant alpine panorama
// (src/scenery/distant-ridges.ts, issue #320 PR 2): the layered ridge silhouettes.
//
// Pins the PR-2 invariants: deterministic per-seed geometry, finite vertices, unlit
// fog-friendly non-shadow-casting materials, seamless (closed) rings, and — the
// load-bearing one — ZERO global Math.random consumption (all THREE construction goes
// through withPrivateThreeRandom).
//
// Run via the ts-resolve loader:
//   node --import ./tests/loaders/register-ts-resolve.mjs tests/scenery-ridges-tests.js
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }

async function main() {
  const THREE = await import('three');
  const { buildDistantRidges } = await import('../src/scenery/distant-ridges.ts');
  const { makeSceneryRng } = await import('../src/scenery/scenery-rng.ts');
  const { DEFAULT_SCENERY_BUDGET, scenerySeedFor } = await import('../src/scenery/scenery-budget.ts');

  testStructure(THREE, buildDistantRidges, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testDeterminism(buildDistantRidges, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  for (const tier of /** @type {const} */ (['bunny', 'blue', 'black', 'expert'])) {
    testRelief(buildDistantRidges, makeSceneryRng(scenerySeedFor(tier)), DEFAULT_SCENERY_BUDGET, tier);
  }
  testMaterials(THREE, buildDistantRidges, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testSnowCaps(THREE, buildDistantRidges, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  const { Sky } = await import('../src/sky.ts');
  testEvening(THREE, Sky, buildDistantRidges(makeSceneryRng(21), DEFAULT_SCENERY_BUDGET));
  testStreamNeutrality(buildDistantRidges, makeSceneryRng, DEFAULT_SCENERY_BUDGET);

  console.log(`\nSCENERY-RIDGES TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

function ridgeMeshes(group) {
  return group.children.filter((c) => c.isMesh);
}

function positionsOf(group) {
  return ridgeMeshes(group).map((m) => Array.from(m.geometry.getAttribute('position').array));
}

function testStructure(THREE, buildDistantRidges, makeSceneryRng, budget) {
  console.log('--- buildDistantRidges: structure & finiteness ---');
  const group = buildDistantRidges(makeSceneryRng(42), budget);
  check('returns a Group named "distant-ridges"', group.isGroup === true && group.name === 'distant-ridges');
  const meshes = ridgeMeshes(group);
  check('builds 3–5 ridge layers', meshes.length >= 3 && meshes.length <= 5);
  check('every layer is a Mesh with indexed BufferGeometry', meshes.every((m) => m.isMesh && m.geometry.index));

  const allPos = positionsOf(group).flat();
  check('all vertex coordinates finite (no NaN/Infinity)', allPos.every((v) => Number.isFinite(v)));

  check('every ridge has vertical subdivisions', meshes.every(m => m.userData.rowsPerCol > 2));
  const triangles = meshes.reduce((sum, m) => sum + m.geometry.index.count / 3, 0);
  check('five-layer stack stays within 16k triangles', triangles <= 16000);
}

function testRelief(buildDistantRidges, rng, budget, tier) {
  console.log(`--- buildDistantRidges: ${tier} relief ---`);
  let draws = 0;
  const meshes = ridgeMeshes(buildDistantRidges(() => { draws++; return rng(); }, budget));
  check('preserves placement stream for valley, trees, cliffs and props', draws === meshes.length * 17);

  // Check the whole seam, including the baked shading at every elevation.
  check('all rings close in both position and colour', meshes.every((m) => {
    const stride = m.userData.rowsPerCol * 3;
    return ['position', 'color'].every(name => {
      const data = m.geometry.getAttribute(name).array;
      return data.slice(0, stride).every((v, i) => v === data[data.length - stride + i]);
    });
  }));

  check('the rock pattern wraps exactly once at the panorama seam', meshes.every(m => {
    const v = m.geometry.getAttribute('relief');
    const end = v.count - m.userData.rowsPerCol;
    for (let i = 0; i < m.userData.rowsPerCol; i++) {
      if (Math.abs(v.getX(end + i) - v.getX(i) - 256) > 0.0001 ||
        v.getY(end + i) !== v.getY(i) || v.getZ(end + i) !== v.getZ(i) ||
        v.getW(end + i) !== v.getW(i)) return false;
    }
    return true;
  }));

  // Look down the fall line from the start and from near the last gate.
  // The low hem of the aurora is around 12 degrees above the horizon.
  for (const [y, z] of [[20, 0], [-15, -170]]) {
    let pass = -90, left = -90, right = -90;
    for (const m of meshes) {
      const p = m.geometry.getAttribute('position'), step = m.userData.rowsPerCol;
      for (let i = step - 1; i < p.count; i += step) {
        const x = p.getX(i), depth = z - p.getZ(i);
        const az = Math.atan2(x, depth) * 180 / Math.PI;
        const elevation = Math.atan2(p.getY(i) - y, Math.hypot(x, depth)) * 180 / Math.PI;
        if (Math.abs(az) < 6) pass = Math.max(pass, elevation);
        if (az >= -44 && az <= -14) left = Math.max(left, elevation);
        if (az >= 14 && az <= 44) right = Math.max(right, elevation);
      }
    }
    check(`at z=${z} the pass leaves sky between two higher summits`,
      pass > 0 && pass < 11 && Math.min(left, right) > pass + 6);
  }

  let previousRadius = 400;
  check('all layers stay distant and do not cross', meshes.every((m) => {
    const p = m.geometry.getAttribute('position');
    const radii = Array.from({ length: p.count }, (_, i) => Math.hypot(p.getX(i), p.getZ(i)));
    const clear = Math.min(...radii) > previousRadius;
    previousRadius = Math.max(...radii);
    return clear;
  }));

  // A constant-radius cylinder or a pure base-to-summit gradient fails here.
  const near = meshes[0];
  const { cols, rowsPerCol } = near.userData;
  const p = near.geometry.getAttribute('position'), c = near.geometry.getAttribute('color');
  const flank = Array.from({ length: cols }, (_, j) => j * rowsPerCol + rowsPerCol - 3);
  const depth = flank.map(i => Math.hypot(p.getX(i), p.getZ(i)));
  const light = flank.map(i => c.getY(i));
  check('near ridge has projecting spurs and recessed gullies', Math.max(...depth) - Math.min(...depth) > 12);
  check('snow reaches down between exposed ribs', Math.min(...light) < 0.55 && Math.max(...light) > 0.8);
}

function testDeterminism(buildDistantRidges, makeSceneryRng, budget) {
  console.log('--- buildDistantRidges: seeded determinism ---');
  const a = positionsOf(buildDistantRidges(makeSceneryRng(7), budget));
  const b = positionsOf(buildDistantRidges(makeSceneryRng(7), budget));
  const c = positionsOf(buildDistantRidges(makeSceneryRng(8), budget));

  const sameAB = a.length === b.length && a.every((layer, i) => layer.length === b[i].length && layer.every((v, j) => v === b[i][j]));
  check('same seed => identical ridge vertices', sameAB);

  const diffAC = a.some((layer, i) => layer.some((v, j) => v !== c[i][j]));
  check('different seed => different ridge vertices', diffAC);
}

function testMaterials(THREE, buildDistantRidges, makeSceneryRng, budget) {
  console.log('--- buildDistantRidges: render-only materials ---');
  const meshes = ridgeMeshes(buildDistantRidges(makeSceneryRng(3), budget));
  check('materials are unlit MeshBasicMaterial', meshes.every((m) => m.material.isMeshBasicMaterial === true));
  check('materials are fog-enabled (haze into the horizon)', meshes.every((m) => m.material.fog === true));
  check('no layer casts a shadow', meshes.every((m) => m.castShadow === false));
  check('no layer receives a shadow', meshes.every((m) => m.receiveShadow === false));
  check('double-sided (visible from inside the ring)', meshes.every((m) => m.material.side === THREE.DoubleSide));
  check('driven by vertex colours (snow caps + rock)', meshes.every((m) => m.material.vertexColors === true));
}

// Detail pass (PR 3b): the ridges carry a per-vertex snow-cap gradient so they read as snowy
// peaks (not flat grey humps) in every lighting phase. Assert each ridge has a colour attribute
// with a real gradient: bright snow near the top of the tallest columns, darker rock elsewhere.
function testSnowCaps(THREE, buildDistantRidges, makeSceneryRng, budget) {
  console.log('--- buildDistantRidges: snow-capped vertex gradient ---');
  const meshes = ridgeMeshes(buildDistantRidges(makeSceneryRng(21), budget));
  const m0 = meshes[0];
  const col = m0.geometry.getAttribute('color');
  check('ridges carry a per-vertex colour attribute', !!col && col.count === m0.geometry.getAttribute('position').count);

  const lum = (i) => 0.2126 * col.getX(i) + 0.7152 * col.getY(i) + 0.0722 * col.getZ(i);
  let maxLum = 0, minLum = 1;
  for (let i = 0; i < col.count; i++) { const l = lum(i); if (l > maxLum) maxLum = l; if (l < minLum) minLum = l; }
  check('has bright snow-cap vertices (max luminance high)', maxLum > 0.85);
  check('has darker rock vertices (a real gradient, not flat)', maxLum - minLum > 0.15);

  // The snow must sit near the TOPS: for the tallest column, the top-row vertex is brighter
  // than its base-row vertex.
  const cols = m0.userData.cols, rowsPerCol = m0.userData.rowsPerCol;
  const pos = m0.geometry.getAttribute('position');
  let tallCol = 0, tallH = -Infinity;
  for (let j = 0; j < cols; j++) {
    const top = pos.getY(j * rowsPerCol + (rowsPerCol - 1));
    if (top > tallH) { tallH = top; tallCol = j; }
  }
  const topLum = lum(tallCol * rowsPerCol + (rowsPerCol - 1));
  const baseLum = lum(tallCol * rowsPerCol);
  check('tallest peak is snow-capped (top brighter than base)', topLum > baseLum + 0.1);
}

function testEvening(THREE, Sky, group) {
  const meshes = ridgeMeshes(group);
  const mat = meshes[0].material;
  check('all ridges share a single material', meshes.every(m => m.material === mat));
  const shader = { ...THREE.ShaderLib.basic, uniforms: {} };
  mat.onBeforeCompile(shader);
  check('relief and dusk are connected to the installed Three shader',
    shader.vertexShader.includes('vRelief = relief') && shader.fragmentShader.includes('crag(chute)') &&
    shader.fragmentShader.includes('float veil') && !!shader.uniforms.evening);
  const sun = new THREE.DirectionalLight();
  sun.position.set(50, 100, 50);
  Sky.applyAtmosphericSky(new THREE.Scene(), sun, { holdAurora: true, reducedMotion: true });
  mat.onBeforeRender();
  check('held evening works before a single animation frame', shader.uniforms.evening.value === 1);
  Sky.teardown();
  mat.onBeforeRender();
  check('the previous scene cannot tint the next panorama', shader.uniforms.evening.value === 0);
}

function testStreamNeutrality(buildDistantRidges, makeSceneryRng, budget) {
  console.log('--- buildDistantRidges: global Math.random neutrality ---');
  const savedRandom = Math.random;
  let calls = 0;
  Math.random = () => { calls++; return savedRandom(); };
  try {
    // The seeded placement RNG is passed IN; all THREE construction (BufferGeometry,
    // Material, Mesh, Group — each a UUID draw) must go through the private guard, so
    // the global stream is untouched.
    buildDistantRidges(makeSceneryRng(99), budget);
    check('builds every layer without consuming global Math.random', calls === 0);
  } finally {
    Math.random = savedRandom;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });