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
  black: { trees: 198, rocks: 165, hash: '879202f6d763d91d6e96355dafa0b126f9558e35ad87f2bd420318ef57d24628' },
  expert: { trees: 215, rocks: 169, hash: '012bfb1f8bff4d2a90318c7a20c5a7071c7a47ed4ae5e06e2fce56610562ee22' },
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
