import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { skipPrivateThreeUUIDs, withPrivateThreeRandom } from '../scenery/scenery-rng.js';

// Smaller than forest cells: rocks are dense, low and opaque, so fewer draws
// outweigh a little extra off-screen geometry without one mountain-wide batch.
export const ROCK_CHUNK_SIZE = 40;

function isStaticRock(child: THREE.Object3D): child is THREE.Mesh<THREE.BufferGeometry, THREE.Material> {
  return child instanceof THREE.Mesh && child.userData.isRock === true &&
    child.geometry instanceof THREE.BufferGeometry && child.material instanceof THREE.Material;
}

// The fast path transforms packed vec3 views of the merged arrays. Leave any
// future tangents, morphs or incompatible vertex layouts on their own meshes.
function supportsBatchTransform(geometry: THREE.BufferGeometry): boolean {
  const { position, normal, tangent } = geometry.attributes;
  return !tangent && Object.keys(geometry.morphAttributes).length === 0 &&
    position instanceof THREE.BufferAttribute && position.itemSize === 3 &&
    normal instanceof THREE.BufferAttribute && normal.itemSize === 3 &&
    position.array instanceof Float32Array && normal.array instanceof Float32Array &&
    !position.normalized && !normal.normalized && position.count === normal.count;
}

/** Merge already-placed static rocks, after collision tops and contact-shadow
 * positions have been recorded. Original shapes, vertex colours, UVs, material
 * identities and shadows are retained. Nothing reads the gameplay RNG.
 * `only` limits the merge to the rocks it accepts (a later, separate group of
 * rocks can then be batched without touching the batches already built). */
export function batchStaticRocks(scene: THREE.Scene, only?: (rock: THREE.Object3D) => boolean): void {
  withPrivateThreeRandom(() => {
    const cells = new Map<string, THREE.Mesh<THREE.BufferGeometry, THREE.Material>[]>();
    for (const child of scene.children) {
      if (!isStaticRock(child) || (only && !only(child))) continue;
      const key = `${Math.floor(child.position.x / ROCK_CHUNK_SIZE)},${Math.floor(child.position.z / ROCK_CHUNK_SIZE)},${child.material.uuid}`;
      const group = cells.get(key);
      if (group) group.push(child);
      else cells.set(key, [child]);
    }
    for (const [cell, rocks] of cells) {
      if (rocks.length < 2 || !rocks.every(rock => supportsBatchTransform(rock.geometry))) continue;
      const first = rocks[0]!;
      // Bake in cell-relative space to preserve float precision on a long run.
      const origin = new THREE.Vector3(
        (Math.floor(first.position.x / ROCK_CHUNK_SIZE) + 0.5) * ROCK_CHUNK_SIZE,
        first.position.y,
        (Math.floor(first.position.z / ROCK_CHUNK_SIZE) + 0.5) * ROCK_CHUNK_SIZE
      );
      // Merge before transforming. A view of each rock's output range can
      // be transformed in place without cloning the full source geometry.
      // Each removed BufferGeometry clone consumed one UUID (four draws).
      // This private stream also drives crash debris. Keep fragment poses
      // stable without allocating the temporary geometries or UUID strings.
      skipPrivateThreeUUIDs(rocks.length);
      const geometry = mergeGeometries(rocks.map(rock => rock.geometry), false);
      if (!geometry) continue;
      const matrix = new THREE.Matrix4();
      const normalMatrix = new THREE.Matrix3();
      const pos = geometry.getAttribute('position').array as Float32Array;
      const norm = geometry.getAttribute('normal').array as Float32Array;
      let offset = 0;
      for (const rock of rocks) {
        rock.updateMatrix();
        matrix.copy(rock.matrix);
        matrix.elements[12] -= origin.x;
        matrix.elements[13] -= origin.y;
        matrix.elements[14] -= origin.z;
        const end = offset + 3 * rock.geometry.getAttribute('position').count;
        new THREE.BufferAttribute(pos.subarray(offset, end), 3).applyMatrix4(matrix);
        new THREE.BufferAttribute(norm.subarray(offset, end), 3)
          .applyNormalMatrix(normalMatrix.getNormalMatrix(matrix));
        offset = end;
      }
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      const batch = new THREE.Mesh(geometry, first.material);
      batch.position.copy(origin);
      batch.name = 'rockBatch';
      batch.castShadow = first.castShadow;
      batch.receiveShadow = first.receiveShadow;
      batch.userData.isRock = true;
      batch.userData.rockCount = rocks.length;
      batch.userData.rockChunk = cell;
      for (const rock of rocks) {
        scene.remove(rock);
        // Each original rock geometry is unique and no longer rendered; materials
        // and their textures are pooled and remain owned by resetRockCaches.
        rock.geometry.dispose();
      }
      scene.add(batch);
    }
  });
}
