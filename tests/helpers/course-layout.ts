import { createHash } from 'node:crypto';
import type { TreePosition } from '../../src/mountains/trees.js';
import type { RockPos } from '../../src/snowman.js';

// Bunny and Blue: captured from fresh production builds of 778f9ef, before aligning
// source with dist. Black and Expert: captured for physics v7, whose valley between
// ridges (src/mountains/valley.ts) changes the slopes the forest is planted on.
// Update only for an intentional change to the ranked courses.
const straight = { trees: 201, rocks: 114, hash: '46db44cb1bff4120704bcba77f6d0abb2c678373c1b8cc1db549a76b2854ef62' };
export const canonicalLayouts = {
  bunny: straight,
  blue: straight,
  black: { trees: 193, rocks: 148, hash: 'bca985ead54b238e4e31e49f69b3e34a9341f3617f8c58c6328362bd6adfa8e1' },
  expert: { trees: 177, rocks: 178, hash: '46eca80ead8533eccc619bfe0a85303a0bbf44f56eb1687e904c3b3be3d6b4e9' },
};

// Preserve order (obstacle keys are array indices), scale and jump clearance.
// Round at 10 micrometres to tolerate small platform differences in trig.
export function layoutFingerprint(trees: TreePosition[], rocks: RockPos[]) {
  const positions = [
    trees.map(t => [t.x, t.y, t.z, t.scale]),
    rocks.map(r => [r.x, r.y, r.z, r.size, r.topY ?? NaN]),
  ].map(group => group.map(row => row.map(value => Math.round(value * 1e5))));
  const hash = createHash('sha256').update(JSON.stringify(positions)).digest('hex');
  return { trees: trees.length, rocks: rocks.length, hash };
}
