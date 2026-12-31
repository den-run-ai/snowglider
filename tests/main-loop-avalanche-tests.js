// @ts-check
// Headless coverage for the main-loop side of the JP-3 avalanche dodge window.
//
// avalanche-tests.js pins the pure resolver; this suite drives the real
// createMainLoop() loop with a fake avalanche so the loop-owned effects stay
// covered: game-over on burial, once-per-slide reward banking, escape impulse, and
// re-arming after the slide passes.
//
// Avalanche OUTCOMES resolve inside stepFixed, once per fixed 1/60 substep
// (#403 review) — NOT once per render frame — so every case here drives real
// substeps: startLoop() seeds the frame clock, then animate(t0 + n*STEP_MS)
// drains one substep per call. Airborne cases pin the player high above the
// terrain so the kernel step they ride through keeps isInAir true.

let pass = 0;
let fail = 0;

function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}: ${name}`);
  condition ? pass++ : fail++;
}

async function main() {
  const { mock } = require('node:test');
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();

  let rafCalls = 0;
  const raf = () => { rafCalls++; return 1; };
  /** @type {any} */ (globalThis).requestAnimationFrame = raf;
  /** @type {any} */ (env.window).requestAnimationFrame = raf;
  /** @type {any} */ (env.window).testHooks = {};

  const { createMainLoop } = await import('../src/game/main-loop.ts');
  const { createRenderQuality } = await import('../src/game/render-quality.ts');
  const { DirectionalLight, Quaternion } = await import('three');
  const { CourseModule } = await import('../src/course.ts');
  const { Physics } = await import('../src/player-state.ts');
  const { Snow } = await import('../src/snow.ts');
  const { EffectsModule } = await import('../src/effects.ts');
  const { Sfx } = await import('../src/sfx.ts');
  const { Wind, DEFAULT_WIND_CONFIG } = await import('../src/wind.ts');
  const { Flex } = await import('../src/snowman-flex.ts');
  const { AudioModule } = await import('../src/audio.ts');
  const { createLifecycle } = await import('../src/game/lifecycle.ts');

  const realAddAirScore = CourseModule.addAirScore;
  const realFlashDodge = CourseModule.flashDodge;
  let score = 0;
  let flashes = 0;
  CourseModule.addAirScore = (points) => { score += points; };
  CourseModule.flashDodge = () => { flashes++; };

  function ski() {
    return { position: { x: 0 }, rotation: { x: 0, y: 0, z: 0 } };
  }

  /**
   * Build the minimum scene handles createMainLoop needs. Each case starts the
   * loop (seeding the frame clock) and advances wall time in ~one-substep steps,
   * so the avalanche outcome block runs on the fixed grid exactly as live.
   * @param {Partial<any>} overrides
   */
  function makeLoop(overrides = {}) {
    const player = Physics.createPlayerState(Snow.getTerrainHeight);
    player.pos.x = 0;
    player.pos.z = -15;
    player.pos.y = Snow.getTerrainHeight(player.pos.x, player.pos.z);
    player.velocity.x = 10;
    player.velocity.z = -20;

    const snowman = /** @type {any} */ ({
      position: {
        x: player.pos.x,
        y: player.pos.y,
        z: player.pos.z,
        set(/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z) {
          this.x = x;
          this.y = y;
          this.z = z;
        }
      },
      rotation: { x: 0, y: Math.PI, z: 0, copy() {}, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
      userData: {
        targetRotationY: Math.PI,
        currentRotX: 0,
        currentRotZ: 0,
        leftSki: ski(),
        rightSki: ski(),
        leftSkiBaseX: -1,
        rightSkiBaseX: 1,
      },
    });

    let resetCalls = 0;
    const avalanche = {
      enabled: false,
      active: true,
      triggerDistance: 50,
      trigger() {},
      update() {},
      // #402 split: the live loop drives boulder physics per fixed substep and
      // powder cosmetics per render frame via these halves.
      updatePhysics() {},
      updateCosmetics() {},
      checkBurial: () => false,
      hasPassed: () => false,
      reset() { resetCalls++; },
      getClosestDistance: () => 6,
      ...overrides.avalanche,
    };

    const state = /** @type {any} */ ({
      gameActive: true,
      animationRunning: true,
      startTime: 0,
      avalanche,
      snowTrails: null,
      debris: null,
      avalancheTriggered: true,
      lastAvalancheZ: -15,
      dodgeAwarded: false,
      difficulty: 'blue',
      builtDifficulty: 'blue',
      bestTime: Infinity,
      gameInitialized: true,
      ...overrides.state,
    });

    /** @type {string[]} */
    const gameOverReasons = [];
    const loop = createMainLoop(/** @type {any} */ ({
      state,
      player,
      scene: { children: [], add() {}, remove() {} },
      camera: overrides.camera ?? { position: { x: 0, y: 0, z: 0 }, quaternion: new Quaternion(), fov: 75, updateProjectionMatrix() {} },
      renderer: overrides.renderer ?? { render() {}, setSize() {} },
      renderQuality: overrides.renderQuality,
      runClockGuard: overrides.runClockGuard,
      cameraManager: overrides.cameraManager ?? { update() {}, handleResize() {} },
      directionalLight: overrides.directionalLight ?? {
        position: { set() {}, copy() {} },
        target: { position: { set() {} }, updateMatrixWorld() {} },
        // NS2 (PR-V2): the loop writes shadow.normalBias each frame (elevation-aware
        // bias compensation). Without this a real DirectionalLight's `.shadow` object
        // is absent on the mock, the write throws into onFatalLoopError, and the loop
        // silently no-ops every later frame — so multi-frame assertions would pass
        // without a second frame ever running.
        shadow: { normalBias: 0 }
      },
      snowman: overrides.snowman ?? snowman,
      snowSplash: null,
      treePositions: [],
      rockPositions: [],
      showGameOver: (reason) => { gameOverReasons.push(reason); overrides.showGameOver?.(reason, state); },
    }));

    return {
      loop, state, player, snowman: overrides.snowman ?? snowman, avalanche, gameOverReasons,
      getResetCalls: () => resetCalls,
    };
  }

  console.log('--- Main-loop avalanche dodge integration (outcomes on the fixed grid) ---');

  // One render frame == one fixed substep: 17 ms > 1000/60 ms, so each animate()
  // call drains exactly one 1/60 step (the residue stays below a second step).
  const STEP_MS = 17;
  /** @param {{loop: any}} h @param {number} n */
  function stepFrames(h, n, t0) {
    for (let f = 1; f <= n; f++) h.loop.animate(t0 + f * STEP_MS);
  }

  // Drive the real reset + loop boundary. Construction, intro preparation and
  // hidden-tab frames must not inflate starts; active reset and replay must.
  {
    const events = [];
    window.firebaseModules = { logEvent: (name, params) => events.push({ name, params }) };
    let paused = true;
    const h = makeLoop({
      state: { gameActive: false },
      runClockGuard: { isPaused: () => paused, consumeResumed: () => false },
    });
    const lifecycle = createLifecycle(/** @type {any} */ ({
      state: h.state, player: h.player, snowman: h.snowman,
      cameraManager: { initialize() {} },
      gameOverOverlay: document.createElement('div'),
      restartButton: document.createElement('button'),
      startLoop: h.loop.startLoop, resetLoopState: h.loop.resetLoopState,
    }));
    lifecycle.resetSnowman();
    h.loop.startLoop();
    check('preparing a run emits neither reset nor start', events.length === 0);
    h.state.gameActive = true;
    h.loop.startLoop();
    check('a hidden start waits for an actual playable frame', events.length === 0);
    paused = false;
    h.loop.animate(performance.now());
    h.loop.animate(performance.now());
    check('first visible gameplay emits exactly one start',
      events.filter(e => e.name === 'game_start').length === 1 && events[0].name === 'game_start' && events[0].params.run_attempt === 'first');
    lifecycle.resetSnowman();
    h.loop.animate(performance.now());
    check('in-game Reset emits one reset and a second playable start',
      events.filter(e => e.name === 'game_reset').length === 1
      && events.filter(e => e.name === 'game_start').length === 2
      && events.at(-1).params.run_attempt === 'second');
    h.state.gameActive = false;
    h.state.animationRunning = false;
    const savedEnableSound = AudioModule.enableSound;
    const savedUnlock = Sfx.unlock;
    try {
      AudioModule.enableSound = () => {};
      Sfx.unlock = () => {};
      lifecycle.restartGame();
    } finally {
      AudioModule.enableSound = savedEnableSound;
      Sfx.unlock = savedUnlock;
    }
    h.loop.animate(performance.now());
    check('Restart emits another start without requiring a new page initialization',
      events.filter(e => e.name === 'game_reset').length === 2
      && events.filter(e => e.name === 'game_start').length === 3
      && events.at(-1).params.run_attempt === 'later');
    delete window.firebaseModules;
  }

  // A zero-delta frame signals a playable scene, not an advanced render.
  // Half a second of held steering must use simulated ticks across paints.
  {
    const { Controls } = await import('../src/controls.ts');
    const events = [];
    window.firebaseModules = { logEvent: name => events.push(name) };
    const h = makeLoop({ avalanche: { active: false, enabled: false } });
    const keys = Controls.getControls();
    try {
      h.loop.startLoop();
      check('spawn frame has a tier but no rendered progress',
        events.includes('run_blue') && !events.includes('run_first_frame'));
      const origin = performance.now();
      h.loop.resetLoopState(false, origin);
      keys.left = keys.up = true;
      for (let i = 1; i <= 4; i++) h.loop.animate(origin + i * 100);
      check('a short hold does not emit the sustained steering marker',
        !events.includes('run_held_steer') && events.includes('run_first_frame'));
      h.loop.animate(origin + 520);
      keys.up = keys.left = false;
      h.player.pos.z = CourseModule._config.CHECKPOINT_Z[0] - 1;
      for (let i = 6; i <= 52; i++) h.loop.animate(origin + i * 100);
      h.loop.animate(origin + 6200);
      for (const name of ['run_first_frame', 'run_first_steer', 'run_first_tuck',
        'run_held_steer', 'run_first_checkpoint', 'run_5s', 'run_slow']) {
        check(name + ' recorded once across active substeps', events.filter(n => n === name).length === 1);
      }
    } finally {
      Controls.resetControls();
      delete window.firebaseModules;
    }
  }

  // The first render can block on shader and scene setup. Separate that
  // synchronous cost from time lost after the draw, even on a hidden start.
  for (const hidden of [false, true]) {
    const { Controls } = await import('../src/controls.ts');
    let now = 1000, paused = hidden, resumed = false, draws = 0;
    const events = [];
    window.firebaseModules = { logEvent: name => events.push(name) };
    const h = makeLoop({
      state: { difficulty: 'expert', builtDifficulty: 'expert' },
      avalanche: { active: false, enabled: false },
      runClockGuard: {
        isPaused: () => paused,
        consumeResumed() { const value = resumed; resumed = false; return value; },
      },
      renderer: { render() { if (++draws === 1) now += 500; } },
    });
    try {
      mock.method(performance, 'now', () => now);
      Controls.getControls().right = true;
      h.loop.startLoop();
      if (hidden) {
        check('no spawn draw while hidden', draws === 0 && events.length === 0);
        paused = false;
        resumed = true;
        now += 5000;
        h.loop.animate(now);
      }
      check('the cold draw leaves the player at spawn', draws === 1 && h.state.simElapsed === 0);
      h.loop.animate(now - 100); // a queued timestamp can predate the completed draw
      now += STEP_MS;
      h.loop.animate(now);
      check('only active time advances physics and held steering survives the cold draw',
        h.state.simElapsed === 1 / 60 && !h.state.timingCompromised
        && events.includes('run_first_steer') && events.includes('run_first_frame')
        && !events.includes('run_slow'));
      now += 500;
      h.loop.animate(now);
      check('the next slow frame still disqualifies the run',
        h.state.timingCompromised && events.includes('run_slow_spike'));
    } finally {
      mock.restoreAll();
      Controls.resetControls();
      delete window.firebaseModules;
    }
  }

  // The same timing guard can trip before any advancing frame, on one
  // later hitch, or across several smaller hitches. Do not count twice.
  for (const [kind, times] of Object.entries({
    opening: [500], spike: [20, 520], cumulative: [20, 250, 480, 710],
  })) {
    const events = [];
    window.firebaseModules = { logEvent: name => events.push(name) };
    try {
      const h = makeLoop({ avalanche: { active: false, enabled: false } });
      h.loop.startLoop();
      const origin = performance.now();
      h.loop.resetLoopState(false, origin);
      for (const ms of times.slice(0, -1)) h.loop.animate(origin + ms);
      check(kind + ': no flag below the timing limit', !h.state.timingCompromised);
      h.loop.animate(origin + times.at(-1));
      h.loop.animate(origin + 1500);
      check(kind + ': just one timing flag and one matching category',
        h.state.timingCompromised && events.filter(n => n.startsWith('run_slow')).join(',') === 'run_slow,run_slow_' + kind);
    } finally { delete window.firebaseModules; }
  }

  // A stall can end play before the normal health sample. Verify both the
  // full terminal interval and the exclusion of hidden/reset time.
  {
    const samples = [];
    window.firebaseModules = { recordRunPerformance: sample => { samples.push(sample); throw new Error('unavailable'); } };
    try {
      let paused = false, resumed = false, buried = false;
      const h = makeLoop({
        avalanche: { checkBurial: () => buried },
        runClockGuard: { isPaused: () => paused, consumeResumed: () => resumed },
        showGameOver: (_reason, state) => { state.gameActive = false; },
      });
      h.loop.startLoop();
      h.loop.animate(performance.now() + 100);
      const start = 2000;
      h.loop.resetLoopState(false, start);
      h.loop.animate(start + 20);
      paused = true;
      h.loop.animate(start + 5000);
      paused = false;
      resumed = true;
      h.loop.animate(start + 6000);
      resumed = false;
      buried = true;
      h.player.isInAir = false;
      h.loop.animate(start + 6500);
      h.loop.animate(start + 6700);
      check('a failing performance sink leaves the terminal result intact and reports once',
        h.gameOverReasons.length === 1 && samples.length === 1);
      const sample = samples[0];
      check('only active intervals count, including a final frame with dropped time',
        sample?.startMs === performance.timeOrigin + start && sample.activeMs === 520 && sample.intervals === 2
        && sample.maxFrameMs === 500 && Math.round(sample.droppedMs) === 367 && sample.compromised);
    } finally { delete window.firebaseModules; }
  }

  // The key prompt is DOM. It goes up on the first frame with progress and comes
  // down from a render frame once the fixed step has seen steering.
  {
    const { Controls } = await import('../src/controls.ts');
    const prompt = document.createElement('div');
    prompt.id = 'steerPrompt';
    prompt.hidden = true;
    const jump = document.createElement('span');
    jump.id = 'steerPromptJump';
    prompt.append(jump);
    document.body.append(prompt);
    const h = makeLoop({ avalanche: { active: false, enabled: false } });
    const keys = Controls.getControls();
    // Read through a call: the loop changes the attribute between checks.
    const promptUp = () => !prompt.hidden;
    try {
      h.loop.startLoop();
      check('the spawn frame does not show the key prompt', !promptUp());
      const origin = performance.now();
      h.loop.resetLoopState(false, origin);
      h.loop.animate(origin + 100);
      check('the first frame with progress shows the key prompt', promptUp());
      check('the jump key follows the run level', jump.hidden === false);
      h.loop.animate(origin + 200);
      check('coasting keeps the key prompt up', promptUp());
      h.loop.resetLoopState(false, origin + 300);
      check('a reset puts the key prompt away', !promptUp());
      h.loop.animate(origin + 400);
      check('a run restarted before steering shows the key prompt again', promptUp());
      keys.up = true;
      h.loop.animate(origin + 500);
      keys.up = false;
      check('speeding up alone keeps the key prompt', promptUp());
      keys.left = true;
      h.loop.animate(origin + 600);
      keys.left = false;
      check('steering puts the key prompt away and the device remembers',
        !promptUp() && localStorage.getItem('snowgliderSteerLearned') === '1');
      h.loop.resetLoopState(false, origin + 700);
      h.loop.animate(origin + 800);
      check('a later run on this device starts without the key prompt', !promptUp());
    } finally {
      Controls.resetControls();
      prompt.remove();
      localStorage.removeItem('snowgliderSteerLearned');
    }
  }

  // The ended run can still own a queued rAF when Replay is pressed. Hold it
  // through 500 ms of results, then deliver it one tick into the next run.
  {
    let now = 1000;
    const h = makeLoop();
    const lifecycle = createLifecycle(/** @type {any} */ ({
      state: h.state, player: h.player, snowman: h.snowman,
      cameraManager: { initialize() {} },
      gameOverOverlay: document.createElement('div'),
      restartButton: document.createElement('button'),
      startLoop: h.loop.startLoop, resetLoopState: h.loop.resetLoopState,
    }));
    try {
      mock.method(performance, 'now', () => now);
      mock.method(AudioModule, 'enableSound', () => {});
      mock.method(Sfx, 'unlock', () => {});
      h.loop.startLoop();
      h.state.gameActive = false;
      const queued = rafCalls;
      now += 500;
      lifecycle.restartGame();
      check('early Replay reuses the pending frame', rafCalls === queued && h.state.animationRunning);
      now += STEP_MS;
      h.loop.animate(now);
      check('recap delay neither advances nor disqualifies the new run',
        h.state.simElapsed === 1 / 60 && !h.state.timingCompromised && rafCalls === queued + 1);

      // A rAF timestamp can precede Reset even when delivered afterwards.
      now += 500;
      lifecycle.resetSnowman();
      h.loop.animate(now - 100);
      check('stale timestamp cannot advance the new run', h.state.simElapsed === 0);
      now += STEP_MS;
      h.loop.animate(now);
      check('stale timestamp cannot rewind the frame clock', h.state.simElapsed === 1 / 60);
      lifecycle.resetSnowman();
      now += 500;
      h.loop.animate(now);
      check('a real 500 ms stall after Reset still disqualifies the run', h.state.timingCompromised);
    } finally {
      mock.restoreAll();
    }
  }

  // The warning is one compact strip and nothing tints the screen: the red edge
  // vignette is gone (over snow it read as a pink colour fault, and it sat above the
  // HUD), so the module must not export or build one.
  {
    const effects = await import('../src/effects.ts');
    check('warning strip: far copy', effects.avalancheWarningLabel(40, 15) === '⚠ AVALANCHE');
    check('warning strip: close copy', effects.avalancheWarningLabel(14.9, 15) === '⚠ RIGHT BEHIND YOU');
    check('warning strip: an unknown distance reads as far',
      effects.avalancheWarningLabel(Infinity, 15) === '⚠ AVALANCHE'
      && effects.avalancheWarningLabel(NaN, 15) === '⚠ AVALANCHE');
    check('no screen tint helper is left behind', !('vignetteOpacityForDanger' in effects));
  }

  // The slab breaks. The fixed step owns
  // the trigger; the render frame voices the crack once and offers the Auto camera
  // one glance back — never under automation unless a test opts in, and the camera
  // is told when the player is holding a manoeuvre.
  {
    const { Controls } = await import('../src/controls.ts');
    const savedRelease = Sfx.avalancheRelease;
    const savedTestMode = window.isTestMode;
    const keys = Controls.getControls();
    /** @param {boolean} optIn */
    function releaseCase(optIn) {
      let triggers = 0, cracks = 0, armed = 0;
      /** @type {any[]} */
      const contexts = [];
      /** @type {any[]} */
      const cosmetics = [];
      const cameraPosition = { x: 3, y: 40, z: 9 };
      window.testHooks.avalancheGlanceEnabled = optIn ? true : undefined;
      Sfx.avalancheRelease = () => { cracks++; };
      const h = makeLoop({
        state: { avalancheTriggered: false, lastAvalancheZ: 200 },
        avalanche: {
          enabled: true, active: false, triggerDistance: 50,
          trigger() { triggers++; this.active = true; },
          updateCosmetics(_dt, viewer, subject) { cosmetics.push({ viewer, subject }); },
          getFrontZ: () => Infinity, reaches: () => false,
          getClosestDistance: () => 25,
        },
        camera: { position: cameraPosition, quaternion: new Quaternion(), fov: 75, updateProjectionMatrix() {} },
        cameraManager: {
          update(_p, _r, _v, _terrain, context) { contexts.push(context); },
          handleResize() {},
          armAvalancheGlance() { armed++; },
        },
      });
      h.loop.startLoop();
      const t0 = performance.now();
      stepFrames(h, 3, t0);
      return { h, t0, triggers, cracks, armed, contexts, cosmetics, cameraPosition,
        counts: () => ({ triggers, cracks, armed }) };
    }
    try {
      window.isTestMode = true;
      const quiet = releaseCase(false);
      check('the slab breaks once and is voiced once', quiet.counts().triggers === 1 && quiet.counts().cracks === 1);
      check('under automation the camera is not asked to glance', quiet.counts().armed === 0);
      check('powder cosmetics receive the camera seat and the rider',
        quiet.cosmetics.length > 0 && quiet.cosmetics.every(c => c.viewer === quiet.cameraPosition && c.subject === quiet.h.snowman.position));
      stepFrames(quiet.h, 20, quiet.t0 + 3 * STEP_MS);
      check('later frames of the same slide do not crack again', quiet.counts().cracks === 1 && quiet.counts().triggers === 1);

      const opted = releaseCase(true);
      check('a test that opts in gets exactly one glance offer', opted.counts().armed === 1 && opted.counts().cracks === 1);
      stepFrames(opted.h, 20, opted.t0 + 3 * STEP_MS);
      check('the glance is offered on the release edge only', opted.counts().armed === 1);

      window.isTestMode = false;
      const player = releaseCase(false);
      check('a real player (no automation) is offered the glance', player.counts().armed === 1);

      // The camera learns about steering / brake / jump, but not a tuck.
      const last = () => player.contexts.at(-1);
      check('coasting reports no manoeuvre', last().steerInput === false);
      let frame = 30;
      const tick = () => { player.h.loop.animate(player.t0 + (++frame) * STEP_MS); };
      keys.up = true; tick();
      check('a tuck does not count as a manoeuvre', last().steerInput === false);
      keys.up = false; keys.left = true; tick();
      check('steering reaches the camera as a manoeuvre', last().steerInput === true);
      keys.left = false; tick();
      check('releasing the key clears it', last().steerInput === false);
      keys.down = true; tick();
      check('braking counts as a manoeuvre', last().steerInput === true);
      keys.down = false; keys.jump = true; tick();
      check('so does jump', last().steerInput === true);
      keys.jump = false;
      keys.right = true; tick();
      player.h.loop.resetLoopState(false, player.t0 + (++frame) * STEP_MS);
      keys.right = false; tick();
      check('a run reset clears the held-manoeuvre flag', last().steerInput === false);

    } catch (error) {
      check('release edge cases ran without throwing: ' + (error instanceof Error ? error.message : error), false);
    } finally {
      Sfx.avalancheRelease = savedRelease;
      window.isTestMode = savedTestMode;
      delete window.testHooks.avalancheGlanceEnabled;
      Controls.resetControls();
    }
  }

  // A landing on the first of several physics ticks must reach the same
  // render once. The timer, normal impact speed and sound gain have different
  // units. Repainting before the next tick must not re-trigger absorption.
  {
    const h = makeLoop({ state: { avalancheTriggered: false } });
    const saved = { flex: Flex.update, sound: Sfx.land, toast: CourseModule.flashAir };
    const hits = [], sounds = [], times = [];
    try {
      Flex.update = (_rider, _dt, motion) => { if (motion.justLanded) hits.push(motion.landingForce); };
      Sfx.land = impact => { sounds.push(impact); };
      CourseModule.flashAir = (_quality, seconds) => { times.push(seconds); };
      h.loop.resetLoopState(false, 0);
      h.player.pos.y += 0.02;
      h.player.isInAir = true;
      h.player.airTime = 1.25;
      h.player.verticalVelocity = -16;
      h.player.velocity.x = 0;
      h.player.velocity.z = -5;
      h.snowman.userData.playerJump = true;
      h.loop.animate(51);
      h.loop.animate(54);
      check('substep touchdown drives one normal-speed impulse', hits.length === 1 && hits[0] > 5);
      check('air toast reports actual flight time', times.length === 1 && times[0] > 1.25 && times[0] < 1.27);
      check('audio receives one scaled impact', sounds.length === 1 && sounds[0] === hits[0] / 12);
    } finally {
      Flex.update = saved.flex;
      Sfx.land = saved.sound;
      CourseModule.flashAir = saved.toast;
    }
  }

  // Multiple paints between physics ticks must not leave the visible grooves
  // on the leading physics pose or feed a rendered pose back into simulation.
  {
    let grooveZ = NaN;
    let renderedZ = NaN;
    const h = makeLoop({
      state: { snowTrails: { update(_dt, rider) { grooveZ = rider.position.z; } } },
      renderer: { render() { renderedZ = h.snowman.position.z; }, setSize() {} },
    });
    h.loop.resetLoopState(false, 0);
    h.loop.animate(25);
    const firstZ = grooveZ;
    const physicsZ = h.player.pos.z;
    check('tracks and image share the interpolated position', grooveZ === renderedZ && renderedZ > physicsZ);
    h.loop.animate(30);
    check('a render between steps advances the groove smoothly', grooveZ === renderedZ && grooveZ < firstZ);
    check('render interpolation never moves the authoritative skier',
      h.snowman.position.z === physicsZ && h.player.pos.z === physicsZ);
  }

  // A single slow frame can advance several collision checks before display
  // interpolation. Every check must receive the height at that tick's new X/Z.
  {
    let checks = 0, maxGap = 0;
    const h = makeLoop({ avalanche: {
      checkBurial(pos) {
        checks++;
        maxGap = Math.max(maxGap, Math.abs(pos.y - Snow.getTerrainHeight(pos.x, pos.z)));
        return false;
      },
    } });
    h.loop.resetLoopState(false, 0);
    h.loop.animate(105);
    check('avalanche contact uses current ground height on each catch-up tick',
      checks === 6 && h.player.pos.z < -16 && maxGap < 1e-9);
  }

  {
    score = 0;
    flashes = 0;
    const h = makeLoop({ avalanche: { checkBurial: () => true } });
    h.loop.startLoop();
    const t0 = performance.now();
    // Genuinely airborne through the kernel step this substep runs: high above
    // the terrain on a deliberate jump, so stepPhysics keeps isInAir true.
    h.player.pos.y += 40;
    h.player.verticalVelocity = 5;
    h.player.isInAir = true;
    h.snowman.userData.playerJump = true;

    stepFrames(h, 1, t0);
    check('deliberate airborne overlap does not end the run', h.gameOverReasons.length === 0);
    check('first dodge banks the JP-3 air-score bonus', score === 250);
    check('first dodge flashes the dodge toast', flashes === 1);
    check('first dodge marks the slide as awarded', h.state.dodgeAwarded === true);
    const vAfterX = h.player.velocity.x;
    const vAfterZ = h.player.velocity.z;
    check('first dodge applies the escape impulse (velocity boosted ~10%)',
      vAfterX > 10 && vAfterZ < -20);

    stepFrames(h, 1, t0 + STEP_MS);
    check('continued overlap after the award does not pay again', score === 250 && flashes === 1);
    check('continued overlap after the award marks no second boost',
      h.state.dodgeAwarded === true && h.gameOverReasons.length === 0);
  }

  {
    const h = makeLoop({ avalanche: { checkBurial: () => true } });
    h.loop.startLoop();
    const t0 = performance.now();
    h.player.isInAir = false;
    h.snowman.userData.playerJump = true;

    stepFrames(h, 1, t0);
    check('grounded overlap still buries the player',
      h.gameOverReasons[0] === 'Buried by avalanche!');
  }

  {
    const h = makeLoop({
      avalanche: {
        checkBurial: () => false,
        hasPassed: () => true,
      },
      state: { dodgeAwarded: true, lastAvalancheZ: -80 }
    });
    h.loop.startLoop();
    const t0 = performance.now();

    stepFrames(h, 1, t0);
    check('passed avalanche resets the system', h.getResetCalls() === 1);
    check('passed avalanche clears the active trigger flag', h.state.avalancheTriggered === false);
    check('passed avalanche re-arms the once-per-slide dodge award', h.state.dodgeAwarded === false);
    check('passed avalanche records the new trigger origin', h.state.lastAvalancheZ === h.player.pos.z);
  }

  console.log('--- Exactly one terminal event per run (#403 review) ---');

  {
    // A realistic showGameOver ends the run (gameActive=false) like the real
    // overlay does. Across a 500 ms STALL frame (8 substeps at the ceiling) with
    // burial true every substep, the outcome must fire exactly ONCE: the first
    // burying substep ends the run, the gameActive guard stops the outcome block,
    // and the substep while-loop's own gameActive condition stops later substeps.
    const h = makeLoop({ avalanche: { checkBurial: () => true } });
    const realPush = h.gameOverReasons.push.bind(h.gameOverReasons);
    /** @type {any} */ (h.gameOverReasons).push = (r) => { h.state.gameActive = false; return realPush(r); };
    h.loop.startLoop();
    const t0 = performance.now();
    h.player.isInAir = false;
    h.loop.animate(t0 + 500);
    check('a stall frame resolves burial per substep but fires exactly one terminal event',
      h.gameOverReasons.length === 1 && h.gameOverReasons[0] === 'Buried by avalanche!');
  }

  {
    // Burial in the same substep as hasPassed(): burial resolves FIRST (a boulder
    // overlapping the player is tested before the slide can deactivate) and, with
    // the run over, the passed/reset/re-arm transition never runs.
    const h = makeLoop({ avalanche: { checkBurial: () => true, hasPassed: () => true } });
    const realPush2 = h.gameOverReasons.push.bind(h.gameOverReasons);
    /** @type {any} */ (h.gameOverReasons).push = (r) => { h.state.gameActive = false; return realPush2(r); };
    h.loop.startLoop();
    const t0 = performance.now();
    h.player.isInAir = false;
    stepFrames(h, 1, t0);
    check('burial beats hasPassed in the same substep (no reset after the terminal event)',
      h.gameOverReasons[0] === 'Buried by avalanche!' && h.getResetCalls() === 0 && h.state.avalancheTriggered === true);
  }

  {
    // A run that already ended (finish/crash earlier in the same frame) never
    // resolves an avalanche outcome at all — the second terminal event is
    // structurally impossible, not merely unlikely.
    const h = makeLoop({ avalanche: { checkBurial: () => true } });
    h.loop.startLoop();
    const t0 = performance.now();
    h.state.gameActive = false;
    h.loop.animate(t0 + STEP_MS);
    check('no avalanche outcome resolves once the run is over', h.gameOverReasons.length === 0);
  }

  console.log('--- A finish ends the run on a fixed step; the arrival after it is render-only ---');
  {
    // The real loop crosses the line with the real snowman, then the finish
    // arrival (src/game/finish-arrival.ts) plays on what the loop left behind.
    const THREE = await import('three');
    const { createSnowman } = await import('../src/snowman/model.ts');
    const { createFinishArrival } = await import('../src/game/finish-arrival.ts');
    const { ARRIVAL_END_AT } = await import('../src/game/arrival-timeline.ts');
    const { FINISH_Z } = await import('../src/snowman/collision.ts');
    /** @type {any} */ (globalThis).cancelAnimationFrame ??= () => {};
    const scene = new THREE.Scene();
    const canvasProto = /** @type {any} */ (env.window).HTMLCanvasElement.prototype;
    const realGetContext = canvasProto.getContext;
    canvasProto.getContext = () => null; // the model's optional canvas textures
    const model = createSnowman(scene);
    canvasProto.getContext = realGetContext;
    /** Every transform under the rider, to compare one start pose with another. */
    const transforms = () => {
      /** @type {number[]} */
      const out = [];
      model.traverse((/** @type {any} */ node) => {
        out.push(...node.position.toArray(), node.rotation.x, node.rotation.y, node.rotation.z, ...node.scale.toArray());
      });
      return out;
    };
    const view = new THREE.PerspectiveCamera(75, 16 / 9, 0.1, 2000);
    let drawn = 0;
    /** @type {any} */
    let arrival = null;
    let started = 0;
    const h = makeLoop({
      snowman: model,
      state: { avalancheTriggered: false },
      avalanche: { active: false },
      showGameOver: (/** @type {string} */ _reason, /** @type {any} */ state) => {
        // What the result overlay does: end the run, then ask for the arrival.
        state.gameActive = false;
        started++;
        arrival.start({ best: true, reducedMotion: false });
      },
    });
    arrival = createFinishArrival({
      scene, camera: view, renderer: /** @type {any} */ ({ render() { drawn++; } }), snowman: model,
      velocity: h.player.velocity, state: h.state, snowSplash: null, treePositions: [], rockPositions: [],
      getTerrainHeight: Snow.getTerrainHeight, advanceWeather() {}, isHeadView: () => false, archX: () => 0,
    });
    const lifecycle = createLifecycle(/** @type {any} */ ({
      state: h.state, player: h.player, snowman: model,
      cameraManager: { initialize() {} },
      gameOverOverlay: document.createElement('div'),
      restartButton: document.createElement('button'),
      startLoop: h.loop.startLoop,
      // The coordinator's wiring: a new run stops the arrival before it resets the loop.
      resetLoopState: () => { arrival.reset(); h.loop.resetLoopState(); },
    }));
    lifecycle.resetSnowman();
    const startPose = transforms();
    h.state.gameActive = true;
    h.player.pos.x = 0;
    h.player.pos.z = FINISH_Z + 1.2;
    h.player.pos.y = Snow.getTerrainHeight(0, h.player.pos.z);
    h.player.velocity.x = 0;
    h.player.velocity.z = -6;
    h.loop.startLoop();
    const t0 = performance.now();
    let frames = 0;
    while (h.state.gameActive && frames < 120) h.loop.animate(t0 + ++frames * STEP_MS);
    const steps = h.state.simElapsed * 60;
    check('crossing the line ends the run once, on a whole fixed step',
      h.gameOverReasons.length === 1 && /end of the slope/.test(h.gameOverReasons[0]) && started === 1
      && h.player.pos.z < FINISH_Z && Math.abs(steps - Math.round(steps)) < 1e-6 && Math.round(steps) === frames);
    check('the arrival starts from the pose that step left: the rider at his last physics position',
      arrival.active && model.position.x === h.player.pos.x && model.position.z === h.player.pos.z);
    const record = () => JSON.stringify([h.player.pos, h.player.velocity, h.state.simElapsed, h.state.startTime,
      h.state.timingCompromised === true, h.gameOverReasons]);
    const atLine = record();
    // The stopped loop may still be handed frames. The arrival draws its own.
    for (let i = 1; i <= 150; i++) {
      h.loop.animate(t0 + (frames + i) * STEP_MS);
      arrival.update(1 / 60);
    }
    check('through the stop he moves on screen while the run, its clock and its result stay as recorded',
      record() === atLine && model.position.z < h.player.pos.z - 2.5 && drawn >= 150 && arrival.active);
    // Restart in the middle of the celebration.
    const before = drawn;
    lifecycle.resetSnowman();
    check('a restart mid-arrival stops it and puts the rider back on the start',
      !arrival.active && model.position.x === h.player.pos.x && model.position.z === h.player.pos.z
      && h.player.pos.z > FINISH_Z + 100);
    const restarted = transforms();
    const stale = startPose.findIndex((value, i) => Math.abs(value - restarted[i]) > 1e-9);
    check('and every part he moved (skis, body, arms, hat, face) is back in its start pose',
      restarted.length === startPose.length && stale === -1);
    h.state.gameActive = true;
    check('the stopped arrival never poses or draws over the new run',
      arrival.update(1 / 60) === false && drawn === before && model.position.z === h.player.pos.z);
    // A second finish plays again from a clean start, to its own end.
    h.player.pos.z = FINISH_Z + 0.4;
    h.player.pos.y = Snow.getTerrainHeight(0, h.player.pos.z);
    h.player.velocity.z = -6;
    h.loop.startLoop();
    const t1 = performance.now();
    for (let f = 1; h.state.gameActive && f < 120; f++) h.loop.animate(t1 + f * STEP_MS);
    for (let i = 0; i < Math.ceil(ARRIVAL_END_AT * 60) + 2; i++) arrival.update(1 / 60);
    check('the next finish plays its own arrival to the end', started === 2 && !arrival.active && h.gameOverReasons.length === 2);
    arrival.reset();
  }

  console.log('--- Wind observers share the fresh field and current camera ---');
  {
    const saved = {
      update: Wind.update, flex: Flex.update, snow: Snow.updateSnowflakes,
      skiing: Sfx.updateSkiing, howl: Sfx.updateWindHowl, forest: Sfx.updateForest,
    };
    /** @type {string[]} */
    const operations = [];
    /** @type {import('../src/wind.js').WindSample[]} */
    const samples = [];
    /** @type {number[]} */
    const cameraRights = [];
    /** @type {number[]} */
    const pans = [];
    const camera = { position: { x: 0, y: 0, z: 0 }, quaternion: new Quaternion(), fov: 75, updateProjectionMatrix() {} };
    let reverseView = true;
    try {
      Wind.configure({ ...DEFAULT_WIND_CONFIG, prevailingAngle: 0, dirWander: 0 });
      Wind.update = dt => { saved.update(dt); operations.push('wind'); };
      Flex.update = () => { operations.push('scarf'); samples.push(Wind.sample()); };
      Snow.updateSnowflakes = () => { operations.push('snow'); samples.push(Wind.sample()); };
      Sfx.updateSkiing = (_speed, _technique, _air, _strength, motion) => {
        operations.push('audio'); samples.push(Wind.sample()); cameraRights.push(motion?.cameraRightX ?? NaN);
      };
      Sfx.updateWindHowl = (_strength, _gust, pan) => { pans.push(pan ?? 0); };
      Sfx.updateForest = () => {};
      const h = makeLoop({
        camera,
        cameraManager: {
          update() {
            operations.push('camera');
            camera.quaternion.set(0, reverseView ? 1 : 0, 0, reverseView ? 0 : 1);
          },
          handleResize() {},
        },
      });
      h.loop.resetLoopState();
      const initial = Wind.sample();
      h.loop.advanceWeather(0.1);
      const flyoverGust = Wind.sample();
      check('flyover advances wind and snow without skiing or sound',
        operations.join(',') === 'wind,snow' && h.state.simElapsed === 0 && flyoverGust.gust !== initial.gust);
      h.loop.resetLoopState(true, 0);
      check('handoff preserves flyover weather', Wind.sample().gust === flyoverGust.gust);
      operations.length = samples.length = 0;
      h.loop.animate(17);
      check('wind advances before scarf and snowfall read the frame',
        operations.indexOf('wind') < operations.indexOf('scarf') && operations.indexOf('wind') < operations.indexOf('snow'));
      check('scarf, snowfall and audio read the same freshly advanced gust',
        samples.length === 3 && samples.every(sample => sample === Wind.sample()) && samples[0] !== initial);
      check('wind stereo uses the camera orientation updated in this frame',
        operations.indexOf('camera') < operations.indexOf('audio') && cameraRights[0] < -0.99 && pans[0] > 0.44);

      const elapsed = h.state.simElapsed;
      const firstGust = Wind.sample();
      operations.length = 0;
      samples.length = 0;
      reverseView = false;
      h.loop.animate(25); // 8 ms: render again without a second fixed physics step.
      check('a no-physics-step frame still advances one coherent wind sample',
        h.state.simElapsed === elapsed && Wind.sample() !== firstGust && samples.length === 3 && samples.every(sample => sample === Wind.sample()));
      check('camera pan changes on no-physics-step frames without waiting for physics',
        cameraRights.length === 2 && cameraRights[1] > 0.99 && pans[1] < -0.44);
      h.loop.resetLoopState();
      check('run reset rewinds the wind after the rendered frames', Wind.sample().gust === initial.gust);
    } finally {
      Wind.update = saved.update;
      Flex.update = saved.flex;
      Snow.updateSnowflakes = saved.snow;
      Sfx.updateSkiing = saved.skiing;
      Sfx.updateWindHowl = saved.howl;
      Sfx.updateForest = saved.forest;
      Wind.configure(DEFAULT_WIND_CONFIG);
      Wind.reset();
    }
  }

  console.log('--- Adaptive quality transition presents a completed frame ---');

  // Terminal substeps must not re-enable the warning/audio cleared by the
  // result handler later in the same animation frame. Exercise actual finish
  // and burial paths, including a frame with several owed physics steps.
  for (const outcome of ['finish', 'burial']) {
    let renders = 0;
    let warnings = 0;
    let rumble = 0;
    let windBeds = 0;
    const savedWarning = EffectsModule.updateAvalanche;
    const savedRumble = Sfx.setAvalanche;
    const savedSkiing = Sfx.updateSkiing;
    const savedHowl = Sfx.updateWindHowl;
    const savedForest = Sfx.updateForest;
    EffectsModule.updateAvalanche = () => { warnings++; };
    Sfx.setAvalanche = () => { rumble++; };
    Sfx.updateSkiing = () => { windBeds++; };
    Sfx.updateWindHowl = () => { windBeds++; };
    Sfx.updateForest = () => { windBeds++; };
    const h = makeLoop({
      avalanche: { checkBurial: () => outcome === 'burial' },
      renderer: { render() { renders++; }, setSize() {} },
    });
    const realPush = h.gameOverReasons.push.bind(h.gameOverReasons);
    /** @type {any} */ (h.gameOverReasons).push = (reason) => {
      h.state.gameActive = false;
      return realPush(reason);
    };
    h.loop.startLoop();
    if (outcome === 'finish') h.player.pos.z = -196;
    const before = { renders, warnings, rumble, windBeds };
    const t0 = performance.now();
    h.loop.animate(t0 + 100);
    check(`${outcome} ends exactly once inside the physics frame`,
      h.gameOverReasons.length === 1 && !h.state.gameActive);
    check(`${outcome} does not revive avalanche warnings or audio`,
      warnings === before.warnings && rumble === before.rumble);
    check(`${outcome} does not revive any wind, skiing or forest bed`, windBeds === before.windBeds);
    check(`${outcome} preserves the last completed render`, renders === before.renders);
    // A queued frame still exists. Restart may happen before it runs, so do
    // not clear animationRunning early and accidentally start a second chain.
    check(`${outcome} leaves the queued frame in charge of loop ownership`, h.state.animationRunning);
    h.loop.animate(t0 + 117);
    check(`${outcome} queued frame releases loop ownership`, !h.state.animationRunning);
    EffectsModule.updateAvalanche = savedWarning;
    Sfx.setAvalanche = savedRumble;
    Sfx.updateSkiing = savedSkiing;
    Sfx.updateWindHowl = savedHowl;
    Sfx.updateForest = savedForest;
  }

  {
    let pixelRatio = 2;
    let frameHasImage = false;
    let blankFrames = 0;
    /** @type {string[]} */
    const operations = [];
    const renderer = /** @type {import('three').WebGLRenderer} */ (/** @type {unknown} */ ({
      getPixelRatio: () => pixelRatio,
      setPixelRatio(value) {
        pixelRatio = value;
        // Three.js setPixelRatio calls setSize, whose canvas width/height writes
        // clear the drawing buffer immediately, including an already drawn frame.
        frameHasImage = false;
        operations.push('resize');
      },
      setSize() {},
      render() { frameHasImage = true; operations.push('render'); },
      shadowMap: { needsUpdate: false },
      domElement: { dataset: {} },
    }));
    const sun = new DirectionalLight();
    sun.shadow.mapSize.set(2048, 2048);
    const renderQuality = createRenderQuality(renderer, sun, 'auto', 2);
    const h = makeLoop({ renderer, directionalLight: sun, renderQuality });
    h.loop.startLoop();
    const t0 = performance.now();
    // Real 30 FPS frame samples exhaust startup grace and cross two sustained
    // overload windows, causing exactly one high -> balanced resource change.
    for (let frame = 1; frame <= 225; frame++) {
      h.loop.animate(t0 + frame * (1000 / 30));
      if (!frameHasImage) blankFrames++;
    }
    const resizeIndex = operations.indexOf('resize');
    check('the live loop triggers a real high-to-balanced quality transition',
      pixelRatio === 1.5 && operations.filter(op => op === 'resize').length === 1);
    check('the quality resize is followed by drawing in the same frame',
      resizeIndex >= 0 && operations[resizeIndex + 1] === 'render' && blankFrames === 0);
  }

  CourseModule.addAirScore = realAddAirScore;
  CourseModule.flashDodge = realFlashDodge;
  env.teardown();

  console.log(`\nMAIN LOOP AVALANCHE TEST TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
