import { test, expect, type Page } from '@playwright/test';
import { gotoGame, mockFirebase, type GameWindow } from './helpers';
import { canonicalLayouts, layoutFingerprint } from '../helpers/course-layout';

test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

type ReplayWindow = GameWindow & { simElapsed?: number; replayModes?: unknown[] };

async function verifyRun(page: Page, tier: keyof typeof canonicalLayouts, label: string): Promise<void> {
  await page.clock.runFor(50);
  expect(await page.evaluate(() => (window as ReplayWindow).gameActive)).toBe(true);
  expect(await page.evaluate(() => (window as ReplayWindow).simElapsed ?? 0)).toBeGreaterThan(0);
  await expect(page.locator('#startGameContainer')).toBeHidden();
  await expect(page.locator('#levelValue')).toContainText(label);
  // A production optimizer once removed unused RNG draws, moving the ranked
  // obstacles relative to source. Verify every collider in the actual bundle.
  const { trees, rocks } = await page.evaluate(() => ({ trees: window.treePositions!, rocks: window.rockPositions! }));
  expect(layoutFingerprint(trees, rocks), `${tier}: bundled collision field`).toEqual(canonicalLayouts[tier]);
}

// This runs against dist, including the real service worker and hashed chunks.
// It imports no source modules in the browser: selection, navigation, scene
// startup and HUD must all agree in the actual production module graph.
test('production touch replay changes all four levels through either result selector', async ({ page, baseURL }) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  let navigations = 0;
  page.on('domcontentloaded', () => { navigations++; });
  await page.clock.install({ time: new Date('2026-01-01T00:00:00Z') });
  await mockFirebase(page, baseURL);
  await page.addInitScript(() => {
    const modes: unknown[] = [];
    (window as ReplayWindow).replayModes = modes;
    window.firebaseModules = {
      logEvent: (name, params) => {
        if (name === 'replay_first_frame') modes.push(params?.run_mode);
      },
    };
  });
  await gotoGame(page, '?intro=off');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  expect(await page.locator('script[type="module"][src^="/assets/"]').count()).toBeGreaterThan(0);
  await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
  // Real callbacks with a controlled clock prevent software-rendering stalls
  // from hiding the ranked result controls required for the following swaps.
  const now = await page.evaluate(() => Date.now());
  await page.clock.pauseAt(new Date(now + 1000));
  await page.locator('#startGameButton').tap();
  await verifyRun(page, 'bunny', 'Bunny');

  for (const [tier, label, selector] of [
    ['blue', 'Blue', '#finishDifficultyPicker [data-difficulty="blue"]'],
    ['black', 'Black', '#leaderboard [data-leaderboard-tier="black"]'],
    ['expert', 'Expert', '#finishDifficultyPicker [data-difficulty="expert"]'],
    ['bunny', 'Bunny', '#leaderboard [data-leaderboard-tier="bunny"]'],
  ] as const) {
    // End a real started run, without depending on random crash locations.
    await page.evaluate(() => window.showGameOver!('Tree Collision'));
    await expect(page.locator('#gameOverOverlay')).toBeVisible();
    if (selector.startsWith('#leaderboard')) await page.locator('#moreRunOptions').tap();
    await page.locator(selector).tap();
    if (selector.startsWith('#finishDifficultyPicker')) await page.locator('#moreRunOptions').tap();
    await expect(page.locator(`#finishDifficultyPicker [data-difficulty="${tier}"]`))
      .toHaveAttribute('aria-checked', 'true');
    await expect(page.locator(`#leaderboard [data-leaderboard-tier="${tier}"]`))
      .toHaveAttribute('aria-pressed', 'true');
    const previousNavigations = navigations;
    await page.locator('#restartButton').tap();
    await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
    await verifyRun(page, tier, label);
    await expect(page.locator('#gameCanvas canvas')).toHaveCount(1);
    await expect(page.locator('#cameraControls')).toHaveCount(1);
    await expect(page.locator('#gameOverOverlay')).toHaveCount(1);
    expect(navigations, 'one tap changes the level without another Start or page load')
      .toBe(previousNavigations);
    expect(new URL(page.url()).searchParams.has('play')).toBe(false);
  }

  await page.evaluate(() => window.showGameOver!('Tree Collision'));
  const previousNavigations = navigations;
  await page.locator('#restartButton').tap();
  await page.clock.runFor(50);
  await expect(page.locator('#gameOverOverlay')).toBeHidden();
  expect(await page.evaluate(() => (window as ReplayWindow).gameActive)).toBe(true);
  expect(await page.evaluate(() => (window as ReplayWindow).simElapsed ?? 0)).toBeGreaterThan(0);
  await expect(page.locator('#levelValue')).toContainText('Bunny');
  expect(navigations, 'same-level replay remains immediate').toBe(previousNavigations);
  // Take the real post-crash shortcut to today's course. The device record
  // requires a valid daily finish, never the preceding regular crash or retry.
  await page.evaluate(() => {
    (window as ReplayWindow).pos!.z = -123;
    window.showGameOver!('BANG!!! You hit a tree!');
  });
  await expect(page.locator('#runProgress')).toContainText('60% down');
  await expect(page.locator('#runProgress')).toContainText('2/3 checkpoints');
  await expect(page.locator('.run-progress-tip')).toHaveCount(1);
  await expect(page.locator('#playDailyMountain')).toBeHidden();
  await page.locator('#moreRunOptions').tap();
  await expect(page.locator('#playDailyMountain')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('.daily-streak')).toContainText('start a streak');
  await page.locator('#playDailyMountain').tap();
  await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
  await page.clock.runFor(50);
  expect(await page.evaluate(() => (window as ReplayWindow).gameActive)).toBe(true);
  expect(new URL(page.url()).searchParams.get('daily')).toBe('2026-01-01');
  expect(await page.evaluate(() => (window as ReplayWindow).replayModes))
    .toEqual(['regular', 'regular', 'regular', 'regular', 'regular', 'daily']);
  expect(new URL(page.url()).searchParams.get('level')).toBe('bunny');
  expect(await page.evaluate(() => window.__snowgliderGetRunStamp!())).toMatchObject({ practice: true, nonce: 0 });
  await expect(page.locator('#dailyReturn')).toHaveCount(0);
  await page.evaluate(() => {
    (window as ReplayWindow).simElapsed = 40;
    window.showGameOver!('You reached the end of the slope!');
  });
  await expect(page.locator('.daily-streak')).toContainText('1-day streak');
  await expect(page.locator('#playDailyMountain')).toBeHidden();
  await expect(page.locator('#saveScoreButton')).toHaveCount(0);
  await expect(page.locator('#restartButton')).toBeInViewport();
  expect(navigations).toBe(1);
  expect(errors).toEqual([]);
});
