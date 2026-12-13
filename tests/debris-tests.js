// @ts-check
// debris-tests.js — headless unit tests for the crash-shatter wipeout (issue #53).
//
// SnowmanDebris (src/debris.ts) imports only three (bare) and self-guards on
// requestAnimationFrame, so it constructs + runs headless under Node like
// avalanche-tests.js. We drive update(dt) manually (no rAF in Node) against a REAL
// snowman built by createSnowman, so the shatterRoots / world-position / disposal
// paths are exercised on shipped geometry.
//
// Run via:  node tests/debris-tests.js
//
// Uses dynamic import() (like dom_smoke_test.js) rather than top-level `import` so the
// file parses as CommonJS for eslint while still loading the real .ts ES modules + real
// three at runtime (Node strips the erasable types natively).
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }

const flatTerrain = () => 0;
function snowmanGeometries(group) {
  const set = new Set();
  group.traverse(o => { if (o.geometry) set.add(o.geometry); });
  return set;
}
function powderMeshes(scene, snowmanGroup) {
  return scene.children.filter(c => c !== snowmanGroup && c.isMesh);
}

async function main() {
  const THREE = await import('three');
  const { SnowmanDebris } = await import('../src/debris.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { createCrashCamera } = await import('../src/game/crash-camera.ts');

  // ---- shatter() basics ----
  {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);            // adds the group to the scene
    const debris = new SnowmanDebris();
    debris.setTerrainFunction(flatTerrain);
    const before = scene.children.length;
    debris.shatter(scene, snowman, { x: -5, z: -12 });
    check('shatter hides the snowman', snowman.visible === false);
    check('shatter marks the system active', debris.active === true);
    check('shatter spawns fragments into the scene', scene.children.length > before);

    // Powder has its own geometry. Rigid parts reuse the model resources.
    const snowGeoms = snowmanGeometries(snowman);
    const frags = powderMeshes(scene, snowman);
    const ownsAll = frags.length > 0 && frags.every(f => !snowGeoms.has(f.geometry));
    check('powder uses debris-owned geometry', ownsAll);
  }

  // A real, posed skier should split into recognizable clusters from the
  // actual impact pose, with no missing or duplicate meshes (e.g. buttons).
  {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);
    snowman.position.set(-3, 0, -48);
    snowman.rotation.y = Math.PI;
    snowman.userData.parts.torso.rotation.z = -0.19;
    snowman.userData.parts.neck.rotation.x = 0.22;
    snowman.updateWorldMatrix(true, true);
    const originals = [];
    snowman.traverse(o => { if (o instanceof THREE.Mesh) originals.push(o); });
    const debris = new SnowmanDebris();
    const random = Math.random;
    let draws = 0;
    try {
      Math.random = () => { draws++; return random(); };
      debris.shatter(scene, snowman, { x: 0, z: -35 });
    } finally {
      Math.random = random;
    }
    check('neither the impact nor clone UUIDs consume gameplay randomness', draws === 0);
    scene.updateMatrixWorld(true);
    const pieces = scene.children.filter(o => o instanceof THREE.Group && o !== snowman);
    const copies = [];
    for (const p of pieces) p.traverse(o => { if (o instanceof THREE.Mesh) copies.push(o); });
    check('every posed mesh appears once with unchanged geometry, material and world transform',
      copies.length === originals.length && originals.every(source => copies.filter(copy =>
        copy !== source && copy.geometry === source.geometry &&
        (Array.isArray(source.material) ? source.material.every((m, i) => copy.material[i] === m) : copy.material === source.material) &&
        source.matrixWorld.elements.every((v, i) => Math.abs(v - copy.matrixWorld.elements[i]) < 1e-5)
      ).length === 1));
    const head = copies.find(o => o.geometry === snowman.userData.parts.head.geometry);
    const base = copies.find(o => o.geometry === snowman.userData.parts.bottom.geometry);
    const body = copies.find(o => o.geometry === snowman.userData.parts.middle.geometry);
    const camera = new THREE.PerspectiveCamera(75, 390 / 844, 0.1, 1000);
    camera.position.set(-3, 12, -28);
    camera.lookAt(snowman.position);
    const frame = createCrashCamera(camera, snowman.position, { x: 0, z: -35 }, false);
    for (let i = 1; i <= 6; i++) debris.update(0.1);
    const ballCenters = [base, body, head].map(o => o.getWorldPosition(new THREE.Vector3()));
    check('body balls move apart and head rebounds out of the obstacle',
      ballCenters[0].distanceTo(ballCenters[1]) > 4 && ballCenters[2].z > snowman.position.z + 1);
    const shot = frame(0.6);
    shot.updateMatrixWorld();
    check('high-speed impact keeps all three balls in view on a phone',
      ballCenters.every(p => {
        const { x, y, z } = p.project(shot);
        return Math.abs(x) < 0.9 && Math.abs(y) < 0.9 && z > 0 && z < 1;
      }));
    camera.position.set(-3, 8, -48);
    const headShot = createCrashCamera(camera, snowman.position, { x: 0, z: -35 }, true)(0.6);
    check('first-person cutaway stays outside the body and leaves the game camera untouched',
      headShot.position.z > -35 && camera.position.z === -48 && camera.fov === 75);
    camera.aspect = 667 / 375;
    check('repainting a portrait shot after rotation uses landscape framing',
      frame(0.6).aspect === camera.aspect);
    debris.reset();
    check('teardown leaves only original, unmodified skier meshes',
      scene.children.length === 1 && originals.every(o => o.parent && snowman.getObjectById(o.id) === o));
  }

  // Resolve only after a rendered frame, even without MediaRecorder. Simulate
  // a slow phone and a long first-frame stall, then cancel during settling.
  {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);
    const debris = new SnowmanDebris();
    const queue = new Map();
    let id = 0;
    const step = now => {
      const frames = [...queue.values()];
      queue.clear();
      for (const fn of frames) fn(now);
    };
    const prevRequest = globalThis.requestAnimationFrame;
    const prevCancel = globalThis.cancelAnimationFrame;
    try {
      globalThis.requestAnimationFrame = callback => { queue.set(++id, callback); return id; };
      globalThis.cancelAnimationFrame = key => { queue.delete(key); };
      let visible = false;
      const frames = [];
      const preview = debris.shatter(scene, snowman, { x: 2, z: -8 }, {
        render: t => frames.push(t)
      });
      preview?.then(() => { visible = true; });
      step(9000);
      for (let i = 1; i <= 11; i++) step(9000 + 100 * i);
      await Promise.resolve();
      check('preview starts with first separation and waits for rendered motion',
        !!preview && !visible && frames.length === 12 && frames[0] < 0.02);
      step(10200);
      await Promise.resolve();
      check('slow phone can replay while the clip is still settling',
        visible && frames.at(-1) >= 1.15 && debris.active);
      debris.reset();
      check('restart during settling cancels the next repaint', queue.size === 0 && snowman.visible);
      const reduced = debris.shatter(scene, snowman, { x: -2, z: -10 },
        { reducedMotion: true, render: t => frames.push(t) });
      check('reduced motion renders one still with no wait and no loop',
        !reduced && frames.length === 14 && !debris.active && queue.size === 0);
      debris.repaintStill();
      check('resize repaints the same still without starting a loop',
        frames.length === 15 && frames.at(-1) === frames.at(-2) && queue.size === 0);
      debris.reset();
      debris.repaintStill();
      check('resize after restart cannot repaint the old crash', frames.length === 15);
    } finally {
      globalThis.requestAnimationFrame = prevRequest;
      globalThis.cancelAnimationFrame = prevCancel;
    }
  }

  // ---- update() converges; fragments rest on the slope, never sink through ----
  {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);
    const debris = new SnowmanDebris();
    const FLOOR = 10;
    debris.setTerrainFunction(() => FLOOR);          // raised terrain: must not rest at y=0
    debris.shatter(scene, snowman, { x: 2, z: -10 });
    const frags = powderMeshes(scene, snowman);

    let stillSettling = true, steps = 0;
    let sankThrough = false;
    while (stillSettling && steps < 400) {            // up to ~6.7s of 60fps steps
      stillSettling = debris.update(1 / 60);
      for (const f of frags) { if (f.position.y < FLOOR - 0.05) sankThrough = true; }
      steps++;
    }
    check('update() converges (settles within the budget)', stillSettling === false);
    check('settled system reports inactive', debris.active === false);
    check('fragments never sink through the terrain', !sankThrough);
    const minY = Math.min(...frags.map(f => f.position.y));
    check('fragments rest on the raised slope (terrain fn respected, not y=0)', minY > FLOOR - 0.05 && minY < FLOOR + 5);
  }

  // ---- reset() disposes debris-owned assets, re-shows the snowman, leaves it intact ----
  {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);
    const debris = new SnowmanDebris();
    debris.setTerrainFunction(flatTerrain);
    const baseline = scene.children.length;
    debris.shatter(scene, snowman, { x: 0, z: -8 });
    debris.reset();
    check('reset re-shows the snowman', snowman.visible === true);
    check('reset removes all fragments from the scene', scene.children.length === baseline);
    check('reset clears active', debris.active === false);
    // The snowman's own geometry/material must survive the shatter->reset cycle.
    const bottom = snowman.userData.parts.bottom;
    check('snowman geometry intact after reset (not disposed with debris)',
      !!bottom.geometry && !!bottom.geometry.attributes && !!bottom.geometry.attributes.position);
    // Re-usable: a second crash works after a reset (no stale state / leak).
    debris.shatter(scene, snowman, { x: 1, z: -9 });
    check('shatter is reusable after reset', debris.active === true && snowman.visible === false && scene.children.length > baseline);
    debris.reset();
  }

  // ---- reduced motion: still hides + puffs, but no flying tumble (fewer fragments) ----
  {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);
    const full = new SnowmanDebris(); full.setTerrainFunction(flatTerrain);
    full.shatter(scene, snowman, { x: -6, z: -14 }, { reducedMotion: false });
    const fullCount = powderMeshes(scene, snowman).length;
    full.reset();

    const reduced = new SnowmanDebris(); reduced.setTerrainFunction(flatTerrain);
    reduced.shatter(scene, snowman, { x: -6, z: -14 }, { reducedMotion: true });
    const reducedCount = powderMeshes(scene, snowman).length;
    check('reduced-motion still hides the snowman + emits a small puff', snowman.visible === false && reducedCount > 0);
    check('reduced-motion emits fewer fragments than full', reducedCount < fullCount);
    reduced.reset();
  }

  console.log(`\nDEBRIS TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error('debris test harness crashed:', err); process.exit(1); });
