import type { Page } from '@playwright/test';
import type { Mesh, Object3D, WebGLRenderer } from 'three';
import { test, expect } from './fixtures';
import { gotoGame, startGame, type GameWindow } from './helpers';

// The outfit (src/wardrobe.ts): earned on the mountain, picked on the start
// screen, worn in the run. Automation wears the starting outfit and earns
// nothing unless a test opts in with window.testHooks.wardrobeEnabled, so every
// other spec keeps its scene. These tests opt in before the page's scripts run.

const KEY = 'snowgliderWardrobe';
const STARTING = { hat: 'classic', band: 'classic', eyewear: 'none', scarf: 'classic' };
const EVERYTHING = {
  v: 1,
  owned: ['hat:bobble', 'band:gold', 'eyewear:goggles', 'scarf:striped'],
  worn: { hat: 'bobble', band: 'gold', eyewear: 'goggles', scarf: 'striped' },
};
type Stored = { v: number; owned: string[]; worn: Record<string, string> };
type SceneWindow = GameWindow & { snowman: Object3D; renderer: WebGLRenderer; simElapsed?: number };

/** Seed the device once per page, and opt in to the wardrobe on every load. */
async function prepare(page: Page, options: { optIn: boolean; stored?: Stored; level?: string }): Promise<void> {
  await page.addInitScript(({ key, optIn, stored, level }) => {
    if (optIn) window.testHooks = { wardrobeEnabled: true };
    if (sessionStorage.getItem('wardrobeSeeded')) return;
    sessionStorage.setItem('wardrobeSeeded', '1');
    localStorage.setItem('snowgliderDifficulty', level);
    if (stored) localStorage.setItem(key, JSON.stringify(stored));
  }, { key: KEY, optIn: options.optIn, stored: options.stored ?? null, level: options.level ?? 'bunny' });
}

/** What the model in the scene wears, read from the scene itself: applyOutfit
 *  names each geometry it puts on ("hat:bobble"), and the model's own are unnamed. */
function worn(page: Page): Promise<{ outfit: Record<string, string>; pom: boolean; goggles: boolean; visible: boolean }> {
  return page.evaluate(() => {
    const { snowman } = window as unknown as SceneWindow;
    const parts = snowman.userData.parts as Record<string, Mesh>;
    const piece = (mesh: Mesh, fallback: string) => mesh.geometry.name.split(':')[1] ?? fallback;
    const goggles = !!snowman.getObjectByName('goggles');
    return {
      outfit: {
        hat: piece(parts.hatBase!, 'classic'),
        band: piece(parts.hatTop!, 'classic'),
        eyewear: goggles ? 'goggles' : 'none',
        scarf: piece(parts.scarf!, 'classic'),
      },
      pom: !!snowman.getObjectByName('hatPom'),
      goggles,
      visible: snowman.visible,
    };
  });
}

function stored(page: Page): Promise<Stored | null> {
  return page.evaluate(key => JSON.parse(localStorage.getItem(key) ?? 'null') as Stored | null, KEY);
}

/** End the run through the game's own result path, without waiting for a descent. */
async function endRun(page: Page, reason: string, seconds = 30): Promise<void> {
  await page.evaluate(([why, time, finish]) => {
    // Start the synthetic finish on a fresh clock. Slow software rendering
    // during setup may already have marked the previous run as compromised.
    if (why === finish) window.resetSnowman?.();
    (window as unknown as SceneWindow).simElapsed = time;
    window.showGameOver?.(why);
  }, [reason, seconds, FINISH] as const);
  await expect(page.locator('#gameOverOverlay')).toBeVisible();
}

const FINISH = 'You reached the end of the slope!';
const option = (page: Page, slot: string, item: string) =>
  page.locator(`#outfitPicker [data-slot="${slot}"][data-item="${item}"]`);

test('automation wears the starting outfit, earns nothing and stores nothing', async ({ page }) => {
  await prepare(page, { optIn: false, stored: EVERYTHING });
  await gotoGame(page);
  await page.locator('#outfitDetails > summary').click();
  await expect(page.locator('#outfitSummary')).toHaveText('0 of 4 earned');
  await expect(option(page, 'hat', 'classic')).toHaveAttribute('aria-checked', 'true');
  await expect(option(page, 'hat', 'bobble')).toHaveAttribute('aria-disabled', 'true');
  // Playwright treats aria-disabled as not clickable. A player can still click it.
  await option(page, 'hat', 'bobble').click({ force: true });
  await expect(option(page, 'hat', 'bobble')).toHaveAttribute('aria-checked', 'false');

  await startGame(page);
  expect(await worn(page)).toEqual({ outfit: STARTING, pom: false, goggles: false, visible: true });
  await endRun(page, FINISH);
  await expect(page.locator('#outfitNotice')).toHaveCount(0);
  expect(await stored(page)).toEqual(EVERYTHING);
});

test('the picker is keyboard-operable, shows how to earn locked pieces and dresses the run', async ({ page, browserName }) => {
  await prepare(page, { optIn: true, stored: { v: 1, owned: ['hat:bobble'], worn: STARTING } });
  await gotoGame(page);
  const summary = page.locator('#outfitDetails > summary');
  await expect(summary).toContainText('Outfit');
  await expect(page.locator('#outfitSummary')).toHaveText('1 of 4 earned');
  await expect(page.locator('#outfitPicker')).toBeHidden();

  // Open it from the keyboard. Start does not move out of reach.
  await summary.focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#outfitDetails')).toHaveAttribute('open', '');
  await expect(page.getByRole('radiogroup', { name: 'Hat', exact: true })).toBeVisible();
  for (const name of ['Hat', 'Hat band', 'Eyewear', 'Scarf']) {
    await expect(page.getByRole('radiogroup', { name, exact: true }).getByRole('radio')).toHaveCount(2);
  }
  await expect(page.locator('#startGameContainer')).toBeVisible();

  const scarf = option(page, 'scarf', 'striped');
  await expect(scarf).toHaveAccessibleName('Alpine blue scarf. Locked. Finish the Daily Mountain seven days in a row.');
  await expect(scarf.locator('.outfit-swatch')).toHaveCSS('background-image', 'none');
  await expect(scarf.locator('.outfit-swatch')).toHaveCSS('background-color', 'rgb(32, 106, 197)');

  // One tab stop per group, on the piece he wears. Arrow keys choose within it.
  const topHat = option(page, 'hat', 'classic');
  const bobble = option(page, 'hat', 'bobble');
  await expect(topHat).toHaveAttribute('tabindex', '0');
  await expect(bobble).toHaveAttribute('tabindex', '-1');
  if (browserName === 'chromium') {
    await page.keyboard.press('Tab');
    await expect(topHat).toBeFocused();
  } else {
    await topHat.focus();
  }
  await page.keyboard.press('ArrowRight');
  await expect(bobble).toBeFocused();
  await expect(bobble).toHaveAttribute('aria-checked', 'true');
  await expect(topHat).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('#gameAnnouncements')).toContainText('Bobble hat on for the next run.');
  expect((await stored(page))?.worn.hat).toBe('bobble');
  await page.keyboard.press('ArrowLeft');
  await expect(topHat).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('ArrowDown');
  await expect(bobble).toHaveAttribute('aria-checked', 'true');

  // A locked piece takes focus and says how to earn it, and stays unchosen.
  const band = option(page, 'band', 'classic');
  const gold = option(page, 'band', 'gold');
  await expect(gold).toHaveAccessibleName('Gold band. Locked. Outrun the avalanche to the finish.');
  await expect(gold.locator('.outfit-earn')).toHaveText('Outrun the avalanche to the finish');
  if (browserName === 'chromium') {
    await page.keyboard.press('Tab');
    await expect(band).toBeFocused();
  } else {
    await band.focus();
  }
  await page.keyboard.press('ArrowRight');
  await expect(gold).toBeFocused();
  await expect(gold).toHaveAttribute('aria-checked', 'false');
  await expect(band).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#gameAnnouncements')).toContainText('Gold band is locked.');
  await page.keyboard.press('Space');
  await expect(gold).toHaveAttribute('aria-checked', 'false');
  expect(await stored(page)).toEqual({ v: 1, owned: ['hat:bobble'], worn: { ...STARTING, hat: 'bobble' } });

  // The scene behind the menu was built before the pick. The run wears it.
  await startGame(page);
  expect(await worn(page)).toEqual({ outfit: { ...STARTING, hat: 'bobble' }, pom: true, goggles: false, visible: true });
});

test('the open picker fits desktop and phone widths and leaves Start in reach', async ({ page }) => {
  await prepare(page, { optIn: true, stored: { v: 1, owned: ['hat:bobble'], worn: STARTING } });
  const project = page.viewportSize();
  const sizes = [project, { width: 1280, height: 720 }, { width: 390, height: 664 }, { width: 320, height: 568 },
    { width: 568, height: 320 }].filter((size): size is { width: number; height: number } => size !== null);
  await gotoGame(page);
  await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
  await page.locator('#outfitDetails > summary').click();
  for (const size of sizes) {
    await page.setViewportSize(size);
    const label = `${size.width}x${size.height}`;
    const layout = await page.evaluate(() => {
      const card = document.querySelector<HTMLElement>('.start-dialog')!;
      const rect = (el: Element) => { const r = el.getBoundingClientRect(); return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }; };
      card.scrollTop = card.scrollHeight;
      const options = [...document.querySelectorAll('#outfitPicker .outfit-option')].map(rect);
      const summary = rect(document.querySelector('#outfitDetails > summary')!);
      const picker = rect(document.getElementById('outfitPicker')!);
      // What is left on screen with the card scrolled as far as it goes.
      const end = {
        card: rect(card), start: rect(document.getElementById('startGameButton')!),
        level: rect(document.getElementById('difficultyPicker')!),
      };
      card.scrollTop = 0;
      return {
        options, summary, picker, end, card: rect(card), start: rect(document.getElementById('startGameButton')!),
        overflowX: Math.max(card.scrollWidth - card.clientWidth, document.documentElement.scrollWidth - innerWidth),
        viewport: { width: innerWidth, height: innerHeight },
      };
    });
    expect(layout.overflowX, `${label}: no sideways scroll`).toBeLessThanOrEqual(0);
    expect(layout.options, label).toHaveLength(8);
    expect(layout.summary.height, `${label}: disclosure target`).toBeGreaterThanOrEqual(44);
    for (const box of layout.options) {
      expect(box.height, `${label}: option target height`).toBeGreaterThanOrEqual(44);
      expect(box.width, `${label}: option target width`).toBeGreaterThanOrEqual(44);
      expect(box.left, `${label}: option inside the card`).toBeGreaterThanOrEqual(layout.card.left - 0.5);
      expect(box.right, `${label}: option inside the card`).toBeLessThanOrEqual(layout.card.right + 0.5);
    }
    // With the card scrolled to its top, Start is whole and on screen.
    expect(layout.start.top, `${label}: Start on screen`).toBeGreaterThanOrEqual(0);
    expect(layout.start.bottom, `${label}: Start on screen`).toBeLessThanOrEqual(layout.viewport.height);
    expect(layout.start.height, `${label}: Start target`).toBeGreaterThanOrEqual(44);
    await expect(page.locator('#startGameButton'), label).toBeInViewport({ ratio: 1 });
    // The two-column desktop layout seats the open picker beside the play
    // controls, so no amount of scrolling takes the level picker or Start off
    // screen, and every piece shows at once at 1280x720.
    // Phones stack the picker under the play controls, and with locked pieces it
    // is taller than the room below Start (at 390x664, far more than Start's own
    // height), so there Start scrolls away with the last slots. Phones promise
    // only what is checked above: opening the picker leaves Start where it was.
    if (size.width >= 900 && size.height >= 600) {
      const top = Math.max(0, layout.end.card.top) - 0.5;
      const bottom = Math.min(layout.viewport.height, layout.end.card.bottom) + 0.5;
      for (const [name, box] of [['Start', layout.end.start], ['level picker', layout.end.level]] as const) {
        expect(box.top, `${label}: ${name} on screen at the end of the scroll`).toBeGreaterThanOrEqual(top);
        expect(box.bottom, `${label}: ${name} on screen at the end of the scroll`).toBeLessThanOrEqual(bottom);
      }
      for (const box of layout.options) {
        expect(box.top, `${label}: every piece on screen beside Start`).toBeGreaterThanOrEqual(top);
        expect(box.bottom, `${label}: every piece on screen beside Start`).toBeLessThanOrEqual(bottom);
      }
    }
  }
});

test('a Bunny finish earns the bobble hat, and Wear it dresses the next run', async ({ page }) => {
  await prepare(page, { optIn: true });
  await gotoGame(page);
  await startGame(page);
  expect(await worn(page)).toEqual({ outfit: STARTING, pom: false, goggles: false, visible: true });
  await endRun(page, FINISH);

  // One line and one button under the result line. Replay keeps the focus.
  const notice = page.getByRole('region', { name: 'New outfit piece' });
  await expect(notice).toBeVisible();
  await expect(notice.locator('p')).toHaveText('New: Bobble hat');
  await expect(page.locator('#gameOverContent #outfitNotice')).toHaveCount(1);
  await expect(page.locator('#gameOverActions #outfitNotice')).toHaveCount(0);
  await expect(page.locator('#restartButton')).toBeFocused();
  await expect(page.locator('#restartButton')).toBeInViewport({ ratio: 1 });
  await expect(page.locator('#gameAnnouncements')).toContainText('New outfit piece: Bobble hat.');
  expect(await stored(page)).toEqual({ v: 1, owned: ['hat:bobble'], worn: STARTING });
  const wear = page.getByRole('button', { name: 'Wear it', exact: true });
  await expect(wear).toHaveAttribute('aria-pressed', 'false');
  await expect(wear).toHaveAccessibleDescription('New: Bobble hat');
  expect((await wear.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // From the keyboard: put it on, take it off, put it on again.
  await wear.focus();
  await page.keyboard.press('Space');
  const wearing = page.getByRole('button', { name: 'Wearing it', exact: true });
  await expect(wearing).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#gameAnnouncements')).toContainText('Bobble hat on for the next run.');
  expect((await stored(page))?.worn.hat).toBe('bobble');
  await page.keyboard.press('Enter');
  await expect(wear).toHaveAttribute('aria-pressed', 'false');
  expect((await stored(page))?.worn.hat).toBe('classic');
  await page.keyboard.press('Enter');
  await expect(wearing).toHaveAttribute('aria-pressed', 'true');
  // The result behind the notice still shows the starting outfit he finished in.
  expect((await worn(page)).outfit).toEqual(STARTING);

  await page.locator('#restartButton').click();
  await page.waitForFunction(() => (window as GameWindow).gameActive === true);
  await expect(page.locator('#outfitNotice')).toHaveCount(0);
  expect(await worn(page)).toEqual({ outfit: { ...STARTING, hat: 'bobble' }, pom: true, goggles: false, visible: true });

  // He already owns it: the next finish says nothing, and a crash earns nothing.
  await endRun(page, FINISH);
  await expect(page.locator('#outfitNotice')).toHaveCount(0);
  await page.locator('#restartButton').click();
  await page.waitForFunction(() => (window as GameWindow).gameActive === true);
  await endRun(page, 'You hit a tree!');
  await expect(page.locator('#outfitNotice')).toHaveCount(0);
  expect(await stored(page)).toEqual({ v: 1, owned: ['hat:bobble'], worn: { ...STARTING, hat: 'bobble' } });

  // A later visit keeps it, and the picker shows it chosen.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#outfitSummary')).toHaveText('1 of 4 earned');
  await page.locator('#outfitDetails > summary').click();
  await expect(option(page, 'hat', 'bobble')).toHaveAttribute('aria-checked', 'true');
  await expect(option(page, 'hat', 'bobble')).not.toHaveAttribute('aria-disabled', 'true');
});

test('a practice seed earns nothing', async ({ page }) => {
  await prepare(page, { optIn: true });
  await gotoGame(page, '?seed=1234');
  await startGame(page);
  await endRun(page, FINISH);
  await expect(page.locator('#outfitNotice')).toHaveCount(0);
  expect(await stored(page)).toBeNull();
});

test.describe('rendering cost @chromium', () => {
  test.skip(({ browserName, isMobile }) => browserName !== 'chromium' || isMobile, 'renderer counts use desktop Chromium');

  test('every piece worn adds no shader program or texture, and a wipeout carries them', async ({ page }) => {
    // Own everything, wear nothing yet: the first run measures the starting outfit.
    await prepare(page, { optIn: true, stored: { ...EVERYTHING, worn: STARTING }, level: 'blue' });
    await page.setViewportSize({ width: 1280, height: 720 });
    await gotoGame(page);
    await page.evaluate(() => { window.testHooks!.debrisEnabled = true; });
    await startGame(page);
    /** Hold the rider at the gate and read the renderer over a few warm frames. */
    const measure = () => page.evaluate(async () => {
      const w = window as unknown as SceneWindow;
      w.gameActive = false;
      const peak = { calls: 0, geometries: 0, textures: 0, programs: 0 };
      for (let i = 0; i < 8; i++) {
        await new Promise(resolve => requestAnimationFrame(resolve));
        w.renderer.render(w.snowman.parent!, (window as unknown as { camera: import('three').Camera }).camera);
        const { info } = w.renderer;
        peak.calls = Math.max(peak.calls, info.render.calls);
        peak.geometries = Math.max(peak.geometries, info.memory.geometries);
        peak.textures = Math.max(peak.textures, info.memory.textures);
        peak.programs = Math.max(peak.programs, info.programs?.length ?? 0);
      }
      return peak;
    });
    const before = await measure();

    // Put everything on through the stored choice, as the picker does, and reset.
    await page.evaluate(([key, value]) => localStorage.setItem(key, value), [KEY, JSON.stringify(EVERYTHING)] as const);
    await page.evaluate(() => window.resetSnowman?.());
    expect(await worn(page)).toEqual({ outfit: EVERYTHING.worn, pom: true, goggles: true, visible: true });
    const after = await measure();
    console.log('[wardrobe:render]', JSON.stringify({ before, after }));
    expect(after.programs, 'compiled shader programs').toBe(before.programs);
    expect(after.textures, 'live textures').toBe(before.textures);
    // The pom-pom and the goggles are one merged mesh each. Every other piece
    // replaces geometry on a mesh he already had.
    expect(after.geometries - before.geometries, 'live geometries').toBe(2);
    // Two draws, plus the passes that repeat them (the pom-pom casts a shadow).
    expect(after.calls - before.calls, 'draw calls').toBeLessThanOrEqual(8);

    // A crash breaks him apart with the new pieces on the head fragment.
    await page.evaluate(() => {
      (window as GameWindow).gameActive = true;
      window.showGameOver?.('You hit a tree!');
    });
    await expect.poll(() => page.evaluate(() => window.testHooks?.isDebrisActive?.() ?? false)).toBe(true);
    const fragments = await page.evaluate(() => {
      const { snowman } = window as unknown as SceneWindow;
      const names: string[] = [];
      for (const root of snowman.parent!.children) {
        if (root === snowman) continue;
        root.traverse(part => { if (part.name === 'hatPom' || part.name === 'goggles') names.push(part.name); });
      }
      return { names: names.sort(), hidden: !snowman.visible };
    });
    expect(fragments).toEqual({ names: ['goggles', 'hatPom'], hidden: true });

    // Taking it all off after the wipeout frees the two extra pieces.
    await page.evaluate(([key, value]) => localStorage.setItem(key, value),
      [KEY, JSON.stringify({ ...EVERYTHING, worn: STARTING })] as const);
    await page.evaluate(() => window.resetSnowman?.());
    expect(await worn(page)).toEqual({ outfit: STARTING, pom: false, goggles: false, visible: true });
    // (The wipeout's own powder may compile a program, so only geometry is compared.)
    const undressed = await measure();
    expect(undressed.geometries, 'live geometries after undressing').toBe(before.geometries);
  });
});
