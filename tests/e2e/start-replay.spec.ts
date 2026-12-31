import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { expectReplayPalette, gotoGame, mockFirebase, type GameWindow } from './helpers';

type RunEvent = { name: string; params: Record<string, unknown> };
type IntroFunnelSnapshot = {
  gameActive: boolean | undefined;
  simElapsed: number | undefined;
  tabRuns: string | null;
  events: RunEvent[];
};
type TelemetryWindow = Window & {
  runFunnelEvents?: RunEvent[];
  simElapsed?: number;
  introFunnelSnapshot?: IntroFunnelSnapshot;
};

async function collectRunEvents(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const target = window as TelemetryWindow;
    const events: RunEvent[] = [];
    target.runFunnelEvents = events;
    // Localhost deliberately skips Analytics. Observe its production boundary
    // without sending gameplay data or replacing the lifecycle implementation.
    window.firebaseModules = {
      logEvent: (name, params) => events.push({ name, params: params ?? {} }),
    };
  });
}

function runEvents(page: Page): Promise<RunEvent[]> {
  return page.evaluate(() => ((window as TelemetryWindow).runFunnelEvents ?? [])
    .filter(event => ['game_start', 'game_reset', 'complete_run', 'game_over'].includes(event.name)));
}

async function milestones(page: Page): Promise<string[]> {
  return page.evaluate(() => ((window as TelemetryWindow).runFunnelEvents ?? [])
    .map(event => event.name)
    .filter(name => ['menu_ready', 'mountain_ready', 'play_requested', 'game_start',
      'run_bunny', 'run_blue', 'run_black', 'run_first_frame', 'game_over',
      'result_shown', 'replay_requested', 'replay_first_frame'].includes(name)));
}

async function activate(control: Locator, hasTouch: boolean): Promise<void> {
  if (hasTouch) await control.tap();
  else await control.click();
}

async function deferGameScripts(page: Page): Promise<() => void> {
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route(/\/src\/snowglider\.(?:js|ts)(?:\?|$)/, async route => {
    await gate;
    await route.continue();
  });
  return release;
}

async function waitForRun(page: Page): Promise<void> {
  // gameActive flips before the first frame. Observe real simulation progress
  // before inspecting its start event or synthesizing a terminal result.
  await page.waitForFunction(() => (window as GameWindow).gameActive === true &&
    ((window as TelemetryWindow).simElapsed ?? 0) > 0);
  await expect(page.locator('#startGameContainer')).toBeHidden();
  await expect(page.locator('#audioControlBtn')).toBeVisible();
  expect(new URL(page.url()).searchParams.has('play')).toBe(false);
}

async function observeAudio(page: Page): Promise<void> {
  await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
  await page.evaluate(async () => {
    const audioPath = '/src/audio.ts';
    const sfxPath = '/src/sfx.ts';
    const { AudioModule } = await import(audioPath) as typeof import('../../src/audio.js');
    const { Sfx } = await import(sfxPath) as typeof import('../../src/sfx.js');
    if (AudioModule.getStatus().playing) throw new Error('Music started before the Start gesture');
    const calls: { kind: string; active: boolean }[] = [];
    (window as Window & { audioGestureCalls?: typeof calls }).audioGestureCalls = calls;
    const startAudio = AudioModule.startAudio.bind(AudioModule);
    const unlock = Sfx.unlock.bind(Sfx);
    const enableSound = AudioModule.enableSound.bind(AudioModule);
    AudioModule.startAudio = () => {
      calls.push({ kind: 'music', active: navigator.userActivation.isActive });
      return startAudio();
    };
    AudioModule.enableSound = (enabled: boolean) => {
      if (enabled) calls.push({ kind: 'music', active: navigator.userActivation.isActive });
      enableSound(enabled);
    };
    Sfx.unlock = () => {
      calls.push({ kind: 'sfx', active: navigator.userActivation.isActive });
      unlock();
    };
  });
}

async function expectAudioGesture(page: Page): Promise<void> {
  const calls = await page.evaluate(() => (
    window as Window & { audioGestureCalls?: { kind: string; active: boolean }[] }
  ).audioGestureCalls!.splice(0));
  expect(calls.some(call => call.kind === 'music')).toBe(true);
  expect(calls.some(call => call.kind === 'sfx')).toBe(true);
  expect(calls.every(call => call.active), 'both audio systems unlock in the Start gesture').toBe(true);
}

async function showResult(page: Page, difficulty: string): Promise<void> {
  await page.evaluate(() => window.showGameOver?.('Tree Collision'));
  await expect(page.locator('#gameOverOverlay')).toBeVisible();
  await expect(page.locator(`#finishDifficultyPicker [data-difficulty="${difficulty}"]`))
    .toHaveAttribute('aria-checked', 'true');
}

test.describe('start and replay audio gestures', () => {
  test('one Start or Replay gesture builds the selected level and unlocks audio', async ({ page, hasTouch }) => {
    // Three real WebGL scenes and two replays can exceed the global 60s budget
    // on software-rendered mobile Chromium. Keep every live-play assertion.
    test.setTimeout(180_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    let navigations = 0;
    page.on('domcontentloaded', () => { navigations++; });
    // Keep page errors fatal, but isolate audio and input from the live Auth iframe.
    await mockFirebase(page);
    await collectRunEvents(page);
    await gotoGame(page, '?intro=off');
    await expect(page.locator('#difficultyPicker [data-difficulty="bunny"]')).toHaveAttribute('aria-checked', 'true');
    await observeAudio(page);
    await activate(page.locator('#difficultyPicker [data-difficulty="blue"]'), hasTouch);
    await activate(page.locator('#startGameButton'), hasTouch);
    await waitForRun(page);
    await expectAudioGesture(page);
    await expect(page.locator('#levelValue')).toContainText('Blue');
    expect(navigations).toBe(1);
    expect((await runEvents(page)).filter(e => e.name === 'game_start').map(e => e.params.run_attempt)).toEqual(['first']);
    expect((await runEvents(page)).some(e => e.name === 'game_reset')).toBe(false);
    await showResult(page, 'blue');

    await activate(page.locator('#restartButton'), hasTouch);
    await waitForRun(page);
    await expect(page.locator('#gameOverOverlay')).toBeHidden();
    expect(navigations, 'same-tier replay reuses the existing scene').toBe(1);
    await expectAudioGesture(page);
    expect((await runEvents(page)).filter(e => e.name === 'game_start').map(e => e.params.run_attempt)).toEqual(['first', 'second']);
    await showResult(page, 'blue');

    await activate(page.locator('#finishDifficultyPicker [data-difficulty="black"]'), hasTouch);
    await activate(page.locator('#restartButton'), hasTouch);
    await waitForRun(page);
    await expectAudioGesture(page);
    await expect(page.locator('#levelValue')).toContainText('Black');
    await expect(page.locator('#gameCanvas canvas')).toHaveCount(1);
    await expect(page.locator('#gameOverOverlay')).toHaveCount(1);
    await expect(page.locator('#leaderboard')).toHaveCount(1);
    await expect(page.locator('#gameCanvas')).toBeFocused();
    expect(navigations, 'new levels keep the original document').toBe(1);
    expect((await runEvents(page)).filter(e => e.name === 'game_start').map(e => e.params.run_attempt),
      'each scene starts exactly once').toEqual(['first', 'second', 'later']);
    expect(await milestones(page)).toEqual([
      'menu_ready', 'mountain_ready', 'play_requested',
      'game_start', 'run_blue', 'run_first_frame', 'game_over', 'result_shown', 'replay_requested',
      'game_start', 'run_blue', 'run_first_frame', 'replay_first_frame', 'game_over', 'result_shown', 'replay_requested',
      'game_start', 'run_black', 'run_first_frame', 'replay_first_frame',
    ]);
    // Read the actual terrain-line module: Black must have its winding scene,
    // not just a new result label on the previous Blue mountain.
    expect(await page.evaluate(async () => {
      const modulePath = '/src/course-line.ts';
      const line = await import(modulePath) as typeof import('../../src/course-line.js');
      return line.getActiveCourseLine()?.controlsX.some(x => Math.abs(x) > 0) ?? false;
    })).toBe(true);
    await showResult(page, 'black');
    expect(errors).toEqual([]);
  });

  test('both result level selectors stay synchronized through native input and replay', async ({ page, hasTouch, baseURL }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    let navigations = 0;
    page.on('domcontentloaded', () => { navigations++; });
    // This checks selection and replay, not renderer speed. Keep a real short
    // playable run eligible even on a slow software GPU, without clearing the
    // timing-integrity flag or changing the game's RAF/physics implementation.
    await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
    await mockFirebase(page, baseURL);
    await gotoGame(page, '?intro=off&play=blue');
    await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
    const now = await page.evaluate(() => Date.now());
    await page.clock.pauseAt(new Date(now + 1000));
    await activate(page.locator('#startGameButton'), hasTouch);
    await page.clock.runFor(50);
    expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(true);
    expect(await page.evaluate(() => (window as TelemetryWindow).simElapsed ?? 0)).toBeGreaterThan(0);
    await showResult(page, 'blue');
    await activate(page.locator('#moreRunOptions'), hasTouch);

    for (const tier of ['bunny', 'black', 'expert', 'blue']) {
      await activate(page.locator(`#leaderboard [data-leaderboard-tier="${tier}"]`), hasTouch);
      await expect(page.locator(`#finishDifficultyPicker [data-difficulty="${tier}"]`))
        .toHaveAttribute('aria-checked', 'true');
      await expect(page.locator(`#leaderboard [data-leaderboard-tier="${tier}"]`))
        .toHaveAttribute('aria-pressed', 'true');
    }
    for (const tier of ['expert', 'bunny', 'black', 'blue']) {
      await activate(page.locator(`#finishDifficultyPicker [data-difficulty="${tier}"]`), hasTouch);
      await expect(page.locator(`#leaderboard [data-leaderboard-tier="${tier}"]`))
        .toHaveAttribute('aria-pressed', 'true');
      await expect(page.locator(`#finishDifficultyPicker [data-difficulty="${tier}"]`))
        .toHaveAttribute('aria-checked', 'true');
    }

    await activate(page.locator('#restartButton'), hasTouch);
    await page.clock.runFor(50);
    await expect(page.locator('#gameOverOverlay')).toBeHidden();
    expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(true);
    expect(await page.evaluate(() => (window as TelemetryWindow).simElapsed ?? 0)).toBeGreaterThan(0);
    await expect(page.locator('#levelValue')).toContainText('Blue');
    expect(navigations, 'returning to the current tier keeps replay in the same scene').toBe(1);
    await showResult(page, 'blue');
    await expect(page.locator('#moreRunOptions')).toHaveAttribute('aria-expanded', 'false');
    await activate(page.locator('#moreRunOptions'), hasTouch);
    await expect(page.locator('#leaderboard [data-leaderboard-tier="blue"]'))
      .toHaveAttribute('aria-pressed', 'true');
    expect(errors).toEqual([]);
  });

  test('blocked storage preserves a requested tier and refreshing cannot replay stale intent', async ({ page, hasTouch }) => {
    await page.addInitScript(() => {
      Storage.prototype.getItem = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
      Storage.prototype.setItem = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
    });
    await gotoGame(page, '?intro=off&seed=123');
    await observeAudio(page);
    await activate(page.locator('#difficultyPicker [data-difficulty="expert"]'), hasTouch);
    await activate(page.locator('#startGameButton'), hasTouch);
    await waitForRun(page);
    await expectAudioGesture(page);
    await expect(page.locator('#levelValue')).toContainText('Expert');
    expect(new URL(page.url()).searchParams.get('seed')).toBe('123');
    await showResult(page, 'expert');
    await expect(page.locator('#runProgress')).toBeVisible();
    await expect(page.locator('.daily-streak')).toContainText('unavailable');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => typeof window.initializeGameWithAudio === 'function');
    await expect(page.locator('#startGameContainer')).toBeVisible();
    expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(false);
  });

  test('a Start before scripts arrive completes once when they become ready', async ({ page, hasTouch }) => {
    await collectRunEvents(page);
    const release = await deferGameScripts(page);
    let bootReady = () => {};
    const boot = new Promise<void>(resolve => { bootReady = resolve; });
    await page.route('**/src/boot/local-auth.js*', async route => {
      await boot;
      await route.continue();
    });
    try {
      // The parser can paint the menu while an ordered boot script is in flight.
      await page.goto('/index.html?intro=off', { waitUntil: 'commit' });
      const start = page.locator('#startGameButton');
      await expect(start).toBeVisible();
      await expect(start).toBeDisabled();
      await expect(start).toHaveAttribute('aria-busy', 'true');
      bootReady();
      await page.waitForLoadState('domcontentloaded');
      await expect(start).toBeEnabled();
      await activate(start, hasTouch);
      await expect(page.locator('#startGameButton')).toBeDisabled();
      await expect(page.locator('#startGameButton')).toHaveAttribute('aria-busy', 'true');
      expect(await runEvents(page), 'loading intent is not a playable start').toEqual([]);
      release();
      await waitForRun(page);
      expect(await milestones(page)).toEqual([
        'menu_ready', 'play_requested', 'mountain_ready', 'game_start', 'run_bunny', 'run_first_frame',
      ]);
      expect(await page.evaluate(() => window.initializeGameWithAudio?.())).toBe(false);
      expect((await runEvents(page)).filter(e => e.name === 'game_start')).toHaveLength(1);
      await expect(page.locator('#fatalErrorOverlay')).toHaveCount(0);
    } finally {
      bootReady();
      release();
    }
  });

  for (const dialog of ['About', 'Feedback']) {
    test(`queued Start waits for ${dialog} to close and leaves the HUD usable through replay`, async ({ page, hasTouch }) => {
      await collectRunEvents(page);
      await page.clock.install();
      const release = await deferGameScripts(page);
      const about = dialog === 'About';
      try {
        await page.goto('/index.html?intro=off', { waitUntil: 'domcontentloaded' });
        await activate(page.locator('#startGameButton'), hasTouch);
        await expect(page.locator('#startGameButton')).toBeDisabled();
        await activate(page.locator(about ? '#aboutGameButton' : '#feedbackButton'), hasTouch);
        const content = page.locator(about ? '#aboutGamePanel' : '#feedbackMessage');
        await expect(content).toBeVisible();
        release();
        await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready', { timeout: 30_000 });
        await expect(content).toBeFocused();
        expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(false);
        expect(await runEvents(page)).toEqual([]);
        // Advance just enough frames to play each run. A natural crash or
        // slow software renderer must not race these focus and tap assertions.
        await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
        await activate(page.locator(about ? '#closeAboutButton' : '#feedbackCancel'), hasTouch);
        await page.clock.runFor(50);
        await waitForRun(page);
        await expect(page.locator('#gameCanvas')).toBeFocused();
        expect((await runEvents(page)).filter(e => e.name === 'game_start')).toHaveLength(1);

        await showResult(page, 'bunny');
        await activate(page.locator('#restartButton'), hasTouch);
        await page.clock.runFor(50);
        await waitForRun(page);
        const nextView = page.locator('#cameraToggleBtn');
        const mode = await nextView.getAttribute('aria-label');
        await activate(nextView, hasTouch);
        await expect(nextView).not.toHaveAttribute('aria-label', mode!);
        const priorResets = (await runEvents(page)).filter(e => e.name === 'game_reset').length;
        await activate(page.locator('#resetBtn'), hasTouch);
        expect((await runEvents(page)).filter(e => e.name === 'game_reset')).toHaveLength(priorResets + 1);
        await page.clock.runFor(50);
        await waitForRun(page);
        const steps = await milestones(page);
        expect(steps.filter(s => s === 'run_first_frame')).toHaveLength(3);
        expect(steps.filter(s => s === 'replay_first_frame')).toHaveLength(1);
      } finally {
        release();
      }
    });
  }

  test('the intro is not a playable start and late analytics preserves a finish despite score failures', async ({ page, hasTouch, baseURL }) => {
    await collectRunEvents(page);
    await mockFirebase(page, baseURL);
    await gotoGame(page, '?intro=force');
    await page.evaluate(() => {
      delete window.firebaseModules?.logEvent;
      // Capture the real intro boundary in-page. Remote assertions/Skip actions
      // can arrive after its four-second animation has naturally completed on CI.
      const observer = new MutationObserver(() => {
        if (!document.body.classList.contains('intro-active')) return;
        const target = window as TelemetryWindow;
        target.introFunnelSnapshot = {
          gameActive: (window as GameWindow).gameActive,
          simElapsed: target.simElapsed,
          // A queued start increments this counter even without an Analytics sink.
          tabRuns: sessionStorage.getItem('snowgliderTabRuns'),
          // Page readiness can already be logged before the intro.
          events: (target.runFunnelEvents ?? []).filter(e => e.name === 'game_start'),
        };
        observer.disconnect();
      });
      observer.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    });
    await activate(page.locator('#startGameButton'), hasTouch);
    await waitForRun(page);
    expect(await page.evaluate(() => (window as TelemetryWindow).introFunnelSnapshot),
      'the observed fly-over has no playable frame or queued start').toEqual({
      gameActive: false, simElapsed: 0, tabRuns: null, events: [],
    });
    expect(await page.evaluate(() => sessionStorage.getItem('snowgliderTabRuns')),
      'natural intro completion hands off to exactly one actual playable start').toBe('1');
    expect(await runEvents(page), 'play does not wait for Analytics readiness').toEqual([]);
    await page.evaluate(() => {
      window.AuthModule = { recordScore: () => { throw new Error('score service unavailable'); }, getCurrentUser: () => null };
      (window as TelemetryWindow).simElapsed = 30;
      window.showGameOver!('You reached the end of the slope!');
      window.showGameOver!('You reached the end of the slope!');
    });
    await expect(page.locator('#gameOverOverlay')).toBeVisible();
    await expect(page.locator('#restartButton')).toBeInViewport();
    expect(await runEvents(page)).toEqual([]);
    await page.evaluate(() => {
      const events = (window as TelemetryWindow).runFunnelEvents!;
      window.firebaseModules = { logEvent: (name, params) => events.push({ name, params: params ?? {} }) };
      window.dispatchEvent(new Event('snowglider:auth-changed'));
      window.dispatchEvent(new Event('snowglider:auth-changed'));
    });
    expect((await runEvents(page)).map(e => e.name)).toEqual(['game_start', 'complete_run']);
    const completions = (await runEvents(page)).filter(e => e.name === 'complete_run');
    expect(completions).toHaveLength(1);
    expect(completions[0]?.params).toMatchObject({ time: 30, run_attempt: 'first', funnel_version: 2 });
  });
});

test('mobile telemetry separates steering touches and interruptions during play and before the recap', async ({ page, baseURL }, testInfo) => {
  test.skip(!['Mobile Safari', 'Android Chrome'].includes(testInfo.project.name), 'Portrait touch browsers.');
  test.setTimeout(120_000);
  await collectRunEvents(page);
  await mockFirebase(page, baseURL);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await gotoGame(page, '?intro=off');
  await page.locator('#startGameButton').tap();
  await waitForRun(page);

  // A tap can end between two physics samples. Observe native pad input
  // independently of how many frames the skier actually turns for.
  const { width, height } = page.viewportSize()!;
  await page.touchscreen.tap(width / 2, height / 2);
  expect(await page.evaluate(() => (window as TelemetryWindow).runFunnelEvents!
    .filter(e => e.name.startsWith('run_touch')).map(e => e.name))).toEqual(['run_touch']);
  await page.touchscreen.tap(width * 0.15, height / 2);

  const snapshots = await page.evaluate(() => {
    const events = (window as TelemetryWindow).runFunnelEvents!;
    const steps = () => events.map(e => e.name).filter(name => [
      'run_touch', 'run_touch_steer', 'run_hidden', 'run_resumed', 'game_over', 'result_hidden', 'result_shown',
    ].includes(name));
    function visibility(hidden: boolean) {
      if (hidden) {
        Object.defineProperty(document, 'hidden', { configurable: true, value: true });
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
      } else {
        Reflect.deleteProperty(document, 'hidden');
        Reflect.deleteProperty(document, 'visibilityState');
      }
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event(hidden ? 'pagehide' : 'pageshow'));
    }
    visibility(true);
    visibility(false);
    // Hide in the same task as impact so no animation frame or fallback
    // timer can reveal the recap between the crash and the interruption.
    window.testHooks!.debrisEnabled = true;
    window.showGameOver!('BANG!!! You hit a tree!');
    const preview = !!document.getElementById('skipCrash');
    visibility(true);
    const hidden = steps();
    visibility(false);
    return { preview, hidden, resumed: steps() };
  });
  expect(snapshots.preview).toBe(true);
  const hidden = ['run_touch', 'run_touch_steer', 'run_hidden', 'run_resumed', 'game_over', 'result_hidden'];
  expect(snapshots.hidden).toEqual(hidden);
  expect(snapshots.resumed).toEqual([...hidden, 'result_shown']);
  await expect(page.locator('#restartButton')).toBeVisible();
});

test('a crash shows the breakup before the compact recap and can be skipped', async ({ page, hasTouch, baseURL }, testInfo) => {
  test.skip(!['chromium', 'Mobile Safari', 'Android Chrome landscape'].includes(testInfo.project.name),
    'Keyboard, phone portrait and phone landscape.');
  test.setTimeout(120_000);
  await mockFirebase(page, baseURL);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const capture = testInfo.project.name === 'chromium';
  if (capture) await page.setViewportSize({ width: 375, height: 667 });
  await page.clock.install();
  await gotoGame(page, capture ? '?intro=off&eztrees=1' : '?intro=off');
  if (capture) {
    await page.waitForFunction(() => window.terrainMesh?.parent?.children.some(child => child.userData.forestPart === 'ezBranches'));
  }
  await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
  await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
  await activate(page.locator('#startGameButton'), hasTouch);
  await page.clock.runFor(50);
  await waitForRun(page);

  // Use the real scene, private animation loop and focus boundary. Recording
  // is optional, and the animation must work even when codecs are unavailable.
  await page.evaluate(() => {
    Object.defineProperty(window, 'MediaRecorder', { configurable: true, value: undefined });
    window.testHooks!.debrisEnabled = true;
    window.showGameOver!('BANG!!! You hit a tree!');
  });
  const skip = page.locator('#skipCrash');
  const restart = page.locator('#restartButton');
  const more = page.locator('#moreRunOptions');
  await expect(skip).toBeFocused();
  await expect(restart).toBeHidden();
  await expect(page.locator('#gameOverContent')).toBeHidden();
  await expect(page.locator('#hudLeft')).toBeHidden();
  await expect(page.locator('.touch-control:visible')).toHaveCount(0);
  await page.clock.fastForward(100);
  expect(await page.evaluate(() => window.testHooks!.isDebrisActive!())).toBe(true);
  await expect(restart).toBeHidden();
  if (hasTouch) await skip.tap();
  else {
    await page.keyboard.down('Enter');
    await page.keyboard.down('Enter'); // auto-repeat cannot trigger Restart
    await page.keyboard.up('Enter');
  }
  await expect(restart).toBeFocused();
  await expect(restart).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#gameOverDetail')).toHaveText('You hit a tree!');
  await expect(page.locator('#runProgress')).toBeVisible();
  await expectReplayPalette(page);
  await expect(page.locator('#crashOptions')).toBeHidden();
  await expect(page.locator('#crashShare')).toHaveCount(0);
  await expect(page.locator('#gameOverOverlay #leaderboard')).toBeHidden();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await activate(more, hasTouch);
  await expect(page.locator('#crashShare')).toBeVisible();
  await expect(page.locator('#dailyReturn')).toBeVisible();
  await expect(restart).toBeInViewport({ ratio: 1 });
  await activate(more, hasTouch);
  await expect(page.locator('#crashOptions')).toBeHidden();
  await activate(restart, hasTouch);
  await page.clock.runFor(50);
  await waitForRun(page);
  expect(await page.evaluate(() => window.testHooks!.isDebrisActive!())).toBe(false);
  await expect(page.locator('#gameCanvas')).toBeFocused();

  // Let the next impact play through. Step at a low frame rate so the render
  // signal, not the 2 s stalled-frame fallback, must reveal the button.
  await page.evaluate(() => window.showGameOver!('BANG!!! You hit a rock!'));
  for (let i = 0; i < 8; i++) await page.clock.fastForward(100);
  await expect(skip).toBeVisible();
  await expect(restart).toBeHidden();
  if (capture) await testInfo.attach('breakup', { body: await page.screenshot(), contentType: 'image/png' });
  for (let i = 0; i < 6; i++) await page.clock.fastForward(100);
  await expect(skip).toHaveCount(0);
  await expect(restart).toBeFocused();
  await expect(page.locator('#gameOverDetail')).toHaveText('You hit a rock!');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#crashShare')).toHaveCount(0);
  if (capture) {
    await testInfo.attach('crash-recap', { body: await page.screenshot(), contentType: 'image/png' });
    await restart.click();
    await page.clock.runFor(50);
    await waitForRun(page);
    await page.evaluate(() => window.showGameOver!('You hit a tree!'));
    // Only one RAF fires over the whole interval. The fallback must still work.
    await page.clock.fastForward(2100);
    await expect(skip).toHaveCount(0);
    await expect(restart).toBeFocused();
  }
});
