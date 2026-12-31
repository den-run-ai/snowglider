// @ts-check
'use strict';

const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

async function run() {
  const THREE = await import('three');
  const { isNewYear } = await import('../src/new-year.ts');
  const { createScenery } = await import('../src/scenery/scenery.ts');
  const { buildNewYearKeyframes } = await import('../src/intro.ts');
  const { Sky } = await import('../src/sky.ts');
  const start = Date.parse('2026-12-31T08:00:00Z');
  const end = Date.parse('2027-01-02T08:00:00Z');
  assert.equal(isNewYear(start - 1), false);
  assert.equal(isNewYear(start), true);
  assert.equal(isNewYear(end - 1), true);
  assert.equal(isNewYear(end), false);
  assert.equal(isNewYear(Date.parse('2027-12-31T08:00:00Z')), false);
  assert.equal(isNewYear(NaN), false);
  const pos = { x: 0, y: 45, z: 2 };
  const target = { x: 0, y: 27, z: -15 };
  const path = buildNewYearKeyframes(pos, target);
  assert.deepEqual(path.at(-1), { pos, target });
  assert.ok(path[0].pos.z > path[0].target.z, 'the first shot faces the valley');

  // Cross both midnights on a single open page. A reset must not reinstall timers.
  const { window } = new JSDOM('', { url: 'https://snowglider.ai/' });
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window });
  let now = start - 20;
  const originalNow = Date.now;
  Date.now = () => now;
  const pending = new Map();
  let id = 0;
  window.setTimeout = (callback, delay) => {
    pending.set(++id, { callback, delay });
    return id;
  };
  window.clearTimeout = key => pending.delete(key);
  function next(delay) {
    assert.equal(pending.size, 1);
    const [key, entry] = [...pending][0];
    assert.equal(entry.delay, delay);
    pending.delete(key);
    now += delay;
    entry.callback();
  }
  const camera = new THREE.PerspectiveCamera();
  const scene = new THREE.Scene();
  const sun = new THREE.DirectionalLight();
  sun.position.set(50, 100, 50);
  const trees = Object.freeze([Object.freeze({ x: -6, y: 21, z: -24, scale: 1 })]);
  const event = { camera, trees, rocks: Object.freeze([]), mobile: false, reducedMotion: false, meadow: false };
  const ctx = { terrain: null, getTerrainHeight: () => 0, difficulty: /** @type {const} */ ('blue'),
    seed: 2027, courseLine: null, newYear: event };
  const random = Math.random;
  try {
    Sky.applyAtmosphericSky(scene, sun);
    const scenery = createScenery(scene, ctx);
    const find = name => scenery.group.getObjectByName(name);
    const renderable = name => {
      const obj = find(name);
      assert.ok(obj instanceof THREE.Mesh || obj instanceof THREE.Points);
      return obj;
    };
    const uniform = (name, key) => renderable(name).material.uniforms[key].value;
    assert.ok(!find('NewYear2027'));
    assert.equal(Sky.getAuroraStrength(), 0);
    let draws = 0;
    Math.random = () => { draws++; return random(); };
    next(20);
    assert.equal(Sky.getAuroraStrength(), 1);
    assert.equal(scenery.group.getObjectsByProperty('name', 'NewYearReindeer').length, 5);
    const lights = 'NewYearTreeLights', fireworks = 'NewYearFireworks';
    assert.ok(renderable(lights).geometry.getAttribute('position').count > 0);
    scenery.update(0.25, camera.position);
    assert.equal(uniform(fireworks, 'elapsed'), 0.25);
    assert.equal(uniform(lights, 'uSeconds'), 0.25);
    scenery.reset();
    assert.equal(uniform(fireworks, 'elapsed'), 0);
    assert.equal(uniform(lights, 'uSeconds'), 0);
    assert.equal(draws, 0, 'celebration consumes no global random draws');
    Math.random = random;
    let released = 0;
    for (const name of [lights, fireworks, 'NewYearReindeer']) {
      renderable(name).geometry.addEventListener('dispose', () => released++);
      renderable(name).material.addEventListener('dispose', () => released++);
    }
    next(end - start);
    assert.equal(Sky.getAuroraStrength(), 0);
    assert.ok(!find('NewYear2027'));
    assert.equal(released, 6);
    assert.equal(pending.size, 0);
    scenery.dispose();
    scenery.dispose();
    assert.equal(released, 6);

    now = start;
    Sky.applyAtmosphericSky(scene, sun, { holdAurora: true, reducedMotion: true });
    event.reducedMotion = event.mobile = true;
    const quiet = createScenery(scene, ctx);
    quiet.update(1, camera.position);
    assert.ok(!quiet.group.getObjectByName(fireworks));
    const still = /** @type {import('three').Points<import('three').BufferGeometry, import('three').ShaderMaterial>} */
      (quiet.group.getObjectByName(lights));
    assert.equal(still.material.uniforms.uSeconds.value, 0);
    now = end;
    window.dispatchEvent(new window.Event('pageshow'));
    assert.equal(pending.size, 0);
    assert.ok(!quiet.group.getObjectByName(lights));
    assert.equal(Sky.getAuroraStrength(), 1, 'explicit evening survives the event');
    quiet.dispose();
    now = start;
    event.meadow = true;
    const meadow = createScenery(scene, ctx);
    assert.ok(!meadow.group.getObjectByName(lights) && !meadow.group.getObjectByName('NewYearReindeer'));
    meadow.dispose();
    assert.equal(pending.size, 0, 'teardown cancels midnight timer');
  } finally {
    Sky.teardown();
    Math.random = random;
    Date.now = originalNow;
    window.close();
    Reflect.deleteProperty(globalThis, 'window');
  }
  console.log('New Year calendar, intro, scenery, RNG, motion preference and teardown passed');
}

run().catch(error => { console.error(error); process.exitCode = 1; });
