import { createServer, type Server } from 'node:http';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { extname, join, resolve, sep } from 'node:path';
import { test, expect, type Page } from '@playwright/test';

// The update prompt across releases (register-sw.ts + update-ui.ts), against the
// production build. `vite preview` serves one release, so this spec serves dist/
// itself and swaps two files to play a deploy. A later release differs from the
// build by its shell revision, which gives the worker script new bytes, and by a
// trailing comment in index.html that names it.

const TYPES: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml', '.png': 'image/png',
};

interface Releases { origin: string; deploy(name: string): void; close(): Promise<void> }

async function isFile(path: string): Promise<boolean> {
  try { return (await stat(path)).isFile(); } catch { return false; }
}

async function serveReleases(root: string, names: string[]): Promise<Releases> {
  const dist = resolve('dist');
  // The first release is the build. Each later one overrides its worker and shell.
  const overrides = new Map<string, string>([[names[0]!, dist]]);
  for (const name of names.slice(1)) {
    const dir = join(root, name);
    await mkdir(dir, { recursive: true });
    const source = await readFile(join(dist, 'sw.js'), 'utf8');
    const released = source.replace(/"revision":"[0-9a-f]+","url":"index\.html"/,
      `"revision":"${name}","url":"index.html"`);
    if (released === source) throw new Error('The shell revision was not found in dist/sw.js.');
    await writeFile(join(dir, 'sw.js'), released);
    await writeFile(join(dir, 'index.html'), `${await readFile(join(dist, 'index.html'), 'utf8')}\n<!-- ${name} -->\n`);
    overrides.set(name, dir);
  }
  let live = dist;
  const server: Server = createServer((request, response) => {
    void (async () => {
      const path = decodeURIComponent(new URL(request.url ?? '/', 'http://localhost').pathname);
      const name = path.endsWith('/') ? `${path}index.html` : path;
      const released = join(live, name);
      const file = await isFile(released) ? released : join(dist, name);
      const inside = file.startsWith(dist + sep) || file.startsWith(live + sep);
      if (!inside || !await isFile(file)) {
        response.writeHead(404);
        response.end();
        return;
      }
      response.writeHead(200, {
        'content-type': TYPES[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store',
      });
      response.end(await readFile(file));
    })();
  });
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    deploy(name) { live = overrides.get(name)!; },
    close: () => new Promise<void>(done => server.close(() => done())),
  };
}

/** The release named by the shell this document was parsed from. */
function runningRelease(page: Page): Promise<string> {
  return page.evaluate(() => {
    const last = document.lastChild;
    return last instanceof Comment ? last.data.trim() : 'first';
  });
}

/** One update check, as a navigation makes. Resolves once the found worker waits. */
async function checkForUpdate(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const before = registration?.waiting ?? null;
    await registration?.update();
    for (let tries = 0; tries < 200; tries++) {
      if (registration?.waiting && registration.waiting !== before && !registration.installing) return;
      await new Promise(done => setTimeout(done, 50));
    }
    throw new Error('The new release never reached the waiting state.');
  });
}

async function openOnFirstRelease(page: Page, releases: Releases): Promise<void> {
  // Keep the page on this machine: the production shell also names outside hosts.
  await page.context().route(url => !url.href.startsWith(releases.origin), route => route.abort());
  await page.goto(`${releases.origin}/`, { waitUntil: 'load' });
  await page.waitForFunction(() => navigator.serviceWorker?.controller?.state === 'activated',
    undefined, { timeout: 30_000 });
  // A second visit, now served by the first release's worker from its cache.
  await page.reload({ waitUntil: 'load' });
  await expect(page.locator('#startGameButton')).toBeVisible();
  expect(await runningRelease(page)).toBe('first');
}

test.describe('PWA update prompt', () => {
  let releases: Releases;
  test.afterEach(async () => { await releases?.close(); });

  test('Reload applies an update found during the visit', async ({ page }, testInfo) => {
    releases = await serveReleases(testInfo.outputPath('releases'), ['first', 'second']);
    await openOnFirstRelease(page, releases);

    releases.deploy('second');
    await checkForUpdate(page);
    await expect(page.locator('#swUpdateBanner')).toBeVisible();
    expect(await runningRelease(page), 'the update waits for the player').toBe('first');

    await Promise.all([page.waitForEvent('load', { timeout: 20_000 }), page.locator('#swUpdateReload').click()]);
    await expect(page.locator('#startGameButton')).toBeVisible();
    expect(await runningRelease(page)).toBe('second');
    await expect(page.locator('#swUpdateBanner')).toHaveCount(0);
  });

  test('Reload applies the release that superseded a waiting update', async ({ page }, testInfo) => {
    releases = await serveReleases(testInfo.outputPath('releases'), ['first', 'second', 'third']);
    await openOnFirstRelease(page, releases);

    releases.deploy('second');
    await checkForUpdate(page);
    await expect(page.locator('#swUpdateBanner')).toBeVisible();

    // A second deploy before the player presses Reload. The second release's worker
    // becomes redundant, and the banner on screen was made for it.
    releases.deploy('third');
    await checkForUpdate(page);
    await expect(page.locator('#swUpdateBanner')).toHaveCount(1);
    expect(await runningRelease(page)).toBe('first');

    await Promise.all([page.waitForEvent('load', { timeout: 20_000 }), page.locator('#swUpdateReload').click()]);
    await expect(page.locator('#startGameButton')).toBeVisible();
    expect(await runningRelease(page)).toBe('third');
    await expect(page.locator('#swUpdateBanner')).toHaveCount(0);
  });
});
