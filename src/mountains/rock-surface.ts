// A weathered rock built as a closed sequence of cross-sections. Generate each
// corner ONCE, then fan it out into UV-mapped triangles. Jittering those
// copies independently (as on the old non-indexed solid) leaves daylight between
// adjacent faces, especially when seen against snow.
import * as THREE from 'three';
import { makeSceneryRng } from '../scenery/scenery-rng.js';

interface SurfaceOptions {
  seed: number;
  cliff: boolean;
  scraped: boolean;
  size: number;
  /** Height above the seat, in world units, from the ranked collision shape. */
  summit: number;
  maxReach: number;
}

// Each section is [height, radius]. Negative heights are in units of size,
// positive heights follow the actual summit of this particular obstacle.
// Closely spaced sections step inwards on a ledge. Vary its elevation and how
// far it wraps around the face so adjacent rocks don't share a snow line.
type Section = readonly [number, number];

function sections(cliff: boolean, ledge: number, split: number): Section[] {
  if (cliff) {
    return [
      [-1.27, 0.88], [-0.72, 1.0], [0.05, 0.94], [ledge, 0.98],
      [ledge + 0.055, 0.77], [0.72, 0.79], [0.81, 0.72 - split],
      [0.92, 0.62 - split], [0.97, 0.32],
    ];
  }
  return [
    [-0.93, 0.85], [-0.56, 1.07], [0.02, 1.0], [0.30, 1.03],
    [0.49, 0.90], [0.69, 0.78 - split], [0.87, 0.55 - split], [0.96, 0.26],
  ];
}

/** Replace the collision template's attributes in place, retaining its single
 * UUID draw and material/batch lifecycle. Angles advance towards +Z. */
export function sculptRock(geometry: THREE.BufferGeometry, opts: SurfaceOptions): THREE.Vector3[] {
  const { size, cliff, seed, summit } = opts;
  const rng = makeSceneryRng(seed ^ 0xb6c981d);
  // Small loose stones need fewer facets than the large hazards.
  const sides = size < 1 ? 8 : 12;
  const ledge = 0.33 + rng() * 0.22;
  const rows = sections(cliff, ledge, rng() * 0.13);
  const width = Math.min(opts.maxReach / size, cliff ? 1.34 : 1.245);
  const peak = summit / size;
  // Conserve bulk: low, broad table rocks give way to narrower tall spines.
  const depth = cliff ? 0.77 + rng() * 0.10
    : 0.91 + rng() * 0.08 - 0.8 * Math.max(-0.14, peak - 1.05);
  const blockiness = (opts.scraped ? 0.47 : 0.70) + rng() * 0.25;
  const dip = (rng() - 0.5) * 0.42;
  const maxRadius = cliff ? 1.8 : 1.25;
  const lean = (rng() - 0.5) * 2 * Math.min(cliff ? 0.34 : 0.22, width,
    Math.sqrt(Math.max(0, maxRadius ** 2 - peak ** 2)));
  const phase = 2 * Math.PI * rng();
  const rings: THREE.Vector3[][] = rows.map(() => []);
  const foot = new THREE.Vector3(0, (cliff ? -1.6 : -1.22) * size, 0);
  const crown = new THREE.Vector3(lean * size, summit, 0);
  for (let j = 0; j < sides; j++) {
    // Superellipse section: broad block faces, worn corners. A few vertical
    // joints run up through multiple courses, ending partway across the cap.
    const a = (j + (rng() - 0.5) * 0.45) * 2 * Math.PI / sides;
    const x = Math.cos(a), z = Math.sin(a);
    const bx = Math.sign(x) * Math.abs(x) ** blockiness;
    const bz = Math.sign(z) * Math.abs(z) ** blockiness;
    const vein = Math.sin(3 * a + phase) + 0.47 * Math.sin(5 * a - phase);
    // One side breaks along a joint. The opposite shoulder keeps its mass.
    const joint = Math.max(0, Math.cos(a - phase));
    const breakHeight = cliff ? 0.65 : 0.52;
    const shoulder = 1 - breakHeight * (0.13 + 0.87 * joint);
    const fissure = Math.max(0, -vein) ** 2 * 0.12;
    const rim = 0.99 + 0.055 * vein + rng() * 0.09;
    const slope = dip * x + (rng() - 0.5) * 0.13;
    for (const [k, [height, radius]] of rows.entries()) {
      const shelf = cliff && (k === 3 || k === 4);
      const h = height + (shelf ? slope * 0.5 : (slope + (rng() - 0.5) * 0.11) * (1 - Math.abs(height)));
      const y = height < 0 ? h : h * peak * (shoulder + (1 - shoulder) * height ** 5);
      const fracture = joint * Math.max(0, 1 - Math.abs(height - 0.36));
      const bench = cliff && k >= 4 ? 0.18 * Math.sin(2 * a + phase) : 0;
      const r = radius * Math.max(0.34, rim - fissure + bench - 0.55 * fracture + (rng() - 0.5) * 0.16);
      let px = width * bx * r + lean * height;
      let pz = depth * bz * r;
      // Round the outermost edges back inside the old grounding envelope.
      const reach = Math.min(width, Math.sqrt(Math.max(0, maxRadius ** 2 - y * y)));
      const inner = Math.sqrt(Math.max(0, 0.48 ** 2 - y * y));
      const span = Math.hypot(px, pz);
      const scale = Math.min(reach, Math.max(inner, span)) / (span || 1);
      px *= scale;
      pz *= scale;
      rings[k]!.push(new THREE.Vector3(px * size, y * size, pz * size));
    }
  }

  const pos = new Float32Array(rows.length * sides * 2 * 9);
  const uv = new Float32Array(pos.length / 3 * 2);
  const corners: THREE.Vector3[] = [];
  let cursor = 0;
  const u0 = rng(), v0 = rng();
  const normal = new THREE.Vector3(), edge = new THREE.Vector3();
  function face(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3): void {
    normal.subVectors(b, a).cross(edge.subVectors(c, a));
    const nx = Math.abs(normal.x), ny = Math.abs(normal.y), nz = Math.abs(normal.z);
    // Dominant-plane UVs keep mineral grain at a consistent world scale,
    // including on vertical faces and across the old spherical polar seam.
    for (const v of [a, b, c]) {
      uv[cursor / 3 * 2] = u0 + (nx > nz ? v.z : v.x) * 0.46;
      uv[cursor / 3 * 2 + 1] = v0 + (ny > Math.max(nx, nz) ? (nx > nz ? v.x : v.z) : v.y) * 0.46;
      corners.push(v);
      v.toArray(pos, cursor);
      cursor += 3;
    }
  }
  for (let j = 0; j < sides; j++) {
    const next = (j + 1) % sides;
    face(foot, rings[0]![j]!, rings[0]![next]!);
    for (let k = 1; k < rings.length; k++) {
      const lo = rings[k - 1]!, hi = rings[k]!;
      const a = lo[j]!, b = hi[j]!, c = hi[next]!, d = lo[next]!;
      if (a.distanceToSquared(c) < b.distanceToSquared(d)) {
        face(a, b, c);
        face(a, c, d);
      } else {
        face(a, b, d);
        face(b, c, d);
      }
    }
    const last = rings[rings.length - 1]!;
    face(crown, last[next]!, last[j]!);
  }
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.deleteAttribute('normal');
  geometry.computeVertexNormals();
  return corners;
}
