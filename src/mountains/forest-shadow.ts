import * as THREE from 'three';

// Orthographic sun shadows can reach into view from off screen. Bound the
// receivers from below, including moving boulders (their cached batch bounds
// are stale after launch). These meshes have rigid, undisplaced positions.
// Include every visible receiver, irrespective of the main frustum or layers.
const instance = new THREE.Matrix4();
function lowerY(box: THREE.Box3, transform: THREE.Matrix4): number {
  const e = transform.elements;
  const { min, max } = box;
  return e[13] + e[1] * (e[1] < 0 ? max.x : min.x)
    + e[5] * (e[5] < 0 ? max.y : min.y) + e[9] * (e[9] < 0 ? max.z : min.z);
}

function receiverFloor(node: THREE.Object3D, floor: number): number {
  if (!node.visible) return floor;
  if (node.receiveShadow) {
    if (!(node instanceof THREE.Mesh) || 'isSkinnedMesh' in node ||
        'isBatchedMesh' in node || node.morphTargetInfluences ||
        !(node.material instanceof THREE.MeshStandardMaterial) || node.material.displacementMap) {
      return -Infinity;
    }
    const geometry = node.geometry as THREE.BufferGeometry;
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    const box = geometry.boundingBox!;
    if (node instanceof THREE.InstancedMesh) {
      for (let i = 0; i < node.count; i++) {
        node.getMatrixAt(i, instance);
        floor = Math.min(floor, lowerY(box, instance.premultiply(node.matrixWorld)));
      }
    } else floor = Math.min(floor, lowerY(box, node.matrixWorld));
  }
  for (let i = 0; i < node.children.length; i++) floor = receiverFloor(node.children[i]!, floor);
  return floor;
}

const identity = new THREE.Matrix4();
const sunlight = new THREE.Vector3();
const clip = new THREE.Matrix4();
const receivers = new WeakMap<THREE.Scene, {
  sun: THREE.DirectionalLight;
  volume: THREE.Frustum;
  counters?: THREE.WebGLRenderer['info']['render'];
  frame: number;
  enabled: boolean;
}>();

/** Only the game scene's own PCF sun opts in. Standalone forests, including
 * the wind probe, still populate the entire light volume. */
export function trackForestReceivers(scene: THREE.Scene, sun: THREE.DirectionalLight): void {
  receivers.set(scene, { sun, volume: new THREE.Frustum(), frame: -1, enabled: false });
}

/** A necessary condition for a tree to shadow a pixel. For a camera plane
 * n·r + d >= 0 and sun direction L, a caster c = r + tL (t >= 0) remains
 * inside if n·L >= 0. Otherwise add (-n·L/L.y) times the floor inequality
 * r.y - floor >= 0. This makes the plane parallel to the shadow ray, so the
 * entire ray stays inside. Enlarge each plane by the filter/bias footprint. */
export function forestCasterVolume(
  mesh: THREE.Mesh, renderer: THREE.WebGLRenderer, camera: THREE.Camera, lightCamera: THREE.Camera
): THREE.Frustum | null {
  const scene = mesh.parent;
  if (!(scene instanceof THREE.Scene) || !mesh.matrixWorld.equals(identity)) return null;
  const state = receivers.get(scene as THREE.Scene);
  if (!state || state.sun.shadow.camera !== lightCamera) return null;
  // r184 advances render.frame before its shadow pass, even when rendering
  // another camera or a share-card capture within the same animation tick.
  const counters = renderer.info.render;
  if (state.counters === counters && state.frame === counters.frame) return state.enabled ? state.volume : null;
  state.counters = counters;
  state.frame = counters.frame;
  state.enabled = false;
  const shadow = state.sun.shadow;
  if (renderer.shadowMap.type !== THREE.PCFShadowMap || !renderer.shadowMap.autoUpdate ||
      !shadow.autoUpdate || 'isArrayCamera' in camera || lightCamera.reversedDepth) return null;
  const floor = receiverFloor(scene, Infinity);
  sunlight.setFromMatrixColumn(lightCamera.matrixWorld, 2).normalize();
  if (!Number.isFinite(floor) || !(sunlight.y > 0.001)) return null;
  // One PCF sample disk plus conservative bilinear texel support. Allow
  // normal/depth bias and a small world-space margin for projection rounding.
  const p = lightCamera.projectionMatrix.elements;
  const texel = Math.max(2 / Math.abs(p[0] * shadow.mapSize.x), 2 / Math.abs(p[5] * shadow.mapSize.y));
  const margin = 0.05 + (Math.abs(shadow.radius) + 2) * texel
    + Math.abs(shadow.normalBias) + Math.abs(2 * shadow.bias / p[10]);
  if (!Number.isFinite(margin)) return null;
  clip.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  state.volume.setFromProjectionMatrix(clip, camera.coordinateSystem, camera.reversedDepth);
  for (const plane of state.volume.planes) {
    const lift = Math.max(0, -plane.normal.dot(sunlight) / sunlight.y);
    plane.normal.y += lift;
    plane.constant -= lift * floor;
    plane.constant += margin * plane.normal.length();
  }
  state.enabled = true;
  return state.volume;
}
