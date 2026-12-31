// @ts-check
// result-overlay-tests.js
// Headless, c8-instrumented coverage for src/ui/result-overlay.ts — the game-over /
// finish overlay: score-time validation, the best-time readout, the leaderboard
// insertion, explicit account saving, analytics, and the course result panel.
//
// The browser suites show the overlay on the happy path but never exercise the
// invalid-finish-time branch, the analytics logEvent paths, the crash-effect hook, or
// the signed-in leaderboard insertion, so those sit uncovered on Codecov. We import the
// REAL module (its Audio/Course/Effects deps load headless) and drive showGameOver()
// across every branch under jsdom. Run via the register-ts-resolve loader so the
// module's `./*.js` sibling imports resolve to their `.ts` sources.

'use strict';

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}: ${name}`);
  condition ? pass++ : fail++;
}

// DOM + localStorage come from the shared mocks (tests/mocks/). setupDom must be
// async-imported, so it and the module under test are both loaded inside main();
// setupDom wires global.window/document/localStorage; `local` aliases localStorage
// for the readStoredBestTime scenarios. It is bound in main() before the first run.
let local;
/** @type {(root: HTMLElement, restore?: boolean) => void} */
let closeResultFocus = () => {};
/** @type {(state: object, tier: import('../src/difficulty.ts').Difficulty) => void} */
let startTelemetry = () => {};
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const boardEntry = (userId, time, displayName = null) => ({
  userId, time, displayName, userRef: /** @type {any} */ ({}),
});

// Reset the overlay DOM for one showGameOver scenario; returns the injected deps.
function makeDeps(/** @type {{ bestTime?: number, startTime?: number, simElapsed?: number, onCrash?: (r: string) => void, getDifficulty?: () => import('../src/difficulty.ts').Difficulty }} */ { bestTime = Infinity, startTime, simElapsed, onCrash, getDifficulty } = {}) {
  const previousOverlay = document.getElementById('gameOverOverlay');
  if (previousOverlay) closeResultFocus(previousOverlay, false);
  document.body.innerHTML = `
    <div id="gameStatsContainer"><button id="toggleStats">▲</button></div>
    <div id="leaderboard" style="display:none"></div>
    <div id="gameOverOverlay" style="display:none">
      <h1 id="gameOverMessage">GAME OVER</h1>
      <p id="gameOverDetail"></p>
      <p id="bestTimeDisplay"></p>
      <button id="restartButton">Restart</button>
    </div>`;
  document.body.classList.add('game-active');
  const deps = {
    state: { gameActive: true, bestTime, startTime: startTime ?? (performance.now() - 20000), simElapsed },
    gameOverOverlay: document.getElementById('gameOverOverlay'),
    gameOverDetail: document.getElementById('gameOverDetail'),
    restartButton: document.getElementById('restartButton'),
    bestTimeDisplay: document.getElementById('bestTimeDisplay'),
    onCrash,
    getDifficulty: getDifficulty ?? (() => /** @type {const} */ ('blue')),
  };
  startTelemetry(deps.state, getDifficulty ? getDifficulty() : 'blue');
  return deps;
}

const FINISH = 'You reached the end of the slope!';

async function main() {
  console.log('--- result-overlay.ts ---');
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();
  local = env.localStorage;
  env.window.HTMLCanvasElement.prototype.getContext = () => null;

  const mod = await import('../src/ui/result-overlay.ts');
  // Versioned competitive best-time keys (#403 review): assert against the
  // REAL key builders so the suite tracks the active ruleset namespace.
  const { localBestTimeKey: BTK, localBestMetaKey: BTMK, getDifficultyConfig } = await import('../src/difficulty.ts');
  const { closeOverlayFocus } = await import('../src/ui/accessibility.ts');
  const { getRunStamp } = await import('../src/run-context.ts');
  ({ startRunTelemetry: startTelemetry } = await import('../src/run-telemetry.ts'));
  closeResultFocus = closeOverlayFocus;
  const { createShowGameOver, isValidScoreTime, readStoredBestTime } = mod;

  // End-of-run UI must clear an already visible start/loading toast without
  // tearing down audio, and tell the orchestrator to cancel a pending toast.
  {
    const { AudioModule } = await import('../src/audio.ts');
    const deps = makeDeps();
    let ended = 0;
    AudioModule.showMessage('Get Ready!', 100000);
    const sound = document.createElement('button');
    sound.id = 'audioControlBtn';
    document.body.appendChild(sound);
    createShowGameOver({ ...deps, onEndRun: () => { ended++; } })('You hit a tree!');
    check('result entry cancels pending run UI work', ended === 1);
    check('result entry removes visible run toasts immediately',
      ![...document.body.children].some(el => el.textContent === 'Get Ready!'));
    check('clearing result toasts preserves the sound control for replay',
      document.getElementById('audioControlBtn') === sound);
    AudioModule.clearMessages();
  }

  // --- isValidScoreTime: fallback computation + delegation to ScoresModule ---
  delete window.ScoresModule;
  check('isValidScoreTime fallback accepts a sane time', isValidScoreTime(20) === true);
  check('isValidScoreTime fallback rejects a sub-floor time', isValidScoreTime(1) === false);
  window.ScoresModule = { isValidScoreTime: (t) => t === 42 };
  check('isValidScoreTime delegates to ScoresModule', isValidScoreTime(42) === true && isValidScoreTime(20) === false);
  delete window.ScoresModule;

  // --- readStoredBestTime: empty / valid / invalid stored values ---
  local.clear();
  check('readStoredBestTime returns Infinity with no stored time', readStoredBestTime() === Infinity);
  local.clear(); local.setItem(BTK('blue'), '22.5');
  check('readStoredBestTime parses a valid stored time', readStoredBestTime() === 22.5);
  local.clear(); local.setItem(BTK('blue'), '0.1');
  check('readStoredBestTime drops an invalid stored time', readStoredBestTime() === Infinity && local.getItem(BTK('blue')) === null);

  // --- showGameOver: test override short-circuit ---
  let overrode = null;
  window._testShowGameOverOverride = (reason) => { overrode = reason; };
  createShowGameOver(makeDeps())('whatever');
  check('showGameOver honors _testShowGameOverOverride', overrode === 'whatever');
  delete window._testShowGameOverOverride;

  // --- Finish + valid time + new best, AuthModule.recordScore present, not signed in ---
  local.clear();
  let recorded = null;
  let leaderboardReads = 0;
  let recordedTier = null;
  let recordCalls = 0;
  const record = (time, tier) => { recorded = time; recordedTier = tier; recordCalls++; };
  window.AuthModule = {
    recordScore: record,
    getCurrentUser: () => null,
  };
  window.ScoresModule = { getLeaderboard: async () => { leaderboardReads++; return []; } };
  let analyticsEvents = [];
  window.firebaseModules = { logEvent: (name, params) => analyticsEvents.push([name, params]) };
  {
    const deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(FINISH);
    check('finish records the score via AuthModule', typeof recorded === 'number');
    check('finish sets a new best time readout', /New Best Time/.test(deps.bestTimeDisplay.textContent));
    check('signed-out finish offers an explicit sign-in-and-save action',
      /sign in.*save this run/i.test(document.getElementById('saveScoreButton')?.textContent || '')
      && !!document.getElementById('saveScoreStatus') && !document.getElementById('loginPrompt'));
    await settle();
    check('signed-out finish explains the leaderboard without denied reads',
      leaderboardReads === 0 && /sign in/i.test(document.getElementById('leaderboard').textContent));
    check('ranked finish emits one completion independently of score saving',
      analyticsEvents.filter(e => e[0] === 'complete_run').length === 1
      && !analyticsEvents.some(e => e[0] === 'complete_game'));
    check('overlay is shown', deps.gameOverOverlay.style.display === 'flex');
  }

  // Persistence is optional; a service exception cannot erase a real finish,
  // and duplicate result callbacks cannot record another terminal event.
  {
    analyticsEvents.length = 0;
    window.AuthModule = { recordScore: () => { throw new Error('score service unavailable'); } };
    const deps = makeDeps({ simElapsed: 30 });
    const show = createShowGameOver(deps);
    show(FINISH);
    show(FINISH);
    check('throwing score storage still emits one canonical completion',
      analyticsEvents.filter(e => e[0] === 'complete_run').length === 1
      && analyticsEvents.some(e => e[0] === 'complete_run' && e[1].time === 30));
    check('duplicate terminal callback cannot add a crash to that completed attempt',
      !analyticsEvents.some(e => e[0] === 'game_over'));
    window.AuthModule = { recordScore: record, getCurrentUser: () => null };
  }


  // Replay stays outside growing results, and a subsequent result starts at its top.
  {
    const deps = makeDeps();
    const show = createShowGameOver(deps);
    show(FINISH);
    const content = document.getElementById('gameOverContent');
    const actions = document.getElementById('gameOverActions');
    check('restart is outside the scrollable results',
      deps.restartButton.parentElement === actions && !content.contains(deps.restartButton));
    check('result messages live in the scrollable region', content.contains(deps.gameOverDetail));
    check('successful finish has a success heading', document.getElementById('gameOverMessage').textContent === 'RUN COMPLETE');
    content.scrollTop = 400;
    show('You hit a tree!');
    check('new result resets previous scroll position', content.scrollTop === 0);
    check('crash restores the run recap heading', document.getElementById('gameOverMessage').textContent === 'RUN RECAP');
    check('crash replaces the time panel with progress, a tip and one daily invitation',
      document.querySelectorAll('#runProgress .run-progress-tip').length === 1
      && document.querySelectorAll('#dailyReturn').length === 1);
    check('the recap is accessible from the result dialog',
      deps.gameOverOverlay.getAttribute('aria-describedby') === 'gameOverDetail runProgress');
    check('repeated result does not duplicate layout regions',
      document.querySelectorAll('#gameOverContent').length === 1 && document.querySelectorAll('#gameOverActions').length === 1);
  }

  // An optional run notice (a newly earned outfit piece) sits under the run
  // summary, never among the pinned actions, and never outlives its result.
  {
    const deps = makeDeps();
    const runs = [];
    let next = 0;
    const show = createShowGameOver({ ...deps, buildRunNotice: (run) => {
      runs.push(run);
      if (next < 0) return null;
      const notice = document.createElement('section');
      notice.id = 'runNotice';
      notice.textContent = `notice ${++next}`;
      return notice;
    } });
    show(FINISH);
    const content = document.getElementById('gameOverContent');
    const actions = document.getElementById('gameOverActions');
    let notice = document.getElementById('runNotice');
    check('a finish hands the notice builder the finished run',
      runs.length === 1 && runs[0].finished === true && runs[0].validFinish === true && runs[0].tier === 'blue');
    check('the notice follows the result line inside the scrolling content',
      deps.gameOverDetail.nextElementSibling === notice && content.contains(notice) && !actions.contains(notice));
    check('the notice is built after the daily card has recorded the finish',
      document.querySelectorAll('#dailyReturn').length === 1);
    deps.state.gameActive = true;
    show('You hit a tree!');
    notice = document.getElementById('runNotice');
    check('a crash hands over an unfinished run', runs.length === 2 && runs[1].finished === false);
    check('a new result replaces the previous notice, under the crash recap',
      document.querySelectorAll('#runNotice').length === 1 && notice.textContent === 'notice 2'
      && document.getElementById('runProgress').nextElementSibling === notice);
    check('replay stays pinned below a result that carries a notice',
      deps.restartButton.parentElement === actions && !content.contains(deps.restartButton));
    next = -1;
    deps.state.gameActive = true;
    show('You hit a tree!');
    check('a run with nothing new shows no notice', document.getElementById('runNotice') === null);
    next = 2;
    deps.state.gameActive = true;
    show(FINISH);
    check('a later notice is shown again', document.getElementById('runNotice')?.textContent === 'notice 3');
    closeResultFocus(deps.gameOverOverlay, false);
    check('closing the result removes its notice', document.getElementById('runNotice') === null);
  }

  // --- Practice world (?seed=, #403 review): shows the time, records NOTHING ---
  {
    local.clear();
    recorded = null;
    const RC = await import('../src/run-context.ts');
    RC.setWorldContext(424242, true); // an explicit ?seed= world => practice
    analyticsEvents.length = 0;
    const deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(FINISH);
    check('practice finish does NOT submit to the leaderboard', recorded === null);
    check('practice finish remains a completion without ranked eligibility',
      analyticsEvents.some(e => e[0] === 'complete_run' && e[1].practice === 'true' && e[1].score_eligible === 'false'));
    check('practice finish writes NO local best',
      local.getItem(BTK('blue')) === null);
    check('practice finish does not claim a new best time',
      !/New Best Time/.test(deps.bestTimeDisplay.textContent));
    check('practice finish still shows the overlay/result',
      deps.gameOverOverlay.style.display === 'flex');
    // The WHOLE overlay reads as unranked on a practice world (Codex PR #407):
    // no sign-in-to-save prompt, no leaderboard render.
    check('practice finish shows no account-save controls or login prompt',
      !document.getElementById('saveScoreActions') && !document.getElementById('loginPrompt'));
    check('practice finish never renders or reads the leaderboard',
      document.getElementById('leaderboard').style.display === 'none' && leaderboardReads === 0);
    // The best-time line renders the practice time ALONE (Codex review PR #407):
    // the canonical best is a different world's record — and a new player would
    // otherwise see 'Best: Infinitys'.
    check('practice finish shows only the run time (no cross-world Best comparison)',
      /^Your Time: \d+\.\d{2}s$/.test(deps.bestTimeDisplay.textContent));
    // And the sync-status line must say nothing is saved (not the unranked-tier copy).
    const syncLine = document.getElementById('syncStatus');
    check('practice finish status copy says nothing is saved',
      !!syncLine && /nothing is saved/i.test(syncLine.textContent));
    RC.setRunSeed(null);
  }

  // --- Timing-compromised run (#403 review): shows the time, records NOTHING ---
  {
    local.clear();
    recorded = null;
    analyticsEvents.length = 0;
    const deps = makeDeps({ bestTime: 40 });
    /** @type {any} */ (deps.state).timingCompromised = true;
    let rewardChecks = 0;
    createShowGameOver({ ...deps, buildRunNotice: () => { rewardChecks++; return null; } })(FINISH);
    check('compromised finish cannot grant wardrobe pieces', rewardChecks === 0);
    check('compromised finish does NOT submit to the leaderboard', recorded === null);
    check('compromised finish is counted separately from ranked finishes',
      analyticsEvents.some(e => e[0] === 'complete_run' && e[1].timing_compromised === 'true' && e[1].score_eligible === 'false'));
    check('a ranked time lost specifically to stalls is visible without custom dimensions',
      analyticsEvents.filter(e => e[0] === 'finish_timing_blocked').length === 1 &&
      analyticsEvents.some(([n, p]) => n === 'finish_timing_blocked' && !('time' in p) && p.timing_compromised === 'true'));
    check('compromised finish writes NO local best', local.getItem(BTK('blue')) === null);
    check('compromised finish offers no account save or leaderboard',
      !document.getElementById('saveScoreActions') && document.getElementById('leaderboard').style.display === 'none');
    check('compromised finish does not claim a new best time',
      !/New Best Time/.test(deps.bestTimeDisplay.textContent));
    const syncLine = document.getElementById('syncStatus');
    check('compromised finish status copy says the run was not recorded',
      !!syncLine && /not recorded/i.test(syncLine.textContent));
    // The best-time line renders the compromised time ALONE (Codex review PR
    // #409): no 'Best: Infinitys' for a new player, no comparison against a
    // best this run was barred from touching.
    check('compromised finish shows only the run time (no Best comparison)',
      /^Your Time: \d+\.\d{2}s$/.test(deps.bestTimeDisplay.textContent));
  }

  // Every canonical tier routes a finish through the same score API. The result
  // owns completion analytics; later Save retries must not double-count.
  /** @type {import('../src/difficulty.ts').Difficulty[]} */
  const tiers = ['bunny', 'blue', 'black', 'expert'];
  for (const tier of tiers) {
    local.clear();
    recorded = null;
    recordedTier = null;
    recordCalls = 0;
    analyticsEvents.length = 0;
    window.AuthModule = { recordScore: record, getCurrentUser: () => null };
    const deps = makeDeps({ bestTime: Infinity, simElapsed: 40, getDifficulty: () => tier });
    createShowGameOver(deps)(FINISH);
    check(`${tier} finish records its exact time and own tier once`,
      recorded === 40 && recordedTier === tier && recordCalls === 1);
    check(`${tier} ranked finish reports exactly one completion`,
      analyticsEvents.filter(event => event[0] === 'complete_run').length === 1
      && analyticsEvents.some(event => event[0] === 'complete_run' && event[1].difficulty === tier
        && event[1].score_eligible === 'true')
      && !analyticsEvents.some(event => event[0] === 'complete_game'));
    check(`${tier} finish exposes the same sign-in/save status`,
      !!document.getElementById('saveScoreActions') && !!document.getElementById('saveScoreStatus')
      && !document.getElementById('syncStatus'));
  }

  // If the optional score bridge is missing, all tiers retain the local best and
  // its provenance, and the overlay emits exactly one canonical finish event.
  for (const tier of tiers) {
    local.clear();
    analyticsEvents.length = 0;
    window.AuthModule = { getCurrentUser: () => null };
    const deps = makeDeps({ bestTime: Infinity, simElapsed: 40, getDifficulty: () => tier });
    createShowGameOver(deps)(FINISH);
    check(`${tier} fallback persists only that tier's local best`,
      local.getItem(BTK(tier)) === '40' && tiers.filter(other => other !== tier).every(other => local.getItem(BTK(other)) === null));
    const meta = JSON.parse(local.getItem(BTMK(tier)) || 'null');
    const stamp = getRunStamp();
    check(`${tier} fallback records the run provenance sidecar`,
      !!meta && meta.physicsVersion === stamp.physicsVersion && meta.seed === stamp.seed
      && meta.nonce === stamp.nonce && meta.practice === false);
    check(`${tier} fallback emits one complete_run with tier and physics context`,
      analyticsEvents.filter(event => event[0] === 'complete_run').length === 1
      && analyticsEvents.some(event => event[0] === 'complete_run' && event[1]?.difficulty === tier
        && typeof event[1]?.physics_version === 'number')
      && !analyticsEvents.some(event => event[0] === 'complete_game'));
  }

  // A faster finish in another tab must survive a stale in-memory best and the
  // no-auth/local fallback. A blocked read must preserve that unread value too.
  {
    local.clear();
    local.setItem(BTK('blue'), '17');
    window.AuthModule = { getCurrentUser: () => null };
    const deps = makeDeps({ bestTime: 30, simElapsed: 20 });
    createShowGameOver(deps)(FINISH);
    check('fallback preserves a faster device best written after the run started',
      local.getItem(BTK('blue')) === '17' && deps.state.bestTime === 17
      && !/New Best Time/.test(deps.bestTimeDisplay.textContent));
    const read = local.getItem;
    try {
      local.getItem = key => {
        if (key === BTK('blue')) throw new Error('read blocked');
        return read.call(local, key);
      };
      createShowGameOver(makeDeps({ bestTime: 30, simElapsed: 20 }))(FINISH);
      check('fallback does not overwrite an unread faster record', read.call(local, BTK('blue')) === '17');
    } finally { local.getItem = read; }
  }

  // Fast tiers must not inherit Blue's floor. Use the active configuration so
  // this guard remains about routing rather than an obsolete hardcoded limit.
  for (const tier of /** @type {const} */ (['black', 'expert'])) {
    local.clear();
    const fastTime = getDifficultyConfig(tier).minScoreTime + 1;
    window.AuthModule = { getCurrentUser: () => null };
    const deps = makeDeps({ bestTime: Infinity, simElapsed: fastTime, getDifficulty: () => tier });
    createShowGameOver(deps)(FINISH);
    check(`${tier} accepts its valid fast finish below Blue's floor`,
      fastTime < getDifficultyConfig('blue').minScoreTime
      && local.getItem(BTK(tier)) === String(fastTime) && /New Best Time/.test(deps.bestTimeDisplay.textContent));
  }

  // UI, score submission and the course panel must consume one simulation-clock
  // snapshot; elapsed wall time is only a compatibility fallback.
  {
    const { CourseModule } = await import('../src/course.js');
    const realOnFinish = CourseModule.onFinish;
    let courseTime = null;
    CourseModule.onFinish = time => { courseTime = time; return null; };
    window.AuthModule = { recordScore: record, getCurrentUser: () => null };
    try {
      const deps = makeDeps({ simElapsed: 34.56789, startTime: performance.now() - 1000, getDifficulty: () => 'expert' });
      createShowGameOver(deps)(FINISH);
      check('score and course panel receive the same simulation timestamp', recorded === 34.56789 && courseTime === recorded);
      check('result rounds that same timestamp only for display', deps.bestTimeDisplay.textContent.includes('34.57s'));
    } finally { CourseModule.onFinish = realOnFinish; }
  }

  // --- Finish + valid time, NOT a new best, signed in -> leaderboard insertion ---
  {
    window.AuthModule.getCurrentUser = () => /** @type {any} */ ({ uid: 'u1' });
    window.ScoresModule = { getLeaderboard: async () => [boardEntry('u1', 22, 'Ada')] };
    const deps = makeDeps({ bestTime: 1 }); // existing best (1s) faster than the ~20s finish
    createShowGameOver(deps)(FINISH);
    check('finish that is not a new best shows "Your Time"', /Your Time/.test(deps.bestTimeDisplay.textContent));
    await settle();
    check('signed-in finish mounts the shared board and displays retrieved rows',
      document.getElementById('leaderboard').parentNode === document.getElementById('gameOverContent')
      && document.getElementById('leaderboard').textContent.includes('22.00s')
      && document.getElementById('leaderboard').querySelectorAll('[data-leaderboard-tier]').length === 4);
  }

  // --- Finish-screen difficulty picker: kept directly above RESTART + synced to tier ---
  // The picker lets the player switch tier and replay without reloading; showGameOver
  // must (a) re-anchor it immediately above the restart button even after the
  // leaderboard/result panel get inserted, and (b) reflect the tier just played.
  {
    window.AuthModule.getCurrentUser = () => /** @type {any} */ ({ uid: 'u1' });
    const deps = makeDeps({ bestTime: 1, getDifficulty: () => 'blue' });
    // A stand-in picker element inserted ABOVE the restart button (as snowglider.ts does);
    // the later leaderboard insertion would otherwise leave it stranded above the board.
    const picker = document.createElement('div');
    picker.id = 'finishDifficultyPicker';
    deps.gameOverOverlay.insertBefore(picker, deps.restartButton);
    let syncedTier = null;
    deps.finishDifficultyPicker = picker;
    deps.setPickerTier = (t) => { syncedTier = t; };
    createShowGameOver(deps)(FINISH);
    check('finish picker is re-anchored directly above the restart button',
      picker.nextElementSibling === deps.restartButton && picker.parentNode === document.getElementById('gameOverActions'));
    check('finish picker is synced to the tier just played', syncedTier === 'blue');
  }

  // Reusing the same result DOM must replace each tier's rows, including when
  // returning to an already-parented Blue board after Black/Expert.
  {
    window.AuthModule.getCurrentUser = () => /** @type {any} */ ({ uid: 'u1' });
    window.ScoresModule = { getLeaderboard: async tier => [boardEntry('rival', 30, `${tier} rival`)] };
    const deps = makeDeps({ bestTime: 1, simElapsed: 40 });
    const lb = document.getElementById('leaderboard');
    for (const tier of /** @type {const} */ (['blue', 'black', 'expert', 'bunny', 'blue'])) {
      createShowGameOver({ ...deps, getDifficulty: () => tier })(FINISH);
      await settle();
      check(`${tier} replay replaces the existing board with its own rows and selected tab`,
        lb.style.display === 'block' && lb.parentNode === document.getElementById('gameOverContent')
        && lb.textContent.includes(`${tier} rival`)
        && lb.querySelector('[aria-pressed="true"]').getAttribute('data-leaderboard-tier') === tier);
    }
  }

  // Optional backend failures cannot stop the result or leave stale scores.
  {
    window.AuthModule = {
      getCurrentUser: () => /** @type {any} */ ({ uid: 'u1' }),
      isFirebaseAvailable: () => { throw new Error('status unavailable'); },
    };
    window.ScoresModule = { getLeaderboard: () => { throw new Error('leaderboard unavailable'); } };
    const deps = makeDeps();
    createShowGameOver(deps)(FINISH);
    await settle();
    const lb = document.getElementById('leaderboard');
    check('throwing Firebase status and board read preserve the completed run',
      deps.gameOverOverlay.style.display === 'flex' && /New Best Time/.test(deps.bestTimeDisplay.textContent));
    check('throwing board read exposes Retry without displaying stale rows',
      lb.style.display === 'block' && !lb.querySelector('table') && /couldn.t load/i.test(lb.textContent)
      && !!lb.querySelector('.leaderboard-action'));
  }
  {
    let rejectOld = (/** @type {unknown} */ _error) => {};
    window.AuthModule = { getCurrentUser: () => /** @type {any} */ ({ uid: 'u1' }) };
    window.ScoresModule = { getLeaderboard: () => new Promise((_, reject) => { rejectOld = reject; }) };
    const deps = makeDeps();
    const show = createShowGameOver(deps);
    show(FINISH);
    await settle(); // the first read is genuinely in flight
    window.ScoresModule.getLeaderboard = async () => [boardEntry('new', 25, 'Fresh result')];
    show(FINISH);
    await settle();
    rejectOld(new Error('previous leaderboard request failed'));
    await settle();
    const lb = document.getElementById('leaderboard');
    check('old leaderboard rejection cannot replace a newer result',
      lb.style.display === 'block' && lb.textContent.includes('Fresh result') && !lb.querySelector('.leaderboard-action'));
    window.ScoresModule.getLeaderboard = async () => { throw new Error('current leaderboard request failed'); };
    show(FINISH);
    await settle();
    check('current failed request preserves replay and replaces old rows with Retry',
      deps.gameOverOverlay.style.display === 'flex' && lb.style.display === 'block'
      && !lb.querySelector('table') && !lb.textContent.includes('Fresh result') && !!lb.querySelector('.leaderboard-action'));
  }

  // A missing score reader must replace previous contents with an honest status;
  // the old Auth.displayLeaderboard seam is no longer involved in rendering.
  {
    const deps = makeDeps({ bestTime: 1, getDifficulty: () => 'blue' });
    const lb = document.getElementById('leaderboard');
    window.AuthModule = { recordScore: record, getCurrentUser: () => /** @type {any} */ ({ uid: 'u1' }) };
    window.ScoresModule = { getLeaderboard: async () => [boardEntry('previous', 24, 'Previous rows')] };
    const show = createShowGameOver(deps);
    show(FINISH);
    await settle();
    check('working score reader populates the result board', lb.textContent.includes('Previous rows'));
    window.ScoresModule = {};
    show(FINISH);
    await settle();
    check('missing reader clears stale rows and exposes unavailable status',
      lb.style.display === 'block' && /unavailable/i.test(lb.textContent) && !lb.querySelector('table')
      && !lb.textContent.includes('Previous rows') && !!lb.querySelector('.leaderboard-action'));
  }

  // Authentication/connectivity changes refresh the mounted result board, while
  // closing the result removes those subscriptions and any pending save action.
  {
    /** @type {any} */ let user = null;
    let reads = 0;
    window.AuthModule = { recordScore: record, getCurrentUser: () => user };
    window.ScoresModule = { getLeaderboard: async () => { reads++; return [boardEntry('u1', 28, 'Connected rider')]; } };
    const deps = makeDeps({ simElapsed: 30 });
    createShowGameOver(deps)(FINISH);
    await settle();
    check('signed-out result never reads global times', reads === 0);
    user = { uid: 'u1' };
    window.dispatchEvent(new window.Event('snowglider:auth-changed'));
    await settle();
    const lb = document.getElementById('leaderboard');
    check('auth-changed refreshes the visible result board', reads === 1 && lb.textContent.includes('Connected rider'));
    env.setOnline(false);
    window.dispatchEvent(new window.Event('offline'));
    await settle();
    check('offline result replaces rows with offline status and skips reads',
      reads === 1 && /offline/i.test(lb.textContent) && !lb.querySelector('table'));
    env.setOnline(true);
    window.dispatchEvent(new window.Event('online'));
    await settle();
    check('reconnection reloads the result board', reads === 2 && lb.textContent.includes('Connected rider'));
    closeOverlayFocus(deps.gameOverOverlay, false);
    window.dispatchEvent(new window.Event('snowglider:auth-changed'));
    window.dispatchEvent(new window.Event('online'));
    await settle();
    check('closing results removes board refresh listeners', reads === 2);
  }

  // Saving after explicit sign-in retains the completed tier/time and calls only
  // saveScore. It must not replay recordScore or emit another finish event.
  {
    /** @type {any} */ let user = null;
    let openedSignIn = 0;
    /** @type {Array<{time: number, tier?: import('../src/difficulty.ts').Difficulty}>} */
    const saved = [];
    recordCalls = 0;
    analyticsEvents.length = 0;
    window.AuthModule = {
      recordScore: record,
      getCurrentUser: () => user,
      openSignIn: () => { openedSignIn++; },
    };
    window.ScoresModule = {
      getLeaderboard: async () => [],
      saveScore: async (time, tier) => {
        saved.push({ time, tier });
        return { status: 'saved', localSaved: true, userId: 'new-account' };
      },
    };
    const deps = makeDeps({ simElapsed: 32.125, getDifficulty: () => 'expert' });
    createShowGameOver(deps)(FINISH);
    document.getElementById('saveScoreButton').click();
    check('save action reveals sign-in without claiming a score early', openedSignIn === 1 && saved.length === 0);
    user = { uid: 'new-account' };
    window.dispatchEvent(new window.Event('snowglider:auth-changed'));
    await settle();
    check('post-sign-in save uses the completed Expert time', saved.length === 1 && saved[0].time === 32.125 && saved[0].tier === 'expert');
    check('confirmed save updates the visible status',
      /saved to leaderboard/i.test(document.getElementById('saveScoreButton').textContent)
      && /Expert/.test(document.getElementById('saveScoreStatus').textContent));
    check('explicit save never re-records the run or duplicates analytics',
      recordCalls === 1 && analyticsEvents.filter(event => event[0] === 'complete_run').length === 1
      && !analyticsEvents.some(event => event[0] === 'complete_game'));
  }

  // --- Finish + valid time, no AuthModule.recordScore -> localStorage fallback best ---
  {
    delete window.AuthModule;
    local.clear();
    const deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(FINISH);
    check('finish without recordScore persists a local best', typeof local.getItem(BTK('blue')) === 'string');
  }

  // --- Finish with an INVALID elapsed time -> warn branch, no score ---
  {
    recordCalls = 0;
    window.AuthModule = { recordScore: record, getCurrentUser: () => null };
    const deps = makeDeps({ bestTime: 5, startTime: performance.now() - 1000 });
    createShowGameOver(deps)(FINISH);
    check('invalid finish time shows the existing best and records nothing',
      /Best Time/.test(deps.bestTimeDisplay.textContent) && recordCalls === 0 && !document.getElementById('saveScoreActions'));
  }
  {
    local.clear();
    const deps = makeDeps({ bestTime: Infinity, startTime: performance.now() - 1000 });
    createShowGameOver(deps)(FINISH);
    check('invalid finish time with no best shows "No best time yet"', /No best time yet/.test(deps.bestTimeDisplay.textContent));
  }

  // --- Failure (crash) reason: onCrash hook fires, game_over analytics, no score ---
  {
    delete window.AuthModule;
    analyticsEvents = [];
    let crashReason = null;
    const deps = makeDeps({ bestTime: 7, onCrash: (r) => { crashReason = r; } });
    createShowGameOver(deps)('BANG!!! You hit a tree!');
    check('crash fires the onCrash hook', crashReason === 'BANG!!! You hit a tree!');
    check('crash shows the existing best time', /Best Time: 7/.test(deps.bestTimeDisplay.textContent));
    check('crash logs a game_over analytics event', analyticsEvents.some(e => e[0] === 'game_over'));
  }

  // A collision can call showGameOver inside the very step that crosses gate one.
  {
    const { CourseModule } = await import('../src/course.js');
    const { markRunStep } = await import('../src/run-telemetry.ts');
    const gate = CourseModule.firstCheckpointZ;
    const crashAt = (/** @type {number} */ z, alreadyCrossed = false) => {
      analyticsEvents.length = 0;
      const deps = makeDeps({ simElapsed: 7.88, getDifficulty: () => 'bunny' });
      if (alreadyCrossed) markRunStep(deps.state, 'run_first_checkpoint', 4);
      createShowGameOver({ ...deps, getRunZ: () => z })('BANG!!! You hit a tree!');
      return analyticsEvents.filter(([name]) => name === 'run_first_checkpoint' || name === 'game_over');
    };
    const impact = crashAt(gate - 0.08);
    check('a same-step collision reports the recap checkpoint before game_over',
      impact.map(([name]) => name).join() === 'run_first_checkpoint,game_over'
      && impact[0][1].sim_bucket === '5_to_20'
      && /1\/3 checkpoints/.test(document.getElementById('runProgress')?.textContent ?? ''));
    check('touching the gate plane counts', crashAt(gate)[0][0] === 'run_first_checkpoint');
    const later = crashAt(gate - 2, true);
    check('a later crash preserves the first crossing and its original time bucket',
      later.length === 2 && later[0][0] === 'run_first_checkpoint' && later[0][1].sim_bucket === 'under_5');
    check('a crash before the gate or with an invalid position cannot add a checkpoint',
      [gate + 0.01, -Infinity, NaN].every(z => crashAt(z).map(([name]) => name).join() === 'game_over'));
  }

  // Both the animation and result share the dialog's lifetime. Closing it must
  // cancel an unfinished preview even when the effect never resolves.
  {
    analyticsEvents.length = 0;
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    const first = makeDeps();
    let reveal = () => {};
    let disposed = 0;
    let captured = 0;
    const preview = new Promise(/** @param {(value: void) => void} resolve */ resolve => { reveal = () => resolve(undefined); });
    const show = createShowGameOver({ ...first, onCrash: () => ({
      preview,
      clip: { button: document.createElement('button'), dispose() { disposed++; } },
      getCapture() { captured++; return null; },
    }) });
    show('BANG!!! You hit a tree!');
    const skip = document.getElementById('skipCrash');
    await settle();
    check('animation stops scoring immediately and gives Skip the focus',
      !first.state.gameActive && !!skip && document.activeElement === skip);
    check('no share capture or leaderboard setup competes with the first frame',
      !captured && !document.getElementById('crashShare') && !document.querySelector('[data-leaderboard-tier]'));
    check('the impact preview is not a visible recap', !analyticsEvents.some(([n]) => n === 'result_shown'));
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new window.Event('visibilitychange'));
    reveal();
    await settle();
    check('background reveal waits for visibility', !analyticsEvents.some(([n]) => n === 'result_shown'));
    check('backgrounding during the crash preview is recorded without waiting for a return',
      analyticsEvents.filter(([n]) => n === 'result_hidden').length === 1);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new window.Event('visibilitychange'));
    check('recap is recorded once on return', analyticsEvents.filter(([n]) => n === 'result_shown').length === 1);
    Reflect.deleteProperty(document, 'hidden');
    check('the visible recap follows the motion and focuses Restart',
      !document.getElementById('skipCrash') && document.activeElement === first.restartButton
      && document.getElementById('crashOptions').hidden);
    const more = document.getElementById('moreRunOptions');
    more.click();
    more.click();
    more.click();
    await settle();
    check('reopening options reuses one image and one set of share controls',
      captured === 1 && document.querySelectorAll('#crashShare').length === 1
      && more.getAttribute('aria-expanded') === 'true');
    closeResultFocus(first.gameOverOverlay, false);
    check('closing disposes the clip, returns the board and restores the HUD',
      disposed === 1 && document.getElementById('leaderboard').parentElement === document.body
      && !document.body.classList.contains('result-active'));
    more.click();
    check('an old options control can no longer open the options', !first.gameOverOverlay.classList.contains('options-open'));
  }
  {
    const deps = makeDeps();
    let finishAnimation = () => {};
    const pending = new Promise(/** @param {(value: void) => void} resolve */ resolve => { finishAnimation = () => resolve(undefined); });
    const show = createShowGameOver({ ...deps, onCrash: () => ({ preview: pending }) });
    show('You hit a rock!');
    closeResultFocus(deps.gameOverOverlay, false);
    const back = document.getElementById('toggleStats');
    back.focus();
    finishAnimation();
    await settle();
    check('late completion cannot steal focus back from the next run',
      document.activeElement === back && !document.getElementById('skipCrash') && !document.getElementById('crashOptions'));

    const reject = createShowGameOver({ ...deps, onCrash: () => ({ preview: Promise.reject(new Error('render failed')) }) });
    reject('You hit a rock!');
    await settle();
    check('a failed animation still offers Restart', !document.getElementById('skipCrash') && document.activeElement === deps.restartButton);
  }

  // --- Finish arrival: the scene plays before a compact recap, the save has
  // already started, and closing the dialog cancels every way to reveal it. ---
  {
    analyticsEvents = [];
    window.firebaseModules = { logEvent: (name, params) => analyticsEvents.push([name, params]) };
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    /** @type {string[]} */
    const order = [];
    window.AuthModule = { recordScore: () => { order.push('save'); return undefined; }, getCurrentUser: () => null };
    const deps = makeDeps({ bestTime: 30, simElapsed: 21.5 });
    let reveal = () => {}, land = () => {}, disposed = 0;
    /** @type {any} */
    let asked = null;
    /** @type {any} */
    let seen = null;
    const preview = new Promise(/** @param {(value: void) => void} resolve */ resolve => { reveal = () => resolve(undefined); });
    const landed = new Promise(/** @param {(value: void) => void} resolve */ resolve => { land = () => resolve(undefined); });
    const show = createShowGameOver(/** @type {any} */ ({ ...deps, onFinish: (/** @type {any} */ result) => {
      order.push('arrival');
      asked = result;
      seen = { active: deps.state.gameActive, best: deps.state.bestTime };
      return { preview, landed, anchor: () => ({ x: 0.4, y: 0.1 }), dispose() { disposed++; } };
    } }));
    show(FINISH);
    await settle();
    const overlay = deps.gameOverOverlay;
    const skip = document.getElementById('skipArrival');
    const readout = document.getElementById('arrivalTime');
    check('a finish asks for the arrival with the recorded time and that it is a best',
      asked && asked.time === 21.5 && asked.best === true);
    check('the run has ended and its save has started before the arrival is asked for',
      order.join() === 'save,arrival' && seen.active === false && deps.state.bestTime === 21.5);
    check('the arrival keeps the scene clear and gives Skip the focus',
      overlay.classList.contains('showing-arrival') && overlay.classList.contains('arrival-result')
      && !!skip && document.activeElement === skip && skip.getAttribute('aria-label') === 'Skip to the result');
    check('the arrival is not a visible recap yet', !analyticsEvents.some(([n]) => n === 'result_shown'));
    check('the finish itself was reported at the line, not after the animation',
      analyticsEvents.some(([n, params]) => n === 'complete_run' && Math.abs(Number(params.finish_time ?? params.time ?? params.value ?? 21.5) - 21.5) < 1e-9));
    check('the time board waits for its moment and is not announced twice',
      !!readout && readout.hidden && readout.getAttribute('aria-hidden') === 'true');
    land();
    await settle();
    check('the time lands with the recorded time and the best flag',
      !readout.hidden && /21\.50s/.test(readout.textContent) && /New best/i.test(readout.textContent)
      && readout.classList.contains('best'));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', repeat: true, bubbles: true }));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
    document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    overlay.click();
    check('a held steering key, Tab, and a stray press or tap in the first half second do not skip',
      overlay.classList.contains('showing-arrival'));
    // Skip holds the focus, so a jump key pressed as he crosses the line is aimed at it.
    const strayJump = new window.KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    const strayRelease = new window.KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    const strayEnter = new window.KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    for (const stray of [strayJump, strayRelease, strayEnter]) skip.dispatchEvent(stray);
    check('a jump key or Enter aimed at the focused Skip button in the first half second neither skips nor clicks it',
      overlay.classList.contains('showing-arrival') && strayJump.defaultPrevented && strayRelease.defaultPrevented
      && strayEnter.defaultPrevented);
    const laterRelease = new window.KeyboardEvent('keyup', { key: ' ', bubbles: true, cancelable: true });
    skip.dispatchEvent(laterRelease);
    check('only the release of that stray press is swallowed', !laterRelease.defaultPrevented);
    const escape = new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    document.dispatchEvent(escape);
    check('Escape skips straight to the recap and moves focus to Restart',
      !overlay.classList.contains('showing-arrival') && !document.getElementById('skipArrival')
      && document.activeElement === deps.restartButton && escape.defaultPrevented);
    check('the recap is recorded once, when it becomes visible',
      analyticsEvents.filter(([n]) => n === 'result_shown').length === 1);
    reveal();
    await settle();
    check('the animation ending later does not reveal or record again',
      analyticsEvents.filter(([n]) => n === 'result_shown').length === 1 && document.activeElement === deps.restartButton);
    const more = document.getElementById('moreRunOptions');
    check('the compact recap folds the rest behind one control',
      !!more && more.getAttribute('aria-expanded') === 'false' && !overlay.classList.contains('options-open')
      && more.getAttribute('aria-controls') === 'gameOverContent');
    more.click();
    check('opening it shows everything and says how to get back',
      overlay.classList.contains('options-open') && more.getAttribute('aria-expanded') === 'true' && /Back/.test(more.textContent));
    more.click();
    check('and it folds away again', !overlay.classList.contains('options-open') && more.getAttribute('aria-expanded') === 'false');
    closeResultFocus(overlay, false);
    check('closing the dialog stops the arrival and removes everything it added',
      disposed === 1 && !document.getElementById('arrivalTime') && !document.getElementById('moreRunOptions')
      && !overlay.classList.contains('arrival-result') && !overlay.classList.contains('options-open'));
    more.click();
    land();
    await settle();
    check('an old control cannot reopen the options on the next run', !overlay.classList.contains('options-open'));
  }
  {
    // After the first half second any key, tap or click skips.
    analyticsEvents = [];
    const realNow = performance.now;
    for (const how of ['key', 'tap', 'skip']) {
      const deps = makeDeps({ bestTime: 10, simElapsed: 25 });
      /** @type {any} */
      let asked = null;
      createShowGameOver(/** @type {any} */ ({ ...deps, onFinish: (/** @type {any} */ result) => {
        asked = result;
        return { preview: new Promise(() => {}) };
      } }))(FINISH);
      await settle();
      const overlay = deps.gameOverOverlay;
      if (how === 'key') {
        check('a slower finish is not a best and shows no best flag',
          asked.best === false && !/New best/i.test(document.getElementById('arrivalTime').textContent));
      }
      let consumed = true;
      if (how === 'skip') {
        document.getElementById('skipArrival').click(); // works at once, inside the guard
      } else {
        performance.now = () => realNow.call(performance) + 1000;
        if (how === 'key') {
          const reload = new window.KeyboardEvent('keydown', { key: 'r', ctrlKey: true, bubbles: true, cancelable: true });
          const refresh = new window.KeyboardEvent('keydown', { key: 'F5', bubbles: true, cancelable: true });
          document.dispatchEvent(reload);
          document.dispatchEvent(refresh);
          check('a browser shortcut is left alone and does not skip',
            !reload.defaultPrevented && !refresh.defaultPrevented && overlay.classList.contains('showing-arrival'));
          const press = new window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true });
          document.dispatchEvent(press);
          consumed = press.defaultPrevented;
        } else {
          overlay.click();
        }
        performance.now = realNow;
      }
      check(`${how === 'key' ? 'any key' : how === 'tap' ? 'a tap or click' : 'the Skip button'} skips to the recap with Restart focused`,
        !overlay.classList.contains('showing-arrival') && document.activeElement === deps.restartButton && consumed);
      closeResultFocus(overlay, false);
    }
    check('each skipped arrival recorded its recap once', analyticsEvents.filter(([n]) => n === 'result_shown').length === 3);
  }
  {
    // Reduced motion: no preview to wait for. The compact recap is there at once.
    analyticsEvents = [];
    const deps = makeDeps({ bestTime: Infinity, simElapsed: 22 });
    let disposed = 0;
    createShowGameOver(/** @type {any} */ ({ ...deps, onFinish: () => ({ dispose() { disposed++; } }) }))(FINISH);
    await settle();
    const overlay = deps.gameOverOverlay;
    check('without a preview the compact recap shows at once, with Restart focused and no Skip',
      overlay.classList.contains('arrival-result') && !overlay.classList.contains('showing-arrival')
      && !document.getElementById('skipArrival') && document.activeElement === deps.restartButton
      && analyticsEvents.filter(([n]) => n === 'result_shown').length === 1);
    check('and no time board ever appears', document.getElementById('arrivalTime').hidden);
    closeResultFocus(overlay, false);
    check('closing still stops the arrival', disposed === 1);

    // A crash, an invalid time and a failing effect never start an arrival.
    let calls = 0;
    const crash = makeDeps({ bestTime: 30, simElapsed: 21 });
    createShowGameOver(/** @type {any} */ ({ ...crash, onFinish: () => { calls++; } }))('BANG!!! You hit a tree!');
    const invalid = makeDeps({ bestTime: 30, simElapsed: 0.4 });
    createShowGameOver(/** @type {any} */ ({ ...invalid, onFinish: () => { calls++; } }))(FINISH);
    check('a crash and an unrecordable finish time play no arrival',
      calls === 0 && !invalid.gameOverOverlay.classList.contains('arrival-result'));
    const broken = makeDeps({ bestTime: 30, simElapsed: 21 });
    createShowGameOver(/** @type {any} */ ({ ...broken, onFinish: () => { throw new Error('arrival boom'); } }))(FINISH);
    await settle();
    check('an arrival that fails to start leaves the classic recap, with Restart focused',
      broken.gameOverOverlay.style.display === 'flex' && !broken.gameOverOverlay.classList.contains('arrival-result')
      && document.activeElement === broken.restartButton);
    closeResultFocus(broken.gameOverOverlay, false);
    Reflect.deleteProperty(document, 'hidden');
  }

  // --- onCrash hook throwing is swallowed; getSignedInUser error path is swallowed ---
  {
    window.AuthModule = { getCurrentUser: () => { throw new Error('auth read boom'); } };
    window.firebaseModules = { logEvent: () => { throw new Error('analytics boom'); } };
    const deps = makeDeps({ bestTime: Infinity, onCrash: () => { throw new Error('crash effect boom'); } });
    createShowGameOver(deps)('You fell off the mountain!');
    check('crash with a throwing onCrash + analytics + auth read still shows the overlay',
      deps.gameOverOverlay.style.display === 'flex');
  }

  // --- Finish that removes a stale login prompt, survives a throwing analytics
  // logEvent, and a throwing CourseModule.onFinish (result-screen catch). ---
  {
    const { CourseModule } = await import('../src/course.js');
    const realOnFinish = CourseModule.onFinish;
    CourseModule.onFinish = () => { throw new Error('result panel boom'); };
    window.AuthModule = { recordScore: () => {}, getCurrentUser: () => null };
    window.firebaseModules = { logEvent: () => { throw new Error('analytics boom'); } };
    local.clear();
    const deps = makeDeps({ bestTime: Infinity });
    const stale = document.createElement('p');
    stale.id = 'loginPrompt';
    deps.gameOverOverlay.appendChild(stale); // removeLoginPrompt should drop this
    createShowGameOver(deps)(FINISH);
    check('finish drops a stale login prompt + survives analytics/onFinish throwing',
      deps.gameOverOverlay.style.display === 'flex' && !document.getElementById('loginPrompt')
      && document.querySelectorAll('#saveScoreActions').length === 1);
    CourseModule.onFinish = realOnFinish;
  }

  // The new save action must reveal the real provider controls inside the dialog
  // and retain their original user-gesture handler and placement after cleanup.
  {
    const { closeOverlayFocus } = await import('../src/ui/accessibility.ts');
    const deps = makeDeps();
    const account = document.createElement('div');
    account.id = 'authContainer';
    const authUI = document.createElement('div');
    authUI.id = 'authUI';
    authUI.style.display = 'none';
    const provider = document.createElement('button');
    provider.id = 'loginBtn';
    provider.textContent = 'Sign in with Google';
    let signIns = 0;
    provider.addEventListener('click', () => { signIns++; });
    authUI.appendChild(provider);
    account.appendChild(authUI);
    document.body.appendChild(account);
    window.AuthModule = { recordScore: () => {}, getCurrentUser: () => null };
    const show = createShowGameOver(deps);
    show(FINISH);
    check('result contains the real account controls inside its focus boundary',
      account.parentElement === document.getElementById('gameOverContent') && account.inert !== true);
    document.getElementById('saveScoreButton').click();
    check('save sign-in focuses the real provider button within the result dialog',
      authUI.style.display === 'flex' && document.activeElement === provider);
    provider.click();
    check('moving account controls preserves their existing sign-in handler', signIns === 1);
    show('You hit a tree!');
    check('re-showing a result keeps one account region', document.querySelectorAll('#authContainer').length === 1);
    closeOverlayFocus(deps.gameOverOverlay, false);
    check('restart/teardown cleanup restores account controls to their original parent', account.parentElement === document.body);
  }

  // --- The long run's way in and way out (src/ui/long-run-offer.ts) ---
  // A finished regular run is offered the long run above the level picker. A
  // long run shows the way back. A crash, a Daily and a practice seed show neither.
  {
    const RC = await import('../src/run-context.ts');
    const D = await import('../src/descent.ts');
    const session = await import('../src/daily-session.ts');
    const dailyChallenge = await import('../src/daily-challenge.ts');
    let saved = null;
    window.AuthModule = { recordScore: time => { saved = time; }, getCurrentUser: () => null };
    delete window.ScoresModule;
    // Earlier scenarios leave a throwing Analytics stub behind.
    window.firebaseModules = { logEvent: (name, params) => analyticsEvents.push([name, params]) };
    RC.setRunSeed(null);
    session.clearDailySession();
    D.setActiveDescent(null);
    local.clear();
    const link = () => /** @type {HTMLAnchorElement | null} */ (document.getElementById('courseSwitch'));
    const withPicker = (/** @type {ReturnType<typeof makeDeps>} */ deps) => {
      const picker = document.createElement('div');
      picker.id = 'finishDifficultyPicker';
      deps.gameOverOverlay.insertBefore(picker, deps.restartButton);
      return { ...deps, finishDifficultyPicker: picker };
    };

    // 1) A classic finish.
    /** @type {{ url: string, tier: string }[]} */
    const switches = [];
    let replayTier = null;
    /** @type {ReturnType<typeof makeDeps> & { finishDifficultyPicker?: HTMLElement }} */
    let deps = withPicker(makeDeps({ bestTime: Infinity }));
    let show = createShowGameOver({
      ...deps,
      onSwitchCourse: (url, tier) => { switches.push({ url, tier }); },
      onReplayDifficultyChange: tier => { replayTier = tier; },
    });
    show(FINISH);
    const actions = document.getElementById('gameOverActions');
    check('a finished regular run is offered the long run',
      link()?.querySelector('strong')?.textContent === 'Ski on to the lake'
      && /not ranked/.test(link()?.textContent ?? ''));
    check('the offer is the first row of the pinned actions, above the level picker and Restart',
      actions.classList.contains('has-course-switch') && actions.firstElementChild === link() && link()?.nextElementSibling === deps.finishDifficultyPicker
      && deps.finishDifficultyPicker.nextElementSibling === deps.restartButton);
    check('the offer is a real link to the long run on the level played',
      new URL(link()?.href ?? 'https://x/').searchParams.get('descent') === 'long'
      && new URL(link()?.href ?? 'https://x/').searchParams.get('play') === 'blue');
    check('the classic finish itself was recorded as usual', typeof saved === 'number');
    /** @type {HTMLElement} */ (deps.finishDifficultyPicker.querySelector('[data-difficulty="expert"]')).click();
    check('the offer follows the level picked for the next run',
      replayTier === 'expert' && new URL(link()?.href ?? 'https://x/').searchParams.get('play') === 'expert');
    const click = new window.MouseEvent('click', { bubbles: true, cancelable: true });
    link()?.dispatchEvent(click);
    check('a click switches the scene in place with that level',
      click.defaultPrevented && switches.length === 1 && switches[0].tier === 'expert'
      && /play=expert/.test(switches[0].url) && /descent=long/.test(switches[0].url));

    // 2) A re-shown result never keeps a stale link: a crash offers nothing.
    deps.state.gameActive = true;
    show('BANG!!! You hit a tree!');
    check('a crash on the classic run is offered nothing',
      link() === null && !actions.classList.contains('has-course-switch'));
    deps.state.gameActive = true;
    show(FINISH);
    check('a later finish shows exactly one offer', document.querySelectorAll('#courseSwitch').length === 1);
    closeResultFocus(deps.gameOverOverlay, false);
    check('closing the result (Restart, a level change, teardown) removes the offer',
      link() === null && !actions.classList.contains('has-course-switch'));

    // 3) An unrecordable finish time is no finish to reward.
    deps = makeDeps({ bestTime: Infinity, simElapsed: 1 });
    createShowGameOver(deps)(FINISH);
    check('a finish with an implausible time is offered nothing', link() === null);

    // 4) A practice seed and a Daily keep their own sheet.
    RC.setWorldContext(424242, true);
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(FINISH);
    check('a ?seed= practice finish is offered nothing', link() === null);
    RC.setRunSeed(null);
    const challenge = dailyChallenge.createDailyChallenge(dailyChallenge.utcDayString(Date.now()), 'blue');
    session.configureDailySession(new URL(dailyChallenge.buildDailyChallengeUrl(challenge, window.location.href)).search, new Date());
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(FINISH);
    check('a Daily Mountain finish is offered nothing',
      link() === null && document.getElementById('leaveDailyRun') !== null);
    closeResultFocus(deps.gameOverOverlay, false);
    session.clearDailySession();

    // 5) A long run: the way back, after a finish and after a crash.
    session.configureDailySession('?descent=long', new Date());
    D.setActiveDescent(D.createLongDescent({ level: 'blue' }));
    local.clear();
    saved = null;
    analyticsEvents.length = 0;
    switches.length = 0;
    deps = withPicker(makeDeps({ bestTime: Infinity, simElapsed: 44 }));
    show = createShowGameOver({ ...deps, onSwitchCourse: (url, tier) => { switches.push({ url, tier }); } });
    show(FINISH);
    check('a long-run finish shows the way back to the classic run',
      link()?.querySelector('strong')?.textContent === 'Back to the classic run'
      && /180 m · ranked/.test(link()?.textContent ?? ''));
    check('the way back sits in the pinned actions, above the level picker',
      document.getElementById('gameOverActions').firstElementChild === link());
    check('the way back is a real link without the long-run flag',
      !new URL(link()?.href ?? 'https://x/?descent=long').searchParams.has('descent'));
    check('a long-run finish says it is not ranked and the classic records are unchanged',
      /Long run to the lake\. Not ranked: your classic times and boards are unchanged\./
        .test(document.getElementById('syncStatus')?.textContent ?? ''));
    check('a long-run finish saves no best, submits no score and is reported as the long course',
      local.getItem(BTK('blue')) === null && saved === null
      && analyticsEvents.some(e => e[0] === 'complete_run' && e[1].course === 'long'
        && e[1].practice === 'true' && e[1].score_eligible === 'false'));
    link()?.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
    check('a click on the way back switches the scene to the classic run',
      switches.length === 1 && switches[0].tier === 'blue' && !/descent/.test(switches[0].url));
    deps.state.gameActive = true;
    show('BANG!!! You hit a cabin!');
    const crashOptions = document.getElementById('crashOptions') ?? document.getElementById('gameOverContent');
    check('a long-run crash keeps the way back, with the other run options',
      link()?.querySelector('strong')?.textContent === 'Back to the classic run'
      && !document.getElementById('gameOverActions').contains(link()) && !!crashOptions?.contains(link()));
    check('there is never more than one course link', document.querySelectorAll('#courseSwitch').length === 1);
    closeResultFocus(deps.gameOverOverlay, false);
    check('closing a long-run result removes the way back', link() === null);

    // 6) An in-page ?test= suite always has the classic course and no link.
    D.setActiveDescent(null);
    session.clearDailySession();
    RC.setRunSeed(null);
    window.history.replaceState(null, '', '/?test=true');
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(FINISH);
    check('an in-page test suite sees no course link', link() === null);
    closeResultFocus(deps.gameOverOverlay, false);
    window.history.replaceState(null, '', '/');
  }

  // ---- The Practice meadow is offered after a crash (src/ui/meadow-offer.ts) ----
  // It has no start-screen control. A crash on a regular run offers it: under the
  // coaching tip until the level has a finish on this device, then under
  // "Share & more". Finishes, Daily, practice seeds and long runs are offered nothing.
  console.log('\n--- the crash sheet offers the Practice meadow ---');
  {
    const RC = await import('../src/run-context.ts');
    const D = await import('../src/descent.ts');
    const session = await import('../src/daily-session.ts');
    const dailyChallenge = await import('../src/daily-challenge.ts');
    RC.setRunSeed(null);
    session.clearDailySession();
    D.setActiveDescent(null);
    local.clear();
    const CRASH = 'BANG!!! You hit a tree!';
    const offer = () => /** @type {HTMLButtonElement | null} */ (document.getElementById('meadowOffer'));
    let starts = 0;
    const onPracticeMeadow = () => { starts++; };

    // 1) No finish on this level yet: the offer sits under the coaching tip.
    let deps = makeDeps({ bestTime: Infinity });
    let show = createShowGameOver({ ...deps, onPracticeMeadow });
    show(CRASH);
    const progress = document.getElementById('runProgress');
    check('a first crash offers the meadow in words a beginner can act on',
      offer()?.querySelector('strong')?.textContent === 'Practice on the open meadow'
      && /No rocks or trees · not timed/.test(offer()?.textContent ?? ''));
    check('the offer sits directly under the run progress and its tip, outside the hidden options',
      !!progress && progress.nextElementSibling === offer()
      && !document.getElementById('crashOptions')?.contains(offer())
      && !document.getElementById('gameOverActions')?.contains(offer()));
    check('the offer is one labelled button', offer()?.tagName === 'BUTTON' && offer()?.type === 'button'
      && offer()?.getAttribute('aria-label') === 'Practice on the open meadow. No rocks or trees · not timed');
    offer()?.click();
    offer()?.click();
    check('a click starts the meadow once, however often it is pressed', starts === 1 && offer()?.disabled === true);

    // 2) A re-shown sheet never stacks offers, and a finish removes it.
    deps.state.gameActive = true;
    show(CRASH);
    check('a second crash shows exactly one fresh offer',
      document.querySelectorAll('#meadowOffer').length === 1 && offer()?.disabled === false);
    deps.state.gameActive = true;
    show(FINISH);
    check('a finish is offered the long run, never the meadow',
      offer() === null && document.getElementById('courseSwitch') !== null);
    deps.state.gameActive = true;
    show(CRASH);
    closeResultFocus(deps.gameOverOverlay, false);
    check('closing the result (Restart, a level change, teardown) removes the offer', offer() === null);

    // 3) A level already finished on this device keeps the sheet as it was: the
    //    offer moves under "Share & more".
    deps = makeDeps({ bestTime: 31.5 });
    createShowGameOver({ ...deps, onPracticeMeadow })(CRASH);
    check('after a finish on the level, the offer moves under Share & more',
      !!document.getElementById('crashOptions')?.contains(offer())
      && document.getElementById('runProgress')?.nextElementSibling !== offer());
    closeResultFocus(deps.gameOverOverlay, false);

    // 4) Without the scene-swap hook there is nothing to offer.
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver(deps)(CRASH);
    check('a host without the meadow hook shows no offer', offer() === null);
    closeResultFocus(deps.gameOverOverlay, false);

    // 5) A practice seed, a Daily and a long run keep their own sheets.
    RC.setWorldContext(424242, true);
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver({ ...deps, onPracticeMeadow })(CRASH);
    check('a ?seed= practice crash is offered nothing', offer() === null);
    closeResultFocus(deps.gameOverOverlay, false);
    RC.setRunSeed(null);
    const challenge = dailyChallenge.createDailyChallenge(dailyChallenge.utcDayString(Date.now()), 'blue');
    session.configureDailySession(new URL(dailyChallenge.buildDailyChallengeUrl(challenge, window.location.href)).search, new Date());
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver({ ...deps, onPracticeMeadow })(CRASH);
    check('a Daily Mountain crash is offered nothing', offer() === null);
    closeResultFocus(deps.gameOverOverlay, false);
    session.clearDailySession();
    session.configureDailySession('?descent=long', new Date());
    D.setActiveDescent(D.createLongDescent({ level: 'blue' }));
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver({ ...deps, onPracticeMeadow })('BANG!!! You hit a cabin!');
    check('a long-run crash shows the way back and no meadow offer',
      offer() === null && document.getElementById('courseSwitch') !== null);
    closeResultFocus(deps.gameOverOverlay, false);
    D.setActiveDescent(null);
    session.clearDailySession();
    RC.setRunSeed(null);

    // 6) An in-page ?test= suite keeps the sheet it has always had.
    window.history.replaceState(null, '', '/?test=true');
    deps = makeDeps({ bestTime: Infinity });
    createShowGameOver({ ...deps, onPracticeMeadow })(CRASH);
    check('an in-page test suite sees no meadow offer', offer() === null);
    closeResultFocus(deps.gameOverOverlay, false);
    window.history.replaceState(null, '', '/');
    check('none of those sheets started the meadow', starts === 1);
  }

  console.log(`\nRESULT-OVERLAY TEST TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(err => {
  console.error('result-overlay test crashed:', err);
  process.exit(1);
});
