// @ts-check
// The bank pass shares a draw and a roughness map with the ski surface.
const assert = require('node:assert/strict');

(async () => {
  const THREE = await import('three');
  const { bankExposure, bankSlabTone, applyBankRock, brushedSnowRow } = await import('../src/mountains/bank-rock.js');
  const { applySnowDepthModulation, SnowDepthField } = await import('../src/mountains/snow-depth.js');
  const { applySmoothShadingNormals } = await import('../src/mountains/snow-surface.js');
  const { getTerrainHeightUncached, setTerrainCorridor, setTerrainKickers } = await import('../src/mountains/terrain.js');
  const { getDifficultyConfig } = await import('../src/difficulty.js');
  const { courseLineFor } = await import('../src/course-line.js');

  for (let i = 0; i < 100; i++) {
    const t = i / 100;
    assert(Math.abs(bankSlabTone(0, t) - bankSlabTone(1, t)) < 1e-10, 'horizontal seam in rock texture');
    assert(Math.abs(bankSlabTone(t, 0) - bankSlabTone(t, 1)) < 1e-10, 'vertical seam in rock texture');
  }
  setTerrainCorridor(null);
  assert.equal(bankExposure(11, -40, 0.1), 0, 'even steep terrain stays snowy without banks');
  assert.equal(brushedSnowRow(-40).strength, 0, 'straight runs have no brush');
  for (const tier of /** @type {const} */ (['black', 'expert'])) {
    const cfg = getDifficultyConfig(tier);
    const line = courseLineFor(cfg);
    setTerrainCorridor({ line, params: cfg.terrain });
    setTerrainKickers(cfg.features ?? null, line);
    const geometry = new THREE.PlaneGeometry(300, 400, 150, 200);
    geometry.rotateX(-Math.PI / 2);
    const pos = geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      pos.setY(i, getTerrainHeightUncached(pos.getX(i), pos.getZ(i)));
    }
    applySmoothShadingNormals(geometry, 151, 201, 2);
    const before = pos.array.slice();
    const material = new THREE.MeshStandardMaterial();
    const old = Math.random;
    try {
      Math.random = () => { throw Error('bank pass perturbed course RNG'); };
      applyBankRock(geometry, material);
    } finally { Math.random = old; }
    assert.deepEqual(geometry.getAttribute('position').array, before, 'bank pass moved the ski surface');
    const mask = geometry.getAttribute('bankExposure');
    const brush = geometry.getAttribute('snowBrush');
    assert.equal(brush.count, pos.count);
    for (const z of [-10, -196]) assert.equal(brushedSnowRow(z).strength, 0, 'ends feather out');
    for (const ramp of cfg.features ?? []) {
      for (const dz of [-2, 0, 2]) {
        assert.equal(brushedSnowRow(ramp.z + dz).strength, 0, 'keep the lip and drop unmarked');
      }
      assert(brushedSnowRow(ramp.z - 9).strength > 0.45, 'resume beyond the drop');
    }
    // The interpolated zero crossing must stay over the actual spline, even
    // through the tightest reversals where gate-to-gate chords are misleading.
    for (let z = -16; z > -194; z -= 2) {
      const a = brushedSnowRow(z), b = brushedSnowRow(z - 2);
      assert(Math.abs((a.center + b.center) / 2 - line.laneX(z - 1)) < 0.15);
      assert(a.across >= Math.abs(line.tangent(z).z) && a.across <= 1);
      if (tier === 'black') assert(a.strength > 0 && a.strength <= 1);
    }
    let exposed = 0, sheltered = 0;
    for (let i = 0; i < mask.count; i++) {
      const z = pos.getZ(i);
      const dx = Math.abs(pos.getX(i) - line.laneX(z));
      const amount = mask.getX(i);
      if (dx < 8 && z < -15 && z > -195) {
        assert.ok(Math.abs(brush.getX(i) - (pos.getX(i) - line.laneX(z))) < 1e-5);
        assert(brush.getY(i) > 0 && brush.getY(i) <= 1);
        assert(brush.getZ(i) >= 0 && brush.getZ(i) <= 1);
      }
      assert(Number.isFinite(amount) && amount >= 0);
      if (dx <= cfg.terrain.channelHalfWidth) assert.equal(amount, 0, 'rock on the ski line or a kicker');
      if (z < -15 && z > -180 && dx > 10 && dx < 14) {
        if (amount > 0.7) exposed++;
        if (amount < 0.45) sheltered++;
      }
    }
    assert(exposed > 30 && sheltered > 30, tier + ' needs both exposed stone and snowy banks');
    const field = new SnowDepthField();
    const key = material.customProgramCacheKey();
    applySnowDepthModulation(material, field);
    assert(material.customProgramCacheKey().includes(key), 'bank variant missing in depth shader cache key');
    const shader = /** @type {any} */ ({
      ...THREE.ShaderLib.standard,
      uniforms: {},
    });
    material.onBeforeCompile(shader, /** @type {any} */ ({}));
    assert(shader.vertexShader.includes('attribute float bankExposure'));
    assert(shader.vertexShader.includes('vBrush = snowBrush'));
    assert(shader.fragmentShader.includes('vBrush.x * vBrush.y'));
    assert(shader.fragmentShader.includes('roughnessFactor *='));
    assert(shader.fragmentShader.indexOf('float breeze') < shader.fragmentShader.indexOf('if (vBank.x'),
      'a snow cue has to show on the channel floor, where rock exposure is zero');
    assert(shader.fragmentShader.includes('granite') && shader.fragmentShader.includes('uSnowDepthTex'));
    assert(THREE.ShaderChunk.roughnessmap_fragment.includes('texelRoughness'), 'Three changed the roughness sample');
    geometry.dispose();
    material.dispose();
    field.dispose();
    console.log(tier, { exposed, sheltered });
  }
  setTerrainCorridor(null);
  setTerrainKickers(null);
})().catch(error => { console.error(error); process.exitCode = 1; });
