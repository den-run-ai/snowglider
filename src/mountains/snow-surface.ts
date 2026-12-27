// mountains/snow-surface.ts - Procedural snow surface look for the terrain mesh.
//
// THREE/canvas helpers (browser-only): the tileable snow albedo + normal-map
// CanvasTextures and the per-vertex snow shading / smoothed-shading-normal passes
// that createTerrain bakes into the terrain geometry. Render-only — none of this
// touches the height field, so physics is unaffected. Extracted from the mountains
// hub (Stage R-mountains, issue #34); the forest treeline tint reads the shared
// deterministic forestDensityField so the ground ties to the tree stands.
import * as THREE from 'three';
import { bankSlabTone } from './bank-rock.js';
import { forestDensityField } from './noise.js';
import { SLOPE_MODERATE, SLOPE_STEEP } from '../slope-tiers.js';
import { CAVITY_COLOR, SNOW_SHADE } from './snow-palette.js';
import { DEFAULT_WIND_CONFIG } from '../wind.js';
import { snowMottle, snowGrain, snowRelief, SNOW_RELIEF_TILE_SIZE } from './snow-texture.js';
import { withPrivateThreeRandom } from '../scenery/scenery-rng.js';

// Cavity / ambient-occlusion shading (issue #17 follow-up). The shipped slope tint
// keys off slope *magnitude* (normal tilt), so it darkens steep faces but leaves
// concave hollows — the rolls and gullies between moguls — as flat white, which is
// exactly where real snow self-shadows and pools cool light. These constants bake a
// subtle darken + blue-shift into vertices that sit BELOW their neighbours (concave),
// added on top of the slope tint. Build-time and deterministic, so zero per-frame cost.
const CAVITY_SCALE = 1.2;        // metres of concavity (neighbour-mean minus vertex) that reaches full occlusion
const CAVITY_MAX_AMT = 0.30;     // max lerp toward the occluded colour (kept subtle — powder must stay bright)
// The occluded-pocket tint itself lives in the shared snow palette (CAVITY_COLOR).

// --- Wind-drift streaks / sastrugi (PR 2 of the visual-materials plan) -------------
// Faint, elongated cool bands aligned with the prevailing wind, only on open
// (non-forested) gentle-to-moderate ground — a sastrugi read, not stripes. The albedo
// mottle above is *deliberately* isotropic (directional texture waves tiled into
// visible banding — see the normal-map history), so the directional cue lives here in
// the per-vertex pass instead: a pure function of (x, z) — deterministic, zero RNG,
// render-only. Amplitude is capped low so powder stays bright (docs/SNOW_RENDERING.md).
const SASTRUGI_MAX_AMT = 0.10;      // max lerp toward SNOW_SHADE — a tint, never dirt
const SASTRUGI_CROSS_FREQ = 0.54;   // rad per metre across the wind => crests ~12 m apart
const SASTRUGI_WOBBLE_FREQ = 0.05;  // slow crest-line wander along the wind…
const SASTRUGI_WOBBLE_AMP = 2.0;    // …so bands read wind-blown, not ruler-straight
// Unit prevailing-wind direction, derived from the SHARED wind field config so the
// ground streaks agree with the snowfall drift, the scarf, and the tree sway.
const WIND_DIR_X = Math.cos(DEFAULT_WIND_CONFIG.prevailingAngle);
const WIND_DIR_Z = Math.sin(DEFAULT_WIND_CONFIG.prevailingAngle);

/**
 * Sastrugi drift amount (0..SASTRUGI_MAX_AMT) at a terrain point: how far this
 * vertex's snow colour leans toward SNOW_SHADE. Crest lines run ALONG the prevailing
 * wind (phase varies on the cross-wind axis, wobbling slowly along-wind); `tilt`
 * (0..1 normal tilt, as computed by applySnowVertexColors) fades the bands off steep
 * pitches and `stand` (0..1 forest-stand density) fades them out under the trees.
 * Exported for the headless snow-surface suite; render-only, never touches heights.
 */
export function sastrugiDriftAmount(x: number, z: number, tilt: number, stand: number): number {
  const open = Math.max(0, 1 - stand * 1.6);
  const flat = Math.max(0, 1 - tilt * 1.2);
  if (open === 0 || flat === 0) return 0;
  const cross = z * WIND_DIR_X - x * WIND_DIR_Z; // cross-wind coordinate
  const along = x * WIND_DIR_X + z * WIND_DIR_Z; // along-wind coordinate
  const phase = cross * SASTRUGI_CROSS_FREQ + Math.sin(along * SASTRUGI_WOBBLE_FREQ) * SASTRUGI_WOBBLE_AMP;
  const streak = Math.max(0, Math.sin(phase)) ** 3; // sparse crests
  return open * flat * streak * SASTRUGI_MAX_AMT;
}


// --- Procedural snow surface textures (issue #17) ---
// Authored for the project's legacy colour pipeline (`ColorManagement.enabled =
// false`, linear output, no tone mapping — see game/scene-setup.ts): the canvases
// are sampled as-authored with no sRGB decode, so the near-white albedo and the
// tangent-space normal map are written directly in the values the shader uses.
// Both are generated procedurally (no committed binary assets — matching the
// existing snowflake/splash canvases) and tile seamlessly so they can repeat
// across the 300x400 terrain plane without visible seams.

// Fixed-seed fields are identical across scenes. Retain at most six 256² RGBA
// arrays (1.5 MiB total), never canvases, scenes, materials or GPU resources.
// A fresh canvas and texture per call preserve disposal, independent mutations
// and the exact UUID draws in the seeded obstacle stream.
const SIZE = 256;
const MAP_BYTES = SIZE * SIZE * 4;
let snowmanAlbedo: Uint8ClampedArray | undefined;
let snowmanNormal: Uint8ClampedArray | undefined;

function canvasFromPixels(pixels: Uint8ClampedArray): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = SIZE;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(SIZE, SIZE);
  image.data.set(pixels);
  ctx.putImageData(image, 0, 0);
  return canvas;
}

/**
 * Near-white albedo with restrained, irregular powder mottling. Domain-warped
 * periodic gradient noise tiles seamlessly without the old sine-wave lattice.
 * Sparkle belongs to the light response, not bright dots painted into the snow.
 */
function bakeSnowAlbedo(): Uint8ClampedArray {
  const data = new Uint8ClampedArray(MAP_BYTES);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const u = x / SIZE, v = y / SIZE;
      const n = snowMottle(u, v);
      const base = 248 + n * 12;
      const cool = Math.max(0, -n) * 5;
      const idx = (y * SIZE + x) * 4;
      data[idx] = Math.min(255, base - cool);            // R
      data[idx + 1] = Math.min(255, base - cool * 0.35); // G
      data[idx + 2] = Math.min(255, base);               // B (kept full -> cool dips)
      data[idx + 3] = 255;
    }
  }
  return data;
}

export function createSnowAlbedoTexture(): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvasFromPixels(snowmanAlbedo ??= bakeSnowAlbedo()));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(2, 3);
  return tex;
}

/**
 * Tileable micro-relief from irregular powder grain. The broad noise spectrum
 * avoids the coherent diagonal interference of the previous eight sine waves.
 * Wrapped central differences keep tile edges continuous, and mipmaps average
 * the fine normal detail away in the distance instead of drawing a distant grid.
 */
function bakeSnowNormal(): Uint8ClampedArray {
  const height = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      height[y * SIZE + x] = snowGrain(x / SIZE, y / SIZE);
    }
  }
  const data = new Uint8ClampedArray(MAP_BYTES);
  const STRENGTH = 2.0; // height -> slope gain
  const wrap = (i: number) => (i + SIZE) % SIZE;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const hl = height[y * SIZE + wrap(x - 1)]!;
      const hr = height[y * SIZE + wrap(x + 1)]!;
      const hd = height[wrap(y - 1) * SIZE + x]!;
      const hu = height[wrap(y + 1) * SIZE + x]!;
      let nx = -(hr - hl) * STRENGTH;
      let ny = -(hu - hd) * STRENGTH;
      let nz = 1.0;
      const len = Math.hypot(nx, ny, nz);
      nx /= len; ny /= len; nz /= len;
      const idx = (y * SIZE + x) * 4;
      data[idx] = (nx * 0.5 + 0.5) * 255;
      data[idx + 1] = (ny * 0.5 + 0.5) * 255;
      data[idx + 2] = (nz * 0.5 + 0.5) * 255;
      data[idx + 3] = 255;
    }
  }
  return data;
}

export function createSnowNormalTexture(): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvasFromPixels(snowmanNormal ??= bakeSnowNormal()));
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(16, 20); // fine: sub-metre grain that mip-maps to smooth at distance
  // Normal maps are data, not colour: keep them out of any sRGB decode. (The
  // project disables ColorManagement, so this is belt-and-suspenders.)
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

// Ordinary runs need only the green roughness channel. Keep one height tile
// until the first banked run, then replace it with the packed bank map.
interface TerrainPixels {
  albedo: Uint8ClampedArray;
  normal: Uint8ClampedArray;
  roughness: Uint8ClampedArray;
  bank: Float32Array | Uint8ClampedArray;
}

let terrainPixels: TerrainPixels | undefined;

function packBankPixel(
  pixels: Uint8ClampedArray, x: number, y: number, height: number, mottle: number,
): void {
  const offset = (y * SIZE + x) * 4;
  const grain = snowGrain(2 * x / SIZE, 2 * y / SIZE);
  // Warp joint edges with two periodic fields at different scales.
  pixels[offset] = 128 + 244 * mottle + 138 * grain;
  pixels[offset + 2] = 255 * bankSlabTone(
    x / SIZE + 0.14 * mottle + 0.018 * grain,
    y / SIZE + 0.24 * height + 0.01 * grain
  );
}

function bakeTerrainPixels(banked: boolean): TerrainPixels {
  // 12.5cm texels resolve the half-metre ribs without a 512px bake's 4x startup
  // work/memory. Keep all physical derivative/occlusion distances in metres.
  const size = SIZE;
  const spacing = SNOW_RELIEF_TILE_SIZE / size;
  const hollowRadius = Math.round(0.5 / spacing);
  const heights = new Float32Array(size * size);
  const crust = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sample = snowRelief(x / size, y / size);
      heights[y * size + x] = sample.height;
      crust[y * size + x] = sample.crust;
    }
  }
  const albedo = new Uint8ClampedArray(MAP_BYTES);
  const normal = new Uint8ClampedArray(MAP_BYTES);
  const roughness = new Uint8ClampedArray(MAP_BYTES);
  const bank = banked ? new Uint8ClampedArray(MAP_BYTES) : null;
  const heightAt = (x: number, y: number) => heights[((y + size) % size) * size + (x + size) % size]!;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      const rgba = index * 4;
      // Central derivatives are slopes in metres/metre, independent of bake size.
      const dx = (heightAt(x + 1, y) - heightAt(x - 1, y)) / (2 * spacing);
      const dy = (heightAt(x, y + 1) - heightAt(x, y - 1)) / (2 * spacing);
      const length = Math.hypot(dx, dy, 1);
      normal[rgba] = (0.5 - dx / length * 0.5) * 255;
      normal[rgba + 1] = (0.5 - dy / length * 0.5) * 255;
      normal[rgba + 2] = (0.5 + 0.5 / length) * 255;
      normal[rgba + 3] = 255;
      // Half-metre neighbourhood: tint the actual concave pockets, not arbitrary
      // dark flecks. The tiny cool shift supplies depth even in diffuse skylight.
      const neighbourMean = (heightAt(x - hollowRadius, y) + heightAt(x + hollowRadius, y) +
        heightAt(x, y - hollowRadius) + heightAt(x, y + hollowRadius)) * 0.25;
      const hollow = Math.min(1, Math.max(0, (neighbourMean - heights[index]!) * 16));
      const mottle = snowMottle(x / size, y / size);
      const base = 248 + mottle * 8;
      albedo[rgba] = base - hollow * 28;
      albedo[rgba + 1] = base - hollow * 20;
      albedo[rgba + 2] = base - hollow * 7;
      albedo[rgba + 3] = 255;
      const rough = Math.min(0.96, Math.max(0.58, 0.93 - crust[index]! * 0.40)) * 255;
      roughness[rgba] = roughness[rgba + 1] = roughness[rgba + 2] = rough;
      roughness[rgba + 3] = 255;
      // If the first run is banked, reuse this pass's mottle values.
      if (bank) {
        bank[rgba + 1] = rough; // Three reads roughness from green.
        bank[rgba + 3] = 255;
        packBankPixel(bank, x, y, heights[index]!, mottle);
      }
    }
  }
  return { albedo, normal, roughness, bank: bank ?? heights };
}

function bankedRoughness(maps: TerrainPixels): Uint8ClampedArray {
  if (maps.bank instanceof Uint8ClampedArray) return maps.bank;
  const pixels = maps.roughness.slice();
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      packBankPixel(pixels, x, y, maps.bank[y * SIZE + x]!, snowMottle(x / SIZE, y / SIZE));
    }
  }
  maps.bank = pixels;
  return pixels;
}

/**
 * Terrain-only snow skin. All three maps describe the same shallow wind-shaped
 * surface: lighting follows its slopes, cool occlusion sits in its hollows, and
 * exposed compressed shoulders catch broader sun reflections than loose powder.
 * The hand-packed snowman keeps the smaller-grain generators above.
 *
 * Baking once keeps the fragment shader on Three's standard material path and
 * composes with the packed-track roughness hook. Mipmaps naturally fade unresolved
 * ribs in distant views. No geometry, gameplay RNG or per-frame CPU work changes.
 */
export function createTerrainSnowTextures(banked = false): {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
} {
  const maps = terrainPixels ??= bakeTerrainPixels(banked);
  const albedo = canvasFromPixels(maps.albedo);
  const normal = canvasFromPixels(maps.normal);
  const roughness = canvasFromPixels(banked ? bankedRoughness(maps) : maps.roughness);
  // Albedo + normal replace the two existing textures, retaining their UUID draw
  // count/order. Only the additional roughness texture needs the private stream.
  const albedoMap = new THREE.CanvasTexture(albedo);
  const normalMap = new THREE.CanvasTexture(normal);
  const roughnessMap = withPrivateThreeRandom(() => new THREE.CanvasTexture(roughness));
  for (const texture of [albedoMap, normalMap, roughnessMap]) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(300 / SNOW_RELIEF_TILE_SIZE, 400 / SNOW_RELIEF_TILE_SIZE);
    // Bake row y is texture +v, including the normal's -dH/dv green channel.
    // CanvasTexture's default Y flip would invert that derivative relative to
    // the matching albedo/roughness features (lit hollows, shaded shoulders).
    texture.flipY = false;
  }
  normalMap.colorSpace = roughnessMap.colorSpace = THREE.NoColorSpace;
  return { albedo: albedoMap, normal: normalMap, roughness: roughnessMap };
}

/**
 * Bake per-vertex snow shading into the terrain geometry: flat areas stay bright
 * snow, steeper faces take only a faint, cool *shadow* tint (read from the mesh
 * normal's tilt). The previous crust was a strong grey-blue (0.66, 0.72, 0.82)
 * applied at up to 0.6, which — combined with the bumpy terrain — read as grey
 * patches all over the snow; this keeps pitches bright and snowy with just a soft
 * blue cast for depth, the way real powder shadows do. Applied via `vertexColors`,
 * so it adds slope-dependent depth without touching the height field — physics is
 * unaffected. Mutates `geometry` in place; call after `computeVertexNormals()`.
 *
 * When `cols`/`rows` (the PlaneGeometry grid vertex counts) are supplied, a curvature
 * /ambient-occlusion term is added on top of the slope tint: vertices that sit below
 * their grid neighbours (concave hollows) take a subtle darken + cool blue-shift, a
 * little stronger on steeper ground (gated by the shared {@link SLOPE_STEEP} boundary).
 * This is the cue the slope-magnitude tint misses — hollows read as shaded depressions
 * instead of flat white. Reads vertex *heights* but never modifies them, so the physics
 * height field / authoritative geometry are untouched.
 */
export function applySnowVertexColors(
  geometry: THREE.BufferGeometry, cols?: number, rows?: number
): void {
  const normals = geometry.attributes.normal!.array as Float32Array;
  const positions = geometry.attributes.position!.array as Float32Array;
  const count = geometry.attributes.position!.count;
  const colors = new Float32Array(count * 3);
  // The cavity/AO term needs the grid topology to find each vertex's neighbours; only
  // engage it when a matching grid is passed (the live terrain), else fall back to the
  // pure slope tint (keeps the function usable from tests / other callers unchanged).
  const cavity = !!cols && !!rows && cols * rows === count;
  const snow = { r: 1.0, g: 1.0, b: 1.0 };
  const shade = SNOW_SHADE; // barely-cool powder shadow (almost white) — shared palette
  // Where conifer stands grow — gentle slopes inside the forest-density bands — the
  // snow picks up a faint warm/green treeline cast from the canopy and needle litter
  // showing through. It is deliberately low-amplitude (a tint, never dirt) and gated
  // to gentle, forested ground, so the open snowfields in the clearings stay bright
  // white. Driven by the SHARED forest field, so the ground visually ties to the
  // trees that Trees.addTrees clusters into the very same stands.
  const forestTint = { r: 0.83, g: 0.87, b: 0.75 };
  for (let i = 0; i < count; i++) {
    const ny = normals[i * 3 + 1]!;
    // normal.y ~1 on flats, lower on pitches; remap the useful band to 0..1.
    const tilt = Math.min(1, Math.max(0, (1 - ny) / 0.4));
    const t = tilt * 0.5; // gentle, near-white slope shading (lighting does the rest)
    let r = snow.r + (shade.r - snow.r) * t;
    let g = snow.g + (shade.g - snow.g) * t;
    let b = snow.b + (shade.b - snow.b) * t;
    // Forest treeline tint: strongest on gentle, densely-forested ground; fades out
    // on steep pitches and in the open clearings.
    const px = positions[i * 3]!;
    const pz = positions[i * 3 + 2]!;
    const gentle = Math.max(0, 1 - tilt * 1.4);
    const stand = Math.max(0, (forestDensityField(px, pz) - 0.45) / 0.55);
    const amt = gentle * stand * 0.26;
    r += (forestTint.r - r) * amt;
    g += (forestTint.g - g) * amt;
    b += (forestTint.b - b) * amt;
    // Wind-drift streaks (sastrugi): a faint cool band toward the powder-shadow
    // shade on open, gentle ground — see sastrugiDriftAmount above.
    const drift = sastrugiDriftAmount(px, pz, tilt, stand);
    if (drift > 0) {
      r += (shade.r - r) * drift;
      g += (shade.g - g) * drift;
      b += (shade.b - b) * drift;
    }
    // Cavity / AO: darken + cool-shift vertices that dip below their neighbours.
    if (cavity) {
      const c = i % cols;
      const row = (i / cols) | 0;
      const yC = positions[i * 3 + 1]!;
      // 4-neighbour heights, edge-clamped (matches applySmoothShadingNormals' clamping).
      const yl = positions[(row * cols + Math.max(0, c - 1)) * 3 + 1]!;
      const yr = positions[(row * cols + Math.min(cols - 1, c + 1)) * 3 + 1]!;
      const yu = positions[(Math.max(0, row - 1) * cols + c) * 3 + 1]!;
      const yd = positions[(Math.min(rows - 1, row + 1) * cols + c) * 3 + 1]!;
      // Concavity > 0 when the vertex sits below the local mean (a hollow); convex peaks
      // go negative and are left bright. Normalise to an occlusion amount in [0, 1].
      const concavity = (yl + yr + yu + yd) / 4 - yC;
      let occ = Math.min(1, Math.max(0, concavity / CAVITY_SCALE));
      // Self-shadowing reads stronger on steeper ground: scale the term from ~0.7 on
      // gentle slopes up to ~1.3 past the black-diamond pitch (shared SLOPE_* edges).
      const slopeMag = Math.sqrt(Math.max(0, 1 - ny * ny)) / Math.max(ny, 1e-3);
      const steep = Math.min(1, Math.max(0, (slopeMag - SLOPE_MODERATE) / (SLOPE_STEEP - SLOPE_MODERATE)));
      occ *= 0.7 + 0.6 * steep;
      // A broad depression can be locally flat. Sample across eight metres
      // of the live 2 m grid as well. Keep the pairs symmetric so a straight
      // incline (including the boundary of the mesh) casts no false shadow.
      const reach = Math.min(4, c, cols - 1 - c, row, rows - 1 - row);
      let basin = 0;
      if (reach > 1) {
        const dx = reach * 3, dz = dx * cols, center = 3 * i + 1;
        const across = positions[center - dx]! + positions[center + dx]! - 2 * yC;
        const along = positions[center - dz]! + positions[center + dz]! - 2 * yC;
        // A snow gully is sheltered across the channel even on a convex roll.
        const shelter = Math.max(0, across, along) / reach;
        basin = THREE.MathUtils.smoothstep(shelter, 0.03, 0.85);
      }
      // Keep the deeper blue in recessed snow and leave exposed crests white.
      const occAmt = Math.min(1, occ) * CAVITY_MAX_AMT + basin * 0.48;
      r += (CAVITY_COLOR.r - r) * occAmt;
      g += (CAVITY_COLOR.g - g) * occAmt;
      b += (CAVITY_COLOR.b - b) * occAmt;
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

/**
 * Give the snow surface *smoothed shading normals* without moving any vertex
 * (issue #17 follow-up, per maintainer review on PR #181). The grey "grid lines"
 * that survived the texture fix are the bumpy terrain's own facet normals being
 * raked by the directional light — every little mogul/ridge gets a lit and a
 * shaded face. We can't move the positions (physics rides the exact mesh via
 * `heightMap`, and the two-formula terrain contract + invariant harness depend on
 * it), but the *shading* normals are render-only. So we low-pass a throwaway clone
 * of the height field and copy its normals onto the real geometry: the silhouette
 * stays the skiable terrain, but the light sees a soft surface and the snow reads
 * as deep powder instead of corduroy. Physics is untouched (it never reads mesh
 * normals — slope forces use the analytic `getTerrainGradient`).
 *
 * `cols`/`rows` are the vertex counts (segments + 1) of the PlaneGeometry grid.
 */
export function applySmoothShadingNormals(
  geometry: THREE.BufferGeometry, cols: number, rows: number, passes: number
): void {
  const clone = geometry.clone();
  const pos = clone.attributes.position!.array as Float32Array;
  // Pull the height (world y) of each grid vertex into a 2D buffer.
  const h = new Float32Array(cols * rows);
  for (let k = 0; k < cols * rows; k++) h[k] = pos[k * 3 + 1]!;
  // Separable 3-tap box blur, edge-clamped, repeated for a gentle low-pass.
  const tmp = new Float32Array(cols * rows);
  for (let p = 0; p < passes; p++) {
    // horizontal
    for (let r = 0; r < rows; r++) {
      const base = r * cols;
      for (let c = 0; c < cols; c++) {
        const l = h[base + Math.max(0, c - 1)]!;
        const m = h[base + c]!;
        const rr = h[base + Math.min(cols - 1, c + 1)]!;
        tmp[base + c] = (l + m + rr) / 3;
      }
    }
    // vertical
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        const u = tmp[Math.max(0, r - 1) * cols + c]!;
        const m = tmp[r * cols + c]!;
        const d = tmp[Math.min(rows - 1, r + 1) * cols + c]!;
        h[r * cols + c] = (u + m + d) / 3;
      }
    }
  }
  // Write the smoothed heights back into the clone and let three compute robust,
  // correctly-oriented normals from it; copy those onto the real geometry.
  for (let k = 0; k < cols * rows; k++) pos[k * 3 + 1] = h[k]!;
  clone.computeVertexNormals();
  const smooth = clone.attributes.normal!.array as Float32Array;
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(smooth), 3));
  clone.dispose();
}
