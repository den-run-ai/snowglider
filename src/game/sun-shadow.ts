// Player-following sun shadow (issue #18).
//
// THE BUG THIS CLOSES. Everything in the scene sets `castShadow` (the snowman's
// body/hat/arms/skis/scarf, trees, rocks, avalanche boulders, course gates) and the
// terrain has `receiveShadow = true`, but nothing ever configured the directional
// (sun) light's shadow-camera frustum. Three.js's default DirectionalLight shadow box
// is a ±5-unit orthographic volume centred on the world origin. The snowman SPAWNS at
// z = -15 — already outside that box — and then skis far downhill, so for essentially
// the entire run the snowman sat outside the shadow camera and cast NO contact shadow,
// while the 2048² shadow map was spent on a patch of slope nobody skis through. On an
// all-white slope a grounding shadow is the single strongest "this object is on the
// snow" cue, so its absence read as the snowman floating.
//
// The scene and loop own the light and its tracking history:
//  - configureSunShadow(): widen the frustum to cover the slope around the player, set
//    soft shadows + depth bias once at setup.
//  - aimSunLight(): each render frame, move the light AND its target so the frustum
//    follows the player while the sun *direction* (and thus the shadow direction) is
//    preserved. The sun-cycle (sky.ts) keeps driving the direction; this only offsets
//    the whole light→target pair to sit over the player.
//  - createShadowTracker(): stabilize sampling as that pair moves down the slope.
//
// Pure-rendering change: it never touches pos/velocity or the physics height field, so
// the no-input physics invariant is unaffected. The shadow map already re-rendered every
// frame (the sun cycle moves the light continuously), so following the player adds no new
// per-frame shadow cost beyond the same single shadow-map pass.

import * as THREE from 'three';

// Half-extent (world units) of the sun's orthographic shadow frustum, centred on the
// player each frame by aimSunLight(). ±60 covers the visible slope around the snowman;
// tighter would sharpen the shadow but risk clipping nearby obstacle shadows.
export const SHADOW_HALF_EXTENT = 60;
// Near/far bracket the light→player distance (the captured midday sun sits ~122 units
// out, see sky.ts) plus the terrain relief inside the frustum, with margin.
export const SHADOW_NEAR = 10;
export const SHADOW_FAR = 400;
export const SHADOW_MAP_SIZE = 2048;
// Depth biases that kill shadow acne / peter-panning on the low-relief snow surface.
export const SHADOW_BIAS = -0.0004;
export const SHADOW_NORMAL_BIAS = 0.02;
// Cap for the elevation-aware normal-bias compensation below (NS2): never scale the
// tuned bias past 3x, so a very low sun can't push shadows visibly off their casters.
export const SHADOW_NORMAL_BIAS_MAX_FACTOR = 3;

/**
 * Configure the directional (sun) light's shadow camera once at setup: widen the
 * default ±5 frustum to {@link SHADOW_HALF_EXTENT} around the player, set the map size,
 * enable soft (PCF) shadows on the renderer, and bias away acne. Pure config — it does
 * NOT add anything to the scene; the caller adds `light.target` to the scene and
 * {@link aimSunLight} repositions the frustum each frame.
 */
export function configureSunShadow(
  light: THREE.DirectionalLight,
  renderer: Pick<THREE.WebGLRenderer, 'shadowMap'>
): void {
  // r184 removed the distinct PCFSoft implementation; select its supported PCF
  // replacement directly instead of relying on a runtime warning and fallback.
  renderer.shadowMap.type = THREE.PCFShadowMap;
  light.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
  const cam = light.shadow.camera;
  cam.left = -SHADOW_HALF_EXTENT;
  cam.right = SHADOW_HALF_EXTENT;
  cam.top = SHADOW_HALF_EXTENT;
  cam.bottom = -SHADOW_HALF_EXTENT;
  cam.near = SHADOW_NEAR;
  cam.far = SHADOW_FAR;
  cam.clearViewOffset(); // Also rebuilds the projection on first setup or reconfiguration.
  light.shadow.bias = SHADOW_BIAS;
  light.shadow.normalBias = SHADOW_NORMAL_BIAS;
}

/**
 * Re-aim the sun light + its target so the shadow frustum follows the player while the
 * sun *direction* is preserved. Sets `light.position = player + sunDir * distance` and
 * `light.target.position = player`, so the light→target vector (which Three.js uses as
 * the shadow direction) stays exactly `sunDir * distance`.
 *
 * @param sunDir   unit sun direction (from `Sky.getSunDirection`)
 * @param distance how far along `sunDir` to place the light (from `Sky.getSunDistance`)
 * @param x,y,z    the interpolated render position to centre the frustum on
 *
 * Call each render frame AFTER the render pose is set and BEFORE `renderer.render`, using
 * the interpolated position so the shadow tracks the visible snowman, not the raw physics
 * position.
 */
export function aimSunLight(
  light: THREE.DirectionalLight,
  sunDir: THREE.Vector3,
  distance: number,
  x: number,
  y: number,
  z: number
): void {
  light.position.set(x + sunDir.x * distance, y + sunDir.y * distance, z + sunDir.z * distance);
  light.target.position.set(x, y, z);
  light.target.updateMatrixWorld();
}

/** Cancel sub-texel translation in the shadow projection only. A fixed world
 * origin would make a turning sun sweep the grid across distant parts of the
 * course. Instead, integrate motion in the light plane around the skier.
 * Keep the fractional remainder in the orthographic camera's view offset. */
export function createShadowTracker(light: THREE.DirectionalLight) {
  const { camera, mapSize } = light.shadow;
  const previous = new THREE.Vector3();
  const delta = new THREE.Vector3();
  const right = new THREE.Vector3(), up = new THREE.Vector3();
  const lastRight = new THREE.Vector3(), lastUp = new THREE.Vector3();
  let pitchX = 0, pitchY = 0;

  function reset(): void {
    pitchX = pitchY = 0;
    if (camera?.view?.enabled) camera.clearViewOffset();
  }

  function update(sunDir: THREE.Vector3): void {
    if (!camera?.isOrthographicCamera) return;
    right.crossVectors(camera.up, sunDir);
    if (right.lengthSq() < 1e-10) { reset(); return; }
    right.normalize();
    up.crossVectors(sunDir, right);
    const width = (camera.right - camera.left) / camera.zoom;
    const height = (camera.top - camera.bottom) / camera.zoom;
    const xStep = width / mapSize.x, yStep = height / mapSize.y;
    const target = light.target.position;
    delta.subVectors(target, previous);

    // Re-anchor on first frame, a new resolution or a jump outside the box.
    if (pitchX !== xStep || pitchY !== yStep || delta.lengthSq() > (Math.min(width, height) / 2) ** 2) {
      reset();
      pitchX = xStep;
      pitchY = yStep;
    } else if (delta.lengthSq() > 0) {
      // Average both frames' axes so the phase stays consistent across frame
      // rates during the sun cycle. View pixels count downwards along Y.
      const view = camera.view?.enabled ? camera.view : null;
      const x = (view?.offsetX ?? 0) - (delta.dot(right) + delta.dot(lastRight)) / (2 * xStep);
      const y = (view?.offsetY ?? 0) + (delta.dot(up) + delta.dot(lastUp)) / (2 * yStep);
      camera.setViewOffset(mapSize.x, mapSize.y, x - Math.round(x), y - Math.round(y), mapSize.x, mapSize.y);
    }
    previous.copy(target);
    lastRight.copy(right);
    lastUp.copy(up);
  }

  return { update, reset };
}

/**
 * Elevation-compensated shadow normal bias (NS2, completion-plan PR-V2).
 *
 * The ±{@link SHADOW_HALF_EXTENT} ortho frustum's ground footprint stretches by
 * ~1/sin(elevation) along the sun's ground-projected axis — ≈4.1x at the old 14°
 * guard, ≈7.2x at the 8° one — so effective shadow-texel density on the slope drops
 * exactly when shadows are longest, and the constant bias tuned at midday starts to
 * acne on the mogul field. Scaling the normal bias by sin(elevMidday)/sin(elev)
 * (clamped to [1, {@link SHADOW_NORMAL_BIAS_MAX_FACTOR}]) keeps the bias proportional
 * to the worst-case texel footprint growth.
 *
 * BE CLEAR ABOUT SCOPE: this is a STABILITY compensation (acne / peter-panning
 * mitigation) only — it does NOT restore shadow-texel density. If low-sun shadow
 * blockiness ever fails the visual gate, the density lever is fitting the ortho box
 * anisotropically along the sun's ground axis, not raising this bias or the map size.
 *
 * Pure: `sinElev` is the live unit sun direction's y (`Sky.getSunDirection().y`),
 * `sinElevMidday` the captured midday reference (`Sky.getMiddaySunElevationSin()`).
 * At midday the factor is exactly 1 ⇒ the tuned {@link SHADOW_NORMAL_BIAS}.
 */
export function shadowNormalBiasForElevation(sinElev: number, sinElevMidday: number): number {
  const ratio = sinElevMidday / Math.max(sinElev, 1e-4);
  return SHADOW_NORMAL_BIAS * THREE.MathUtils.clamp(ratio, 1, SHADOW_NORMAL_BIAS_MAX_FACTOR);
}

/**
 * Apply {@link shadowNormalBiasForElevation} to the live light. Called each render
 * frame next to {@link aimSunLight} (the sun elevation only changes when the cycle
 * moves it, but the write is a plain float store — cheaper than change detection).
 */
export function compensateShadowBiasForElevation(
  light: THREE.DirectionalLight,
  sinElev: number,
  sinElevMidday: number
): void {
  light.shadow.normalBias = shadowNormalBiasForElevation(sinElev, sinElevMidday);
}
