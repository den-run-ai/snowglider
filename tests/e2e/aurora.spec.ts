import { test, expect } from './fixtures';
import { prepareRenderScenario } from './render-scenarios';
import type { SceneContext } from '../../src/game/scene-setup.js';

test('evening aurora moves across the sky in the existing dome pass', async ({ page }) => {
  const errors = await prepareRenderScenario(page);
  const result = await page.evaluate(async () => {
    const { scene, camera, renderer } = window as unknown as Pick<SceneContext, 'scene' | 'camera' | 'renderer'>;
    const skyPath = '/src/sky.ts';
    const { Sky } = await import(/* @vite-ignore */ skyPath) as typeof import('../../src/sky.js');

    // Isolate the live sky so snowflakes and scenery cannot mimic a moving ribbon.
    const dome = scene.getObjectByName('AtmosphericSky');
    if (!dome) throw new Error('Missing atmospheric sky');
    dome.layers.set(31);
    const width = 320, height = 160;
    const probe = camera.clone();
    probe.layers.set(31);
    probe.position.set(0, 0, 0);
    probe.lookAt(0, 0.24, -1);
    probe.fov = 34;
    probe.aspect = width / height;
    probe.updateProjectionMatrix();
    renderer.shadowMap.enabled = false;
    renderer.setPixelRatio(1);
    renderer.setSize(width, height, false);
    const gl = renderer.getContext();
    const pixels = new Uint8Array(width * height * 4);
    function sample(dt: number) {
      Sky.update(dt);
      renderer.render(scene, probe);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const mask = new Uint8Array(pixels.length / 4);
      let lit = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const r = pixels[i]!, g = pixels[i + 1]!, b = pixels[i + 2]!;
        if (g > 80 && g > r + 45 && g > b + 8) {
          mask[i / 4] = 1;
          lit++;
        }
      }
      const { render, memory, programs } = renderer.info;
      const resources = { calls: render.calls, textures: memory.textures, programs: programs?.length };
      return { mask, fraction: lit / mask.length, resources };
    }

    // The two evening samples have the same sun elevation and exposure. A static
    // glow that only changes brightness with sunset cannot pass the motion check.
    const noon = sample(0);
    const early = sample(Sky.CYCLE_DURATION_S / 2 - 2);
    const late = sample(4);
    const moved = early.mask.reduce((sum, v, i) => sum + Number(v !== late.mask[i]), 0);
    return { daylight: noon.fraction, evening: [early.fraction, late.fraction],
      moved: moved / early.mask.length, resources: [noon.resources, early.resources, late.resources] };
  });
  console.log('Aurora sky readback', result);
  expect(errors).toEqual([]);
  expect(result.daylight).toBe(0);
  for (const lit of result.evening) expect(lit).toBeGreaterThan(0.01);
  expect(result.moved).toBeGreaterThan(0.005);
  expect(result.resources[0]?.calls).toBe(1);
  expect(result.resources[1]).toEqual(result.resources[0]);
  expect(result.resources[2]).toEqual(result.resources[0]);
});
