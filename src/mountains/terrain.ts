// mountains/terrain.ts - Analytic terrain height field (the physics seam).
//
// Pure math, no THREE/DOM: every sampler reads the same triangle-interpolated
// render grid. Only the fixed grid corners are memoized, so query order, camera
// mode, refresh rate and previous runs cannot change the surface physics reads.
//
// `heightMap` remains the shared mesh-vertex snapshot for debugging. It is NOT a
// physics cache: its historical 0.1-unit keys alias different positions, so using
// the first sample in each cell changed later physics when cosmetics queried it.
import { meadowHeight } from '../practice-meadow.js';
import { terrainRidgeField } from './noise.js';
import { valleyRelief, type ValleyParams } from './valley.js';
// Type-only: the corridor is built from a CourseLine the caller (scene-setup) passes
// in, so terrain.ts gains no runtime dependency on the course-line / difficulty graph
// and stays the pure physics seam.
import type { CourseLine } from '../course-line.js';
// The long-descent plan is pure numbers too. With no active descent every sampler
// below takes the canonical path unchanged.
import { descentSurfaceHeight, getActiveDescent, lowerGroundHeight, type DescentPlan } from '../descent.js';

/** A 2D vector in the terrain x/z plane: a gradient or a unit downhill direction. */
export interface TerrainVec2 {
  x: number;
  z: number;
}

// Keep one compact snapshot of the exact mesh samples (before Float32 rounding).
// Only a diagnostic reader needs the 30,351 string keys. Don't retain a scene or
// re-sample a potentially different surface when that first read finally happens.
const diagnosticEntries: Record<string, number> = {};
let pendingHeights: Float64Array | null = null;

/** Hand off the canonical PlaneGeometry samples in row-major order. */
export function recordMeshHeights(samples: Float64Array): void {
  pendingHeights = samples;
}

function materializeHeightMap(): void {
  if (!pendingHeights) return;
  const samples = pendingHeights;
  pendingHeights = null;
  for (let row = 0; row < GRID_NZ; row++) {
    const z = GRID_Z0 + row * GRID_STEP;
    for (let col = 0; col < GRID_NX; col++) {
      const x = GRID_X0 + col * GRID_STEP;
      diagnosticEntries[`${x * 10},${z * 10}`] = samples[row * GRID_NX + col]!;
    }
  }
}

// Preserve the mutable singleton used by Snow, Mountains and direct imports.
// A write/delete before the first read must win over the original snapshot too.
// No sampler or reset goes through the proxy.
export const heightMap = new Proxy(diagnosticEntries, {
  get(target, key, receiver): unknown { materializeHeightMap(); return Reflect.get(target, key, receiver); },
  has(target, key) { materializeHeightMap(); return Reflect.has(target, key); },
  ownKeys(target) { materializeHeightMap(); return Reflect.ownKeys(target); },
  getOwnPropertyDescriptor(target, key) { materializeHeightMap(); return Reflect.getOwnPropertyDescriptor(target, key); },
  defineProperty(target, key, desc) { materializeHeightMap(); return Reflect.defineProperty(target, key, desc); },
  deleteProperty(target, key) { materializeHeightMap(); return Reflect.deleteProperty(target, key); },
  preventExtensions(target) { materializeHeightMap(); return Reflect.preventExtensions(target); },
});

// --- Difficulty corridor (D3.2b: "the line is the difficulty") --------------------
//
// A tier can set its winding line (course-line.ts) in a valley. The valley FLOOR is the
// mountain's own surface: the term only RAISES the ground off the line, into walls,
// ridges and open slopes (valley.ts), so running straight when the line turns climbs a
// steepening slope (and the same walls funnel avalanche boulders down the valley).
// Within `channelHalfWidth` of the line the term is a flat 0 (height AND gradient
// unchanged), so the on-line skiing feel is the straight mountain's.
//
// Straight tiers (Bunny/Blue) never set a corridor, so `corridorWallHeight` returns 0
// and getTerrainHeight is untouched — the byte-identical guardrail.

/** Per-tier valley shape (the `terrain` block of a difficulty config): see valley.ts. */
export type TerrainCorridorParams = ValleyParams;

/** The active corridor: a centerline to follow + the wall shape around it. */
export interface TerrainCorridor {
  line: CourseLine;
  params: TerrainCorridorParams;
}

let activeCorridor: TerrainCorridor | null = null;

// --- Designed air: kickers on the course line (jump-system completion JP-6) -------
//
// A tier can ship sculpted kickers/tabletops sitting ON its descent centerline: a
// ramp that rises quadratically to a lip and then drops. The kernel checks the
// actual swept crossing of that lip. Takeoff velocity derives from the ramp
// geometry the player actually rode off. Same guardrail pattern as the corridor:
// tiers without `features` never set kickers, the term is skipped entirely, and the
// terrain is byte-identical.

/** One sculpted kicker on the course line (the `features` block of a difficulty
 *  config). Skiing runs in −z: the approach enters at `z + length` (uphill) and the
 *  LIP sits at `z`; past the lip the added height drops to 0 (the tabletop face). */
export interface KickerSpec {
  z: number;          // lip position along the run (skiing −z reaches it last)
  length: number;     // along-run length of the rising approach ramp
  halfWidth: number;  // lateral half-extent (tapers smoothly to 0 at the edges)
  height: number;     // lip height above the base terrain
}

/** The active kickers + the course line their lateral centers follow. The line is
 *  kept (not baked at set time) because it is evaluated PER SAMPLE z: over a 7 u
 *  approach the winding Expert line can drift almost a full halfWidth (Codex on
 *  #292 — laneX(-150) ≈ 3.2 vs laneX(-143) ≈ 11.0), so a lip-frozen center would
 *  park much of the ramp on the corridor shoulder and off the skier's actual line.
 *  laneX-per-sample is exactly what corridorWallHeight already does. */
interface ActiveKickers {
  specs: KickerSpec[];
  line: { laneX(z: number): number } | null;
}

let activeKickers: ActiveKickers | null = null;

/**
 * Set (or clear) the run's kickers. Mirrors setTerrainCorridor: resets the heightMap
 * cache (its key has no tier dimension) and must be called BEFORE createTerrain so
 * the mesh vertices bake the same ramps — scene-setup.ts does, once per scene.
 * `line` centers the ramp laterally at laneX(z) for every sample, so the kicker
 * follows the course line through its whole approach (null/absent ⇒ centered x = 0).
 */
export function setTerrainKickers(
  kickers: KickerSpec[] | null,
  line?: { laneX(z: number): number } | null
): void {
  activeKickers = kickers && kickers.length
    ? { specs: kickers, line: line ?? null }
    : null;
  resetHeightMap();
}

/** Whether kickers are active (lets the mesh builder skip the add entirely). */
export function hasActiveKickers(): boolean {
  return activeKickers !== null;
}

/**
 * Extra terrain height from the kickers at (x, z): the ONE ramp formula — both
 * getTerrainHeight and the mesh builder add it, so the two-formula terrain contract
 * (§2.2) holds. 0 with no kickers, outside a kicker's footprint, and past the lip
 * (the drop face the auto-jump launches off).
 *
 * Along-run profile: QUADRATIC ease (u²) — flat at the entry (C1, no kink riding
 * on) and STEEPEST at the lip, which is how a real kicker is shaped and what the
 * lip-consistent launch (physics.ts, tuning.lipLaunch) derives its arc from. A
 * smoothstep-style profile would flatten at the lip and launch nothing on a steep
 * base slope. Lateral taper stays smootherstep (soft shoulders both sides).
 */
export function kickerRampHeight(x: number, z: number): number {
  if (!activeKickers) return 0;
  const { specs, line } = activeKickers;
  let add = 0;
  for (const spec of specs) {
    if (z < spec.z || z > spec.z + spec.length) continue; // past the lip / before the ramp
    // Lateral center follows the course line AT THIS z (not frozen at the lip), so
    // the whole approach sits under a line-following skier on a winding course.
    const xc = line ? line.laneX(z) : 0;
    const lat = 1 - Math.abs(x - xc) / spec.halfWidth;
    if (lat <= 0) continue;
    const u = (spec.z + spec.length - z) / spec.length;   // 0 at entry → 1 at the lip
    add += spec.height * u * u * smootherstep01(lat);
  }
  return add;
}

/**
 * Intersect one grounded downhill step with the active ramp crests. The rendered
 * grid spreads the drop over a whole cell, so a per-tick height delta alone can
 * miss the lip. Use the same taper as the terrain at the exact crossing point.
 * The lip belongs to the step leaving it, including a step starting exactly on it.
 */
export function crossedKickerLip(x: number, z: number, nextX: number, nextZ: number) {
  if (!activeKickers || nextZ >= z) return null;
  for (const spec of activeKickers.specs) {
    if (z < spec.z || nextZ >= spec.z) continue;
    const lipX = x + (nextX - x) * ((z - spec.z) / (z - nextZ));
    const rise = kickerRampHeight(lipX, spec.z);
    if (rise > 0) {
      // d(height * u²)/d(distance) at u = 1, at a fixed offset from the lane.
      return { x: lipX, z: spec.z, rise, pitch: 2 * rise / spec.length };
    }
  }
  return null;
}

/**
 * Set (or clear) the terrain corridor for the run. ALWAYS resets the heightMap cache:
 * its key is `${x},${z}` with no tier dimension, so a stale entry from a different
 * corridor would otherwise be served as the wrong height. Call this BEFORE createTerrain
 * (so the mesh vertices bake in the same walls) — scene-setup.ts does, once per scene.
 */
export function setTerrainCorridor(corridor: TerrainCorridor | null): void {
  activeCorridor = corridor;
  resetHeightMap();
}

let practiceMeadow = false;

/** Scene-locked surface shared by the mesh, the ski kernel and the guide. */
export function setPracticeMeadow(active: boolean): void {
  if (practiceMeadow === active) return;
  practiceMeadow = active;
  resetHeightMap();
}

export function isPracticeMeadow(): boolean {
  return practiceMeadow;
}

/** Empty the shared heightMap cache in place (it is an imported singleton, not reassigned). */
export function resetHeightMap(): void {
  pendingHeights = null;
  for (const key in diagnosticEntries) delete diagnosticEntries[key];
  resetGridCorners(); // the render-grid corner cache keys off the same surface recipe
}

/** Whether a corridor is active. Lets the mesh builder skip the wall add entirely for
 *  straight tiers (so the Blue mesh takes the literal original code path). */
export function hasActiveCorridor(): boolean {
  return activeCorridor !== null;
}

/** Smootherstep clamped to [0,1] (zero 1st AND 2nd derivative at the ends → no kink). */
function smootherstep01(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t * t * t * (t * (t * 6 - 15) + 10);
}

/**
 * Extra terrain height beside the winding line at (x, z): 0 on the line (and anywhere
 * within `channelHalfWidth` of it), then the valley between two ridges of valley.ts.
 * This is the ONE formula for that ground: both getTerrainHeight and the mesh builder
 * (terrain-mesh.ts) add it, so the two-formula terrain contract holds. Returns 0 when
 * no corridor is set.
 */
export function corridorWallHeight(x: number, z: number): number {
  const c = activeCorridor;
  if (!c) return 0;
  return valleyRelief(x, z, c.line.laneX(z), c.params);
}

// Sample the exact render triangle. The bounded gridCorner cache below already
// avoids repeated analytic/noise evaluations; an ad-hoc position cache is both
// unnecessary and unsafe (rounded keys made the first reader own the surface).
export function getTerrainHeight(x: number, z: number): number {
  return getTerrainHeightUncached(x, z);
}

/** The pure ANALYTIC height field: the function the render grid is built from.
 *  Everything else — physics, collision, placement — reads the TRIANGLE-
 *  INTERPOLATED form below (getTerrainHeightUncached), which samples this only
 *  at render-grid corners, so the simulated surface IS the rendered surface
 *  even across discontinuities like the kicker lip (#403 review: the analytic
 *  lip drop diverged from the 2-unit mesh interpolation by up to ~3 units).
 *  Exported for the parity tests. */
export function analyticTerrainHeight(x: number, z: number): number {
  if (practiceMeadow) return meadowHeight(z);
  const distance = Math.sqrt(x * x + z * z);

  // THE height formula (#401): the mesh builder rasterizes this per vertex,
  // and the interpolated sampler below reads the same grid — one source of
  // truth for the mountain, rendered, simulated, and placed against.
  // Base mountain shape
  let y = 40 * Math.exp(-distance / 40);

  // Add noise for natural backcountry terrain
  y += 1.5 * Math.sin(x * 0.05) * Math.cos(z * 0.05) * (1 - Math.exp(-distance / 60));

  // Add additional terrain features and ridges (aperiodic — see terrainRidgeField).
  // Damped toward the peak (like the low-freq term + mesh perlin) so the summit stays
  // smooth and the relief grows down the slope where it reads as backcountry terrain.
  y += terrainRidgeField(x, z) * 0.8 * (1 - Math.exp(-distance / 60));

  // Ensure downhill gradient in extended sections - create a consistent downhill slope
  // This factor increases the further (more negative) z gets, creating a gradual slope
  // Use a stronger gradient (0.12) to ensure consistent downhill even with terrain noise
  if (z < -30) {
    y += (z + 30) * 0.12; // This creates a consistent downhill gradient
  }

  // Bank the winding corridor (Black). Gated so straight tiers (no corridor) take the
  // literal original path — the byte-identical guardrail. Added as the LAST term, the
  // same way + same formula as the mesh builder, so the two stay in lockstep.
  if (activeCorridor) {
    y += corridorWallHeight(x, z);
  }

  // Sculpted kickers (JP-6). Same guardrail: tiers without `features` never set
  // kickers and take the literal original path; the mesh adds the same formula.
  if (activeKickers) {
    y += kickerRampHeight(x, z);
  }

  return y;
}

// --- Render-grid sampling (#403 review): physics samples the rendered triangles.
// The terrain mesh matches a PlaneGeometry(300, 400, 150, 200) rotated -90° about X:
// vertices at x = -150 + 2i (i in 0..150) and z = -200 + 2j (j in 0..200), each
// 2x2 cell split into the triangles (a,b,d) and (b,c,d) with a=(i,j), b=(i,j+1),
// c=(i+1,j+1), d=(i+1,j) — i.e. the diagonal from (x0, z0+2) to (x0+2, z0).
// getTerrainHeightUncached evaluates the SAME piecewise-linear surface the GPU
// rasterizes, so rendered and simulated heights agree everywhere — including
// off-vertex points across the kicker-lip discontinuity, where the analytic
// formula and the interpolated mesh used to diverge by up to ~3 units.
export const GRID_X0 = -150, GRID_Z0 = -200, GRID_STEP = 2;
export const GRID_NX = 151, GRID_NZ = 201; // vertices per axis
// Lazy corner cache for analytic evaluations at grid vertices (NaN = unfilled).
// Cleared whenever the surface recipe changes (resetHeightMap: corridor/kickers).
let gridCorner = new Float64Array(GRID_NX * GRID_NZ).fill(NaN);

function cornerHeight(i: number, j: number): number {
  const idx = i + j * GRID_NX;
  let h = gridCorner[idx]!;
  if (Number.isNaN(h)) {
    h = analyticTerrainHeight(GRID_X0 + i * GRID_STEP, GRID_Z0 + j * GRID_STEP);
    gridCorner[idx] = h;
  }
  return h;
}

/** Reset the lazy render-grid corner cache (called with the heightMap reset). */
function resetGridCorners(): void {
  gridCorner = new Float64Array(GRID_NX * GRID_NZ).fill(NaN);
  lowerCorner = null;
  lowerCornerPlan = null;
}

// --- The long descent's added sheet (preview only; see src/descent.ts) -------
// A second grid that hangs from the canonical sheet's bottom edge. Its first row
// IS the canonical bottom row, so the two sheets share their edge vertices. The
// mesh builder (mountains/descent-ground.ts) reads lowerSheetCorner for every
// vertex and uses the same cell split as lowerTerrainHeight below, so the added
// ground also has one height field for the mesh and for gameplay.
let lowerCorner: Float64Array | null = null;
let lowerCornerPlan: DescentPlan | null = null;

/** Height of the added sheet's vertex in column `i`, row `r` (row 0 on the seam). */
export function lowerSheetCorner(plan: DescentPlan, i: number, r: number): number {
  const { x0, zTop, step, nx, nz } = plan.sheet;
  if (lowerCorner === null || lowerCornerPlan !== plan) {
    lowerCorner = new Float64Array(nx * nz).fill(NaN);
    lowerCornerPlan = plan;
  }
  const idx = i + r * nx;
  let h = lowerCorner[idx]!;
  if (Number.isNaN(h)) {
    const x = x0 + i * step, z = zTop - r * step;
    h = lowerGroundHeight(plan, x, z, analyticTerrainHeight(x, z));
    lowerCorner[idx] = h;
  }
  return h;
}

/** The surface below the canonical sheet while a descent is active: the added
 *  sheet's triangles, or the lake ice or valley floor where the sheet is buried. */
function lowerTerrainHeight(plan: DescentPlan, x: number, z: number): number {
  const { x0, zTop, step, nx, nz } = plan.sheet;
  const fx = (x - x0) / step;
  const fr = (zTop - z) / step;
  if (fx <= 0 || fx >= nx - 1 || fr >= nz - 1) {
    // Off the added sheet nothing of it is rasterized. Keep the field continuous.
    return descentSurfaceHeight(plan, lowerGroundHeight(plan, x, z, analyticTerrainHeight(x, z)), x, z);
  }
  const i = Math.min(nx - 2, Math.floor(fx));
  const r = Math.min(nz - 2, Math.max(0, Math.floor(fr)));
  const u = fx - i;
  const v = fr - r;
  const ha = lowerSheetCorner(plan, i, r);          // (x0,     row)
  const hb = lowerSheetCorner(plan, i, r + 1);      // (x0,     row + 1)
  const hc = lowerSheetCorner(plan, i + 1, r + 1);  // (x0 + 2, row + 1)
  const hd = lowerSheetCorner(plan, i + 1, r);      // (x0 + 2, row)
  // Triangles (a,d,b) and (b,d,c): the split descent-ground.ts indexes.
  const sheet = u + v <= 1
    ? ha + u * (hd - ha) + v * (hb - ha)
    : hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
  return descentSurfaceHeight(plan, sheet, x, z);
}

/** Retained pure-sampling API for render-only callers. Like getTerrainHeight,
 *  never touches the diagnostic heightMap; only fixed grid corners are cached. */
export function getTerrainHeightUncached(x: number, z: number): number {
  // Off the rendered grid (nothing is rasterized there; gameplay is bounded at
  // |x| <= 120 and z in [-195, ...]) fall back to the analytic field.
  if (x <= GRID_X0 || x >= GRID_X0 + (GRID_NX - 1) * GRID_STEP ||
      z <= GRID_Z0 || z >= GRID_Z0 + (GRID_NZ - 1) * GRID_STEP) {
    // A long-descent preview continues the ground below the canonical sheet.
    const descent = getActiveDescent();
    if (descent !== null && z <= GRID_Z0) return lowerTerrainHeight(descent, x, z);
    return analyticTerrainHeight(x, z);
  }
  const fx = (x - GRID_X0) / GRID_STEP;
  const fz = (z - GRID_Z0) / GRID_STEP;
  const i = Math.min(GRID_NX - 2, Math.floor(fx));
  const j = Math.min(GRID_NZ - 2, Math.floor(fz));
  const u = fx - i;
  const v = fz - j;
  const ha = cornerHeight(i, j);        // (x0,     z0)
  const hb = cornerHeight(i, j + 1);    // (x0,     z0 + 2)
  const hc = cornerHeight(i + 1, j + 1);// (x0 + 2, z0 + 2)
  const hd = cornerHeight(i + 1, j);    // (x0 + 2, z0)
  // Triangle (a,b,d) below the b->d diagonal (u + v <= 1), (b,c,d) above — the
  // exact PlaneGeometry split. Linear (barycentric) interpolation per triangle.
  if (u + v <= 1) {
    return ha + u * (hd - ha) + v * (hb - ha);
  }
  return hc + (1 - u) * (hb - hc) + (1 - v) * (hd - hc);
}

// Calculate terrain gradient for physics and tree placement
export function getTerrainGradient(x: number, z: number): TerrainVec2 {
  const eps = 0.1;
  const h = getTerrainHeight(x, z);
  const hX = getTerrainHeight(x + eps, z);
  const hZ = getTerrainHeight(x, z + eps);
  return { x: (hX - h) / eps, z: (hZ - h) / eps };
}

/** Cache-neutral twin of getTerrainGradient (same eps/differencing) for render-only
 *  consumers — see getTerrainHeightUncached for why. */
export function getTerrainGradientUncached(x: number, z: number): TerrainVec2 {
  const eps = 0.1;
  const h = getTerrainHeightUncached(x, z);
  const hX = getTerrainHeightUncached(x + eps, z);
  const hZ = getTerrainHeightUncached(x, z + eps);
  return { x: (hX - h) / eps, z: (hZ - h) / eps };
}

// Compute Downhill Direction (Approximate Gradient)
export function getDownhillDirection(x: number, z: number): TerrainVec2 {
  const eps = 0.1;
  const h = getTerrainHeight(x, z);
  const hX = getTerrainHeight(x + eps, z);
  const hZ = getTerrainHeight(x, z + eps);
  const gradient = { x: (hX - h) / eps, z: (hZ - h) / eps };
  // Downhill is opposite to the gradient
  const dir = { x: -gradient.x, z: -gradient.z };
  const len = Math.sqrt(dir.x * dir.x + dir.z * dir.z);
  return len ? { x: dir.x / len, z: dir.z / len } : { x: 0, z: 1 };
}

// Debug utility to verify the height map is working
export function debugHeightMap(x: number, z: number): number {
  const key = `${Math.round(x*10)},${Math.round(z*10)}`;
  console.log(`Height Map Debug at (${x}, ${z}):`);
  console.log(`- Height Map Entry: ${heightMap[key]}`);
  console.log(`- Calculated Height: ${getTerrainHeight(x, z)}`);
  return getTerrainHeight(x, z);
}
