// @ts-check
/**
 * Unit tests for the winding terrain corridor (D3.2b) — mountains/terrain.ts.
 *
 * The corridor banks the skiable channel onto the descent centerline (course-line.ts)
 * and raises walls off it. These tests pin the contracts D3.2b promises:
 *   - NO corridor ⇒ `corridorWallHeight` is 0 and getTerrainHeight is untouched (the
 *     byte-identical guardrail for Bunny/Blue).
 *   - the wall is 0 on the line (and inside `channelHalfWidth`) so the on-line height
 *     AND gradient are exactly today's — the run stays skiable on the line.
 *   - off the floor the ground climbs a wall on both sides at every depth, crests in a
 *     ridge and falls away to open slopes: a valley between ridges, not a slot in a slab
 *     (mountains/valley.ts). Walls are no steeper than the old uniform wall.
 *   - getTerrainHeight WITH a corridor == today's height + the SAME wall term (the
 *     two-formula contract: getTerrainHeight and the mesh add one shared formula).
 *   - the gradient is steeper off the line than on it (running straight is punishing).
 *   - setting/clearing the corridor resets the (tier-blind) heightMap cache.
 *
 * Imports the THREE-free terrain LEAF directly (not the mountains facade, which pulls
 * in three.js), so it runs headlessly.
 *
 * Run: node --import ./tests/loaders/register-ts-resolve.mjs tests/terrain-corridor-tests.js
 */

let pass = 0, fail = 0;
function runTest(name, fn) {
  try { fn(); console.log(`✅ PASS: ${name}`); pass++; }
  catch (e) { console.log(`❌ FAIL: ${name}\n   ${e instanceof Error ? e.message : String(e)}`); fail++; }
}
function assert(cond, msg) { if (!cond) throw new Error(msg || 'assertion failed'); }
function near(a, b, eps, msg) {
  if (Math.abs(a - b) > (eps == null ? 1e-9 : eps)) {
    throw new Error(`${msg || 'expected close'}: ${a} vs ${b} (eps ${eps})`);
  }
}

(async () => {
  const T = await import('../src/mountains/terrain.js');
  const { courseLineFor } = await import('../src/course-line.js');
  const { getDifficultyConfig } = await import('../src/difficulty.js');
  const {
    setTerrainCorridor, corridorWallHeight, hasActiveCorridor, resetHeightMap,
    getTerrainHeight, getTerrainGradient, heightMap,
  } = T;

  console.log('\n⛰️  SNOWGLIDER TERRAIN-CORRIDOR TESTS (D3.2b) ⛰️');
  console.log('=================================================\n');

  const black = getDifficultyConfig('black');
  const line = courseLineFor(black);
  const params = black.terrain;
  const corridor = { line, params };

  // z column inside the lane span where the line actually winds.
  const zSamples = [];
  for (let z = -20; z >= -190; z -= 4) zSamples.push(z);

  runTest('Black ships a terrain corridor block (channelHalfWidth/wallRamp/wallHeight)', () => {
    assert(params && typeof params.channelHalfWidth === 'number'
      && typeof params.wallRamp === 'number' && typeof params.wallHeight === 'number',
      'Black.terrain is well-formed');
    assert(params.channelHalfWidth > 0 && params.wallRamp > 0 && params.wallHeight > 0, 'all positive');
  });

  runTest('no corridor ⇒ hasActiveCorridor false and wall is 0 everywhere (Blue guardrail)', () => {
    setTerrainCorridor(null);
    assert(hasActiveCorridor() === false, 'no active corridor');
    for (const z of zSamples) {
      for (const x of [-40, -10, 0, 10, 40]) {
        assert(corridorWallHeight(x, z) === 0, `wall 0 at (${x},${z}) with no corridor`);
      }
    }
  });

  runTest('Bunny + Blue carry no terrain corridor (stay straight/today)', () => {
    assert(getDifficultyConfig('bunny').terrain === undefined, 'Bunny has no corridor');
    assert(getDifficultyConfig('blue').terrain === undefined, 'Blue has no corridor');
  });

  runTest('wall is exactly 0 on the line and inside the channel floor', () => {
    setTerrainCorridor(corridor);
    assert(hasActiveCorridor() === true, 'corridor active');
    for (const z of zSamples) {
      const cx = line.laneX(z);
      assert(corridorWallHeight(cx, z) === 0, `on-line wall 0 at z=${z}`);
      // Anywhere within channelHalfWidth of the line is still flat floor.
      assert(corridorWallHeight(cx + (params.channelHalfWidth - 0.5), z) === 0, `inner-edge wall 0 at z=${z}`);
      assert(corridorWallHeight(cx - (params.channelHalfWidth - 0.5), z) === 0, `inner-edge(-) wall 0 at z=${z}`);
    }
  });

  // Highest point of one side's cross-section at depth z, and where it is.
  function crest(z, side) {
    const cx = line.laneX(z);
    let top = 0, at = 0;
    for (let d = params.channelHalfWidth; d <= 60; d += 0.5) {
      const w = corridorWallHeight(cx + side * d, z);
      if (w > top) { top = w; at = d; }
    }
    return { top, at };
  }

  runTest('every stretch of the run has a wall on both sides, and the relief is bounded', () => {
    setTerrainCorridor(corridor);
    let lowest = Infinity, highest = 0;
    for (const z of zSamples) {
      for (const side of [-1, 1]) {
        const { top } = crest(z, side);
        lowest = Math.min(lowest, top);
        highest = Math.max(highest, top);
      }
      for (let x = -150; x <= 150; x += 3) {
        const w = corridorWallHeight(x, z);
        assert(w >= 0 && w <= params.wallHeight * 2.2, `relief in [0, 2.2 x wallHeight] at (${x},${z}): ${w}`);
      }
    }
    assert(lowest >= params.wallHeight * 0.55, `the lowest ridge still stands ${lowest.toFixed(2)} above the floor`);
    assert(highest >= params.wallHeight * 1.3, `the highest ridge reaches ${highest.toFixed(2)}`);
  });

  runTest('not a slab: ridges crest and the ground falls away to open slopes', () => {
    setTerrainCorridor(corridor);
    let fell = 0, n = 0;
    const far = [];
    for (const z of zSamples) {
      const cx = line.laneX(z);
      for (const side of [-1, 1]) {
        const { top } = crest(z, side);
        const open = corridorWallHeight(cx + side * 85, z);
        far.push(open);
        n++;
        if (top - open >= 3) fell++;
      }
    }
    assert(fell >= n * 0.9, `beyond the crest the ground drops at least 3 on ${fell}/${n} cross-sections`);
    const spread = Math.max(...far) - Math.min(...far);
    assert(spread >= 3, `the open slopes are not one level: they span ${spread.toFixed(2)}`);
  });

  runTest('the valley changes along the run and its two sides differ', () => {
    setTerrainCorridor(corridor);
    const left = zSamples.map(z => crest(z, -1)), right = zSamples.map(z => crest(z, 1));
    const range = v => Math.max(...v) - Math.min(...v);
    assert(range(left.map(c => c.top)) >= 2.5 && range(right.map(c => c.top)) >= 2.5, 'crest height varies by 2.5 or more on each side');
    assert(range(left.map(c => c.at)) >= 6 && range(right.map(c => c.at)) >= 6, 'the crest wanders by 6 or more from the line on each side');
    const apart = zSamples.reduce((sum, _z, i) => sum + Math.abs(left[i].top - right[i].top), 0) / zSamples.length;
    assert(apart >= 0.8, `the two sides differ by ${apart.toFixed(2)} on average`);
  });

  runTest('the ground is no steeper overall than the old uniform wall made it', () => {
    setTerrainCorridor(corridor);
    // Old wall (10 high over a 9 wide smootherstep), measured the same way on Black:
    // steepest cross-slope 2.07, steepest slope 4.05 where the line slants most, and
    // 2.66% of the ground off the floor steeper than 2.1. The valley's steepest wall is
    // 2.78 across and 5.16 where it meets the same slant, on less steep ground (2.21%).
    let cross = 0, total = 0, steep = 0, n = 0;
    for (let z = -16; z >= -180; z -= 1) {
      const cx = line.laneX(z);
      for (let x = -118; x <= 118; x += 1) {
        const gx = corridorWallHeight(x + 0.5, z) - corridorWallHeight(x - 0.5, z);
        const gz = corridorWallHeight(x, z + 0.5) - corridorWallHeight(x, z - 0.5);
        const slope = Math.hypot(gx, gz);
        cross = Math.max(cross, Math.abs(gx));
        total = Math.max(total, slope);
        if (Math.abs(x - cx) > params.channelHalfWidth) { n++; if (slope > 2.1) steep++; }
      }
    }
    assert(cross <= 3.4, `steepest cross-slope ${cross.toFixed(2)}`);
    assert(total <= 5.3, `steepest slope ${total.toFixed(2)}`);
    assert(steep / n <= 0.027, `${(100 * steep / n).toFixed(2)}% of the ground off the floor is steeper than 2.1`);
  });

  runTest('the valley fades out above the start: the summit is the bare peak', () => {
    setTerrainCorridor(corridor);
    for (let z = 22; z <= 200; z += 6) {
      for (let x = -150; x <= 150; x += 10) assert(corridorWallHeight(x, z) === 0, `no relief at (${x},${z})`);
    }
    assert(crest(-12, 1).top > 0 && crest(-12, -1).top > 0, 'walls stand at the start gate');
    const above = crest(8, 1).top, at = crest(-12, 1).top;
    assert(above > 0 && above < at + 4, 'the head of the valley eases in');
  });

  runTest('nothing dams: no closed hollow deeper than 0.5 on either winding level', () => {
    // Fill the rendered height field from its border (priority flood). Where the fill
    // stands above the ground there is a hollow with no way out downhill, and a rider
    // who stops in a deep one has nowhere to slide. The old uniform wall had 0.13.
    const NX = 151, NZ = 111, Z0 = -200;
    for (const tier of ['black', 'expert']) {
      const config = getDifficultyConfig(tier);
      setTerrainCorridor({ line: courseLineFor(config), params: config.terrain });
      const ground = new Float64Array(NX * NZ), fill = new Float64Array(NX * NZ).fill(Infinity);
      for (let j = 0; j < NZ; j++) for (let i = 0; i < NX; i++) ground[j * NX + i] = getTerrainHeight(-150 + 2 * i, Z0 + 2 * j);
      /** @type {Array<[number, number]>} */
      const heap = [];
      const push = (/** @type {number} */ level, /** @type {number} */ cell) => {
        heap.push([level, cell]);
        for (let c = heap.length - 1; c > 0;) {
          const parent = (c - 1) >> 1;
          if (heap[parent][0] <= heap[c][0]) break;
          [heap[parent], heap[c]] = [heap[c], heap[parent]];
          c = parent;
        }
      };
      const pop = () => {
        const top = heap[0], last = /** @type {[number, number]} */ (heap.pop());
        if (heap.length) {
          heap[0] = last;
          for (let c = 0;;) {
            const l = 2 * c + 1, r = l + 1;
            let least = c;
            if (l < heap.length && heap[l][0] < heap[least][0]) least = l;
            if (r < heap.length && heap[r][0] < heap[least][0]) least = r;
            if (least === c) break;
            [heap[least], heap[c]] = [heap[c], heap[least]];
            c = least;
          }
        }
        return top;
      };
      for (let j = 0; j < NZ; j++) {
        for (let i = 0; i < NX; i++) {
          if (i > 0 && j > 0 && i < NX - 1 && j < NZ - 1) continue;
          fill[j * NX + i] = ground[j * NX + i];
          push(ground[j * NX + i], j * NX + i);
        }
      }
      while (heap.length) {
        const [level, cell] = pop();
        if (level > fill[cell]) continue;
        const i = cell % NX, j = (cell - i) / NX;
        for (let dj = -1; dj <= 1; dj++) {
          for (let di = -1; di <= 1; di++) {
            const a = i + di, b = j + dj;
            if ((di === 0 && dj === 0) || a < 0 || b < 0 || a >= NX || b >= NZ) continue;
            const next = b * NX + a, stands = Math.max(ground[next], level);
            if (stands < fill[next]) { fill[next] = stands; push(stands, next); }
          }
        }
      }
      let deepest = 0;
      for (let k = 0; k < ground.length; k++) deepest = Math.max(deepest, fill[k] - ground[k]);
      assert(deepest <= 0.5, `${tier}: deepest closed hollow ${deepest.toFixed(2)}`);
    }
    setTerrainCorridor(corridor);
  });

  runTest('`relief` picks a different valley; Black and Expert are different mountains', () => {
    const expert = getDifficultyConfig('expert');
    assert(typeof params.relief === 'number' && typeof expert.terrain.relief === 'number', 'both levels name their valley');
    assert(params.relief !== expert.terrain.relief, 'Black and Expert use different valleys');
    const sample = () => zSamples.map(z => corridorWallHeight(line.laneX(z) + 24, z));
    setTerrainCorridor(corridor);
    const mine = sample(), again = sample();
    assert(mine.every((v, i) => v === again[i]), 'deterministic');
    setTerrainCorridor({ line, params: { ...params, relief: params.relief + 1 } });
    const other = sample();
    const moved = mine.filter((v, i) => Math.abs(v - other[i]) > 1).length;
    assert(moved >= zSamples.length * 0.5, `another relief moves the ground on ${moved}/${zSamples.length} samples`);
    setTerrainCorridor({ line, params: { channelHalfWidth: params.channelHalfWidth, wallRamp: params.wallRamp, wallHeight: params.wallHeight } });
    const plain = sample();
    setTerrainCorridor({ line, params: { ...params, relief: 0 } });
    const zero = sample();
    assert(plain.every((v, i) => v === zero[i]), 'no `relief` means valley 0');
  });

  runTest('wall increases monotonically with distance from the line', () => {
    setTerrainCorridor(corridor);
    const z = -90;
    const cx = line.laneX(z);
    let prev = -1;
    for (let dx = 0; dx <= params.channelHalfWidth + params.wallRamp; dx += 0.5) {
      const w = corridorWallHeight(cx + dx, z);
      assert(w >= prev - 1e-12, `non-decreasing at dx=${dx} (${w} vs ${prev})`);
      prev = w;
    }
  });

  runTest('two-formula contract: getTerrainHeight(corridor) == today + the same wall term', () => {
    // Render-grid corners (even coordinates): there the sampler returns the formula
    // itself. Between corners it interpolates the triangle, as the mesh does.
    const pts = [[0, -26], [12, -70], [-20, -110], [4, -150], [24, -90], [-60, -40], [90, -130]];
    for (const [x, z] of pts) {
      setTerrainCorridor(null);            // resets the cache
      const h0 = getTerrainHeight(x, z);   // today's height (no walls)
      setTerrainCorridor(corridor);        // resets the cache again
      const wall = corridorWallHeight(x, z);
      const h1 = getTerrainHeight(x, z);   // recomputed with the wall
      near(h1 - h0, wall, 1e-9, `delta == wall at (${x},${z})`);
    }
  });

  runTest('on the line getTerrainHeight is unchanged (delta 0 ⇒ skiable + Blue-equivalent on-line)', () => {
    for (const z of [-30, -75, -120, -165]) {
      const cx = line.laneX(z);
      setTerrainCorridor(null);
      const h0 = getTerrainHeight(cx, z);
      setTerrainCorridor(corridor);
      const h1 = getTerrainHeight(cx, z);
      near(h1, h0, 1e-9, `on-line height unchanged at z=${z}`);
    }
  });

  runTest('gradient is steeper off the line than on it (running straight is punishing)', () => {
    setTerrainCorridor(corridor);
    const z = -90;
    const cx = line.laneX(z);
    const gOn = getTerrainGradient(cx, z);
    const gOff = getTerrainGradient(cx + params.channelHalfWidth + params.wallRamp * 0.5, z);
    const magOn = Math.hypot(gOn.x, gOn.z);
    const magOff = Math.hypot(gOff.x, gOff.z);
    assert(magOff > magOn + 0.05, `off-line gradient steeper (${magOff.toFixed(3)} vs ${magOn.toFixed(3)})`);
  });

  runTest('setting/clearing the corridor resets the (tier-blind) heightMap cache', () => {
    setTerrainCorridor(null);
    const x = corridor.line.laneX(-60) + params.channelHalfWidth + params.wallRamp;
    const flat = getTerrainHeight(x, -60);
    heightMap['70,-600'] = flat; // diagnostic mesh snapshot
    setTerrainCorridor(corridor);
    assert(Object.keys(heightMap).length === 0, 'corridor change cleared the cache');
    assert(getTerrainHeight(x, -60) > flat, 'new corridor replaces cached grid corners');
    resetHeightMap();
    assert(Object.keys(heightMap).length === 0, 'resetHeightMap empties the cache');
    setTerrainCorridor(null);
    assert(Math.abs(getTerrainHeight(x, -60) - flat) < 1e-9, 'clearing corridor restores the surface');
  });

  // Leave terrain in the default (no-corridor) state for any later importer.
  setTerrainCorridor(null);

  console.log('\n=================================================');
  console.log(`Tests completed: ${pass} passed, ${fail} failed`);
  process.exit(fail > 0 ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
