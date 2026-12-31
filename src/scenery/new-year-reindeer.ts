// Festive spectators. The caller builds the herd inside withPrivateThreeRandom
// and owns the returned meshes, just like the other scenery layers.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { activeLaneX } from '../course-line.js';
import { getTerrainHeight } from '../mountains/terrain.js';
import type { RockPosition } from '../mountains/rocks.js';
import type { TreePosition } from '../mountains/trees.js';

type Point = [number, number, number];
const coat = 0xc86b38, cocoa = 0x733727, cream = 0xffe7b2, hoof = 0x281e29;
const gold = 0xffb93f, red = 0xff2336, antler = 0xefaf69;

// Local +Z points toward the course. Fit each leg to the snow beneath it,
// keeping the spine level and the hocks bent even on the steeper pitches.
function model(feet: Point[], turn: number) {
  const parts: THREE.BufferGeometry[] = [];
  const up = new THREE.Vector3(0, 1, 0);
  function add(g: THREE.BufferGeometry, tint: number) {
    const color = new THREE.Color(tint);
    const colors = new Float32Array(g.getAttribute('position').count * 3);
    for (let i = 0; i < colors.length; i += 3) color.toArray(colors, i);
    parts.push(g.setAttribute('color', new THREE.BufferAttribute(colors, 3)));
  }

  function oval(tint: number, center: Point, radii: Point, pitch = 0, roll = 0) {
    add(new THREE.SphereGeometry(1, 9, 6).scale(...radii)
      .rotateX(pitch).rotateZ(roll).translate(...center), tint);
  }

  function taper(tint: number, a: Point, b: Point, base: number, tip: number) {
    const delta = new THREE.Vector3(...b).sub(new THREE.Vector3(...a));
    const length = delta.length();
    add(new THREE.CylinderGeometry(tip, base, length, 7).translate(0, length / 2, 0)
      .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, delta.normalize()))
      .translate(...a), tint);
  }

  oval(coat, [0, 2.37, 0], [0.76, 0.86, 1.76]);
  oval(cream, [0, 2.7, -1.67], [0.26, 0.29, 0.51], 0.54);
  for (const [x, foot, z] of feet) {
    const knee: Point = [x, 1.12 + foot * 0.6, z + (z > 0 ? 0.10 : -0.28)];
    taper(coat, [x, 2.53, Math.sign(z)], knee, 0.35, 0.15);
    taper(cocoa, knee, [x, foot + 0.12, z], 0.16, 0.11);
    oval(hoof, [x, foot + 0.06, z + 0.05], [0.18, 0.19, 0.26]);
  }
  // White winter ruff, scarlet collar and brass sleigh bell.
  taper(coat, [0, 2.37, 0.96], [0, 4.26, 1.7], 0.73, 0.47);
  oval(cream, [0, 2.94, 1.44], [0.65, 1.08, 0.55], 0.43);
  taper(red, [0, 3.44, 1.42], [0, 3.79, 1.56], 0.74, 0.65);
  taper(gold, [0, 3.49, 1.44], [0, 3.55, 1.47], 0.75, 0.74);
  oval(gold, [0, 3.09, 2.02], [0.22, 0.23, 0.21]);
  oval(cocoa, [0, 3.04, 2.22], [0.05, 0.05, 0.03]);

  // Turn the face uphill so the rider sees both the muzzle and the rack.
  const neck = parts.length;
  oval(coat, [0, 0, 0], [0.71, 0.74, 0.84]);
  oval(cream, [0, -0.22, 0.67], [0.55, 0.39, 0.68]);
  oval(red, [0, -0.10, 1.22], [0.32, 0.27, 0.27]);
  oval(0xffd9bc, [-0.09, 0.025, 1.43], [0.065, 0.057, 0.043]);
  for (const s of [-1, 1]) {
    oval(coat, [s * 0.83, 0.39, -0.11], [0.25, 0.59, 0.17], 0, -s * 1.05);
    oval(0xffb1a2, [s * 0.88, 0.41, 0.004], [0.13, 0.38, 0.075], 0, -s * 1.05);
    oval(hoof, [s * 0.46, 0.11, 0.54], [0.13, 0.17, 0.13]);
    oval(0xffffff, [s * 0.47, 0.17, 0.65], [0.047, 0.047, 0.038]);

    const fork: Point = [s * 0.65, 1.12, -0.22];
    const crown: Point = [s * 1.36, 1.59, -0.47];
    taper(antler, [s * 0.37, 0.41, -0.06], fork, 0.15, 0.13);
    taper(antler, fork, crown, 0.14, 0.11);
    taper(antler, fork, [s * 0.5, 1.78, 0.17], 0.11, 0.035);
    taper(antler, [s * 1.02, 1.35, -0.36], [s * 1.06, 2.15, -0.26], 0.11, 0.04);
    taper(antler, crown, [s * 1.67, 2.23, -0.7], 0.12, 0.035);
    taper(antler, crown, [s * 1.96, 1.86, -0.18], 0.1, 0.03);
  }
  for (const g of parts.slice(neck)) g.rotateY(turn).translate(0, 4.34, 1.69);
  const merged = mergeGeometries(parts);
  for (const g of parts) g.dispose();
  return merged;
}

/** Place two pairs and a lone spectator in clear pockets beside the active line. */
export function createReindeer(trees: readonly TreePosition[] = [], rocks: readonly RockPosition[] = []): THREE.Group {
  // Stagger near and far hooves so all four legs show in profile.
  const stance = [[-0.41, -1.25], [-0.41, 0.87], [0.41, -0.87], [0.41, 1.25]] as const;
  const herd = new THREE.Group();
  const fur = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.91, flatShading: true });

  function place(side: number, offset: number, depth: number, scale: number, yaw: number) {
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    // Winding courses can bank sharply. Try a few nearby clearings,
    // skipping this animal entirely if none can hold all four hooves.
    for (const [extra, shift] of [[0, 0], [0, -3], [0, 3], [0, -6], [0, 6],
      [4, 0], [4, 4], [4, -4], [8, 0], [8, 4], [8, -4], [8, 8], [8, -8]] as const) {
      const z = depth + shift;
      const x = activeLaneX(z) + side * (offset + extra);
      if (trees.some(t => Math.hypot(x - t.x, z - t.z) < 3 + 2 * t.scale) ||
          rocks.some(r => Math.hypot(x - r.x, z - r.z) < 3 + r.size) ||
          herd.children.some(d => Math.hypot(x - d.position.x, z - d.position.z) < 5)) continue;
      const y = getTerrainHeight(x, z);
      const feet = stance.map(([dx, dz]): Point => {
        const snow = getTerrainHeight(x + scale * (dx * cos + dz * sin), z + scale * (dz * cos - dx * sin));
        return [dx, (snow - y) / scale, dz];
      });
      if (feet.some(([, height]) => Math.abs(height) > 1)) continue;
      const deer = new THREE.Mesh(model(feet, side * 0.74), fur);
      deer.name = 'NewYearReindeer';
      deer.position.set(x, y, z);
      deer.rotation.y = yaw;
      deer.scale.setScalar(scale);
      herd.add(deer);
      return;
    }
  }

  place(-1, 12, -29, 1, 1.55);
  place(-1, 17, -34, 0.74, 1.26);
  place(1, 12, -44, 0.98, -1.73);
  place(1, 13, -83, 1, -1.32);
  place(1, 18, -87, 0.8, -1.76);
  if (!herd.children.length) fur.dispose();
  return herd;
}
