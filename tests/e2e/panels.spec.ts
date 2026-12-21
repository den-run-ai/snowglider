import { type Locator, type Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { getPos, gotoGame, mockFirebase, startGame, waitForDownhillTravel, type GameWindow } from './helpers';

const panels = [
  { container: '#controlsInfo', header: '#controlsHeader', toggle: '#toggleControls', content: 'controlsContent' },
  { container: '#gameStatsContainer', header: '#gameStatsHeader', toggle: '#toggleStats', content: 'gameStatsContent' },
  { container: '#cameraControls', header: '#cameraControlsHeader', toggle: '#toggleCamera', content: 'cameraControlsContent' },
] as const;

async function openPausedGame(page: Page, playerScene = false, layoutPins = true): Promise<void> {
  if (playerScene) {
    await page.addInitScript(() => Object.defineProperty(navigator, 'webdriver', { get: () => false }));
    await page.emulateMedia({ reducedMotion: 'reduce' });
  }
  await gotoGame(page, playerScene ? '?eztrees=1' : '');
  if (playerScene) {
    // The fixed right column establishes its own stacking context. A provider
    // can be painted yet sit underneath the start overlay and never receive a tap.
    for (const selector of ['#loginBtn', '#githubLoginBtn', '#guestLoginBtn']) {
      await expect(page.locator(selector)).toBeVisible();
      await expectHitTarget(page, selector);
    }
  }
  await startGame(page);
  // These are UI contracts, not timed skiing. Pause through the existing seam so
  // software rendering cannot finish/crash the run halfway through a touch test.
  await page.evaluate(() => new Promise<void>((resolve) => {
    (window as GameWindow).gameActive = false;
    requestAnimationFrame(() => resolve());
  }));
  if (playerScene) {
    await page.waitForFunction(() => {
      const terrain = (window as Window & {
        terrainMesh?: { parent?: { children: Array<{ userData: Record<string, unknown> }> } };
      }).terrainMesh;
      return terrain?.parent?.children.some((child) => child.userData.forestPart === 'ezBranches');
    });
  }
  if (layoutPins) {
    // Slow software-rendered startup can outlast the idle timeout. Establish a
    // pinned desktop layout before measuring geometry; idle behavior has its own
    // real-click/fake-clock test below. Compact panels keep their folded layout.
    await page.evaluate(() => {
      if (innerWidth <= 600 || innerHeight <= 500) return;
      for (const id of ['toggleControls', 'toggleStats', 'toggleCamera']) {
        const toggle = document.getElementById(id)!;
        if (toggle.getAttribute('aria-expanded') !== 'true') toggle.click();
        const pin = toggle.parentElement!.querySelector<HTMLButtonElement>('.panel-pin')!;
        if (pin.getAttribute('aria-pressed') !== 'true') pin.click();
      }
    });
  }
}

async function activate(button: Locator, touch: boolean): Promise<void> {
  if (touch) await button.tap();
  else await button.click();
}

async function setExpanded(page: Page, toggle: string, expanded: boolean, touch: boolean): Promise<void> {
  const button = page.locator(toggle);
  if (await button.getAttribute('aria-expanded') !== String(expanded)) await activate(button, touch);
  await expect(button).toHaveAttribute('aria-expanded', String(expanded));
  if (expanded) {
    // Layout/interaction tests deliberately keep an inspected panel open. The
    // timeout test below bypasses this helper to exercise unpinned real clicks.
    const pin = button.locator('..').locator('.panel-pin');
    if (await pin.getAttribute('aria-pressed') !== 'true') await activate(pin, touch);
  }
}

async function scrollToLastPanelRow(content: Locator): Promise<void> {
  // Lower tiers keep unavailable jump and trick instructions in the DOM.
  // Exclude only intentionally hidden rows so CSS regressions still fail.
  const row = content.locator(':scope > :not([hidden])').last();
  await expect(row).toBeVisible();
  await row.scrollIntoViewIfNeeded();
  await expect(row).toBeInViewport();
}

async function resizeAndSettle(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  // The protocol viewport updates before Android's layout viewport necessarily
  // does. Compact-to-compact rotations keep aria-expanded unchanged, so checking
  // panel state alone cannot wait for the resize event or its layout update.
  await page.waitForFunction(({ width, height }) => (
    window.innerWidth === width && window.innerHeight === height
  ), viewport);
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

async function expectInsideViewport(page: Page, selector: string): Promise<void> {
  const box = await page.locator(selector).boundingBox();
  const viewport = page.viewportSize()!;
  expect(box, `${selector} has visible geometry`).not.toBeNull();
  expect(box!.x, `${selector} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.y, `${selector} top edge`).toBeGreaterThanOrEqual(-1);
  expect(box!.x + box!.width, `${selector} right edge`).toBeLessThanOrEqual(viewport.width + 1);
  expect(box!.y + box!.height, `${selector} bottom edge`).toBeLessThanOrEqual(viewport.height + 1);
}

async function expectNoOverlap(page: Page, first: string, second: string): Promise<void> {
  const a = await page.locator(first).boundingBox();
  const b = await page.locator(second).boundingBox();
  expect(a, `${first} is present`).not.toBeNull();
  expect(b, `${second} is present`).not.toBeNull();
  const width = Math.min(a!.x + a!.width, b!.x + b!.width) - Math.max(a!.x, b!.x);
  const height = Math.min(a!.y + a!.height, b!.y + b!.height) - Math.max(a!.y, b!.y);
  expect(width <= 1 || height <= 1, `${first} overlaps ${second}`).toBe(true);
}

async function expectHitTarget(page: Page, selector: string): Promise<void> {
  const target = await page.locator(selector).evaluate((el) => {
    const box = el.getBoundingClientRect();
    const center = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const hit = document.elementFromPoint(center.x, center.y);
    return {
      reachable: hit !== null && el.contains(hit),
      center,
      hit: hit?.outerHTML.slice(0, 500) ?? null,
    };
  });
  expect(target.reachable,
    `${selector} is reachable at ${JSON.stringify(target.center)}; actual hit: ${target.hit}`).toBe(true);
}

async function expectHudLayout(page: Page): Promise<void> {
  for (const selector of [
    '#courseHud', '#controlsInfo', '#authContainer', '#gameStatsContainer',
    '#cameraControls', '#resetBtn', '#cameraToggleBtn', '#audioControlBtn',
  ]) await expectInsideViewport(page, selector);
  await expectNoOverlap(page, '#courseHud', '#controlsInfo');
  await expectNoOverlap(page, '#authContainer', '#gameStatsContainer');
  await expectNoOverlap(page, '#controlsInfo', '#gameStatsContainer');
  await expectNoOverlap(page, '#cameraControls', '#controlsInfo');
  await expectNoOverlap(page, '#cameraControls', '#gameStatsContainer');
  for (const selector of ['#resetBtn', '#cameraToggleBtn', '#audioControlBtn']) {
    await expectNoOverlap(page, '#cameraControls', selector);
    expect(await page.locator(selector).evaluate((el) => getComputedStyle(el).pointerEvents)).not.toBe('none');
    await expectHitTarget(page, selector);
  }
  await expectNoOverlap(page, '#resetBtn', '#cameraToggleBtn');
  await expectNoOverlap(page, '#cameraToggleBtn', '#audioControlBtn');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

async function expectSceneSize(page: Page, { width, height }: { width: number; height: number }) {
  const size = await page.locator('#gameCanvas canvas').evaluate((element: HTMLCanvasElement) => {
    const { camera, renderer } = window as unknown as {
      camera: { aspect: number }; renderer: { getPixelRatio(): number };
    };
    return {
      css: [element.clientWidth, element.clientHeight],
      buffer: [element.width, element.height],
      ratio: renderer.getPixelRatio(), aspect: camera.aspect,
    };
  });
  expect(size.css).toEqual([width, height]);
  expect(size.buffer).toEqual([Math.floor(width * size.ratio), Math.floor(height * size.ratio)]);
  expect(size.aspect).toBeCloseTo(width / height, 6);
}

test('replay keeps the touch pads clear of the HUD when browser bars return', async ({ page, hasTouch, baseURL }, testInfo) => {
  test.skip(!hasTouch, 'Mobile controls only');
  test.setTimeout(120_000);
  const landscape = page.viewportSize()!.width > page.viewportSize()!.height;
  const full = landscape ? { width: 844, height: 390 } : { width: 428, height: 926 };
  const visible = { width: full.width, height: landscape ? 267 : 757 };
  await page.setViewportSize(full);
  await mockFirebase(page, baseURL);
  await openPausedGame(page, true);
  await page.waitForFunction(() => window.AuthModule?.isFirebaseAvailable?.().auth === true);
  await setExpanded(page, '#toggleCamera', true, true);
  await page.evaluate(() => window.showGameOver?.('Tree Collision'));
  await expect(page.locator('#gameOverOverlay')).toBeVisible();

  // Model a mobile browser retaining the fullscreen innerHeight while the
  // fixed HUD and visible play surface shrink. Suppress both resize events
  // during the result screen so replay itself has to refresh the touch map.
  await page.evaluate(({ height, landscape }) => {
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height });
    const suppress = (event: Event) => event.stopImmediatePropagation();
    const controller = new AbortController();
    const options = { capture: true, signal: controller.signal };
    window.addEventListener('resize', suppress, options);
    window.visualViewport?.addEventListener('resize', suppress, options);
    document.getElementById('restartButton')!.addEventListener('click', () => controller.abort(), { once: true });
    if (landscape) {
      document.documentElement.style.setProperty('--hud-bottom', '21px');
      document.documentElement.style.setProperty('--hud-left', '47px');
      document.documentElement.style.setProperty('--hud-right', '47px');
    }
  }, { height: full.height, landscape });
  await page.setViewportSize(visible);
  await page.locator('#restartButton').tap();
  // Freeze the run after the real replay so a collision can't interrupt taps.
  expect(await page.evaluate(() => {
    const game = window as GameWindow;
    const started = game.gameActive;
    game.gameActive = false;
    return started;
  })).toBe(true);
  await expect(page.locator('#gameOverOverlay')).toBeHidden();
  await expectSceneSize(page, visible);
  await expect(page.locator('#toggleCamera')).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#cameraControls .panel-pin')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.touch-jump')).toBeHidden();
  await expect(page.locator('.touch-control:visible')).toHaveCount(4);
  await testInfo.attach('replay-controls', { body: await page.screenshot(), contentType: 'image/png' });

  // The pads ignore pointer events. Inspect real gameplay input after the
  // document's touch handler has run, before each tap releases its action.
  const presses = await page.evaluateHandle(() => {
    const actions: string[] = [];
    window.addEventListener('touchstart', () => {
      for (const [name, held] of Object.entries((window as GameWindow).getControls?.() ?? {})) {
        if (held) actions.push(name);
      }
    });
    return actions;
  });
  const expected = ['left', 'right', 'down', 'up'];
  const tapPads = async () => {
    for (const name of expected) {
      const pad = `.touch-${name}`;
      await expectInsideViewport(page, pad);
      for (const panel of ['#controlsInfo', '#cameraControls', '#gameStatsContainer', '#cameraToggleBtn', '#resetBtn', '#audioControlBtn']) {
        await expectNoOverlap(page, pad, panel);
      }
      const box = (await page.locator(pad).boundingBox())!;
      await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    }
    expect(await presses.evaluate(actions => actions.splice(0))).toEqual(expected);
  };
  await tapPads();
  if (landscape) {
    // #504: delay the real offline notice until after the pads have settled.
    // The pad center alone still worked with 21px of its top behind Stats.
    await page.evaluate(() => {
      window.SnowGliderLocalAuth!.installAuthModule!();
      window.AuthModule.initializeAuth!({});
    });
    await expect(page.locator('#authContainer .local-mode-notice')).toBeVisible();
    await expect(async () => expectNoOverlap(page, '.touch-right', '#gameStatsContainer')).toPass({ timeout: 3000 });
    await tapPads();
    const box = (await page.locator('.touch-right').boundingBox())!;
    await page.touchscreen.tap(box.x + box.width * 0.75, box.y + box.height * 0.2);
    expect(await presses.jsonValue()).toEqual(['right']);
    await testInfo.attach('offline-replay', { body: await page.screenshot(), contentType: 'image/png' });
  }

  // When bars retract again, the old, smaller drawing buffer must not leave
  // a blank strip. Dispatch just the visualViewport event, without Replay.
  await page.evaluate(() => window.addEventListener('resize', (event) => event.stopImmediatePropagation(),
    { capture: true }));
  await resizeAndSettle(page, full);
  await expectSceneSize(page, full);
  // Folding for Replay keeps the preference and the pin remains operable.
  await page.locator('#toggleCamera').tap();
  const pin = page.locator('#cameraControls .panel-pin');
  await expect(pin).toHaveAttribute('aria-pressed', 'true');
  await pin.tap();
  await expect(pin).toHaveAttribute('aria-pressed', 'false');
});

test('expanding and closing guest sign-in keeps Right reachable during a run', async ({ page, hasTouch, baseURL }, testInfo) => {
  test.skip(!hasTouch || page.viewportSize()!.height > page.viewportSize()!.width, 'Short landscape controls');
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 844, height: 267 });
  await mockFirebase(page, baseURL);
  await openPausedGame(page, true);
  await page.waitForFunction(() => window.AuthModule?.isFirebaseAvailable?.().auth === true);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as { emitAuthState(user: { uid: string; isAnonymous: boolean }): void };
    fb.emitAuthState({ uid: 'guest', isAnonymous: true });
  });
  const chip = page.locator('#profileChip');
  await expect(chip).toHaveAttribute('aria-expanded', 'false');
  const hits = await page.evaluateHandle(() => {
    const taps: boolean[] = [];
    window.addEventListener('touchstart', () => taps.push(!!(window as GameWindow).getControls?.().right));
    return taps;
  });
  for (const expanded of [true, false]) {
    await chip.tap();
    await expect(chip).toHaveAttribute('aria-expanded', String(expanded));
    await expect(async () => expectNoOverlap(page, '.touch-right', '#gameStatsContainer')).toPass({ timeout: 3000 });
    const pad = (await page.locator('.touch-right').boundingBox())!;
    await page.touchscreen.tap(pad.x + pad.width / 2, pad.y + pad.height / 2);
    expect((await hits.jsonValue()).at(-1)).toBe(true);
    if (expanded) await testInfo.attach('guest-expanded', { body: await page.screenshot(), contentType: 'image/png' });
  }
});

test('responsive panel layout has one consistent disclosure and no HUD collisions', async ({ page, hasTouch }, testInfo) => {
  test.setTimeout(120_000);
  await openPausedGame(page, true);
  const { width, height } = page.viewportSize()!;
  const compact = width <= 600 || height <= 500;
  // Desktop defaults expose all three bodies at once. Checking only individual
  // expansions would miss a camera/controls collision in this initial layout.
  await expectHudLayout(page);
  const headerStyles = [];
  const collapsedWidths = new Map<string, number>();
  for (const panel of panels) {
    const toggle = page.locator(panel.toggle);
    await expect(toggle).toHaveAttribute('aria-expanded', String(!compact));
    await expect(toggle).toHaveClass(/panel-disclosure/);
    await expect(toggle.locator('.panel-chevron')).toHaveCount(1);
    const box = await toggle.boundingBox();
    expect(box!.width, `${panel.toggle} target width`).toBeGreaterThanOrEqual(44);
    expect(box!.height, `${panel.toggle} target height`).toBeGreaterThanOrEqual(44);
    // The old mobile ::after swipe arrow sat inside an unrelated blue triangle
    // button. Check the rendered pseudo content, not merely a class name.
    for (const target of [toggle, page.locator(panel.header)]) {
      for (const pseudo of ['::before', '::after']) {
        expect(await target.evaluate((el, pseudo) => getComputedStyle(el, pseudo).content, pseudo))
          .toMatch(/^(none|normal|"")$/);
      }
    }
    expect(await toggle.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    const chevron = await toggle.locator('.panel-chevron').boundingBox();
    expect(Math.abs(chevron!.x + chevron!.width / 2 - box!.x - box!.width / 2)).toBeLessThan(3);
    expect(Math.abs(chevron!.y + chevron!.height / 2 - box!.y - box!.height / 2)).toBeLessThan(3);
    headerStyles.push(await page.locator(panel.header).evaluate((el) => {
      const style = getComputedStyle(el);
      return { fontFamily: style.fontFamily, fontSize: style.fontSize, minHeight: style.minHeight };
    }));
    await setExpanded(page, panel.toggle, false, hasTouch);
    await expect(page.locator(`#${panel.content}`)).toBeHidden();
    collapsedWidths.set(panel.container, (await page.locator(panel.container).boundingBox())!.width);
  }
  expect(headerStyles[1]).toEqual(headerStyles[0]);
  expect(headerStyles[2]).toEqual(headerStyles[0]);
  await expectHudLayout(page);
  await testInfo.attach('hud-collapsed', { body: await page.screenshot(), contentType: 'image/png' });

  // Exercise each expanded panel, including short landscape scroll containers.
  for (const panel of panels) {
    await setExpanded(page, panel.toggle, true, hasTouch);
    await expectHudLayout(page);
    await expectInsideViewport(page, `${panel.header} .panel-pin`);
    await expectHitTarget(page, `${panel.header} .panel-pin`);
    const pinBox = (await page.locator(`${panel.header} .panel-pin`).boundingBox())!;
    expect(pinBox.width, 'pin has a touch-sized target').toBeGreaterThanOrEqual(44);
    expect(pinBox.height, 'pin has a touch-sized target').toBeGreaterThanOrEqual(44);
    expect((await page.locator(panel.container).boundingBox())!.width,
      `${panel.container} should shed its unused tray width when collapsed`)
      .toBeGreaterThan(collapsedWidths.get(panel.container)! + 8);
    const content = page.locator(`#${panel.content}`);
    await expect(content).toHaveJSProperty('inert', false);
    expect(await content.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${panel.content} clips horizontally`).toBe(true);
    if (panel.container === '#cameraControls') {
      await testInfo.attach('hud-camera-expanded', { body: await page.screenshot(), contentType: 'image/png' });
    }
    // A short landscape viewport may scroll the body, but its final instruction,
    // statistic, or zoom row must remain reachable without moving the header.
    await scrollToLastPanelRow(content);
    const scroll = await content.evaluate((el) => ({
      height: el.clientHeight, total: el.scrollHeight, top: el.scrollTop,
    }));
    if (scroll.total > scroll.height + 1) expect(scroll.top).toBeGreaterThan(0);
    await expectHudLayout(page);
    await setExpanded(page, panel.toggle, false, hasTouch);
    await expect(content).toBeHidden();
  }

  if (testInfo.project.name === 'chromium') {
    // Tablet width moves course progress into the left column while keeping the
    // desktop expanded defaults. Pin that intermediate breakpoint without
    // duplicating the complete interaction suite in another browser project.
    for (const viewport of [{ width: 768, height: 768 }, { width: 640, height: 540 }]) {
      await resizeAndSettle(page, viewport);
      for (const panel of panels) await setExpanded(page, panel.toggle, true, hasTouch);
      await expectHudLayout(page);
    }
    await testInfo.attach('hud-tablet-expanded', { body: await page.screenshot(), contentType: 'image/png' });

    for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
      await resizeAndSettle(page, viewport);
      for (const panel of panels) {
        await expect(page.locator(panel.toggle)).toHaveAttribute('aria-expanded', 'false');
      }
      await expectHudLayout(page);
      for (const panel of panels) {
        await setExpanded(page, panel.toggle, true, hasTouch);
        await expectHudLayout(page);
        const content = page.locator(`#${panel.content}`);
        expect(await content.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
          `${panel.content} clips at ${viewport.width}×${viewport.height}`).toBe(true);
        await scrollToLastPanelRow(content);
        await expectHudLayout(page);
        await setExpanded(page, panel.toggle, false, hasTouch);
      }
    }
  }
});

test('panels fold after inactivity, stay open while pinned, and resume folding when unpinned', async ({ page, hasTouch }, testInfo) => {
  test.setTimeout(120_000);
  await page.clock.install();
  await openPausedGame(page, true, false);
  for (const panel of panels) {
    const toggle = page.locator(panel.toggle);
    const pin = page.locator(`${panel.header} .panel-pin`);
    // Normalize starting state without pinning it or dispatching synthetic clicks.
    if (await toggle.getAttribute('aria-expanded') === 'true') await activate(toggle, hasTouch);
    await activate(toggle, hasTouch);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await page.clock.fastForward(4_500);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator(`#${panel.content}`)).toHaveJSProperty('inert', true);

    await activate(toggle, hasTouch);
    await activate(pin, hasTouch);
    await expect(pin).toHaveAttribute('aria-pressed', 'true');
    await page.clock.fastForward(12_000);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    if (panel.container === '#cameraControls') {
      await testInfo.attach('hud-camera-pinned', { body: await page.screenshot(), contentType: 'image/png' });
    }

    await activate(pin, hasTouch);
    await expect(pin).toHaveAttribute('aria-pressed', 'false');
    await page.clock.fastForward(4_500);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(pin).toBeHidden();
  }
});

test('all disclosures work by touch or keyboard and collapsed contents cannot receive focus', async ({ page, hasTouch }) => {
  await openPausedGame(page);
  for (const panel of panels) {
    const toggle = page.locator(panel.toggle);
    const content = page.locator(`#${panel.content}`);
    await expect(toggle).toHaveAttribute('aria-controls', panel.content);
    await setExpanded(page, panel.toggle, false, hasTouch);
    await expect(content).toHaveJSProperty('inert', true);
    await expect(content).toBeHidden();
    await activate(toggle, hasTouch);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(content).toHaveJSProperty('inert', false);
    await toggle.focus();
    await page.keyboard.press('Enter');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(toggle).toBeFocused();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await page.keyboard.press('Space');
    await expect(content).toHaveJSProperty('inert', true);
    expect(await content.evaluate((el) => {
      const control = el.querySelector<HTMLElement>('button, a[href], input, [tabindex="0"]');
      control?.focus();
      return !el.contains(document.activeElement);
    })).toBe(true);
  }
  await setExpanded(page, '#toggleCamera', true, hasTouch);
  const modes = [
    ['auto', 'Auto'], ['follow', 'Follow'], ['orbit', 'Orbit 360°'],
    ['firstPerson', 'First Person'], ['cameraman', 'Cameraman'], ['drone', 'Drone'],
  ] as const;
  await expect(page.locator('[data-cam-mode]')).toHaveCount(modes.length);
  for (const [mode, label] of modes) {
    const button = page.locator(`[data-cam-mode="${mode}"]`);
    await button.scrollIntoViewIfNeeded();
    await expectInsideViewport(page, `[data-cam-mode="${mode}"]`);
    await activate(button, hasTouch);
    await expect(button).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('[data-cam-mode][aria-pressed="true"]')).toHaveCount(1);
    await expect(page.locator('#cameraModeSummary')).toHaveText(label);
    await expect(page.locator('#cameraToggleBtn')).toHaveAccessibleName(`Next camera view (V). Current: ${label}`);
  }
  await setExpanded(page, '#toggleCamera', false, hasTouch);
  await activate(page.locator('#cameraToggleBtn'), hasTouch);
  await expect(page.locator('#cameraModeSummary')).toHaveText('Auto');
  await expect(page.locator('#toggleCamera')).toHaveAttribute('aria-expanded', 'false');
});

test('compact panels share space and preserve an open panel through resize and rotation', async ({ page, hasTouch }) => {
  await openPausedGame(page);
  const initial = page.viewportSize()!;
  if (initial.width > 600 && initial.height > 500) {
    await resizeAndSettle(page, { width: 390, height: 844 });
  }
  for (const panel of panels) {
    await expect(page.locator(panel.toggle)).toHaveAttribute('aria-expanded', 'false');
    await setExpanded(page, panel.toggle, true, hasTouch);
    await expect(page.locator(panel.toggle)).toHaveAttribute('aria-expanded', 'true');
    for (const other of panels.filter((other) => other !== panel)) {
      await expect(page.locator(other.toggle)).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator(`#${other.content}`)).toHaveJSProperty('inert', true);
    }
  }
  const compact = page.viewportSize()!;
  await resizeAndSettle(page, { width: compact.width, height: compact.height - 40 });
  await expect(page.locator('#toggleCamera')).toHaveAttribute('aria-expanded', 'true');
  await expectHudLayout(page);
  await resizeAndSettle(page, { width: compact.height, height: compact.width });
  await expect(page.locator('#toggleCamera')).toHaveAttribute('aria-expanded', 'true');
  await expectHudLayout(page);
  await setExpanded(page, '#toggleCamera', false, hasTouch);
  await expectHudLayout(page);
});

test('expanded guest account leaves Stats scrollable above the camera on narrow phones', async ({ page, hasTouch, baseURL }) => {
  await mockFirebase(page, baseURL);
  await openPausedGame(page);
  // The layout fixture must not race a slow CDN's local-auth fallback or the
  // initial signed-out update. Complete that update through the shared SDK mock
  // before showing synthetic guest controls; game readiness does not await auth.
  await page.waitForFunction(() => window.AuthModule?.isFirebaseAvailable?.().auth === true);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as { emitAuthState(user: null): void };
    fb.emitAuthState(null);
  });
  await expect(page.locator('#profileChip')).toHaveAttribute('aria-label', 'Signed-in account');
  await resizeAndSettle(page, { width: 320, height: 568 });
  await setExpanded(page, '#toggleCamera', true, hasTouch);
  await activate(page.locator('[data-cam-mode="cameraman"]'), hasTouch);
  await setExpanded(page, '#toggleCamera', false, hasTouch);

  // Exercise the production guest account geometry without authenticating to a
  // live provider. The guest chip and Logout wrap in this narrow right column.
  await page.evaluate(() => {
    document.querySelector('#authContainer .local-mode-notice')?.remove();
    const profile = document.getElementById('profileUI')!;
    profile.style.display = 'flex';
    profile.classList.add('guest');
    document.getElementById('profileName')!.textContent = 'Guest';
    document.getElementById('profileChip')!.removeAttribute('disabled');
  });

  await setExpanded(page, '#toggleStats', true, hasTouch);
  for (const viewport of [{ width: 320, height: 568 }, { width: 568, height: 320 }]) {
    await resizeAndSettle(page, viewport);
    for (const expanded of [false, true]) {
      await page.evaluate((expanded) => {
        document.getElementById('authUI')!.style.display = expanded ? 'flex' : 'none';
        document.getElementById('profileUI')!.classList.toggle('expanded', expanded);
        document.getElementById('profileChip')!.setAttribute('aria-expanded', String(expanded));
      }, expanded);
      await expectHudLayout(page);
      await expectHitTarget(page, '#toggleCamera');
      await expectHitTarget(page, '#profileChip');
      await expectHitTarget(page, '#logoutBtn');
      const content = page.locator('#gameStatsContent');
      const lastStat = content.locator(':scope > :last-child');
      await lastStat.scrollIntoViewIfNeeded();
      const visibleBody = (await content.boundingBox())!;
      const finalRow = (await lastStat.boundingBox())!;
      expect(finalRow.y).toBeGreaterThanOrEqual(visibleBody.y - 1);
      expect(finalRow.y + finalRow.height).toBeLessThanOrEqual(visibleBody.y + visibleBody.height + 1);
      await expectHudLayout(page);
    }
  }
});

test('a first keyboard run shows the keys clear of the HUD until the player steers', async ({ page, hasTouch }, testInfo) => {
  test.setTimeout(120_000);
  await mockFirebase(page);
  if (!hasTouch) {
    await page.clock.install();
    // Suppress idle folding so a slow renderer cannot mask an overlapping tray.
    await page.addInitScript(() => localStorage.setItem('snowglider.panelPinned.cameraControls', 'true'));
  }
  await gotoGame(page);
  // The prompt is off under automation, like the intro and crash debris.
  await page.evaluate(() => { (window.testHooks ??= {}).steerPromptEnabled = true; });
  if (!hasTouch) {
    // Let the real game advance only a few frames per resize. Individual
    // locator calls can otherwise each wait for a full software-rendered frame.
    await expect(page.locator('#startLoadingStatus')).toHaveAttribute('data-stage', 'ready');
    await page.clock.pauseAt(new Date(await page.evaluate(() => Date.now()) + 2000));
    await page.locator('#startGameButton').click();
    await page.clock.runFor(80);
  } else {
    await startGame(page);
  }
  const prompt = page.locator('#steerPrompt');
  const travel = async (): Promise<void> => {
    const from = (await getPos(page))!;
    await waitForDownhillTravel(page, from.z, 0.5);
  };
  if (hasTouch) {
    // Phones and tablets show labelled steer, speed and brake buttons instead.
    await travel();
    await expect(prompt).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('snowgliderSteerLearned'))).toBeNull();
    return;
  }

  // Brake is not steering: it keeps the prompt up and holds the skier near the
  // start, so slow software rendering cannot end the run while the layout is measured.
  await expect(prompt).toBeVisible();
  await page.keyboard.down('ArrowDown');
  for (const id of ['controlsInfo', 'cameraControls', 'gameStatsContainer']) {
    await expect(page.locator(`#${id} .panel-disclosure`)).toHaveAttribute('aria-expanded', 'false');
  }
  // Bunny has no jump key. A narrow window wraps the keys onto two lines.
  for (const viewport of [page.viewportSize()!, { width: 1120, height: 700 }, { width: 800, height: 700 },
    { width: 620, height: 520 }, { width: 520, height: 700 }, { width: 900, height: 420 }]) {
    await page.setViewportSize(viewport);
    await page.clock.runFor(50);
    await expect(prompt).toBeVisible();
    await expect(prompt).toContainText('Steer through the gates');
    await expect(page.locator('#steerPromptJump')).toBeHidden();
    await expectInsideViewport(page, '#steerPrompt');
    // Measure all controls against the same rendered frame.
    const conflicts = await prompt.evaluate(el => {
      const keys = el.getBoundingClientRect();
      return [
        '#courseHud', '#controlsInfo', '#authContainer', '#gameStatsContainer',
        '#cameraControls', '#resetBtn', '#cameraToggleBtn', '#audioControlBtn',
      ].filter(selector => {
        const other = document.querySelector(selector)?.getBoundingClientRect();
        if (!other?.width || !other.height) throw new Error(`Missing HUD control: ${selector}`);
        return Math.min(keys.right, other.right) - Math.max(keys.left, other.left) > 1 &&
          Math.min(keys.bottom, other.bottom) - Math.max(keys.top, other.top) > 1;
      });
    });
    expect(conflicts, `Keyboard prompt overlaps at ${viewport.width}×${viewport.height}`).toEqual([]);
  }
  await testInfo.attach('key-prompt-short-window', { body: await page.screenshot(), contentType: 'image/png' });

  await page.clock.resume();
  await page.keyboard.down('ArrowLeft');
  await expect(prompt).toBeHidden();
  await page.keyboard.up('ArrowLeft');
  expect(await page.evaluate(() => localStorage.getItem('snowgliderSteerLearned'))).toBe('1');

  // The device has steered once. The next run starts without the prompt.
  await page.locator('#resetBtn').click();
  await page.keyboard.up('ArrowDown');
  await travel();
  await expect(prompt).toBeHidden();
});

test('slope feedback starts in the correct band and resets with the existing scene', async ({ page, hasTouch }, testInfo) => {
  test.skip(!['chromium', 'Mobile Safari'].includes(testInfo.project.name), 'desktop and iPhone HUD evidence');
  test.setTimeout(120_000);
  await openPausedGame(page, true);
  await setExpanded(page, '#toggleStats', true, hasTouch);

  // Controlled readout fixtures, over the verified real EZ-tree player scene.
  // Drive the production reset seam; do not reset the HUD helper independently.
  const showSlope = async (slope: number): Promise<void> => {
    await page.evaluate(async (slope) => {
      const path = '/src/ui/hud.ts';
      const { updateStatsHud } = await import(/* @vite-ignore */ path) as typeof import('../../src/ui/hud.js');
      const result: import('../../src/snowman.js').UpdateResult = {
        isInAir: false, verticalVelocity: 0, lastTerrainHeight: 20, airTime: 0,
        jumpCooldown: 0, turnPhase: 0, currentTurnDirection: 0, turnChangeCooldown: 0,
        currentSpeed: 12, technique: 'snowplow', justLanded: false, landingForce: 0, landingAirTime: 0, turnLoad: 0,
        landingQuality: null, airScoreDelta: 0, trickName: null, obstacleCleared: null,
        obstaclesClearedCount: 0,
      };
      updateStatsHud(result, (window as GameWindow).pos!, false, slope, 1 / 60);
    }, slope);
  };
  await activate(page.locator('#resetBtn'), hasTouch);
  await showSlope(0.9);
  await expect(page.locator('#slopeValue')).toHaveText('42° (90%) ◆ Black');
  await expect(page.locator('#groundStatus')).toHaveText('🍕 Snowplow');
  await page.locator('#groundStatus').scrollIntoViewIfNeeded();
  await expectInsideViewport(page, '#slopeValue');
  await testInfo.attach('hud-controlled-steep-grade', { body: await page.screenshot(), contentType: 'image/png' });

  await activate(page.locator('#resetBtn'), hasTouch);
  await showSlope(0.1);
  await expect(page.locator('#slopeValue')).toHaveText('6° (10%) ● Green');
  await expect(page.locator('#toggleStats')).toHaveAttribute('aria-expanded', 'true');
  await expectInsideViewport(page, '#slopeValue');
  await testInfo.attach('hud-controlled-grade-after-reset', { body: await page.screenshot(), contentType: 'image/png' });
});
