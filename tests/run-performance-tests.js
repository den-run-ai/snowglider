// @ts-check
// Each fixture loads a fresh copy of the page-scoped scheduler. The Firebase
// CDN hook redirects the actual dynamic import to the local SDK mock.
const assert = require('node:assert/strict');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const { performanceCalls, initializeApp } = await import('./mocks/firebase.mjs');
  const app = /** @type {import('firebase/app').FirebaseApp} */ (/** @type {unknown} */ (initializeApp()));
  const page = setupDom({ html: '<button id="startGameButton">Play</button>' });
  const sample = /** @type {const} */ ({
    startMs: 1200, activeMs: 250, maxFrameMs: 100, intervals: 10,
    droppedMs: 0, difficulty: 'bunny', compromised: false,
  });

  async function schedule(scenario) {
    const url = '../src/run-performance.ts' + (scenario ? '?' + scenario : '');
    /** @type {typeof import('../src/run-performance.ts')} */
    const { scheduleRunPerformance } = await import(url);
    /** @type {FirebaseModulesApi} */
    const bridge = {};
    scheduleRunPerformance(app, bridge);
    return bridge;
  }
  async function until(condition) {
    for (let n = 0; n < 100 && !condition(); n++) await new Promise(resolve => setTimeout(resolve, 5));
    assert.ok(condition(), 'deferred Performance setup did not settle');
  }

  try {
    // Browsers without requestIdleCallback use a timer. A navigation after
    // scheduling but before the module arrives must discard the queued trace.
    const initial = await schedule('');
    assert.equal(typeof initial.recordRunPerformance, 'function');
    initial.recordRunPerformance(sample);
    page.dom.reconfigure({ url: 'https://snowglider.ai/#private' });
    await until(() => !initial.recordRunPerformance);
    assert.equal(performanceCalls.loads, 0);

    page.dom.reconfigure({ url: 'https://snowglider.ai/index.html' });
    performanceCalls.failInitialization = true;
    const blocked = await schedule('blocked');
    blocked.recordRunPerformance(sample);
    await until(() => !blocked.recordRunPerformance);
    assert.equal(performanceCalls.traces.length, 0);
    performanceCalls.failInitialization = false;

    const ready = await schedule('ready');
    const queued = ready.recordRunPerformance;
    await until(() => ready.recordRunPerformance !== queued);
    assert.equal(performanceCalls.traces.length, 0, 'no trace without a run');
    assert.doesNotThrow(() => ready.recordRunPerformance({ ...sample, startMs: NaN }));
    assert.equal(performanceCalls.traces.length, 0);
    performanceCalls.failRecord = true;
    assert.doesNotThrow(() => ready.recordRunPerformance(sample));
    performanceCalls.failRecord = false;
    ready.recordRunPerformance(sample);
    assert.equal(performanceCalls.traces.length, 1, 'a failed trace cannot suppress the next attempt');
    assert.deepEqual(performanceCalls.traces[0].options.metrics, { dropped_ms: 0, max_frame_ms: 100, frame_intervals: 10 });
    assert.equal(performanceCalls.traces[0].options.attributes.timing_compromised, 'false');
    console.log('PASS: deferred performance guard, blocked setup, timer fallback and trace recovery');
  } finally { page.teardown(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
