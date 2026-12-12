import { test, expect, type Page } from '@playwright/test';
import type * as THREE from 'three';
import type { SceneContext } from '../../src/game/scene-setup.js';
import { prepareRenderScenario } from './render-scenarios';

type WindWindow = Window & Pick<SceneContext, 'scene' | 'camera' | 'renderer'> & {
  __renderClock: { step(): void };
};

// Keep the real seeded game loop, default wind, geometry, needle texture and
// compiled vertex shaders. Isolate one near pine to rule out camera motion,
// passing flakes and changes in sunlight as sources of apparent movement.
async function measurePine(page: Page, samples: number) {
  return page.evaluate(samples => {
    const { scene, renderer, camera, __renderClock } = window as unknown as WindWindow;
    type Pine = THREE.InstancedMesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;
    const branch = scene.children.find(o => o.userData.forestPart === 'ezBranches' &&
      o.userData.ezArchetype === 0) as Pine | undefined;
    const leaves = scene.children.find(o => o.userData.forestPart === 'ezLeaves' &&
      o.userData.ezArchetype === 0 && o.userData.forestChunk === branch?.userData.forestChunk) as Pine | undefined;
    if (!branch || !leaves) throw new Error('Missing paired EZ pine meshes');
    for (const part of [branch, leaves]) {
      part.count = 1; // same root in the branch and needle chunks
      part.layers.set(31);
      part.material.emissive.setHex(0xffffff);
    }
    scene.background = null;
    scene.fog = null;
    renderer.setClearColor(0x000000);
    renderer.shadowMap.enabled = false;
    camera.layers.set(31);

    // A central crop at normal 720p pixel density, 30 world units from the
    // tree. The gameplay camera still updates, but never moves this probe.
    const side = 256;
    renderer.setPixelRatio(1);
    renderer.setSize(side, side, false);
    const probe = camera.clone();
    const root = camera.position.clone().fromArray(branch.instanceMatrix.array, 12);
    probe.position.set(root.x, root.y + 5, root.z + 30);
    probe.lookAt(root.x, root.y + 5, root.z);
    probe.fov = 75;
    probe.setViewOffset(1280, 720, (1280 - side) / 2, (720 - side) / 2, side, side);
    probe.updateMatrixWorld();
    const rowAt = (height: number) =>
      Math.round((1 + root.clone().setY(root.y + height).project(probe).y) * side / 2);
    const baseStart = rowAt(0), baseEnd = rowAt(0.5), crownStart = rowAt(6.7);

    const gl = renderer.getContext();
    const pixels = new Uint8Array(side * side * 4);
    const positions = [];
    for (let sample = 0; sample < samples; sample++) {
      for (let frame = 0; frame < (sample === 0 ? 1 : 30); frame++) __renderClock.step();
      renderer.render(scene, probe);
      gl.readPixels(0, 0, side, side, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      // WebGL rows go bottom to top. Weight the centroid by pixel coverage
      // so antialiased edges can move by fractions of a pixel.
      const centroid = (bottom: number, top: number) => {
        let weight = 0, sum = 0;
        for (let y = bottom; y < top; y++) {
          for (let x = 0; x < side; x++) {
            const value = pixels[(y * side + x) * 4]!;
            weight += value;
            sum += value * x;
          }
        }
        if (weight < 5 * 255) throw new Error('Missing EZ pine silhouette in sample band');
        return sum / weight;
      };
      positions.push({ crown: centroid(crownStart, side), base: centroid(baseStart, baseEnd) });
    }
    return positions;
  }, samples);
}

test('default wind moves a rooted EZ pine visibly within a half second @chromium', async ({ page, browserName }) => {
  test.skip(browserName !== 'chromium', 'WebGL pixel probe uses the Chromium render fixture');
  test.setTimeout(120_000);
  const errors = await prepareRenderScenario(page);
  const moving = await measurePine(page, 4);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const still = await measurePine(page, 2);
  console.log('[wind-motion] 720p horizontal centroids', { moving, still });
  const steps = moving.slice(1).map((p, i) => p.crown - moving[i]!.crown);
  expect(Math.max(...steps.map(Math.abs)), 'visible crown travel in a 0.5s window').toBeGreaterThan(3);
  expect(Math.min(...steps) * Math.max(...steps), 'crown reverses direction').toBeLessThan(0);
  const roots = moving.map(p => p.base);
  expect(Math.max(...roots) - Math.min(...roots), 'trunk stays planted').toBeLessThan(1);
  expect(Math.abs(still[1]!.crown - still[0]!.crown), 'reduced motion holds the pine still').toBeLessThan(0.1);
  expect(errors).toEqual([]);
});
