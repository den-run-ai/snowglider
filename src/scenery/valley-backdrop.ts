// A frozen basin between the course and the first ridge. The village stands
// on its own snowfield. All layers are unlit, fogged and collision-free.

import * as THREE from 'three';
import { Sky } from '../sky.js';
import { getActiveDescent } from '../descent.js';
import { withPrivateThreeRandom } from './scenery-rng.js';
import type { SceneryBudget } from './scenery-budget.js';

const CX = -32, CZ = -349;
const FLOOR_Y = -37; // safely below the lowest point on the playable slope
const ICE_Y = FLOOR_Y + 0.45;

type Point = [number, number, number];

function coloredMesh(name: string, material: THREE.MeshBasicMaterial, positions: number[],
  colors: number[], indices: number[]): THREE.Mesh {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  const mesh = new THREE.Mesh(geometry, material);
  mesh.name = name;
  mesh.matrixAutoUpdate = false;
  mesh.updateMatrix();
  return mesh;
}

// Leave the near shore open so the ice remains visible from the descent.
// Keep the hamlet inside the first ridge and well clear of the skiable mesh.
type LodgeSite = readonly [number, number];
const SHORE: readonly LodgeSite[] = [[104, -339], [82, -374], [51, -392], [-8, -432], [-30, -420], [-66, -428]];

// Several groves with gaps, leaving the openings around the houses clear.
const GROVES = [
  [-161, -314, 24, 24], [-174, -379, 22, 25], [-114, -410, 17, 11],
  [20, -424, 13, 12], [134, -381, 21, 26], [161, -319, 28, 18],
] as const;

function gridCell(indices: number[], i: number, stride: number): void {
  indices.push(i, i + 1, i + stride, i + 1, i + stride + 1, i + stride);
}

/** Bake soft contact shadows under the hamlet and pine stands. Concentrate
 *  the grid in the inhabited strip and stretch the outside cells to the ridges. */
function buildValleyFloor(rng: () => number, material: THREE.MeshBasicMaterial, sites: readonly LodgeSite[]): THREE.Mesh {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const cols = 45, rows = 23;
  for (let i = 0; i < cols; i++) {
    const x = (i - 22) * (i === 0 || i === cols - 1 ? 26 : 9.5);
    const drift = rng() * 0.03;
    for (let j = 0; j < rows; j++) {
      const z = j === 0 ? -620 : j === rows - 1 ? 140 : -460 + 8 * j;
      let shadow = 0;
      for (const [lx, lz] of sites) {
        const r2 = ((x - lx + 2) / 19) ** 2 + ((z - lz + 2) / 15) ** 2;
        shadow += 0.55 * Math.max(0, 1 - r2) ** 2;
      }
      for (const [gx, gz, rx, rz] of GROVES) {
        const r2 = ((x - gx) / (rx + 13)) ** 2 + ((z - gz) / (rz + 12)) ** 2;
        shadow += 0.41 * Math.max(0, 1 - r2);
      }
      const shade = shadow + drift + 0.04 * Math.sin(x * 0.07 + z * 0.19);
      positions.push(x, FLOOR_Y, z);
      colors.push(0.86 - shade, 0.92 - shade * 0.88, 0.96 - shade * 0.66);
      if (i + 1 < cols && j + 1 < rows) gridCell(indices, i * rows + j, rows);
    }
  }
  return coloredMesh('valley-floor', material, positions, colors, indices);
}

/** Wind-scoured streaks across blue ice and a narrow rim of snow along
 *  the irregular banks. Use cross-lake strips to avoid a radial fan pattern. */
function buildLake(rng: () => number, material: THREE.MeshBasicMaterial): THREE.Mesh {
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  const rows = [-1, -0.935, -0.84, -0.64, -0.42, -0.23, -0.1, 0.08, 0.3, 0.55, 0.77, 0.94, 1];
  const cols = 24;
  for (let i = 0; i < cols; i++) {
    const u = 2 * i / (cols - 1) - 1;
    const x = 104 * u;
    const bank = Math.sqrt(1 - 0.99 * u * u);
    const far = (48 + rng() * 6 - 5 * Math.cos(8 * u)) * bank;
    const near = (50 + rng() * 9 + 5 * Math.sin(9 * u)) * bank;
    for (let j = 0; j < rows.length; j++) {
      const v = rows[j]!;
      const z = v * (v < 0 ? far : near) + 7 * Math.sin(4 * u);
      const streak = z - 0.14 * x + 2 * Math.sin(x * 0.07);
      const frost = 0.075 * Math.sin(0.18 * streak) + 0.06 * Math.cos(0.47 * streak + u);
      const edge = THREE.MathUtils.smoothstep(Math.max(Math.abs(u), Math.abs(v)), 0.87, 1);
      const tint = 0.14 * v + frost + 0.05 * Math.sin(x * 0.17 - z * 0.3);
      positions.push(CX + x, ICE_Y, CZ + z);
      colors.push(0.39 + tint + 0.39 * edge, 0.62 + tint * 0.7 + 0.25 * edge, 0.76 + tint * 0.5 + 0.17 * edge);
      if (i + 1 < cols && j + 1 < rows.length) gridCell(indices, i * rows.length + j, rows.length);
    }
  }
  return coloredMesh('frozen-lake', material, positions, colors, indices);
}

/** Two draws per chalet: the shaded timber and gabled roof, then all windows.
 *  Their warm colour comes from a shared material, not per-building lights. */
function buildLodges(rng: () => number, sites: readonly LodgeSite[], surface: THREE.MeshBasicMaterial,
  glass: THREE.MeshBasicMaterial): THREE.Group {
  const group = new THREE.Group();
  group.name = 'lodges';
  for (const [x, z] of sites) {
    const lodge = new THREE.Group();
    lodge.name = 'lodge';
    lodge.position.set(x, FLOOR_Y, z + 6 * rng() - 3);
    const w = 6 + rng() * 2, h = 6 + rng() * 3, d = 5 + rng() * 2.5;
    const peak = h + 4 + rng() * 2;
    lodge.rotation.y = (rng() - 0.5) * 0.9 - 0.15;
    lodge.scale.setScalar(0.71 + (d - 5) * 0.09);

    const positions: number[] = [], colors: number[] = [], indices: number[] = [];
    function face(color: Point, ...vertices: Point[]) {
      const start = positions.length / 3;
      for (const vertex of vertices) { positions.push(...vertex); colors.push(...color); }
      for (let i = 2; i < vertices.length; i++) indices.push(start, start + i - 1, start + i);
    }

    for (const side of [-1, 1]) {
      const end = side * d, edge = side * w;
      face([0.34, 0.17, 0.12], [-w, 0, end], [w, 0, end], [w, h, end], [0, peak, end], [-w, h, end]);
      face([0.21, 0.13, 0.12], [edge, 0, -d], [edge, 0, d], [edge, h, d], [edge, h, -d]);
      const eave = side * (w + 1.2), y = h - 1.2 * (peak - h) / w;
      // Leave a lip of snow standing proud of the dark gable.
      face([0.68, 0.76, 0.85], [0, peak, d + 1], [eave, y, d + 1], [eave, y + 0.55, d + 1], [0, peak + 0.55, d + 1]);
      face(side > 0 ? [1, 0.98, 0.94] : [0.65, 0.75, 0.86],
        [0, peak + 0.55, d + 1], [eave, y + 0.55, d + 1], [eave, y + 0.55, -d - 1], [0, peak + 0.55, -d - 1]);
      face([0.62, 0.72, 0.83], [eave, y, -d - 1], [eave, y, d + 1], [eave, y + 0.55, d + 1], [eave, y + 0.55, -d - 1]);
    }
    const front = d + 0.25;
    face([0.13, 0.09, 0.08], [-1, 0, front], [1, 0, front], [1, h * 0.69, front], [-1, h * 0.69, front]);
    const chimney = [[2, -3], [3.6, -3], [3.6, -1.4], [2, -1.4]] as const;
    const top = peak + 2.45;
    for (let i = 0; i < 4; i++) {
      const [ax, az] = chimney[i]!, [bx, bz] = chimney[(i + 1) % 4]!;
      face([0.25, 0.16, 0.14], [ax, h, az], [bx, h, bz], [bx, top, bz], [ax, top, az]);
    }
    face([0.83, 0.89, 0.98], ...chimney.map(([ax, az]): Point => [ax, top, az]));
    lodge.add(coloredMesh('chalet', surface, positions, colors, indices));

    // Float the panes a fraction forward to avoid depth fighting at ~400 units.
    positions.length = colors.length = indices.length = 0;
    for (const side of [-1, 1]) {
      const cx = side * w * 0.49, width = w * 0.25;
      const cy = h * 0.52, height = h * 0.25;
      for (const dx of [-1, 1]) {
        for (const dy of [-1, 1]) {
          const a = cx + dx * 0.15, b = cx + dx * width;
          const low = cy + dy * 0.15, high = cy + dy * height;
          face([1, 0.92, 0.76], [a, low, front], [b, low, front], [b, high, front], [a, high, front]);
        }
      }
      const edge = side * (w + 0.25);
      face([0.86, 0.7, 0.55], [edge, 2, -2], [edge, 2, 2], [edge, h - 1, 2], [edge, h - 1, -2]);
    }
    face([1, 1, 1], [-1, h, front], [1, h, front], [1, h + 2, front], [-1, h + 2, front]);
    lodge.add(coloredMesh('windows', glass, positions, colors, indices));
    group.add(lodge);
  }
  return group;
}

function buildForestPatches(rng: () => number, budget: SceneryBudget) {
  const count = Math.max(24, Math.min(budget.forestBeltTrees, 80));
  // Four drooping whorls. Bake south-facing frost into the upper branches;
  // leave the underside and windward tips dark enough to read at ski speed.
  const positions: number[] = [], colors: number[] = [], indices: number[] = [];
  for (const [radius, base, tip] of [[0.42, 0, 0.81], [0.37, 0.31, 1.06], [0.3, 0.65, 1.34], [0.21, 1.02, 1.62]] as const) {
    const top = positions.length / 3;
    positions.push(0, tip, 0);
    colors.push(0.69 + 0.2 * base, 0.82 + 0.12 * base, 0.92 + 0.07 * base);
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4 + base;
      const r = radius * (i % 2 ? 1.04 : 0.78);
      const light = 0.09 * Math.cos(a - 0.8) + (i % 2 ? 0 : 0.16);
      positions.push(r * Math.cos(a), base + (i % 2 ? 0 : 0.12), r * Math.sin(a));
      colors.push(0.09 + light, 0.21 + light, 0.2 + light);
      indices.push(top, top + (i + 1) % 8 + 1, top + i + 1);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  const trees = new THREE.InstancedMesh(geometry, new THREE.MeshBasicMaterial({ vertexColors: true, fog: true }), count);
  trees.name = 'valley-forest-patches';
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < count; i++) {
    const [x, z, rx, rz] = GROVES[i % GROVES.length]!;
    const a = rng() * Math.PI * 2, r = Math.sqrt(rng()), s = 3 + rng() * 7;
    matrix.makeScale(s * (0.75 + rng() * 0.5), s, s * (0.75 + rng() * 0.5));
    matrix.setPosition(x + rx * r * Math.cos(a), FLOOR_Y, z + rz * r * Math.sin(a));
    trees.setMatrixAt(i, matrix);
  }
  return trees;
}

/** Preserve the shared scenery stream: 45 floor + 48 shore + 5 per pine
 *  + 6 per lodge. Changes here must not move cliffs or props downstream. */
export function buildValleyBackdrop(rng: () => number, budget: SceneryBudget): THREE.Group {
  return withPrivateThreeRandom(() => {
    const group = new THREE.Group();
    group.name = 'valley-backdrop';
    const surface = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: true });
    const glass = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: true });
    const ice = surface.clone();
    const lodgeCount = Math.max(3, Math.min(SHORE.length, Math.floor(budget.props / 4)));
    // The preview extends the slope through the east lodge's usual site.
    // Move it and its baked shade together, preserving the seeded draw order.
    const sites = SHORE.slice(0, lodgeCount);
    if (getActiveDescent()?.id === 'long') sites[0] = [104, -400];
    const floor = buildValleyFloor(rng, surface, sites);
    const lake = buildLake(rng, ice);
    const trees = buildForestPatches(rng, budget);
    group.add(floor, lake, trees, buildLodges(rng, sites, surface, glass));

    // The first visible material picks up the current sky even for paused
    // renders. No work for the remaining surfaces or a held sky.
    let previous = -1;
    function syncLight(): void {
      const evening = Sky.getAuroraStrength();
      const t = evening > 0 ? Math.min(1, evening) : 0;
      if (t === previous) return;
      previous = t;
      surface.color.setRGB(1 - 0.48 * t, 1 - 0.37 * t, 1 - 0.21 * t);
      ice.color.setRGB(1 - 0.5 * t, 1 - 0.27 * t, 1 - 0.19 * t);
      glass.color.setRGB(0.28 + 1.05 * t, 0.39 + 0.41 * t, 0.52 - 0.18 * t);
      trees.material.color.copy(surface.color);
    }
    surface.onBeforeRender = ice.onBeforeRender = glass.onBeforeRender = trees.material.onBeforeRender = syncLight;
    syncLight();
    return group;
  });
}
