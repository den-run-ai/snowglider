import * as THREE from 'three';

/** One index buffer per family, shared by its spatial chunks. Draw shorter
 * prefixes in the distance. The first prefix always contains a complete trunk,
 * a root section of every bough, and one quad from every crossed needle pair. */
export interface ForestDetail {
  index: THREE.BufferAttribute;
  fixed: number;
  step: number;
}

/** Order the optional detail once when splitting a forest. Never mutate the
 * archetype, rebuild an instance buffer or allocate a second set of meshes.
 * Unknown topology or a custom draw range must keep the original geometry. */
export function progressiveForestIndex(source: THREE.InstancedMesh): ForestDetail | undefined {
  const geometry = source.geometry;
  const index = geometry.index;
  if (!index || geometry.groups.length || geometry.drawRange.start !== 0 ||
      geometry.drawRange.count < index.count) return;
  const part: unknown = source.userData.forestPart;
  if (part !== 'ezLeaves' && part !== 'ezBranches') return;
  const indices = index.array;
  const ordered = indices.slice();
  let fixed: number;
  let step: number;
  if (part === 'ezLeaves') {
    // Double billboards use two perpendicular quads, six indices apiece.
    // Alternate the retained face to avoid a preferred viewing direction.
    // Shed the smallest redundant cards first, preserving the outer silhouette.
    const position = geometry.getAttribute('position');
    if (index.count % 12 || position.count * 3 !== index.count * 2) return;
    fixed = index.count / 2;
    step = 6;
    const optional: Array<{ offset: number; area: number }> = [];
    for (let i = 0; i < index.count; i += 12) {
      const offset = i + ((i / 12) % 2) * 6;
      const other = i + (offset === i ? 6 : 0);
      ordered.set(indices.subarray(offset, offset + 6), i / 2);
      const a = indices[other]!, b = indices[other + 1]!;
      const dx = position.getX(a) - position.getX(b);
      const dy = position.getY(a) - position.getY(b);
      const dz = position.getZ(a) - position.getZ(b);
      optional.push({ offset: other, area: dx * dx + dy * dy + dz * dz });
    }
    optional.sort((a, b) => b.area - a.area);
    optional.forEach(({ offset }, i) => ordered.set(indices.subarray(offset, offset + 6), fixed + i * 6));
  } else {
    // EZ's trunk comes first. Each side branch has three triangular tube
    // sections with a duplicated UV seam. Keep section 1 of every branch,
    // then all the middle sections before any tips, so no tube can float.
    step = 3 * 6;
    let trunk = 0;
    while (trunk < index.count && indices[trunk + 1]! - indices[trunk]! > 4) {
      const sides = indices[trunk + 1]! - indices[trunk]! - 1;
      trunk += sides * 6;
    }
    const twigs = (index.count - trunk) / (3 * step);
    if (!trunk || !Number.isInteger(twigs) || twigs <= 0) return;
    fixed = trunk + twigs * step;
    for (let i = 0; i < twigs; i++) {
      for (let section = 0; section < 3; section++) {
        const offset = trunk + (i * 3 + section) * step;
        if (indices[offset + 1]! - indices[offset]! !== 4) return;
        ordered.set(indices.subarray(offset, offset + step), trunk + (section * twigs + i) * step);
      }
    }
  }
  return { index: new THREE.BufferAttribute(ordered, 1).setUsage(index.usage), fixed, step };
}

/** Preserve close silhouettes. A smooth ramp removes individual quads or
 * tube sections instead of popping a whole stand to a different archetype.
 * Fine detail disappears sooner in filtered shadows. No tree stops casting. */
export function forestIndexCount(lod: ForestDetail, distance: number, shadow: boolean): number {
  const weight = shadow
    ? THREE.MathUtils.smoothstep(distance, 10, 48)
    : THREE.MathUtils.smoothstep(distance, 28, 100);
  const optional = (lod.index.count - lod.fixed) / lod.step;
  return lod.index.count - Math.floor(optional * weight) * lod.step;
}
