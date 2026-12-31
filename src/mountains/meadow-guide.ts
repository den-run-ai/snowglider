import * as THREE from 'three';
import { CANONICAL_START_Z, CANONICAL_FINISH_Z } from '../descent.js';
import { meadowHeight, meadowLine } from '../practice-meadow.js';

/** Paint paired teal dashes on the snow. No poles, targets or colliders. */
export function addMeadowGuide(scene: THREE.Scene): void {
  const vertices: number[] = [];
  for (let z = CANONICAL_START_Z - 2; z > CANONICAL_FINISH_Z + 2; z -= 3) {
    for (const side of [-1, 1]) {
      const start = meadowLine(z) + side * 1.65;
      const end = meadowLine(z - 1.7) + side * 1.65;
      const y0 = meadowHeight(z) + 0.025;
      const y1 = meadowHeight(z - 1.7) + 0.025;
      const a = [start - 0.17, y0, z], b = [start + 0.17, y0, z];
      const c = [end - 0.17, y1, z - 1.7], d = [end + 0.17, y1, z - 1.7];
      vertices.push(...a, ...b, ...c, ...b, ...d, ...c);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
  const guide = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ color: 0x128f98 }));
  guide.name = 'meadow-guide';
  scene.add(guide);
}
