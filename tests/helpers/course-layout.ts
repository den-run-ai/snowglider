import { createHash } from 'node:crypto';
import type { TreePosition } from '../../src/mountains/trees.js';
import type { RockPos } from '../../src/snowman.js';

// Captured from fresh production builds of 778f9ef, before aligning source
// with dist. Update only for an intentional change to the ranked courses.
const straight = { trees: 201, rocks: 114, hash: '46db44cb1bff4120704bcba77f6d0abb2c678373c1b8cc1db549a76b2854ef62' };
export const canonicalLayouts = {
  bunny: straight,
  blue: straight,
  black: { trees: 225, rocks: 138, hash: '81c7dcec780571b94a9c54a2a363dfa0ffeaa5b768e97196adbb9af076a59afd' },
  expert: { trees: 222, rocks: 147, hash: '845fa0482124f85dc5433adb9ea9b9df4bde90dec3bcb68eed3ed1afc9bafdba' },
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
