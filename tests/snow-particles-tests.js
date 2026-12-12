// @ts-check
// snow-particles-tests.js — headless coverage for the snow-particle correctness pass
// (completion-plan PR-V1): snowflakes + ski splash render as diffuse snow, not emitters.
//
// What this locks in:
//   1. BLENDING — flake + splash materials use NormalBlending (never Additive: snow is
//      a diffuse scatterer; additive washed out over bright snow and glowed cyan against
//      dark trees — the avalanche powder cloud already documented this) and keep
//      depthWrite off so transparent sprites never punch holes in each other.
//   2. SHARING — the 1000 flakes share a few opacity-bucket materials and ONE texture
//      (they used to clone a material each, solely for a rotation that is invisible on
//      a radially symmetric texture). The splash pool keeps per-sprite materials by
//      design (its per-particle lifetime fade animates material.opacity, which sprites
//      cannot express per-instance) but shares its two textures.
//   3. FRAME-RATE INDEPENDENCE — bounded flutter and air-drag displacement agree
//      after equal elapsed time; the shared wind remains visible through flutter.
//   4. TEARDOWN — with shared materials, teardownSnowflakes disposes each UNIQUE
//      material/texture exactly once (Set-based dedup), stays idempotent, and detaches
//      every sprite.
//
// createSnowflakes/createSnowSplash paint their sprite textures on a 2d canvas, so this
// suite installs a minimal document/canvas shim (gradient + fillRect only — exactly the
// ops the painters use) before loading the module; THREE.CanvasTexture never touches
// the GPU headless. CommonJS + dynamic import like the other suites, so the
// register-ts-resolve loader resolves the `.ts` sources + 'three' from npm.
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }

// --- Minimal 2d-canvas shim (the only DOM the snow painters touch) -----------
function fakeCanvas() {
  const gradient = { addColorStop() {} };
  const ctx = {
    fillStyle: null,
    createRadialGradient: () => gradient,
    fillRect() {},
  };
  return { width: 0, height: 0, getContext: () => ctx };
}

async function main() {
  // Install before load so module-eval and call-time both see it.
  globalThis.document = /** @type {any} */ ({
    createElement(tag) {
      if (tag !== 'canvas') throw new Error(`unexpected createElement(${tag})`);
      return fakeCanvas();
    }
  });

  const THREE = await import('three');
  const { Snow } = await import('../src/snow.ts');

  // ---- snowflakes: blending + material/texture dedup -------------------------
  console.log('--- snowflakes: diffuse blending + shared bucket materials ---');
  const scene = new THREE.Scene();
  const flakes = Snow.createSnowflakes(scene);
  {
    check('creates the full flake simulation pool (1000 detached handles)', flakes.length === 1000);
    check('the scene renders snowfall in one billboard batch',
      scene.children.length === 1 && scene.children[0].name === 'snowBillboards' && flakes.every((f) => !f.parent));

    const mats = new Set(flakes.map((f) => /** @type {any} */ (f).material));
    const texes = new Set([...mats].map((m) => m.map));
    check(`flakes share opacity-bucket materials, not one clone each (${mats.size} uniques)`,
      mats.size >= 2 && mats.size <= 4);
    check('all flake materials share ONE texture', texes.size === 1);
    check('every flake material uses NormalBlending (diffuse snow, not an emitter)',
      [...mats].every((m) => m.blending === THREE.NormalBlending));
    check('every flake material is transparent with depthWrite off',
      [...mats].every((m) => m.transparent === true && m.depthWrite === false));
    check('opacity buckets vary across the pool (visual variance retained)',
      new Set([...mats].map((m) => m.opacity)).size === mats.size);
    check('per-flake rotation is gone (a no-op on a radially symmetric texture)',
      flakes.every((f) => f.userData.rotationSpeed === undefined));
  }

  // Headless player spawn and a steep, moving descent. Near flakes should
  // remain within sight and move in the air, independent of camera travel.
  {
    const { Wind } = await import('../src/wind.js');
    const player = { x: 0, y: Snow.getTerrainHeight(0, -15), z: -15 };
    Wind.reset();
    Snow.resetSnowflakes(player);
    const local = flakes.filter(f => f.userData.near);
    check('there are nearby crystals at spawn already travelling downwind',
      local.length >= 150 && local.every(f => f.userData.windVelocityX > 3));
    const tracked = local.find(f => Math.abs(f.position.x) < 5 && Math.abs(f.position.z + 20) < 5);
    const x = tracked?.position.x;
    player.x = -2;
    Snow.updateSnowflakes(0.1, player, scene);
    check('a foreground flake travels with the wind even as the skier moves against it',
      !!tracked && x !== undefined && tracked.position.x - x > 0.3 && tracked.position.x - x < 0.7);
    for (let i = 0; i < 120; i++) {
      player.z -= 1.4;
      player.y = Snow.getTerrainHeight(player.x, player.z);
      Wind.update(0.1);
      Snow.updateSnowflakes(0.1, player, scene);
    }
    check('near field follows the descent without losing snow or crossing terrain',
      local.every(f => Math.abs(f.position.x - player.x) <= 18 && Math.abs(f.position.z - player.z + 6) <= 18 &&
        f.position.y >= Snow.getTerrainHeight(f.position.x, f.position.z) && f.userData.edgeFade >= 0 && f.userData.edgeFade <= 1));
    Wind.reset();
  }

  // ---- snowflakes: frame-rate-independent wobble ------------------------------
  console.log('\n--- snowflakes: delta-scaled wobble (dt-independence) ---');
  {
    const player = { x: 0, y: 990, z: -40 };
    // Pin every flake to a controlled state: no fall, no wind coupling, and a slow
    // wobble phase so the discretization error of the two step sizes stays far below
    // the tolerance while the old per-frame bug would show up as a clean 2x.
    const WOBBLE = 0.1, WSPEED = 1.3, PHASE = 0.3;
    const setup = () => {
      for (const f of flakes) {
        f.position.set(0, 1000, -40);
        f.userData.speed = 0;
        f.userData.windFactor = 0;
        f.userData.wobble = WOBBLE;
        f.userData.wobbleSpeed = WSPEED;
        f.userData.wobblePos = PHASE;
        f.userData.windVelocityX = f.userData.windVelocityZ = 0;
      }
    };

    const run = (dt, steps) => {
      setup();
      for (let i = 0; i < steps; i++) Snow.updateSnowflakes(dt, player, scene);
      return { x: flakes[0].position.x - 0, z: flakes[0].position.z - (-40) };
    };

    const d60 = run(1 / 60, 60);   // one simulated second at 60 Hz
    const d120 = run(1 / 120, 120); // one simulated second at 120 Hz

    const analyticX = WOBBLE * (Math.sin(PHASE + WSPEED) - Math.sin(PHASE));
    check(`x wobble displacement matches across 60/120 Hz (|${d60.x.toFixed(6)} - ${d120.x.toFixed(6)}| < 1e-3)`,
      Math.abs(d60.x - d120.x) < 1e-3);
    check('x flutter matches the bounded displacement at 60 Hz', Math.abs(d60.x - analyticX) < 1e-10);
    check('x flutter matches the bounded displacement at 120 Hz', Math.abs(d120.x - analyticX) < 1e-10);
    check('z wobble displacement matches across 60/120 Hz',
      Math.abs(d60.z - d120.z) < 1e-3);
    check('flutter remains inside twice its physical amplitude over a minute', Math.abs(run(1 / 30, 1800).x) <= 2 * WOBBLE);

    const { Wind, DEFAULT_WIND_CONFIG } = await import('../src/wind.js');
    Wind.configure({ baseStrength: 6, gustRange: 0, prevailingAngle: 0, dirWander: 0 });
    const advect = (fps) => {
      setup();
      for (const f of flakes) { f.userData.windFactor = 0.8; f.userData.wobble = 0; }
      for (let i = 0; i < fps; i++) Snow.updateSnowflakes(1 / fps, player, scene);
      return { x: flakes[0].position.x, z: flakes[0].position.z, v: flakes[0].userData.windVelocityX };
    };
    const drift = [30, 60, 144].map(advect);
    check('wind drag agrees at 30/60/144 Hz', drift.every(d => Math.abs(d.x - drift[0].x) < 1e-9 && Math.abs(d.v - drift[0].v) < 1e-9));
    check('snow moves downwind with inertia and without sideways bias', drift[0].x > 3 && drift[0].x < 4.8 && drift[0].z === -40);
    const originalWindow = globalThis.window;
    globalThis.window = /** @type {any} */ ({ matchMedia: () => ({ matches: true }) });
    const calm = advect(60);
    check('reduced motion removes drift, flutter and streaking', calm.x === 0 && calm.z === -40 && flakes[0].userData.windStreak === false);
    if (originalWindow === undefined) delete /** @type {any} */ (globalThis).window;
    else globalThis.window = originalWindow;
    Wind.configure(DEFAULT_WIND_CONFIG);
    Wind.reset();
  }

  // ---- snowflakes: teardown disposes each unique resource exactly once --------
  console.log('\n--- snowflakes: dedup teardown ---');
  {
    const mats = [...new Set(flakes.map((f) => /** @type {any} */ (f).material))];
    const texes = [...new Set(mats.map((m) => m.map))];
    const disposals = new Map();
    for (const res of [...mats, ...texes]) {
      const real = res.dispose.bind(res);
      disposals.set(res, 0);
      res.dispose = () => { disposals.set(res, disposals.get(res) + 1); real(); };
    }

    Snow.teardownSnowflakes();
    check('teardown detaches every flake from the scene',
      scene.children.filter((c) => /** @type {any} */ (c).isSprite).length === 0);
    check('each unique material disposed exactly once (no per-sprite re-dispose)',
      mats.every((m) => disposals.get(m) === 1));
    check('the shared texture disposed exactly once',
      texes.every((t) => disposals.get(t) === 1));

    Snow.teardownSnowflakes(); // idempotent: nothing new to dispose
    check('second teardown is a no-op (idempotent)',
      [...disposals.values()].every((n) => n === 1));

    // The pool restarts clean after teardown (no stale sprites accumulate).
    const rebuilt = Snow.createSnowflakes(scene);
    check('createSnowflakes after teardown rebuilds a clean 1000-sprite pool',
      rebuilt.length === 1000 && scene.children.length === 1);
    Snow.teardownSnowflakes();
  }

  // ---- splash: blending + shared textures -------------------------------------
  console.log('\n--- ski splash: diffuse blending + shared textures ---');
  {
    const splash = Snow.createSnowSplash();
    check('splash pool holds 250 sprites', splash.particles.length === 250 && splash.particleCount === 250);

    const mats = splash.particles.map((p) => p.material);
    const texes = new Set(mats.map((m) => m.map));
    check('splash shares exactly its two puff textures across the pool', texes.size === 2);
    check('every splash material uses NormalBlending (powder mist, not an emitter)',
      mats.every((m) => m.blending === THREE.NormalBlending));
    check('every splash material is transparent with depthWrite off',
      mats.every((m) => m.transparent === true && m.depthWrite === false));

    // A zero-sized Sprite still passes Three's point/frustum test and enters the
    // render list. Exercise expiry + both emitters + reset on the real pool.
    check('unused spray starts hidden', splash.particles.every((p) => !p.visible));
    const sprayScene = new THREE.Scene();
    const snowman = new THREE.Object3D();
    Snow.updateSnowSplash(splash, 1 / 60, snowman, { x: 0, z: -20 }, false, sprayScene);
    check('grounded emission makes active sprites visible',
      splash.particles.some((p) => p.userData.active && p.visible));
    Snow.updateSnowSplash(splash, 10, snowman, { x: 0, z: 0 }, true, sprayScene);
    check('expired spray is excluded from Three render traversal',
      splash.particles.every((p) => !p.userData.active && !p.visible));
    Snow.updateSnowSplash(splash, 0, snowman, { x: 0, z: 0 }, true, sprayScene, 1);
    check('landing burst re-shows reclaimed sprites',
      splash.particles.some((p) => p.userData.active && p.visible));
    Snow.resetSnowSplash(splash);
    check('run reset hides the entire pool and resets its cursor',
      splash.nextParticle === 0 && splash.particles.every((p) => !p.userData.active && !p.visible));
  }

  console.log(`\nSNOW PARTICLES TESTS: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error('snow-particles harness crashed:', err); process.exit(1); });
