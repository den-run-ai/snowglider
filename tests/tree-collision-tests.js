// The quick npm target must exercise the shipped collision implementation.
const assert = require('node:assert/strict');
const { test } = require('node:test');
require('node:module').register('./loaders/ts-js-resolve.mjs', require('node:url').pathToFileURL(__filename));

test('tree hits and clears use the real lower-course collision path', async t => {
  const { detectCollisionsAndFinish } = await import('../src/snowman/collision.js');
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { search: '' } } });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous);
    else Reflect.deleteProperty(globalThis, 'window');
  });
  const tree = { x: 18, y: -9, z: -145, scale: 1 };
  function step(dx, height) {
    /** @type {string[]} */
    const events = [];
    detectCollisionsAndFinish({
      pos: { x: tree.x + dx, y: tree.y + height, z: tree.z },
      terrainHeightAtPosition: tree.y, isInAir: height > 0,
      treePositions: [tree], rockPositions: [], gameActive: true,
      showGameOver: reason => events.push(reason),
      onObstaclesCleared: clears => events.push(...clears.map(c => c.key))
    });
    return events;
  }
  for (const offset of [0, 2.499]) {
    for (const height of [0, 5]) {
      const events = step(offset, height);
      assert.equal(events.length, 1);
      assert.match(events[0], /hit a tree/);
    }
    assert.deepEqual(step(offset, 5.001), ['t0']);
  }
  assert.deepEqual(step(2.501, 0), []);
  assert.deepEqual(step(2.501, 6), []);
});
