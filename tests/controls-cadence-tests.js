// @ts-check
// Send events through the real DOM handlers and fixed-step loop. Checking only
// getControls() just after dispatch misses taps completed between two paints.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { livePhysicsLoop } = await import('./helpers/live-physics-loop.mjs');
  const { getTerrainHeight } = await import('../src/mountains/terrain.ts');
  const { Controls } = await import('../src/controls.ts');

  // Keep the skier on Blue, with no hazards. The DOM and renderer are mocked.
  function replay(hz, trace) {
    const snowman = new THREE.Group();
    const pos = { x: 0, y: getTerrainHeight(0, -15), z: -15 };
    snowman.position.copy(pos);
    snowman.rotation.y = Math.PI;
    const jumps = [];
    const live = livePhysicsLoop({
      snowman, pos, velocity: { x: 0, z: -3 }, treePositions: [], rockPositions: [],
      controlsAt: null, // consume the actual input supplied by the accumulator
      onStep: ({ time, result }) => {
        if (result.isInAir && !jumps.length) jumps.push([Math.round(time * 60), !!snowman.userData.playerJump]);
      },
      showGameOver: reason => assert.fail(reason),
    });
    const ac = new window.AbortController();
    try {
      Controls.setupControls(ac.signal);
      let index = 0;
      for (let i = 1; i <= hz / 2; i++) {
        while (index < trace.length && trace[index][0] <= i * 1000 / hz) {
          const [time, type, x, identifier = 1] = trace[index++];
          const event = new window.Event('touch' + type, { bubbles: true, cancelable: true });
          Object.defineProperties(event, {
            timeStamp: { value: time },
            changedTouches: { value: [{ identifier, clientX: x * window.innerWidth, clientY: window.innerHeight / 2 }] },
          });
          document.dispatchEvent(event);
        }
        live.frame(1 / hz);
      }
      return jumps;
    } finally {
      ac.abort();
      live.dispose();
    }
  }

  for (const hz of [10, 20, 30, 60, 90, 120, 144]) {
    const tap = [[5, 'start', 0.5], [45, 'end', 0.5]];
    assert.deepEqual(replay(hz, tap), [[1, true]], '40 ms tap reaches physics at ' + hz + ' Hz');
    for (const [ms, tick] of [[50, 3], [100, 6], [100.001, 7]]) {
      assert.deepEqual(replay(hz, [[ms, 'start', 0.5], [ms + 6, 'end', 0.5]]), [[tick, true]],
        ms + ' ms press must land on tick ' + tick + ' at ' + hz + ' Hz');
    }
    assert.deepEqual(replay(hz, [[54, 'start', 0.5], [60, 'end', 0.5]]), [[4, true]],
      'sub-tick tap cannot start a jump retroactively at ' + hz + ' Hz');
    assert.deepEqual(replay(hz, [[5, 'start', 0.15], [60, 'move', 0.5], [110, 'move', 0.85], [155, 'end', 0.85]]), [],
      'a steering swipe through center never jumps at ' + hz + ' Hz');
    assert.deepEqual(replay(hz, [[5, 'start', 0.15], [60, 'start', 0.5, 2], [75, 'end', 0.5, 2], [80, 'end', 0.15]]),
      [[4, false]], 'side + independent jump finger performs a hop at ' + hz + ' Hz');
  }
  console.log('PASS: short jumps, exact tick boundaries, steering swipes and two-finger hop turns at 10–144 Hz');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
