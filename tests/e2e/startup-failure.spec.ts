import type { Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { mockFirebase } from './helpers';

// A startup that fails reports why. Without a cause, one marker covers a browser
// that has no WebGL, a file that a newer release removed and an error in the game.
// Chromium and WebKit word a module that did not load differently.
type FailureWindow = Window & {
  startupEvents?: string[];
  rebuildFailures?: Record<string, unknown>[];
  blockWebGL?: boolean;
};

async function observeStartup(page: Page, graphics: boolean): Promise<void> {
  await mockFirebase(page);
  await page.addInitScript((withGraphics) => {
    const events: string[] = [];
    const failures: Record<string, unknown>[] = [];
    const target = window as FailureWindow;
    target.startupEvents = events;
    target.rebuildFailures = failures;
    // Localhost skips Analytics. Record at the boundary that production sends through.
    window.firebaseModules = { logEvent: (name, params) => {
      events.push(name);
      if (name === 'scene_rebuild_failed') failures.push(params ?? {});
    } };
    target.blockWebGL = !withGraphics;
    type GetContext = (this: HTMLCanvasElement, type: string, options?: unknown) => RenderingContext | null;
    const canvas = HTMLCanvasElement.prototype;
    const getContext = Reflect.get(canvas, 'getContext') as GetContext;
    const withoutWebGL: GetContext = function (type, options) {
      return target.blockWebGL && /webgl/i.test(type) ? null : getContext.call(this, type, options);
    };
    Reflect.set(canvas, 'getContext', withoutWebGL);
  }, graphics);
}

async function expectFailure(page: Page, cause: string, recovery: RegExp): Promise<void> {
  await page.goto('/index.html', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'error');
  await expect.poll(() => page.evaluate(() =>
    ((window as FailureWindow).startupEvents ?? []).filter(name => name.startsWith('startup_'))))
    .toEqual(['startup_failed', cause]);
  // The welcome screen stays up until the player asks to start.
  await expect(page.locator('#fatalErrorOverlay')).toHaveCount(0);
  await page.locator('#startGameButton').click();
  await expect(page.locator('#fatalErrorMessage')).toHaveText(recovery);
  await expect(page.locator('#fatalErrorReloadBtn')).toBeVisible();
  expect(await page.evaluate(() => (window as FailureWindow).rebuildFailures)).toEqual([]);
  expect(await page.evaluate(() => (window as FailureWindow).startupEvents ?? []))
    .not.toContain('game_start');
}

test.describe('startup failure cause', () => {
  test('a failed level change after Play identifies the destination without counting a start', async ({ page }) => {
    await observeStartup(page, true);
    await page.goto('/index.html?play=bunny', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
    await page.locator('#difficultyPicker [data-difficulty="expert"]').click();
    // The initial scene succeeded. Only the new renderer is unable to create a context.
    await page.evaluate(() => { (window as FailureWindow).blockWebGL = true; });
    await page.locator('#startGameButton').click();
    await expect(page.locator('#fatalErrorReloadBtn')).toBeVisible();
    expect(await page.evaluate(() => (window as FailureWindow).rebuildFailures)).toEqual([
      { difficulty: 'expert', reason: 'startup_no_graphics', funnel_version: 2 },
    ]);
    expect(await page.evaluate(() => ((window as FailureWindow).startupEvents ?? [])
      .filter(name => ['mountain_ready', 'play_requested', 'startup_failed', 'graphics_lost',
        'scene_rebuild_failed', 'game_start'].includes(name))))
      .toEqual(['mountain_ready', 'play_requested', 'scene_rebuild_failed']);
  });

  test('a browser without WebGL reports missing graphics', async ({ page }) => {
    await observeStartup(page, false);
    await expectFailure(page, 'startup_no_graphics', /couldn’t start the game’s 3D graphics/);
  });

  test('a game module that is gone reports a failed load', async ({ page }) => {
    await observeStartup(page, true);
    // A release replaces the hashed files that an earlier page still names.
    await page.route(/\/src\/snowglider\.ts(\?.*)?$/, route => route.fulfill({ status: 404, body: 'Not Found' }));
    await expectFailure(page, 'startup_load_failed', /Reload to start a new run/);
  });
});
