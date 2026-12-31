import type { DailyChallenge } from './daily-challenge.js';

interface Position { x: number; z: number }
export interface StarGate extends Position { halfWidth: number }

/**
 * Optional slalom targets for the existing timed splits. Derive the line from
 * the locked date and level without consuming hazard, avalanche or ski RNG.
 * On the winding tiers keep the safe line inside every opening. On straight
 * runs pull a target back towards the centre if a tree crowds the approach.
 */
export function dailyGates(
  challenge: DailyChallenge,
  checkpoints: readonly number[],
  laneX: (z: number) => number,
  trees: readonly Position[],
): StarGate[] {
  const { seed, difficulty } = challenge;
  const straight = difficulty === 'bunny' || difficulty === 'blue';
  const halfWidth = difficulty === 'bunny' ? 3.5 : 3;
  return checkpoints.map((z, i) => {
    const centre = laneX(z);
    const direction = (seed + i) % 2 === 0 ? -1 : 1;
    const variation = ((seed >>> (4 + i * 5)) & 3) / 4;
    let offset = (straight ? 3 : 0.5) + variation;
    for (const tree of trees) {
      const lateral = (tree.x - centre) * direction;
      if (lateral > 0 && Math.abs(tree.z - z) < 4) {
        offset = Math.min(offset, Math.max(0, lateral - 3));
      }
    }
    return { z, x: centre + direction * offset, halfWidth };
  });
}

/** Interpolate at the gate plane so a fast diagonal crossing uses neither
 * the start nor the end of the fixed step for the left/right judgement. */
export function crossedStarGate(gate: StarGate, from: Position, to: Position): boolean {
  if (!(from.z > gate.z && to.z <= gate.z)) return false;
  const fraction = (from.z - gate.z) / (from.z - to.z);
  return Math.abs(from.x + fraction * (to.x - from.x) - gate.x) <= gate.halfWidth;
}
