import { type Locator, type Page } from '@playwright/test';
import { test, expect } from './fixtures';
import { gotoGame, mockFirebase, type GameWindow } from './helpers';

const difficulties = ['bunny', 'blue', 'black', 'expert'] as const;
const disclosures = ['#startHelpDetails', '#offlinePlayDetails'] as const;
const mediaRequests = new WeakMap<Page, string[]>();

async function activate(locator: Locator, touch: boolean): Promise<void> {
  if (touch) await locator.tap();
  else await locator.click();
}

async function resizeAndSettle(page: Page, viewport: { width: number; height: number }): Promise<void> {
  await page.setViewportSize(viewport);
  await page.waitForFunction(({ width, height }) => (
    window.innerWidth === width && window.innerHeight === height
  ), viewport);
  await page.evaluate(() => new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  }));
}

async function expectReachable(page: Page, selector: string, minimumTarget = false): Promise<void> {
  const locator = page.locator(selector);
  await expect(locator).toBeVisible();
  const box = (await locator.boundingBox())!;
  const viewport = page.viewportSize()!;
  expect(box.x, `${selector} left edge`).toBeGreaterThanOrEqual(-1);
  expect(box.y, `${selector} top edge`).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, `${selector} right edge`).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height, `${selector} bottom edge`).toBeLessThanOrEqual(viewport.height + 1);
  if (minimumTarget) {
    expect(box.width, `${selector} target width`).toBeGreaterThanOrEqual(44);
    expect(box.height, `${selector} target height`).toBeGreaterThanOrEqual(44);
  }
  const hit = await locator.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return { reachable: !!target && el.contains(target), target: target?.outerHTML.slice(0, 250) };
  });
  expect(hit.reachable, `${selector} hit target is ${hit.target}`).toBe(true);
}

async function expectCoreMenu(page: Page): Promise<void> {
  // Bounding boxes + actual hit testing are intentional: toBeVisible alone passes
  // for the old clipped/offscreen menu, and click() would silently scroll it first.
  await expectReachable(page, '#startGameButton', true);
  await expectReachable(page, '#dailyMountainLink', true);
  await expectReachable(page, '#startSoundButton', true);
  for (const difficulty of difficulties) {
    await expectReachable(page, `#difficultyPicker [data-difficulty="${difficulty}"]`, true);
  }
  const { width, height } = page.viewportSize()!;
  if (width <= 600 || height <= 500) {
    const sizes = await page.evaluate(() => {
      const fontSize = (el: Element) => parseFloat(getComputedStyle(el).fontSize);
      return {
        intro: fontSize(document.querySelector('#gameIntro')!),
        start: fontSize(document.querySelector('#startGameButton')!),
        note: fontSize(document.querySelector('.start-account-note')!),
        descriptions: [...document.querySelectorAll('#difficultyPicker .difficulty-compact')]
          .filter(el => el.getBoundingClientRect().height && el.textContent?.trim()).map(fontSize),
      };
    });
    expect(sizes.intro).toBeGreaterThanOrEqual(15);
    expect(sizes.start).toBeGreaterThanOrEqual(18);
    expect(sizes.note).toBeGreaterThanOrEqual(14);
    expect(sizes.descriptions).toHaveLength(4);
    expect(Math.min(...sizes.descriptions)).toBeGreaterThanOrEqual(14);
  }
  for (const disclosure of disclosures) {
    await expectReachable(page, `${disclosure} > summary`, true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
    'the document must not scroll horizontally').toBe(true);
  expect(await page.locator('.start-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    'the start card must not clip horizontally').toBe(true);
  expect(await page.evaluate(() => window.scrollY), 'the backdrop must not scroll the document').toBe(0);
}

async function expectWelcomeArt(page: Page, tier: 'bunny' | 'blue'): Promise<void> {
  const hero = page.locator('.start-visual');
  await expect(hero).toBeVisible();
  await expect(hero, 'decorative artwork must not contain a text overlay').toHaveText('');
  const art = (await hero.boundingBox())!;
  const scene = await hero.locator('.welcome-landscape').evaluate((el) => {
    const svg = el as SVGSVGElement;
    const transform = svg.getScreenCTM()!;
    const { x, y, width, height } = svg.viewBox.baseVal;
    const topLeft = new DOMPoint(x, y).matrixTransform(transform);
    const bottomRight = new DOMPoint(x + width, y + height).matrixTransform(transform);
    const viewport = svg.getBoundingClientRect();
    // The SVG element can fill its box while the actual viewBox is letterboxed.
    // Check both the clipping viewport and the rendered scene coordinates.
    return [
      { left: viewport.left, top: viewport.top, right: viewport.right, bottom: viewport.bottom },
      { left: topLeft.x, top: topLeft.y, right: bottomRight.x, bottom: bottomRight.y },
    ];
  });
  for (const [index, bounds] of scene.entries()) {
    const label = index === 0 ? 'SVG viewport' : 'rendered scene';
    expect(bounds.left, `${label} covers the hero's left edge`).toBeLessThanOrEqual(art.x + 1);
    expect(bounds.top, `${label} covers the hero's top edge`).toBeLessThanOrEqual(art.y + 1);
    expect(bounds.right, `${label} covers the hero's right edge`).toBeGreaterThanOrEqual(art.x + art.width - 1);
    expect(bounds.bottom, `${label} covers the hero's bottom edge`).toBeGreaterThanOrEqual(art.y + art.height - 1);
  }
  const sun = (await hero.locator('.welcome-landscape > circle').boundingBox())!;
  // The narrow portrait badge may omit the sun horizontally. In wide banners,
  // keep the whole disk: a centered vertical crop cut it off on short screens.
  if (sun.x + sun.width > art.x && sun.x < art.x + art.width) {
    expect(sun.y, 'the panorama must not crop the top of the sun').toBeGreaterThanOrEqual(art.y - 1);
    expect(sun.y + sun.height, 'the panorama must not crop the bottom of the sun').toBeLessThanOrEqual(art.y + art.height + 1);
  }
  const skier = hero.locator('#welcomeSkier');
  await expect(skier, 'the welcome artwork must include the skiing snowman').toBeVisible();
  const character = await skier.evaluate((group) => {
    // Engines inflate a rotated group's aggregate rectangle differently. Union
    // the individual painted shapes so empty corners cannot look like clipping.
    const shapes = [...group.querySelectorAll('*')]
      .filter((el): el is SVGGeometryElement => el instanceof SVGGeometryElement);
    const points = shapes.flatMap((shape) => {
      const box = shape.getBBox();
      const style = getComputedStyle(shape);
      const stroke = style.stroke === 'none' ? 0 : parseFloat(style.strokeWidth) / 2;
      const transform = shape.getScreenCTM()!;
      return [
        [box.x - stroke, box.y - stroke],
        [box.x + box.width + stroke, box.y - stroke],
        [box.x - stroke, box.y + box.height + stroke],
        [box.x + box.width + stroke, box.y + box.height + stroke],
      ].map(([x, y]) => new DOMPoint(x, y).matrixTransform(transform));
    });
    const x = Math.min(...points.map((point) => point.x));
    const y = Math.min(...points.map((point) => point.y));
    return {
      x, y,
      width: Math.max(...points.map((point) => point.x)) - x,
      height: Math.max(...points.map((point) => point.y)) - y,
    };
  });
  const foreground = (await hero.locator('.welcome-snowman').boundingBox())!;
  const viewport = page.viewportSize()!;
  // Assert the actual drawing, not merely its SVG element: slice can leave the
  // element visible while cropping off the hat, skis, or the entire snowman.
  for (const [label, bounds] of [
    ['artwork', art], ['foreground SVG', foreground],
    ['screen', { x: 0, y: 0, ...viewport }],
  ] as const) {
    expect(character.x, `snowman fits inside the ${label}'s left edge`).toBeGreaterThanOrEqual(bounds.x - 1);
    expect(character.y, `snowman fits inside the ${label}'s top edge`).toBeGreaterThanOrEqual(bounds.y - 1);
    expect(character.x + character.width, `snowman fits inside the ${label}'s right edge`).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
    expect(character.y + character.height, `snowman fits inside the ${label}'s bottom edge`).toBeLessThanOrEqual(bounds.y + bounds.height + 1);
  }
  // The landscape badge is deliberately compact, but a tiny speck in a full
  // phone banner must not satisfy the character-presence regression.
  expect(character.height, 'snowman remains recognizable').toBeGreaterThanOrEqual(Math.min(120, art.height * 0.7));
  expect(character.width, 'skis and arms remain recognizable').toBeGreaterThanOrEqual(Math.min(96, Math.min(art.width, art.height) * 0.65));
  await expect(page.locator('#gameIntro')).toHaveText(tier === 'bunny'
    ? 'Tap left or right to dodge trees.' : 'Dodge the trees. Beat your best time.');
  if (viewport.height > viewport.width || viewport.height > 500) {
    await expect(page.locator('#gameIntro'), 'the intro is visible outside compact landscape').toBeVisible();
  }
  for (const selector of ['#gameTitle', '#gameIntro', '#startLoadingStatus']) {
    const copy = page.locator(selector);
    if (!(await copy.isVisible())) continue;
    const box = (await copy.boundingBox())!;
    const overlapWidth = Math.min(art.x + art.width, box.x + box.width) - Math.max(art.x, box.x);
    const overlapHeight = Math.min(art.y + art.height, box.y + box.height) - Math.max(art.y, box.y);
    expect(overlapWidth <= 1 || overlapHeight <= 1, `${selector} must not overlap the artwork`).toBe(true);
    expect(await copy.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      `${selector} must wrap without overflowing horizontally`).toBe(true);
  }
}

async function expectAccountSpace(page: Page): Promise<void> {
  const account = (await page.locator('#authContainer').boundingBox())!;
  const card = (await page.locator('.start-dialog').boundingBox())!;
  const overlapWidth = Math.min(account.x + account.width, card.x + card.width) - Math.max(account.x, card.x);
  const overlapHeight = Math.min(account.y + account.height, card.y + card.height) - Math.max(account.y, card.y);
  expect(overlapWidth <= 1 || overlapHeight <= 1, 'account controls must not overlap the start card').toBe(true);
}

test.beforeEach(async ({ page, isMobile }) => {
  // Observe from before navigation, including requests that would otherwise
  // finish before the menu test starts or disappear from timings on reload.
  const requested: string[] = [];
  mediaRequests.set(page, requested);
  page.on('request', (request) => {
    if (/\.(?:mp3|mp4)(?:$|[?#])/i.test(request.url())) requested.push(request.url());
  });
  if (!isMobile) await resizeAndSettle(page, { width: 1280, height: 720 });
  // Keep the real sign-in markup and handlers without depending on the SDK CDN.
  await mockFirebase(page);
  await gotoGame(page);
});

test('welcome warms one game silently, remembers sound, and honors reduced motion', async ({ page, hasTouch }, testInfo) => {
  const menu = page.locator('#startGameContainer');
  const sound = page.locator('#startSoundButton');
  const loading = page.locator('#startLoadingStatus');
  await expect(loading).toHaveAttribute('data-stage', 'ready');
  await expect(menu).toBeVisible();
  await expectCoreMenu(page);
  await expect(page.locator('#gameCanvas canvas')).toHaveCount(1);
  await expect(menu.locator('canvas')).toHaveCount(0);
  expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(false);
  expect(mediaRequests.get(page), 'the welcome screen must not fetch music or video').toEqual([]);
  await testInfo.attach('welcome-ready', { body: await page.screenshot(), contentType: 'image/png' });

  await expect(sound).toHaveAttribute('aria-pressed', 'true');
  for (const enabled of ['false', 'true', 'false']) {
    await activate(sound, hasTouch);
    await expect(sound).toHaveAttribute('aria-pressed', enabled);
  }
  expect(mediaRequests.get(page), 'changing sound preference must not fetch media before Play').toEqual([]);
  expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(false);

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(loading).toHaveAttribute('data-stage', 'ready');
  await expect(sound).toHaveAttribute('aria-pressed', 'false');
  await expect(menu).toBeVisible();
  await expectCoreMenu(page);
  await expect(page.locator('#gameCanvas canvas')).toHaveCount(1);
  expect(await page.evaluate(() => (window as GameWindow).gameActive)).toBe(false);
  expect(mediaRequests.get(page), 'reload must preserve the silent welcome screen').toEqual([]);

  await page.emulateMedia({ reducedMotion: 'reduce' });
  for (const decoration of ['.welcome-landscape', '.welcome-snowman', '.startup-indicator']) {
    await expect(page.locator(decoration)).toHaveCSS('animation-name', 'none');
  }
});

test('first-load artwork and menu controls fit every viewport without overlapping or scrolling', async ({ page, hasTouch }, testInfo) => {
  await expect(page.locator('#difficultyPicker [data-difficulty="bunny"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#dailyMountainLink')).toHaveAttribute('href', /[?&]level=bunny(&|$)/);
  await expect(page.locator('#touchJumpNote')).toHaveCSS('display', 'none');
  // Localhost deliberately disables Firestore. Exercise the production signed-out
  // hint through the same read-only auth seam and event used by the real module.
  await expect(page.locator('#loginBtn')).toBeEnabled();
  await page.evaluate(() => {
    window.AuthModule = {
      ...window.AuthModule,
      isFirebaseAvailable: () => ({ auth: true, firestore: true, analytics: false }),
      getAuthState: () => ({ user: null, isSignedIn: false }),
    };
    window.dispatchEvent(new Event('snowglider:auth-changed'));
  });
  await expect(page.locator('#startSignInHint')).toBeVisible();
  await expectCoreMenu(page);
  await expectWelcomeArt(page, 'bunny');
  await expectAccountSpace(page);
  for (const provider of ['#loginBtn', '#githubLoginBtn', '#guestLoginBtn']) {
    await expectReachable(page, provider, true);
  }
  for (const difficulty of difficulties) {
    const option = page.locator(`#difficultyPicker [data-difficulty="${difficulty}"]`);
    await activate(option, hasTouch);
    await expect(option).toHaveAttribute('aria-checked', 'true');
    await expect(page.locator('#trickControlRow')).toHaveJSProperty('hidden', difficulty !== 'expert');
    await expect(page.locator('#touchJumpNote')).toHaveCSS('display', difficulty === 'bunny' ? 'none' : 'inline');
    await expect(page.locator('#difficultyPicker [aria-checked="true"]')).toHaveCount(1);
    await expectCoreMenu(page);
    expect(await page.evaluate(() => (window as GameWindow).gameActive)).not.toBe(true);
  }
  if (testInfo.project.name === 'chromium') {
    // The device projects cover modern phones; these pin the smaller/shorter
    // screens that made Offline and even Start disappear below the fold.
    await activate(page.locator('#difficultyPicker [data-difficulty="blue"]'), hasTouch);
    await expect(page.locator('#startSignInHint')).toBeVisible();
    for (const viewport of [
      { width: 320, height: 568 }, { width: 568, height: 320 },
      // iPhone 13 Pro Max and shorter Safari content areas with browser chrome.
      { width: 428, height: 780 }, { width: 390, height: 664 },
      { width: 600, height: 800 }, { width: 800, height: 700 },
    ]) {
      await resizeAndSettle(page, viewport);
      await expectCoreMenu(page);
      await expectWelcomeArt(page, 'blue');
      await expectAccountSpace(page);
      for (const provider of ['#loginBtn', '#githubLoginBtn', '#guestLoginBtn']) {
        await expectReachable(page, provider, true);
      }
      await testInfo.attach(`welcome-${viewport.width}x${viewport.height}`, {
        body: await page.screenshot(), contentType: 'image/png',
      });
    }
  }
});

test('help and offline disclosures work by touch and keyboard and return to a reachable menu', async ({ page, hasTouch }) => {
  await expect(page.locator('#startGameButton')).toHaveAccessibleDescription('Tap left or right to dodge trees.');
  // Exercise the longer help panel, including hop instructions absent on Bunny.
  await activate(page.locator('#difficultyPicker [data-difficulty="blue"]'), hasTouch);
  await expect(page.locator('#gameIntro')).toHaveText('Dodge the trees. Beat your best time.');
  for (const selector of disclosures) {
    const details = page.locator(selector);
    const summary = details.locator(':scope > summary');
    await expect(details).toHaveJSProperty('tagName', 'DETAILS');
    await expect(details).toHaveJSProperty('open', false);
    await expect(summary).toHaveClass(/menu-disclosure/);
    await expect(summary.locator('.panel-chevron[aria-hidden="true"]')).toHaveCount(1);
    await activate(summary, hasTouch);
    await expect(details).toHaveJSProperty('open', true);
    const content = selector === '#startHelpDetails'
      ? page.locator('#controlsGuide') : details.locator(':scope > :last-child');
    await expect(content).toBeVisible();
    await content.scrollIntoViewIfNeeded();
    if (selector === '#startHelpDetails') {
      await expect(page.locator('.touch-note')).toContainText('Tap left or right, then release.');
      await page.locator('#hopControlRow').scrollIntoViewIfNeeded();
      await expectReachable(page, '#hopControlRow');
    }
    expect(await page.locator('.start-dialog').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    // Detailed instructions may need the card's vertical scroll area, but the
    // primary action must stay available and scrolling must not move the page.
    await page.locator('#startGameButton').scrollIntoViewIfNeeded();
    await expectReachable(page, '#startGameButton', true);
    await summary.focus();
    await page.keyboard.press('Enter');
    await expect(details).toHaveJSProperty('open', false);
    await expect(summary).toBeFocused();
    await expectCoreMenu(page);
    await page.keyboard.press('Space');
    await expect(details).toHaveJSProperty('open', true);
    await page.keyboard.press('Space');
    await expect(details).toHaveJSProperty('open', false);
    await expectCoreMenu(page);
    expect(await page.evaluate(() => (window as GameWindow).gameActive)).not.toBe(true);
  }
});

test('connectivity badge belongs to the menu card and offline instructions remain discoverable', async ({ page, context, hasTouch }) => {
  await expect(page.locator('.start-dialog #offlineBadge')).toHaveCount(1);
  await expect(page.locator('#offlineBadge')).toBeHidden();
  await context.setOffline(true);
  await expect(page.locator('#offlineBadge')).toBeVisible();
  await expect(page.locator('#offlineBadge')).toContainText('local bests');
  await expectCoreMenu(page);
  await activate(page.locator('#offlinePlayDetails > summary'), hasTouch);
  await expect(page.locator('#offlinePlayDetails')).toContainText(/install/i);
  await expect(page.locator('#offlinePlayDetails')).toContainText(/offline/i);
  await page.locator('#startGameButton').scrollIntoViewIfNeeded();
  await expectReachable(page, '#startGameButton', true);
  await context.setOffline(false);
  await expect(page.locator('#offlineBadge')).toBeHidden();
});

test('About opens at its heading, Close stays reachable, and the menu state returns intact', async ({ page, hasTouch }) => {
  const about = page.locator('#aboutGameButton');
  await activate(about, hasTouch);
  await expect(page.locator('#aboutGamePanel')).toBeFocused();
  await expectReachable(page, '#aboutGameTitle');
  await expect(page.locator('.start-extras')).toBeHidden();
  await page.locator('#closeAboutButton').scrollIntoViewIfNeeded();
  await expectReachable(page, '#closeAboutButton', true);
  await activate(page.locator('#closeAboutButton'), hasTouch);
  await expect(about).toBeFocused();
  await expectCoreMenu(page);
  expect(await page.evaluate(() => (window as GameWindow).gameActive)).not.toBe(true);

  // Opening About from a scrolled help menu must preserve that native disclosure
  // state and return focus to the triggering button when Escape closes the panel.
  await activate(page.locator('#startHelpDetails > summary'), hasTouch);
  await about.scrollIntoViewIfNeeded();
  await activate(about, hasTouch);
  await expectReachable(page, '#aboutGameTitle');
  await page.keyboard.press('Escape');
  await expect(about).toBeFocused();
  await expect(page.locator('#startHelpDetails')).toHaveJSProperty('open', true);
  await expectReachable(page, '#aboutGameButton', true);
  expect(await page.evaluate(() => (window as GameWindow).gameActive)).not.toBe(true);
});

test('guest account controls remain reachable above the menu in both disclosure states', async ({ page }) => {
  // Use the production guest markup without signing into an external provider.
  // Provider behavior is covered separately; this pins the actual wrapped chip,
  // Logout, and optional upgrade buttons that consume the reserved account space.
  await expect(page.locator('#loginBtn')).toBeEnabled();
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const user = { uid: 'guest-onboarding', isAnonymous: true, displayName: null, email: null };
    const fb = await import(/* @vite-ignore */ path) as {
      setAuthCurrentUser(value: typeof user): void;
      emitAuthState(value: typeof user): void;
    };
    fb.setAuthCurrentUser(user);
    fb.emitAuthState(user);
  });
  await expect(page.locator('#profileChip')).toHaveAttribute('aria-label', 'Sign-in options for Guest');
  for (const expanded of [false, true]) {
    await page.evaluate((expanded) => {
      document.getElementById('authUI')!.style.display = expanded ? 'flex' : 'none';
      document.getElementById('profileUI')!.classList.toggle('expanded', expanded);
      document.getElementById('profileChip')!.setAttribute('aria-expanded', String(expanded));
    }, expanded);
    await expectCoreMenu(page);
    await expectAccountSpace(page);
    for (const selector of ['#profileChip', '#logoutBtn']) await expectReachable(page, selector, true);
    if (expanded) {
      for (const selector of ['#loginBtn', '#githubLoginBtn', '#guestLoginBtn']) {
        await expectReachable(page, selector, true);
      }
    }
  }
});

test('Practice meadow is offered after a crash: an untimed detour with safe replays and a way back mid-run', async ({ page, hasTouch }) => {
  test.setTimeout(180_000);
  // The start screen has one way to begin a run and no meadow control.
  await expect(page.locator('#startGameContainer').getByText(/meadow/i)).toHaveCount(0);
  const expert = page.locator('#difficultyPicker [data-difficulty="expert"]');
  await activate(expert, hasTouch);
  await activate(page.locator('#startGameButton'), hasTouch);
  await page.waitForFunction(() => (window as GameWindow).gameActive);
  await page.evaluate(() => window.showGameOver?.('BANG!!! You hit a tree!'));
  // A level with no finish yet offers the meadow on the crash sheet itself.
  const offer = page.locator('#meadowOffer');
  await expect(offer).toHaveText(/Practice on the open meadow/);
  await expectReachable(page, '#meadowOffer', true);
  await expectReachable(page, '#restartButton', true);
  const records = () => page.evaluate(() => Object.keys(localStorage)
    .filter(key => /best|ghost|split|pending|daily|wardrobe/i.test(key))
    .sort().map(key => [key, localStorage.getItem(key)]));
  const original = await records();
  await activate(offer, hasTouch);
  await page.waitForFunction(() => (window as GameWindow).gameActive
    && window.__snowgliderGetRunStamp?.().practice === true);
  await expect(offer).toHaveCount(0);
  await expect(page.locator('#currentTime')).toBeHidden();
  await expectReachable(page, '#leaveMeadow', true);
  await expect(page.locator('#practiceTechnique')).toHaveText('Glide');
  expect(await page.evaluate(() => ({
    practice: window.__snowgliderGetRunStamp?.().practice,
    trees: window.treePositions?.length, rocks: window.rockPositions?.length,
    line: !!window.terrainMesh?.parent?.getObjectByName('meadow-guide'),
  }))).toEqual({ practice: true, trees: 0, rocks: 0, line: true });
  await page.evaluate(() => {
    (window as Window & { simElapsed?: number }).simElapsed = 44;
    window.showGameOver?.('You reached the end of the slope!');
  });
  await expect(page.locator('#gameOverMessage')).toHaveText('Practice complete');
  await expect(page.locator('#meadowMenu')).toBeVisible();
  await expect(page.locator('#courseResult, #finishDifficultyPicker, #dailyReturn')).toHaveCount(0);
  expect(await records()).toEqual(original);
  await activate(page.locator('#restartButton'), hasTouch);
  await page.waitForFunction(() => (window as GameWindow).gameActive);
  expect(await page.evaluate(() => window.__snowgliderGetRunStamp?.().practice)).toBe(true);
  await activate(page.locator('#leaveMeadow'), hasTouch);
  await expect(expert).toHaveAttribute('aria-checked', 'true');
  await page.waitForFunction(() => window.__snowgliderGetRunStamp?.().practice === false);
  expect(await page.evaluate(() => window.rockPositions?.length)).toBeGreaterThan(0);
});
