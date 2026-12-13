// Distant alpine panorama (#320). Static rings recede through the sky fog. Each
// has actual depth along its flanks, with exposed spurs interrupting the snow.
// Colour and relief are baked together at construction, so all five layers use
// the existing unlit fog shader and need no textures, shadows or frame updates.

import * as THREE from 'three';
import { terrainRidgeField } from '../mountains/noise.js';
import { withPrivateThreeRandom } from './scenery-rng.js';
import type { SceneryBudget } from './scenery-budget.js';

// Resolve nearby gullies more finely, while keeping the whole stack below
// 16k triangles. The foot of each ring runs below the valley snowfield.
const SEGMENTS = [380, 330, 280, 235, 190];
const BASE_Y = -80;

// The scene uses linear-output colours. Distant rock fades towards the haze
// while nearby stone keeps enough contrast to read through the fog.
const ROCK_NEAR: [number, number, number] = hexRgb(0x6b849d);
const ROCK_FAR: [number, number, number] = hexRgb(0xb4cde0);
const SNOW: [number, number, number] = hexRgb(0xf4f9ff);

function hexRgb(hex: number): [number, number, number] {
  return [((hex >> 16) & 255) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
}
function lerp(a: number, b: number, t: number): number { return a + (b - a) * t; }
function lerp3(a: [number, number, number], b: [number, number, number], t: number): [number, number, number] {
  return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
}
function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/** How many ridge layers to build for a given budget, clamped to the 3–5 the plan calls for. */
function ridgeLayerCount(budget: SceneryBudget): number {
  return Math.max(3, Math.min(SEGMENTS.length, Math.floor(budget.ridgeLayers)));
}

/**
 * A seamless, craggy skyline height profile for one ridge, as a closure over precomputed
 * octaves. INTEGER frequencies keep it periodic over a full 2π turn so the ring closes without
 * a seam. A final RIDGED octave (folded `1-|sin|`, squared) sharpens the peaks into crags. All
 * randomness is drawn from the seeded `rng` (never Math.random).
 */
function makeSkyline(rng: () => number, peakBase: number) {
  const octaves: Array<{ freq: number; amp: number; phase: number }> = [];
  for (let k = 0; k < 5; k++) {
    octaves.push({
      // Integer frequency => the profile wraps seamlessly around the circle.
      freq: 2 + Math.floor(rng() * (5 + k * 5)),
      amp: (peakBase * 0.55) * (1 / (k + 1)) * (0.6 + rng() * 0.8),
      phase: rng() * Math.PI * 2,
    });
  }
  // A high-frequency ridged octave for crags: folded and squared so it spikes upward.
  const ridgeFreq = 7 + Math.floor(rng() * 9);
  const ridgePhase = rng() * Math.PI * 2;
  const ridgeAmp = peakBase * 0.5;
  function heightAt(theta: number): number {
    let h = peakBase;
    for (const o of octaves) h += o.amp * Math.sin(o.freq * theta + o.phase);
    // Vary the spacing of the folded peaks without disturbing the seam.
    const warp = 0.11 * Math.sin(4 * theta + ridgePhase) + 0.047 * Math.cos(8 * theta);
    const fold = 1 - Math.abs(Math.sin(ridgeFreq * (theta + warp) + ridgePhase));
    h += ridgeAmp * fold * fold; // squared fold => sharp crags, not rounded bumps
    return h;
  }
  // Reuse this phase to offset the relief field. Later scenery layers share
  // this RNG and must still see exactly 17 draws per ring.
  return { heightAt, phase: ridgePhase };
}

/** Build a closed mountain range, with the same samples driving its silhouette,
 *  physical folds and the snow line. Only the first five rings are budgeted. */
function buildRidgeLayer(index: number, layers: number, rng: () => number): THREE.Mesh {
  const radius = 520 + index * 55;
  const peakBase = 67 + index * 14;
  const { heightAt, phase } = makeSkyline(rng, peakBase);
  const aerial = index / (layers - 1);
  const rock = lerp3(ROCK_NEAR, ROCK_FAR, aerial);
  const segments = SEGMENTS[index]!;
  const rows = index < 2 ? 6 : 5;
  const cols = segments + 1;
  const rowsPerCol = rows + 1;
  const positions: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const spurs: number[] = [];

  for (let j = 0; j < cols; j++) {
    const theta = (j % segments) / segments * Math.PI * 2;
    // Sample the same continuous noise as the ski slope, around a circle to
    // close the panorama exactly. Positive values project towards the skier.
    const x = Math.cos(theta) * 285 + phase * 100;
    const z = Math.sin(theta) * 285;
    const crest = terrainRidgeField(x, z);
    const height = Math.max(24, heightAt(theta) + crest * 28);
    const drift = 0.075 * Math.sin(5 * theta + phase) + 0.031 * Math.cos(12 * theta - phase);
    for (let r = 0; r <= rows; r++) {
      const t = r / rows;
      // Buttresses fan out towards the valley. Keep each within its 55-unit
      // ring to avoid intersections, even when two ranges have opposing folds.
      const variation = r === rows ? crest : terrainRidgeField(x + (1 - t) * 37, z - (1 - t) * 29);
      const spur = Math.max(-1, Math.min(1, 1.8 * variation));
      const radial = radius - 38 + 25 * t - 12 * spur;
      const angle = theta + (1 - t) * drift;
      positions.push(Math.cos(angle) * radial, BASE_Y + t * height, Math.sin(angle) * radial);
      spurs.push(spur);
    }
  }
  for (let j = 0; j < segments; j++) {
    for (let r = 0; r < rows; r++) {
      const a = j * rowsPerCol + r;
      const b = a + rowsPerCol;
      indices.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }

  return withPrivateThreeRandom(() => {
    // Central differences across the seam keep the baked lighting continuous.
    // The sun tracks a constant +X/+Z azimuth throughout the day.
    const tangent = new THREE.Vector3(), uphill = new THREE.Vector3(), tmp = new THREE.Vector3();
    for (let j = 0; j < cols; j++) {
      const prev = ((j + segments - 1) % segments) * rowsPerCol;
      const next = ((j + 1) % segments) * rowsPerCol;
      for (let r = 0; r <= rows; r++) {
        const i = j * rowsPerCol + r;
        const t = r / rows;
        tangent.fromArray(positions, 3 * (next + r)).sub(tmp.fromArray(positions, 3 * (prev + r)));
        uphill.fromArray(positions, 3 * (r === rows ? i : i + 1))
          .sub(tmp.fromArray(positions, 3 * (r === 0 ? i : i - 1)));
        const n = tangent.cross(uphill).normalize();
        const light = smoothstep(0.1, 0.86, (n.x + n.z + n.y) / Math.sqrt(3));
        // Snow persists in sheltered chutes. Steep exposed ribs stay rock
        // almost to the summit, breaking the continuous band of white.
        const height = (positions[3 * i + 1]! - BASE_Y) / peakBase;
        const snow = smoothstep(0.68, 0.98, 0.67 * t + 0.26 * height - 0.37 * spurs[i]! + 0.22 * n.y);
        const c = lerp3(rock, SNOW, snow);
        const shade = lerp(0.68 + 0.32 * light, 1, aerial * 0.70);
        colors.push(c[0] * shade, c[1] * shade, c[2] * shade);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geometry.setIndex(indices);
    // Unlit silhouette driven entirely by the vertex colours (snow caps + rock). DoubleSide
    // renders the inner wall the camera (inside the ring) faces regardless of winding; the far
    // wall is beyond the fog/far plane. Fog still hazes the fragment colour toward the horizon.
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, fog: true });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.name = `ridge-${index}`;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    // Layout hints for tests (harmless metadata): columns and rows-per-column.
    mesh.userData.cols = cols;
    mesh.userData.rowsPerCol = rowsPerCol;
    mesh.matrixAutoUpdate = false; // static — never moves, so skip per-frame matrix recompute
    mesh.updateMatrix();
    return mesh;
  });
}

/**
 * Build the distant-ridge panorama: a `THREE.Group` of snow-capped jagged silhouette rings,
 * seeded off `rng` so the same tier always composes the same horizon. Static (no per-frame
 * update) and fog-hazed into the sky. The caller (createScenery) parents it under the scenery group.
 */
export function buildDistantRidges(rng: () => number, budget: SceneryBudget): THREE.Group {
  const layers = ridgeLayerCount(budget);
  const group = withPrivateThreeRandom(() => {
    const g = new THREE.Group();
    g.name = 'distant-ridges';
    return g;
  });
  for (let i = 0; i < layers; i++) {
    group.add(buildRidgeLayer(i, layers, rng));
  }
  return group;
}
