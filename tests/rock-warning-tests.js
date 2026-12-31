// @ts-check
const assert = require('node:assert/strict');
const { test } = require('node:test');

test('rock cue uses the near edge along travel, ignoring cabins and rocks behind or wide', async () => {
  const { approachingRock } = await import('../src/ui/rock-warning.js');
  const pos = { x: 0, z: 0 };
  const velocity = { x: 0, z: -10 };
  const close = { x: 0, y: 0, z: -10, size: 2 };
  const far = { ...close, z: -19 };
  const safe = [{ ...close, x: 5 }, { ...close, z: 2 }, { ...close, z: -30 },
    { ...close, kind: /** @type {const} */ ('cabin') }];
  assert.equal(approachingRock(pos, velocity, safe), null);
  assert.equal(approachingRock(pos, velocity, [far, close]), close);
  assert.equal(approachingRock(pos, velocity, [close, far]), close);
  assert.equal(approachingRock(pos, pos, [close]), null);
  assert.equal(approachingRock(pos, velocity, []), null);
  assert.equal(approachingRock(pos, { x: 0, z: -2 }, [far]), null);
  assert.equal(approachingRock(pos, { x: 5, z: -10 }, safe), safe[0]);
  assert.equal(approachingRock(pos, { x: 0, z: -15 }, [safe[2]]), safe[2]);
});

test('cue follows the summit, clears on steering away and stays hidden behind the camera', async () => {
  const { createRockWarning } = await import('../src/ui/rock-warning.js');
  const { PerspectiveCamera } = await import('three');
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();
  try {
    const surface = env.document.createElement('div');
    const draw = createRockWarning(surface);
    const cue = surface.querySelector('.rock-warning');
    const camera = new PerspectiveCamera(90, 1, 0.1, 100);
    const pos = { x: 0, z: 0 };
    const rocks = [{ x: 0, z: -10, size: 2, y: -2, topY: 1 }];
    const downhill = { x: 0, z: -10 };
    assert.ok(draw && cue instanceof env.window.HTMLElement);
    draw(camera, pos, downhill, rocks);
    assert.equal(cue.hidden, false);
    assert.equal(cue.style.left, '50%');
    assert.equal(cue.style.top, '45%');
    assert.equal(cue.style.getPropertyValue('--rock-top'), '45dvh');
    draw(camera, pos, { x: 6, z: -10 }, rocks);
    assert.equal(cue.hidden, true);
    camera.rotateY(Math.PI);
    camera.updateMatrixWorld();
    draw(camera, pos, downhill, rocks);
    assert.equal(cue.hidden, true);
    assert.equal(surface.childElementCount, 1);
  } finally { env.teardown(); }
});
