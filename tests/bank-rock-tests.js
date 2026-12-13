// @ts-check
// The bank pass shares a draw and a roughness map with the ski surface.
const assert = require('node:assert/strict');

(async () => {
  const THREE = await import('three');
  const { bankExposure, bankSlabTone, applyBankRock } = await import('../src/mountains/bank-rock.js');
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
    let exposed = 0, sheltered = 0;
    for (let i = 0; i < mask.count; i++) {
      const z = pos.getZ(i);
      const dx = Math.abs(pos.getX(i) - line.laneX(z));
      const amount = mask.getX(i);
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
