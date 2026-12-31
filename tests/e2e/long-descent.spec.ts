// The long run to the lake (?descent=long, docs/LONG_DESCENT.md) in a real browser.
//
// The Node suites prove the plan, the built world and the session rules. This
// spec checks what a player meets: the offer on a finished run's result sheet and
// the way back, the longer course on the HUD, the old finish line as a gate, a
// finish on the lake that records nothing, a share link without the flag, and
// the ordinary address exactly as it was. It also measures what the added ground
// costs to draw against the canonical run.
import { test, expect, type Page } from '@playwright/test';
import { gotoGame, startGame } from './helpers';
import type { SceneContext } from '../../src/game/scene-setup.js';

const FINISH_REASON = 'You reached the end of the slope!';
const CANONICAL_WORLD_SEED = 0x531060d5;

type RunWindow = Window & {
  transitionEvents?: string[];
  pos: { x: number; y: number; z: number };
  velocity: { x: number; z: number };
  gameActive: boolean;
  simElapsed: number;
  lastAvalancheZ: number;
  treePositions: Array<{ x: number; z: number }>;
  rockPositions: Array<{ x: number; z: number; kind?: string }>;
  terrainMesh?: { parent?: { children: Array<{ name: string; userData: Record<string, unknown> }> } };
  __snowgliderGetRunStamp?: () => { seed: number | null; practice: boolean; nonce: number; physicsVersion: number };
  renderer?: {
    info: { render: { calls: number; triangles: number }; memory: { geometries: number; textures: number }; programs?: unknown[] };
  };
};

/** Blue, no intro, and the steer prompt already seen: the same footing for both addresses. */
async function prepare(page: Page): Promise<void> {
  await page.addInitScript(() => {
    localStorage.setItem('snowgliderDifficulty', 'blue');
  });
  await page.setViewportSize({ width: 1280, height: 720 });
}

function world(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as RunWindow;
    const children = w.terrainMesh?.parent?.children ?? [];
    return {
      lower: children.some(c => c.name === 'terrain-lower'),
      village: children.some(c => c.name === 'descent-village'),
      trees: w.treePositions.length,
      rocks: w.rockPositions.length,
      cabins: w.rockPositions.filter(r => r.kind === 'cabin').length,
      lowestTree: Math.min(...w.treePositions.map(t => t.z)),
      stamp: w.__snowgliderGetRunStamp?.() ?? null,
    };
  });
}

/** The HUD's distance to the finish, read together with the rider's position. */
function hud(page: Page) {
  return page.evaluate(() => {
    const text = document.getElementById('courseHud')?.textContent ?? '';
    return {
      remaining: Number(/(\d+) m to finish/.exec(text)?.[1]),
      z: (window as unknown as RunWindow).pos.z,
    };
  });
}

/** Put the rider on the line at `z`, moving downhill, and wait until it has skied past `untilZ`. */
async function skiFrom(page: Page, z: number, untilZ: number): Promise<void> {
  await page.evaluate(([startZ]) => {
    const w = window as unknown as RunWindow;
    w.pos.x = 0;
    w.pos.z = startZ!;
    w.velocity.x = 0;
    w.velocity.z = -6;
    // The jump is not a descent: it must not break a slide loose.
    w.lastAvalancheZ = startZ!;
  }, [z]);
  await page.waitForFunction(([target]) => {
    const w = window as unknown as RunWindow;
    return !w.gameActive || w.pos.z < target!;
  }, [untilZ], { timeout: 120_000 });
}

/**
 * End the run the way the other specs do: a plausible clock and the finish reason,
 * through the game's own result path. A live loop owns the simulation clock, so a
 * teleported rider that crosses the real line has only been skiing for a second or
 * two, which is below every level's floor and builds no result panel.
 */
async function finishWithTime(page: Page, seconds: number): Promise<void> {
  await page.evaluate(([time, reason]) => {
    const w = window as unknown as { simElapsed: number; showGameOver: (r: string) => void };
    w.simElapsed = time;
    w.showGameOver(reason);
  }, [seconds, FINISH_REASON] as const);
  await expect(page.locator('#gameOverOverlay')).toBeVisible();
}

function records(page: Page) {
  return page.evaluate(() => ({
    keys: Object.keys(localStorage).filter(key => /best|ghost|split|pending|daily/i.test(key)).sort(),
    text: document.getElementById('gameOverOverlay')?.textContent ?? '',
    detail: document.getElementById('gameOverDetail')?.textContent ?? '',
    z: (window as unknown as RunWindow).pos.z,
    y: (window as unknown as RunWindow).pos.y,
  }));
}

test.describe('long run to the lake', () => {
  test('?descent=long runs past the old finish to a finish on the lake', async ({ page }) => {
    // Three stretches are skied for real; a software-rendered browser on a busy
    // machine advances the simulation at a fraction of real time.
    test.setTimeout(300_000);
    await prepare(page);
    await gotoGame(page, '?descent=long&intro=off');
    await startGame(page);

    const built = await world(page);
    expect(built.lower, 'the added ground is in the scene').toBe(true);
    expect(built.village, 'the cabins are in the scene').toBe(true);
    expect(built.cabins).toBeGreaterThanOrEqual(12);
    expect(built.trees, 'the forest thins out below the canonical trees').toBeGreaterThan(201 + 20);
    expect(built.lowestTree).toBeLessThan(-200);
    // Same mountain, but a practice run: nothing this run does can be recorded.
    expect(built.stamp).toMatchObject({ seed: CANONICAL_WORLD_SEED, practice: true, nonce: 0 });

    // The HUD measures the long course: 340 m from the start gate to the lake.
    const atStart = await hud(page);
    expect(atStart.remaining).toBeGreaterThan(325);
    expect(atStart.remaining).toBeLessThanOrEqual(340);
    expect(Math.abs(atStart.remaining - (atStart.z + 355))).toBeLessThan(4);

    // It counts down as the rider descends.
    await page.waitForFunction(() => (window as unknown as RunWindow).pos.z < -25);
    const later = await hud(page);
    expect(later.remaining).toBeLessThan(atStart.remaining);
    expect(Math.abs(later.remaining - (later.z + 355))).toBeLessThan(4);

    // The old finish line is a gate now: crossing it does not end the run.
    await skiFrom(page, -188, -204);
    expect(await page.evaluate(() => (window as unknown as RunWindow).gameActive), 'still skiing below z = -195').toBe(true);
    await expect(page.locator('#gameOverOverlay')).toBeHidden();
    const below = await hud(page);
    expect(below.remaining, 'more than 140 m still to go below the old finish').toBeGreaterThan(140);
    expect(Math.abs(below.remaining - (below.z + 355))).toBeLessThan(4);

    // Ski the last metres across the ice: the kernel ends the run on the lake line.
    await skiFrom(page, -346, -400);
    await expect(page.locator('#gameOverOverlay')).toBeVisible();
    const end = await records(page);
    expect(end.detail).toBe(FINISH_REASON);
    expect(end.z, 'the run ended at the lake finish').toBeLessThan(-355);
    expect(end.z).toBeGreaterThan(-358);
    expect(end.y, 'the rider is on the lake ice').toBeCloseTo(-36.55, 1);
    expect(end.keys).toEqual([]);
  });

  test('a preview finish is unranked, saves nothing and shares no flag', async ({ page }) => {
    await prepare(page);
    await gotoGame(page, '?descent=long&intro=off');
    await startGame(page);
    await finishWithTime(page, 58);
    await expect(page.locator('#courseResult')).toBeVisible();
    const end = await records(page);
    // Five gates and the finish: the three forest gates, the old finish line and the cabins.
    expect(end.text).toContain('CHECKPOINT 5');
    expect(end.text).not.toContain('CHECKPOINT 6');
    expect(end.text).toContain('Lake finish!');
    expect(end.text).toContain('Long run to the lake. Not ranked: your classic times and boards are unchanged.');
    expect(end.text).toContain('This run was not saved as a personal best.');
    expect(end.text).not.toMatch(/preview/i);
    // The way back to the classic run sits above the level picker.
    await expect(page.locator('#gameOverActions > #courseSwitch')).toContainText('Back to the classic run');
    expect(end.text).not.toMatch(/new (personal )?best|saved to/i);
    expect(end.keys, 'no best, ghost, split, queue or Daily record was written').toEqual([]);

    // Sharing rebuilds the link from the run: no flag, no seed, no time to beat.
    await page.evaluate(() => {
      const w = window as Window & { __shared?: string[] };
      w.__shared = [];
      window.open = url => { w.__shared!.push(decodeURIComponent(String(url))); return null; };
      Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
        writeText: (text: string) => { w.__shared!.push(text); return Promise.resolve(); },
      } });
    });
    await page.click('#shareResultBtn');
    await expect(page.locator('#shareMenu')).toBeVisible();
    await page.click('#share-x-btn');
    await page.click('#share-whatsapp-btn');
    await page.click('#shareCopyBtn');
    await expect(page.locator('#shareCopyBtn')).toHaveText(/Copied/);
    const shared = await page.evaluate(() => (window as Window & { __shared?: string[] }).__shared ?? []);
    expect(shared).toHaveLength(3);
    for (const text of shared) {
      expect(text).toContain('https://snowglider.ai/?play=blue&via=share');
      expect(text).not.toContain('descent');
      expect(text).not.toContain('seed=');
      expect(text).not.toContain('target=');
    }

    // Play again stays in the preview.
    await page.click('#restartButton');
    await expect(page.locator('#gameOverOverlay')).toBeHidden();
    await page.waitForFunction(() => (window as unknown as RunWindow).gameActive === true);
    expect((await world(page)).stamp?.practice).toBe(true);
    expect((await hud(page)).remaining).toBeGreaterThan(325);
    expect(new URL(page.url()).searchParams.get('descent')).toBe('long');
  });

  test('the ordinary address is unchanged: 180 m, ranked, finish at the old line', async ({ page }) => {
    test.setTimeout(180_000);
    await prepare(page);
    await gotoGame(page, '?intro=off');
    await startGame(page);

    const built = await world(page);
    expect(built.lower).toBe(false);
    expect(built.village).toBe(false);
    expect(built.cabins).toBe(0);
    // The production Blue layout (tests/helpers/course-layout.ts).
    expect([built.trees, built.rocks]).toEqual([201, 114]);
    expect(built.lowestTree).toBeGreaterThan(-200);
    expect(built.stamp).toMatchObject({ seed: CANONICAL_WORLD_SEED, practice: false });
    const atStart = await hud(page);
    expect(atStart.remaining).toBeGreaterThan(165);
    expect(atStart.remaining).toBeLessThanOrEqual(180);
    expect(Math.abs(atStart.remaining - (atStart.z + 195))).toBeLessThan(4);

    // The kernel still ends the run at the old line.
    await skiFrom(page, -188, -400);
    await expect(page.locator('#gameOverOverlay')).toBeVisible();
    const crossed = await records(page);
    expect(crossed.detail).toBe(FINISH_REASON);
    expect(crossed.z, 'the run ended at the canonical finish').toBeLessThan(-195);
    expect(crossed.z).toBeGreaterThan(-198);

    // The canonical result has today's three gates and no preview wording. (Whether
    // this finish stores a device best depends on frame pacing: a software-rendered
    // browser drops enough time to be flagged. tests/descent-session-tests.js holds
    // the positive control: a canonical finish saves, a preview finish is refused.)
    await page.click('#restartButton');
    await page.waitForFunction(() => (window as unknown as RunWindow).gameActive === true);
    await finishWithTime(page, 30);
    await expect(page.locator('#courseResult')).toBeVisible();
    const end = await records(page);
    expect(end.text).toContain('CHECKPOINT 3');
    expect(end.text).not.toContain('CHECKPOINT 4');
    expect(end.text).not.toContain('Long run to the lake');
    expect(end.text).not.toContain('Lake finish');
    expect(end.text).not.toContain('classic times and boards are unchanged');
    // A finished classic run is offered the long run, and nothing else changes.
    await expect(page.locator('#gameOverActions > #courseSwitch')).toContainText('Ski on to the lake');
    await expect(page.locator('#courseSwitch')).toContainText('not ranked');
    expect(new URL(page.url()).searchParams.has('descent')).toBe(false);
  });

  test('a finisher is offered the long run on the result sheet and can return to the classic run', async ({ page }) => {
    // Three scenes are built in this page under a software renderer.
    test.setTimeout(300_000);
    await prepare(page);
    await page.addInitScript(() => {
      const events: string[] = [];
      (window as unknown as RunWindow).transitionEvents = events;
      window.firebaseModules = { logEvent(name, params) {
        if (/^(course_switch|replay)_/.test(name)) events.push(name + '/' + String(params?.course));
      } };
    });
    const transitionEvents = () => page.evaluate(() => (window as unknown as RunWindow).transitionEvents);
    await gotoGame(page, '?intro=off');
    await startGame(page);
    expect((await world(page)).lower).toBe(false);

    // A crash is not a finish: no offer.
    await page.evaluate(() => (window as unknown as { showGameOver: (r: string) => void }).showGameOver('BANG!!! You hit a tree!'));
    await expect(page.locator('#gameOverOverlay')).toBeVisible();
    await expect(page.locator('#courseSwitch')).toHaveCount(0);
    await page.click('#restartButton');
    await page.waitForFunction(() => (window as unknown as RunWindow).gameActive === true);

    // A classic Blue finish: the offer, above the level picker, with a real address.
    await finishWithTime(page, 31);
    const offer = page.locator('#gameOverActions > #courseSwitch');
    await expect(offer).toBeVisible();
    await expect(offer).toContainText('Ski on to the lake');
    await expect(offer).toContainText('Bonus run \u00B7 340 m \u00B7 harder \u00B7 not ranked');
    const offerUrl = new URL(await offer.evaluate(a => (a as HTMLAnchorElement).href));
    expect(offerUrl.searchParams.get('descent')).toBe('long');
    expect(offerUrl.searchParams.get('play')).toBe('blue');
    const layout = await page.evaluate(() => {
      const box = (id: string) => document.getElementById(id)!.getBoundingClientRect();
      const link = box('courseSwitch'), picker = box('finishDifficultyPicker'), restart = box('restartButton');
      return { linkBottom: link.bottom, linkHeight: link.height, pickerTop: picker.top,
        restartBottom: restart.bottom, viewport: window.innerHeight };
    });
    expect(layout.linkHeight).toBeGreaterThanOrEqual(44);
    expect(layout.linkBottom, 'the offer does not overlap the level picker').toBeLessThanOrEqual(layout.pickerTop + 0.5);
    expect(layout.restartBottom, 'Restart stays fully on screen').toBeLessThanOrEqual(layout.viewport + 0.5);
    // Whether the classic finish stored a device best depends on frame pacing.
    // Whatever it stored, the long runs below must leave it exactly as it is.
    const storedBefore = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)
      .filter(([key]) => /best|ghost|split|pending|daily/i.test(key)).sort()));

    // Take it: the page stays, the scene is rebuilt as the long run and the run starts.
    await page.evaluate(() => {
      (window as Window & { __samePage?: boolean }).__samePage = true;
      (window as unknown as RunWindow).transitionEvents!.length = 0;
    });
    await offer.click();
    await expect(page.locator('#gameOverOverlay')).toBeHidden();
    await page.waitForFunction(() => {
      const w = window as unknown as RunWindow;
      return w.gameActive === true && (w.terrainMesh?.parent?.children ?? []).some(c => c.name === 'terrain-lower');
    }, undefined, { timeout: 120_000 });
    expect(await page.evaluate(() => (window as Window & { __samePage?: boolean }).__samePage), 'no page load').toBe(true);
    const long = await world(page);
    expect(long.village).toBe(true);
    expect(long.stamp).toMatchObject({ seed: CANONICAL_WORLD_SEED, practice: true });
    expect(new URL(page.url()).searchParams.get('descent')).toBe('long');
    const longHud = await hud(page);
    expect(longHud.remaining).toBeGreaterThan(325);
    expect(longHud.remaining).toBeLessThanOrEqual(340);
    await expect.poll(transitionEvents).toEqual(['course_switch_requested/classic', 'course_switch_first_frame/long']);

    // A level change on the long run's sheet keeps the long run.
    await finishWithTime(page, 58);
    const back = page.locator('#gameOverActions > #courseSwitch');
    await expect(back).toContainText('Back to the classic run');
    await expect(back).toContainText('180 m \u00B7 ranked');
    await page.click('#finishDifficultyPicker [data-difficulty="black"]');
    await page.click('#restartButton');
    await page.waitForFunction(() => {
      const w = window as unknown as RunWindow;
      return w.gameActive === true && document.getElementById('gameOverOverlay')?.style.display !== 'flex'
        && (w.terrainMesh?.parent?.children ?? []).some(c => c.name === 'terrain-lower');
    }, undefined, { timeout: 120_000 });
    expect(new URL(page.url()).searchParams.get('descent')).toBe('long');
    expect((await world(page)).stamp?.practice).toBe(true);
    expect((await hud(page)).remaining).toBeGreaterThan(325);

    // A crash on the long run keeps the way back, with the other run options.
    await page.evaluate(() => (window as unknown as { showGameOver: (r: string) => void }).showGameOver('BANG!!! You hit a cabin!'));
    await expect(page.locator('#gameOverOverlay')).toBeVisible();
    await expect(page.locator('#courseSwitch')).toHaveCount(1);
    await expect(page.locator('#gameOverActions #courseSwitch')).toHaveCount(0);
    await page.click('#restartButton');
    await page.waitForFunction(() => (window as unknown as RunWindow).gameActive === true);

    // Finish and go back: the canonical, ranked course on the level now picked.
    await finishWithTime(page, 52);
    await expect(back).toContainText('Back to the classic run');
    await page.evaluate(() => { (window as unknown as RunWindow).transitionEvents!.length = 0; });
    await back.click();
    await page.waitForFunction(() => {
      const w = window as unknown as RunWindow;
      const names = (w.terrainMesh?.parent?.children ?? []).map(c => c.name);
      return w.gameActive === true && names.length > 0 && !names.includes('terrain-lower');
    }, undefined, { timeout: 120_000 });
    expect(await page.evaluate(() => (window as Window & { __samePage?: boolean }).__samePage), 'no page load').toBe(true);
    const classic = await world(page);
    expect(classic.village).toBe(false);
    expect(classic.cabins).toBe(0);
    expect(classic.stamp).toMatchObject({ seed: CANONICAL_WORLD_SEED, practice: false });
    const url = new URL(page.url());
    expect(url.searchParams.has('descent')).toBe(false);
    expect(url.searchParams.get('play')).toBe('black');
    const classicHud = await hud(page);
    expect(classicHud.remaining).toBeGreaterThan(165);
    expect(classicHud.remaining).toBeLessThanOrEqual(180);
    await expect.poll(transitionEvents).toEqual(['course_switch_requested/long', 'course_switch_first_frame/classic']);
    const storedAfter = await page.evaluate(() => JSON.stringify(Object.entries(localStorage)
      .filter(([key]) => /best|ghost|split|pending|daily/i.test(key)).sort()));
    expect(storedAfter, 'the long runs wrote and changed no record').toBe(storedBefore);
  });

  test('a repeated flag is not the preview', async ({ page }) => {
    await prepare(page);
    await gotoGame(page, '?intro=off&descent=long&descent=long');
    await startGame(page);
    const twice = await world(page);
    expect(twice.lower, 'a repeated flag is not the preview').toBe(false);
    expect(twice.stamp?.practice).toBe(false);
  });
});

// --- What the added ground costs to draw -------------------------------------

type PerfInfo = { calls: number; triangles: number; geometries: number; textures: number; programs: number };

// Every frame here is drawn by a software renderer, at about a second each on a
// busy runner, and one test visits eight stations: keep the frames per station few.
const SAMPLE_FRAMES = 4;

async function samplePeak(page: Page): Promise<PerfInfo> {
  const samples = await page.evaluate(async (count) => {
    const frames: PerfInfo[] = [];
    for (let i = 0; i < count; i++) {
      frames.push(await new Promise<PerfInfo>(resolve => requestAnimationFrame(() => {
        const info = (window as unknown as RunWindow).renderer!.info;
        resolve({
          calls: info.render.calls, triangles: info.render.triangles,
          geometries: info.memory.geometries, textures: info.memory.textures, programs: info.programs?.length ?? 0,
        });
      })));
    }
    return frames;
  }, SAMPLE_FRAMES);
  const peak = (key: keyof PerfInfo) => Math.max(...samples.map(sample => sample[key]));
  return { calls: peak('calls'), triangles: peak('triangles'), geometries: peak('geometries'), textures: peak('textures'), programs: peak('programs') };
}

/** Seed Math.random before any game script runs, as tests/e2e/perf-budget.spec.ts does,
 *  so the cosmetic layers that draw from it are the same in both measured runs. */
async function seedCosmetics(page: Page): Promise<void> {
  await page.addInitScript(() => {
    let s = 0x9e3779b9 >>> 0;
    Math.random = () => {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  });
}

/** Hold the rider still at `z` on the line, looking downhill in Follow, and sample the renderer. */
async function measureAt(page: Page, z: number): Promise<PerfInfo> {
  await page.evaluate(([at]) => {
    const w = window as unknown as RunWindow & Pick<SceneContext, 'cameraManager' | 'snowman'>;
    w.cameraManager.setMode('follow');
    w.pos.x = 0;
    w.pos.z = at!;
    w.velocity.x = 0;
    w.velocity.z = -0.5;
    // Measure the mountain, not a slide the jump would break loose.
    w.lastAvalancheZ = at!;
  }, [z]);
  expect(await page.evaluate(() => (window as unknown as RunWindow).gameActive), `the run is live at z=${z}`).toBe(true);
  // The next frame moves the rider's model to the new position. Seat the camera
  // behind it there and draw one frame from that seat before sampling. Waiting
  // for the follow smoothing to arrive instead cost twenty frames a station,
  // which put this test minutes from its timeout on a slow runner.
  await page.evaluate(() => new Promise<void>(resolve => {
    const w = window as unknown as RunWindow & Pick<SceneContext, 'cameraManager' | 'snowman'>;
    requestAnimationFrame(() => {
      w.cameraManager.initialize(w.snowman.position, w.snowman.rotation, w.velocity);
      requestAnimationFrame(() => resolve());
    });
  }));
  return samplePeak(page);
}

/**
 * Every geometry the scene holds, as the renderer counts them.
 *
 * `renderer.info.memory.geometries` goes up when a geometry is first drawn, so at
 * a station it counts whatever any camera has had in view since the page loaded.
 * The Auto camera swings wide of the start line during the first second of a run,
 * and how many frames it draws before the first station is set depends on the
 * machine. The forest chunk beside the start (four geometries) and the rock batch
 * above it were therefore counted in one load and not in the next: 276 or 281 for
 * the same canonical scene. One frame drawn with frustum culling off uploads every
 * geometry, which leaves a count that depends on the scene alone.
 */
async function countSceneGeometries(page: Page): Promise<number> {
  return page.evaluate(() => new Promise<number>(resolve => {
    const w = window as unknown as RunWindow & Pick<SceneContext, 'scene'>;
    const culled: Array<{ frustumCulled: boolean }> = [];
    w.scene.traverse(object => {
      if (object.frustumCulled) {
        object.frustumCulled = false;
        culled.push(object);
      }
    });
    // The game draws one whole frame between these two callbacks, whichever of
    // its own callback and the first one here the browser runs first.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      for (const object of culled) object.frustumCulled = true;
      resolve(w.renderer!.info.memory.geometries);
    }));
  }));
}

test.describe('long descent rendering cost @chromium', () => {
  test.skip(({ browserName }) => browserName !== 'chromium', 'perf numbers are Chromium-only');

  for (const forest of ['classic', 'ez'] as const) {
    test(`${forest} forest: the preview stays close to the canonical run's counters`, async ({ page }) => {
      test.setTimeout(420_000);
      await seedCosmetics(page);
      const measure = async (descent: boolean) => {
        await prepare(page);
        const flags = [forest === 'ez' ? 'eztrees=1' : '', descent ? 'descent=long' : '', 'intro=off'].filter(Boolean).join('&');
        await gotoGame(page, `?${flags}`);
        await startGame(page);
        if (forest === 'ez') {
          await page.waitForFunction(() => (window as unknown as RunWindow).terrainMesh?.parent?.children.some(
            c => c.name === 'forestInstanced' && c.userData.forestPart === 'ezBranches'), undefined, { timeout: 60_000 });
        }
        const start = await measureAt(page, -15);
        const midForest = await measureAt(page, -100);
        // Just above the old finish, looking down at whatever lies below it.
        const lowForest = await measureAt(page, -180);
        const meadows = descent ? await measureAt(page, -235) : null;
        const runout = descent ? await measureAt(page, -300) : null;
        // After the last station: it uploads what the stations have not shown,
        // and their counts are held to the downhill ceilings below.
        const sceneGeometries = await countSceneGeometries(page);
        return { start, midForest, lowForest, meadows, runout, sceneGeometries };
      };
      const canonical = await measure(false);
      const preview = await measure(true);
      console.log(`[long-descent-perf:${forest}:canonical]`, JSON.stringify(canonical));
      console.log(`[long-descent-perf:${forest}:preview]`, JSON.stringify(preview));

      const worst = (key: keyof PerfInfo, run: typeof preview) =>
        Math.max(...[run.start, run.midForest, run.lowForest, run.meadows, run.runout].filter(Boolean).map(sample => sample![key]));
      // What the preview adds, against the same view of the canonical run:
      //  - one draw call for the added sheet (it shares the terrain material) and
      //    one mesh and one program for the cabins;
      //  - two more gates (nine draw calls and a banner texture each);
      //  - about thirty trees in forest chunks that already exist, and the merged boulders.
      expect(worst('textures', preview)).toBeLessThanOrEqual(worst('textures', canonical) + 2);
      expect(worst('programs', preview)).toBeLessThanOrEqual(worst('programs', canonical) + 1);
      // Geometries are compared over the whole scene, because the count at a
      // station depends on the opening camera move (see countSceneGeometries).
      expect(preview.sceneGeometries - canonical.sceneGeometries, 'geometries added').toBeLessThanOrEqual(30);
      expect(preview.start.calls - canonical.start.calls, 'draw calls added at the start view').toBeLessThanOrEqual(45);
      // The sheet is 27,000 triangles and the rest is trees (drawn twice: colour and
      // shadow). The start view also moves by a few thousand between runs as the
      // rider drifts and scenery crosses the frustum, so these leave real headroom.
      expect(preview.start.triangles - canonical.start.triangles, 'triangles added at the start view')
        .toBeLessThanOrEqual(forest === 'ez' ? 110_000 : 80_000);
      // Below the start the preview draws less than the canonical start view does.
      for (const sample of [preview.midForest, preview.lowForest, preview.meadows!, preview.runout!]) {
        expect(sample.calls).toBeLessThanOrEqual(canonical.start.calls);
        expect(sample.triangles).toBeLessThanOrEqual(canonical.start.triangles);
      }
      // The canonical downhill ceilings for draws, geometries, textures and programs
      // (tests/e2e/perf-budget.spec.ts FOLLOW_BUDGET / FOLLOW_EZ_BUDGET) hold on the
      // preview too. Triangles are bounded by the difference above, because the
      // canonical start view alone varies by more than the preview's margin to
      // that ceiling.
      const ceiling = forest === 'ez'
        ? { calls: 800, geometries: 320, textures: 30, programs: 47 }
        : { calls: 800, geometries: 240, textures: 25, programs: 30 };
      for (const key of ['calls', 'geometries', 'textures', 'programs'] as const) {
        expect(worst(key, preview), `${key} over the whole preview`).toBeLessThanOrEqual(ceiling[key]);
      }
    });
  }
});
