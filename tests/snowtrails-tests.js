// @ts-check
// Inspect the same indexed triangles Three.js draws, without a WebGL context.
const assert = require('node:assert/strict');

async function main() {
  const THREE = await import('three');
  const { SnowTrails } = await import('../src/snowtracks.ts');
  const at = (z, x = 0) => ({ position: { x, y: 0, z }, rotation: { y: 0 } });
  const make = (count = 120) => {
    const t = new SnowTrails(new THREE.Scene(), count);
    t.setTerrainFunction(() => 0);
    return t;
  };
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-4, `expected ${a} near ${b}`);

  // Every cross-section has three vertices per ski (edge, base, edge).
  // Adjacent spans must share their entire row, even on a curve or at ring
  // wrap. A seam between coincident but separate rectangles is still a bug.
  function checkStrip(t) {
    const { index, drawRange } = t.mesh.geometry;
    const position = t.mesh.geometry.getAttribute('position');
    assert.ok(t.mesh.visible && drawRange.count > 0);
    assert.equal(drawRange.count, t.activeCount() * 12);
    const edges = new Set();
    const vertices = new Set();
    for (let i = 0; i < drawRange.count; i += 3) {
      const tri = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
      assert.equal(new Set(tri.map(v => Math.floor(v / 3) % 2)).size, 1, 'skis connected across stance');
      for (const v of tri) vertices.add(v);
      const zs = tri.map(v => position.getZ(v));
      assert.ok(Math.max(...zs) - Math.min(...zs) < 0.7, 'gap or stale ring connection');
      const rows = tri.map(v => Math.floor(v / 6));
      edges.add([Math.min(...rows), Math.max(...rows)].join('-'));
    }
    assert.equal(edges.size, t.activeCount() / 2, 'duplicate span');
    assert.equal(vertices.size, 6 * (edges.size + 1), 'shared cross-sections on a continuous glide');
    return position;
  }

  const scene = new THREE.Scene();
  const t = new SnowTrails(scene, 120);
  assert.ok(scene.children.includes(t.mesh));
  assert.equal(t.mesh.frustumCulled, false);
  assert.equal(t.activeCount(), 0);
  t.update(0.1, at(0), false);
  t.update(0.1, at(-3), false);
  assert.equal(t.activeCount(), 0, 'no terrain');
  const slope = (x, z) => 0.25 * x - 0.2 * z;
  t.setTerrainFunction(slope);
  t.update(0.1, at(0), false);
  assert.equal(t.activeCount(), 0, 'first sample only anchors');
  for (let i = 1; i <= 40; i++) t.update(1 / 60, at(-i * 0.2, i * i * 0.002), false);
  const pos = checkStrip(t);
  const lift = pos.getY(0) - slope(pos.getX(0), pos.getZ(0));
  assert.ok(lift > 0 && lift < 0.1);
  for (let i = 0; i < (1 + t.activeCount() / 2) * 6; i++) {
    close(pos.getY(i) - slope(pos.getX(i), pos.getZ(i)), lift);
  }

  // Sliding the live end within the same sample interval leaves the index
  // buffer alone. A pending update must survive a skipped draw in between.
  const slow = make();
  const strip = slow.mesh.geometry;
  slow.update(1 / 60, at(0), false);
  slow.update(1 / 60, at(-0.05), false);
  const version = strip.index.version;
  slow.update(1 / 60, at(-0.1), false);
  assert.equal(strip.index.version, version);
  assert.deepEqual(strip.index.updateRanges, [{ start: 0, count: 24 }]);
  strip.index.clearUpdateRanges();
  slow.update(1 / 60, at(-0.15), false);
  assert.equal(strip.index.version, version);
  assert.deepEqual(strip.index.updateRanges, []);
  slow.update(1 / 60, at(-0.3), false);
  assert.ok(strip.index.version > version);
  assert.deepEqual(strip.index.updateRanges, [{ start: 0, count: 48 }]);

  // Reproduce partial GPU writes over several wraps and skipped renders.
  const rolling = make(26);
  const geo = rolling.mesh.geometry;
  const attrs = [geo.index, geo.getAttribute('position'), geo.getAttribute('profile')];
  const copies = attrs.map(attr => attr.array.slice());
  for (let frame = 0; frame < 200; frame++) {
    if (frame === 100) rolling.reset();
    rolling.update(1 / 60, at(-frame * 0.18, Math.sin(frame / 20)), frame % 31 === 0);
    if (frame % 7 === 0 || (frame >= 50 && frame < 80) || !rolling.mesh.visible) continue;
    for (const [k, attr] of attrs.entries()) {
      assert.ok(attr instanceof THREE.BufferAttribute);
      assert.ok(attr.updateRanges.length <= 2);
      for (const { start, count } of attr.updateRanges) {
        copies[k].set(attr.array.subarray(start, start + count), start);
      }
      attr.clearUpdateRanges();
    }
    for (let i = 0; i < geo.drawRange.count; i++) {
      const v = geo.index.getX(i);
      assert.equal(copies[0][i], v);
      for (const k of [1, 2]) {
        const n = attrs[k].itemSize;
        for (let j = v * n; j < (v + 1) * n; j++) assert.equal(copies[k][j], attrs[k].array[j]);
      }
    }
  }

  // A convex fold halfway between two rows can hide a whole band of the
  // imprint even when the sampled vertices are individually above ground.
  const ridge = make();
  const fold = (_x, z) => -0.6 * Math.abs(z + 1.625);
  ridge.setTerrainFunction(fold);
  ridge.update(0.1, at(0), false);
  ridge.update(0.1, at(-3), false);
  const line = checkStrip(ridge);
  for (const center of [1, 4]) {
    for (let i = center; i < 6 * ridge.activeCount() / 2; i += 6) {
      const z = (line.getZ(i) + line.getZ(i + 6)) / 2;
      const y = (line.getY(i) + line.getY(i + 6)) / 2;
      assert.ok(y > fold(0, z), 'groove must clear a convex ridge between samples');
      assert.ok(line.getY(i) - fold(0, line.getZ(i)) < 0.101, 'bounded clearance');
    }
  }

  // One hitch versus a full second at several refresh rates. The final
  // partial span must still reach the ski, without changing the spacing.
  function glide(frames) {
    const trails = make();
    for (let i = 0; i <= frames; i++) trails.update(1 / frames, at(-11.07 * i / frames), false);
    const p = checkStrip(trails);
    const zs = Array.from({ length: trails.activeCount() / 2 + 1 }, (_, i) => p.getZ(i * 6 + 1));
    close(zs[0], 0);
    close(zs.at(-1), -11.07);
    for (let i = 1; i < zs.length; i++) assert.ok(zs[i] < zs[i - 1], 'no stacked samples');
    return zs;
  }
  const hitch = glide(1);
  for (const hz of [30, 60, 144]) {
    const zs = glide(hz);
    assert.equal(zs.length, hitch.length);
    zs.forEach((z, i) => close(z, hitch[i]));
  }

  // Settling powder softens the whole imprint before expiry. Narrowing
  // individual rectangles instead used to leave dark steps at the tail.
  const profile = t.mesh.geometry.getAttribute('profile');
  const middle = 6 * Math.floor(t.activeCount() / 4) + 1;
  const fresh = profile.getY(middle);
  const width = () => pos.getX(middle + 1) - pos.getX(middle - 1);
  const freshWidth = width();
  assert.ok(Math.abs(freshWidth) > 0.1);
  for (let i = 0; i < 25; i++) t.update(0.1, at(-8, 3.2), false);
  assert.ok(profile.getY(middle) > 0 && profile.getY(middle) < fresh, 'gradual alpha fade');
  close(width(), freshWidth);
  for (let i = 0; i < 50; i++) t.update(0.1, at(-8), true);
  assert.equal(t.activeCount(), 0, 'all grooves expire');

  for (const airborne of [true, false]) {
    const trails = make();
    trails.update(0.1, at(0), false);
    trails.update(0.1, at(-2), false);
    const before = trails.activeCount();
    assert.ok(before > 0);
    const g = trails.mesh.geometry;
    const oldStroke = () => Array.from(g.getAttribute('position').array).slice(0, (1 + before / 2) * 18);
    const takeoff = oldStroke();
    for (let i = 1; i <= 15; i++) trails.update(0.1, at(-2 - (airborne ? 0.8 : 0.1) * i), airborne);
    const restart = airborne ? -14 : -3.5;
    const lane = airborne ? 3 : 0;
    trails.update(0.1, at(restart, lane), false);
    assert.equal(trails.activeCount(), before, 'no new grooves while airborne or creeping');
    trails.update(0.1, at(restart - 2, lane), false);
    assert.ok(trails.activeCount() > before, 'gliding resumes');
    assert.deepEqual(oldStroke(), takeoff, 'landing cannot rotate an earlier groove');
    for (let i = 0; i < g.drawRange.count; i += 3) {
      const z = [0, 1, 2].map(j => g.getAttribute('position').getZ(g.index.getX(i + j)));
      assert.ok(Math.min(...z) >= -2.001 || Math.max(...z) <= restart + 0.001, 'no bridge across a break');
    }
  }

  // The same movement relative to differently oriented skis must leave
  // different imprints. Sample a fully loaded section between the end fades.
  function imprint(yaw, roll, wedge) {
    const trails = make();
    for (const z of [0, -4]) {
      const rider = at(z, 0);
      rider.rotation.y = yaw;
      trails.update(0.1, { ...rider, userData: { leftSki: {
        position: { x: -1 }, rotation: { z: roll, y: wedge }
      } } }, false);
    }
    const geometry = trails.mesh.geometry;
    const p = geometry.getAttribute('position');
    const center = Math.floor(trails.activeCount() / 4) * 6 + 1;
    return { width: p.getX(center + 1) - p.getX(center - 1),
      opacity: geometry.getAttribute('profile').getY(center) };
  }
  const flat = imprint(0, 0, 0);
  const slip = imprint(Math.PI / 2, 0, 0);
  assert.ok(slip.width > flat.width && slip.opacity < flat.opacity, 'sideways skid washes out');
  assert.ok(imprint(0, 0.5, 0).width < flat.width, 'edging narrows the cut');
  assert.ok(imprint(0, 0, 0.24).width > flat.width, 'a braking wedge pushes snow outward');

  const small = make(8);
  const buffer = small.mesh.geometry.getAttribute('position');
  for (let i = 0; i <= 50; i++) small.update(0.05, at(-0.6 * i), false);
  assert.ok(small.activeCount() <= small.count);
  assert.equal(checkStrip(small), buffer, 'ring reuses its vertex buffer');
  const beforeTeleport = small.activeCount();
  small.update(0.05, at(-80), false);
  assert.equal(small.activeCount(), beforeTeleport, 'scene teleports do not stamp a chord');
  small.reset();
  assert.equal(small.activeCount(), 0);
  small.update(0.1, at(12), false);
  assert.equal(small.activeCount(), 0, 'reset discards the old anchor');
  small.enabled = false;
  small.update(0.1, at(10), false);
  assert.equal(small.activeCount(), 0, 'reduced motion');

  console.log('PASS: continuous ski grooves, terrain, frame rates, fade, breaks, wrap, reset and reduced motion');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
