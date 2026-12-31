// @ts-check
const assert = require('node:assert/strict');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();
  // Only banner text uses a canvas in the headless scene.
  env.window.HTMLCanvasElement.prototype.getContext = /** @type {any} */ (() => ({ fillRect() {}, fillText() {} }));
  const THREE = await import('three');
  const { CourseModule: course } = await import('../src/course.ts');
  const { dailyGates, crossedStarGate } = await import('../src/daily-gates.ts');
  const { createDailyChallenge, buildDailyChallengeUrl } = await import('../src/daily-challenge.ts');
  const { configureDailySession } = await import('../src/daily-session.ts');
  const now = new Date('2026-12-30T23:00:00Z');
  const challenge = createDailyChallenge('2026-12-30', 'blue');
  const invite = new URL(buildDailyChallengeUrl(challenge)).search;
  const { CHECKPOINT_Z } = course._config;
  const line = () => 0;
  const gates = dailyGates(challenge, CHECKPOINT_Z, line, []);
  assert.deepEqual(gates, dailyGates(challenge, CHECKPOINT_Z, line, []));
  assert.notDeepEqual(gates, dailyGates(createDailyChallenge('2026-12-29', 'blue'), CHECKPOINT_Z, line, []));
  assert.equal(gates.length, 3);
  assert.ok(gates[0].x * gates[1].x < 0 && gates[1].x * gates[2].x < 0);
  const crowded = dailyGates(challenge, CHECKPOINT_Z, line, [{ x: 4, z: gates[0].z }]);
  assert.equal(crowded[0].x, 1, 'move away from a tree crowding the approach');
  const winding = dailyGates(createDailyChallenge('2026-12-30', 'expert'), CHECKPOINT_Z, z => z / 10, []);
  assert.ok(winding.every(gate => Math.abs(gate.x - gate.z / 10) < gate.halfWidth));

  const edge = { x: 1, z: -5, halfWidth: 3 };
  assert.equal(crossedStarGate(edge, { x: 3, z: -4 }, { x: 5, z: -6 }), true, 'on edge at crossing');
  assert.equal(crossedStarGate(edge, { x: 6, z: -4 }, { x: 3, z: -6 }), false, 'outside at crossing');
  assert.equal(crossedStarGate(edge, { x: 1, z: -6 }, { x: 1, z: -4 }), false, 'uphill');

  function mount(search) {
    configureDailySession(search, now);
    const scene = new THREE.Scene();
    course.init({ scene, getTerrainHeight: () => 0, createSnowman: () => new THREE.Group(), getDifficulty: () => 'blue' });
    course.reset();
    return scene;
  }
  const scene = mount(invite);
  assert.equal(course.dailyStars, '★ 0/3');
  for (const [index, gate] of gates.entries()) {
    const arch = scene.getObjectByName('dailyGate' + (index + 1));
    const poles = arch.children.filter(child => child instanceof THREE.Mesh && child.geometry.type === 'CylinderGeometry');
    assert.deepEqual(poles.map(pole => pole.position.x), [gate.x - gate.halfWidth, gate.x + gate.halfWidth]);
    const x = index === 1 ? gate.x + gate.halfWidth + 1 : gate.x;
    course.update({ x, y: 0, z: gate.z }, (index + 1) * 6);
    course.update({ x: gate.x, y: 0, z: gate.z - 0.1 }, (index + 1) * 6 + 0.1);
    assert.equal(course.dailyStars, index === 2 ? '★ 2/3' : '★ 1/3', 'one award per plane, miss cannot be reversed');
  }
  assert.match(document.getElementById('dailyGateHud').textContent, /★ 2\/3/);
  assert.equal(course.getAirScore(), 0);
  const result = course.onFinish(24, Infinity);
  assert.equal(result.querySelector('#resultDifficulty .daily-stars').textContent, ' · Daily ★ 2/3');
  course.reset();
  assert.equal(course.dailyStars, '★ 0/3');
  course.teardown();
  for (const search of ['', '?seed=77', '?daily=broken']) {
    const ordinary = mount(search);
    assert.equal(ordinary.getObjectByName('dailyGate1'), undefined);
    assert.equal(document.getElementById('dailyGateHud'), null);
    assert.equal(course.dailyStars, null);
    course.teardown();
  }
  env.teardown();
  console.log('Daily gates and star scoring passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
