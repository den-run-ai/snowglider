import * as THREE from 'three';
import { forestIndexCount, type ForestDetail } from './forest-detail.js';
import { forestCasterVolume } from './forest-shadow.js';

// All forest chunks in a pass normally have identical world transforms.
// Share one set of planes across them without retaining any cameras/meshes.
// Compare the actual matrices: the same camera can change view, FOV or
// shadow offset even between two renders in the same animation frame.
const identity = new THREE.Matrix4();
const projection = new THREE.Matrix4();
const view = new THREE.Matrix4();
const world = new THREE.Matrix4();
const clip = new THREE.Matrix4();
const frustum = new THREE.Frustum();
let coordinates: THREE.CoordinateSystem | undefined;
let reversedDepth = false;

function localFrustum(mesh: THREE.Mesh, camera: THREE.Camera): THREE.Frustum {
  if (coordinates !== camera.coordinateSystem || reversedDepth !== camera.reversedDepth ||
      !projection.equals(camera.projectionMatrix) || !view.equals(camera.matrixWorldInverse) ||
      !world.equals(mesh.matrixWorld)) {
    projection.copy(camera.projectionMatrix);
    view.copy(camera.matrixWorldInverse);
    world.copy(mesh.matrixWorld);
    coordinates = camera.coordinateSystem;
    reversedDepth = camera.reversedDepth;
    clip.multiplyMatrices(projection, view).multiply(world);
    frustum.setFromProjectionMatrix(clip, coordinates, reversedDepth);
  }
  return frustum;
}

/** The two static indexed sheets store every row contiguously. Submit one
 * conservative interval per view. Restore the caller's range for off-camera
 * raycasts. The sheets receive shadows but do not cast them. */
export function limitTerrainRows(mesh: THREE.Mesh, columns: number): void {
  const geometry = mesh.geometry;
  const position = geometry.getAttribute('position');
  const rows = position.count / columns - 1;
  const stride = (columns - 1) * 6;
  if (!Number.isInteger(rows) || geometry.index?.count !== rows * stride) return;
  const bands: THREE.Box3[] = [];
  const step = 4;
  for (let first = 0; first < rows; first += step) {
    const end = Math.min(rows, first + step);
    // Four cell rows use FIVE vertex rows. Include the last shared edge.
    const points = position.array.subarray(first * columns * 3, (end + 1) * columns * 3);
    bands.push(new THREE.Box3().setFromArray(points).expandByScalar(0.01));
  }
  let start = 0, count = 0;
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    // Draw limits may change between passes. A shifted triangle boundary
    // would change the topology, so leave that unusual range untouched.
    start = geometry.drawRange.start;
    count = geometry.drawRange.count;
    if (!mesh.frustumCulled || start % 3 !== 0) return;
    const planes = localFrustum(mesh, camera);
    let first = 0, end = bands.length;
    while (first < end && !planes.intersectsBox(bands[first]!)) first++;
    while (end > first && !planes.intersectsBox(bands[end - 1]!)) end--;
    const lo = Math.min(rows, first * step);
    const hi = Math.min(rows, end * step);
    const from = Math.max(start, lo * stride);
    const to = Math.min(start + count, hi * stride);
    geometry.setDrawRange(from, Math.max(0, to - from));
  };
  mesh.onAfterRender = () => geometry.setDrawRange(start, count);
}

/** Trim an invisible suffix of a static EZ branch or needle instance buffer.
 * Keep order, colors and snow bindings intact. Recheck independently with
 * the light camera in the shadow pass, even for off-screen casters. */
export function trimTreeDraw(mesh: THREE.InstancedMesh, padding: number, detail?: ForestDetail): void {
  const geometry = mesh.geometry;
  if (!geometry.boundingBox) geometry.computeBoundingBox();
  const bounds: THREE.Box3[] = [];
  const matrix = new THREE.Matrix4();
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    const box = geometry.boundingBox!.clone().applyMatrix4(matrix);
    bounds.push(box.expandByScalar(padding));
  }
  let count = 0, indexCount = 0;
  const eye = new THREE.Vector3();
  function trim(camera: THREE.Camera, viewer: THREE.Camera, shadow: boolean, receivers: THREE.Frustum | null): void {
    // A caller can isolate a prefix of the chunk after construction.
    // Respect that prefix in both passes, even when culling is disabled.
    count = mesh.count;
    indexCount = geometry.drawRange.count;
    if (!mesh.frustumCulled || count > bounds.length) return;
    const planes = localFrustum(mesh, camera);
    let end = count;
    while (end > 0) {
      const box = bounds[end - 1]!;
      if (planes.intersectsBox(box) && (!receivers || receivers.intersectsBox(box))) break;
      end--;
    }
    mesh.count = end;
    if (!detail || !end || geometry.drawRange.start !== 0 || indexCount < detail.index.count ||
        !(viewer instanceof THREE.PerspectiveCamera) || !mesh.matrixWorld.equals(identity)) return;
    // Use the nearest padded tree in the entire batch, even if just outside
    // the view. A turn must not switch the detail of the remaining trees.
    // Both passes use the player's eye, never the moving light's position.
    eye.setFromMatrixPosition(viewer.matrixWorld);
    let nearest = Infinity;
    for (let i = 0; i < count; i++) nearest = Math.min(nearest, bounds[i]!.distanceToPoint(eye));
    geometry.drawRange.count = forestIndexCount(detail, nearest, shadow);
  }
  function restore(): void {
    mesh.count = count;
    geometry.drawRange.count = indexCount;
  }
  mesh.onBeforeRender = (_renderer, _scene, camera) => trim(camera, camera, false, null);
  mesh.onBeforeShadow = (renderer, _scene, camera, sun) =>
    trim(sun, camera, true, forestCasterVolume(mesh, renderer, camera, sun));
  mesh.onAfterRender = mesh.onAfterShadow = restore;
}
