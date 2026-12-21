// @ts-check
const assert = require('node:assert/strict');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();
  const { CourseModule: course } = await import('../src/course.ts');
  const { buildRunProgress } = await import('../src/ui/run-progress.ts');
  const { localBestTimeKey } = await import('../src/difficulty.ts');
  const { buildDailyChallengeUrl, createDailyChallenge } = await import('../src/daily-challenge.ts');
  const { configureDailySession, clearDailySession } = await import('../src/daily-session.ts');
  const { CANONICAL_WORLD_SEED, PHYSICS_VERSION, setWorldContext, rewindRunStreams } = await import('../src/run-context.ts');
  const { START_Z, CHECKPOINT_Z, FINISH_Z } = course._config;
  const [first, second, third] = CHECKPOINT_Z;
  const key = `snowgliderProgress_v${PHYSICS_VERSION}_bunny`;
  const tree = 'BANG!!! You hit a tree!';
  const crash = (z, reason = tree) => buildRunProgress('bunny', reason, false, false, z);
  const best = card => card.querySelector('.run-progress-best')?.textContent;
  const store = env.localStorage;

  try {
    setWorldContext(CANONICAL_WORLD_SEED, false);
    course.reset();
    assert.equal(crash(START_Z).querySelector('progress').value, 0);
    assert.match(crash(START_Z).querySelector('.run-progress-tip').textContent, /short tap.*release/);
    assert.match(crash(START_Z, 'Hit a rock').querySelector('.run-progress-tip').textContent, /Brake/);
    assert.match(buildRunProgress('blue', tree, false, false, START_Z).textContent, /clear the trees/);
    assert.equal(crash(NaN).querySelector('progress').value, 0);
    assert.equal(best(crash(START_Z)), undefined, 'no record for zero progress');
    course.update({ x: 0, y: 0, z: first + 0.1 }, 1);
    assert.equal(course.getProgress().checkpoints, 0);
    const card = crash(first);
    assert.equal(card.querySelector('progress').value, 25);
    assert.match(card.textContent, /1\/3 checkpoints/);
    assert.equal(course.getProgress().checkpoints, 0, 'the result does not advance the course');
    assert.equal(best(card), 'New best!');
    assert.deepEqual(store._raw(), { [key]: '25' }, 'no time, ghost or account record on a crash');

    course.update({ x: 0, y: 0, z: first }, 2);
    course.update({ x: 0, y: 0, z: second }, 3);
    course.update({ x: 0, y: 0, z: second + 1 }, 4);
    course.hideHud();
    const halfway = crash(undefined);
    assert.match(halfway.textContent, /50% down/);
    assert.match(halfway.textContent, /2\/3 checkpoints/);
    assert.equal(best(halfway), 'New best!', 'a turn uphill cannot undo a reached checkpoint');
    course.reset();
    assert.equal(course.getProgress().fraction, 0);
    assert.equal(best(crash(first)), 'Best 50%');
    assert.equal(best(buildRunProgress('blue', tree, false, false, first)), 'New best!', 'tiers are independent');
    assert.equal(best(buildRunProgress('bunny', tree, false, true, third)), undefined);
    assert.equal(store.getItem(key), '50', 'compromised timing cannot award a record');

    for (const [reason, hint] of /** @type {const} */ ([
      [tree, /trees/], ['BANG!!! You hit a rock!', /Brake/],
      ['Buried by avalanche!', /Tuck/], ['WIPEOUT!!! Crashed on the landing!', /jump/],
      ['You went off the mountain!', /gates/], ['You crashed!', /turn/],
    ])) {
      const tips = crash(first, reason).querySelectorAll('.run-progress-tip');
      assert.equal(tips.length, 1);
      assert.match(tips[0].textContent, hint);
    }
    const nearFinish = crash(FINISH_Z - 1);
    assert.equal(nearFinish.querySelector('progress').value, 99, 'a crash cannot be a finish');
    assert.match(nearFinish.textContent, /3\/3 checkpoints/);
    assert.equal(buildRunProgress('bunny', '', true, false), null);
    assert.equal(best(crash(first)), 'Best 100%');
    store.setItem(localBestTimeKey('expert'), 20);
    assert.equal(best(buildRunProgress('expert', tree, false, false, second)), 'Best 100%', 'respect previous finishes');

    const before = { ...store._raw() };
    setWorldContext(CANONICAL_WORLD_SEED, true);
    assert.equal(best(crash(third)), undefined);
    setWorldContext(123, false);
    assert.equal(best(crash(third)), undefined);
    assert.deepEqual(store._raw(), before, 'a practice or custom world cannot compare against regular records');
    const now = new Date('2026-11-08T12:00:00Z');
    const daily = createDailyChallenge('2026-11-08', 'bunny');
    configureDailySession(new URL(buildDailyChallengeUrl(daily)).search, now);
    assert.equal(best(crash(first)), 'New best!');
    rewindRunStreams(42);
    assert.equal(best(crash(third)), undefined);
    assert.deepEqual(store._raw(), { ...before, [`snowgliderProgress_${daily.id}`]: '25' });
    const yesterday = createDailyChallenge('2026-11-07', 'bunny');
    configureDailySession(new URL(buildDailyChallengeUrl(yesterday)).search, now);
    assert.equal(best(crash(first)), 'New best!', 'daily records are mountain-specific');

    configureDailySession('', now);
    store.setItem(key, 'Infinity');
    assert.equal(best(crash(first)), 'New best!');
    const write = store.setItem;
    store.setItem = () => { throw new Error('Quota exceeded'); };
    assert.equal(best(crash(third)), undefined, 'a failed save cannot claim a new best');
    store.setItem = write;
    store.getItem = () => { throw new Error('Denied'); };
    assert.equal(best(crash(third)), undefined);
    assert.equal(store._raw()[key], '25', 'preserve an unreadable record');
    assert.match(crash(second).textContent, /2\/3 checkpoints/, 'a storage error cannot block progress or coaching');
  } finally {
    course.teardown();
    clearDailySession();
    env.teardown();
  }
  console.log('Run progress: real course checkpoints, crash tips, replay, device records and world isolation passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
