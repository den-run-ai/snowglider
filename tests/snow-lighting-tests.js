// @ts-check
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { createSnowLighting } = await import('../src/game/snow-lighting.js');
  const { Sky } = await import('../src/sky.js');
  assert.ok(THREE.ColorManagement.enabled);
  // Evaluate clipping in the linear working space and visibility in the
  // sRGB display space. Three applies the same transfer in the final shader.
  const display = value => new THREE.Color(value, value, value).convertLinearToSRGB().r;
  const scene = new THREE.Scene();
  const sun = createSnowLighting(scene);
  const ambient = /** @type {import('three').AmbientLight} */ (scene.children.find(c => c.type === 'AmbientLight'));
  const hemi = /** @type {import('three').HemisphereLight} */ (scene.children.find(c => c.type === 'HemisphereLight'));
  const fillBefore = [ambient.intensity, hemi.intensity, ...hemi.color.toArray(), ...hemi.groundColor.toArray()];
  const middayBefore = [sun.intensity, ...sun.color.toArray(), ...sun.position.toArray()];
  Sky.applyAtmosphericSky(scene, sun);

  // Three r184's Lambert diffuse on white powder, before clamping. Ignore the
  // material's 4% dielectric energy reduction for a conservative upper bound.
  // Test the real light instances, not a second hand-copied set of coefficients.
  function diffuse(normal, shadow = false) {
    const skyWeight = normal.y * 0.5 + 0.5;
    const direction = Sky.getSunDirection();
    const lambert = shadow ? 0 : Math.max(0, normal.dot(direction));
    return ['r', 'g', 'b'].map(c => (
      ambient.color[c] * ambient.intensity +
      (hemi.groundColor[c] * (1 - skyWeight) + hemi.color[c] * skyWeight) * hemi.intensity +
      sun.color[c] * sun.intensity * lambert
    ) / Math.PI);
  }
  let peak = 0;
  for (let phase = 0; phase <= Sky.CYCLE_DURATION_S; phase++) {
    if (phase) Sky.update(1);
    // Every visible slope aspect, from a flat to near-vertical faces; sunlight
    // travels from midday to golden and back during the sweep.
    for (let tilt = 0; tilt <= 85; tilt += 5) {
      const angle = tilt * Math.PI / 180;
      for (let yaw = 0; yaw < 360; yaw += 10) {
        const azimuth = yaw * Math.PI / 180;
        const normal = new THREE.Vector3(Math.sin(angle) * Math.cos(azimuth), Math.cos(angle), Math.sin(angle) * Math.sin(azimuth));
        const lit = diffuse(normal);
        const shade = diffuse(normal, true);
        peak = Math.max(peak, ...lit);
        assert.ok(lit.every(c => c > 0 && c < 0.92), `highlight clips at phase=${phase}, tilt=${tilt}, yaw=${yaw}: ${lit}`);
        assert.ok(display(shade[2]) - display(shade[0]) > 0.08, 'shaded snow retains cool skylight');
        assert.ok(shade.every(c => display(c) > 0.52), 'shadow fill remains readable');
      }
    }
  }
  assert.deepEqual([ambient.intensity, hemi.intensity, ...hemi.color.toArray(), ...hemi.groundColor.toArray()], fillBefore);
  const middayAfter = [sun.intensity, ...sun.color.toArray(), ...sun.position.toArray()];
  assert.ok(middayAfter.every((value, i) => Math.abs(value - middayBefore[i]) < 1e-12));
  const flat = new THREE.Vector3(0, 1, 0);
  const facing = new THREE.Vector3(0.4, 1, 0.4).normalize();
  const away = new THREE.Vector3(-0.4, 1, -0.4).normalize();
  assert.ok(diffuse(flat).every(c => display(c) > 0.85), 'midday powder stays bright');
  // The previous fill-heavy rig passed the clipping guard but flattened both
  // terrain and normal-map relief. Require a meaningful sun/lee separation too.
  assert.ok(display(diffuse(facing)[0]) - display(diffuse(away)[0]) > 0.14, 'sun-facing and lee slopes reveal their form');
  assert.ok(display(diffuse(flat)[0]) - display(diffuse(flat, true)[0]) > 0.26, 'cast shadows retain a clear directional light contribution');
  Sky.teardown();
  console.log(`PASS: snow highlights, cool fill and slope contrast across 90-second cycle (peak diffuse ${peak.toFixed(4)})`);
}

main().catch(e => { console.error(e); process.exitCode = 1; });
