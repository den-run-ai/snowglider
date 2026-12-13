import { type Locator, type Page } from '@playwright/test';
import { PHYSICS_VERSION } from '../../src/run-context.ts';
import { test, expect } from './fixtures';
import { gotoGame, mockFirebase, startGame, type GameWindow } from './helpers';

type MockUser = { uid: string; isAnonymous: boolean; displayName: string | null; email: string | null };
type FirebaseMock = {
  calls: { signInAnonymously: number; signOut: number };
  emitAuthState(user: MockUser | null): void;
  setAuthCurrentUser(user: MockUser | null): void;
  setNextPopupResult(result: { resolve?: unknown; reject?: unknown } | null): void;
  setNextLinkResult(result: { resolve?: unknown; reject?: unknown } | null): void;
};

async function activate(button: Locator, touch: boolean): Promise<void> {
  if (touch) await button.tap();
  else await button.click();
}

async function expectUsable(page: Page, selector: string): Promise<void> {
  const button = page.locator(selector);
  await expect(button).toBeVisible();
  await expect(button).toBeEnabled();
  await button.scrollIntoViewIfNeeded();
  const geometry = await button.evaluate(el => {
    const box = el.getBoundingClientRect();
    const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return {
      width: box.width, height: box.height,
      left: box.left, right: box.right,
      unclipped: el.scrollWidth <= el.clientWidth + 1,
      reachable: !!hit && el.contains(hit),
    };
  });
  expect(geometry.width, `${selector} touch width`).toBeGreaterThanOrEqual(44);
  expect(geometry.height, `${selector} touch height`).toBeGreaterThanOrEqual(44);
  expect(geometry.left).toBeGreaterThanOrEqual(-1);
  expect(geometry.right).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
  expect(geometry.unclipped, `${selector} label is not clipped`).toBe(true);
  expect(geometry.reachable, `${selector} receives taps`).toBe(true);
}

test('Google, GitHub, guest upgrade and logout remain usable across menu and results', async ({ page, hasTouch, baseURL }, testInfo) => {
  await mockFirebase(page, baseURL);
  await gotoGame(page);
  await page.waitForFunction(() => window.AuthModule?.isFirebaseAvailable?.().auth === true);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as FirebaseMock;
    fb.emitAuthState(null);
    fb.setNextPopupResult({ reject: { code: 'auth/popup-blocked', message: 'blocked' } });
  });
  for (const selector of ['#loginBtn', '#githubLoginBtn', '#guestLoginBtn']) await expectUsable(page, selector);

  const dialogs: string[] = [];
  page.on('dialog', async dialog => { dialogs.push(dialog.message()); await dialog.accept(); });
  await activate(page.locator('#loginBtn'), hasTouch);
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toMatch(/allow pop-ups/i);
  await expect(page.locator('#loginBtn')).toBeEnabled();

  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as FirebaseMock;
    fb.setNextPopupResult({ reject: { code: 'auth/popup-closed-by-user', message: 'cancelled' } });
  });
  await activate(page.locator('#githubLoginBtn'), hasTouch);
  await expect(page.locator('#githubLoginBtn')).toBeEnabled();
  expect(dialogs).toHaveLength(1);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as FirebaseMock;
    fb.setNextPopupResult(null);
  });
  await activate(page.locator('#guestLoginBtn'), hasTouch);
  await expect.poll(() => page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    return (await import(/* @vite-ignore */ path) as FirebaseMock).calls.signInAnonymously;
  })).toBe(1);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as FirebaseMock;
    const user = { uid: 'guest-ui', isAnonymous: true, displayName: null, email: null };
    fb.setAuthCurrentUser(user);
    fb.emitAuthState(user);
  });
  await expect(page.locator('#authUI')).toBeHidden();
  await expectUsable(page, '#profileChip');
  await activate(page.locator('#profileChip'), hasTouch);
  await expect(page.locator('#profileChip')).toHaveAttribute('aria-expanded', 'true');
  for (const selector of ['#loginBtn', '#githubLoginBtn']) await expectUsable(page, selector);
  await testInfo.attach('guest-account-controls', {
    body: await page.locator('#authContainer').screenshot(), contentType: 'image/png',
  });
  await page.locator('#githubLoginBtn').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#profileChip')).toBeFocused();
  await expect(page.locator('#authUI')).toBeHidden();
  await activate(page.locator('#profileChip'), hasTouch);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as FirebaseMock;
    fb.setNextLinkResult({ resolve: { user: {
      uid: 'guest-ui', isAnonymous: false,
      displayName: 'Alexandra A Very Long Display Name', email: 'ui@example.invalid', photoURL: null,
    } } });
  });
  await activate(page.locator('#githubLoginBtn'), hasTouch);
  await expect(page.locator('#profileName')).toHaveText('Alexandra A Very Long Display Name');
  await expect(page.locator('#authUI')).toBeHidden();
  await expectUsable(page, '#logoutBtn');
  expect(await page.evaluate(() => window.AuthModule?.getAuthState?.().user?.uid)).toBe('guest-ui');

  await startGame(page);
  await page.evaluate(() => {
    (window as GameWindow).gameActive = false;
    window.showGameOver?.('You hit a tree!');
  });
  await expect(page.locator('#gameOverOverlay #authContainer')).toBeHidden();
  await activate(page.locator('#moreRunOptions'), hasTouch);
  await expect(page.locator('#gameOverOverlay #authContainer')).toBeVisible();
  await expectUsable(page, '#logoutBtn');
  await activate(page.locator('#logoutBtn'), hasTouch);
  await expect.poll(() => page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    return (await import(/* @vite-ignore */ path) as FirebaseMock).calls.signOut;
  })).toBe(1);
  await page.evaluate(async () => {
    const path = '/tests/mocks/firebase.mjs';
    const fb = await import(/* @vite-ignore */ path) as FirebaseMock;
    fb.setAuthCurrentUser(null);
    fb.emitAuthState(null);
  });
  for (const selector of ['#loginBtn', '#githubLoginBtn', '#guestLoginBtn']) await expectUsable(page, selector);
  await expect(page.locator('#gameOverOverlay')).toBeVisible();
});

test('all social targets fit narrow results and native share fallback remains reachable', async ({ page, hasTouch }, testInfo) => {
  await page.addInitScript(() => localStorage.setItem('snowgliderDifficulty', 'expert'));
  await gotoGame(page);
  await startGame(page);
  await page.evaluate(async () => {
    const coursePath = '/src/course.ts';
    const { CourseModule } = await import(/* @vite-ignore */ coursePath) as typeof import('../../src/course.js');
    CourseModule.addAirScore(125);
    // Set the live simulation clock through the existing test seam, then take
    // the REAL successful-finish path (panel placement, focus, account controls,
    // and scrolling included). No independently assembled result fixture.
    Object.defineProperty(navigator, 'share', {
      configurable: true, value: () => Promise.reject(new Error('native sharing unavailable')),
    });
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true, value: { writeText: () => Promise.reject(new Error('clipboard denied')) },
    });
    (window as unknown as Window & { simElapsed: number }).simElapsed = 30;
    window.showGameOver?.('You reached the end of the slope!');
    // Record any deferred start toast that tries to appear after results. Keep
    // observing beyond the orchestrator's 1.5s delay while exercising the menu.
    const w = window as Window & { __resultToastCheck?: Promise<boolean>; __shareOpened?: string[] };
    let staleToast = [...document.body.children].some(el => el.textContent === 'Get Ready!');
    const observer = new MutationObserver(() => {
      staleToast ||= [...document.body.children].some(el => el.textContent === 'Get Ready!');
    });
    observer.observe(document.body, { childList: true });
    w.__resultToastCheck = new Promise(resolve => setTimeout(() => {
      observer.disconnect();
      resolve(staleToast);
    }, 1700));
    w.__shareOpened = [];
    window.open = url => { w.__shareOpened!.push(String(url)); return null; };
  });
  await page.locator('#courseResult > div').first().scrollIntoViewIfNeeded();
  await expect(page.locator('#audioControlBtn')).toBeHidden();
  await testInfo.attach('result-heading-viewport', {
    body: await page.screenshot(), contentType: 'image/png',
  });
  await activate(page.locator('#shareResultBtn'), hasTouch);
  await expect(page.locator('#shareMenu')).toBeVisible();
  await expect(page.locator('#courseResult')).not.toContainText(/Infinity|NaN/);
  await expect(page.locator('#resultDifficulty')).toContainText('Expert');
  await expect(page.locator('#resultAirScore')).toContainText('125');
  // If software rendering made this run ineligible, the course card must
  // agree with the overlay's explicit "not recorded" status.
  if (await page.locator('#syncStatus').filter({ hasText: /not recorded/i }).count()) {
    await expect(page.locator('#courseResult')).not.toContainText(/First descent|New record|Silver run|Bronze run/);
  }
  for (const platform of ['x', 'facebook', 'linkedin', 'whatsapp', 'reddit', 'telegram']) {
    await expectUsable(page, `#share-${platform}-btn`);
    await activate(page.locator(`#share-${platform}-btn`), hasTouch);
  }
  expect(await page.evaluate(() => (window as Window & { __shareOpened?: string[] }).__shareOpened)).toHaveLength(6);
  await page.locator('#shareMenu').scrollIntoViewIfNeeded();
  await testInfo.attach('expanded-result-sharing-viewport', {
    body: await page.screenshot(), contentType: 'image/png',
  });
  await page.evaluate(() => {
    const w = window as Window & { __shareCopied?: string[] };
    w.__shareCopied = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text: string) => {
      w.__shareCopied!.push(text);
      return Promise.resolve();
    } } });
  });
  await expectUsable(page, '#shareCopyBtn');
  await expect(page.locator('#shareCopyBtn')).toHaveText('🔗 Copy result + link');
  await activate(page.locator('#shareCopyBtn'), hasTouch);
  await expect(page.locator('#shareCopyBtn')).toHaveText(/Copied/);
  const copied = await page.evaluate(() => (window as Window & { __shareCopied?: string[] }).__shareCopied);
  expect(copied).toHaveLength(1);
  expect(copied![0]).toContain('Expert');
  expect(copied![0]).toContain('30.00s');
  expect(copied![0]).toContain('Air score: 125');
  expect(copied![0]).toContain('https://snowglider.ai/');
  await page.locator('#shareCopyBtn').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('#shareResultBtn')).toBeFocused();
  await expect(page.locator('#shareMenu')).toBeHidden();
  await expect(page.locator('#gameOverOverlay')).toBeVisible();
  await expectUsable(page, '#shareImageBtn');
  await expect(page.locator('#shareImageBtn')).toHaveText(hasTouch ? '📸 Share run image' : '📸 Download run image');
  expect(await page.evaluate(() => (window as Window & { __resultToastCheck?: Promise<boolean> }).__resultToastCheck),
    'no delayed Get Ready toast appears over results').toBe(false);
});


type NativeShareProbe = {
  calls: Array<{
    text: string;
    url: string;
    files: Array<{ name: string; type: string; size: number }>;
    userActivation: boolean | null;
  }>;
  copies: string[];
  cancel: boolean;
};

test('native sharing keeps playable links, copy and prepared PNGs separate', async ({ page, hasTouch, baseURL }) => {
  test.skip(!hasTouch, 'The native sheet is the mobile sharing path.');
  await mockFirebase(page, baseURL);
  await page.addInitScript(() => {
    localStorage.setItem('snowgliderDifficulty', 'black');
    const w = window as unknown as Window & { __nativeShareProbe: NativeShareProbe };
    w.__nativeShareProbe = { calls: [], copies: [], cancel: false };
    Object.defineProperty(navigator, 'share', { configurable: true, value: (data: ShareData) => {
      w.__nativeShareProbe.calls.push({
        text: data.text ?? '',
        url: data.url ?? '',
        files: (data.files ?? []).map(file => ({ name: file.name, type: file.type, size: file.size })),
        userActivation: navigator.userActivation?.isActive ?? null,
      });
      return w.__nativeShareProbe.cancel
        ? Promise.reject(new DOMException('Share cancelled', 'AbortError')) : Promise.resolve();
    } });
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: (text: string) => { w.__nativeShareProbe.copies.push(text); return Promise.resolve(); },
    } });
  });
  await gotoGame(page, '?intro=off&utm_source=instagram&utm_medium=social');
  await startGame(page);
  await page.evaluate(async () => {
    const coursePath = '/src/course.ts';
    const { CourseModule } = await import(/* @vite-ignore */ coursePath) as typeof import('../../src/course.js');
    CourseModule.addAirScore(125);
    (window as unknown as Window & { simElapsed: number }).simElapsed = 30;
    window.showGameOver?.('You reached the end of the slope!');
  });
  const primary = page.locator('#shareResultBtn');
  const image = page.locator('#shareImageBtn');
  const copy = page.locator('#shareCopyBtn');
  await expect(image).toBeEnabled(); // ensure native link sharing cannot depend on PNG readiness
  await expect(primary).toHaveText('🔗 Share link');
  await expect(image).toHaveText('📸 Share run image');
  let downloads = 0;
  page.on('download', () => { downloads++; });
  const probe = () => page.evaluate(() => (window as unknown as Window & { __nativeShareProbe: NativeShareProbe }).__nativeShareProbe);
  await expect(page.locator('#shareMenu')).toBeHidden();
  await expectUsable(page, '#shareCopyBtn');
  await activate(copy, hasTouch);
  await expect(copy).toHaveText(/Copied/);
  expect((await probe()).calls).toHaveLength(0);
  expect((await probe()).copies).toHaveLength(1);

  // Some older native implementations ignore unknown `files` rather than
  // rejecting. Without canShare, the primary action must share text explicitly.
  await activate(primary, hasTouch);
  await expect.poll(async () => (await probe()).calls.length).toBe(1);
  expect((await probe()).calls[0]!.files).toHaveLength(0);
  const link = (await probe()).calls[0]!;
  // A timing-compromised finish still shares the completed tier, without a target.
  const invitation = 'https://snowglider.ai/?play=black&via=share';
  expect([invitation, invitation + `&target=30000&runv=${PHYSICS_VERSION}`]).toContain(link.url);
  expect((await probe()).copies[0]).toBe(`${link.text}\n${link.url}`);

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: () => false });
  });
  await activate(primary, hasTouch);
  await expect.poll(async () => (await probe()).calls.length).toBe(2);
  expect((await probe()).calls[1]!.files).toHaveLength(0);

  // Even with file support, the primary action always hands off a playable
  // structured URL. Only an explicit image tap may share a file.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: (data: ShareData) =>
      data.files?.length === 1 && data.files[0]?.type === 'image/png',
    });
  });
  await activate(primary, hasTouch);
  await expect.poll(async () => (await probe()).calls.length).toBe(3);
  const primaryPayload = (await probe()).calls[2]!;
  expect(primaryPayload).toMatchObject({ files: [], url: link.url, text: link.text });
  if (primaryPayload.userActivation !== null) expect(primaryPayload.userActivation).toBe(true);
  await expectUsable(page, '#shareImageBtn');
  await activate(image, hasTouch);
  await expect.poll(async () => (await probe()).calls.length).toBe(4);
  const successful = (await probe()).calls[3]!;
  expect(successful.files).toHaveLength(1);
  expect(successful.files[0]).toMatchObject({ name: 'snowglider-run.png', type: 'image/png' });
  expect(successful.files[0]!.size).toBeGreaterThan(0);
  expect(successful.text).toContain('Black');
  expect(successful.text).toContain('30.00s');
  expect(successful.text).toContain('Air score: 125');
  expect(successful.text).toContain(link.url);
  // Engines without UserActivation cannot expose this observation; engines that
  // do must still have the tap's activation when share() is invoked.
  if (successful.userActivation !== null) expect(successful.userActivation).toBe(true);

  await page.evaluate(() => { (window as unknown as Window & { __nativeShareProbe: NativeShareProbe }).__nativeShareProbe.cancel = true; });
  await activate(image, hasTouch);
  await expect.poll(async () => (await probe()).calls.length).toBe(5);
  await expect(image).toBeEnabled();
  expect((await probe()).copies).toHaveLength(1);
  expect(downloads, 'cancelled native image share must not download automatically').toBe(0);
  await expect(page.locator('#shareMenu')).toBeHidden();

  // Explicitly asking for an image still works without file-share support, and
  // reports only that the browser download started, not that a file was saved.
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'canShare', { configurable: true, value: undefined });
  });
  const downloaded = page.waitForEvent('download');
  await activate(image, hasTouch);
  expect((await downloaded).suggestedFilename()).toBe('snowglider-run.png');
  await expect(image).toHaveText('✅ Download started');
  expect((await probe()).calls).toHaveLength(5);
});

test('a shared time reaches a new player, survives retry and cannot leak into a wipeout', async ({ page, hasTouch, baseURL }, testInfo) => {
  // Exercise a fresh recipient on desktop and touch; full platform coverage of
  // the controls themselves lives in the two tests above.
  test.skip(!['chromium', 'Android Chrome'].includes(testInfo.project.name), 'Check both pointer types once.');
  await mockFirebase(page, baseURL);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
      writeText: (text: string) => { (window as Window & { copied?: string }).copied = text; return Promise.resolve(); },
    } });
  });
  await gotoGame(page, `?play=blue&via=share&target=24500&runv=${PHYSICS_VERSION}&intro=off&utm_source=instagram&eztrees=1`);
  await expect(page.locator('#difficultyPicker [data-difficulty="blue"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#gameIntro')).toContainText('24.50s');
  await page.waitForFunction(() => window.terrainMesh?.parent?.children.some(child => child.userData.forestPart === 'ezBranches'));
  await expect(page.locator('#startGameButton')).toBeEnabled();
  await testInfo.attach('friend-invitation', { body: await page.screenshot(), contentType: 'image/png' });
  await activate(page.locator('#difficultyPicker [data-difficulty="black"]'), hasTouch);
  await expect(page.locator('#gameIntro')).not.toContainText('24.50s');
  await activate(page.locator('#difficultyPicker [data-difficulty="blue"]'), hasTouch);
  await startGame(page);
  await page.evaluate(() => window.showGameOver?.('Tree Collision'));
  await expect(page.locator('#crashShare')).toHaveCount(0);
  await activate(page.locator('#moreRunOptions'), hasTouch);
  await expect(page.locator('#crashShare')).toBeVisible();
  await expect(page.locator('#courseResult')).toHaveCount(0);
  await expect(page.locator('#shareImageBtn')).toBeEnabled();
  await testInfo.attach('wipeout-sharing', { body: await page.screenshot(), contentType: 'image/png' });
  await activate(page.locator('#shareResultBtn'), hasTouch);
  await activate(page.locator('#shareCopyBtn'), hasTouch);
  const text = await page.evaluate(() => (window as Window & { copied?: string }).copied);
  expect(text).toContain('wiped out');
  expect(text?.split('\n').pop()).toBe('https://snowglider.ai/?play=blue&via=share');
  await activate(page.locator('#restartButton'), hasTouch);
  await page.waitForFunction(() => (window as GameWindow).gameActive === true);
  await page.evaluate(() => {
    window.resetSnowman!();
    (window as Window & { simElapsed?: number }).simElapsed = 23.5;
    window.showGameOver?.('You reached the end of the slope!');
  });
  await expect(page.locator('#friendRunResult')).toContainText('1.00s faster');
  await expect(page.locator('#crashShare')).toHaveCount(0);
  await expect(page.locator('#shareResultBtn')).toHaveCount(1);
  await expect(page.locator('#shareImageBtn')).toBeEnabled();
  await page.locator('#shareResultBtn').scrollIntoViewIfNeeded();
  await testInfo.attach('friend-result', { body: await page.screenshot(), contentType: 'image/png' });
  await activate(page.locator('#shareResultBtn'), hasTouch);
  await activate(page.locator('#shareCopyBtn'), hasTouch);
  const reply = await page.evaluate(() => (window as Window & { copied?: string }).copied);
  expect(reply?.split('\n').pop()).toBe(`https://snowglider.ai/?play=blue&via=share&target=23500&runv=${PHYSICS_VERSION}`);
});

test('a shared run follows repeated level changes on replay and reload', async ({ page, hasTouch, baseURL }, testInfo) => {
  test.skip(!['chromium', 'Mobile Safari'].includes(testInfo.project.name), 'One pointer and one touch browser.');
  test.setTimeout(180_000); // Three WebGL scenes plus a reload on a software GPU.
  await mockFirebase(page, baseURL);
  await page.addInitScript(() => {
    // The saved preference must not mask a stale address on reload.
    Storage.prototype.getItem = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
    Storage.prototype.setItem = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
  });
  await gotoGame(page, `?play=blue&via=share&target=24500&runv=${PHYSICS_VERSION}&intro=off#run`);
  await expect(page.locator('#gameIntro')).toContainText('24.50s');
  await startGame(page);
  for (const [tier, label] of [['black', 'Black'], ['expert', 'Expert']] as const) {
    await page.evaluate(() => window.showGameOver?.('Tree Collision'));
    await activate(page.locator(`#finishDifficultyPicker [data-difficulty="${tier}"]`), hasTouch);
    await activate(page.locator('#restartButton'), hasTouch);
    await page.waitForFunction(() => (window as GameWindow).gameActive === true);
    await expect(page.locator('#levelValue')).toContainText(label);
    const url = new URL(page.url());
    expect(url.searchParams.get('play')).toBe(tier);
    for (const key of ['via', 'target', 'runv']) expect(url.searchParams.has(key)).toBe(false);
    expect(url.searchParams.get('intro')).toBe('off');
    expect(url.hash).toBe('#run');
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('#difficultyPicker [data-difficulty="expert"]')).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('#gameIntro')).not.toContainText('24.50s');
  expect(new URL(page.url()).searchParams.has('play')).toBe(false);
});
