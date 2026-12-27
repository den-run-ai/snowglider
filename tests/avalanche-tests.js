// @ts-check
/**
 * Avalanche system tests for SnowGlider.
 *
 * Phase 2.1 (issue #84): these run against the REAL `src/avalanche.ts` ES module
 * and real three.js from npm. The previous version evaluated the source with
 * `new Function(src)` and a hand-rolled THREE mock plus a parallel
 * `TestAvalancheSystem` reimplementation; that injection pattern can't load a
 * module that uses `import`/`export`, so it's gone. We now `import()` the actual
 * class and exercise it directly — every assertion validates shipped code.
 *
 * three's geometry/material/mesh constructors need no WebGL context, so the real
 * AvalancheSystem constructs fine headless under Node (no renderer involved).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const ts = require('typescript');

// Custom assert helpers
function assert(condition, message) {
  if (!condition) {
    throw new Error(message || 'Assertion failed');
  }
  return true;
}

function assertEquals(a, b, message) {
  if (a !== b) {
    throw new Error(message || `Expected ${a} to equal ${b}`);
  }
  return true;
}

function assertApprox(a, b, tolerance, message) {
  if (Math.abs(a - b) > tolerance) {
    throw new Error(message || `Expected ${a} to be approximately equal to ${b} (±${tolerance})`);
  }
  return true;
}

let passCount = 0;
let failCount = 0;

async function importTranspiledTypeScriptModule(sourcePath) {
  // Resolve transitive renderer modules too (avalanche -> billboard batch ->
  // scenery RNG), including when this suite is launched with plain node.
  await import('./loaders/register-ts-resolve.mjs');
  // The transpiled copy lives in a temp dir, so sibling `./x.js` specifiers
  // (e.g. avalanche.ts -> './run-context.js', #400) would dangle. Rewrite them
  // to absolute file:// URLs of the real `.ts` sources — Node's type stripping
  // imports those directly, exactly as the other suites do.
  const srcDir = path.dirname(sourcePath);
  const source = fs.readFileSync(sourcePath, 'utf8')
    .replace(/from '(\.\/[^']+)\.js'/g, (_m, rel) =>
      `from '${pathToFileURL(path.join(srcDir, `${rel}.ts`)).href}'`);
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ES2022,
      target: ts.ScriptTarget.ES2022,
      sourceMap: false
    },
    fileName: sourcePath
  });

  const tempDir = path.join(__dirname, '.tmp-avalanche-tests');
  const tempPath = path.join(tempDir, `avalanche-${process.pid}-${Date.now()}.mjs`);
  fs.mkdirSync(tempDir, { recursive: true });
  fs.writeFileSync(tempPath, transpiled.outputText, 'utf8');

  try {
    return await import(pathToFileURL(tempPath).href);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

function runTest(name, testFn) {
  try {
    testFn();
    console.log(`✅ PASS: ${name}`);
    passCount++;
  } catch (error) {
    console.log(`❌ FAIL: ${name}`);
    console.log(`   Error: ${error instanceof Error ? error.message : String(error)}`);
    failCount++;
  }
}

async function main() {
  // Real three.js (npm) and the real avalanche module under test.
  const THREE = await import('three');
  // Phase 3.0 (issue #84): avalanche is now `.ts`. Transpile it to temporary ESM
  // for Node tests so this suite does not depend on Node's native type-stripping
  // support. The browser/dev/build paths still exercise Vite's TypeScript loader.
  const {
    AvalancheSystem, resolveBurialOutcome,
    powderSightFade, leadingBoulder, shapeSnowClump,
    POWDER_LENS_NEAR, POWDER_LENS_FAR, POWDER_SIGHT_MIN, POWDER_LANE_HALF_WIDTH,
  } = await importTranspiledTypeScriptModule(
    path.join(__dirname, '..', 'src', 'avalanche.ts')
  );

  // Each test gets a fresh real scene; the system adds its InstancedMesh to it.
  const makeSystem = (count) => new AvalancheSystem(new THREE.Scene(), count);

  console.log('\n🏔️ SNOWGLIDER AVALANCHE TESTS 🏔️');
  console.log('==================================\n');

  // Test 1: Avalanche Initialization
  runTest('Avalanche Initialization', () => {
    const avalanche = makeSystem(50);

    assertEquals(avalanche.count, 50, 'Avalanche should have specified count');
    assertEquals(avalanche.active, false, 'Avalanche should start inactive');
    assert(avalanche.positions instanceof Float32Array, 'Positions should be Float32Array');
    assert(avalanche.velocities instanceof Float32Array, 'Velocities should be Float32Array');
  });

  runTest('Only an active avalanche submits boulder instances', () => {
    const system = makeSystem(20);
    for (let i = 0; i < 2; i++) {
      assertEquals(system.mesh.count, 0, 'initial and reset pool have no active instances');
      system.trigger({ x: 0, y: 12, z: -100 });
      assertEquals(system.mesh.count, system.count, 'trigger restores the whole pool');
      system.reset();
    }
    system.dispose();
  });

  // Test 2: Terrain Function Connection
  runTest('Terrain Function Connection', () => {
    const avalanche = makeSystem(10);

    const mockTerrainFn = (x, z) => x * 0.1 + z * 0.1;
    avalanche.setTerrainFunction(mockTerrainFn);

    assert(avalanche.getTerrainHeight !== null, 'Terrain function should be set');
    assertApprox(avalanche.getTerrainHeight(10, 20), 3, 0.01, 'Terrain function should work');
  });

  // Test 3: Avalanche Trigger
  runTest('Avalanche Trigger', () => {
    const avalanche = makeSystem(20);
    const playerPos = { x: 0, y: 10, z: -50 };

    assertEquals(avalanche.active, false, 'Should start inactive');

    avalanche.trigger(playerPos);

    assertEquals(avalanche.active, true, 'Should be active after trigger');

    // Check that boulders are spawned behind player (positive Z offset)
    let behindCount = 0;
    for (let i = 0; i < avalanche.count; i++) {
      if (avalanche.positions[i * 3 + 2] > playerPos.z) {
        behindCount++;
      }
    }
    assert(behindCount > avalanche.count * 0.8, 'Most boulders should spawn behind player');
  });

  // Test 4: Avalanche Physics Update
  runTest('Avalanche Physics Update', () => {
    const avalanche = makeSystem(10);
    avalanche.setTerrainFunction(() => 0); // Flat terrain

    avalanche.trigger({ x: 0, y: 10, z: -50 });

    // Store initial positions
    const initialZ = [];
    for (let i = 0; i < avalanche.count; i++) {
      initialZ.push(avalanche.positions[i * 3 + 2]);
    }

    // Update for several frames
    for (let i = 0; i < 10; i++) {
      avalanche.update(0.016); // ~60fps
    }

    // Check that boulders moved downhill (negative Z)
    let movedDownhill = 0;
    for (let i = 0; i < avalanche.count; i++) {
      if (avalanche.positions[i * 3 + 2] < initialZ[i]) {
        movedDownhill++;
      }
    }
    assert(movedDownhill > avalanche.count * 0.8, 'Most boulders should move downhill');
  });

  // Test 5: Burial Detection
  runTest('Burial Detection (Collision)', () => {
    const avalanche = makeSystem(10);

    // Manually place a boulder at the player position
    avalanche.active = true;
    avalanche.positions[0] = 0;  // x
    avalanche.positions[1] = 5;  // y
    avalanche.positions[2] = -50; // z
    avalanche.sizes[0] = 1;

    // Player at same position
    const playerAtBoulder = { x: 0, y: 5, z: -50 };
    assert(avalanche.checkBurial(playerAtBoulder), 'Should detect burial when player at boulder');

    // Player far away
    const playerFarAway = { x: 100, y: 5, z: 100 };
    assert(!avalanche.checkBurial(playerFarAway), 'Should not detect burial when player far away');
  });

  // Test 6: Closest Distance Calculation
  runTest('Closest Distance Calculation', () => {
    const avalanche = makeSystem(3);

    avalanche.active = true;
    // Place all boulders at known positions
    avalanche.positions[0] = 10; avalanche.positions[1] = 0; avalanche.positions[2] = 0;
    avalanche.positions[3] = 20; avalanche.positions[4] = 0; avalanche.positions[5] = 0;
    avalanche.positions[6] = 30; avalanche.positions[7] = 0; avalanche.positions[8] = 0;

    const playerPos = { x: 0, y: 0, z: 0 };
    const closest = avalanche.getClosestDistance(playerPos);

    assertApprox(closest, 10, 0.1, 'Closest distance should be 10');
  });

  // Test 7: Avalanche Passed Detection
  runTest('Avalanche Passed Detection', () => {
    const avalanche = makeSystem(10);

    avalanche.active = true;
    // Place all boulders far ahead of player (downhill)
    for (let i = 0; i < avalanche.count; i++) {
      avalanche.positions[i * 3 + 2] = -100; // Far downhill
    }

    const playerPos = { x: 0, y: 0, z: -50 };
    assert(avalanche.hasPassed(playerPos), 'Should detect avalanche has passed');

    // Reset and place boulders behind player
    for (let i = 0; i < avalanche.count; i++) {
      avalanche.positions[i * 3 + 2] = -30; // Behind player
    }
    assert(!avalanche.hasPassed(playerPos), 'Should not detect passed when boulders behind');
  });

  // Test 8: Avalanche Reset
  runTest('Avalanche Reset', () => {
    const avalanche = makeSystem(10);

    avalanche.trigger({ x: 0, y: 10, z: -50 });
    assertEquals(avalanche.active, true, 'Should be active after trigger');

    avalanche.reset();
    assertEquals(avalanche.active, false, 'Should be inactive after reset');
  });

  // Test 9: No Burial When Inactive
  runTest('No Burial When Inactive', () => {
    const avalanche = makeSystem(10);

    // Place boulder at player position but don't activate
    avalanche.positions[0] = 0;
    avalanche.positions[1] = 5;
    avalanche.positions[2] = -50;
    avalanche.sizes[0] = 1;

    const playerPos = { x: 0, y: 5, z: -50 };
    assert(!avalanche.checkBurial(playerPos), 'Should not detect burial when avalanche inactive');
  });

  // Test 10: Distance Trigger Integration
  runTest('Distance Trigger Logic', () => {
    // Simulate the trigger logic from snowglider.js
    const startZ = -15;
    const triggerDistance = 80;
    let avalancheTriggered = false;
    const lastAvalancheZ = startZ;

    // Simulate player moving downhill
    const positions = [-15, -30, -50, -80, -100];

    for (const posZ of positions) {
      const distanceTraveled = lastAvalancheZ - posZ;

      if (!avalancheTriggered && distanceTraveled > triggerDistance) {
        avalancheTriggered = true;
      }
    }

    assert(avalancheTriggered, 'Avalanche should trigger after traveling 80 units');
  });

  // Test 11: Real module disables frustum culling (r160 regression guard)
  // From three r160 an InstancedMesh frustum-culls against bounds cached while
  // _hideAll() parks the boulders offscreen, which would make a triggered
  // avalanche invisible. The fix is mesh.frustumCulled = false in the
  // constructor — assert it on the real mesh built with real three.
  runTest('Real AvalancheSystem disables frustum culling (r160)', () => {
    const realSystem = makeSystem(8);
    assert(realSystem.mesh && realSystem.mesh.isInstancedMesh === true,
      'avalanche.js should build a real THREE.InstancedMesh');
    assertEquals(realSystem.mesh.frustumCulled, false,
      'InstancedMesh.frustumCulled must be false so hidden-then-moved boulders are not culled');
  });

  // Test 12: Mesh is added to the provided scene
  runTest('Avalanche mesh is added to the scene', () => {
    const scene = new THREE.Scene();
    const avalanche = new AvalancheSystem(scene, 8);
    assert(scene.children.includes(avalanche.mesh),
      'Constructor should add its InstancedMesh to the scene');
    avalanche.dispose();
    assert(!scene.children.includes(avalanche.mesh),
      'dispose() should remove the mesh from the scene');
  });

  // Test 13: Avalanche-dodge decision core (jump-system completion JP-3, #47).
  // The pure resolver the loop applies at its checkBurial() site. Pins the plan's
  // exploit guards headlessly (harness gate 4): provenance (auto-jump air never
  // dodges), once-per-slide award, and grounded presses changing nothing.
  runTest('Dodge window: provenance + once-per-slide + grounded-press guards', () => {
    // No overlap => safe, regardless of any input/air state (holding Jump near the
    // slide does nothing).
    assertEquals(resolveBurialOutcome(false, false, false, false), 'safe',
      'no overlap, grounded: safe');
    assertEquals(resolveBurialOutcome(false, true, true, false), 'safe',
      'no overlap, deliberate air: safe (nothing to dodge)');
    // Overlap while grounded => buried — a grounded jump-press is irrelevant.
    assertEquals(resolveBurialOutcome(true, false, false, false), 'buried',
      'overlap, grounded: buried');
    assertEquals(resolveBurialOutcome(true, false, true, false), 'buried',
      'overlap, grounded with a stale playerJump flag: still buried (must be airborne)');
    // Overlap during NON-deliberate air (auto-jump / hop: playerJump false) => buried.
    assertEquals(resolveBurialOutcome(true, true, false, false), 'buried',
      'overlap, auto-jump air: buried (provenance gate)');
    // Overlap during a deliberate jump => dodge; first frame of the slide awards.
    assertEquals(resolveBurialOutcome(true, true, true, false), 'dodgedFirst',
      'overlap, deliberate air, unawarded slide: dodge + award');
    assertEquals(resolveBurialOutcome(true, true, true, true), 'dodged',
      'overlap, deliberate air, already awarded: immune, no second award');
  });

  // Test 14: One award per slide, end to end over a simulated overlap window —
  // the loop's usage pattern: award on 'dodgedFirst', flag sticks for the slide.
  runTest('Dodge window: a multi-frame overlap pays exactly one award', () => {
    let dodgeAwarded = false;
    let awards = 0;
    let buried = 0;
    for (let frame = 0; frame < 10; frame++) {
      const outcome = resolveBurialOutcome(true, true, true, dodgeAwarded);
      if (outcome === 'dodgedFirst') { dodgeAwarded = true; awards++; }
      else if (outcome === 'buried') buried++;
    }
    assertEquals(awards, 1, 'exactly one award across a 10-frame overlap');
    assertEquals(buried, 0, 'never buried while the deliberate-jump air phase lasts');
    // The slide resets (hasPassed) => the flag re-arms for the NEXT slide.
    dodgeAwarded = false;
    assertEquals(resolveBurialOutcome(true, true, true, dodgeAwarded), 'dodgedFirst',
      'a fresh slide can be dodged (and awarded) again');
  });

  // --- The slide in view (cosmetic layer): the player has to be able to SEE it. -----

  // Test 15: boulders are snow clumps — a rounder, lumpy white mesh. The physics
  // radius (sizes[]) is not the mesh, so the collision rule is unchanged by the look.
  runTest('Boulders are lumpy white snow clumps of unit mean radius', () => {
    const avalanche = makeSystem(8);
    const position = avalanche.mesh.geometry.getAttribute('position');
    let sum = 0, min = Infinity, max = -Infinity;
    for (let i = 0; i < position.count; i++) {
      const r = Math.hypot(position.getX(i), position.getY(i), position.getZ(i));
      sum += r; min = Math.min(min, r); max = Math.max(max, r);
    }
    assertApprox(sum / position.count, 1, 0.06, 'mean radius stays 1, so a boulder still looks its collision size');
    assert(max - min > 0.12, 'the clump is lumpy, not a sphere');
    assert(min > 0.7 && max < 1.3, 'and never spiky');
    assert(position.count > 60, 'rounder than the old 20-face icosahedron');
    const material = avalanche.mesh.material;
    assertEquals(material.color.getHex(), 0xffffff, 'snow white');
    // Flat shading is kept so the material compiles to the same shader program as
    // before: colour and emissive are uniforms, a smooth variant is one more program.
    assert(material.flatShading === true, 'flat shaded: no extra shader program for the boulders');
    assert(material.emissive.b > material.emissive.r, 'shadowed sides stay cool blue, not grey');
    const sphere = avalanche.mesh.geometry.boundingSphere;
    assert(sphere && sphere.radius >= max - 1e-6, 'the bounding sphere was recomputed after shaping');
    // Deterministic: a second clump is byte-identical (no random draws in the shape).
    const again = new THREE.IcosahedronGeometry(1, 1);
    shapeSnowClump(again);
    const other = again.getAttribute('position');
    for (let i = 0; i < position.count; i++) {
      assertEquals(other.getX(i), position.getX(i), 'shape is deterministic');
    }
    again.dispose();
    avalanche.dispose();
  });

  // Test 16: the powder never hides the rider. Puffs fade near the lens and in the
  // corridor between camera and rider; the slide beyond the rider keeps its full body.
  runTest('Powder sight fade: clear at the lens and along the camera-to-rider line', () => {
    const cam = [0, 20, 20], rider = [0, 4, 0];
    const fade = (x, y, z, size = 4) => powderSightFade(x, y, z, size, cam[0], cam[1], cam[2], rider[0], rider[1], rider[2]);
    assertEquals(fade(cam[0], cam[1], cam[2] - 1), 0, 'a puff on the lens is gone (no white-out)');
    assert(fade(0, 20, 20 - (POWDER_LENS_NEAR + 2 + 0.5 * (POWDER_LENS_FAR - POWDER_LENS_NEAR))) > 0,
      'and it comes back with distance');
    assertEquals(fade(40, 4, -30), 1, 'a puff well off the sightline, far from the lens, is untouched');
    assertEquals(fade(0, 4, -25), 1, 'the slide BEYOND the rider keeps its full body');
    const onLine = fade(0, 9, 6.25);
    assert(onLine <= POWDER_SIGHT_MIN + 0.02 && onLine >= 0, 'a puff between camera and rider is thinned to a wisp');
    const beside = fade(9, 9, 6.25);
    assert(beside > onLine + 0.3, 'beside the corridor the cloud keeps most of its body');
    // Monotonic across the corridor: further off the sightline is never thinner.
    let last = -1;
    for (let x = 0; x <= 12; x += 0.5) {
      const v = fade(x, 9, 6.25);
      assert(v >= last - 1e-9 && v >= 0 && v <= 1, 'fade grows with distance off the sightline');
      last = v;
    }
    // Camera on top of the rider (degenerate axis): only the lens rule applies.
    assertEquals(powderSightFade(30, 0, 0, 2, 0, 0, 0, 0, 0, 0), 1, 'no sightline: the lens rule alone');
    assert(Number.isFinite(powderSightFade(0, 0, 0, 0, 0, 0, 0, 1, 1, 1)), 'finite at the camera');
  });

  // Test 17: front puffs are born at the leading edge, in the rider's lane.
  runTest('Leading boulder: the most downhill of three, biased to the rider lane', () => {
    //                x   y   z
    const positions = [0, 0, -10, /* 0 */ 5, 0, -30, /* 1 */ -4, 0, -20, /* 2 */ 80, 0, -34 /* 3 */];
    assertEquals(leadingBoulder(positions, 0, 1, 2), 1, 'the most downhill (lowest z) wins');
    assertEquals(leadingBoulder(positions, 2, 2, 2), 2, 'one candidate is itself');
    assertEquals(leadingBoulder(positions, 0, 1, 3), 3, 'with no lane, the far-flank leader wins');
    assertEquals(leadingBoulder(positions, 0, 1, 3, 0), 1, 'in the rider lane it loses to the leader near him');
    assertEquals(leadingBoulder(positions, 0, 1, 3, 80), 3, 'unless the rider is over there');
    assertEquals(leadingBoulder(positions, 0, 1, 3, NaN), 3, 'a NaN lane is no lane');
    assert(POWDER_LANE_HALF_WIDTH > 0);
  });

  // Test 18: the cosmetic front queries the tree-shed layer reads.
  runTest('Slide front queries: getFrontZ / reaches are cosmetic reads of the boulders', () => {
    const avalanche = makeSystem(12);
    avalanche.setTerrainFunction(() => 0);
    assertEquals(avalanche.getFrontZ(), Infinity, 'no slide: no front');
    assertEquals(avalanche.reaches(0, 0, 1000), false, 'no slide: nothing is reached');
    avalanche.trigger({ x: 0, y: 0, z: -50 });
    const before = Array.from(avalanche.positions);
    avalanche.updateCosmetics(1 / 60);
    let lead = Infinity;
    for (let i = 0; i < avalanche.count; i++) lead = Math.min(lead, avalanche.positions[i * 3 + 2]);
    assertEquals(avalanche.getFrontZ(), lead, 'the front is the most downhill boulder');
    assert(avalanche.reaches(avalanche.positions[0], avalanche.positions[2], 0.5), 'a boulder reaches its own spot');
    assertEquals(avalanche.reaches(avalanche.positions[0] + 500, avalanche.positions[2], 5), false, 'not half a kilometre away');
    // Cosmetics with a viewer and subject never move a boulder.
    avalanche.updateCosmetics(1 / 60, { x: 0, y: 20, z: -30 }, { x: 0, y: 0, z: -50 });
    assert(before.every((v, i) => v === avalanche.positions[i]), 'updateCosmetics leaves boulder positions untouched');
    avalanche.updatePhysics(1 / 60);
    avalanche.updateCosmetics(1 / 60);
    let next = Infinity;
    for (let i = 0; i < avalanche.count; i++) next = Math.min(next, avalanche.positions[i * 3 + 2]);
    assertEquals(avalanche.getFrontZ(), next, 'and tracks the slide as physics advances it');
    avalanche.reset();
    assertEquals(avalanche.getFrontZ(), Infinity, 'reset clears the front');
    assertEquals(avalanche.reaches(0, -50, 1000), false);
    avalanche.dispose();
  });

  // Test 19: the live powder under a (stubbed) DOM. The rider stays visible from the
  // camera, the cloud beyond him keeps its body, and the pool size (the batch budget)
  // is unchanged.
  await (async () => {
    const { JSDOM } = require('jsdom');
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    const g = /** @type {any} */ (globalThis);
    const hadWindow = 'window' in g, hadDocument = 'document' in g;
    g.window = dom.window;
    g.document = dom.window.document;
    const origCreate = dom.window.document.createElement.bind(dom.window.document);
    dom.window.document.createElement = function (tag) {
      const el = origCreate(tag);
      if (tag === 'canvas') {
        el.getContext = () => ({
          fillStyle: '', createRadialGradient: () => ({ addColorStop() {} }),
          createLinearGradient: () => ({ addColorStop() {} }), fillRect() {},
        });
      }
      return el;
    };
    const { setRunSeed, resetRunStreams } = await import('../src/run-context.ts');
    runTest('Live powder: the rider stays in view and the pool budget is unchanged', () => {
      setRunSeed(null);
      resetRunStreams();
      const realRandom = Math.random;
      const avalanche = makeSystem(60);
      avalanche.setTerrainFunction(() => 0);
      assertEquals(avalanche.powder.length, 260, 'the powder pool (billboard budget) is still 260 sprites');
      let seed = 7;
      Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      avalanche.trigger({ x: 0, y: 0, z: -50 });
      Math.random = () => { throw new Error('powder drew from global Math.random'); };
      // The camera sits uphill of the rider, INSIDE the slide: the old white-out.
      const rider = { x: 0, y: 0, z: -50 };
      const viewer = { x: 0, y: 12, z: -24 };
      try {
        for (let f = 0; f < 90; f++) {
          avalanche.updatePhysics(1 / 60);
          avalanche.updateCosmetics(1 / 60, viewer, rider);
        }
      } finally {
        Math.random = realRandom;
      }
      const live = avalanche.powder.filter(p => p.userData.active);
      assert(live.length > 100, `a live slide fills the cloud (${live.length} puffs)`);
      let nearLens = 0, corridor = 0, corridorSolid = 0, bodySolid = 0;
      for (const p of live) {
        const d = Math.hypot(p.position.x - viewer.x, p.position.y - viewer.y, p.position.z - viewer.z);
        const half = p.scale.x * 0.5;
        if (d - half < POWDER_LENS_NEAR) {
          nearLens++;
          assertEquals(p.material.opacity, 0, 'a puff on the lens is fully faded');
        }
        // In the corridor: between camera and rider, within 1 m of the sightline.
        const ax = rider.x - viewer.x, ay = rider.y + 4 - viewer.y, az = rider.z - viewer.z;
        const t = ((p.position.x - viewer.x) * ax + (p.position.y - viewer.y) * ay + (p.position.z - viewer.z) * az) / (ax * ax + ay * ay + az * az);
        const off = Math.hypot(p.position.x - viewer.x - ax * t, p.position.y - viewer.y - ay * t, p.position.z - viewer.z - az * t);
        if (t > 0.05 && t < 0.95 && off < 1) {
          corridor++;
          if (p.material.opacity > 0.2) corridorSolid++;
        } else if (p.material.opacity > 0.3) {
          bodySolid++;
        }
        assert(p.material.opacity >= 0 && p.material.opacity <= 1, 'opacity stays in range');
        assert(p.material.color.r <= 1 && p.material.color.r >= 0.79 && p.material.color.b >= 0.96, 'tint runs cool to white');
        assert(p.visible === true, 'a faded puff is still counted live (the batch skips it by opacity)');
      }
      assert(nearLens > 0 && corridor > 0, 'the scenario puts puffs on the lens and in the corridor');
      assertEquals(corridorSolid, 0, `nothing solid between camera and rider (${corridor} puffs in the corridor)`);
      assert(bodySolid > 20, `the rest of the slide keeps its body (${bodySolid} solid puffs)`);
      // Without a viewer (harness entry point update(dt)) nothing is faded by sight.
      const plain = makeSystem(60);
      plain.setTerrainFunction(() => 0);
      seed = 7;
      Math.random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
      plain.trigger({ x: 0, y: 0, z: -50 });
      Math.random = realRandom;
      for (let f = 0; f < 90; f++) plain.update(1 / 60);
      assert(plain.powder.filter(p => p.userData.active && p.material.opacity > 0.3).length > bodySolid,
        'with no viewer the cloud is denser (no sight fade applied)');
      // A reset hides every puff.
      avalanche.reset();
      assert(avalanche.powder.every(p => !p.visible && p.material.opacity === 0), 'reset clears the cloud');
      console.log(`   live ${live.length}, on the lens ${nearLens}, in the corridor ${corridor}, solid elsewhere ${bodySolid}`);
      avalanche.dispose();
      plain.dispose();
    });
    if (!hadWindow) delete g.window;
    if (!hadDocument) delete g.document;
  })();

  // Print test summary
  console.log(`\n==================================`);
  console.log(`Tests completed: ${passCount} passed, ${failCount} failed`);

  // Exit with appropriate code for CI integration
  process.exit(failCount > 0 ? 1 : 0);
}

main().catch((err) => {
  console.error('Avalanche test harness crashed:', err);
  process.exit(1);
});
