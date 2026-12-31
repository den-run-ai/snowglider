// @ts-check
// fixed_timestep_harness.js
// Frame-rate-EQUIVALENCE gate for the live run loop's fixed-timestep accumulator
// (src/game/main-loop.ts). Sibling to forward_stress_harness.js (PR #209), but where
// that one checks complete descents against obstacles, this one compares every step
// through the SAME accumulator the live loop uses and proves the
// property the accumulator newly guarantees:
//
//   1. FRAME-RATE EQUIVALENCE — the loop steps physics ONLY in fixed 1/60 s increments,
//      so the trajectory is byte-identical regardless of the render frame rate (30, 50,
//      144 Hz, or a jittery variable rate). The pre-accumulator variable-dt loop did NOT
//      have this: coarse-dt Euler drifts the path tens of units (see the "variable-dt
//      drift" diagnostic below). The accumulator is what collapses that drift to zero.
//   2. COLLISION STEP BUDGET — every fixed step advances `pos` by `v/60`, so the
//      per-step displacement stays far below the tree collision radius (2.5) at any
//      render rate. This bounds tunnel risk; it is not a geometric proof for grazing
//      disks (the forward-stress harness additionally probes actual crossing segments).
//      This is the `tunnelRiskFrames == 0` guarantee diagnostics.ts watches live.
//   3. NO NaN/Infinity — pos/velocity stay finite through every profile.
//
// The accumulator runs directly from main-loop.ts, including its exported constants,
// frame-delta ceiling, and spiral-of-death guard. Inputs are keyed to IN-GAME time (the summed
// fixed-step clock), not the render frame, exactly as a real player's held key would be.
//
// Run: node --import ./tests/loaders/register-ts-resolve.mjs tests/verification/fixed_timestep_harness.js
const { pathToFileURL } = require('url');
const path = require('path');

// Minimal browser globals the kernel + tree/rock placement touch (no DOM/WebGL).
const g = /** @type {any} */ (globalThis);
g.window = { location: { search: '' }, matchMedia: () => ({ matches: false }), terrainMesh: null };
g.document = undefined; // trees/rocks skip canvas textures when document is absent
try { Object.defineProperty(global, 'navigator', { value: { webdriver: false }, configurable: true }); } catch { /* keep existing */ }

const TREE_RADIUS = 2.5; // mirrors collision.ts default treeCollisionRadius

// Seeded PRNG so tree/rock placement and the auto-turn are reproducible per run.
function makeRng(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function makeScene() {
  const children = [];
  return /** @type {any} */ ({ children, add(o) { children.push(o); }, remove(o) { const i = children.indexOf(o); if (i >= 0) children.splice(i, 1); }, userData: {} });
}

function fakeSnowman() {
  const ski = () => ({ position: { x: 0 }, rotation: { x: 0, y: 0, z: 0 } });
  return /** @type {any} */ ({
    position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
    rotation: { x: 0, y: Math.PI, z: 0 },
    userData: { targetRotationY: Math.PI, currentRotX: 0, currentRotZ: 0,
                leftSki: ski(), rightSki: ski(), leftSkiBaseX: -1, rightSkiBaseX: 1 },
  });
}

(async () => {
  await import(pathToFileURL(path.join(__dirname, '..', 'loaders', 'register-ts-resolve.mjs')).href);
  const { Snowman } = await import('../../src/snowman.ts');
  const { getDifficultyConfig } = await import('../../src/difficulty.ts');
  const { livePhysicsLoop, FIXED_DT, MAX_SUBSTEPS } = await import('../helpers/live-physics-loop.mjs');
  const { Diag, classifyFrame, DEFAULT_CONFIG } = await import('../../src/diagnostics.ts');
  const terrain = await import('../../src/mountains/terrain.ts');
  const { Trees } = await import('../../src/mountains/trees.ts');
  const { addRocks } = await import('../../src/mountains/rocks.ts');
  const { getTerrainHeight, getTerrainGradient, getDownhillDirection } = terrain;

  const UP = { left: false, right: false, up: true, down: false, jump: false };
  const mk = (over) => ({ left: false, right: false, up: true, down: false, jump: false, ...over });
  // Time-keyed slalom: lateral motion that the variable-dt loop drifted but the fixed
  // grid reproduces identically at every render rate. Keyed to IN-GAME time (seconds).
  const slalom = (t) => (Math.floor(t / 1.2) % 2 === 0 ? mk({ right: true }) : mk({ left: true }));

  // Build the (fixed) tree/rock field for a layout seed.
  function buildField(layoutSeed) {
    Math.random = makeRng(layoutSeed);
    const scene = makeScene();
    const _log = console.log, _warn = console.warn;
    console.log = () => {}; console.warn = () => {};
    const treePositions = Trees.addTrees(scene);
    const rockPositions = addRocks(scene);
    console.log = _log; console.warn = _warn;
    return { treePositions, rockPositions };
  }

  // Drive the REAL kernel through the accumulator at the given render-frame delta
  // sequence. `controlsAt(t)` is keyed to in-game time. Returns the per-fixed-step
  // trajectory (so two profiles can be compared step-for-step), the worst single fixed
  // step, the finite flag, and the completed-step count.
  function runAccumulated(layoutSeed, frameDeltas, controlsAt) {
    const { treePositions, rockPositions } = buildField(layoutSeed);
    Math.random = makeRng(0xC0FFEE ^ layoutSeed); // deterministic auto-turn, independent of render rate
    const snowman = fakeSnowman();
    const pos = { x: 0, z: -15, y: getTerrainHeight(0, -15) };
    const velocity = { x: 0, z: -3 };
    snowman.position.set(pos.x, pos.y, pos.z);
    const traj = [];
    let maxFixedStep = 0, nonFinite = false;
    const live = livePhysicsLoop({ snowman, pos, velocity, treePositions, rockPositions,
      controlsAt, showGameOver: () => {}, stopOnOutcome: false,
      onStep: ({ prev }) => {
        if (!Number.isFinite(pos.x) || !Number.isFinite(pos.y) || !Number.isFinite(pos.z) ||
            !Number.isFinite(velocity.x) || !Number.isFinite(velocity.z)) { nonFinite = true; live.stop(); return; }
        maxFixedStep = Math.max(maxFixedStep, Math.hypot(pos.x - prev.x, pos.z - prev.z));
        traj.push({ x: pos.x, z: pos.z, vx: velocity.x, vz: velocity.z });
      },
    });
    try {
      for (const delta of frameDeltas) {
        live.frame(delta);
        if (nonFinite) break;
      }
    } finally { live.dispose(); }
    return { traj, maxFixedStep, nonFinite, steps: traj.length };
  }

  // For the "before" contrast: drive the kernel DIRECTLY at a coarse fixed dt (the
  // pre-accumulator loop), for the same total in-game time, and report the worst step
  // and the lateral drift vs the 60 FPS reference path. This is what the accumulator fixes.
  function runVariable(layoutSeed, dt, controlsAt, totalTime) {
    const { treePositions, rockPositions } = buildField(layoutSeed);
    Math.random = makeRng(0xC0FFEE ^ layoutSeed);
    const snowman = fakeSnowman();
    const pos = { x: 0, z: -15, y: getTerrainHeight(0, -15) };
    const velocity = { x: 0, z: -3 };
    snowman.position.set(pos.x, pos.y, pos.z);
    let st = { isInAir: false, verticalVelocity: 0, lastTerrainHeight: getTerrainHeight(0, -15),
               airTime: 0, jumpCooldown: 0, turnPhase: 0, currentTurnDirection: 0, turnChangeCooldown: 3 };
    const showGameOver = () => {};
    let t = 0, maxStep = 0;
    while (t < totalTime) {
      const prevX = pos.x, prevZ = pos.z;
      st = Snowman.updateSnowman(snowman, dt, pos, velocity, st.isInAir, st.verticalVelocity,
        st.lastTerrainHeight, st.airTime, st.jumpCooldown, controlsAt(t), st.turnPhase, st.currentTurnDirection,
        st.turnChangeCooldown, 3.0, getTerrainHeight, getTerrainGradient, getDownhillDirection,
        treePositions, true, showGameOver, rockPositions, undefined, getDifficultyConfig('blue').ski);
      snowman.position.set(pos.x, pos.y, pos.z);
      const step = Math.hypot(pos.x - prevX, pos.z - prevZ);
      if (step > maxStep) maxStep = step;
      t += dt;
    }
    return { finalX: pos.x, finalZ: pos.z, maxStep };
  }

  const SEEDS = [12345, 777, 42];
  const TOTAL_SECONDS = 6;
  const TARGET_STEPS = Math.round(TOTAL_SECONDS / FIXED_DT); // 360 fixed steps for 6 s
  // Every render-frame sequence sums to EXACTLY this in-game time, chosen to land the
  // accumulator at the MIDDLE of a fixed step ((N + 0.5)·FIXED_DT). The half-step margin
  // means float error (~1e-10 over the summed deltas) can't tip any profile across a step
  // boundary, so every profile — 60, 30, 50, 144 FPS, jitter — completes EXACTLY
  // TARGET_STEPS steps. That lets the equivalence check assert equal step counts AND
  // compare the full trajectory: a regression that drops/adds a tick at some render rate
  // changes the count and can't hide in a truncated common prefix (codex review #224).
  const TARGET_TIME = (TARGET_STEPS + 0.5) * FIXED_DT;
  // Fill render frames from nextDt() until just under TARGET_TIME, then append the exact
  // remainder so the sequence sums to TARGET_TIME precisely (a partial final frame, as a
  // real loop sees). Every frame stays under MAX_SUBSTEPS·FIXED_DT so no time is dropped.
  function profileTo(nextDt) {
    const out = [];
    let sum = 0;
    for (;;) {
      const dt = nextDt();
      if (sum + dt >= TARGET_TIME) break;
      out.push(dt); sum += dt;
    }
    out.push(TARGET_TIME - sum); // exact remainder
    return out;
  }
  const constantProfile = (fps) => profileTo(() => 1 / fps);
  const jitterProfile = (seed) => {
    const rng = makeRng(seed);
    // Mix 20..143 FPS frames (all under the MAX_SUBSTEPS ceiling).
    return profileTo(() => 1 / (20 + Math.floor(rng() * 124)));
  };

  let hardFail = false;
  console.log('=== Fixed-timestep accumulator: frame-rate equivalence + no tunneling ===');
  console.log('FIXED_DT = 1/%d s | MAX_SUBSTEPS = %d | tree radius = %s\n', Math.round(1 / FIXED_DT), MAX_SUBSTEPS, TREE_RADIUS);

  // --- 1) Frame-rate equivalence: every render rate traces the SAME path [GATING] ---
  let worstEquivDiff = 0, worstEquivCtx = '';
  let worstFixedStep = 0, worstStepCtx = '';
  let anyNonFinite = false;
  let stepCountMismatch = false, stepCountCtx = '';
  let refSteps = 0;
  for (const seed of SEEDS) {
    const ref = runAccumulated(seed, constantProfile(60), slalom); // 60 FPS reference
    refSteps = ref.steps;
    const PROFILES = [
      { name: '30 FPS', frames: constantProfile(30) },
      { name: '50 FPS', frames: constantProfile(50) },
      { name: '144 FPS', frames: constantProfile(144) },
      { name: 'jitter', frames: jitterProfile(0x5EED ^ seed) },
    ];
    if (ref.nonFinite) anyNonFinite = true;
    if (ref.steps !== TARGET_STEPS) { stepCountMismatch = true; stepCountCtx = `60 FPS seed ${seed}: ${ref.steps} != ${TARGET_STEPS}`; }
    if (ref.maxFixedStep > worstFixedStep) { worstFixedStep = ref.maxFixedStep; worstStepCtx = `60 FPS seed ${seed}`; }
    for (const p of PROFILES) {
      const run = runAccumulated(seed, p.frames, slalom);
      if (run.nonFinite) anyNonFinite = true;
      if (run.maxFixedStep > worstFixedStep) { worstFixedStep = run.maxFixedStep; worstStepCtx = `${p.name} seed ${seed}`; }
      // Equal step count is the FIRST gate: all profiles sum to the same in-game time with
      // a half-step margin, so a differing count means a render rate dropped or added a
      // physics tick — exactly the regression a truncated common-prefix compare would hide.
      if (run.steps !== ref.steps) {
        stepCountMismatch = true;
        stepCountCtx = `${p.name} vs 60 FPS, seed ${seed}: ${run.steps} != ${ref.steps}`;
      }
      // With equal counts, compare the FULL trajectory step-for-step: the accumulator makes
      // step k identical regardless of render rate, so this diff must be ~0 (float noise
      // only). (Math.min is a defensive guard; the lengths are equal by construction.)
      const n = Math.min(ref.traj.length, run.traj.length);
      let diff = 0;
      for (let i = 0; i < n; i++) {
        diff = Math.max(diff,
          Math.abs(ref.traj[i].x - run.traj[i].x), Math.abs(ref.traj[i].z - run.traj[i].z),
          Math.abs(ref.traj[i].vx - run.traj[i].vx), Math.abs(ref.traj[i].vz - run.traj[i].vz));
      }
      if (diff > worstEquivDiff) { worstEquivDiff = diff; worstEquivCtx = `${p.name} vs 60 FPS, seed ${seed}`; }
    }
  }
  // Stepping the kernel at exactly 1/60 every time means step k is deterministic, so the
  // only spread is IEEE-754 reassociation of the accumulator sum — far below 1e-9.
  const EQUIV_EPS = 1e-9;
  const equivalent = worstEquivDiff < EQUIV_EPS && !anyNonFinite && !stepCountMismatch;
  console.log('--- 1) Frame-rate equivalence: 30/50/144/jitter trace the 60 FPS path [GATING] ---');
  console.log('  fixed-step count per profile:', refSteps, '(target', TARGET_STEPS + ')',
    stepCountMismatch ? `| MISMATCH: ${stepCountCtx}` : '| all profiles equal');
  console.log('  worst FULL-trajectory diff:', worstEquivDiff.toExponential(3), `(${worstEquivCtx})`, '| eps:', EQUIV_EPS);
  console.log('  PASS:', equivalent ? 'every render rate ran the same step count + path ✅' : 'render rate changed the step count / trajectory ❌');
  if (!equivalent) hardFail = true;

  // --- 2) Collision step budget: every fixed step < tree radius [GATING] ---
  const noTunnel = worstFixedStep < TREE_RADIUS;
  console.log('\n--- 2) No tunneling: worst fixed-step displacement < tree radius [GATING] ---');
  console.log('  worst fixed step:', worstFixedStep.toFixed(3), `(${worstStepCtx})`, '| tree radius:', TREE_RADIUS);
  console.log('  PASS:', noTunnel ? 'every physics step stays inside the collision radius ✅' : 'a fixed step exceeded the radius ❌');
  if (!noTunnel) hardFail = true;

  // --- 3) No NaN/Infinity across all profiles [GATING] ---
  console.log('\n--- 3) No NaN/Infinity in pos/velocity at any render rate [GATING] ---');
  console.log('  PASS:', !anyNonFinite ? 'all positions/velocities stayed finite ✅' : 'a run went non-finite ❌');
  if (anyNonFinite) hardFail = true;

  // --- 4) Diagnostics measure wall time; collision risk measures fixed steps ---
  // Exercise the shipped loop, intercepting only the recorder transport. A one-second
  // stall still runs at most eight physics steps, but must remain one second in the
  // performance sample. Otherwise FPS bottoms out at 7.5 and stall time disappears.
  const savedRecord = Diag.record;
  /** @type {import('../../src/diagnostics.ts').FrameSample[]} */
  const samples = [];
  let stalled;
  try {
    Diag.record = (sample) => samples.push(sample);
    stalled = runAccumulated(12345, [1, 0], () => UP);
  } finally { Diag.record = savedRecord; }
  const sample = samples[0];
  const flags = sample && classifyFrame(null, sample, {
    ...DEFAULT_CONFIG, frameCapSec: MAX_SUBSTEPS * FIXED_DT,
  });
  const realStall = samples.length === 1 && sample.dt === 1 && flags.fps === 1 &&
    flags.clamped && !flags.tunnelRisk && stalled.steps === MAX_SUBSTEPS &&
    sample.step === stalled.maxFixedStep;
  console.log('\n--- 4) Performance telemetry preserves stalls and excludes zero-time frames [GATING] ---');
  console.log(realStall ? '  PASS:' : '  FAIL:', realStall ? '1 s / 1 FPS reported with bounded collision-time displacement ✅' :
    'stall duration was clamped, zero-time frame counted, or collision step changed ❌');
  if (!realStall) hardFail = true;

  samples.length = 0;
  try {
    Diag.record = (value) => samples.push(value);
    runAccumulated(12345, [FIXED_DT, FIXED_DT / 2], () => UP);
  } finally { Diag.record = savedRecord; }
  const fastFrame = samples.length === 2 && Math.abs(samples[1].dt - FIXED_DT / 2) < 1e-12 &&
    samples[1].step === 0;
  console.log(fastFrame ? '  PASS:' : '  FAIL:', fastFrame ? 'positive high-refresh frames without a physics step still count ✅' :
    'a valid high-refresh frame was dropped or given a false collision step ❌');
  if (!fastFrame) hardFail = true;

  // --- Diagnostic: what the accumulator fixes (the pre-accumulator variable-dt loop) ---
  // Drive the kernel DIRECTLY at the capped 10 FPS delta (no accumulator) and show the
  // per-step displacement balloons past the tree radius (tunnel risk) and the path drifts
  // tens of units from the 60 FPS reference — the two symptoms the accumulator removes.
  let worstVarStep = 0, worstVarDrift = 0;
  for (const seed of SEEDS) {
    const ref60 = runVariable(seed, 1 / 60, slalom, TOTAL_SECONDS);
    const var10 = runVariable(seed, 1 / 10, slalom, TOTAL_SECONDS);
    if (var10.maxStep > worstVarStep) worstVarStep = var10.maxStep;
    const drift = Math.hypot(var10.finalX - ref60.finalX, var10.finalZ - ref60.finalZ);
    if (drift > worstVarDrift) worstVarDrift = drift;
  }
  console.log('\n--- Diagnostic: pre-accumulator variable-dt loop (what this fixes) ---');
  console.log('  direct 10 FPS worst step:', worstVarStep.toFixed(2),
    worstVarStep >= TREE_RADIUS ? `(>= ${TREE_RADIUS} tree radius — would tunnel)` : '(under radius)');
  console.log('  direct 10 FPS lateral drift vs 60 FPS:', worstVarDrift.toFixed(2), 'u (coarse-dt Euler) — collapses to ~0 with the accumulator');

  console.log(`\nFIXED-TIMESTEP HARNESS: ${hardFail ? 'FAIL ❌ (a gating check failed)' : 'OK ✅ (frame-rate equivalent; no tunneling; finite)'}`);
  process.exit(hardFail ? 1 : 0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
