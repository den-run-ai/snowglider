// snowglider.ts - Orchestrator: scene/render/game loop wiring for SnowGlider.
//
// Phase 3.9 (issue #84): the orchestrator is the LAST module renamed `.js` -> `.ts`,
// after every leaf module was stable. The `@ts-check` pragma is gone (implied for a
// real `.ts` file). The module state and browser-test accessors are typed; the
// accessor setters must declare their inputs because PropertyDescriptor's default
// setter parameter is untyped. It still loads via the
// deferred dynamic import below (Vite resolves `./snowglider.js` -> `snowglider.ts`;
// the build emits a `dist/src/snowglider.js` chunk), and the puppeteer start-menu
// regression now matches the delayed `/src/snowglider.{js,ts}` request.
//
// --- Imports (Phase 2.9, issue #84) ---
// snowglider.js is the orchestrator and the LAST game module converted off the
// classic global-namespace model. three.js and every converted game module now
// come from real ES-module imports instead of the CDN global / window.* bridges.
//
// Boot imports this module after the menu paints. The menu and scene share
// audio state and one ES module graph. Sign-in runs independently.
//
// Still read as globals (not yet ES modules): AuthModule/ScoresModule/
// firebaseModules (published onto window by the Firebase bootstrap). Those stay
// window.* reads until their own conversion.
import * as THREE from 'three';
import { Controls } from './controls.js';
import { Snow } from './snow.js';
import { Trees } from './trees.js';
import { Snowman } from './snowman.js';
import { rockCollisionRadius, ROCK_COLLISION_MIN_SIZE } from './mountains.js';
import { AudioModule } from './audio.js';
import { Sfx } from './sfx.js';
import { Diag } from './diagnostics.js';
import { flushRunTelemetry, logPageStep, logSceneRebuildFailure, markRunStep, requestRunHandoff, type RunHandoff } from './run-telemetry.js';
import { noop } from './noop.js';
import { CourseModule } from './course.js';
import { getActiveDescent } from './descent.js';
import { LONG_RUN_START_NOTE, LONG_RUN_START_NOTE_COMPACT, longRunNoteWanted } from './ui/long-run-offer.js';
import { EffectsModule } from './effects.js';
import { Sky } from './sky.js';
import { Physics } from './player-state.js';
import { resolveActiveDifficulty, storeDifficulty, runTierNeedsRebuild, type Difficulty } from './difficulty.js';
import { focusGameCanvas } from './ui/accessibility.js';
import { getDailySelection } from './daily-session.js';
import { isRunTransition, readRunLaunch, runLaunchUrl } from './game/run-transition.js';
import { IntroModule, buildNewYearKeyframes, prefersReducedMotion, type IntroHandle } from './intro.js';
import { initializeGameStats, initializeControlsToggle, updateTimerDisplay } from './ui/hud.js';
import { readStoredBestTime, createShowGameOver } from './ui/result-overlay.js';
import { createCrashClip } from './ui/crash-clip.js';
import { buildOutfitNotice } from './ui/outfit-picker.js';
import { createCrashCamera } from './game/crash-camera.js';
import { createFinishArrival } from './game/finish-arrival.js';
import { activeLaneX } from './course-line.js';
import { FINISH_Z } from './snowman/collision.js';
import { setPanelCollapsed, isCompactPanelViewport } from './ui/collapsible-panel.js';
import type { RenderQualityName } from './game/render-quality.js';
import { setupScene } from './game/scene-setup.js';
import { createMainLoop, FIXED_DT, MAX_SUBSTEPS } from './game/main-loop.js';
import { createRunClockGuard } from './game/run-clock.js';
import { createLifecycle } from './game/lifecycle.js';
import { disposeGame } from './game/teardown.js';
import { watchContextLoss } from './game/context-loss.js';
import { showFatalErrorOverlay, resetFatalErrorOverlay } from './ui/fatal-error-overlay.js';
import { setStartupStatus, startupFailureCause } from './boot/startup-status.js';
import { scheduleShaderWarmup, warmupStartupScene } from './boot/startup-warmup.js';

// Only the mounted instance owns game listeners, the renderer and the loop.
// Drop the preparation closure too when releasing its scene.
let prepareCurrentScene: (() => Promise<void>) | null = null;
export function prepareGameForStart(): Promise<void> {
  if (!prepareCurrentScene) throw new Error('No mountain available.');
  return prepareCurrentScene();
}

mountGame();
if (import.meta.hot) {
  import.meta.hot.dispose(() => window.disposeGame?.());
}

// A level or course change can fail during construction or async preparation.
// Context loss has its own handler and disposes the scene before the catch.
function showSceneRebuildFailure(tier: Difficulty, error: unknown): void {
  const cause = startupFailureCause({ stage: 'error', error });
  if (cause) logSceneRebuildFailure(tier, cause);
  setStartupStatus('error', error);
  showFatalErrorOverlay(error);
}

/** A new level needs fresh geometry. Keep the document, audio and the user's
 * original activation while replacing the entire disposable scene. */
function mountGame(run?: Difficulty | 'meadow', handoff: RunHandoff | null = null, previousAutoTier?: RenderQualityName): void {
  const requestedTier = run === 'meadow' ? 'bunny' : run;
  // One AbortController owns every game-lifetime DOM listener — the keyboard/touch/resize
  // handlers in Controls, plus those wired below and inside scene-setup/lifecycle (the §4
  // listener-hygiene fix). Threading its `signal` into each addEventListener collapses the
  // old "62 adds vs 2 removes" asymmetry to a single `abort()` in disposeGame — so unmount /
  // dev-HMR doesn't leave duplicate handlers firing on stale state. Created before
  // Controls.setupControls so its listeners join the same teardown.
  const listenerAbort = new AbortController();
  window.addEventListener('snowglider:auth-changed', flushRunTelemetry, { signal: listenerAbort.signal });

  // The controls layer excludes UI gestures and reports only pad ownership.
  Controls.setupControls(listenerAbort.signal, steering => {
    if (!state.gameActive || document.hidden) return;
    markRunStep(state, 'run_touch', state.simElapsed);
    if (steering) markRunStep(state, 'run_touch_steer', state.simElapsed);
  });

  // --- Build the scene, objects, and subsystems (see game/scene-setup.ts) ---
  // The orchestrator owns the run loop + the window.* publish; scene-setup owns the
  // one-shot construction. Keep the whole context object (for disposeGame) and also
  // destructure the handles the loop/lifecycle/proxies use.
  setStartupStatus('building');
  let sceneContext: ReturnType<typeof setupScene>;
  try {
    sceneContext = setupScene(run, previousAutoTier);
  } catch (error) {
    // Renderer creation can fail before a scene exists to dispose. Do not leave
    // the controls of that failed module attached to the still-usable menu.
    listenerAbort.abort();
    Controls.resetControls();
    throw error;
  }
  const {
    scene,
    renderer,
    camera,
    cameraManager,
    directionalLight,
    renderQuality,
    gameOverOverlay,
    gameOverDetail,
    restartButton,
    terrain,
    rockPositions,
    treePositions,
    snowman,
    snowSplash,
    state,
  } = sceneContext;

  if (run === 'meadow') {
    document.body.classList.add('practice-meadow');
    const technique = document.createElement('span');
    technique.id = 'practiceTechnique';
    technique.textContent = 'Glide';
    document.getElementById('gameStatsHeader')?.prepend(technique);
    document.getElementById('leaveMeadow')?.addEventListener('click', () => location.reload(),
      { signal: listenerAbort.signal });
  }

  // --- Snowman Position & Reset ---
  // The per-frame player physics state lives in one typed PlayerState object
  // (src/player-state.ts) instead of ~11 aliased module-scoped lets. `pos`/`velocity`
  // are objects mutated in place and handed by reference to course/camera/snow/
  // snowman, so keep by-identity aliases for those existing call sites; the
  // reassigned scalars are accessed through `player.*` (and so is the window proxy)
  // so writes are visible at a single source of truth.
  const player = Physics.createPlayerState(Snow.getTerrainHeight);
  const pos = player.pos;
  const velocity = player.velocity;

  // Read the prepared tier's best, including on a remount.
  // Score-time validation + best-time persistence live in ui/result-overlay.ts.
  state.bestTime = readStoredBestTime(state.difficulty);

  // Initialize the stats display when DOM is loaded
  document.addEventListener('DOMContentLoaded', function() {
    console.log("DOM content loaded, initializing game stats");
    initializeGameStats(listenerAbort.signal);
  }, { signal: listenerAbort.signal });

  // Add best time to game over overlay
  const bestTimeDisplay = document.createElement('p');
  bestTimeDisplay.id = 'bestTimeDisplay';
  bestTimeDisplay.textContent = state.bestTime !== Infinity ? `Best Time: ${state.bestTime.toFixed(2)}s` : 'No best time yet';
  bestTimeDisplay.style.color = 'white';
  bestTimeDisplay.style.fontFamily = 'Arial, sans-serif';
  bestTimeDisplay.style.fontSize = '20px';
  bestTimeDisplay.style.marginBottom = '20px';
  gameOverOverlay.insertBefore(bestTimeDisplay, restartButton);

  // --- Finish-screen difficulty picker ---
  // The result screen keeps this picker and its leaderboard level buttons in sync.
  // Both select the NEXT run; Restart rebuilds the scene when its tier changes.
  const finishDifficultyPicker = document.createElement('div');
  finishDifficultyPicker.id = 'finishDifficultyPicker';
  finishDifficultyPicker.setAttribute('role', 'radiogroup');
  finishDifficultyPicker.setAttribute('aria-label', 'Difficulty for your next run');
  gameOverOverlay.insertBefore(finishDifficultyPicker, restartButton);

  // --- Initial Camera Setup ---
  // Initialize camera with the snowman's position and rotation
  cameraManager.initialize(
    new THREE.Vector3(pos.x, pos.y, pos.z),
    new THREE.Euler(0, Math.PI, 0) // Snowman starts facing down the mountain (π radians)
  );

  // Crash-shatter wipeout (#53): fire the snowman break-up on a crash. Built here where
  // scene/renderer/camera/snowman/velocity are in scope. Gated OFF under ?test= by
  // default (so the existing browser/e2e suites that crash a lot are unaffected), but
  // re-enabled by the explicit `window.testHooks.debrisEnabled` opt-in for the dedicated
  // debris test. The shatter starts its own settle loop and repaints via the render
  // callback, because the main animation loop has stopped (state.gameActive=false).
  function triggerCrashShatter(_reason: string, shareUrl: string) {
    const debris = state.debris;
    if (!debris) return;
    // Off in automated environments by default: ?test= browser suites (window.isTestMode)
    // AND Playwright e2e (navigator.webdriver, which loads the game without ?test=). The
    // dedicated debris browser test re-enables it via the explicit window.testHooks.debrisEnabled
    // opt-in. Real players always get the wipeout.
    const automated = window.isTestMode || (typeof navigator !== 'undefined' && !!navigator.webdriver);
    const allowDebris = !automated || !!(window.testHooks && window.testHooks.debrisEnabled);
    if (!allowDebris) return;
    const reduced = prefersReducedMotion();
    // Reduced motion uses the same cutaway, rendered just once.
    const shot = createCrashCamera(camera, snowman.position, velocity, cameraManager.mode === 'firstPerson');
    let impactCamera = shot(0);
    let clip: ReturnType<typeof createCrashClip> = undefined;
    const preview = debris.shatter(scene, snowman, velocity, {
      reducedMotion: reduced,
      render: seconds => {
        impactCamera = shot(seconds);
        renderer.render(scene, impactCamera);
        clip?.frame(!debris.active);
        if (!debris.active) clip = undefined; // resizes repaint only the still
      },
    });
    // A later PNG capture must not redraw from the live first-person camera.
    const getCapture = () => ({ renderer, scene, camera: impactCamera });
    if (!preview) return { getCapture };
    // The recap waits for rendered motion regardless of codec availability.
    clip = createCrashClip(renderer.domElement, shareUrl);
    return { preview, getCapture, ...(clip ? { clip } : {}) };
  }

  // Finish arrival: the hockey stop, the camera on his face, the time at the arch and
  // (on a personal best) the valley cabins lighting up, played before a compact recap.
  // It starts from the finish result after the time, records and save are settled, runs
  // its own frame loop like the shatter above and writes render state only. Off under
  // automation, like the shatter, unless a test sets `window.testHooks.arrivalEnabled`.
  const arrival = createFinishArrival({
    scene, camera, renderer, snowman, velocity, state, snowSplash, treePositions, rockPositions,
    getTerrainHeight: Snow.getTerrainHeight,
    advanceWeather: dt => advanceWeather(dt),
    isHeadView: () => cameraManager.mode === 'firstPerson',
    archX: () => activeLaneX(FINISH_Z),
  });
  function triggerFinishArrival(result: { time: number; best: boolean }) {
    const automated = window.isTestMode || (typeof navigator !== 'undefined' && !!navigator.webdriver);
    if (automated && !window.testHooks?.arrivalEnabled) return;
    // The clock and outcome are settled. Clear the stopped slide before the
    // arrival camera turns uphill, without simulating beyond the finish.
    if (state.avalanche?.active) {
      state.avalanche.reset();
      state.avalancheTriggered = false;
    }
    const run = arrival.start({ best: result.best, reducedMotion: prefersReducedMotion() });
    // Closing the result (restart, level change, teardown) stops the animation.
    return { ...run, dispose: () => arrival.reset() };
  }

  // Game-over / finish handling lives in ui/result-overlay.ts; the coordinator injects
  // the run state and the overlay DOM nodes it still owns. Bound as a `const` here so
  // it exists before the eager Snowman.addTestHooks(...) / window.showGameOver wiring
  // below uses it.
  const showGameOver = createShowGameOver({
    state,
    gameOverOverlay,
    gameOverDetail,
    restartButton,
    bestTimeDisplay,
    onCrash: triggerCrashShatter,
    onFinish: triggerFinishArrival,
    // Route the finish score/best-time/leaderboard to the run's tier.
    getDifficulty: () => state.difficulty,
    getRunZ: () => pos.z,
    onPlayDaily: (url, tier) => {
      replaceScene(tier, url, requestRunHandoff(state, 'replay'));
    },
    // "Ski on to the lake" after a finish, and "Back to the classic run" after a
    // long run: the same in-place scene swap as the Daily card's.
    onSwitchCourse: (url, tier) => {
      replaceScene(tier, url, requestRunHandoff(state, 'course_switch'));
    },
    // "Practice on the open meadow" after a crash: the same swap, to the meadow.
    onPracticeMeadow: () => {
      replaceScene('meadow', undefined, requestRunHandoff(state, 'course_switch'));
    },
    // Keep the finish-screen tier picker directly above RESTART and reflecting the tier
    // just played, each time the overlay is shown.
    finishDifficultyPicker,
    // "New: Bobble hat" when the run earned an outfit piece (cosmetic, src/wardrobe.ts).
    buildRunNotice: buildOutfitNotice,
    onReplayDifficultyChange: (tier) => {
      state.difficulty = tier;
      storeDifficulty(tier);
      state.bestTime = readStoredBestTime(tier);
    },
  });

  // --- Run-clock guard (see game/run-clock.ts) ---
  // Freezes the wall-clock run timer AND the physics stepper together while the tab is
  // hidden (phone lock, tab switch), so an interruption is a clean pause instead of an
  // inflated run time + teleported ghost. Gated OFF under automation — the ?test=
  // browser suites and Playwright/Puppeteer runs must keep their loop byte-identical,
  // and a headless page's visibility flips must never pause a live test run — mirroring
  // the debris/intro/sfx convention. Real players always get the guard.
  const automatedRun = Boolean(window.isTestMode) ||
    (typeof navigator !== 'undefined' && navigator.webdriver === true);
  const runClockGuard = automatedRun
    ? undefined
    : createRunClockGuard(state, { signal: listenerAbort.signal });

  // Mobile browsers may freeze or discard the page with no unload. Observe
  // the interruption, never turn it into a failure or stop a resumed attempt.
  const onHide = () => {
    // A fatal loop failure has no recap. Only the result dialog can be
    // interrupted between its outcome and the visible controls.
    if (document.body.classList.contains('result-active')) {
      markRunStep(state, 'result_hidden', state.simElapsed);
    } else {
      markRunStep(state, 'run_hidden', state.simElapsed);
    }
  };
  const onResume = () => {
    if (!document.hidden) markRunStep(state, 'run_resumed', state.simElapsed);
  };
  const visibilityOptions = { signal: listenerAbort.signal };
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) onHide();
    else onResume();
  }, visibilityOptions);
  window.addEventListener('pagehide', onHide, visibilityOptions);
  window.addEventListener('pageshow', onResume, visibilityOptions);

  // --- Per-frame run loop (see game/main-loop.ts) ---
  // Built after showGameOver (a loop dependency) exists. The loop owns `lastTime`;
  // lifecycle code calls startLoop() to seed it and kick requestAnimationFrame.
  // updateCamera/updateSnowman are re-published on window by publishGameGlobals below.
  const { updateSnowman, updateCamera, advanceWeather, startLoop, resetLoopState, handleResize } = createMainLoop({
    state,
    player,
    scene,
    camera,
    renderer,
    cameraManager,
    directionalLight,
    snowman,
    snowSplash,
    treePositions,
    rockPositions,
    showGameOver,
    runClockGuard,
    renderQuality,
  });
  window.addEventListener('resize', handleResize, { signal: listenerAbort.signal });
  window.visualViewport?.addEventListener('resize', handleResize, { signal: listenerAbort.signal });
  // After the handlers above have resized and cleared the canvas, redraw a finished
  // arrival's still. A no-op while it animates or when no arrival is showing.
  window.addEventListener('resize', arrival.repaintStill, { signal: listenerAbort.signal });
  window.visualViewport?.addEventListener('resize', arrival.repaintStill, { signal: listenerAbort.signal });

  // --- Physics / frame-rate diagnostics (see src/diagnostics.ts) ---
  // A read-only telemetry observer the main loop feeds each frame (beside Sfx/Flex). It
  // watches the dt the real device produces and the speed/step that ride on it, surfacing
  // the frame-rate-dependence bug class fixed in PR #209 — runaway low-FPS speed, per-frame
  // steps that exceed an obstacle's collision radius (tunnel risk), and NaN — live instead
  // of only in the offline stress harnesses. Off under automation by default (so the test
  // suites stay byte-identical); add ?debug to play with the live overlay, or call
  // window.__snowgliderDiag.dump() to export a JSON trace for a bug report. The collision
  // radius is the SMALLEST collidable obstacle radius the discrete point-vs-disk check
  // guards — the min of the tree radius (collision.ts default 2.5u) and the smallest
  // collidable rock radius (rockCollisionRadius(ROCK_COLLISION_MIN_SIZE) ≈ 1.69u). Using the
  // tree radius alone would under-detect: a ~2u per-frame step can skip a small rock's disk
  // while still reading as "no tunnel risk". The cap mirrors the loop's delta clamp.
  //
  // The `report` sink routes Diag's once-per-run BAD verdict + any uncaught error/rejection
  // into the EXISTING Firebase Analytics pipeline (window.firebaseModules.logEvent, the same
  // seam game_start/game_over/game_reset already use). Aggregated across real devices this is
  // how the #209 class would surface in the wild — low-FPS sessions correlating with runaway
  // speed / tunnel events — rather than as an unreproducible field report. Guarded exactly
  // like the other logEvent call sites (modular SDK present, not file://) and wrapped so a
  // telemetry failure can never throw into the game loop.
  Diag.init(
    {
      // The loop ceilings a render frame at MAX_SUBSTEPS * FIXED_DT (the spiral-of-death
      // cap); a frame at that ceiling means the device dropped to/below 1/cap FPS — the
      // regime the #209 bug bit — so the clamped-frame detector keys off the same value.
      frameCapSec: MAX_SUBSTEPS * FIXED_DT,
      collisionRadius: Math.min(
        window.treeCollisionRadius || 2.5,
        rockCollisionRadius(ROCK_COLLISION_MIN_SIZE),
      ),
    },
    {
      reportReady: () => typeof window.firebaseModules?.logEvent === 'function',
      report: (event, data) => {
        try {
          if (window.firebaseModules && typeof window.firebaseModules.logEvent === 'function' &&
              window.location.protocol !== 'file:') {
            window.firebaseModules.logEvent(event, data);
          }
        } catch (e) {
          console.log('Diag analytics skipped:', (e as Error).message);
        }
      },
    }
  );

  function replaceScene(tier: Difficulty | 'meadow', href: string | undefined, next: RunHandoff | null): void {
    if (disposed) return;
    // The restart and daily buttons are real gestures too. Unlock before the
    // potentially slow terrain build, never from the warmup promise.
    if (!startInProgress) {
      AudioModule.startAudio();
      Sfx.unlock();
    }
    try {
      if (href) window.history.replaceState(window.history.state, '', href);
      const previousAutoTier = renderQuality.autoTier();
      disposeSnowGlider(true);
      AudioModule.showMessage('Preparing your run…', 6000);
      mountGame(tier, next, previousAutoTier);
    } catch (error) {
      window.disposeGame?.();
      AudioModule.clearMessages();
      showSceneRebuildFailure(tier === 'meadow' ? 'bunny' : tier, error);
    }
  }

  function maybeRebuildForRunTier(next: RunHandoff | null = null): boolean {
    const tier = state.difficulty;
    if (!runTierNeedsRebuild(tier, state.builtDifficulty, Boolean(window.isTestMode))) return false;
    storeDifficulty(tier);
    // The first level change strips a friend's target and share marker, but
    // leaves a play intent for reload. Keep that intent current on later
    // changes too, without adding one to ordinary runs. Daily runs keep the date.
    const selection = getDailySelection();
    const updateUrl = selection.kind === 'daily' ||
      (selection.kind === 'none' && readRunLaunch(location.search) !== null);
    replaceScene(tier, updateUrl ? runLaunchUrl(location.href, tier, selection) : undefined, next);
    return true;
  }

  // --- Run lifecycle (see game/lifecycle.ts): reset / restart / camera toggle ---
  // Built after the loop (restartGame uses startLoop). Re-publish the three hooks the
  // touch handlers + controls.js drive by bare name, then wire the DOM controls.
  const { resetSnowman, restartGame, toggleCameraView, initLifecycleUI } = createLifecycle({
    state,
    cameraManager,
    snowman,
    gameOverOverlay,
    restartButton,
    player,
    startLoop,
    // Any run reset hands the rider back before the loop state is rewound, including
    // one that never closes the result dialog.
    resetLoopState: () => {
      arrival.reset();
      resetLoopState();
    },
    resizeScene: handleResize,
    maybeRebuildForRunTier,
    signal: listenerAbort.signal,
  });
  // Make reset/restart/toggle accessible globally for touch + keyboard handlers.
  window.resetSnowman = resetSnowman;
  window.restartGame = restartGame;
  window.toggleCameraView = toggleCameraView;
  initLifecycleUI();

  // Make showGameOver accessible globally for test hooks
  window.showGameOver = showGameOver;
  // Initialize test hooks explicitly to ensure they're available immediately
  // This is important for browser tests that run soon after page load
  console.log("Initializing test hooks on startup");
  Snowman.addTestHooks(pos, showGameOver, Snow.getTerrainHeight);

  // Read seam for the debris browser test: `state` is module-scoped and we add no new
  // window.* bridge, so expose the debris-active flag on the existing window.testHooks
  // surface (a deliberate test hook, like forceTreeCollision — not a module bridge).
  if (!window.testHooks) window.testHooks = {};
  window.testHooks.isDebrisActive = () => !!state.debris && state.debris.active;
  window.testHooks.isArrivalActive = () => arrival.active;

  // Initialize controls toggle when DOM is loaded
  document.addEventListener('DOMContentLoaded', function() {
    console.log("DOM content loaded, initializing controls toggle");
    initializeControlsToggle(listenerAbort.signal);
  }, { signal: listenerAbort.signal });

  // Teardown bookkeeping (dispose-audit plan §3 / Codex review): a guard flag plus the
  // handles for the deferred first-start work, so disposeGame can cancel a pending intro /
  // loading timer instead of letting its closure later start the loop and render against a
  // disposed renderer + removed canvas.
  let disposed = false;
  let startInProgress = false;
  let pendingStartTimer: ReturnType<typeof setTimeout> | null = null;
  let testAutoStartTimer: ReturnType<typeof setTimeout> | null = null;
  let activeIntro: IntroHandle | null = null;
  let cancelShaderWarmup = noop;
  let startupPreparation: Promise<void> | null = null;

  /** Prepare this exact scene once while the menu is visible; no render loop or
   * physics update runs here. A queued Play always takes precedence over shader work. */
  function prepareScene(): Promise<void> {
    if (startupPreparation) return startupPreparation;
    startupPreparation = (async () => {
      if (disposed) throw new Error('WebGL context unavailable during startup.');
      const ready = await warmupStartupScene({
        assetsReady: () => Trees.treeCollidersReady(),
        waitForAssets: () => Trees.ezForestReady(),
        useFallback: () => Trees.abandonPendingEzBuild(),
        signal: listenerAbort.signal,
      });
      if (!ready || disposed) throw new Error('WebGL context unavailable during startup.');
      if (!requestedTier && !window.isTestMode && !state.gameActive && !startInProgress) {
        cancelShaderWarmup = scheduleShaderWarmup(() => {
          if (disposed || state.gameActive || startInProgress || renderer.getContext().isContextLost()) return;
          // compile() submits the same programs as compileAsync() without
          // starting a timer that could poll materials after scene disposal.
          if (renderer.extensions.has('KHR_parallel_shader_compile')) renderer.compile(scene, camera);
        });
      }
    })();
    return startupPreparation;
  }

  // Names of the window.* handles this module installs (the publishGameGlobals
  // getters/setters; populated below). disposeSnowGlider deletes them so a clean unmount
  // doesn't leave the disposed scene reachable through their closures or stale APIs callable.
  let installedWindowKeys: string[] = [];

  // Activate the live run: flip the run-loop flags and kick off the animation loop.
  // Factored out so the start button, the cinematic intro's completion, and the
  // reduced-motion/automation fallback all hand off to the game loop identically.
  function startGameplayLoop(waitedForForest = false) {
    // After teardown, every deferred path (the intro's onComplete, the loading setTimeout)
    // that lands here must be inert — the renderer/canvas are gone. This is the single
    // choke point all loop-start paths funnel through, so one guard covers them all.
    if (disposed) return;
    // Leaderboard-fair start (issue #282 PR 3 review): with the EZ evergreens on by
    // default, a cold cache can still be fetching the archetype chunk here, and tree
    // collision is gated off while the forest is invisible — starting now would let a
    // run ski straight through the tree lines. Hold the hand-off until the forest
    // build settles (appended, or failed → stylized fallback; both re-arm the
    // colliders), raced against a short timeout so a hung fetch can never wedge the
    // start button. When the timeout wins (chunk still in flight), the pending EZ
    // build is ABANDONED and the stylized forest is built synchronously for the same
    // placements — the run never starts without visible, collidable trees. The run
    // clock is re-seated when gameplay actually begins so the wait is never billed
    // to the player's time. Automation/`?test=` runs keep the stylized synchronous
    // forest, so treeCollidersReady() is already true there and this path is inert.
    if (!waitedForForest && !Trees.treeCollidersReady()) {
      AudioModule.showMessage("Loading forest...", 1200);
      void Promise.race([
        Trees.ezForestReady(),
        new Promise((resolve) => { setTimeout(resolve, 6000); })
      ]).then(() => {
        if (disposed) return;
        if (!Trees.treeCollidersReady()) Trees.abandonPendingEzBuild();
        state.startTime = performance.now();
        startGameplayLoop(true);
      });
      return;
    }
    // Remove the loading notices as soon as skiing begins. No delayed startup
    // message should cover the rider or suggest the clock has yet to start.
    AudioModule.clearMessages();
    startInProgress = false;
    state.gameActive = true;
    state.animationRunning = true;

    // Add game-active class to body for styling
    document.body.classList.add('game-active');

    // Start animation loop (the loop owns `lastTime`; startLoop seeds it — main-loop.ts)
    // resetSnowman already initialized weather before loading. Keep the last
    // flyover pose through this handoff, including a mid-flight skip.
    startLoop(true);
    // A long run says once, on the split line above the rider, what it is. The
    // scene's first run only: a restart on the same course does not repeat it.
    if (getActiveDescent() !== null && longRunNoteWanted()) {
      CourseModule.flashNote(LONG_RUN_START_NOTE, LONG_RUN_START_NOTE_COMPACT);
    }
  }

  // Function to initialize the game with audio - called from the start button.
  // Audio is ENABLED (AUDIO_ENABLED = true in audio.ts — the simplified native HTML5
  // <audio> implementation); the music calls below are real. Several Howler-era API
  // names are kept as compat stubs in audio.ts, noted per call site.
  window.initializeGameWithAudio = function() {
    if (disposed || startInProgress || state.gameActive) return false;
    startInProgress = true;
    cancelShaderWarmup();
    console.log("Initializing game...");

    // A remount already unlocked both engines in the initiating gesture.
    // The initial document also supports starting from the legacy test hook.
    if (!requestedTier) {
      AudioModule.startAudio();
      Sfx.unlock();
      const pickedTier = window.SnowGliderStartMenu?.getSelectedDifficulty?.();
      state.difficulty = resolveActiveDifficulty(pickedTier);
      if (maybeRebuildForRunTier()) return true;
    }
    // Show the chosen tier's own best time (the HUD + result screen compare against this).
    state.bestTime = readStoredBestTime(state.difficulty);

    // Reset the snowman to starting position
    resetSnowman(handoff);

    // Make sure test hooks are available
    Snowman.addTestHooks(pos, showGameOver, Snow.getTerrainHeight);

    // Make sure game stats and controls are properly initialized and visible
    initializeGameStats(listenerAbort.signal);
    initializeControlsToggle(listenerAbort.signal);

    // Initialize Game Stats
    const gameStatsContainer = document.getElementById('gameStatsContainer');
    if (gameStatsContainer) {
      console.log("Game start: setting responsive stats state");
      // Make sure stats are visible when game starts
      const toggleBtn = document.getElementById('toggleStats');
      if (toggleBtn) {
        setPanelCollapsed(gameStatsContainer, toggleBtn, isCompactPanelViewport());
      }

      // Update initial values — the HUD timer takes elapsed SIM seconds (#402),
      // and at initialization the run clock is 0.
      updateTimerDisplay(state.gameActive, state.simElapsed ?? 0);
    }

    // Initialize Controls
    const controlsInfo = document.getElementById('controlsInfo');
    if (controlsInfo) {
      console.log("Game start: ensuring controls are in right state");
      // Auto-collapse controls on smaller screens, expand on larger screens
      const shouldCollapse = isCompactPanelViewport();

      const toggleBtn = document.getElementById('toggleControls');
      if (toggleBtn) setPanelCollapsed(controlsInfo, toggleBtn, shouldCollapse);
    }

    // Hand off to the game loop. New for issue #51: on the first real start the
    // camera flies over the mountain first (IntroModule), turning the old blank
    // "Loading…" pause into a cinematic establishing shot. The fly-over is skipped —
    // with a direct handoff once loading completes — for the
    // ?test= browser suites (window.isTestMode), automated runs (navigator.webdriver,
    // e.g. Playwright/Puppeteer), and prefers-reduced-motion, so no existing test is
    // perturbed and motion-sensitive players opt out. `?intro=force` plays it even
    // under automation (manual QA / a dedicated e2e); `?intro=off` disables it.
    const search = (typeof window !== 'undefined' && window.location) ? window.location.search : '';
    const forceIntro = search.includes('intro=force');
    const disableIntro = search.includes('intro=off');
    const automated = typeof navigator !== 'undefined' && navigator.webdriver === true;
    const skipIntro = isRunTransition() || disableIntro || (!forceIntro &&
      (requestedTier !== undefined || !!window.isTestMode || automated || prefersReducedMotion()));
    const playIntro = !skipIntro && !state.gameInitialized;

    if (playIntro) {
      // First real start: fly over the mountain, then drop into gameplay. The
      // fly-over settles into the live chase pose, so capture it from the camera
      // manager (resetSnowman already seated the snowman at the start gate above).
      state.gameInitialized = true;
      cameraManager.initialize(snowman.position, snowman.rotation, velocity);
      const endPosition = { x: camera.position.x, y: camera.position.y, z: camera.position.z };
      const endTarget = { x: snowman.position.x, y: snowman.position.y, z: snowman.position.z };
      // Hide the in-game HUD/buttons so the establishing shot reads cleanly (CSS
      // keys off `intro-active`); removed on completion/skip below.
      document.body.classList.add('intro-active');
      // Keep the handle so disposeGame can cut the fly-over short (cancelling its private
      // rAF) if an HMR reload / unmount happens mid-intro — otherwise its next frame would
      // call renderer.render on a disposed context. Its onComplete is guarded by `disposed`.
      const festiveIntro = !!state.scenery?.group.getObjectByName('NewYear2027');
      activeIntro = IntroModule.play({
        ...(festiveIntro ? { keyframes: buildNewYearKeyframes(endPosition, endTarget) } : {}),
        camera,
        endPosition,
        endTarget,
        getTerrainHeight: Snow.getTerrainHeight,
        render: (dt) => {
          advanceWeather(dt);
          if (festiveIntro) Sky.update(dt);
          renderer.render(scene, camera);
        },
        onComplete: () => {
          document.body.classList.remove('intro-active');
          if (disposed) return;
          // Re-seat the camera manager's smoothing at the settled pose, then run.
          cameraManager.initialize(snowman.position, snowman.rotation, velocity);
          // Start the run timer at the hand-off, not before the fly-over. resetSnowman()
          // (above) set state.startTime ~4 s ago; without this the cinematic's duration
          // would be added to the first run's time, splits, and any best-time/leaderboard
          // submission. The HUD/course/score all measure from state.startTime, so re-seat
          // it the instant gameplay actually begins. (The skip path keeps the original
          // timing — it activates synchronously after resetSnowman.)
          state.startTime = performance.now();
          startGameplayLoop();
        },
      });
    } else if (!state.gameInitialized) {
      // Yield once so the loading state can paint. Readiness comes from the actual
      // forest promise below, not an unconditional 1.8-second delay.
      AudioModule.showMessage("Loading game...", 1500);
      state.gameInitialized = true;
      // Track the timer so disposeGame can cancel it; startGameplayLoop is also
      // `disposed`-guarded, so this is belt-and-suspenders against a mid-delay teardown.
      pendingStartTimer = setTimeout(() => { pendingStartTimer = null; startGameplayLoop(); }, 0);
    } else {
      // Already initialized once: restart immediately.
      startGameplayLoop();
    }

    console.log("Game started successfully!");

    return true;
  };

  // --- Test/global bridge (Phase 2.9, issue #84) ---
  // As an ES module, snowglider.js's top-level state and helpers are module-scoped
  // rather than the implicit script globals the classic build exposed. The browser
  // suites (camera/regression/tree/avalanche tests) still drive the live game by
  // bare name — both reading AND reassigning these (e.g. `gameActive = true`,
  // `verticalVelocity = 0`, `avalancheTriggered = true`) and mutating shared objects
  // (`pos.x = …`, `avalanche.trigger(...)`). Re-publish them on `window` so those
  // bare references resolve exactly as before: getters/setters proxy to the
  // module-local bindings (a test's `gameActive = true` flows back here and the game
  // loop observes it), and object/function refs are shared by identity. The hot loop
  // keeps using the locals directly, so runtime behavior is unchanged.
  // (resetSnowman/showGameOver/restartGame/toggleCameraView/initializeGameWithAudio
  // and treePositions/terrainMesh/isTestMode are already published above.)
  (function publishGameGlobals() {
    if (typeof window === 'undefined') return;
    const live: Record<string, PropertyDescriptor> = {
      // Mutable primitives the tests reassign — proxy reads and writes.
      // gameActive now lives on the typed `state` (GameState); the proxy backs the
      // bare handle with state.* so a test's `gameActive = true` flows to the live state.
      gameActive:         { get: () => state.gameActive,       set: (v: boolean) => { state.gameActive = v; } },
      // Player physics scalars now live on the typed `player` state (src/player-state.ts);
      // the proxy reads/writes player.* so test reassignments hit the live state.
      isInAir:            { get: () => player.isInAir,          set: (v: boolean) => { player.isInAir = v; } },
      verticalVelocity:   { get: () => player.verticalVelocity, set: (v: number) => { player.verticalVelocity = v; } },
      // jumpCooldown is reassigned by the gameplay suite (testJumpMechanics). It must
      // be republished like the others: now that browser-tests.js is an ES module
      // (strict mode), a bare `jumpCooldown = 0` assignment to an unpublished name
      // throws a ReferenceError instead of silently creating a sloppy-mode global
      // (issue #84).
      jumpCooldown:       { get: () => player.jumpCooldown,     set: (v: number) => { player.jumpCooldown = v; } },
      // Run/scoring + avalanche run-state now live on the typed `state` object.
      bestTime:           { get: () => state.bestTime,           set: (v: number) => { state.bestTime = v; } },
      // The startTime WINDOW seam is test-only (production writes state.startTime
      // directly): browser/e2e suites backdate it to synthesize an elapsed run
      // before calling showGameOver. Since #402 the recorded finish reads the
      // SIMULATION clock, so the seam's setter derives state.simElapsed from the
      // backdate — every existing "startTime = now - X" fixture keeps meaning
      // "the run has been going X seconds" without modification.
      startTime:          { get: () => state.startTime,          set: (v: number) => {
        state.startTime = v;
        const derived = (performance.now() - v) / 1000;
        if (Number.isFinite(derived) && derived > 0) state.simElapsed = derived;
      } },
      simElapsed:         { get: () => state.simElapsed,         set: (v: number) => { state.simElapsed = v; } },
      avalancheTriggered: { get: () => state.avalancheTriggered, set: (v: boolean) => { state.avalancheTriggered = v; } },
      lastAvalancheZ:     { get: () => state.lastAvalancheZ,     set: (v: number) => { state.lastAvalancheZ = v; } },
      // Object/function refs the tests read or mutate (never reassign) — get-only.
      scene:              { get: () => scene },
      // Test-only read seam for the perf/draw-call budget spec (tests/e2e/perf-budget.spec.ts).
      // setupScene() builds a real WebGLRenderer, so renderer.info (render.calls,
      // memory.geometries/textures, programs.length) is only populated after a live
      // frame renders — unreachable from Node/jsdom. The Playwright spec reads it after
      // the loop is warm to guard draw-call/triangle/geometry budgets (no production
      // behavior change; consistent with the other live get-only handles here).
      renderer:           { get: () => renderer },
      camera:             { get: () => camera },
      cameraManager:      { get: () => cameraManager },
      snowman:            { get: () => snowman },
      velocity:           { get: () => velocity },
      pos:                { get: () => pos },
      avalanche:          { get: () => state.avalanche },
      snowSplash:         { get: () => snowSplash },
      terrain:            { get: () => terrain },
      // Live terrain sampler for the browser tests. camera.js imports the sampler
      // directly (window.getTerrainHeight* was dropped from production in 0781822),
      // but the deployed GitHub Pages artifact runs dist/index.html from Vite's
      // bundle while the verbatim-copied dist/tests/*.js import a *second* copy of
      // snow.js — whose heightMap is never populated by createTerrain and whose
      // per-vertex Math.random() noise differs anyway. testCameraAboveTerrain must
      // sample the same terrain instance the live camera clamps to, so republish the
      // bundled sampler here (test seam only) instead of importing a fork (issue #84).
      getTerrainHeight:   { get: () => Snow.getTerrainHeight },
      // Live Controls accessor for the gameplay suite. On the deployed Pages
      // artifact the verbatim-copied dist/tests/*.js import a *second* Controls
      // module instance, so `Controls.getControls().jump = true` in the test would
      // mutate a fork while the bundled updateSnowman reads this singleton. Publish
      // the live getControls so the test drives the same instance (issue #84).
      getControls:        { get: () => Controls.getControls },
      updateCamera:       { get: () => updateCamera },
      updateSnowman:      { get: () => updateSnowman }
    };
    for (const name of Object.keys(live)) {
      Object.defineProperty(window, name, { configurable: true, enumerable: false, ...live[name] });
    }
    // Remembered so disposeSnowGlider can delete them on unmount (the accessors close over
    // sceneContext/renderer/scene/etc., which would otherwise keep the disposed graph alive).
    installedWindowKeys = Object.keys(live);
  })();

  // --- Teardown entry point (dispose-audit plan; see game/teardown.ts) ---
  // One idempotent disposeGame() that stops the loop, frees every GPU resource the
  // one-shot setupScene() allocated (scene sweep + subsystem disposes + tree pools),
  // drops the renderer/WebGL context + canvas, and aborts the listener controller above.
  // Same-tier retries reuse this instance. Level changes release it in full.
  function disposeSnowGlider(keepAudio = false): void {
    if (disposed) return; // idempotent: a second unmount/HMR dispose is a no-op
    // Flip the guard so any deferred first-start callback that fires during/after teardown
    // (the intro's onComplete, the loading timer) short-circuits in
    // startGameplayLoop instead of starting a loop against a disposed renderer.
    disposed = true;
    cancelShaderWarmup();
    prepareCurrentScene = null;
    // Abort before renderer teardown deliberately loses its context. This also
    // makes retained lifecycle callbacks inert before any subsystem cleanup runs.
    listenerAbort.abort();
    if (pendingStartTimer !== null) { clearTimeout(pendingStartTimer); pendingStartTimer = null; }
    // The ?test= auto-start timer (below) dereferences #gameCanvas and calls
    // initializeGameWithAudio; cancel it so a dispose in its 100ms window can't run against
    // the torn-down page (the callback is also disposed-guarded).
    if (testAutoStartTimer !== null) { clearTimeout(testAutoStartTimer); testAutoStartTimer = null; }
    // Cut a still-running fly-over short: skip() cancels its private rAF (so no further
    // renderer.render on a dead context); its onComplete is now a no-op via the guard.
    if (activeIntro && !activeIntro.done) activeIntro.skip();
    activeIntro = null;
    // Likewise a finish arrival: cancel its frame loop before the renderer goes.
    arrival.reset();
    document.body.classList.remove('intro-active', 'game-active', 'practice-meadow');
    document.getElementById('practiceTechnique')?.remove();
    resetFatalErrorOverlay();
    // Stop the audio + SFX started in initializeGameWithAudio. They are module-level
    // resources (a looping <audio> + the Web Audio beds + the mute button) that
    // disposeGame's scene/renderer/listener teardown would otherwise leave running.
    if (!keepAudio) {
      AudioModule.teardown();
      Sfx.teardown();
    }
    // Remove the subsystem HUD these modules append to document.body (#courseHud /
    // #courseFlash; the avalanche banner/meter) — they hold their own node +
    // state handles, so they self-clean here rather than via the scene/DOM sweep.
    CourseModule.teardown();
    EffectsModule.teardown();
    // Clear the module-level snowflake pool so a same-instance remount doesn't stack a
    // second snowfall on the stale, detached sprites from the disposed scene.
    Snow.teardownSnowflakes();
    // Drop the Sky sun-cycle singleton — it captures the scene + directional light + sky
    // material/fog, which would otherwise keep the disposed graph reachable.
    Sky.teardown();
    // Remove the diagnostics window listeners (keydown/pagehide/error/unhandledrejection)
    // + __snowgliderDiag bug-report API, whose closures retain the injected report sink.
    Diag.teardown();
    // Clear Controls' module-level gameControls/touchState BEFORE aborting the input
    // listeners below: if a key/touch is down at teardown, aborting removes the handler so
    // the matching keyup/touchend never fires, and a same-instance remount (HMR/embed) that
    // reuses the surviving Controls singleton would start with a stuck input (e.g. left=true).
    // The live game already resets this on every resetSnowman; this covers the remount path.
    Controls.resetControls();
    disposeGame(sceneContext, () => listenerAbort.abort());

    // Delete every window.* handle this module installed so the disposed graph is no longer
    // reachable through their closures (the publishGameGlobals accessors capture
    // sceneContext/renderer/scene/snowSplash/…) and the stale start/reset/showGameOver APIs
    // aren't callable after the DOM + WebGL context are gone.
    const w = window as unknown as Record<string, unknown>;
    for (const name of installedWindowKeys) delete w[name];
    // testHooks is deleted wholesale (not just isDebrisActive): Snowman.addTestHooks installs
    // forceTreeCollision/checkTreeCollision/checkExtendedTerrainCollision closures that
    // capture pos + showGameOver (which retain the disposed scene/UI), so dropping the whole
    // object is what releases them. addTestHooks rebuilds it on the next mount.
    for (const name of ['resetSnowman', 'restartGame', 'toggleCameraView', 'showGameOver',
      'initializeGameWithAudio', 'terrainMesh', 'treePositions', 'rockPositions', 'testHooks']) {
      delete w[name];
    }
    // window.disposeGame is REBOUND (not deleted) to a no-op: external callers normally
    // invoke it through `window`, so a second cleanup must stay a safe no-op rather than
    // throwing on a missing property. The no-op comes from a SEPARATE module (./noop.js) on
    // purpose — a coordinator-local function would, via its lexical environment, keep
    // sceneContext/renderer/scene rooted, defeating the cleanup.
    window.disposeGame = noop;
  }
  window.disposeGame = () => disposeSnowGlider();
  prepareCurrentScene = prepareScene;

  // If this is a test environment, auto-start the game
  if (window.isTestMode) {
    console.log("Test mode detected, auto-starting game...");
    testAutoStartTimer = setTimeout(() => {
      testAutoStartTimer = null;
      // Bail if torn down in this 100ms window: #gameCanvas is gone and
      // initializeGameWithAudio has been removed, so dereferencing them would throw.
      if (disposed) return;

      // Hide the start button container
      const startContainer = document.getElementById('startGameContainer');
      if (startContainer) startContainer.style.display = 'none';

      // Show the game canvas
      const gameCanvas = document.getElementById('gameCanvas');
      if (gameCanvas) gameCanvas.style.display = 'block';

      // Initialize the game
      window.initializeGameWithAudio?.();
    }, 100);
  }

  // Register after all startup timers/handles and the teardown function exist, so
  // an already-lost context during boot can safely dispose the whole instance.
  // Do not resume after webglcontextrestored: an interrupted run cannot remain
  // valid, and the old async forest/intro work must never start invisible gameplay.
  watchContextLoss(renderer.domElement, {
    signal: listenerAbort.signal,
    isContextLost: () => renderer.getContext().isContextLost(),
    onLost: () => {
      logPageStep('graphics_lost', state.difficulty);
      const startContainer = document.getElementById('startGameContainer');
      const menuVisible = !!startContainer && startContainer.style.display !== 'none';
      state.gameActive = false;
      state.animationRunning = false;
      try {
        disposeSnowGlider();
      } finally {
        setStartupStatus('error', new Error('WebGL context lost during startup.'), 'context-lost');
        if (!menuVisible) showFatalErrorOverlay(undefined, { reason: 'context-lost' });
      }
    },
  });

  if (requestedTier && !disposed) {
    const canvas = document.getElementById('gameCanvas')!;
    canvas.style.display = 'block';
    focusGameCanvas();
    setStartupStatus('warming');
    void prepareScene().then(() => {
      if (disposed) return;
      setStartupStatus('ready');
      window.initializeGameWithAudio?.();
    }).catch((error: unknown) => {
      if (disposed) return;
      disposeSnowGlider();
      showSceneRebuildFailure(requestedTier, error);
    });
  }
}
