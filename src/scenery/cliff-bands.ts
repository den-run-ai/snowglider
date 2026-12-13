// Flank cliffs (#320). One static, shadowless draw outside the playable |x| <= 120.
// Nothing here enters the terrain, collision or course state.
import * as THREE from 'three';
import { smoothRockCorners } from '../mountains/rock-smoothing.js';
import { makeSceneryRng, withPrivateThreeRandom } from './scenery-rng.js';
import type { SceneryBudget } from './scenery-budget.js';
import type { SceneryContext } from './scenery.js';

const { lerp, smoothstep, clamp } = THREE.MathUtils;
const LENGTH = 228;
const DOWNHILL_END = -188;
const FOOT = -14;
const SLICES_PER_SPUR = 5;

/** Sweep a broken ridge across the flank. Adjacent facets share corner
 * references so light and snow blend across the face of each slab. The toe and
 * both ends continue below the snow surface so no skirt edge is visible. */
function ridgeGeometry(rng: () => number, count: number): THREE.BufferGeometry {
  const positions: number[] = [];
  const corners: THREE.Vector3[] = [];
  const colors: number[] = [];
  const normal = new THREE.Vector3();

  function facet(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, shade: number) {
    // Only snow-catching ledges and roofs turn white, never a whole high wall.
    THREE.Triangle.getNormal(a, b, c, normal);
    const snow = smoothstep(normal.y, 0.31, 0.78);
    for (const p of [a, b, c]) {
      const tone = shade * (0.85 + 0.15 * smoothstep(p.y, 0, 28));
      corners.push(p);
      positions.push(p.x, p.y, p.z);
      colors.push(lerp(0.68 * tone, 0.93, snow), lerp(0.7 * tone, 0.96, snow), lerp(0.76 * tone, 1, snow));
    }
  }

  // Broad shoulders with a few high spurs, broken into irregular risers.
  const heights = Array.from({ length: count }, () => 13 + rng() * 22);
  const phase = rng() * Math.PI * 2;
  const steps = (count - 1) * SLICES_PER_SPUR;
  let previous: THREE.Vector3[] = [];
  for (let i = 0; i <= steps; i++) {
    const end = i === 0 || i === steps;
    const slice = i + (end ? 0 : (rng() - 0.5) * 0.64);
    const z = (slice / steps - 0.5) * LENGTH;
    const t = slice / SLICES_PER_SPUR;
    const k = Math.min(count - 2, Math.floor(t));
    const ridge = lerp(heights[k]!, heights[k + 1]!, smoothstep(t - k, 0.2, 0.86))
      + 3.5 * Math.sin(phase + z * 0.091) + 2 * rng();
    const drift = 2.5 * Math.sin(phase + z * 0.14) + rng() * 1.8 - 0.9;
    // Taper the lean near each end so the crest stops inside the skirt.
    const lean = 0.19 * Math.sin(phase + z * 0.067) * smoothstep(LENGTH / 2 - Math.abs(z), 0, 14);
    const column = [new THREE.Vector3(drift, ridge, z + lean * ridge)];
    for (const side of [-1, 1]) {
      const width = 0.72 + 0.28 * rng();
      const shelf = Math.min(0.43 * ridge, 9 + 3 * Math.sin(z * 0.15 + phase)) + 0.9 * rng();
      const upper = lerp(shelf, ridge, 0.45 + 0.15 * Math.cos(z * 0.25 + phase));
      const toe = Math.min(6 + 1.6 * rng(), shelf * 0.55);
      // Strata change thickness along the ridge. Shelves taper to bare
      // rock where the buttresses project through the snow.
      const profile = [
        [2.4, ridge - 0.3 - rng()], [1.6 + 4 * rng(), upper + rng()], [4.5, upper],
        [4.4 + 4 * rng(), shelf + 1.6 * rng()], [6.7, shelf], [6.1, shelf - 1.2],
        [8.8, toe], [12, 1.1], [13, FOOT],
      ] as const;
      for (const [distance, elevation] of profile) {
        const f = clamp(elevation / ridge, 0, 1);
        const x = drift * f + side * distance * width + (rng() - 0.5) * 0.95;
        const p = new THREE.Vector3(x, elevation, z + lean * Math.max(0, elevation));
        if (side < 0) column.unshift(p);
        else column.push(p);
      }
    }
    if (end) {
      const middle = (column.length - 1) / 2;
      column.forEach((p, j) => p.set(j - middle, FOOT, z));
    }
    if (i) {
      const seam = 0.97 + 0.06 * rng();
      for (let j = 1; j < column.length; j++) {
        const shade = seam * (0.81 + 0.34 * rng());
        facet(previous[j - 1]!, column[j - 1]!, column[j]!, shade);
        facet(previous[j - 1]!, column[j]!, previous[j]!, shade);
      }
    }
    previous = column;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.computeVertexNormals();
  smoothRockCorners(geometry, corners, true);
  return geometry;
}

/** The two flanks use opposite ends of the same ridge. Each one follows
 * its terrain pitch, with an independent relief and offset. */
export function buildCliffBands(rng: () => number, budget: SceneryBudget, ctx: SceneryContext): THREE.Group {
  const count = clamp(Math.floor(budget.props) || 10, 10, 28);
  // Keep the previous seven placement draws per outcrop plus six shape
  // draws. More detail here must not move the props and birds built next.
  let seed = 0;
  for (let i = 0; i < count * 7 + 6; i++) seed ^= rng() * 0x100000000;
  const detail = makeSceneryRng(seed);
  return withPrivateThreeRandom(() => {
    const group = new THREE.Group();
    group.name = 'cliff-bands';
    const geo = ridgeGeometry(detail, count);
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, fog: true });
    const cliffs = new THREE.InstancedMesh(geo, mat, 2);
    cliffs.name = 'cliff-outcrops';
    for (let i = 0; i < 2; i++) {
      const x = i === 0 ? -136 : 136;
      const z = DOWNHILL_END + detail() * 6;
      const low = ctx.getTerrainHeight(x, z);
      const high = ctx.getTerrainHeight(x, z + LENGTH);
      const pitch = Math.atan2(low - high, LENGTH);
      // Compensate for foreshortening so the two ends remain at the sampled z.
      const transform = new THREE.Matrix4().makeRotationX(pitch)
        .multiply(new THREE.Matrix4().makeRotationY(i * Math.PI))
        .scale(new THREE.Vector3(1, 0.84 + 0.17 * detail(), 1 / Math.cos(pitch)))
        .setPosition(x, (low + high) / 2, z + LENGTH / 2);
      cliffs.setMatrixAt(i, transform);
    }
    cliffs.instanceMatrix.needsUpdate = true;
    group.add(cliffs);
    return group;
  });
}
