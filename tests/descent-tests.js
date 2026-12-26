// @ts-check
/**
 * Unit tests for the long-descent plan (src/descent.ts): the flag, the ranking
 * decision, the stretches and gates, the height of the added ground and its seam
 * with the canonical sheet, the finish bay on the lake, the avalanche rules and
 * the seeded obstacles.
 *
 * The plan is pure numbers, so everything runs headlessly. The tests also import
 * the shipped course, terrain and difficulty modules to hold the plan's repeated
 * constants to the real ones.
 *
 * Run: node --import ./tests/loaders/register-firebase-mock.mjs tests/descent-tests.js
 */

let pass = 0, fail = 0;
function runTest(name, fn) {
  try { fn(); console.log(`✅ PASS: ${name}`); pass++; }
  catch (e) { console.log(`❌ FAIL: ${name}\n   ${e instanceof Error ? e.message : String(e)}`); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function near(a, b, eps, msg) {
  if (!(Math.abs(a - b) <= eps)) throw new Error(`${msg || 'expected close'}: ${a} vs ${b} (eps ${eps})`);
}

(async () => {
  const D = await import('../src/descent.js');
  const Terrain = await import('../src/mountains/terrain.js');
  const CourseLine = await import('../src/course-line.js');
  const Collision = await import('../src/snowman/collision.js');
  const Difficulty = await import('../src/difficulty.js');

  const plan = D.createLongDescent();
  const analytic = Terrain.analyticTerrainHeight;
  /** Height of the added ground on a straight level (no corridor walls). */
  const ground = (p, x, z) => D.lowerGroundHeight(p, x, z, analytic(x, z));
  const surface = (p, x, z) => D.descentSurfaceHeight(p, ground(p, x, z), x, z);
  const laneX = z => D.descentLaneX(z, () => 0);
  /** @type {Array<'swale' | 'dip' | 'gully'>} */
  const CREEKS = ['swale', 'dip', 'gully'];

  // --- Flag and ranking decision ---------------------------------------------

  runTest('the flag is read only from one exact ?descent=long', () => {
    assert(D.parseDescentParam('?descent=long') === 'long');
    assert(D.parseDescentParam('?play=blue&descent=long&eztrees=1') === 'long');
    for (const search of ['', '?descent=', '?descent=LONG', '?descent=short', '?descent=long&descent=long',
      '?descent=long&descent=', '?descents=long', '?descent=long%20']) {
      assert(D.parseDescentParam(search) === null, `must fail closed: ${search}`);
    }
  });

  runTest('a descent run is always a practice run', () => {
    const none = { daily: false, invitation: false, testMode: false };
    const run = D.resolveDescentRun('?descent=long', none);
    assert(run.descent === 'long' && run.practice === true);
    const plain = D.resolveDescentRun('?play=blue', none);
    assert(plain.descent === null && plain.practice === false, 'no flag leaves the ranking decision alone');
  });

  runTest('Daily Mountain, shared invitations and in-page suites ignore the flag', () => {
    for (const key of ['daily', 'invitation', 'testMode']) {
      const context = { daily: false, invitation: false, testMode: false, [key]: true };
      const run = D.resolveDescentRun('?descent=long', context);
      assert(run.descent === null && run.practice === false, `${key} keeps the canonical course`);
    }
  });

  // --- Plan shape ------------------------------------------------------------

  runTest('the plan repeats the shipped start, finish and sheet grid', () => {
    assert(D.CANONICAL_START_Z === CourseLine.LANE_Z_TOP, 'start');
    assert(D.CANONICAL_FINISH_Z === Collision.FINISH_Z, 'canonical finish');
    assert(D.SEAM_Z === Terrain.GRID_Z0, 'the seam is the canonical sheet edge');
    assert(plan.sheet.x0 === Terrain.GRID_X0 && plan.sheet.step === Terrain.GRID_STEP &&
      plan.sheet.nx === Terrain.GRID_NX, 'columns line up with the canonical sheet');
    assert(plan.sheet.zTop === D.SEAM_Z, 'row 0 lies on the seam');
  });

  runTest('the course is about twice today\'s length and ends on the lake', () => {
    const today = D.CANONICAL_START_Z - D.CANONICAL_FINISH_Z;
    assert(today === 180);
    assert(plan.courseLength === plan.startZ - plan.finishZ);
    assert(plan.courseLength === 340, `length ${plan.courseLength}`);
    assert(plan.courseLength / today >= 1.85, 'at least 1.85 times today');
    assert(D.stretchAt(plan, plan.finishZ + 0.5).id === 'lake');
    assert(plan.finishZ > plan.sheet.zTop - (plan.sheet.nz - 1) * plan.sheet.step, 'finish lies on the sheet');
  });

  runTest('stretches run top to bottom without gaps; the upper two are unbuilt', () => {
    assert(plan.stretches.map(s => s.id).join() === 'summit-ridge,chute,forest,meadows,runout,lake');
    const built = plan.stretches.filter(s => s.built);
    assert(built.map(s => s.id).join() === 'forest,meadows,runout,lake');
    assert(built[0].zTop === plan.startZ && built[built.length - 1].zBottom === plan.finishZ);
    for (let i = 0; i < built.length; i++) {
      assert(built[i].zTop - built[i].zBottom === built[i].length, `${built[i].id} length`);
      if (i > 0) assert(built[i].zTop === built[i - 1].zBottom, `${built[i].id} starts where the last ended`);
    }
    for (const stretch of plan.stretches.filter(s => !s.built)) {
      assert(stretch.zTop === null && stretch.zBottom === null && stretch.length > 0, `${stretch.id} is planned only`);
    }
    assert(built.reduce((sum, s) => sum + s.length, 0) === plan.courseLength);
  });

  runTest('gates descend from the start to the finish and keep today\'s first three', () => {
    const zs = plan.checkpoints.map(g => g.z);
    assert(zs.slice(0, 3).join() === '-60,-105,-150', 'the forest gates are today\'s');
    assert(zs[3] === D.CANONICAL_FINISH_Z, 'the old finish line is a gate');
    let last = plan.startZ;
    for (const gate of [...plan.checkpoints, plan.finish]) {
      assert(gate.z < last, `gate ${gate.z} below ${last}`);
      assert(D.stretchAt(plan, gate.z + 0.01).id === gate.stretch, `gate ${gate.z} is in ${gate.stretch}`);
      assert(gate.halfWidth >= 9, 'no gate is narrower than today\'s');
      last = gate.z;
    }
    assert(plan.finish.z === plan.finishZ);
  });

  runTest('the active descent defaults to none and falls back to the canonical finish', () => {
    assert(D.getActiveDescent() === null);
    assert(D.activeFinishZ(-195) === -195);
    D.setActiveDescent(plan);
    assert(D.getActiveDescent() === plan && D.activeFinishZ(-195) === plan.finishZ);
    D.setActiveDescent(null);
    assert(D.activeFinishZ(-195) === -195);
  });

  // --- Lane ------------------------------------------------------------------

  runTest('the lane keeps the forest line, swings in the meadows and is centred at the cabins', () => {
    const forest = z => 3 + z / 100;
    assert(D.descentLaneX(-100, forest) === forest(-100));
    assert(D.descentLaneX(-205, forest) === forest(-205));
    near(laneX(-205.001), 0, 1e-3, 'no step where the meander starts');
    near((laneX(-205.5) - laneX(-205)) / 0.5, 0, 0.01, 'no kink where the meander starts');
    let left = 0, right = 0;
    for (let z = -206; z > -300; z -= 1) {
      left = Math.min(left, laneX(z));
      right = Math.max(right, laneX(z));
    }
    assert(right > 4 && left < -4 && right < 9 && left > -9, `one swing each way (${left.toFixed(1)}..${right.toFixed(1)})`);
    for (const z of [-300, -310, -342, -355]) assert(laneX(z) === 0, `centred at ${z}`);
  });

  // --- Seam ------------------------------------------------------------------

  runTest('on the seam the added ground IS the canonical field', () => {
    for (let x = -150; x <= 150; x += 2) {
      const canonical = analytic(x, D.SEAM_Z);
      assert(ground(plan, x, D.SEAM_Z) === canonical, `exact at x=${x}`);
    }
    assert(D.seamBlend(D.SEAM_Z) === 0 && D.seamBlend(D.SEAM_Z - D.SEAM_BLEND) === 1);
  });

  runTest('the seam is continuous in slope', () => {
    for (let x = -120; x <= 120; x += 12) {
      const e = 0.05;
      const below = (ground(plan, x, D.SEAM_Z - e) - ground(plan, x, D.SEAM_Z)) / e;
      const canonical = (analytic(x, D.SEAM_Z - e) - analytic(x, D.SEAM_Z)) / e;
      near(below, canonical, 2e-3, `fall-line slope at x=${x}`);
    }
  });

  runTest('the design starts at the canonical field\'s level', () => {
    let sum = 0, n = 0, worst = 0;
    for (let x = -100; x <= 100; x += 2) {
      const diff = D.lowerDesignHeight(plan, x, D.SEAM_Z) - analytic(x, D.SEAM_Z);
      sum += diff;
      n++;
      worst = Math.max(worst, Math.abs(diff));
    }
    assert(Math.abs(sum / n) < 1.5, `mean offset ${(sum / n).toFixed(2)}`);
    assert(worst < 5, `worst offset ${worst.toFixed(2)}`);
  });

  // --- Skiable ground ----------------------------------------------------------

  runTest('the added ground is skiable in slope everywhere a rider can reach', () => {
    let steepest = 0, steepestBank = 0, steepestFlank = 0;
    for (const creek of CREEKS) {
      const p = D.createLongDescent({ creek });
      for (let x = -120; x <= 120; x += 4) {
        for (let z = D.SEAM_Z; z >= p.finishZ - 4; z -= 1) {
          const gz = Math.abs(surface(p, x, z - 0.5) - surface(p, x, z + 0.5));
          const gx = Math.abs(surface(p, x + 0.5, z) - surface(p, x - 0.5, z));
          const pitch = Math.hypot(gx, gz);
          if (D.creekDip(p, x, z) > 0) steepestBank = Math.max(steepestBank, pitch);
          else if (Math.abs(x - laneX(z)) <= 60) steepest = Math.max(steepest, pitch);
          else steepestFlank = Math.max(steepestFlank, pitch);
        }
      }
    }
    assert(steepest < 0.5, `steepest open pitch ${steepest.toFixed(2)}`);
    // Far from the line the apron falls to the valley floor. Steeper, still skiable.
    assert(steepestFlank < 0.7, `steepest flank pitch ${steepestFlank.toFixed(2)}`);
    // The gully's uphill bank is a lip to hop, like a kicker: short and steeper.
    assert(steepestBank < 0.9, `steepest creek bank ${steepestBank.toFixed(2)}`);
  });

  runTest('the lane never runs uphill, on any creek: a slow rider is never trapped', () => {
    for (const creek of CREEKS) {
      const p = D.createLongDescent({ creek });
      let prev = surface(p, laneX(D.SEAM_Z), D.SEAM_Z);
      for (let z = D.SEAM_Z - 0.25; z >= p.finishZ; z -= 0.25) {
        const h = surface(p, laneX(z), z);
        assert(h <= prev + 1e-9, `${creek}: the lane climbs ${(h - prev).toFixed(4)} m at z=${z}`);
        prev = h;
      }
    }
  });

  runTest('no creek bed runs uphill anywhere across the meadow', () => {
    for (const creek of CREEKS) {
      const p = D.createLongDescent({ creek });
      for (let x = -110; x <= 110; x += 5) {
        for (let z = -240; z >= -292; z -= 0.5) {
          const rise = ground(p, x, z - 0.5) - ground(p, x, z);
          assert(rise < 0.03, `${creek}: ${rise.toFixed(3)} m of climb at (${x}, ${z})`);
        }
      }
    }
  });

  runTest('the meadows keep a real grade: no flat stretch above the shore', () => {
    for (const creek of CREEKS) {
      const p = D.createLongDescent({ creek });
      for (let z = D.SEAM_Z - 45; z > -330; z -= 10) {
        const drop = surface(p, laneX(z), z) - surface(p, laneX(z - 10), z - 10);
        // The creek bed is the one place that levels out; it still falls on balance.
        const least = Math.abs(z - 5 + 262) < 16 ? 0.2 : 0.55;
        assert(drop > least, `${creek}: only ${drop.toFixed(2)} m of fall from z=${z} to ${z - 10}`);
      }
    }
  });

  runTest('the creek is a channel to hop on jumping levels and a swale otherwise', () => {
    const bed = { swale: 0, dip: 0, gully: 0 };
    for (const creek of CREEKS) {
      const p = D.createLongDescent({ creek });
      for (let z = -250; z > -275; z -= 0.25) bed[creek] = Math.max(bed[creek], D.creekDip(p, laneX(z), z));
      assert(D.creekDip(p, 0, -240) === 0 && D.creekDip(p, 0, -285) === 0, `${creek}: bounded`);
    }
    assert(bed.swale < 0.4 && bed.dip > 0.45 && bed.gully > 1, JSON.stringify(bed));
    assert(D.createLongDescent().creek === 'dip', 'the default creek is the dip');
  });

  // --- The finish on the lake -----------------------------------------------

  runTest('the lake constants match the scenery\'s frozen lake', () => {
    assert(D.VALLEY_FLOOR_Y === -37, 'valley floor');
    near(D.LAKE_ICE_Y, D.VALLEY_FLOOR_Y + 0.45, 1e-12, 'ice level');
    assert(plan.iceY === D.LAKE_ICE_Y);
  });

  runTest('the lane meets the ice at the lake stretch and the finish stands on it', () => {
    const lake = plan.stretches.find(s => s.id === 'lake');
    let shore = NaN;
    for (let z = -330; z > -350; z -= 0.05) {
      if (ground(plan, 0, z) <= plan.iceY) { shore = z; break; }
    }
    near(shore, lake.zTop, 1.5, 'shore on the lane');
    for (let x = -plan.finish.halfWidth; x <= plan.finish.halfWidth; x += 2) {
      assert(surface(plan, x, plan.finishZ) === plan.iceY, `finish gate stands on ice at x=${x}`);
    }
    const onIce = lake.zTop - plan.finishZ;
    assert(onIce >= 8 && onIce <= 20, `${onIce} m of ice before the line`);
  });

  /** Worst-case outline of the scenery lake (src/scenery/valley-backdrop.ts buildLake)
   *  with every seeded draw at its smallest, i.e. the smallest lake any seed builds. */
  function smallestLake() {
    const CX = -32, CZ = -349, cols = 24, nearZ = [], farZ = [], xs = [];
    for (let i = 0; i < cols; i++) {
      const u = 2 * i / (cols - 1) - 1;
      const bank = Math.sqrt(1 - 0.99 * u * u);
      xs.push(CX + 104 * u);
      nearZ.push(CZ + (50 + 5 * Math.sin(9 * u)) * bank + 7 * Math.sin(4 * u));
      farZ.push(CZ - (48 - 5 * Math.cos(8 * u)) * bank + 7 * Math.sin(4 * u));
    }
    const at = (list, x) => {
      for (let i = 0; i + 1 < cols; i++) {
        if (x >= xs[i] && x <= xs[i + 1]) return list[i] + (list[i + 1] - list[i]) * (x - xs[i]) / (xs[i + 1] - xs[i]);
      }
      return NaN;
    };
    return { near: x => at(nearZ, x), far: x => at(farZ, x) };
  }

  runTest('where a rider can reach, the surface the plan reports is the surface that shows', () => {
    // Three things can show below the seam: the added sheet, the scenery's lake ice
    // and the scenery's valley floor. The plan must name the right one everywhere.
    const lake = smallestLake();
    // No seed builds a lake that reaches east of x = 72 or uphill of z = -278.
    const couldBeLake = (x, z) => x <= 76 && z <= -276;
    let wet = 0, floor = 0;
    for (let x = -D.REACH_HALF_WIDTH; x <= D.REACH_HALF_WIDTH; x += 1) {
      for (let z = D.SEAM_Z; z >= plan.finishZ - 6; z -= 1) {
        const h = ground(plan, x, z);
        if (h > plan.iceY + 0.05) {
          assert(surface(plan, x, z) === h, `the sheet shows at (${x}, ${z})`);
        } else if (D.inFinishBay(x, z)) {
          wet++;
          assert(z < lake.near(x) - 2 && z > lake.far(x) + 2, `bay ice at (${x}, ${z}) is outside the smallest lake`);
          assert(Math.abs(x) <= 46 && z <= -337, `ice at (${x}, ${z}) is outside the finish bay`);
          assert(surface(plan, x, z) === Math.max(h, plan.iceY), `ice shows at (${x}, ${z})`);
        } else {
          floor++;
          assert(!couldBeLake(x, z), `the sheet is buried at (${x}, ${z}), where a lake could lie`);
          assert(surface(plan, x, z) === Math.max(h, D.VALLEY_FLOOR_Y), `the valley floor shows at (${x}, ${z})`);
        }
      }
    }
    assert(wet > 400, `the bay is a real opening (${wet} samples)`);
    assert(floor > 100, `the east side of the apron reaches the valley floor (${floor} samples)`);
  });

  runTest('the apron ends buried, not on the sheet\'s straight edges', () => {
    const bottom = plan.sheet.zTop - (plan.sheet.nz - 1) * plan.sheet.step;
    for (let x = -150; x <= 150; x += 2) {
      assert(ground(plan, x, bottom) < D.VALLEY_FLOOR_Y - 0.5, `bottom edge at x=${x}`);
    }
    for (let z = D.SEAM_Z - 90; z >= bottom; z -= 2) {
      for (const x of [-150, 150]) assert(ground(plan, x, z) < D.VALLEY_FLOOR_Y - 0.5, `side edge at z=${z}`);
    }
    // The east side narrows toward the lake like a fan.
    const eastEdge = z => { for (let x = 60; x <= 150; x += 1) if (ground(plan, x, z) < D.VALLEY_FLOOR_Y) return x; return 151; };
    assert(eastEdge(-230) > eastEdge(-300) + 10, `the apron narrows (${eastEdge(-230)} -> ${eastEdge(-300)})`);
  });

  runTest('only the bay ice is slick, and only for a slow rider', () => {
    assert(D.ICE_FRICTION_SCALE > 0 && D.ICE_FRICTION_SCALE < 1);
    assert(D.iceFrictionScale(0) === D.ICE_FRICTION_SCALE, 'a slow rider glides');
    assert(D.iceFrictionScale(6) === 1 && D.iceFrictionScale(30) === 1, 'at speed the ice drags like snow');
    assert(D.iceFrictionScale(3) < D.iceFrictionScale(5), 'the scale rises with speed');
    assert(D.onLakeIce(plan, 0, plan.finishZ + 2, plan.iceY), 'the ice before the line');
    assert(!D.onLakeIce(plan, 0, -300, ground(plan, 0, -300)), 'snow in the run-out');
    assert(!D.onLakeIce(plan, 0, -300, plan.iceY), 'ice level outside the bay is not lake ice');
    assert(!D.onLakeIce(plan, 60, -350, ground(plan, 60, -350)), 'the snow arm beside the bay');
  });

  // --- Cabins ----------------------------------------------------------------

  runTest('cabins flank the run-out and leave the lane and its gate clear', () => {
    assert(plan.cabins.length === 6);
    assert(plan.cabins.some(c => c.x < 0) && plan.cabins.some(c => c.x > 0), 'both sides');
    const runout = plan.stretches.find(s => s.id === 'runout');
    for (const cabin of plan.cabins) {
      assert(cabin.z < runout.zTop && cabin.z > runout.zBottom, `cabin at ${cabin.z} stands in the run-out`);
      assert(ground(plan, cabin.x, cabin.z) > plan.iceY + 0.3, 'cabins stand on snow, not ice');
    }
    const cabinColliders = plan.colliders.filter(c => Math.abs(c.x) < 40);
    // A cabin's own axes: along the long wall and across it, turned by its yaw.
    const local = (cabin, x, z) => {
      const cos = Math.cos(cabin.yaw), sin = Math.sin(cabin.yaw), dx = x - cabin.x, dz = z - cabin.z;
      return { lx: dx * cos - dz * sin, lz: dx * sin + dz * cos };
    };
    for (const collider of cabinColliders) {
      assert(Math.abs(collider.x) - collider.radius >= 12, `collider at x=${collider.x.toFixed(1)} reaches the lane`);
      assert(collider.radius <= 3, 'the kernel caps a round collider at 3');
      // No circle stands further outside a wall than the eaves do.
      const outside = Math.min(...plan.cabins.map((cabin) => {
        const { lx, lz } = local(cabin, collider.x, collider.z);
        return Math.max(Math.abs(lx) + collider.radius - cabin.width / 2, Math.abs(lz) + collider.radius - cabin.depth / 2);
      }));
      assert(outside <= 0.75, `collider at x=${collider.x.toFixed(1)} stands ${outside.toFixed(2)} m outside its cabin`);
    }
    // Every wall, every corner and the floor between is inside a circle.
    for (const cabin of plan.cabins) {
      const cos = Math.cos(cabin.yaw), sin = Math.sin(cabin.yaw);
      for (let i = 0; i <= 20; i++) {
        for (let j = 0; j <= 20; j++) {
          const lx = (i / 20 - 0.5) * cabin.width, lz = (j / 20 - 0.5) * cabin.depth;
          const x = cabin.x + lx * cos + lz * sin, z = cabin.z - lx * sin + lz * cos;
          const back = local(cabin, x, z);
          assert(Math.abs(back.lx - lx) < 1e-9 && Math.abs(back.lz - lz) < 1e-9, 'the test turns points the way the plan does');
          assert(cabinColliders.some(c => Math.hypot(x - c.x, z - c.z) <= c.radius),
            `cabin at z=${cabin.z}: footprint point (${lx.toFixed(2)}, ${lz.toFixed(2)}) is not covered`);
        }
      }
    }
    const gate = plan.checkpoints.find(g => g.stretch === 'runout');
    assert(gate && gate.halfWidth <= 12, 'the run-out gate fits between the cabins');
  });

  runTest('the scenery lodge on the east arm is guarded', () => {
    const guard = plan.colliders.filter(c => c.x > 90);
    assert(guard.length === 3);
    // The lodge's centre is at x = 104, z = -339 +/- 3. Its size and turn are
    // seeded, so only the ground every such lodge stands on is guarded.
    for (const z of [-336, -339, -342]) {
      assert(guard.some(c => Math.hypot(104 - c.x, z - c.z) < c.radius), `lodge centre at z=${z} is covered`);
    }
  });

  // --- Avalanche -------------------------------------------------------------

  runTest('slides start only in the forest', () => {
    assert(D.canStartSlide(plan, -15) && D.canStartSlide(plan, -120) && D.canStartSlide(plan, -199.9));
    for (const z of [-200, -240, -310, -350]) assert(!D.canStartSlide(plan, z), `no slide starts at ${z}`);
  });

  runTest('a slide follows the rider out of the forest and then runs out', () => {
    for (const z of [-50, -199, -220]) {
      assert(!D.shouldRetireSlide(plan, z, 500), `a slide is never retired at ${z}`);
    }
    assert(D.shouldRetireSlide(plan, -230, D.SLIDE_RETIRE_GAP + 1), 'left behind in the meadows');
    assert(!D.shouldRetireSlide(plan, -230, D.SLIDE_RETIRE_GAP - 1), 'still close in the meadows');
    assert(!D.shouldRetireSlide(plan, -295, 10), 'a slide on the rider\'s heels stays dangerous in the meadows');
    assert(!D.shouldRetireSlide(plan, -230, NaN) && !D.shouldRetireSlide(plan, -230, -1), 'bad distance keeps the slide');
    // No slide reaches the cabins or the lake, whatever the gap.
    for (const gap of [0, 10, 500, NaN]) {
      assert(D.shouldRetireSlide(plan, -301, gap) && D.shouldRetireSlide(plan, plan.finishZ, gap), `the meadows end the slide (gap ${gap})`);
    }
  });

  // --- Seeded obstacles --------------------------------------------------------

  runTest('obstacles are reproducible per world seed and draw nothing from Math.random', () => {
    const saved = Math.random;
    Math.random = () => { throw new Error('descentObstacles must not draw Math.random'); };
    let a, b, c;
    try {
      a = D.descentObstacles(plan, 0x531060d5);
      b = D.descentObstacles(plan, 0x531060d5);
      c = D.descentObstacles(plan, 12345);
    } finally {
      Math.random = saved;
    }
    assert(JSON.stringify(a) === JSON.stringify(b), 'same seed, same obstacles');
    assert(JSON.stringify(a) !== JSON.stringify(c), 'another seed, another layout');
    // Few enough to stay inside the draw budget, enough to read as a thinning forest.
    assert(a.trees.length >= 22 && a.trees.length <= 45, `${a.trees.length} trees`);
    assert(a.rocks.length >= 9 && a.rocks.length <= 15, `${a.rocks.length} rocks`);
  });

  runTest('obstacles keep the lane, the creek bed, the cabins and the bay clear on every level', () => {
    assert(Difficulty.DIFFICULTIES.length === 4);
    for (const config of Difficulty.DIFFICULTIES) {
      const tier = config.id;
      const line = CourseLine.courseLineFor(config);
      const forestLane = z => line.laneX(z);
      for (const seed of [0x531060d5, 1, 20261225, 0xffffffff]) {
        const { trees, rocks } = D.descentObstacles(plan, seed, forestLane);
        for (const tree of trees) {
          const off = Math.abs(tree.x - D.descentLaneX(tree.z, forestLane));
          // No tree below the canonical forest's last chunk row: a new chunk costs draw calls.
          assert(tree.z <= -184 && tree.z > D.TREE_BOTTOM_Z && Math.abs(tree.x) <= D.TREE_HALF_WIDTH, `tree out of bounds at (${tree.x}, ${tree.z})`);
          // The kernel's tree collider is 2.5 wide: 5 keeps a 2.5 m margin on the line.
          assert(off >= 5, `${tier}: tree ${off.toFixed(1)} m from the lane at z=${tree.z.toFixed(0)}`);
          if (tree.z <= D.SEAM_Z) assert(off >= 7, `${tier}: meadow tree ${off.toFixed(1)} m from the lane`);
          assert(tree.scale > 0.4 && tree.scale < 1.1, `scale ${tree.scale}`);
        }
        for (const rock of rocks) {
          const radius = Math.max(1.25, Math.min(3, rock.size * 0.75 + 0.75));
          const off = Math.abs(rock.x - D.descentLaneX(rock.z, forestLane));
          assert(off - radius >= 8, `${tier}: rock reaches ${(off - radius).toFixed(1)} m from the lane`);
          assert(rock.z < D.SEAM_Z - 15 && rock.z > -300, `rock at z=${rock.z.toFixed(0)} is in the meadows`);
        }
      }
    }
  });

  runTest('the forest thins into open meadows', () => {
    const { trees } = D.descentObstacles(plan, 0x531060d5);
    const count = (zTop, zBottom) => trees.filter(t => t.z <= zTop && t.z > zBottom).length;
    const treeLine = count(-184, -212), lower = count(-212, -240);
    assert(treeLine > 8 && lower > 5, `tree line ${treeLine}, lower band ${lower}`);
    assert(treeLine >= lower, `tree line ${treeLine} vs lower band ${lower}`);
    assert(count(-240, -400) === 0, 'the meadows below are open snow');
    assert(D.TREE_BOTTOM_Z === -240 && D.TREE_HALF_WIDTH < 80, 'inside the two centre cells of the forest\'s lowest 80 m chunk row');
  });

  console.log('\n==================================================');
  console.log(`Tests completed: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
