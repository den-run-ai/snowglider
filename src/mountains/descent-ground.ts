// mountains/descent-ground.ts - The long descent's added ground and its cabins.
//
// Built only while a descent is active (src/descent.ts, `?descent=long`). The
// added sheet hangs from the canonical sheet's bottom edge and carries the run
// through the meadows to the lake. It has NO formula of its own: every vertex
// reads lowerSheetCorner (terrain.ts), the grid the gameplay sampler
// interpolates, and the cells are split the way that sampler splits them.
//
// The sheet draws with the canonical terrain's material, so it adds one draw
// call and no shader program or texture. Everything here is constructed under
// withPrivateThreeRandom: THREE's uuid draws must not move the seeded world.
import * as THREE from 'three';
import { limitTerrainRows } from './visible-ranges.js';
import type { DescentCabin, DescentPlan } from '../descent.js';
import { creekIceAmount, seamBlend } from '../descent.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';
import { bankExposure } from './bank-rock.js';
import { applySmoothShadingNormals, applySnowVertexColors } from './snow-surface.js';
import { lowerSheetCorner } from './terrain.js';

const CREEK_ICE = [0.6, 0.79, 0.93] as const;

/** Copy the first `count` values of one row-major attribute row onto another mesh's first row. */
function copyFirstRow(target: THREE.BufferGeometry, source: THREE.BufferGeometry, name: string, count: number): void {
  const to = target.attributes[name], from = source.attributes[name];
  if (!to || !from || from.count < count || to.itemSize !== from.itemSize) return;
  const size = to.itemSize;
  const dst = to.array as Float32Array, src = from.array as Float32Array;
  for (let k = 0; k < count * size; k++) dst[k] = src[k]!;
  to.needsUpdate = true;
}

/**
 * Build the added sheet and attach it to `scene`. `upper` is the canonical
 * terrain mesh: the sheet shares its material and repeats its edge row, so the
 * two meet without a gap or a lighting crease.
 */
export function addDescentGround(scene: THREE.Scene, plan: DescentPlan, upper: THREE.Mesh, banked: boolean): THREE.Mesh {
  return withPrivateThreeRandom(() => {
    const { x0, zTop, step, nx, nz } = plan.sheet;
    const positions = new Float32Array(nx * nz * 3);
    const uvs = new Float32Array(nx * nz * 2);
    for (let r = 0; r < nz; r++) {
      for (let c = 0; c < nx; c++) {
        const k = r * nx + c;
        const x = x0 + c * step, z = zTop - r * step;
        positions[k * 3] = x;
        positions[k * 3 + 1] = lowerSheetCorner(plan, c, r);
        positions[k * 3 + 2] = z;
        // Continue the canonical plane's mapping (u across 300, v across 400) so
        // the repeating snow maps run through the seam.
        uvs[k * 2] = (x + 150) / 300;
        uvs[k * 2 + 1] = (200 - z) / 400;
      }
    }
    const indices: number[] = [];
    for (let r = 0; r + 1 < nz; r++) {
      for (let c = 0; c + 1 < nx; c++) {
        const a = r * nx + c, b = a + nx, d = a + 1, cc = b + 1;
        // (a,d,b) and (b,d,cc): the split lowerTerrainHeight interpolates.
        indices.push(a, d, b, b, d, cc);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    geometry.computeVertexNormals();
    applySmoothShadingNormals(geometry, nx, nz, 2);
    applySnowVertexColors(geometry, nx, nz);
    // The creek shows as a frozen stream: blue ice on the bed, snow on the banks.
    const color = geometry.attributes.color!;
    for (let k = 0; k < nx * nz; k++) {
      const t = creekIceAmount(positions[k * 3]!, positions[k * 3 + 2]!) * 0.8;
      if (t <= 0) continue;
      color.setXYZ(k, color.getX(k) + (CREEK_ICE[0] - color.getX(k)) * t,
        color.getY(k) + (CREEK_ICE[1] - color.getY(k)) * t, color.getZ(k) + (CREEK_ICE[2] - color.getZ(k)) * t);
    }
    // The seam row belongs to both sheets: give it the canonical row's shading.
    const upperGeometry = upper.geometry;
    copyFirstRow(geometry, upperGeometry, 'normal', nx);
    copyFirstRow(geometry, upperGeometry, 'color', nx);
    if (banked) {
      // The winding levels' rock walls fade out with the seam blend.
      const normal = geometry.attributes.normal!;
      const exposure = new Float32Array(nx * nz);
      for (let k = 0; k < nx * nz; k++) {
        const x = positions[k * 3]!, z = positions[k * 3 + 2]!;
        exposure[k] = bankExposure(x, z, normal.getY(k)) * (1 - seamBlend(z));
      }
      geometry.setAttribute('bankExposure', new THREE.BufferAttribute(exposure, 1));
    }
    const sheet = new THREE.Mesh(geometry, upper.material);
    sheet.receiveShadow = true;
    sheet.name = 'terrain-lower';
    sheet.userData.descentPart = 'sheet';
    limitTerrainRows(sheet, nx);
    scene.add(sheet);
    return sheet;
  });
}

// --- Cabins ------------------------------------------------------------------

interface CabinBuffers {
  positions: number[];
  normals: number[];
  colors: number[];
  indices: number[];
}

const LOG = [0.42, 0.27, 0.16] as const;
const LOG_DARK = [0.33, 0.21, 0.13] as const;
const ROOF_SNOW = [0.95, 0.97, 1.0] as const;
const WINDOW = [1.0, 0.78, 0.36] as const;
const DOOR = [0.2, 0.13, 0.09] as const;
const STONE = [0.5, 0.5, 0.52] as const;

type Rgb = readonly [number, number, number];
type P3 = [number, number, number];

/** Append one flat-shaded polygon (a fan) given its corners in counter-clockwise order. */
function pushFace(out: CabinBuffers, corners: P3[], color: Rgb, matrix: THREE.Matrix4, scratch: THREE.Vector3[]): void {
  const base = out.positions.length / 3;
  const [a, b, c] = scratch as [THREE.Vector3, THREE.Vector3, THREE.Vector3];
  const world = corners.map(p => new THREE.Vector3(p[0], p[1], p[2]).applyMatrix4(matrix));
  a.subVectors(world[1]!, world[0]!);
  b.subVectors(world[2]!, world[0]!);
  c.crossVectors(a, b).normalize();
  for (const p of world) {
    out.positions.push(p.x, p.y, p.z);
    out.normals.push(c.x, c.y, c.z);
    out.colors.push(color[0], color[1], color[2]);
  }
  for (let i = 1; i + 1 < world.length; i++) out.indices.push(base, base + i, base + i + 1);
}

/** Append an axis-aligned box in cabin space: centre (cx, cy, cz), full sizes (sx, sy, sz). */
function pushBox(out: CabinBuffers, cx: number, cy: number, cz: number, sx: number, sy: number, sz: number,
  color: Rgb, matrix: THREE.Matrix4, scratch: THREE.Vector3[]): void {
  const x0 = cx - sx / 2, x1 = cx + sx / 2, y0 = cy - sy / 2, y1 = cy + sy / 2, z0 = cz - sz / 2, z1 = cz + sz / 2;
  pushFace(out, [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], color, matrix, scratch); // +z
  pushFace(out, [[x1, y0, z0], [x0, y0, z0], [x0, y1, z0], [x1, y1, z0]], color, matrix, scratch); // -z
  pushFace(out, [[x1, y0, z1], [x1, y0, z0], [x1, y1, z0], [x1, y1, z1]], color, matrix, scratch); // +x
  pushFace(out, [[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], color, matrix, scratch); // -x
  pushFace(out, [[x0, y1, z1], [x1, y1, z1], [x1, y1, z0], [x0, y1, z0]], color, matrix, scratch); // top
}

function pushCabin(out: CabinBuffers, cabin: DescentCabin, groundY: number, scratch: THREE.Vector3[]): void {
  const matrix = new THREE.Matrix4().makeRotationY(cabin.yaw).setPosition(cabin.x, groundY, cabin.z);
  const w = cabin.width, d = cabin.depth, wall = cabin.height;
  const rise = 2.1, eave = 0.55, slab = 0.32;
  // Log walls, sunk a metre so the downhill corner never shows daylight.
  pushBox(out, 0, wall / 2 - 0.5, 0, w, wall + 1, d, LOG, matrix, scratch);
  // Gable ends: the ridge runs along the cabin's long (x) axis.
  for (const side of [-1, 1]) {
    const x = side * w / 2;
    const gable: P3[] = side > 0
      ? [[x, wall, d / 2], [x, wall, -d / 2], [x, wall + rise, 0]]
      : [[x, wall, -d / 2], [x, wall, d / 2], [x, wall + rise, 0]];
    pushFace(out, gable, LOG_DARK, matrix, scratch);
  }
  // Two snow-loaded roof slabs with eaves, and the timber edge under them.
  const hx = w / 2 + eave, hz = d / 2 + eave, drop = rise * eave / (d / 2);
  for (const side of [-1, 1]) {
    const zEave = side * hz, yEave = wall - drop, yRidge = wall + rise;
    const top: P3[] = side > 0
      ? [[-hx, yEave + slab, zEave], [hx, yEave + slab, zEave], [hx, yRidge + slab, 0], [-hx, yRidge + slab, 0]]
      : [[hx, yEave + slab, zEave], [-hx, yEave + slab, zEave], [-hx, yRidge + slab, 0], [hx, yRidge + slab, 0]];
    pushFace(out, top, ROOF_SNOW, matrix, scratch);
    const fascia: P3[] = side > 0
      ? [[-hx, yEave, zEave], [hx, yEave, zEave], [hx, yEave + slab, zEave], [-hx, yEave + slab, zEave]]
      : [[hx, yEave, zEave], [-hx, yEave, zEave], [-hx, yEave + slab, zEave], [hx, yEave + slab, zEave]];
    pushFace(out, fascia, ROOF_SNOW, matrix, scratch);
    for (const end of [-1, 1]) {
      const x = end * hx;
      const rake: P3[] = end * side > 0
        ? [[x, yEave, zEave], [x, yRidge, 0], [x, yRidge + slab, 0], [x, yEave + slab, zEave]]
        : [[x, yRidge, 0], [x, yEave, zEave], [x, yEave + slab, zEave], [x, yRidge + slab, 0]];
      pushFace(out, rake, ROOF_SNOW, matrix, scratch);
    }
  }
  // A lit window on each long wall and a door on the wall that faces the lane.
  const lane = cabin.x > 0 ? -1 : 1; // which gable end looks at the run
  for (const side of [-1, 1]) {
    pushBox(out, w * 0.2 * side, wall * 0.58, side * (d / 2 + 0.03), 1.1, 0.9, 0.06, WINDOW, matrix, scratch);
  }
  pushBox(out, lane * (w / 2 + 0.03), 1.0, d * 0.18, 0.06, 2.0, 1.0, DOOR, matrix, scratch);
  pushBox(out, lane * (w / 2 + 0.03), wall * 0.6, -d * 0.2, 0.06, 0.8, 0.9, WINDOW, matrix, scratch);
  // Stone chimney with a snow cap.
  pushBox(out, -lane * w * 0.22, wall + rise * 0.75, d * 0.14, 0.8, 1.9, 0.8, STONE, matrix, scratch);
  pushBox(out, -lane * w * 0.22, wall + rise * 0.75 + 1.05, d * 0.14, 0.95, 0.2, 0.95, ROOF_SNOW, matrix, scratch);
}

/**
 * Build the cabins beside the run-out as ONE merged, vertex-coloured mesh.
 * Their colliders are separate: terrain-mesh.ts registers the plan's circles in
 * the rock hazard list.
 */
export function addDescentVillage(
  scene: THREE.Scene, plan: DescentPlan, getTerrainHeight: (x: number, z: number) => number,
): THREE.Mesh | null {
  if (plan.cabins.length === 0) return null;
  return withPrivateThreeRandom(() => {
    const out: CabinBuffers = { positions: [], normals: [], colors: [], indices: [] };
    const scratch = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    for (const cabin of plan.cabins) pushCabin(out, cabin, getTerrainHeight(cabin.x, cabin.z), scratch);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(out.positions, 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(out.normals, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(out.colors, 3));
    geometry.setIndex(out.indices);
    const material = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.92, side: THREE.DoubleSide });
    const village = new THREE.Mesh(geometry, material);
    village.castShadow = true;
    village.receiveShadow = true;
    village.name = 'descent-village';
    village.userData.descentPart = 'village';
    scene.add(village);
    return village;
  });
}
