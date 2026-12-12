import { test, expect } from './fixtures';

test('ski grooves have continuous shaded centers, raised rims and a soft tail', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'WebGL pixel probe runs in Chromium');
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.route('**/ski-probe', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><title>Ski grooves</title>',
  }));
  await page.goto('/ski-probe');
  const tracks = await page.evaluate(async () => {
    const path = '/src/snowtracks.ts';
    const { SnowTrails } = await import(/* @vite-ignore */ path) as typeof import('../../src/snowtracks.js');
    const three = performance.getEntriesByType('resource').find(entry =>
      /\/(?:deps\/three\.js|three\/build\/three\.module(?:\.min)?\.js)(?:\?|$)/.test(entry.name)
    )?.name;
    if (!three) throw new Error('Cannot locate Three used by SnowTrails');
    const T = await import(/* @vite-ignore */ three) as typeof import('three');
    const scene = new T.Scene();
    const trails = new SnowTrails(scene);
    trails.setTerrainFunction(() => 0);
    // Four seconds at two units/s. A fixed overhead view at 40 px/unit
    // isolates the groove profile from the terrain texture and passing spray.
    for (let i = 0; i <= 240; i++) {
      trails.update(1 / 60, { position: { x: 0, y: 0, z: -i / 30 }, rotation: { y: 0 } }, false);
    }
    const camera = new T.OrthographicCamera(-2, 2, 4, -4, 0.1, 20);
    camera.position.set(0, 10, -4);
    camera.up.set(0, 0, -1);
    camera.lookAt(0, 0, -4);
    const renderer = new T.WebGLRenderer();
    renderer.outputColorSpace = T.LinearSRGBColorSpace;
    renderer.setSize(160, 320, false);
    renderer.setClearColor(new T.Color(0.7, 0.7, 0.7));
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const pixels = new Uint8Array(160 * 320 * 4);
    gl.readPixels(0, 0, 160, 320, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    trails.dispose();
    renderer.dispose();

    // WebGL reads bottom to top, from oldest to freshest. Compare the red
    // channel of each track with undisturbed snow between the skis.
    const red = (x: number, y: number) => pixels[(160 * y + x) * 4]!;
    return [36, 124].map(x => {
      const cut = Array.from({ length: 280 }, (_, y) => red(80, y) - red(x, y));
      const rims = [-11, 11].map(dx => {
        let sum = 0;
        for (let y = 240; y < 280; y++) sum += red(x + dx, y) - red(80, y);
        return sum / 40;
      });
      const largestStep = Math.max(...cut.slice(1).map((d, i) => Math.abs(d - cut[i]!)));
      return { tail: cut[15]!, fading: cut[100]!, fresh: cut[260]!, largestStep, rims };
    });
  });
  for (const track of tracks) {
    expect(track.fresh).toBeGreaterThan(12);
    expect(Math.min(...track.rims)).toBeGreaterThan(5);
    expect(track.tail).toBeLessThan(3);
    expect(track.fading).toBeGreaterThan(track.tail + 3);
    expect(track.fading).toBeLessThan(track.fresh - 3);
    expect(track.largestStep, 'no gaps, overlap seams or abrupt cutoff').toBeLessThan(5);
  }
});
