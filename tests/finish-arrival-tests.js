// @ts-check
// finish-arrival-tests.js — the finish arrival controller
// (src/game/finish-arrival.ts) driven headless against the REAL snowman, the
// real terrain and a hand-built spray pool. It pins the contract the game
// relies on: the arrival is render-only (it never writes the run's position,
// velocity or the live camera, and never draws from Math.random), plays the
// same at any frame rate, and lets go cleanly on reset at any moment.
//
// Run via:  node tests/finish-arrival-tests.js
'use strict';

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS' : 'FAIL'}: ${name}`); cond ? pass++ : fail++; }
const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };

async function main() {
  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom();
  env.window.HTMLCanvasElement.prototype.getContext = () => null;

  // A frame queue the test advances by hand.
  /** @type {{ id: number, cb: (now: number) => void }[]} */
  let queue = [];
  let nextFrame = 1;
  const cancelled = new Set();
  const g = /** @type {any} */ (globalThis);
  g.requestAnimationFrame = (/** @type {(now: number) => void} */ cb) => { queue.push({ id: nextFrame, cb }); return nextFrame++; };
  g.cancelAnimationFrame = (/** @type {number} */ id) => { cancelled.add(id); };
  function frame(/** @type {number} */ now) {
    const due = queue;
    queue = [];
    for (const entry of due) if (!cancelled.has(entry.id)) entry.cb(now);
  }

  const THREE = await import('three');
  const { createFinishArrival } = await import('../src/game/finish-arrival.ts');
  const timeline = await import('../src/game/arrival-timeline.ts');
  const { createSnowman } = await import('../src/snowman/model.ts');
  const { Snowman } = await import('../src/snowman.ts');
  const { getTerrainHeight, GRID_Z0 } = await import('../src/mountains/terrain.ts');
  const { FINISH_Z } = await import('../src/snowman/collision.ts');
  const { createLongDescent, setActiveDescent, activeFinishZ } = await import('../src/descent.ts');

  function makePool() {
    const particles = Array.from({ length: 250 }, (_, i) => {
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial());
      sprite.visible = false;
      sprite.userData = {
        active: false, lifetime: 0, maxLifetime: 0, xSpeed: 0, ySpeed: 0, zSpeed: 0, size: 0,
        rotationSpeed: 0, type: i % 3 ? 0 : 1,
      };
      return sprite;
    });
    return /** @type {any} */ ({ particles, particleCount: particles.length, nextParticle: 0 });
  }

  /** @param {{ speed?: number, x?: number, vx?: number, headView?: boolean, aspect?: number }} [options] */
  function setup({ speed = 4.9, x = 0, vx = 0, headView = false, aspect = 16 / 9 } = {}) {
    const scene = new THREE.Scene();
    const snowman = createSnowman(scene);
    Snowman.resetSnowman(snowman, { x: 0, y: 0, z: 0 }, { x: 0, z: 0 }, getTerrainHeight, /** @type {any} */ ({ initialize() {} }));
    // The run ended on this step: the root is posed at the last physics position.
    const z = activeFinishZ(FINISH_Z) - 0.05;
    const pos = { x, y: getTerrainHeight(x, z), z };
    const velocity = { x: vx, z: -speed };
    snowman.position.set(pos.x, pos.y, pos.z);
    snowman.rotation.y = Math.PI;
    const camera = new THREE.PerspectiveCamera(75, aspect, 0.1, 2000);
    camera.position.set(x, pos.y + 9, pos.z + 16);
    camera.lookAt(x, pos.y + 4, pos.z);
    /** @type {any[]} */
    const renders = [];
    const renderer = /** @type {any} */ ({ render(/** @type {any} */ _scene, /** @type {any} */ view) { renders.push(view); } });
    const state = { gameActive: false, snowTrails: null };
    const pool = makePool();
    let weather = 0;
    const arrival = createFinishArrival({
      scene, camera, renderer, snowman, velocity, state, snowSplash: pool,
      treePositions: [], rockPositions: [], getTerrainHeight,
      advanceWeather: dt => { weather += dt; }, isHeadView: () => headView, archX: () => 0,
    });
    return { arrival, snowman, camera, renders, state, pool, pos, velocity, scene, weather: () => weather };
  }

  /** Step the controller directly to `seconds` at `hz`. */
  function play(/** @type {ReturnType<typeof setup>} */ rig, /** @type {number} */ seconds, /** @type {number} */ hz, visit = (/** @type {number} */ _t) => {}) {
    const frames = Math.round(seconds * hz);
    for (let i = 1; i <= frames; i++) {
      rig.arrival.update(1 / hz);
      visit(i / hz);
    }
  }
  const rootOf = (/** @type {any} */ snowman) => [snowman.position.x, snowman.position.y, snowman.position.z, snowman.rotation.y];

  console.log('--- a finish plays the arrival on its own frame loop ---');
  {
    const rig = setup();
    const liveCamera = { position: rig.camera.position.clone(), quaternion: rig.camera.quaternion.clone(), fov: rig.camera.fov };
    const run = rig.arrival.start({ best: false, reducedMotion: false });
    let landed = false, revealed = false;
    void run.landed?.then(() => { landed = true; });
    void run.preview?.then(() => { revealed = true; });
    check('starting hands back both moments and marks the arrival active',
      !!run.landed && !!run.preview && rig.arrival.active && queue.length === 1);
    // First callback draws at once, however long the result took to build.
    frame(1000);
    check('the first frame is drawn at once from a camera that is not the live one',
      rig.renders.length === 1 && rig.renders[0] !== rig.camera && rig.renders[0].isPerspectiveCamera);
    let t = 1000, minZ = Infinity, worstLift = 0;
    const until = async (/** @type {number} */ seconds) => {
      while ((t - 1000) / 1000 < seconds - 1e-9) {
        t += 1000 / 60;
        frame(t);
        minZ = Math.min(minZ, rig.snowman.position.z);
        worstLift = Math.max(worstLift, Math.abs(rig.snowman.position.y - getTerrainHeight(rig.snowman.position.x, rig.snowman.position.z)));
      }
      await settle();
    };
    await until(timeline.ARRIVAL_TIME_AT - 0.1);
    check('the time has not landed before its moment', !landed && !revealed);
    await until(timeline.ARRIVAL_TIME_AT + 0.05);
    check('the time lands on cue, before the recap', landed && !revealed);
    const anchor = run.anchor();
    check('the time is anchored on screen, above his head and left of the docked recap',
      !!anchor && anchor.x > 0.2 && anchor.x < 0.5 && anchor.y > 0 && anchor.y < 0.3);
    await until(timeline.ARRIVAL_REVEAL_AT + 0.05);
    check('the recap comes in about three seconds after the line', revealed && rig.arrival.active);
    await until(timeline.ARRIVAL_END_AT + 0.1);
    check('the animation ends by itself and leaves no frame queued', !rig.arrival.active && queue.length === 0);
    check('he stopped on the rendered snow, past the line and short of the mesh edge',
      minZ < FINISH_Z - 2.5 && minZ > GRID_Z0 + 1 && worstLift < 1e-6);
    const drawn = rig.renders.length;
    rig.arrival.repaintStill();
    check('a resize after the animation repaints the still frame', rig.renders.length === drawn + 1);
    check('the live camera was never moved or re-lensed',
      rig.camera.position.equals(liveCamera.position) && rig.camera.quaternion.equals(liveCamera.quaternion)
      && rig.camera.fov === liveCamera.fov);
    check('the capture camera for a result image is the arrival camera',
      run.getCapture().camera === rig.renders.at(-1) && run.getCapture().scene === rig.scene);
    check('weather and scenery kept moving for the whole arrival', Math.abs(rig.weather() - timeline.ARRIVAL_END_AT) < 0.05);
    rig.arrival.reset();
    check('after a reset the arrival has no capture to give', run.getCapture() === null);
    check('after a reset the anchor is gone and a repaint does nothing',
      run.anchor() === null && (rig.arrival.repaintStill(), rig.renders.length === drawn + 1));
  }

  console.log('--- the long descent stops beyond the lake arch ---');
  {
    const descent = createLongDescent();
    setActiveDescent(descent);
    try {
      const rig = setup();
      const run = rig.arrival.start({ best: false, reducedMotion: false });
      queue = [];
      play(rig, 2, 60);
      const stop = rig.snowman.position;
      check('the hockey stop carries him past the lake finish on the ice',
        stop.z < descent.finishZ - 2.5 && Math.abs(stop.y - descent.iceY) < 1e-6);
      const view = run.getCapture().camera;
      const eye = view.position;
      const share = (eye.z - descent.finishZ) / (eye.z - stop.z);
      const banner = new THREE.Vector3(eye.x + (stop.x - eye.x) * share,
        descent.iceY + 8.6, descent.finishZ).project(view);
      const anchor = run.anchor();
      check('the time sits on the lake banner',
        !!anchor && Math.abs(anchor.x - (banner.x + 1) / 2) < 1e-6
          && Math.abs(anchor.y - (1 - banner.y) / 2) < 1e-6);
      rig.arrival.reset();
    } finally {
      setActiveDescent(null);
    }
  }

  console.log('--- render-only: the run is not touched ---');
  {
    const rig = setup({ speed: 7.7, x: 3, vx: 0.6 });
    const before = JSON.stringify([rig.pos, rig.velocity]);
    const realRandom = Math.random;
    let randomCalls = 0;
    Math.random = () => { randomCalls++; return realRandom(); };
    rig.arrival.start({ best: true, reducedMotion: false });
    queue = [];
    const parts = /** @type {any} */ (rig.snowman.userData).parts;
    const hatRest = parts.hatTop.position.y;
    let hatPop = 0, sprayPeak = 0;
    play(rig, 4.7, 60, t => {
      if (t > timeline.ARRIVAL_CELEBRATE_AT) hatPop = Math.max(hatPop, Math.abs(parts.hatTop.position.y - hatRest));
      if (t < 1.2) sprayPeak = Math.max(sprayPeak, rig.pool.particles.filter((/** @type {any} */ p) => p.userData.active).length);
    });
    Math.random = realRandom;
    check('the run position and velocity objects are exactly as they were', JSON.stringify([rig.pos, rig.velocity]) === before);
    check('nothing in a best-run arrival draws from Math.random', randomCalls === 0);
    check('the stop throws a sheet of snow into the shared pool', sprayPeak > 60);
    check('the hat pops when the celebration starts', hatPop > 0.02);
    const end = rootOf(rig.snowman);
    check('he ends turned to the camera, not facing down the hill',
      Math.cos(end[3]) > 0.5 && Math.abs(end[3] - Math.PI) > 1);
  }

  console.log('--- the same arrival at any frame rate ---');
  {
    /** @type {number[][]} */
    const ends = [];
    /** @type {number[][]} */
    const mids = [];
    /** @type {number[]} */
    const thrown = [];
    for (const hz of [30, 60, 144]) {
      const rig = setup({ speed: 10.2, x: -4 });
      rig.arrival.start({ best: true, reducedMotion: false });
      queue = [];
      let count = 0;
      const seen = new Set();
      play(rig, 0.5, hz);
      mids.push(rootOf(rig.snowman));
      play(rig, 1.5, hz, () => {
        for (const [i, p] of rig.pool.particles.entries()) {
          const key = `${i}:${p.userData.maxLifetime}`;
          if (p.userData.active && !seen.has(key)) { seen.add(key); count++; }
        }
      });
      thrown.push(count);
      ends.push(rootOf(rig.snowman));
      rig.arrival.reset();
    }
    const close = (/** @type {number[]} */ a, /** @type {number[]} */ b, /** @type {number} */ tolerance) => a.every((v, i) => Math.abs(v - b[i]) <= tolerance);
    check('half a second in, 30, 60 and 144 Hz show the same rider', close(mids[0], mids[1], 1e-6) && close(mids[1], mids[2], 1e-6));
    check('and the same rider at rest', close(ends[0], ends[1], 1e-9) && close(ends[1], ends[2], 1e-9));
    check(`and throw about the same amount of snow (${thrown.join('/')})`,
      Math.abs(thrown[0] - thrown[1]) <= 12 && Math.abs(thrown[1] - thrown[2]) <= 12 && thrown[1] > 40);
    const stalled = setup();
    stalled.arrival.start({ best: false, reducedMotion: false });
    queue = [];
    stalled.arrival.update(30);
    stalled.arrival.update(NaN);
    stalled.arrival.update(-1);
    check('a stalled, negative or non-finite frame advances at most a tenth of a second',
      stalled.arrival.active && stalled.snowman.position.z > FINISH_Z - 1.5 && rootOf(stalled.snowman).every(Number.isFinite));
  }

  console.log('--- letting go ---');
  {
    const rig = setup();
    const run = rig.arrival.start({ best: true, reducedMotion: false });
    let landed = false, revealed = false;
    void run.landed?.then(() => { landed = true; });
    void run.preview?.then(() => { revealed = true; });
    frame(0);
    let t = 0;
    while (t < 2400) { t += 1000 / 60; frame(t); }
    const tinted = rig.pool.particles.filter((/** @type {any} */ p) => p.userData.active && p.material.color.g < 0.99);
    check('a best run throws coloured snow confetti', tinted.length > 30);
    const drawn = rig.renders.length;
    rig.arrival.reset();
    await settle();
    check('a reset mid-arrival stops it and releases both waits', !rig.arrival.active && landed && revealed);
    check('a reset hands every confetti particle back white',
      rig.pool.particles.every((/** @type {any} */ p) => p.material.color.r === 1 && p.material.color.g === 1 && p.material.color.b === 1));
    frame(t + 16);
    frame(t + 32);
    check('no frame is drawn or queued after a reset', rig.renders.length === drawn && queue.length === 0);
    rig.arrival.reset();
    check('a second reset is harmless', !rig.arrival.active);

    // A new run owns the rider: the arrival lets go without writing another pose.
    const next = setup();
    next.arrival.start({ best: false, reducedMotion: false });
    frame(0);
    frame(16);
    next.state.gameActive = true;
    next.snowman.position.set(1, 2, 3);
    next.snowman.rotation.y = 0.25;
    frame(32);
    frame(48);
    check('once a new run is active the rider is left exactly where that run put him',
      !next.arrival.active && queue.length === 0 && JSON.stringify(rootOf(next.snowman)) === JSON.stringify([1, 2, 3, 0.25]));

    // Starting again (a second finish) replaces the first without leaking a loop.
    const again = setup();
    const first = again.arrival.start({ best: false, reducedMotion: false });
    let firstReleased = false;
    void first.preview?.then(() => { firstReleased = true; });
    again.arrival.start({ best: false, reducedMotion: false });
    await settle();
    check('a second start releases the first arrival and runs one loop',
      firstReleased && queue.filter(entry => !cancelled.has(entry.id)).length === 1 && first.anchor() === null);
    again.arrival.reset();
    queue = [];
  }

  console.log('--- reduced motion and the head view ---');
  {
    const rig = setup();
    const before = rootOf(rig.snowman);
    const run = rig.arrival.start({ best: true, reducedMotion: true });
    check('reduced motion draws one still, animates nothing and offers no waits',
      rig.renders.length === 1 && !rig.arrival.active && queue.length === 0 && !run.preview && !run.landed);
    check('reduced motion leaves him where he crossed', JSON.stringify(rootOf(rig.snowman)) === JSON.stringify(before));
    const still = rig.renders[0];
    check('the still is taken from where the live camera stands, without a swing',
      still !== rig.camera && still.position.distanceTo(rig.camera.position) < 1e-9);
    check('reduced motion throws no snow', rig.pool.particles.every((/** @type {any} */ p) => !p.userData.active));
    rig.arrival.repaintStill();
    check('the still repaints after a resize', rig.renders.length === 2);

    const head = setup({ headView: true });
    head.camera.position.set(0, head.pos.y + 7, head.pos.z);
    head.arrival.start({ best: false, reducedMotion: true });
    const cut = head.renders[0];
    check('a head view cuts to a camera behind and above him, as the crash recap does',
      cut.position.z > head.pos.z + 10 && cut.position.y > head.pos.y + 8);
  }

  console.log('--- screens ---');
  {
    const tall = setup({ aspect: 390 / 844 });
    const run = tall.arrival.start({ best: false, reducedMotion: false });
    queue = [];
    play(tall, 2, 60);
    const view = tall.renders.at(-1);
    const stand = new THREE.Vector3().copy(tall.snowman.position);
    const feet = stand.clone().project(view), hat = stand.clone().setY(stand.y + 9).project(view);
    check('on a tall screen he stands in the upper part, clear of the bottom sheet',
      Math.abs(feet.x) < 0.2 && feet.y > -0.3 && hat.y < 0.9 && hat.y > feet.y);
    const anchor = run.anchor();
    check('and the time sits above him near the top', !!anchor && Math.abs(anchor.x - 0.5) < 0.15 && anchor.y < 0.25);
    tall.arrival.reset();

    // Crossing outside the gate: no banner overhead, the time goes above the hat.
    const outside = setup({ x: 40 });
    const wide = outside.arrival.start({ best: false, reducedMotion: false });
    queue = [];
    play(outside, 2, 60);
    const eye = outside.renders.at(-1);
    const top = new THREE.Vector3().copy(outside.snowman.position).setY(outside.snowman.position.y + 9).project(eye);
    const spot = wide.anchor();
    check('away from the arch the time sits just above his hat',
      !!spot && spot.y < (1 - top.y) / 2 && spot.y > 0 && Math.abs(spot.x - (top.x + 1) / 2) < 0.05);
    outside.arrival.reset();
  }

  env.teardown();
  console.log(`\nFINISH ARRIVAL TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => { console.error('finish arrival test harness crashed:', err); process.exit(1); });
