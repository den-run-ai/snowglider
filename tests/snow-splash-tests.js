// @ts-check
// Headless coverage for snow-splash particle updates that do not need DOM canvas
// texture creation. createSnowSplash() is exercised by browser/Vite paths; this file
// drives updateSnowSplash() with a hand-built particle pool.

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }

function mockParticle(active = false) {
  return {
    parent: null,
    position: { x: 0, y: 0, z: 0 },
    scale: {
      x: 0,
      y: 0,
      z: 0,
      set(x, y, z) { this.x = x; this.y = y; this.z = z; }
    },
    material: { opacity: 0, rotation: 0 },
    userData: {
      active,
      lifetime: active ? 1 : 0,
      maxLifetime: active ? 1 : 0,
      xSpeed: 0,
      ySpeed: 0,
      zSpeed: 0,
      size: 0,
      rotationSpeed: 0,
      type: 0,
    }
  };
}

async function main() {
  const { Snow } = await import('../src/snow.ts');
  const THREE = await import('three');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { applySnowmanPose } = await import('../src/snowman/pose.ts');
  const { SnowTrails } = await import('../src/snowtracks.ts');
  const { getTerrainHeight } = await import('../src/mountains/terrain.ts');

  // Take actual deformed ski bases as the reference. The trails and spray
  // should move apart in a wedge and stay together in a narrow tuck.
  const scene = new THREE.Scene();
  const rider = createSnowman(scene);
  const trails = new SnowTrails(scene);
  trails.setTerrainFunction(getTerrainHeight);
  const splash = /** @type {any} */ ({
    particles: Array.from({ length: 250 }, () => mockParticle()),
    particleCount: 250, nextParticle: 0
  });
  const stage = { add() {} };
  const downhill = Object.freeze({ x: 0, z: -8 });
  const spray = (dt, velocity, burst = 0) => {
    Snow.updateSnowSplash(splash, dt, rider, velocity, false, /** @type {any} */ (stage), burst);
    return splash.particles.filter(p => p.userData.active);
  };
  const pose = (technique, z) => {
    const pos = { x: 0, z, y: getTerrainHeight(0, z) };
    applySnowmanPose(rider, {
      delta: 1 / 60, pos, velocity: downhill, isInAir: false, verticalVelocity: 0,
      currentSpeed: 8, technique, steering: 0, getTerrainHeight
    });
  };
  const spans = [];
  for (const stance of ['tuck', 'snowplow']) {
    rider.rotation.y = Math.PI;
    rider.userData.plowCharge = stance === 'snowplow' ? 1 : 0;
    trails.reset();
    Snow.resetSnowSplash(splash);
    for (let i = 0; i < 60; i++) pose(stance, -15);
    trails.update(1 / 60, rider, false);
    const before = rider.position.clone();
    // End between fixed samples to check the live edge under each ski.
    pose(stance, before.z - 2.23);
    const placed = rider.position.clone();
    trails.update(0.1, rider, false);
    const fresh = spray(1 / 60, downhill);
    const { leftSkiTail, rightSkiTail } = rider.userData.parts;
    const expected = [leftSkiTail, rightSkiTail].map(mesh => {
      // Station 8 of the tail arm is ~1.63 behind the binding.
      const attr = mesh.geometry.getAttribute('position');
      const edge = i => new THREE.Vector3().fromBufferAttribute(attr, 8 * 6 + i).applyMatrix4(mesh.matrixWorld);
      return edge(0).lerp(edge(5), 0.5);
    });
    spans.push(expected[0].distanceTo(expected[1]));
    const nearContact = (p, ski, distance) => Math.hypot(p.x - ski.x, p.z - ski.z) < distance;
    const segments = trails.activeCount();
    const positions = trails.mesh.geometry.getAttribute('position');
    // Each span advances one row of two skis × three vertices (edge, center, edge).
    const lastRow = 6 * (segments / 2);
    check(stance + ' grooves follow both running bases', segments > 0 && expected.every((ski, i) =>
      nearContact(new THREE.Vector3().fromBufferAttribute(positions, lastRow + 3 * i + 1), ski, 0.10)));
    check(stance + ' fans originate at both skis and eject outward',
      expected.every((ski, i) => fresh.some(p => nearContact(p.position, ski, 0.32)
        && p.userData.xSpeed * (i === 0 ? 1 : -1) > 0)));
    check(stance + ' powder sits above the local snow, not the rider center',
      fresh.every(p => Math.abs(p.position.y - getTerrainHeight(p.position.x, p.position.z) - 0.10) < 0.07));
    Snow.resetSnowSplash(splash);
    const burst = spray(0, downhill, 1);
    check(stance + ' landing fans start at both rear contacts',
      burst.length === 22 && burst.every((p, i) => nearContact(p.position, expected[i % 2], 0.34)));
    check('tracks and spray leave the player in place', rider.position.equals(placed));
    trails.update(0.1, rider, true);
    pose(stance, -34);
    trails.update(0.1, rider, false);
    check('no airborne chord on touchdown', trails.activeCount() === segments);
  }
  check('full brake leaves wider tracks than tuck', spans[1] > spans[0] + 0.9);

  // Sample before any particles expire. A true sideways skid should spray
  // more than an aligned traverse with exactly the same world velocity.
  const count = (hz, yaw, technique) => {
    Snow.resetSnowSplash(splash);
    rider.rotation.y = yaw;
    rider.userData.technique = technique;
    let active = [];
    for (let f = 0; f < hz / 2; f++) active = spray(1 / hz, { x: 8, z: 0 });
    return active.length;
  };
  const aligned = count(60, Math.PI / 2, 'glide');
  const skid = count(60, Math.PI, 'glide');
  const brake = count(60, Math.PI / 2, 'snowplow');
  check('side-slip and braking amplify spray', skid > aligned && brake > aligned);
  check('spray count matches at 30/60/144 Hz', [30, 144].every(hz =>
    count(hz, Math.PI / 2, 'glide') === aligned && count(hz, Math.PI, 'glide') === skid
    && count(hz, Math.PI / 2, 'snowplow') === brake));
  trails.dispose();

  console.log('--- snow splash landing burst ---');
  {
    let added = 0;
    const scene = {
      add(particle) {
        particle.parent = this;
        added++;
      }
    };
    const splash = {
      particles: Array.from({ length: 24 }, () => mockParticle(false)),
      particleCount: 24,
      nextParticle: 0
    };
    const snowman = { position: { x: 3, y: 12, z: -40 }, rotation: { y: 0 } };
    const velocity = { x: 4, z: -6 };

    Snow.updateSnowSplash(
      /** @type {any} */ (splash),
      1 / 60,
      /** @type {any} */ (snowman),
      velocity,
      true,
      /** @type {any} */ (scene),
      0.5
    );

    const active = splash.particles.filter((p) => p.userData.active);
    check('landing burst activates the expected number of particles', active.length === 14);
    check('landing burst adds newly active particles to the scene', added === 14);
    check('landing burst advances the pool cursor', splash.nextParticle === 14);
    check('landing burst gives particles finite lifetimes and upward speed',
      active.every((p) => Number.isFinite(p.userData.lifetime) && p.userData.lifetime > 0 && p.userData.ySpeed >= 2));
  }

  {
    let added = 0;
    const scene = { add() { added++; } };
    const splash = {
      particles: Array.from({ length: 4 }, () => mockParticle(true)),
      particleCount: 4,
      nextParticle: 0
    };
    const snowman = { position: { x: 0, y: 10, z: 0 }, rotation: { y: 0 } };
    const velocity = { x: 0, z: 0 };

    Snow.updateSnowSplash(
      /** @type {any} */ (splash),
      1 / 60,
      /** @type {any} */ (snowman),
      velocity,
      true,
      /** @type {any} */ (scene),
      1
    );

    check('landing burst stops cleanly when the particle pool is full', added === 0);
    check('full-pool landing burst leaves the pool cursor wrapped', splash.nextParticle === 1);
  }

  console.log(`\nSNOW SPLASH TESTS: ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
