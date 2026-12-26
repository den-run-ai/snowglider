import { test, expect } from './fixtures';
import type { Page } from '@playwright/test';
import type { Camera } from '../../src/camera.js';
import type * as THREE from 'three';
import { gotoGame, startGame, getControls } from './helpers';

// The avalanche view (src/camera-avalanche.ts): hold-to-look-back from the keyboard
// and the camera tray, and the one glance back when the slab breaks. These drive the
// real page through real input; the framing math itself is unit-tested headlessly in
// tests/camera-avalanche-tests.js.

type ViewWindow = Window & {
  cameraManager: Camera;
  camera: THREE.PerspectiveCamera;
  pos: { x: number; y: number; z: number };
  avalanche: { triggerDistance: number; enabled: boolean; active: boolean };
  avalancheTriggered: boolean;
  gameActive: boolean;
  simElapsed: number;
  __lookPeak?: number;
};

/** Camera state the assertions read: how far the look-back has swung, and where the
 *  camera sits and faces relative to the rider (who skis toward -z). */
function view(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as ViewWindow;
    // The camera looks down its own -z axis: column 2 of its world matrix, negated.
    const forwardZ = -w.camera.matrixWorld.elements[10];
    return {
      weight: w.cameraManager.getLookBackWeight(),
      held: w.cameraManager.isLookingBack(),
      mode: w.cameraManager.mode,
      cameraAheadOfRider: w.camera.position.z < w.pos.z,
      facingUphill: forwardZ > 0,
    };
  });
}

/** Start a run on `level`. `parked` holds Brake so the rider stays near the start: the
 *  view tests take a while under software rendering and must not end on a tree. */
async function startOn(page: Page, level: string, parked = false) {
  await gotoGame(page, '?intro=off');
  await page.locator(`[data-difficulty="${level}"]`).first().click();
  await startGame(page);
  if (parked) await page.keyboard.down('ArrowDown');
  await page.waitForFunction(() => (window as unknown as ViewWindow).simElapsed > 0.3);
}

test.describe('avalanche view', () => {
  test('holding B looks back up the hill and letting go returns', async ({ page }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await startOn(page, 'blue', true);

    const before = await view(page);
    expect(before.weight).toBe(0);
    expect(before.cameraAheadOfRider, 'the normal view trails the rider').toBe(false);
    await expect(page.locator('#cameraLookBackBtn')).toHaveAttribute('aria-pressed', 'false');

    await page.keyboard.down('b');
    await expect.poll(async () => (await view(page)).weight, { timeout: 15_000 }).toBe(1);
    const looking = await view(page);
    expect(looking.cameraAheadOfRider, 'held: the camera is ahead of the rider').toBe(true);
    expect(looking.facingUphill, 'held: it faces back up the hill').toBe(true);
    await expect(page.locator('#cameraLookBackBtn')).toHaveAttribute('aria-pressed', 'true');

    // Looking back is a view, not an input: nothing is steered, and steering still works.
    expect(await getControls(page)).toMatchObject({ left: false, right: false, up: false, down: true, jump: false });
    await page.keyboard.down('ArrowLeft');
    expect((await getControls(page))?.left).toBe(true);
    await page.keyboard.up('ArrowLeft');
    expect((await view(page)).held, 'steering does not drop a deliberate look back').toBe(true);

    await page.keyboard.up('b');
    await expect.poll(async () => (await view(page)).weight, { timeout: 15_000 }).toBe(0);
    const after = await view(page);
    expect(after.cameraAheadOfRider, 'released: back behind the rider').toBe(false);
    expect(after.facingUphill).toBe(false);
    await expect(page.locator('#cameraLookBackBtn')).toHaveAttribute('aria-pressed', 'false');

    // Losing the window while B is down releases it (no stuck reverse view).
    await page.keyboard.down('b');
    await expect.poll(async () => (await view(page)).held).toBe(true);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    await expect.poll(async () => (await view(page)).weight, { timeout: 15_000 }).toBe(0);
    await page.keyboard.up('b');

    // A camera change while B is still down drops the look back in the camera;
    // the tray button must not go on showing it as held.
    await page.keyboard.down('b');
    await expect(page.locator('#cameraLookBackBtn')).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('v');
    expect((await view(page)).held, 'a mode change drops the look back').toBe(false);
    await expect(page.locator('#cameraLookBackBtn')).toHaveAttribute('aria-pressed', 'false');
    await page.keyboard.up('b');
    expect(errors).toEqual([]);
  });

  test('the camera tray button holds the look back, and only where manual view controls work', async ({ page }) => {
    test.setTimeout(120_000);
    // Keep the live input handlers and renderer, but only draw the frames
    // under test. Otherwise a software renderer spends most of the timeout
    // running the mountain while Playwright interacts with the tray.
    await page.addInitScript(() => {
      localStorage.setItem('snowglider.panelPinned.cameraControls', 'true');
      localStorage.setItem('snowgliderDifficulty', 'bunny');
    });
    await page.clock.install();
    await gotoGame(page, '?intro=off');
    await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 1000));
    await page.locator('#startGameButton').click();
    await page.clock.runFor(50);
    expect(await page.evaluate(() => (window as unknown as ViewWindow).gameActive)).toBe(true);
    await page.keyboard.down('ArrowDown');

    // A sweep takes under 300 ms of camera updates. Allow spare frames
    // for the renderer to skip a tick when switching views.
    const sweep = async (target: 0 | 1) => {
      let weight = -1;
      for (let i = 0; i < 8 && weight !== target; i++) {
        await page.clock.fastForward(100);
        weight = (await view(page)).weight;
      }
      expect(weight).toBe(target);
    };
    if (await page.locator('#toggleCamera').getAttribute('aria-expanded') !== 'true') {
      await page.locator('#toggleCamera').click();
    }
    const button = page.locator('#cameraLookBackBtn');
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    await expect(button).toHaveText('Hold to look back');
    await expect(button).toHaveCSS('touch-action', 'none');

    const box = (await button.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    await sweep(1);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    expect((await view(page)).facingUphill).toBe(true);
    // Sliding off the button keeps the hold (pointer capture); letting go releases it.
    await page.mouse.move(box.x + box.width / 2, box.y - 80);
    expect((await view(page)).held).toBe(true);
    await page.mouse.up();
    await sweep(0);
    await expect(button).toHaveAttribute('aria-pressed', 'false');

    // First Person and the two cinematic cameras own their framing: the button is
    // disabled with the other manual view controls and B does nothing.
    for (const mode of ['firstPerson', 'cameraman', 'drone']) {
      await page.locator(`[data-cam-mode="${mode}"]`).click();
      await expect.poll(async () => (await view(page)).mode).toBe(mode);
      await expect(button).toBeDisabled();
      await page.keyboard.down('b');
      for (let i = 0; i < 3; i++) await page.clock.fastForward(100);
      const state = await view(page);
      expect(state.held, `${mode}: B is ignored`).toBe(false);
      expect(state.weight).toBe(0);
      await page.keyboard.up('b');
    }

    // A look back held in Orbit is dropped by a mode change, not carried into the next view.
    await page.locator('[data-cam-mode="orbit"]').click();
    await expect(button).toBeEnabled();
    await page.keyboard.down('b');
    await sweep(1);
    await page.keyboard.press('v');
    const switched = await view(page);
    expect(switched.mode).toBe('firstPerson');
    expect(switched.weight, 'a mode change drops the look back').toBe(0);
    await page.keyboard.up('b');
  });

  test('a held look back does not survive a reset', async ({ page }) => {
    test.setTimeout(120_000);
    await startOn(page, 'blue', true);
    await page.keyboard.down('b');
    await expect.poll(async () => (await view(page)).weight, { timeout: 15_000 }).toBe(1);
    await page.locator('#resetBtn').click();
    await expect.poll(async () => (await view(page)).weight).toBe(0);
    const reset = await view(page);
    expect(reset.held).toBe(false);
    expect(reset.cameraAheadOfRider, 'the new run starts on the normal view').toBe(false);
    await page.keyboard.up('b');
    await expect(page.locator('#cameraLookBackBtn')).toHaveCount(1);
  });

  // The release glance moves the camera on its own, so automation does not get it
  // unless a test asks: every other suite and render scenario keeps its framing.
  for (const optIn of [false, true]) {
    test(`the slab breaking ${optIn ? 'glances back once when a test opts in' : 'does not move the camera under automation'}`, async ({ page }) => {
      test.setTimeout(150_000);
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await startOn(page, 'blue');
      await page.evaluate((glance) => {
        const w = window as unknown as ViewWindow;
        // Set after the game is built: a rebuild (level change) clears window.testHooks.
        if (glance) (window.testHooks ??= {}).avalancheGlanceEnabled = true;
        // An open slope: the glance is skipped when a tree or rock is close ahead (the
        // unit suite covers that), and a coasting rider must not end the run on one.
        window.treePositions?.splice(0);
        window.rockPositions?.splice(0);
        // Record the furthest the camera swings, every frame, so a short glance cannot
        // fall between two polls. Then let the real loop break the slab a few metres on.
        w.__lookPeak = 0;
        const sample = () => {
          w.__lookPeak = Math.max(w.__lookPeak ?? 0, w.cameraManager.getLookBackWeight());
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        w.avalanche.triggerDistance = 3;
      }, optIn);
      await page.waitForFunction(() => (window as unknown as ViewWindow).avalancheTriggered === true, null, { timeout: 60_000 });
      const releasedAt = await page.evaluate(() => (window as unknown as ViewWindow).simElapsed);
      // The slide is announced by one compact strip; nothing tints the scene or the HUD.
      await expect(page.locator('#avalancheBanner #avalancheMeter')).toBeVisible();
      await expect(page.locator('#avalancheVignette')).toHaveCount(0);
      const strip = await page.locator('#avalancheBanner').boundingBox();
      expect(strip?.height ?? 99, 'the warning is one compact row').toBeLessThan(40);
      // The offer lapses 1.2 s after the release and a glance lasts under 0.9 s, so
      // 2.2 s of run time (or the run ending first) covers the whole window.
      const windowOver = () => page.waitForFunction(start => {
        const w = window as unknown as ViewWindow;
        return w.simElapsed > start + 2.2 || w.gameActive === false;
      }, releasedAt, { timeout: 60_000 });

      if (optIn) {
        await expect.poll(() => page.evaluate(() => (window as unknown as ViewWindow).__lookPeak ?? 0),
          { timeout: 30_000, message: 'the camera glanced back' }).toBeGreaterThan(0.5);
        // ...and came back on its own.
        await expect.poll(async () => (await view(page)).weight, { timeout: 30_000 }).toBe(0);
        const returned = await view(page);
        expect(returned.held, 'a glance is not a held look back').toBe(false);
        expect(returned.cameraAheadOfRider).toBe(false);
        // One glance per slide: nothing further happens.
        await page.evaluate(() => { (window as unknown as ViewWindow).__lookPeak = 0; });
        await windowOver();
        expect(await page.evaluate(() => (window as unknown as ViewWindow).__lookPeak)).toBe(0);
      } else {
        await windowOver();
        expect(await page.evaluate(() => (window as unknown as ViewWindow).__lookPeak),
          'no glance under automation').toBe(0);
      }
      expect(errors).toEqual([]);
    });
  }
});
