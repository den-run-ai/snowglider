// @ts-check
/**
 * Long-descent preview: the built world (docs/LONG_DESCENT.md).
 *
 * tests/descent-tests.js covers the plan as pure logic. This suite builds the
 * REAL world headlessly, once without and once with the descent, on every level:
 *
 *  1. Flag off, nothing changes: the canonical sheet, the tree list and the rock
 *     list match the production fingerprint, before and after a descent was active.
 *  2. Flag on, the forest stretch is today's forest: the canonical sheet's vertex
 *     buffer is byte-identical and the canonical trees and rocks are an unchanged
 *     prefix of the preview's lists.
 *  3. One height field: every vertex of the added sheet is the corner the gameplay
 *     sampler interpolates, the seam row repeats the canonical edge row, and the
 *     sampler agrees with the drawn triangles between vertices.
 *  4. Obstacles stand on the ground they are drawn on, and a cabin ends the run.
 *  5. A scripted rider finishes the whole preview against the real hazards and the
 *     level's avalanche.
 */
const { JSDOM } = require('jsdom');

let passed = 0, failed = 0;
function check(name, cond, detail) {
  if (cond) { passed++; console.log(`✅ PASS: ${name}`); }
  else { failed++; console.log(`❌ FAIL: ${name}${detail ? ` — ${detail}` : ''}`); }
}

async function main() {
  console.log('\n🏔️  LONG DESCENT: BUILT WORLD TESTS 🏔️');
  console.log('======================================\n');

  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://snowglider.ai/' });
  const g = /** @type {any} */ (globalThis);
  g.window = dom.window;
  g.document = dom.window.document;
  const origCreate = dom.window.document.createElement.bind(dom.window.document);
  dom.window.document.createElement = function (tag) {
    const el = origCreate(tag);
    if (tag === 'canvas') {
      /** @type {any} */ (el).getContext = () => ({
        fillStyle: '', font: '', textAlign: '', textBaseline: '', globalAlpha: 1,
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
        getImageData: (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
        putImageData() {},
        createRadialGradient: () => ({ addColorStop() {} }),
        createLinearGradient: () => ({ addColorStop() {} }),
        fillRect() {}, fillText() {}, beginPath() {}, arc() {}, fill() {},
        clearRect() {}, save() {}, restore() {}, translate() {}, rotate() {}
      });
    }
    return el;
  };

  const THREE = await import('three');
  const RC = await import('../src/run-context.ts');
  const D = await import('../src/descent.ts');
  const terrain = await import('../src/mountains/terrain.ts');
  const { Trees } = await import('../src/mountains/trees.ts');
  const { createTerrain } = await import('../src/mountains/terrain-mesh.ts');
  const { resetRockCaches } = await import('../src/mountains/rocks.ts');
  const { DIFFICULTIES } = await import('../src/difficulty.ts');
  const { courseLineFor, setActiveCourseLine } = await import('../src/course-line.ts');
  const { canonicalLayouts, layoutFingerprint } = await import('./helpers/course-layout.ts');
  const { HISTORICAL_SEEDS, runTierDescent, summarizeTimes } = await import('./helpers/tier-descent.mjs');
  Trees.setEzForestEnabled(false); // synchronous stylized forest for a unit test

  const quiet = (fn) => {
    const _log = console.log, _warn = console.warn;
    console.log = () => {}; console.warn = () => {};
    try { return fn(); } finally { console.log = _log; console.warn = _warn; }
  };
  /** A tier switch reloads the page: start each build from fresh one-time pools. */
  const build = () => {
    resetRockCaches();
    Trees.resetTreePools();
    const scene = new THREE.Scene();
    return { scene, ...quiet(() => createTerrain(scene)) };
  };
  const sameArray = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  const named = (scene, name) => scene.children.find(c => c.name === name);

  for (const config of DIFFICULTIES) {
    const tier = config.id;
    console.log(`\n--- ${tier} ---`);
    const line = config.line.curviness > 0 ? courseLineFor(config) : null;
    const laneOf = line ? line.laneX : () => 0;
    const applyTier = () => {
      setActiveCourseLine(line);
      terrain.setTerrainCorridor(line && config.terrain ? { line, params: config.terrain } : null);
      terrain.setTerrainKickers(config.features ?? null, line);
    };

    // ---------- 1) flag off ----------
    RC.setWorldContext(RC.CANONICAL_WORLD_SEED, false);
    D.setActiveDescent(null);
    applyTier();
    const off = build();
    const offVerts = Float32Array.from(/** @type {Float32Array} */ (off.terrain.geometry.attributes.position.array));
    check(`${tier}: without the flag the layout is the production layout`,
      JSON.stringify(layoutFingerprint(off.treePositions, off.rockPositions)) === JSON.stringify(canonicalLayouts[tier]));
    check(`${tier}: without the flag there is no added sheet and no cabin`,
      !named(off.scene, 'terrain-lower') && !named(off.scene, 'descent-village') &&
      !off.rockPositions.some(r => r.kind === 'cabin'));
    const offBelow = [];
    for (let x = -120; x <= 120; x += 15) for (let z = -201; z >= -380; z -= 7) offBelow.push(terrain.getTerrainHeight(x, z));

    // ---------- 2) flag on ----------
    // The live preview is a practice run on the same world seed.
    RC.setWorldContext(RC.CANONICAL_WORLD_SEED, true);
    const plan = D.createLongDescent({ level: tier });
    D.setActiveDescent(plan);
    applyTier();
    const on = build();
    const onVerts = /** @type {Float32Array} */ (on.terrain.geometry.attributes.position.array);
    check(`${tier}: the canonical sheet is byte-identical in the preview`, sameArray(onVerts, offVerts));
    const canonicalTrees = on.treePositions.slice(0, off.treePositions.length);
    const canonicalRocks = on.rockPositions.slice(0, off.rockPositions.length);
    // New forest chunks are what make trees expensive to draw: the added trees
    // must all fall in 80 m chunk cells the canonical forest already fills.
    {
      const cell = t => `${Math.floor(t.x / 80)},${Math.floor(t.z / 80)}`;
      const existing = new Set(off.treePositions.map(cell));
      const fresh = new Set(on.treePositions.slice(off.treePositions.length).map(cell).filter(c => !existing.has(c)));
      check(`${tier}: the added trees open no new forest chunk`, fresh.size === 0, [...fresh].join(' '));
    }
    check(`${tier}: the forest stretch keeps today's trees and rocks, in order`,
      JSON.stringify(layoutFingerprint(canonicalTrees, canonicalRocks)) === JSON.stringify(canonicalLayouts[tier]));
    const addedTrees = on.treePositions.slice(off.treePositions.length);
    const addedRocks = on.rockPositions.slice(off.rockPositions.length);
    check(`${tier}: the preview adds trees and rocks below the forest only`,
      addedTrees.length > 20 && addedTrees.every(t => t.z < -184) && addedRocks.every(r => r.z < -200),
      `${addedTrees.length} trees, ${addedRocks.length} rocks`);

    // ---------- 3) one height field ----------
    const lower = /** @type {any} */ (named(on.scene, 'terrain-lower'));
    check(`${tier}: the added sheet is in the scene and shares the terrain material`,
      !!lower && lower.material === on.terrain.material);
    const { x0, zTop, step, nx, nz } = plan.sheet;
    const lv = /** @type {Float32Array} */ (lower.geometry.attributes.position.array);
    {
      let cornerMismatch = 0, surfaceMismatch = 0;
      for (let r = 0; r < nz; r++) {
        for (let c = 0; c < nx; c++) {
          const k = (r * nx + c) * 3;
          const x = x0 + c * step, z = zTop - r * step;
          const corner = terrain.lowerSheetCorner(plan, c, r);
          if (lv[k] !== x || lv[k + 2] !== z || lv[k + 1] !== Math.fround(corner)) cornerMismatch++;
          if (r > 0 && terrain.getTerrainHeightUncached(x, z) !== D.descentSurfaceHeight(plan, corner, x, z)) surfaceMismatch++;
        }
      }
      check(`${tier}: every added vertex is the corner the sampler interpolates (${nx * nz} vertices)`, cornerMismatch === 0,
        `${cornerMismatch} mismatches`);
      check(`${tier}: at every added vertex the rider stands on the sheet, the ice or the valley floor`, surfaceMismatch === 0,
        `${surfaceMismatch} mismatches`);
    }
    {
      // Row 0 of each sheet is the seam (z = -200). They must be the same vertices.
      let gaps = 0, shading = 0;
      const un = /** @type {Float32Array} */ (on.terrain.geometry.attributes.normal.array);
      const ln = /** @type {Float32Array} */ (lower.geometry.attributes.normal.array);
      for (let c = 0; c < nx; c++) {
        for (let a = 0; a < 3; a++) {
          if (lv[c * 3 + a] !== onVerts[c * 3 + a]) gaps++;
          if (ln[c * 3 + a] !== un[c * 3 + a]) shading++;
        }
      }
      check(`${tier}: the seam is watertight: both sheets share the edge row exactly`, gaps === 0, `${gaps} differing components`);
      check(`${tier}: the seam row carries the canonical row's normals (no lighting crease)`, shading === 0);
      let jump = 0;
      for (let x = -120; x <= 120; x += 0.5) {
        const above = terrain.getTerrainHeightUncached(x, -200 + 1e-6), below = terrain.getTerrainHeightUncached(x, -200 - 1e-6);
        jump = Math.max(jump, Math.abs(above - below));
      }
      check(`${tier}: the gameplay surface is continuous across the seam`, jump < 1e-4, `largest step ${jump}`);
    }
    {
      // Between vertices the sampler must return the drawn triangle, not a formula.
      const index = /** @type {ArrayLike<number>} */ (lower.geometry.index.array);
      let worst = 0, sampled = 0;
      for (let cell = 7; cell < (nx - 1) * (nz - 1); cell += 97) {
        for (let tri = 0; tri < 2; tri++) {
          const [a, b, c] = [0, 1, 2].map(v => index[(cell * 2 + tri) * 3 + v]);
          const w = [0.2, 0.5, 0.3];
          const at = axis => w[0] * lv[a * 3 + axis] + w[1] * lv[b * 3 + axis] + w[2] * lv[c * 3 + axis];
          const x = at(0), z = at(2), drawn = at(1);
          const expected = D.descentSurfaceHeight(plan, drawn, x, z);
          worst = Math.max(worst, Math.abs(terrain.getTerrainHeightUncached(x, z) - expected));
          sampled++;
        }
      }
      check(`${tier}: between vertices the sampler returns the drawn triangle (${sampled} samples)`, worst < 2e-5, `worst ${worst}`);
    }
    {
      const stamp = RC.getRunStamp();
      const planned = D.descentObstacles(plan, stamp.seed ?? 0, laneOf);
      check(`${tier}: the built trees are the planned trees, minus any on ground too steep to stand on`,
        addedTrees.length <= planned.trees.length && addedTrees.length >= planned.trees.length - 12 &&
        addedTrees.every(t => planned.trees.some(p => p.x === t.x && p.z === t.z)),
        `${addedTrees.length} built of ${planned.trees.length} planned`);
    }

    // ---------- 4) grounded obstacles and the cabins ----------
    {
      const floating = addedTrees.filter(t => Math.abs(t.y - terrain.getTerrainHeight(t.x, t.z)) > 1e-6);
      check(`${tier}: every added tree stands on the ground it is drawn on`, floating.length === 0, `${floating.length} floating`);
      const submerged = addedTrees.filter(t => terrain.getTerrainHeight(t.x, t.z) <= plan.iceY + 0.05);
      check(`${tier}: no added tree stands on the ice or the buried apron`, submerged.length === 0, `${submerged.length}`);
      const cabins = on.rockPositions.filter(r => r.kind === 'cabin');
      check(`${tier}: the cabin colliders are in the hazard list`, cabins.length === plan.colliders.length && cabins.length >= 12);
      const village = /** @type {any} */ (named(on.scene, 'descent-village'));
      check(`${tier}: the cabins are one mesh`, !!village && village.isMesh === true);
      // Every cabin wall reaches the ground at all four corners (no daylight under it).
      const vp = /** @type {Float32Array} */ (village.geometry.attributes.position.array);
      let daylight = 0;
      for (const cabin of plan.cabins) {
        let lowest = Infinity;
        for (let i = 0; i < vp.length; i += 3) {
          if (Math.hypot(vp[i] - cabin.x, vp[i + 2] - cabin.z) < 8) lowest = Math.min(lowest, vp[i + 1]);
        }
        const cos = Math.cos(cabin.yaw), sin = Math.sin(cabin.yaw);
        for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
          const lx = sx * cabin.width / 2, lz = sz * cabin.depth / 2;
          const wx = cabin.x + lx * cos + lz * sin, wz = cabin.z - lx * sin + lz * cos;
          if (lowest > terrain.getTerrainHeight(wx, wz) - 0.02) daylight++;
        }
      }
      check(`${tier}: every cabin wall reaches the ground at its corners`, daylight === 0, `${daylight} corners show daylight`);

      // Ski straight at a cabin: the run ends on the cabin, with its own message.
      const cabin = plan.cabins[0];
      const hit = runTierDescent(1, tier, { descent: plan, withAvalanche: false, rockPositions: cabins,
        steer: ({ pos, velocity }) => {
          // Follow the lane to the run-out, then turn onto the cabin.
          const target = pos.z > cabin.z + 45 ? D.descentLaneX(pos.z - 10, laneOf) : cabin.x;
          const err = pos.x + 0.4 * velocity.x - target;
          return { left: err > 0.4, right: err < -0.4, up: -velocity.z < 6, down: false, jump: false };
        } });
      check(`${tier}: skiing into a cabin ends the run with the cabin's message`,
        !hit.finished && hit.outcome === 'BANG!!! You hit a cabin!', `${hit.outcome} at z=${hit.z.toFixed(1)}`);
    }

    // ---------- 5) the whole preview with the real hazards ----------
    {
      const black = tier === 'black';
      const lead = black ? 0.75 : tier === 'expert' ? 0.95 : 0.85;
      const margin = black ? 1 : tier === 'expert' ? 0.5 : 0.25;
      const pace = black ? 6.5 : tier === 'expert' ? 9 : 7.5;
      // The canonical full-course rider (tests/run-seed-world-tests.js), following the
      // preview's lane below the forest.
      const steer = ({ pos, velocity, line: courseLine, isInAir }) => {
        const err = pos.x + 0.5 * velocity.x - D.descentLaneX(pos.z + velocity.z * lead, courseLine.laneX);
        return { left: err > margin, right: err < -margin, up: !isInAir && -velocity.z < pace, down: false, jump: false };
      };
      const runs = HISTORICAL_SEEDS.map(nonce => {
        RC.rewindRunStreams(nonce);
        return runTierDescent(nonce, tier, { steer, descent: plan, treePositions: on.treePositions, rockPositions: on.rockPositions });
      });
      const wins = runs.filter(r => r.finished && !r.buried);
      const times = summarizeTimes(runs);
      check(`${tier}: ${wins.length}/${runs.length} whole previews finished with real hazards and the level's avalanche`,
        wins.length >= runs.length * 0.8, runs.map(r => r.buried ? 'buried' : r.outcome ?? `stopped at z=${r.z.toFixed(0)}`).join(', '));
      check(`${tier}: a finish is past the lake finish line, not the old one`, wins.every(r => r.z < plan.finishZ && r.z > plan.finishZ - 3));
      const losses = runs.filter(r => !wins.includes(r)).map(r => `${r.buried ? 'buried' : r.outcome ?? 'stopped'} at z=${r.z.toFixed(0)}`);
      console.log(`    ${tier}: finish ${wins.length}/${runs.length}, min/median/max ${times.min.toFixed(1)}/${times.median.toFixed(1)}/${times.max.toFixed(1)} s${losses.length ? `; lost: ${losses.join(', ')}` : ''}`);
      check(`${tier}: no run is lost on the added ground`, runs.every(r => wins.includes(r) || r.z > D.SEAM_Z), losses.join(', '));
      if (config.avalanche.enabled) {
        check(`${tier}: the slide is retired in the meadows on every finished run`, wins.every(r => r.retired >= 1));
      } else {
        check(`${tier}: no slide ever starts`, runs.every(r => r.retired === 0 && r.minDist === Infinity));
      }
    }

    // ---------- 6) the lake never holds a rider ----------
    {
      // Arrive slowly and hold Brake from the shore to the line. Without the lake
      // glide this rider stops on the ice a few metres short of the finish.
      const iceSpeeds = [];
      const braker = ({ pos, velocity, line: courseLine }) => {
        if (D.onLakeIce(plan, pos.x, pos.z, terrain.getTerrainHeight(pos.x, pos.z))) {
          iceSpeeds.push(-velocity.z);
          return { left: false, right: false, up: false, down: true, jump: false };
        }
        const err = pos.x + 0.5 * velocity.x - D.descentLaneX(pos.z - 6, courseLine.laneX);
        const slow = pos.z < plan.finishZ + 40;
        return { left: err > 0.5, right: err < -0.5, up: -velocity.z < (slow ? 3 : 6), down: slow && -velocity.z > 4.5, jump: false };
      };
      const run = runTierDescent(1, tier, { steer: braker, descent: plan, withAvalanche: false });
      // The first sample is the speed carried onto the ice; the glide acts from then on.
      const onIce = iceSpeeds.slice(1);
      check(`${tier}: a rider holding Brake from the shore still crosses the line`,
        run.finished && run.z < plan.finishZ, `${run.outcome ?? 'stopped'} at z=${run.z.toFixed(1)} after ${iceSpeeds.length} steps on the ice`);
      check(`${tier}: the brake takes him down to the glide and no lower`,
        onIce.length > 60 && Math.min(...onIce) >= D.ICE_GLIDE_SPEED - 1e-9 && Math.min(...onIce) <= D.ICE_GLIDE_SPEED + 1e-9,
        `slowest ${Math.min(...onIce).toFixed(3)} m/s over ${onIce.length} steps`);
    }

    // ---------- flag off again ----------
    D.setActiveDescent(null);
    applyTier();
    RC.setWorldContext(RC.CANONICAL_WORLD_SEED, false);
    let k = 0, drift = 0;
    for (let x = -120; x <= 120; x += 15) for (let z = -201; z >= -380; z -= 7) if (terrain.getTerrainHeight(x, z) !== offBelow[k++]) drift++;
    check(`${tier}: with the descent cleared the sampler below the sheet is today's again`, drift === 0, `${drift} of ${k}`);
    const again = build();
    check(`${tier}: a build after the preview is the production layout again`,
      JSON.stringify(layoutFingerprint(again.treePositions, again.rockPositions)) === JSON.stringify(canonicalLayouts[tier]) &&
      sameArray(/** @type {Float32Array} */ (again.terrain.geometry.attributes.position.array), offVerts) &&
      !named(again.scene, 'terrain-lower'));
  }

  setActiveCourseLine(null);
  terrain.setTerrainCorridor(null);
  terrain.setTerrainKickers(null);
  RC.setRunSeed(null);

  console.log(`\nTests completed: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
