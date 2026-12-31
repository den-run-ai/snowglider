import type { Locator, Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { expectReplayPalette, gotoGame, mockFirebase, type GameWindow } from './helpers';

// The finish arrival (src/game/finish-arrival.ts, src/ui/arrival-preview.ts)
// is off under automation, like the intro, debris and sound effects. These
// tests opt in with window.testHooks.arrivalEnabled and drive the real scene,
// the real result dialog and the arrival's own frame loop on a controlled clock.

type ArrivalWindow = GameWindow & {
  simElapsed?: number;
  avalanche?: import('../../src/avalanche.js').AvalancheSystem;
  avalancheTriggered?: boolean;
  velocity?: { x: number; z: number };
  snowman?: { position: { x: number; y: number; z: number; set(x: number, y: number, z: number): void } };
};
type Scene = { active: boolean; riderZ: number; riderX: number; runZ: number; runX: number };

const LINE_Z = -195.05;

async function activate(control: Locator, hasTouch: boolean): Promise<void> {
  if (hasTouch) await control.tap();
  else await control.click();
}

async function waitForRun(page: Page): Promise<void> {
  await page.waitForFunction(() => (window as ArrivalWindow).gameActive === true
    && ((window as ArrivalWindow).simElapsed ?? 0) > 0);
  await expect(page.locator('#startGameContainer')).toBeHidden();
}

/** End the live run as the step that crosses the line does: the rider posed
 *  just past the arch with his speed, the run clock at `seconds`. */
async function crossTheLine(page: Page, seconds: number, z = LINE_Z): Promise<void> {
  await page.evaluate(async ({ seconds, z }) => {
    const path = '/src/mountains/terrain.ts';
    const { getTerrainHeight } = await import(path) as typeof import('../../src/mountains/terrain.js');
    const game = window as ArrivalWindow;
    window.testHooks!.arrivalEnabled = true;
    game.pos!.x = 0;
    game.pos!.z = z;
    game.pos!.y = getTerrainHeight(0, z);
    game.velocity!.x = 0;
    game.velocity!.z = -6;
    game.snowman!.position.set(game.pos!.x, game.pos!.y, game.pos!.z);
    game.simElapsed = seconds;
    window.showGameOver!('You reached the end of the slope!');
  }, { seconds, z });
}

function scene(page: Page): Promise<Scene> {
  return page.evaluate(() => {
    const game = window as ArrivalWindow;
    return {
      active: window.testHooks!.isArrivalActive!(),
      riderX: game.snowman!.position.x, riderZ: game.snowman!.position.z,
      runX: game.pos!.x, runZ: game.pos!.z,
    };
  });
}

/** One arrival frame per call: a tenth of a second of the animation. */
async function play(page: Page, tenths: number): Promise<void> {
  for (let i = 0; i < tenths; i++) await page.clock.fastForward(100);
}

test('a finish plays the arrival before the compact recap and can be skipped', async ({ page, hasTouch, baseURL }, testInfo) => {
  test.skip(!['chromium', 'Mobile Safari', 'Android Chrome landscape'].includes(testInfo.project.name),
    'Keyboard, phone portrait and phone landscape.');
  test.setTimeout(180_000);
  await mockFirebase(page, baseURL);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const capture = testInfo.project.name === 'chromium';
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

  const overlay = page.locator('#gameOverOverlay');
  const skip = page.locator('#skipArrival');
  const restart = page.locator('#restartButton');
  const more = page.locator('#moreRunOptions');
  const board = page.locator('#arrivalTime');

  // First finish: the scene stays clear while he stops, and a press skips it.
  await page.evaluate(() => {
    const game = window as ArrivalWindow;
    game.avalanche!.trigger(game.pos!);
    game.avalancheTriggered = true;
  });
  await crossTheLine(page, 25);
  expect(await page.evaluate(() => {
    const game = window as ArrivalWindow;
    return game.avalanche!.active || game.avalancheTriggered;
  }), 'a live slide is cleared before the arrival camera turns uphill').toBe(false);
  await expect(overlay).toHaveClass(/showing-arrival/);
  await expect(skip).toBeFocused();
  await expect(restart).toBeHidden();
  await expect(page.locator('#gameOverContent')).toBeHidden();
  await expect(page.locator('#hudLeft')).toBeHidden();
  await expect(page.locator('.touch-control:visible')).toHaveCount(0);
  await expect(board).toBeHidden();
  await play(page, 3);
  let now = await scene(page);
  expect(now.active).toBe(true);
  expect(now.riderZ, 'he slides on past the line, on the rendered snow').toBeLessThan(LINE_Z - 0.5);
  expect(now.riderZ).toBeGreaterThan(-200);
  expect([now.runX, now.runZ], 'the recorded run position stays at the line').toEqual([0, LINE_Z]);
  if (!hasTouch) {
    // A steering key still held from the run, or pressed in the first moment,
    // must not throw the arrival away.
    await page.keyboard.down('ArrowLeft');
    await page.keyboard.up('ArrowLeft');
    await expect(skip).toBeVisible();
    await expect(restart).toBeHidden();
  }
  await play(page, 4);
  await expect(skip).toBeVisible();
  if (hasTouch) await overlay.tap({ position: { x: 40, y: 120 } });
  else {
    await page.keyboard.down('ArrowLeft');
    await page.keyboard.down('ArrowLeft'); // auto-repeat cannot trigger Restart
    await page.keyboard.up('ArrowLeft');
  }
  await expect(skip).toHaveCount(0);
  await expect(restart).toBeFocused();
  await expect(restart).toBeInViewport({ ratio: 1 });
  await expect(overlay).toHaveClass(/arrival-result/);
  await expectReplayPalette(page);
  await expect(page.locator('#courseResult')).toContainText('25.00s');
  await expect(page.locator('#resultSplitTable')).toBeHidden();
  await expect(page.locator('#gameOverOverlay #leaderboard')).toBeHidden();
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  expect((await scene(page)).active, 'he keeps celebrating behind the recap').toBe(true);

  // Everything the full result offers is one control away.
  await activate(more, hasTouch);
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#resultSplitTable')).toBeVisible();
  await expect(page.locator('#shareResultBtn')).toBeVisible();
  await expect(page.locator('#dailyReturn')).toBeVisible();
  await expect(page.locator('#gameOverOverlay #leaderboard')).toBeVisible();
  await expect(page.locator('#finishDifficultyPicker')).toBeVisible();
  await expect(restart).toBeInViewport({ ratio: 1 });
  if (capture) await testInfo.attach('arrival-options', { body: await page.screenshot(), contentType: 'image/png' });
  await activate(more, hasTouch);
  await expect(page.locator('#resultSplitTable')).toBeHidden();

  // Restart while he is still celebrating: the new run owns the rider at once.
  await activate(restart, hasTouch);
  await page.clock.runFor(50);
  await waitForRun(page);
  now = await scene(page);
  expect(now.active).toBe(false);
  expect(now.riderZ, 'the rider is back on the start with the run').toBeCloseTo(now.runZ, 1);
  expect(now.runZ).toBeGreaterThan(-60);
  await expect(board).toHaveCount(0);
  await expect(more).toHaveCount(0);
  await expect(overlay).not.toHaveClass(/arrival-result|options-open/);
  await expect(page.locator('#gameCanvas')).toBeFocused();

  // Second finish, faster: let it play. The time lands, then the recap.
  await crossTheLine(page, 20);
  await expect(skip).toBeFocused();
  await play(page, 12);
  await expect(board).toBeHidden();
  await play(page, 5);
  await expect(board).toBeVisible();
  await expect(board).toContainText('20.00s');
  await expect(board).toContainText(/new best/i);
  await expect(board).toHaveAttribute('aria-hidden', 'true');
  await expect(skip).toBeVisible();
  await expect(restart).toBeHidden();
  await play(page, 6);
  if (capture) await testInfo.attach('arrival', { body: await page.screenshot(), contentType: 'image/png' });
  await play(page, 10);
  await expect(skip).toHaveCount(0);
  await expect(restart).toBeFocused();
  await expect(restart).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#courseResult')).toContainText('20.00s');
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  now = await scene(page);
  expect(now.active).toBe(true);
  expect(now.riderZ).toBeGreaterThan(-200);
  expect([now.runX, now.runZ]).toEqual([0, LINE_Z]);
  if (capture) await testInfo.attach('arrival-recap', { body: await page.screenshot(), contentType: 'image/png' });
  await play(page, 20);
  expect((await scene(page)).active, 'the animation ends by itself').toBe(false);
  await expect(board).toBeVisible();
  await expect(restart).toBeFocused();

  // Reduced motion: no stop, no swing, no board. The compact recap at once.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await activate(restart, hasTouch);
  await page.clock.runFor(50);
  await waitForRun(page);
  await crossTheLine(page, 30);
  await expect(skip).toHaveCount(0);
  await expect(restart).toBeFocused();
  await expect(overlay).toHaveClass(/arrival-result/);
  await expect(page.locator('#courseResult')).toContainText('30.00s');
  await expect(board).toBeHidden();
  now = await scene(page);
  expect(now.active).toBe(false);
  expect([now.riderX, now.riderZ], 'he stands where he crossed').toEqual([0, LINE_Z]);

  // A crash keeps its own recap. The arrival belongs to a finish only.
  await activate(restart, hasTouch);
  await page.clock.runFor(50);
  await waitForRun(page);
  await page.evaluate(() => window.showGameOver!('BANG!!! You hit a tree!'));
  await expect(restart).toBeFocused();
  await expect(overlay).not.toHaveClass(/arrival-result/);
  await expect(board).toHaveCount(0);
  expect((await scene(page)).active).toBe(false);
});
