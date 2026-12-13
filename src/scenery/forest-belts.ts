// Decorative forest belts — side-slope conifer bands (issue #320, PR 4).
//
// Instanced conifer belts that thicken the tree line along the OUTER flanks of the run,
// beyond the gameplay forest and well outside the racing lane. They add depth and enclosure
// to the descent — a forested valley wall — without ever being obstacles.
//
// PLACEMENT: the terrain mesh is 300×400 (x∈[-150,150], z∈[-200,200]); the gameplay forest
// reaches |x|≈100. The belts sit in the |x|∈[102,145] band on BOTH flanks, z∈[-190,40], so
// they stand on rendered terrain (grounded via getTerrainHeight — reading is fine here, the
// terrain exists) just outside the play area. They are NEVER added to treePositions, so they
// borrow the forest's LOOK but none of its collision semantics.
//
// INVARIANTS (issue #320): render-only (lit like the scene but casts/receives no shadow, only
// visual instance transforms change), collision-neutral (not in treePositions/rockPositions) & physics-neutral,
// and Math.random-stream-neutral — ALL placement from the seeded `rng`, every THREE
// construction wrapped in withPrivateThreeRandom. Two InstancedMeshes (foliage + trunks) keep
// it to two draws; the scenery dispose sweep frees their instance buffers.

import * as THREE from 'three';
import { WIND_REFERENCE_SPEED } from '../wind.js';
import { withPrivateThreeRandom } from './scenery-rng.js';
import type { SceneryBudget } from './scenery-budget.js';
import type { SceneryContext } from './scenery.js';

const LANE_SAFETY_X = 102;   // inner edge of the belt band — clear of the widest curved lane + margin
const BELT_SPAN_X = 43;      // belt band width per flank → outer edge ~145, inside the ±150 terrain
const Z_MIN = -190;          // along the run length, within the terrain
const Z_SPAN = 230;          // z ∈ [-190, 40]
const TRUNK_H = 1.4;
const TRUNK_COLOR = 0x6b4a2f;

/**
 * Overlapping whorls with long, drooping boughs between snow-catching shoulders.
 * Reuse the old 64 triangles per crown, spending more of them on the lower skirt.
 * The existing random yaw presents a different side of this one mesh to each view.
 */
function foliageGeometry(): THREE.BufferGeometry {
  const tiers = [
    { radius: 1.75, skirt: 1.35, peak: 3.55, sides: 8 },
    { radius: 1.53, skirt: 2.15, peak: 4.05, sides: 6 },
    { radius: 1.26, skirt: 3.1, peak: 5.1, sides: 6 },
    { radius: 0.95, skirt: 4.04, peak: 5.8, sides: 6 },
    { radius: 0.6, skirt: 4.97, peak: 6.7, sides: 6 },
  ];
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const needles = new THREE.Color(0.087, 0.245, 0.17);
  const frost = new THREE.Color(0.88, 0.94, 0.99);
  const tint = new THREE.Color();
  function vertex(x: number, y: number, z: number, snow: number): number {
    positions.push(x, y, z);
    tint.lerpColors(needles, frost, snow);
    colors.push(tint.r, tint.g, tint.b);
    return positions.length / 3 - 1;
  }

  tiers.forEach(({ radius, skirt, peak, sides }, layer) => {
    const top = vertex(0, peak, 0, 0.65 + 0.085 * layer);
    const base = vertex(0, skirt - 0.12, 0, 0);
    const start = base + 1;
    for (let i = 0; i < sides; i++) {
      // Stagger the tiers and break up the rim without drawing from the
      // placement stream shared with the cliffs, props and ambient life.
      const angle = 2.95 * layer + 2 * Math.PI * i / sides + 0.09 * Math.cos(i * 1.38 + layer);
      const load = 0.5 + 0.5 * Math.sin(4.3 * i + 1.7 * layer);
      const tip = i % 2 === 0;
      const length = radius * (tip ? 0.8 + 0.2 * load : 0.37 + 0.14 * load);
      const x = length * Math.sin(angle), z = length * Math.cos(angle);
      const y = skirt + radius * (tip ? -0.04 - 0.28 * load : 0.12 + 0.14 * load);
      const snow = (tip ? 0.01 : 0.15 + 0.48 * load) + 0.045 * layer;
      vertex(x, y, z, snow);
      // Split the rim so the dark underside doesn't dilute the upper snow.
      vertex(x, y, z, 0);
      const a = start + 2 * i, b = start + 2 * ((i + 1) % sides);
      indices.push(top, a, b, base, b + 1, a + 1);
    }
  });
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  return geometry;
}

/** A thin trunk cylinder, base at the ground. Guarded. */
function trunkGeometry(): THREE.BufferGeometry {
  const g = new THREE.CylinderGeometry(0.16, 0.24, TRUNK_H, 6);
  g.translate(0, TRUNK_H / 2, 0);
  return g;
}

/**
 * Build the decorative forest belts: two InstancedMeshes (foliage + trunks) of conifers along
 * the outer flanks, seeded off `rng` and grounded on the terrain.
 * The caller (createScenery) parents the group under the scenery group.
 */
export function buildForestBelts(rng: () => number, budget: SceneryBudget, ctx: SceneryContext) {
  const count = Math.max(60, Math.min(400, Math.floor(budget.forestBeltTrees)));

  // Precompute per-instance transforms from the seeded rng (no THREE-uuid draws here). Terrain
  // height is READ for grounding — the belts are on the rendered terrain, so this is valid.
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const euler = new THREE.Euler();
  const scl = new THREE.Vector3();
  const transforms: THREE.Matrix4[] = [];
  for (let i = 0; i < count; i++) {
    const side = rng() < 0.5 ? -1 : 1;
    const x = side * (LANE_SAFETY_X + rng() * BELT_SPAN_X);
    const z = Z_MIN + rng() * Z_SPAN;
    const y = ctx.getTerrainHeight(x, z);
    const s = 0.8 + rng() * 0.9;
    pos.set(x, y, z);
    euler.set(0, rng() * Math.PI * 2, 0);
    quat.setFromEuler(euler);
    scl.set(s, s * (0.9 + rng() * 0.4), s);
    transforms.push(new THREE.Matrix4().compose(pos, quat, scl));
  }

  return withPrivateThreeRandom(() => {
    const group = new THREE.Group();
    group.name = 'forest-belts';

    const foliage = new THREE.InstancedMesh(
      foliageGeometry(),
      new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.85, fog: true }),
      count,
    );
    foliage.name = 'forest-belt-foliage';
    const trunks = new THREE.InstancedMesh(
      trunkGeometry(),
      new THREE.MeshStandardMaterial({ color: TRUNK_COLOR, roughness: 0.9, flatShading: true, fog: true }),
      count,
    );
    trunks.name = 'forest-belt-trunks';

    for (const mesh of [foliage, trunks]) {
      mesh.castShadow = false;   // cosmetic belt — no shadow-map cost for hundreds of instances
      mesh.receiveShadow = false;
    }
    for (let i = 0; i < count; i++) {
      const m = transforms[i] as THREE.Matrix4;
      foliage.setMatrixAt(i, m);
    }
    // Both meshes have their base at local y=0 and identical upright transforms.
    // Share one buffer. Shearing just its Y column bends both parts together,
    // retaining the two programs shared with cliffs and props.
    trunks.instanceMatrix = foliage.instanceMatrix;
    const matrices = foliage.instanceMatrix;
    matrices.setUsage(THREE.DynamicDrawUsage);
    matrices.needsUpdate = true;
    for (const mesh of [foliage, trunks]) {
      mesh.computeBoundingSphere();
      mesh.boundingSphere!.radius += 1.2;
    }
    foliage.geometry.computeBoundingBox();
    const height = foliage.geometry.boundingBox!.max.y;
    const phases = transforms.map(m => m.elements[12] * 0.35 + m.elements[14] * 0.27);
    function bend(time: number, wx: number, wz: number) {
      // Bounded lean in world units at the tip, even at extreme wind settings.
      const scale = 0.9 / (height * Math.max(WIND_REFERENCE_SPEED, Math.hypot(wx, wz)));
      for (let i = 0; i < count; i++) {
        const slope = scale * (0.4 + 0.75 * Math.sin(time * 2.85 - phases[i]!));
        matrices.array[16 * i + 4] = wx * slope;
        matrices.array[16 * i + 6] = wz * slope;
      }
      matrices.needsUpdate = true;
    }

    group.add(foliage, trunks);
    return Object.assign(group, { bend });
  });
}
