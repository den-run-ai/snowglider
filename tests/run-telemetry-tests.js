// @ts-check
const assert = require('node:assert/strict');
(async () => {
  const { logPageStep, logSceneRebuildFailure, markRunStep, requestRunHandoff, runTelemetryContext, prepareRunTelemetry, startRunTelemetry, endRunTelemetry, flushRunTelemetry } = await import('../src/run-telemetry.js');
  const { setWorldContext, setRunSeed, PHYSICS_VERSION } = await import('../src/run-context.js');
  setWorldContext(1234, true);
  assert.deepEqual(runTelemetryContext('expert', true), {
    difficulty: 'expert', physics_version: PHYSICS_VERSION,
    practice: 'true', timing_compromised: 'true',
    run_mode: 'practice', course: 'classic', challenge_entry: 'none',
  });
  setRunSeed(null);
  assert.deepEqual(runTelemetryContext('blue'), {
    difficulty: 'blue', physics_version: PHYSICS_VERSION,
    practice: 'false', timing_compromised: 'false',
    run_mode: 'regular', course: 'classic', challenge_entry: 'none',
  });
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();
  const events = [];
  const sentParams = new Set();
  const record = (name, params) => {
    for (const key of Object.keys(params)) sentParams.add(key);
    events.push({ name, params });
  };
  window.firebaseModules = { logEvent: record };
  const state = {};
  prepareRunTelemetry(state);
  prepareRunTelemetry(state);
  endRunTelemetry(state, { outcome: 'finish', time: 30 });
  assert.equal(events.length, 0, 'intro/loading/preparation cannot count a run or completion');
  startRunTelemetry(state, 'blue');
  startRunTelemetry(state, 'blue');
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_blue'], 'visible frames and late starts must be idempotent');
  assert.equal(events[0].params.run_attempt, 'first');
  assert.equal(events[0].params.funnel_version, 2);
  assert.equal(env.window.sessionStorage.getItem('snowgliderTabRuns'), '1');
  endRunTelemetry(state, { outcome: 'finish', time: 30, scoreEligible: true });
  endRunTelemetry(state, { outcome: 'finish', time: 30, scoreEligible: true });
  endRunTelemetry(state, { outcome: 'crash', time: 30, reason: 'late callback' });
  startRunTelemetry(state, 'blue');
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_blue', 'complete_run'], 'one terminal event wins until a fresh reset');
  assert.equal(events[2].params.score_eligible, 'true');

  prepareRunTelemetry(state);
  assert.equal(events.at(-1).name, 'game_reset', 'replay resets the already-played attempt');
  assert.equal(events.at(-1).params.run_attempt, 'first', 'reset retains the replaced attempt context');
  setWorldContext(5678, true);
  startRunTelemetry(state, 'expert');
  assert.equal(events.at(-1).params.run_attempt, 'second');
  // The endpoint must retain the run that actually started even if ambient globals
  // change after it, without exposing a seed/nonce/account identity.
  setRunSeed(null);
  endRunTelemetry(state, { outcome: 'finish', time: 35, timingCompromised: true });
  const ended = events.at(-1);
  assert.equal(ended.params.difficulty, 'expert');
  assert.equal(ended.params.practice, 'true');
  assert.equal(ended.params.timing_compromised, 'true');
  assert.equal(ended.params.score_eligible, 'false');
  assert.equal(ended.params.run_attempt, 'second');

  prepareRunTelemetry(state, true);
  assert.equal(events.at(-1).params.timing_compromised, 'true');
  startRunTelemetry(state, 'bunny');
  endRunTelemetry(state, { outcome: 'crash', time: 2, reason: 'runtime_error' });
  assert.equal(events.at(-1).name, 'game_over');
  assert.equal(events.at(-1).params.run_attempt, 'later');
  assert.equal(events.at(-1).params.reason, 'runtime_error');
  assert.equal(env.window.sessionStorage.getItem('snowgliderTabRuns'), '3');
  for (let i = 0; i < 20; i++) {
    prepareRunTelemetry(state);
    startRunTelemetry(state, 'black');
    endRunTelemetry(state, { outcome: 'finish', time: NaN });
  }
  assert.equal(env.window.sessionStorage.getItem('snowgliderTabRuns'), '3', 'tab counter stays bounded');
  assert.equal(events.at(-1).params.run_attempt, 'later');
  assert.ok(!('time' in events.at(-1).params), 'non-finite time cannot enter Analytics');
  assert.ok(events.every(e => !('uid' in e.params) && !('seed' in e.params) && !('nonce' in e.params)));

  events.length = 0;
  delete window.firebaseModules;
  const lateRun = {};
  setWorldContext(9876, true);
  startRunTelemetry(lateRun, 'expert');
  startRunTelemetry(lateRun, 'expert');
  assert.equal(events.length, 0, 'a missing optional sink never delays playable starts');
  setRunSeed(null);
  window.firebaseModules = { logEvent: record };
  startRunTelemetry(lateRun, 'blue');
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_expert'], 'a later active frame flushes the original start once');
  assert.equal(events[0].params.difficulty, 'expert');
  assert.equal(events[0].params.practice, 'true', 'a delayed start retains its actual gameplay context');
  endRunTelemetry(lateRun, { outcome: 'finish', time: 32 });
  flushRunTelemetry();
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_expert', 'complete_run']);

  events.length = 0;
  delete window.firebaseModules;
  const lateFinished = {};
  startRunTelemetry(lateFinished, 'blue');
  endRunTelemetry(lateFinished, { outcome: 'finish', time: 30, scoreEligible: true });
  prepareRunTelemetry(lateFinished);
  startRunTelemetry(lateFinished, 'black');
  endRunTelemetry(lateFinished, { outcome: 'crash', time: 4, reason: 'Tree Collision' });
  window.firebaseModules = { logEvent: record };
  flushRunTelemetry();
  flushRunTelemetry();
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_blue', 'complete_run', 'game_reset', 'game_start', 'run_black', 'game_over'],
    'auth readiness after a result flushes start/finish/reset in order, once');
  assert.equal(events[0].params.difficulty, 'blue');
  assert.equal(events[4].params.difficulty, 'black');

  events.length = 0;
  delete window.firebaseModules;
  const evicted = {};
  startRunTelemetry(evicted, 'expert');
  for (let i = 0; i < 20; i++) {
    const pending = {};
    startRunTelemetry(pending, 'bunny');
    endRunTelemetry(pending, { outcome: 'finish', time: 30 + i });
    prepareRunTelemetry(pending);
  }
  window.firebaseModules = { logEvent: record };
  endRunTelemetry(evicted, { outcome: 'finish', time: 55 });
  flushRunTelemetry();
  assert.equal(events.length, 16 * 4, 'late telemetry memory is bounded to 16 whole attempts');
  assert.ok(events.every(e => e.params.difficulty === 'bunny'), 'an evicted start cannot emit an orphan finish later');
  for (let i = 0; i < events.length; i += 4) {
    assert.deepEqual(events.slice(i, i + 4).map(e => e.name), ['game_start', 'run_bunny', 'complete_run', 'game_reset']);
  }
  assert.equal(events[2].params.time, 34, 'overflow retains the newest attempts in order');

  events.length = 0;
  const failedStart = {};
  window.firebaseModules.logEvent = () => { throw new Error('Analytics unavailable'); };
  startRunTelemetry(failedStart, 'blue');
  window.firebaseModules.logEvent = record;
  endRunTelemetry(failedStart, { outcome: 'finish', time: 30 });
  flushRunTelemetry();
  assert.equal(events.length, 0, 'a throwing start sink cannot later produce an orphan completion');

  delete window.firebaseModules;
  const progress = {};
  logPageStep('menu_ready', 'bunny');
  logPageStep('play_requested', 'blue');
  logPageStep('play_requested', 'blue');
  markRunStep(progress, 'run_first_steer');
  startRunTelemetry(progress, 'blue');
  markRunStep(progress, 'result_shown');
  markRunStep(progress, 'run_resumed');
  for (const seconds of [1, 2, 3]) markRunStep(progress, 'run_first_steer', seconds);
  markRunStep(progress, 'run_hidden', 6);
  markRunStep(progress, 'run_resumed', 6);
  markRunStep(progress, 'run_slow', 21);
  endRunTelemetry(progress, { outcome: 'crash', time: 24, timingCompromised: true });
  markRunStep(progress, 'run_first_checkpoint');
  assert.equal(requestRunHandoff(progress, 'replay'), null, 'a programmatic restart before the recap is not a replay');
  markRunStep(progress, 'result_shown');
  markRunStep(progress, 'result_shown');
  const replay = requestRunHandoff(progress, 'replay');
  assert.equal(replay, 'replay');
  assert.equal(requestRunHandoff(progress, 'replay'), null, 'duplicate requests do not arm a second replay');
  assert.equal(requestRunHandoff(progress, 'course_switch'), null);
  window.firebaseModules = { logEvent: record };
  flushRunTelemetry();
  assert.deepEqual(events.map(e => e.name), [
    'menu_ready', 'play_requested', 'game_start', 'run_blue', 'run_first_steer',
    'run_hidden', 'run_resumed', 'run_slow', 'game_over', 'result_shown', 'replay_requested',
  ]);
  assert.equal(events[2].params.timing_compromised, 'false', 'stall cannot mutate a queued start');
  assert.deepEqual(events.slice(4, 8).map(e => e.params.sim_bucket), ['under_5', '5_to_20', '5_to_20', '20_plus']);
  assert.ok(events.every(e => !('uid' in e.params) && !('seed' in e.params) && !('nonce' in e.params)));
  events.length = 0;
  const destination = {};
  prepareRunTelemetry(destination, false, replay);
  prepareRunTelemetry(destination); // Reset during the intro must preserve the pending replay.
  startRunTelemetry(destination, 'black');
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_black']);
  markRunStep(destination, 'run_first_frame', 0.03);
  markRunStep(destination, 'run_first_frame', 0.04);
  assert.deepEqual(events.slice(2).map(e => e.name), ['run_first_frame', 'replay_first_frame']);
  assert.equal(events.at(-1).params.difficulty, 'black', 'a replay uses its destination level');
  prepareRunTelemetry(destination);
  startRunTelemetry(destination, 'black');
  markRunStep(destination, 'run_first_frame');
  const failed = {};
  prepareRunTelemetry(failed, false, 'replay');
  startRunTelemetry(failed, 'blue');
  endRunTelemetry(failed, { outcome: 'crash', time: 0, reason: 'runtime_error' });
  markRunStep(failed, 'run_first_frame');
  const unrelated = {};
  startRunTelemetry(unrelated, 'bunny');
  markRunStep(unrelated, 'run_first_frame');
  assert.equal(events.filter(e => e.name === 'replay_first_frame').length, 1,
    'Reset, failed replay and later menu start cannot manufacture a confirmation');
  events.length = 0;
  const { createLongDescent, setActiveDescent } = await import('../src/descent.js');
  const { configureDailySession } = await import('../src/daily-session.js');
  let source = unrelated;
  for (const toLong of [true, false]) {
    endRunTelemetry(source, { outcome: 'finish', time: 65 });
    assert.equal(requestRunHandoff(source, 'course_switch'), null, 'wait for a visible recap');
    markRunStep(source, 'result_shown');
    const next = requestRunHandoff(source, 'course_switch');
    assert.equal(next, 'course_switch');
    assert.equal(requestRunHandoff(source, 'replay'), null);
    assert.equal(requestRunHandoff(source, 'course_switch'), null);
    configureDailySession(toLong ? '?descent=long' : '');
    setActiveDescent(toLong ? createLongDescent({ level: 'bunny' }) : null);
    source = {};
    prepareRunTelemetry(source, false, next);
    prepareRunTelemetry(source);
    startRunTelemetry(source, 'bunny');
    markRunStep(source, 'run_first_frame', 0.02);
    markRunStep(source, 'run_first_frame', 0.04);
  }
  assert.deepEqual(events.filter(e => /^(course_switch|replay)_/.test(e.name)).map(e => [e.name, e.params.course]), [
    ['course_switch_requested', 'classic'], ['course_switch_first_frame', 'long'],
    ['course_switch_requested', 'long'], ['course_switch_first_frame', 'classic'],
  ]);
  events.length = 0;
  delete window.firebaseModules;
  logPageStep('startup_failed', 'blue');
  logSceneRebuildFailure('expert', 'startup_no_graphics');
  window.firebaseModules = { logEvent: record };
  flushRunTelemetry();
  assert.deepEqual(events.map(e => e.name), ['startup_failed', 'scene_rebuild_failed']);
  assert.equal(events[0].params.stage, 'after_play');
  assert.deepEqual(events[1].params, { difficulty: 'expert', reason: 'startup_no_graphics', funnel_version: 2 });
  events.length = 0;
  const early = {};
  prepareRunTelemetry(early);
  markRunStep(early, 'run_touch');
  prepareRunTelemetry(early);
  startRunTelemetry(early, 'blue');
  assert.deepEqual(events.map(e => e.name), ['game_start', 'run_blue'], 'an abandoned handoff discards its touch');
  prepareRunTelemetry(early);
  markRunStep(early, 'run_touch', 0);
  markRunStep(early, 'run_touch_steer', 0);
  markRunStep(early, 'run_first_steer', 0);
  assert.equal(events.at(-1).name, 'game_reset', 'input alone does not start a run');
  startRunTelemetry(early, 'blue');
  markRunStep(early, 'run_touch', 1);
  markRunStep(early, 'run_touch_steer', 1);
  assert.deepEqual(events.slice(3).map(e => e.name), ['game_start', 'run_blue', 'run_touch', 'run_touch_steer']);
  assert.equal(events.at(-1).params.sim_bucket, 'under_5');
  events.length = 0;
  const touch = {};
  delete window.firebaseModules;
  markRunStep(touch, 'run_touch');
  startRunTelemetry(touch, 'blue');
  markRunStep(touch, 'result_hidden');
  markRunStep(touch, 'run_hidden');
  markRunStep(touch, 'run_resumed');
  for (let i = 0; i < 2; i++) {
    markRunStep(touch, 'run_touch', 1);
    markRunStep(touch, 'run_touch_steer', 2);
  }
  endRunTelemetry(touch, { outcome: 'crash', time: 3 });
  markRunStep(touch, 'run_hidden');
  markRunStep(touch, 'result_hidden');
  markRunStep(touch, 'result_hidden');
  assert.equal(requestRunHandoff(touch, 'replay'), null);
  markRunStep(touch, 'result_shown');
  prepareRunTelemetry(touch);
  startRunTelemetry(touch, 'blue');
  endRunTelemetry(touch, { outcome: 'finish', time: 1, timingCompromised: true, eligibleWithoutTimingCheck: false });
  markRunStep(touch, 'result_shown');
  markRunStep(touch, 'result_hidden');
  window.firebaseModules = { logEvent: record };
  flushRunTelemetry();
  assert.deepEqual(events.map(e => e.name), [
    'game_start', 'run_blue', 'run_hidden', 'run_resumed', 'run_touch', 'run_touch_steer',
    'game_over', 'result_hidden', 'result_shown', 'game_reset',
    'game_start', 'run_blue', 'complete_run', 'result_shown',
  ], 'late delivery keeps touch and preview gaps separate from live pauses and ineligible times');
  events.length = 0;
  window.firebaseModules.logEvent = (name, params) => {
    if (name === 'run_bunny') throw new Error('optional probe failed');
    events.push({ name, params });
  };
  const isolated = {};
  startRunTelemetry(isolated, 'bunny');
  endRunTelemetry(isolated, { outcome: 'finish', time: 45 });
  assert.deepEqual(events.map(e => e.name), ['game_start', 'complete_run']);

  Object.defineProperty(env.window, 'sessionStorage', { configurable: true, get() { throw new Error('blocked'); } });
  window.firebaseModules.logEvent = () => { throw new Error('Analytics unavailable'); };
  assert.doesNotThrow(() => {
    prepareRunTelemetry(state);
    startRunTelemetry(state, 'blue');
    endRunTelemetry(state, { outcome: 'finish', time: 25 });
    prepareRunTelemetry(state);
    delete window.firebaseModules;
    startRunTelemetry(state, 'blue');
    endRunTelemetry(state, { outcome: 'finish', time: 25 });
  }, 'storage and Analytics failures cannot block start, replay or finish');
  // GA4 reports read only registered parameters. A new one needs a definition.
  const { CUSTOM_DIMENSIONS, CUSTOM_METRICS } = await import('../scripts/ga4-definitions.mjs');
  const defined = new Set([...CUSTOM_DIMENSIONS, ...CUSTOM_METRICS].map(d => d.parameterName));
  assert(sentParams.size >= 10, 'the run events above must have been observed');
  assert.deepEqual([...sentParams].filter(key => !defined.has(key)), [],
    'add new run event parameters to scripts/ga4-definitions.mjs');
  env.teardown();
  console.log('Run telemetry: playable starts, bounded replay context, single terminals, late delivery and service failures passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
