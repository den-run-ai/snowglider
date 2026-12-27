// Position-only equivalent of THREE.DodecahedronGeometry at detail 0 and 1.
// The face order and subdivision follow Three r184 (MIT, THIRD_PARTY_NOTICES.md).
// Jitter follows the vertex order. Even a different triangulation
// of the same solid would move collision summits and change ranked courses.
import * as THREE from 'three';

function unitDirections(subdivide: boolean): Float64Array {
  const t = (1 + Math.sqrt(5)) / 2, r = 1 / t;
  const vertices = [
    [-1, -1, -1], [-1, -1, 1], [-1, 1, -1], [-1, 1, 1],
    [1, -1, -1], [1, -1, 1], [1, 1, -1], [1, 1, 1],
    [0, -r, -t], [0, -r, t], [0, r, -t], [0, r, t],
    [-r, -t, 0], [-r, t, 0], [r, -t, 0], [r, t, 0],
    [-t, 0, -r], [t, 0, -r], [-t, 0, r], [t, 0, r],
  ].map(p => new THREE.Vector3().fromArray(p));
  // Triangulate each pentagon as a fan about the first corner.
  const faces = [
    [3, 11, 7, 15, 13], [7, 19, 17, 6, 15], [17, 4, 8, 10, 6], [8, 0, 16, 2, 10],
    [0, 12, 1, 18, 16], [6, 10, 2, 13, 15], [2, 16, 18, 3, 13], [18, 1, 9, 11, 3],
    [4, 14, 12, 0, 8], [11, 9, 5, 19, 7], [19, 5, 14, 4, 17], [1, 12, 14, 5, 9],
  ];
  const directions: number[] = [];
  const unit = new THREE.Vector3();
  for (const face of faces) {
    const a = vertices[face[0]!]!;
    for (let i = 1; i < face.length - 1; i++) {
      const b = vertices[face[i]!]!, c = vertices[face[i + 1]!]!;
      // Preserve PolyhedronGeometry's evaluation order. Even an endpoint
      // lerp can differ from the original endpoint by one double-precision bit.
      const endB = a.clone().lerp(b, 1), endC = a.clone().lerp(c, 1);
      let points: THREE.Vector3[];
      if (subdivide) {
        const ab = a.clone().lerp(b, 0.5);
        const ac = a.clone().lerp(c, 0.5);
        const bc = ac.clone().lerp(b.clone().lerp(c, 0.5), 1);
        points = [ab, ac, a, ab, bc, ac, endB, bc, ab, bc, endC, ac];
      } else {
        points = [endB, endC, a];
      }
      for (const point of points) {
        unit.copy(point).normalize();
        directions.push(unit.x, unit.y, unit.z);
      }
    }
  }
  return Float64Array.from(directions);
}

// Generate once, without geometry UUID draws. Scaling happens before the only
// Float32 rounding, exactly as it does in Three. No temporary UVs or normals.
const cliffDirections = unitDirections(false);
const boulderDirections = unitDirections(true);

/** Create the unique, writable collision template used before sculptRock. */
export function createCollisionGeometry(size: number, cliff: boolean): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const template = cliff ? cliffDirections : boulderDirections;
  const data = new Float32Array(template.length);
  for (let i = 0; i < data.length; i++) data[i] = template[i]! * size;
  geometry.setAttribute('position', new THREE.BufferAttribute(data, 3));
  return geometry;
}
