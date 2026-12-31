// mountains/terrain-mesh.ts - Build the natural-mountain terrain mesh.
//
// THREE-heavy (browser-only): createTerrain rasterizes the analytic height field
// into an indexed grid, records the diagnostic vertex heights, applies the
// snow look, and scatters rocks + trees. Since #401 the mesh has NO formula of
// its own: every vertex samples getTerrainHeightUncached (terrain.ts), the same
// pure function physics/collision/placement read — the old duplicated
// "MUST MATCH" vertex formula had drifted materially and rendered a different
// mountain than the one the kernel simulated.
//
// trees.ts is now a sibling submodule (./trees.js) that reads the terrain samplers
// from the leaf modules directly, so there is no longer a mountains<->trees circular
// import — this is a plain one-way dependency (terrain-mesh -> trees -> terrain/noise).
import * as THREE from 'three';
import { limitTerrainRows } from './visible-ranges.js';
import { Trees, type TreePosition } from './trees.js';
import { terrainIndices } from './grid-indices.js';
import {
  GRID_X0, GRID_Z0, GRID_STEP, GRID_NX, GRID_NZ, recordMeshHeights, getTerrainHeightUncached,
  getTerrainHeight as sampleTerrainHeight, hasActiveCorridor, isPracticeMeadow,
} from './terrain.js';
import {
  createTerrainSnowTextures,
  applySnowVertexColors,
  applySmoothShadingNormals,
} from './snow-surface.js';
import { addDescentRocks, addRocks, type RockHazardPosition, type RockPosition } from './rocks.js';
import { applyBankRock } from './bank-rock.js';
import { addContactShadows } from './contact-shadows.js';
import { Sky } from '../sky.js';
import { getRunStamp, withGameplayStream } from '../run-context.js';
import { descentObstacles, getActiveDescent } from '../descent.js';
import { activeLaneX } from '../course-line.js';
import { addMeadowGuide } from './meadow-guide.js';
import { addDescentGround, addDescentVillage } from './descent-ground.js';

// Create Terrain (Natural Mountain).
//
// The whole world build — addRocks and the ONE
// Trees.addTrees forest (#397) — runs inside the 'hazards' gameplay stream
// (#400): a pure no-op while unseeded (today's production and every harness
// that assigns `Math.random = makeRng(seed)` stay byte-identical), and a
// seed-deterministic world once setRunSeed is active — same seed => same
// obstacle field, without touching the ~120 legacy draw sites individually.
export function createTerrain(scene: THREE.Scene) {
  return withGameplayStream('hazards', () => createTerrainUnstreamed(scene));
}

function createTerrainUnstreamed(scene: THREE.Scene) {
  // Match a rotated PlaneGeometry directly in its final buffers. This avoids
  // growable JS arrays, a full matrix transform and discarded flat normals.
  // Preserve one geometry UUID draw before entering seeded rock placement.
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(GRID_NX * GRID_NZ * 3);
  const uv = new Float32Array(GRID_NX * GRID_NZ * 2);
  const meshHeights = new Float64Array(GRID_NX * GRID_NZ);
  for (let row = 0; row < GRID_NZ; row++) {
    const z = GRID_Z0 + GRID_STEP * row;
    for (let col = 0; col < GRID_NX; col++) {
      const x = GRID_X0 + GRID_STEP * col;
      const k = col + row * GRID_NX;
      // Use the gameplay sampler even at edges shared with the lower sheet.
      const y = getTerrainHeightUncached(x, z);
      positions[k * 3] = x;
      positions[k * 3 + 1] = y;
      positions[k * 3 + 2] = z;
      uv[k * 2] = col / (GRID_NX - 1);
      uv[k * 2 + 1] = 1 - row / (GRID_NZ - 1);
      meshHeights[k] = y; // the diagnostic snapshot predates Float32 rounding
    }
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex(terrainIndices(GRID_NX, GRID_NZ, 'uphill'));
  scene.userData.terrainGeometry = geometry;
  recordMeshHeights(meshHeights);

  // Smooth the *shading* normals (positions/physics untouched) so the directional
  // light stops raking every terrain bump into a grey band (PR #181 review). Must
  // run before applySnowVertexColors (which derives the slope tint from these
  // normals) and must NOT be followed by another computeVertexNormals (it would
  // overwrite them). PlaneGeometry(150,200 segments) => 151x201 grid vertices.
  // Two passes remove the 2m-grid facets while retaining the mountain's smaller
  // rolls. Seven passes erased these forms over a ~4m radius, flattening the snow.
  applySmoothShadingNormals(geometry, GRID_NX, GRID_NZ, 2);

  // One coherent height field supplies wind-shaped normals, cool hollow colour
  // and compressed-shoulder roughness. Grain remains subordinate to the larger
  // drifts, so the surface reads as shaped snow instead of uniform white noise.
  const banked = hasActiveCorridor();
  const snow = createTerrainSnowTextures(banked);
  // Pass the 151x201 grid so the slope tint also bakes the cavity/AO term (hollows
  // read as shaded depressions, not flat white). Same grid as applySmoothShadingNormals.
  applySnowVertexColors(geometry, GRID_NX, GRID_NZ);

  const material = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    roughness: 1, // The map stores the physical .58–.93 powder/crust range.
    roughnessMap: snow.roughness,
    map: snow.albedo,
    normalMap: snow.normal,
    // Preserve the wind ridges after sRGB display compression.
    normalScale: new THREE.Vector2(1.28, 1.28),
    vertexColors: true
  });

  // Cool the ground toward the valley palette as the aurora appears.
  // Keep the light rig unchanged so the rider and gates retain contrast.
  material.onBeforeRender = () => {
    const dusk = Sky.getAuroraStrength();
    material.color.setRGB(1 - 0.11 * dusk, 1 - 0.05 * dusk, 1 + 0.04 * dusk);
  };
  if (banked) applyBankRock(geometry, material);
  const terrain = new THREE.Mesh(geometry, material);
  terrain.receiveShadow = true;
  terrain.name = 'terrain'; // Add a name for easy identification
  limitTerrainRows(terrain, GRID_NX);
  scene.add(terrain);

  // Store terrain mesh in scene userData and global window for precise object placement
  scene.userData.terrainMesh = terrain;
  if (typeof window !== 'undefined') {
    window.terrainMesh = terrain;
  }

  // NOTE: do not recompute vertex normals here — applySmoothShadingNormals() above
  // installed the smoothed snow-shading normals and a plain computeVertexNormals
  // would overwrite them with the raw faceted ones (reintroducing the grey banding).

  console.log(`Height map contains ${meshHeights.length} terrain points`);

  // Skip the geometry as well as collision. Only the far scenery and the
  // non-colliding course banners remain as landmarks around the painted guide.
  if (isPracticeMeadow()) {
    addMeadowGuide(scene);
    return { terrain, treePositions: [], rockPositions: [] };
  }

  // Add rocks to make the mountain more realistic. The returned subset is the
  // collision source of truth for rocks large enough to read as hazards; `allRocks`
  // captures EVERY rendered rock so the contact shadows below ground decorative + safety-
  // filtered rocks too (Codex review #243), not just the collision subset.
  const allRocks: RockPosition[] = [];
  const rockPositions = addRocks(scene, allRocks);

  // Add trees to make the slope more visible using the separate Trees module
  let treePositions: TreePosition[] = [];
  if (Trees && typeof Trees.addTrees === 'function') {
    treePositions = Trees.addTrees(scene);
  } else {
    console.warn("Trees module not found, skipping tree creation");
  }

  // Long-descent preview (src/descent.ts): boulders and cabin colliders for the
  // added ground. Placed after the canonical rocks and trees, so the forest
  // stretch keeps today's obstacles exactly. Trees.addTrees appended its own.
  const descent = getActiveDescent();
  if (descent) {
    const obstacles = descentObstacles(descent, getRunStamp().seed ?? 0, activeLaneX);
    rockPositions.push(...addDescentRocks(scene, obstacles.rocks, allRocks));
    for (const collider of descent.colliders) {
      const y = sampleTerrainHeight(collider.x, collider.z);
      // The kernel derives a hazard's radius from its size; 3 gives the 3-unit cap.
      const hazard: RockHazardPosition = { x: collider.x, y, z: collider.z, size: collider.radius, topY: y + collider.height, kind: collider.kind };
      rockPositions.push(hazard);
    }
  }

  // Baked contact-AO blobs under each tree + large rock (issue #17) so obstacles read
  // as grounded against the bright snow instead of floating. One InstancedMesh (one draw
  // call) — reuses the positions trees/rocks already produced; render-only, no physics.
  addContactShadows(scene, treePositions, allRocks, getTerrainHeightUncached);

  // The added sheet and its cabins come last and draw no shared random numbers.
  if (descent) {
    addDescentGround(scene, descent, terrain, banked);
    addDescentVillage(scene, descent, sampleTerrainHeight);
  }

  return { terrain, treePositions, rockPositions };
}
