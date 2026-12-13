// A corner can have several UVs (one per projection plane). Its lighting and
// colour should still meet across those seams. Group by the original vertex,
// never by distance: two close points on different ledges must stay separate.
import * as THREE from 'three';

/** Bake once, before batching. Inputs are non-indexed triangles with face
 * normals and face colours. Corner angles weight the surface independently
 * of which diagonal split a quad. Taper across folds to keep broken ledges. */
export function smoothRockCorners(
  geometry: THREE.BufferGeometry, corners: readonly THREE.Vector3[], cliff: boolean
): void {
  const incident = new Map<THREE.Vector3, number[]>();
  const angles = new Float32Array(corners.length);
  const ab = new THREE.Vector3(), ac = new THREE.Vector3();
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i]!;
    const indices = incident.get(a);
    if (indices) indices.push(i);
    else incident.set(a, [i]);
    const first = i - i % 3;
    ab.subVectors(corners[first + (i + 1) % 3]!, a);
    ac.subVectors(corners[first + (i + 2) % 3]!, a);
    angles[i] = ab.angleTo(ac);
  }

  const normal = geometry.getAttribute('normal');
  const color = geometry.getAttribute('color');
  const n = normal.array.slice(), c = color.array.slice();
  const direction = new THREE.Vector3();
  // Worn boulders can turn through a larger angle than a cliff lip.
  const stop = cliff ? -0.13 : -0.34, blend = cliff ? 0.6 : 0.46;
  for (const group of incident.values()) {
    for (const i of group) {
      const a = i * 3;
      let nx = 0, ny = 0, nz = 0, r = 0, g = 0, b = 0, sum = 0;
      for (const j of group) {
        const v = j * 3;
        const dot = n[a]! * n[v]! + n[a + 1]! * n[v + 1]! + n[a + 2]! * n[v + 2]!;
        const w = angles[j]! * THREE.MathUtils.smoothstep(dot, stop, blend);
        nx += w * n[v]!;
        ny += w * n[v + 1]!;
        nz += w * n[v + 2]!;
        r += w * c[v]!;
        g += w * c[v + 1]!;
        b += w * c[v + 2]!;
        sum += w;
      }
      if (!sum) continue;
      direction.set(nx, ny, nz).normalize();
      normal.setXYZ(i, direction.x, direction.y, direction.z);
      color.setXYZ(i, r / sum, g / sum, b / sum);
    }
  }
}
