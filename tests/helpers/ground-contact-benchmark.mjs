// @ts-check
// No DOM, rendering or obstacles. CPU time includes controls and resets.
// Copy this file into a baseline checkout with dependencies installed, then run
// node --import ./tests/loaders/register-ts-resolve.mjs tests/helpers/ground-contact-benchmark.mjs ../baseline
// Omit the final argument for a standalone measurement.
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Object3D } from 'three';
import { DIFFICULTIES } from '../../src/difficulty.ts';
import { courseLineFor } from '../../src/course-line.ts';
import { getTerrainHeight, getTerrainGradient, getDownhillDirection,
  setTerrainCorridor, setTerrainKickers } from '../../src/mountains/terrain.ts';
import { setWorldContext, CANONICAL_WORLD_SEED, rewindRunStreams, PHYSICS_VERSION } from '../../src/run-context.ts';
import { stepSnowmanPhysics } from '../../src/snowman/physics.ts';

const ticks = 900;
const repeats = 25;
const trials = 21;
setWorldContext(CANONICAL_WORLD_SEED, false);

function descend(config, line, nonce, measureHeight) {
  rewindRunStreams(nonce);
  const rider = new Object3D();
  const pos = { x: 0, z: -15, y: getTerrainHeight(0, -15) };
  const velocity = { x: 0, z: -3 };
  const controls = { left: false, right: false, up: true, down: false, jump: false };
  let state = { isInAir: false, verticalVelocity: 0, lastTerrainHeight: pos.y,
    airTime: 0, jumpCooldown: 0, turnPhase: 0, currentTurnDirection: 0, turnChangeCooldown: 3 };
  let maxError = 0, grounded = 0;
  for (let i = 0; i < ticks; i++) {
    const error = pos.x - line.laneX(pos.z - 10);
    controls.left = error > 1;
    controls.right = error < -1;
    state = stepSnowmanPhysics(rider, 1 / 60, pos, velocity, state.isInAir, state.verticalVelocity,
      state.lastTerrainHeight, state.airTime, state.jumpCooldown, controls, state.turnPhase,
      state.currentTurnDirection, state.turnChangeCooldown, 3, getTerrainHeight,
      getTerrainGradient, getDownhillDirection, config.ski).result;
    if (measureHeight && !state.isInAir) {
      grounded++;
      maxError = Math.max(maxError, Math.abs(pos.y - getTerrainHeight(pos.x, pos.z)));
    }
  }
  return { maxError, grounded, z: pos.z };
}

export function setup(level) {
  const config = DIFFICULTIES[level];
  const line = courseLineFor(config);
  setTerrainCorridor(config.terrain ? { line, params: config.terrain } : null);
  setTerrainKickers(config.features ?? null, line);
  console.log('v%d %s', PHYSICS_VERSION, config.id, descend(config, line, 0, true));
  return () => {
    let checksum = 0;
    for (let n = 0; n < repeats; n++) checksum += descend(config, line, n, false).z;
    return checksum;
  };
}

async function measure(baseline) {
  const versions = [setup];
  if (baseline) {
    const url = pathToFileURL(resolve(baseline, 'tests/helpers/ground-contact-benchmark.mjs'));
    versions.unshift((await import(url.href)).setup);
  }
  const totals = versions.map(() => new Array(trials).fill(0));
  const steps = ticks * repeats * DIFFICULTIES.length;
  console.log('%d trials, %d steps/trial per version', trials, steps);
  for (let level = 0; level < DIFFICULTIES.length; level++) {
    const batches = versions.map(prepare => prepare(level));
    const order = batches.map((_, i) => i);
    for (let trial = -4; trial < trials; trial++) {
      // Four warm-ups per level, then alternate which version runs first.
      const sums = [];
      for (const i of order) {
        const start = process.cpuUsage();
        sums[i] = batches[i]();
        const elapsed = process.cpuUsage(start);
        if (trial >= 0) totals[i][trial] += elapsed.user + elapsed.system;
      }
      if (baseline && sums[0] !== sums[1]) throw new Error('Sum of final Z diverged');
      order.reverse();
    }
  }
  const median = times => [...times].sort((a, b) => a - b)[Math.floor(trials / 2)] / steps;
  console.log('Median CPU µs per tick', totals.map(median));
  if (baseline) {
    console.log('Median paired Δ µs per tick', median(totals[1].map((t, i) => t - totals[0][i])));
  }
}

if (fileURLToPath(import.meta.url) === process.argv[1]) await measure(process.argv[2]);
