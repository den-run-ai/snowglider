import { test, expect } from '@playwright/test';
import { DIFFICULTY_STORAGE_KEY } from '../../src/difficulty.ts';
import { gotoGame, mockFirebase } from './helpers';

test('offline help opens the player guide and its Bunny link returns to the game', async ({ page, baseURL }, testInfo) => {
  await mockFirebase(page, baseURL);
  await gotoGame(page, '?intro=off');
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  // Give the player a different saved level so a plain home link cannot pass.
  await page.evaluate(key => localStorage.setItem(key, 'blue'), DIFFICULTY_STORAGE_KEY);
  await page.context().setOffline(true);

  // Never visit the guide online first. The worker must serve the guide itself,
  // even though its navigation fallback normally serves the game for deep links.
  await page.locator('#startHelpDetails > summary').click();
  await page.locator('#startHelpDetails a[href="/how-to-play/"]').click();
  await expect(page.locator('h1')).toHaveText(/How to play SnowGlider/i);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://snowglider.ai/how-to-play/');
  await expect(page.locator('#startGameButton')).toHaveCount(0);

  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await testInfo.attach(`player-guide-${width}`, { body: await page.screenshot({ fullPage: true }), contentType: 'image/png' });
  }
  await page.locator('a[href="/?play=bunny"]').click();
  await expect(page.locator('#difficultyPicker [data-difficulty="bunny"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#startGameButton')).toBeVisible();
});
