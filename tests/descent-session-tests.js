// @ts-check
/**
 * Long-descent preview: the session it runs in (docs/LONG_DESCENT.md).
 *
 * The preview is a different course from the one the boards, the personal bests
 * and the Daily records describe, so a preview run must never become one of them.
 * It reuses the existing practice mechanism: configureDailySession marks the run
 * practice, and every record path already refuses a practice stamp. This suite
 * checks the decision and each consumer:
 *
 *  1. Which addresses open the preview, and which keep the canonical course.
 *  2. The run stamp of a preview is a practice stamp on the same world seed.
 *  3. ScoresModule refuses to save a preview finish (with a positive control).
 *  4. The Daily record refuses it. Run telemetry reports it as practice.
 *  5. A share link from a preview carries neither the flag nor a seed.
 *  6. The course layout (gates, finish, length, progress) follows the plan and
 *     returns to the canonical layout when the plan is cleared.
 *  7. The result copy says the run is unranked.
 *  8. The result sheet's course link opens the long run in place and returns to
 *     the classic, ranked run, whatever the address held before.
 */
const assert = require('node:assert/strict');

let passed = 0, failed = 0;
async function runTest(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.log(`❌ FAIL: ${name}\n   ${e && /** @type {Error} */ (e).message}`); }
}

async function main() {
  console.log('\n🏔️  LONG DESCENT: SESSION TESTS 🏔️');
  console.log('==================================\n');

  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom({ html: '<!doctype html><html><body><div id="leaderboard"></div></body></html>' });
  /** @type {any} */ let currentAuthUser = null;
  /** @type {any} */ (env.window).AuthModule = {
    isFirebaseAvailable: () => ({ firestore: true }),
    getAuthState: () => ({ user: currentAuthUser }),
    getCurrentUser: () => currentAuthUser,
    reinitializeFirestore: () => false,
  };
  const fb = await import('./mocks/firebase.mjs');
  const RC = await import('../src/run-context.ts');
  const D = await import('../src/descent.ts');
  const session = await import('../src/daily-session.ts');
  const Difficulty = await import('../src/difficulty.ts');
  const daily = await import('../src/daily-challenge.ts');
  const { recordDailyBest } = await import('../src/daily-records.ts');
  const { buildSharedRunUrl, readSharedRun } = await import('../src/shared-run.ts');
  const { buildResultShareData } = await import('../src/share.ts');
  const { runTelemetryContext } = await import('../src/run-telemetry.ts');
  const sync = await import('../src/offline/sync-manager.ts');
  const { CourseModule } = await import('../src/course.ts');
  const ScoresModule = (await import('../src/scores.ts')).default;

  const now = new Date('2026-12-25T12:00:00Z');
  const canonical = { seed: RC.CANONICAL_WORLD_SEED, practice: false, nonce: 0, physicsVersion: RC.PHYSICS_VERSION };
  const open = search => { session.configureDailySession(search, now); return session.getSessionDescent(); };

  // ---------- 1) which addresses open the preview ----------
  await runTest('the plain address is the canonical, ranked course', () => {
    assert.equal(open(''), null);
    assert.deepEqual(RC.getRunStamp(), canonical);
  });

  await runTest('?descent=long opens the preview as a practice run on the same world', () => {
    assert.equal(open('?descent=long'), 'long');
    assert.deepEqual(RC.getRunStamp(), { ...canonical, practice: true });
  });

  await runTest('the preview keeps a level link and a practice seed', () => {
    assert.equal(open('?play=black&descent=long'), 'long');
    assert.equal(RC.getRunStamp().practice, true);
    assert.equal(open('?descent=long&seed=123'), 'long');
    assert.deepEqual(RC.getRunStamp(), { seed: 123, practice: true, nonce: 0, physicsVersion: RC.PHYSICS_VERSION });
  });

  await runTest('anything but exactly one descent=long keeps the canonical course', () => {
    for (const search of ['?descent=short', '?descent=', '?descent=LONG', '?descent=long&descent=long', '?descent=long&descent=short', '?long']) {
      assert.equal(open(search), null, search);
      assert.deepEqual(RC.getRunStamp(), canonical, search);
    }
  });

  await runTest('a Daily Mountain link ignores the flag and stays a Daily run', () => {
    const challenge = daily.createDailyChallenge(daily.utcDayString(now.getTime()), 'blue');
    const url = new URL(daily.buildDailyChallengeUrl(challenge, 'https://snowglider.ai/'));
    url.searchParams.set('descent', 'long');
    assert.equal(open(url.search), null);
    assert.equal(session.getDailyChallenge()?.seed, challenge.seed);
    assert.equal(RC.getRunStamp().seed, challenge.seed);
  });

  await runTest('a friend\'s invitation ignores the flag: the target was set on the canonical course', () => {
    const url = new URL(buildSharedRunUrl('blue', 26000));
    assert.ok(readSharedRun(url.search)?.targetMs === 26000, 'the invitation carries a target');
    url.searchParams.set('descent', 'long');
    assert.equal(open(url.search), null);
    assert.deepEqual(RC.getRunStamp(), canonical);
  });

  await runTest('an in-page test suite ignores the flag', () => {
    assert.equal(open('?test=unified&descent=long'), null);
    assert.equal(RC.getRunStamp().practice, false);
  });

  await runTest('clearing the session clears the descent and the active plan', () => {
    open('?descent=long');
    D.setActiveDescent(D.createLongDescent());
    session.clearDailySession();
    assert.equal(session.getSessionDescent(), null);
    assert.equal(D.getActiveDescent(), null);
  });

  // ---------- 3) scores ----------
  const BTK = Difficulty.localBestTimeKey, LB = Difficulty.leaderboardCollectionName('blue');
  const F_BLUE = Difficulty.userBestTimeField('blue');
  const signIn = () => {
    env.localStorage.reset();
    fb.reset();
    currentAuthUser = { uid: 'rider', isAnonymous: false, displayName: 'Rider' };
    ScoresModule.initializeScores(/** @type {any} */ (fb.firestoreInstance), /** @type {any} */ (fb.analyticsInstance));
    ScoresModule.setCurrentUser(currentAuthUser);
  };

  await runTest('positive control: a canonical finish saves to the account and the board', async () => {
    open('');
    signIn();
    const saved = await ScoresModule.saveScore(40);
    assert.equal(saved.status, 'saved');
    assert.equal(fb.read('users', 'rider')?.[F_BLUE], 40);
    assert.equal(fb.read(LB, 'rider')?.time, 40);
  });

  await runTest('a preview finish is refused: no account best, no board entry, no device best, no queue', async () => {
    open('?descent=long');
    signIn();
    const before = fb.calls.setDoc.length;
    for (const attempt of [() => ScoresModule.saveScore(40), () => ScoresModule.recordScore(40)]) {
      const result = await attempt();
      assert.equal(result.status, 'invalid');
    }
    assert.equal(fb.calls.setDoc.length, before, 'nothing was written');
    assert.equal(fb.read('users', 'rider'), undefined);
    assert.equal(fb.read(LB, 'rider'), undefined);
    assert.equal(env.localStorage.getItem(BTK('blue')), null);
    const store = await import('../src/offline/offline-store.ts');
    assert.equal(Object.keys(store.readPendingSync()).length, 0);
  });

  // ---------- 4) Daily and telemetry ----------
  await runTest('a preview finish earns no Daily credit', () => {
    open('?descent=long');
    const challenge = daily.createDailyChallenge(daily.utcDayString(now.getTime()), 'blue');
    assert.equal(daily.isDailyRunEligible(challenge, RC.getRunStamp(), 'blue', 60), false);
    const result = recordDailyBest(challenge, RC.getRunStamp(), 'blue', 60, false);
    assert.deepEqual(result, { status: 'ineligible', previousMs: null, bestMs: null });
  });

  await runTest('run telemetry reports a preview as practice', () => {
    open('?descent=long');
    const context = runTelemetryContext('blue', false);
    assert.equal(context.practice, 'true');
    assert.equal(context.run_mode, 'practice');
    assert.equal(context.challenge_entry, 'none');
  });

  await runTest('run telemetry names the course the scene was built with', () => {
    open('?descent=long');
    D.setActiveDescent(D.createLongDescent({ level: 'black' }));
    try {
      assert.equal(runTelemetryContext('black', false).course, 'long');
      assert.equal(runTelemetryContext('black', false).run_mode, 'practice');
    } finally {
      D.setActiveDescent(null);
    }
    // The label follows the built scene, not the address.
    assert.equal(runTelemetryContext('black', false).course, 'classic');
    open('');
    assert.equal(runTelemetryContext('blue', false).course, 'classic');
    assert.equal(runTelemetryContext('blue', false).run_mode, 'regular');
  });

  // ---------- 5) sharing ----------
  await runTest('a share link from a preview drops the flag and carries no seed or target', () => {
    open('?descent=long');
    const stamp = RC.getRunStamp();
    const seed = session.sharePracticeSeed(stamp);
    assert.equal(seed, undefined, 'the canonical seed is not shared as a practice world');
    for (const crashed of [false, true]) {
      const data = buildResultShareData(61.2, false, 'https://snowglider.ai/?descent=long', {
        difficulty: 'blue', practice: stamp.practice, crashed, ...(seed !== undefined ? { practiceSeed: seed } : {}),
      });
      const url = new URL(data.url);
      assert.equal(url.origin + url.pathname, 'https://snowglider.ai/');
      assert.deepEqual([...url.searchParams.keys()].sort(), ['play', 'via']);
      assert.equal(url.searchParams.get('play'), 'blue');
      // The friend gets the ordinary ranked game with no time to beat.
      assert.equal(readSharedRun(url.search)?.targetMs, null);
      assert.equal(D.parseDescentParam(url.search), null);
      if (!crashed) assert.match(data.text, /practice run/);
    }
  });

  await runTest('a preview on a custom mountain still shares that practice seed, without the flag', () => {
    open('?descent=long&seed=123');
    const seed = session.sharePracticeSeed(RC.getRunStamp());
    assert.equal(seed, 123);
    const url = new URL(buildSharedRunUrl('blue', undefined, seed));
    assert.equal(url.searchParams.get('seed'), '123');
    assert.equal(url.searchParams.has('descent'), false);
  });

  await runTest('sharePracticeSeed leaves ordinary sessions as they were', () => {
    open('');
    assert.equal(session.sharePracticeSeed(RC.getRunStamp()), undefined);
    open('?seed=123');
    assert.equal(session.sharePracticeSeed(RC.getRunStamp()), 123);
    open('?seed=' + RC.CANONICAL_WORLD_SEED);
    assert.equal(session.sharePracticeSeed(RC.getRunStamp()), RC.CANONICAL_WORLD_SEED,
      'an explicit ?seed= of the canonical world is still a practice world, as today');
    const challenge = daily.createDailyChallenge(daily.utcDayString(now.getTime()), 'blue');
    open(new URL(daily.buildDailyChallengeUrl(challenge, 'https://snowglider.ai/')).search);
    assert.equal(session.sharePracticeSeed(RC.getRunStamp()), undefined);
  });

  // ---------- 6) course layout ----------
  await runTest('the course layout follows the active plan and returns to canonical', () => {
    session.clearDailySession();
    const before = CourseModule._config;
    assert.deepEqual([before.START_Z, before.FINISH_Z, before.COURSE_LENGTH], [-15, -195, 180]);
    assert.deepEqual(before.CHECKPOINT_Z, [-60, -105, -150]);
    assert.equal(CourseModule.firstCheckpointZ, -60);
    assert.equal(CourseModule.getProgress(-105).total, 3);

    const plan = D.createLongDescent();
    D.setActiveDescent(plan);
    const long = CourseModule._config;
    assert.equal(long.FINISH_Z, plan.finishZ);
    assert.equal(long.COURSE_LENGTH, plan.courseLength);
    assert.deepEqual(long.CHECKPOINT_Z, plan.checkpoints.map(gate => gate.z));
    assert.deepEqual(long.CHECKPOINT_Z.slice(0, 3), [-60, -105, -150], 'the forest keeps its three gates');
    assert.ok(long.CHECKPOINT_Z.includes(-195), 'the old finish line is a gate');
    assert.equal(long.splitPoints.length, plan.checkpoints.length + 1);
    assert.equal(long.splitPoints.at(-1)?.z, plan.finishZ);
    assert.equal(CourseModule.firstCheckpointZ, -60);
    CourseModule.reset();
    const half = CourseModule.getProgress(-15 - plan.courseLength / 2);
    assert.ok(Math.abs(half.fraction - 0.5) < 1e-9, `halfway reads ${half.fraction}`);
    assert.equal(half.total, plan.checkpoints.length);
    // Where the canonical course ends, the preview is a little over half done.
    assert.ok(Math.abs(CourseModule.getProgress(-195).fraction - 180 / plan.courseLength) < 1e-9);

    D.setActiveDescent(null);
    const after = CourseModule._config;
    assert.deepEqual([after.START_Z, after.FINISH_Z, after.COURSE_LENGTH], [-15, -195, 180]);
    assert.deepEqual(after.CHECKPOINT_Z, [-60, -105, -150]);
    CourseModule.reset();
    assert.equal(CourseModule.getProgress(-195).fraction, 1);
  });

  await runTest('the lake prompts a tuck only in the preview finish bay', async () => {
    const THREE = await import('three');
    const plan = D.createLongDescent();
    Object.defineProperty(env.window.HTMLCanvasElement.prototype, 'getContext', {
      configurable: true, value: () => ({ fillRect() {}, fillText() {} }),
    });
    const hud = () => document.getElementById('courseHud')?.textContent ?? '';
    try {
      open('?descent=long');
      D.setActiveDescent(plan);
      CourseModule.init({ scene: new THREE.Scene(), getTerrainHeight: () => 0, createSnowman: () => new THREE.Group() });
      CourseModule.reset();
      CourseModule.update({ x: 0, y: 0, z: -190 }, 20);
      assert.doesNotMatch(hud(), /Tuck/);
      CourseModule.update({ x: 0, y: plan.iceY, z: plan.finishZ + 5 }, 60);
      assert.match(hud(), /5 m to finish.*Hold ↑ or Tuck/);
      CourseModule.reset();
      assert.doesNotMatch(hud(), /Tuck/);
      // The start note uses the split line above the rider, as plain text.
      const flash = /** @type {HTMLElement} */ (document.getElementById('courseFlash'));
      /** @type {any} */ const w = env.window;
      w.innerWidth = 1280;
      CourseModule.flashNote('Long run · 340 m to the lake · <b>not ranked</b>', 'Long run');
      assert.equal(flash.textContent, 'Long run · 340 m to the lake · <b>not ranked</b>');
      assert.equal(flash.children.length, 0, 'a note is never parsed as markup');
      assert.equal(flash.style.opacity, '1');
      assert.equal(flash.style.top, '64px', 'on a wide screen the note uses the split line as it is');
      // A phone held upright: the short wording, on one line under the folded panels.
      w.innerWidth = 390;
      CourseModule.flashNote('Long run · 340 m to the lake · not ranked', 'Long run · 340 m · not ranked');
      assert.equal(flash.textContent, 'Long run · 340 m · not ranked');
      assert.equal(flash.style.whiteSpace, 'nowrap');
      assert.equal(flash.style.top, '104px');
      // The next split or landing puts the line back where it belongs.
      CourseModule.flashClear('tree');
      assert.equal(flash.style.top, '64px');
      assert.equal(flash.style.left, '50%');
      assert.equal(flash.style.whiteSpace, '');
      assert.equal(flash.style.fontSize, '18px');
      CourseModule.reset();
      assert.equal(flash.style.opacity, '0', 'a reset puts the note away');
      w.innerWidth = 1024;
      session.clearDailySession();
      CourseModule.reset();
      CourseModule.update({ x: 0, y: 0, z: -190 }, 20);
      assert.equal(hud(), '5 m to finish');
    } finally {
      CourseModule.teardown();
      session.clearDailySession();
    }
  });

  await runTest('a crash in the preview reports progress down the long course and stores no mark', async () => {
    const { buildRunProgress } = await import('../src/ui/run-progress.ts');
    open('?descent=long');
    const plan = D.createLongDescent();
    D.setActiveDescent(plan);
    CourseModule.reset();
    const before = JSON.stringify(env.localStorage._raw());
    // A crash at the old finish line is 52% down, with four of five gates passed.
    const card = buildRunProgress('blue', 'BANG!!! You hit a rock!', false, false, -195);
    assert.ok(card);
    assert.match(card.textContent, /52% down/);
    assert.match(card.textContent, /4\/5 checkpoints/);
    assert.equal(card.querySelector('.run-progress-best'), null, 'a practice run earns no distance mark');
    const cabin = buildRunProgress('blue', 'BANG!!! You hit a cabin!', false, false, -320);
    assert.ok(cabin);
    assert.match(cabin.textContent, /5\/5 checkpoints/);
    assert.match(cabin.querySelector('.run-progress-tip')?.textContent ?? '', /between the cabins/);
    assert.equal(JSON.stringify(env.localStorage._raw()), before, 'nothing was written');
    D.setActiveDescent(null);
    session.clearDailySession();
    CourseModule.reset();
  });

  // ---------- 7) result copy ----------
  await runTest('the result status says a long run is not ranked and leaves the classic records alone', () => {
    const base = { ranked: true, online: true, firestoreAvailable: true, signedIn: true, anonymous: false };
    assert.equal(sync.resultSyncStatusCopy({ ...base, practiceWorld: true, descentPreview: true }), sync.RESULT_DESCENT_PREVIEW_COPY);
    assert.match(sync.RESULT_DESCENT_PREVIEW_COPY, /^Long run to the lake\./);
    assert.match(sync.RESULT_DESCENT_PREVIEW_COPY, /Not ranked/);
    assert.match(sync.RESULT_DESCENT_PREVIEW_COPY, /classic times and boards are unchanged/);
    assert.doesNotMatch(sync.RESULT_DESCENT_PREVIEW_COPY, /preview/i);
    assert.equal(sync.resultSyncStatusCopy({ ...base, practiceWorld: true }), sync.RESULT_PRACTICE_WORLD_COPY);
    assert.notEqual(sync.resultSyncStatusCopy(base), sync.RESULT_DESCENT_PREVIEW_COPY);
  });

  // ---------- 8) the result sheet's course link ----------
  const { courseUrl } = await import('../src/ui/long-run-offer.ts');
  const searchOf = href => new URL(href).search;

  await runTest('"Ski on to the lake" opens the long run in place, on the same world, unranked', () => {
    const from = 'https://snowglider.ai/?eztrees=1';
    assert.equal(open(searchOf(from)), null);
    assert.deepEqual(RC.getRunStamp(), canonical);
    const long = courseUrl(from, 'black', true);
    assert.equal(open(searchOf(long)), 'long');
    assert.deepEqual(RC.getRunStamp(), { ...canonical, practice: true }, 'the same world, as a practice run');
    assert.equal(session.getDailyChallenge(), null);
    assert.equal(new URL(long).searchParams.get('play'), 'black');
  });

  await runTest('"Back to the classic run" returns to the canonical, ranked course', () => {
    const long = 'https://snowglider.ai/?play=expert&descent=long&eztrees=1';
    assert.equal(open(searchOf(long)), 'long');
    const classic = courseUrl(long, 'expert', false);
    assert.equal(open(searchOf(classic)), null);
    assert.deepEqual(RC.getRunStamp(), canonical);
    assert.equal(new URL(classic).searchParams.has('descent'), false);
    assert.equal(new URL(classic).searchParams.get('eztrees'), '1', 'unrelated settings survive both ways');
  });

  await runTest('the switch never carries a Daily, a friend target or a practice seed along', () => {
    const challenge = daily.createDailyChallenge(daily.utcDayString(now.getTime()), 'blue');
    const dailyUrl = daily.buildDailyChallengeUrl(challenge, 'https://snowglider.ai/', 26000);
    session.configureDailySession(searchOf(dailyUrl), now);
    assert.ok(session.getDailyChallenge(), 'a Daily address is a Daily session');
    // Leaving a long run opened beside a Daily address lands on the plain classic course.
    const classic = courseUrl(`${dailyUrl}&descent=long`, 'blue', false);
    assert.equal(open(searchOf(classic)), null);
    assert.equal(session.getDailyChallenge(), null);
    assert.deepEqual(RC.getRunStamp(), canonical);
    // A long run opened on a practice seed: the offer's own address has no seed.
    const long = courseUrl('https://snowglider.ai/?seed=123&play=blue', 'blue', true);
    assert.equal(open(searchOf(long)), 'long');
    assert.deepEqual(RC.getRunStamp(), { ...canonical, practice: true });
    const friend = buildSharedRunUrl('blue', 26000);
    assert.ok(readSharedRun(searchOf(friend)), 'a friend link carries a target');
    const fromFriend = courseUrl(friend, 'blue', true);
    assert.equal(readSharedRun(searchOf(fromFriend)), null, 'no friend target follows onto the long run');
  });

  session.clearDailySession();
  RC.setRunSeed(null);
  env.teardown();
  console.log(`\nTests completed: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(e => { console.error('FATAL', e); process.exit(1); });
