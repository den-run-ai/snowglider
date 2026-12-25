// @ts-check
// Shared G5 course rider and finish-time probe. Tests only: production physics unchanged.
import { Snowman } from '../../src/snowman.ts';
import { AvalancheSystem } from '../../src/avalanche.ts';
import * as terrain from '../../src/mountains/terrain.ts';
import { CourseModule } from '../../src/course.ts';
import { getDifficultyConfig } from '../../src/difficulty.ts';
import { courseLineFor } from '../../src/course-line.ts';
import { FIXED_DT } from '../../src/game/main-loop.ts';
import { canStartSlide, descentLaneX, setActiveDescent, shouldRetireSlide } from '../../src/descent.ts';
const { getTerrainHeight, getTerrainGradient, getDownhillDirection } = terrain;
const { START_Z } = CourseModule._config;
const MAX_TIME = 120;
// A long descent is about twice the canonical course, and a rider who never tucks is slow.
const DESCENT_MAX_TIME = 420;

export const HISTORICAL_SEEDS = Object.freeze([12345, 777, 42, 9001, 31337, 1, 2, 3, 4, 5]);
// Keep every historical seed, then extend mechanically: no outcome-based seed selection.
export const ENSEMBLE_SEEDS = Object.freeze([...HISTORICAL_SEEDS,
  ...Array.from({ length: 56 }, (_, i) => i + 6).filter(s => !HISTORICAL_SEEDS.includes(s)).slice(0, 50)]);

export function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}
export function fakeSnowman() {
  const ski = () => ({ position: { x: 0 }, rotation: { x: 0, y: 0, z: 0 } });
  return /** @type {any} */ ({
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: Math.PI, z: 0 },
    userData: { targetRotationY: Math.PI, currentRotX: 0, currentRotZ: 0,
      leftSki: ski(), rightSki: ski(), leftSkiBaseX: -1, rightSkiBaseX: 1 },
  });
}
export function summarizeTimes(runs) {
  const times = runs.filter(r => r.finished && !r.buried).map(r => r.time).sort((a, b) => a - b);
  const at = p => times.length ? times[Math.ceil((times.length - 1) * p)] : Infinity;
  return { count: times.length, min: at(0), median: at(0.5), p95: at(0.95), max: at(1) };
}

const LOOKAHEAD = 10;   // z-units downhill to aim at (anticipate the turn)
const DEADBAND = 1.0;   // ignore sub-metre error (avoid steering chatter that bleeds speed)
/**
 * By default the historical G5 rider isolates terrain and avalanche timing.
 * Supply the real obstacle arrays and a control policy to probe a full course.
 * @param {number} seed
 * @param {string} tier
 * @param {{
 *   mode?: string, withAvalanche?: boolean,
 *   treePositions?: import('../../src/snowman.js').TreePos[],
 *   rockPositions?: import('../../src/snowman.js').RockPos[],
 *   steer?: (state: { pos: import('../../src/snowman.js').PlayerPos,
 *     velocity: import('../../src/snowman.js').PlanarVelocity,
 *     line: import('../../src/course-line.js').CourseLine,
 *     isInAir: boolean }) => import('../../src/snowman.js').SnowmanControls,
 *   descent?: import('../../src/descent.js').DescentPlan | null
 * }} [options]
 *
 * `descent` runs the same rider on a long-descent plan (src/descent.ts): the plan is
 * active for the run, the rider follows its lane below the forest, and the slide
 * obeys the plan's start and run-out rules exactly as the live loop applies them.
 */
export function runTierDescent(seed, tier, {
  mode = 'none', withAvalanche = true, treePositions = [], rockPositions = [], steer, descent = null,
} = {}) {
  const config = getDifficultyConfig(tier);
  const line = courseLineFor(config);          // laneX(z); straight tiers ⇒ laneX ≡ 0
  const winds = config.line.curviness > 0 && !!config.terrain;
  // Bank the tier's terrain into its winding channel so the skier skis the REAL corridor
  // (getTerrainHeight then returns the walled channel; setTerrainCorridor resets the
  // height cache). Straight tiers set null ⇒ today's terrain. ALWAYS cleared in the
  // `finally` so the later straight-terrain gates are never served stale corridor heights.
  if (winds) terrain.setTerrainCorridor({ line, params: config.terrain });
  else terrain.setTerrainCorridor(null);
  // Include the tier's ramps. A rider can miss a lip or cross it below takeoff
  // speed, so finishing alone cannot prove that a jump occurred.
  terrain.setTerrainKickers(config.features ?? null, line);
  setActiveDescent(descent);
  const laneX = z => descent ? descentLaneX(z, line.laneX) : line.laneX(z);
  const maxTime = descent ? DESCENT_MAX_TIME : MAX_TIME;
  const savedRandom = Math.random;
  const savedLog = console.log;
  let avalanche;
  try {
    Math.random = makeRng(seed);               // only unseeded harnesses use this fallback
    const _log = console.log; console.log = () => {};
    const scene = /** @type {any} */ ({ children: [], add() {}, remove() {}, userData: {} });
    const avc = config.avalanche;
    const av = avalanche = new AvalancheSystem(scene, avc.boulderCount, {
      enabled: withAvalanche && avc.enabled, triggerDistance: avc.triggerDistance,
      slideSpeedBase: avc.slideSpeedBase, slideSpeedJitter: avc.slideSpeedJitter });
    av.setTerrainFunction(getTerrainHeight);
    const snowman = fakeSnowman();
    const startX = line.laneX(START_Z);        // 0 (line is pinned centered at the top)
    const pos = { x: startX, z: START_Z, y: getTerrainHeight(startX, START_Z) };
    const velocity = { x: 0, z: -3 };
    snowman.position.set(pos.x, pos.y, pos.z);
    let st = { isInAir: false, verticalVelocity: 0, lastTerrainHeight: getTerrainHeight(startX, START_Z),
               airTime: 0, jumpCooldown: 0, turnPhase: 0, currentTurnDirection: 0, turnChangeCooldown: 3 };
    const skiTuning = config.ski;              // the tier's kernel tuning (Black runs faster)
    const showGameOver = reason => { outcome = reason; };

    let triggered = false, lastAvZ = START_Z, buried = false, finished = false, t = 0;
    let maxSpeed = 0, minDist = Infinity, maxOffLine = 0, jumps = 0, launches = 0, cleanLandings = 0, jumpedOnce = false;
    let outcome = null, retired = 0;
    while (t < maxTime) {
      t += FIXED_DT;
      // Avalanche FIRST (trigger + advance), exactly as the live loop orders it — gated by
      // the tier's own enabled + arm distance (Bunny never arms; Black arms sooner).
      if (withAvalanche && avc.enabled && !triggered && (lastAvZ - pos.z) > avc.triggerDistance &&
          (!descent || canStartSlide(descent, pos.z))) { av.trigger(snowman.position); triggered = true; }
      if (triggered) av.updatePhysics(FIXED_DT);

      // Skilled carve: aim at the line a LOOKAHEAD ahead, steer back with a deadband, hold Up.
      const targetX = laneX(pos.z - LOOKAHEAD);
      const err = pos.x - targetX;             // + ⇒ too far +x ⇒ press LEFT (LEFT moves toward -x)
      const wantJump = config.ski.manualJump && mode !== 'none' && !st.isInAir && st.jumpCooldown <= 0
        && Math.abs(err) <= DEADBAND && (mode === 'chain' || !jumpedOnce);
      const wasAir = st.isInAir;
      const controls = steer?.({ pos, velocity, line, isInAir: wasAir }) ??
        { left: err > DEADBAND, right: err < -DEADBAND, up: true, down: false, jump: wantJump };
      if (controls.jump) { jumps++; jumpedOnce = true; }

      st = Snowman.updateSnowman(snowman, FIXED_DT, pos, velocity, st.isInAir, st.verticalVelocity,
        st.lastTerrainHeight, st.airTime, st.jumpCooldown, controls, st.turnPhase, st.currentTurnDirection,
        st.turnChangeCooldown, 3.0, getTerrainHeight, getTerrainGradient, getDownhillDirection,
        treePositions, true, showGameOver, rockPositions, undefined, skiTuning);
      snowman.position.set(pos.x, pos.y, pos.z);

      if (!wasAir && st.isInAir) launches++;
      if (st.landingQuality === 'clean') cleanLandings++;
      // Collisions take priority over crossing the line on the same step.
      // As in main-loop, a terminal step cannot subsequently trigger burial.
      if (outcome) { finished = outcome === 'You reached the end of the slope!'; break; }
      const sp = Math.hypot(velocity.x, velocity.z); if (sp > maxSpeed) maxSpeed = sp;
      // How far the skier drifts off the centerline: climbing the wall = leaving the makeable
      // corridor. Tracked as the out-of-bounds signal (asserted below).
      maxOffLine = Math.max(maxOffLine, Math.abs(pos.x - laneX(pos.z)));
      if (triggered) {
        if (av.checkBurial(snowman.position)) { buried = true; break; }
        minDist = Math.min(minDist, av.getClosestDistance(snowman.position));
        if (av.hasPassed(snowman.position)) { av.reset(); triggered = false; lastAvZ = pos.z; }
        else if (descent && shouldRetireSlide(descent, pos.z, av.getClosestDistance(snowman.position))) {
          av.reset(); triggered = false; lastAvZ = pos.z; retired++;
        }
      }
    }
    console.log = _log;
    return { tier, buried, finished, maxSpeed, minDist, maxOffLine, z: pos.z,
      time: finished ? t : Infinity, jumps, launches, cleanLandings, outcome, retired };
  } finally {
    avalanche?.dispose();
    Math.random = savedRandom;
    console.log = savedLog;
    terrain.setTerrainCorridor(null);          // restore straight terrain + clear the cache
    terrain.setTerrainKickers(null);           // and drop the tier's kickers (JP-6)
    setActiveDescent(null);                    // and return every reader to the canonical course
  }
}

