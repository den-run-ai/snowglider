import * as THREE from 'three';

/** Row-major triangles for the two terrain sheets. Keep the diagonal used
 * by terrain.ts and face up even though the sheets run in opposite directions. */
export function terrainIndices(cols: number, rows: number, direction: 'uphill' | 'downhill'): THREE.BufferAttribute {
  // WebGL2 reserves 0xffff for primitive restart. Match Three's setIndex cutoff.
  const Index = cols * rows > 0xffff ? Uint32Array : Uint16Array;
  const indices = new Index((cols - 1) * (rows - 1) * 6);
  let cursor = 0;
  for (let r = 0; r + 1 < rows; r++) {
    for (let c = 0; c + 1 < cols; c++) {
      const a = r * cols + c, b = a + cols, d = a + 1, opposite = b + 1;
      indices[cursor++] = a;
      indices[cursor++] = direction === 'uphill' ? b : d;
      indices[cursor++] = direction === 'uphill' ? d : b;
      indices[cursor++] = b;
      indices[cursor++] = direction === 'uphill' ? opposite : d;
      indices[cursor++] = direction === 'uphill' ? d : opposite;
    }
  }
  return new THREE.BufferAttribute(indices, 1);
}
