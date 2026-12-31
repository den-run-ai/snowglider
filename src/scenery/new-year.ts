import * as THREE from 'three';
import type { TreePosition } from '../trees.js';
import type { RockPosition } from '../mountains.js';
import { withPrivateThreeRandom } from './scenery-rng.js';
import { createTreeLights } from './new-year-lights.js';
import { createReindeer } from './new-year-reindeer.js';
import { createFireworks } from './new-year-fireworks.js';

export interface NewYearContext {
  trees: readonly TreePosition[];
  rocks: readonly RockPosition[];
  camera: THREE.Camera;
  mobile: boolean;
  reducedMotion: boolean;
  meadow: boolean;
}

/** Dress the existing course without adding obstacles, lights or shadow passes. */
export function buildNewYear(ctx: NewYearContext) {
  return withPrivateThreeRandom(() => {
    const group = new THREE.Group();
    group.name = 'NewYear2027';
    const lights = ctx.meadow ? null : createTreeLights(ctx.trees, ctx.mobile);
    if (lights) group.add(lights.object, createReindeer(ctx.trees, ctx.rocks));
    const fireworks = ctx.reducedMotion ? null : createFireworks(ctx.mobile);
    if (fireworks) group.add(fireworks.object);
    let seconds = 0;
    function update(dt: number) {
      if (!ctx.reducedMotion) seconds += dt;
      lights?.update(seconds);
      fireworks?.update(seconds, ctx.camera);
    }
    function reset() {
      seconds = 0;
      update(0);
    }
    reset();
    return { group, update, reset };
  });
}
