// @ts-check
// scenery-ambient-tests.js — headless coverage for the ambient-life layer
// (src/scenery/ambient-life.ts, issue #320 PR 7): drifting clouds, circling birds, spindrift.
//
// The first ANIMATED scenery layer, so beyond the usual invariants (bounded pooled geometry,
// stream neutrality) it pins the motion contract: update() animates cosmetically off dt, never
// mutates the player position, consumes no global Math.random per frame, and FREEZES under
// prefers-reduced-motion.
//
// Run via the ts-resolve loader:
//   node --import ./tests/loaders/register-ts-resolve.mjs tests/scenery-ambient-tests.js
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }

async function main() {
  const THREE = await import('three');
  const { buildAmbientLife } = await import('../src/scenery/ambient-life.ts');
  const { makeSceneryRng } = await import('../src/scenery/scenery-rng.ts');
  const { DEFAULT_SCENERY_BUDGET } = await import('../src/scenery/scenery-budget.ts');
  const { createScenery } = await import('../src/scenery/scenery.ts');

  testStructure(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testMotion(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testSharedWind(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testFrameRates(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testGroundedPowder(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testPowderOnDescent(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testFacadeWind(THREE, createScenery, DEFAULT_SCENERY_BUDGET);
  testReset(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testCosmeticNeutral(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testMaterials(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testDeterminism(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  testStreamNeutrality(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);
  await testReducedMotion(THREE, buildAmbientLife, makeSceneryRng, DEFAULT_SCENERY_BUDGET);

  console.log(`\nSCENERY-AMBIENT TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

function instanced(THREE, group) {
  const out = {};
  group.traverse((o) => { if (o.isInstancedMesh) out[o.name] = o; });
  return out;
}
function firstMatrix(THREE, mesh) {
  const m = new THREE.Matrix4();
  mesh.getMatrixAt(0, m);
  return Array.from(m.elements);
}

function testStructure(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: structure ---');
  const sys = build(makeSceneryRng(4), budget);
  check('returns { group, update }', !!sys.group && typeof sys.update === 'function');
  check('group named "ambient-life"', sys.group.name === 'ambient-life');
  const im = instanced(THREE, sys.group);
  check('three InstancedMeshes: clouds, birds, spindrift', !!im['ambient-clouds'] && !!im['ambient-birds'] && !!im['ambient-spindrift']);
  const cloud = im['ambient-clouds'];
  check('cloud and powder use matching normal attributes for shader sharing',
    cloud.geometry.hasAttribute('normal') && im['ambient-spindrift'].geometry.hasAttribute('normal'));
  check('cloud lobes stay translucent, texture-free and bounded to 280 triangles per instance',
    cloud.material.opacity < 0.1 && cloud.material.transparent && !cloud.material.depthWrite &&
    !cloud.material.map && cloud.geometry.getAttribute('position').count <= 840);
  // Geometry stays tiny (one per layer) — the same perf discipline as the other layers.
  const geos = new Set();
  sys.group.traverse((o) => { if (o.isMesh) geos.add(o.geometry); });
  check('bounded geometry count (<= 3, one per layer)', geos.size <= 3);
  let finite = true;
  const m = new THREE.Matrix4();
  for (const name of Object.keys(im)) { const mesh = im[name]; for (let i = 0; i < mesh.count; i++) { mesh.getMatrixAt(i, m); if (m.elements.some((v) => !Number.isFinite(v))) finite = false; } }
  check('all instance matrices finite at rest', finite);
}

function testMotion(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: update animates ---');
  const sys = build(makeSceneryRng(4), budget);
  const im = instanced(THREE, sys.group);
  const before = { c: firstMatrix(THREE, im['ambient-clouds']), b: firstMatrix(THREE, im['ambient-birds']), s: firstMatrix(THREE, im['ambient-spindrift']) };
  for (let i = 0; i < 30; i++) sys.update(1 / 60, new THREE.Vector3(0, 0, -20), 0.5);
  const after = { c: firstMatrix(THREE, im['ambient-clouds']), b: firstMatrix(THREE, im['ambient-birds']), s: firstMatrix(THREE, im['ambient-spindrift']) };
  const changed = (a, b) => a.some((v, i) => Math.abs(v - b[i]) > 1e-6);
  check('clouds drift over time', changed(before.c, after.c));
  check('birds move over time', changed(before.b, after.b));
  check('spindrift streams over time', changed(before.s, after.s));

  // A zero delta is a no-op (no accumulation, no throw).
  const snap = firstMatrix(THREE, im['ambient-birds']);
  sys.update(0, new THREE.Vector3(), 0.5);
  check('zero-dt update is a no-op', !changed(snap, firstMatrix(THREE, im['ambient-birds'])));
}

function testReset(THREE, build, makeSceneryRng, budget) {
  const sys = build(makeSceneryRng(4), budget);
  const player = new THREE.Vector3(0, 0, -15);
  const meshes = Object.values(instanced(THREE, sys.group));
  const snapshot = () => meshes.map(m => Array.from(m.instanceMatrix.array));
  const initial = JSON.stringify(snapshot());
  for (let i = 0; i < 30; i++) sys.update(1 / 60, player, i / 30);
  const advanced = JSON.stringify(snapshot());
  sys.reset();
  check('restart restores every ambient instance to its seeded spawn pose', JSON.stringify(snapshot()) === initial);
  const powder = instanced(THREE, sys.group)['ambient-spindrift'];
  check('restart clears the previous gust visibility and opacity', !powder.visible && powder.material.opacity === 0);
  sys.reset();
  check('repeated reset is idempotent', JSON.stringify(snapshot()) === initial);
  for (let i = 0; i < 30; i++) sys.update(1 / 60, player, i / 30);
  check('restarted ambient animation exactly replays changing wind', JSON.stringify(snapshot()) === advanced);
}

function testSharedWind(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: shared vector, calm and gust continuity ---');
  const sys = build(makeSceneryRng(4), budget);
  const im = instanced(THREE, sys.group);
  const player = new THREE.Vector3();
  const cloud = im['ambient-clouds'];
  const powder = im['ambient-spindrift'];
  const beforeCloud = firstMatrix(THREE, cloud);
  const beforePowder = firstMatrix(THREE, powder);
  for (let i = 0; i < 60; i++) sys.update(1 / 60, player, 0.5, 0, 4);
  const afterCloud = firstMatrix(THREE, cloud);
  const afterPowder = firstMatrix(THREE, powder);
  check('clouds follow +z wind without unrelated x drift', Math.abs(afterCloud[12] - beforeCloud[12]) < 1e-5 && afterCloud[14] > beforeCloud[14]);
  check('ground powder follows the same +z wind', Math.abs(afterPowder[12] - beforePowder[12]) < 1e-5 && afterPowder[14] > beforePowder[14]);
  check('wind raises faint powder rather than opaque plates', powder.visible && powder.material.opacity > 0.01 && powder.material.opacity < 0.05);

  // Direction reversal must affect only new motion, never reproject accumulated time.
  sys.update(1 / 120, player, 1, -4, 0);
  const turnedCloud = firstMatrix(THREE, cloud);
  const turnedPowder = firstMatrix(THREE, powder);
  check('direction change preserves cloud history', turnedCloud[12] < afterCloud[12] && Math.abs(turnedCloud[12] - afterCloud[12]) < 0.02 && Math.abs(turnedCloud[14] - afterCloud[14]) < 1e-5);
  check('direction change preserves powder history', turnedPowder[12] < afterPowder[12] && Math.abs(turnedPowder[12] - afterPowder[12]) < 0.04 && Math.abs(turnedPowder[14] - afterPowder[14]) < 1e-5);

  for (let i = 0; i < 120; i++) sys.update(1 / 60, player, 1, 0, 0);
  check('explicit calm freezes cloud drift even if strength is stale', firstMatrix(THREE, cloud).every((v, i) => v === turnedCloud[i]));
  const calmPowder = firstMatrix(THREE, powder);
  check('explicit calm stops horizontal powder motion', calmPowder[12] === turnedPowder[12] && calmPowder[14] === turnedPowder[14]);
  check('calm fades powder away instead of leaving frozen streaks', !powder.visible && powder.material.opacity < 0.001);

  sys.reset();
  sys.update(1 / 60, player, 0);
  check('strength-only calm has no invented prevailing drift', firstMatrix(THREE, cloud).every((v, i) => v === beforeCloud[i]));
  const at = firstMatrix(THREE, cloud);
  for (const dt of [NaN, Infinity, -1, 0]) sys.update(dt, player, 1, 4, 0);
  check('invalid and nonpositive deltas leave matrices unchanged', firstMatrix(THREE, cloud).every((v, i) => v === at[i]));
  sys.update(1 / 60, player, NaN, Infinity, NaN);
  check('invalid wind inputs cannot poison instance matrices', Object.values(im).every(m => Array.from(m.instanceMatrix.array).every(Number.isFinite)));
}

function testFrameRates(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: elapsed-time equivalence ---');
  const simulate = (hz) => {
    const sys = build(makeSceneryRng(4), budget, (x, z) => 12 + x * 0.3 - z * 0.2);
    const player = new THREE.Vector3();
    for (let i = 0; i < hz * 2; i++) sys.update(1 / hz, player, 0.8, -3, 4);
    return Object.values(instanced(THREE, sys.group)).flatMap(m => Array.from(m.instanceMatrix.array));
  };
  const baseline = simulate(60);
  for (const hz of [30, 120]) {
    const candidate = simulate(hz);
    check(`${hz} Hz and 60 Hz reach equivalent ambient positions`, candidate.every((v, i) => Math.abs(v - baseline[i]) < 1e-4));
  }
}

function testGroundedPowder(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: thin terrain-following powder ---');
  const ground = (x, z) => 12 + x * 0.3 - z * 0.2;
  const sys = build(makeSceneryRng(4), budget, ground);
  const powder = instanced(THREE, sys.group)['ambient-spindrift'];
  const player = new THREE.Vector3();
  for (let i = 0; i < 90; i++) sys.update(1 / 60, player, 1, 5, -2);
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const position = powder.geometry.getAttribute('position');
  let grounded = true;
  let withinMesh = true;
  for (let i = 0; i < powder.count; i++) {
    powder.getMatrixAt(i, m);
    for (let j = 0; j < position.count; j++) {
      v.fromBufferAttribute(position, j).applyMatrix4(m);
      const clearance = v.y - ground(v.x, v.z);
      if (clearance < 0 || clearance > 1) grounded = false;
      if (Math.abs(v.x) >= 150 || Math.abs(v.z) >= 200) withinMesh = false;
    }
  }
  check('every powder ribbon vertex stays above and within a metre of sloped terrain', grounded);
  check('powder remains inside the rendered terrain footprint', withinMesh);
  check('feathered powder adds no texture or vertex-color shader define', !powder.material.map && !powder.material.alphaMap && !powder.material.vertexColors);
  check('powder retains one bounded pooled geometry', powder.geometry.index.count <= 144 && position.count <= 36);

  const badGround = build(makeSceneryRng(4), budget, () => NaN);
  badGround.update(1 / 60, player, 1, 4, 0);
  check('nonfinite cosmetic height sample cannot break the renderer', Object.values(instanced(THREE, badGround.group)).every(mesh => Array.from(mesh.instanceMatrix.array).every(Number.isFinite)));
}

function testPowderOnDescent(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: blowing powder along the run ---');
  // Use the smallest supported pool, sweeping across the lane as we descend.
  // The only wind here is +x, so a wisp riding with the skier would fail on z.
  const sys = build(makeSceneryRng(4), { ...budget, ambientEmitters: 6 });
  const powder = instanced(THREE, sys.group)['ambient-spindrift'];
  const player = new THREE.Vector3();
  const m = new THREE.Matrix4();
  let minimumAhead = Infinity, wraps = 0;
  let windOnly = true, faded = true, inside = true;
  for (let f = 0; f <= 18 * 30; f++) {
    const previous = powder.instanceMatrix.array.slice();
    player.set(8 * Math.sin(0.8 * f / 30), 0, -15 - 10 * f / 30);
    sys.update(1 / 30, player, 0.8, 5, 0);
    let ahead = 0;
    for (let i = 0; i < powder.count; i++) {
      powder.getMatrixAt(i, m);
      const x = m.elements[12], z = m.elements[14];
      const length = Math.hypot(...m.elements.slice(0, 3));
      if (Math.abs(x) > 147 || Math.abs(z) > 197) inside = false;
      if (Math.abs(x - player.x) < 8 && z < player.z && z > player.z - 20 && length > 1.5) ahead++;
      if (f === 0) continue;
      const k = i * 16;
      const dx = x - previous[k + 12], dz = z - previous[k + 14];
      if (Math.hypot(dx, dz) > 1) {
        wraps++;
        if (length > 0.1 || Math.hypot(...previous.slice(k, k + 3)) > 0.1) faded = false;
      } else if (dx < 0.08 || dx > 0.17 || Math.abs(dz) > 1e-5) windOnly = false;
    }
    // In the final 20 m the view ahead extends beyond the mountain.
    if (player.z >= -175) minimumAhead = Math.min(minimumAhead, ahead);
  }
  check('moving powder covers the next 20 m on a winding descent', minimumAhead >= 2);
  check('visible wisps advect with crosswind independently of skier motion', windOnly);
  check('recycled ribbons fade out on both sides of each wrap', wraps > 0 && faded);
  check('ribbon centres leave room for their tips even at the finish', inside);
}

function testFacadeWind(THREE, createScenery, budget) {
  console.log('--- scenery facade: forwards direction and ground sampler ---');
  const scene = new THREE.Scene();
  const scenery = createScenery(scene, {
    terrain: null, getTerrainHeight: () => 25, courseLine: null,
    difficulty: 'blue', seed: 4, budget,
  });
  const im = instanced(THREE, scenery.group);
  const before = firstMatrix(THREE, im['ambient-clouds']);
  scenery.update(0.1, new THREE.Vector3(), { windStrength: 1, windX: 0, windZ: -4 });
  const after = firstMatrix(THREE, im['ambient-clouds']);
  check('scenery passes the live vector to ambient clouds', after[12] === before[12] && after[14] < before[14]);
  const powder = firstMatrix(THREE, im['ambient-spindrift']);
  check('scenery passes its read-only terrain sampler to powder', powder[13] > 25 && powder[13] < 26);
  scenery.dispose();
}

function testCosmeticNeutral(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: cosmetic-neutral update ---');
  const sys = build(makeSceneryRng(4), budget);
  const player = new THREE.Vector3(3, 4, -25);
  let threw = false;
  try { for (let i = 0; i < 10; i++) sys.update(1 / 60, player, 0.8); } catch { threw = true; }
  check('update does not throw', !threw);
  check('update never mutates the player position', player.x === 3 && player.y === 4 && player.z === -25);
}

function testMaterials(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: render-only materials ---');
  const im = instanced(THREE, build(makeSceneryRng(4), budget).group);
  const all = Object.values(im);
  check('every layer is unlit MeshBasicMaterial', all.every((m) => m.material.isMeshBasicMaterial === true));
  check('every layer is fog-enabled', all.every((m) => m.material.fog === true));
  check('nothing casts or receives a shadow', all.every((m) => m.castShadow === false && m.receiveShadow === false));
  // Perf: all three materials are FrontSide (no DoubleSide) so they share ONE shader program
  // (the flat bird/wisp geometries are double-faced instead) — keeps the layer within the
  // tight perf-budget program ceiling. `im` is referenced to keep the spindrift name checked.
  check('every layer is FrontSide (shares one program; keeps perf-budget)', all.every((m) => m.material.side === THREE.FrontSide) && !!im['ambient-spindrift']);
}

function testDeterminism(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: seeded determinism ---');
  const layout = (sys) => firstMatrix(THREE, instanced(THREE, sys.group)['ambient-birds']);
  const a = layout(build(makeSceneryRng(21), budget));
  const b = layout(build(makeSceneryRng(21), budget));
  const c = layout(build(makeSceneryRng(22), budget));
  check('same seed => identical initial layout', a.every((v, i) => v === b[i]));
  check('different seed => different initial layout', a.some((v, i) => v !== c[i]));
}

function testStreamNeutrality(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: global Math.random neutrality ---');
  const savedRandom = Math.random;
  let calls = 0;
  Math.random = () => { calls++; return savedRandom(); };
  try {
    const sys = build(makeSceneryRng(88), budget);
    check('build consumes no global Math.random', calls === 0);
    const at = calls;
    for (let i = 0; i < 20; i++) sys.update(1 / 60, new THREE.Vector3(), 0.5);
    check('per-frame update consumes no global Math.random', calls === at);
  } finally {
    Math.random = savedRandom;
  }
}

// prefers-reduced-motion: inject a fake matchMedia so the layer freezes, and assert update()
// leaves every matrix untouched.
async function testReducedMotion(THREE, build, makeSceneryRng, budget) {
  console.log('--- ambient life: frozen under prefers-reduced-motion ---');
  const g = /** @type {any} */ (globalThis);
  const prevWindow = g.window;
  g.window = { matchMedia: (q) => ({ matches: /prefers-reduced-motion/.test(q) }) };
  try {
    const sys = build(makeSceneryRng(4), budget);
    const im = instanced(THREE, sys.group);
    const before = firstMatrix(THREE, im['ambient-clouds']);
    for (let i = 0; i < 60; i++) sys.update(1 / 60, new THREE.Vector3(), 1);
    const after = firstMatrix(THREE, im['ambient-clouds']);
    check('reduced-motion freezes the ambient layer (no matrix change)', before.every((v, i) => v === after[i]));
    check('reduced-motion omits static airborne powder', !im['ambient-spindrift'].visible && im['ambient-spindrift'].material.opacity === 0);
  } finally {
    if (prevWindow === undefined) delete g.window; else g.window = prevWindow;
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
