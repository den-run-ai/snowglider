// Fresh ski grooves, drawn over the persistent compaction in mountains/snow-depth.
// A render-only observer of the interpolated pose. Spray uses the same contacts.
import * as THREE from 'three';
import { withPrivateThreeRandom } from './scenery/scenery-rng.js';
import { grooveMaterial } from './snowtrack-material.js';
import type { SnowmanUserData } from './snowman/user-data.js';

/** Minimal positional shape (accepts a THREE.Vector3 or a plain literal). */
export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** Terrain sampler injected via {@link SnowTrails.setTerrainFunction}. */
export type TerrainHeightFn = (x: number, z: number) => number;

const POOL = 768;              // 384 pairs, up to 96 world units of history
const SPACING = 0.25;           // world distance between permanent cross sections
const LIFETIME = 4;            // seconds
const SKI_HALF_GAUGE = 1.1;    // fallback for position-only callers
const SURFACE_LIFT = 0.025;    // nominal clearance across triangle boundaries
const MIN_SPEED = 1.2;
// Beyond a hitch in the capped loop. Re-anchor on scene teleports and bound
// the number of terrain samples even for an arbitrary position-only caller.
const MAX_FRAME_TRAVEL = 16;
const ROW_VERTICES = 6;        // shoulder, base, shoulder for each ski
const INDICES_PER_PAIR = 24;   // two strips per ski, two triangles per strip

interface SkiRider {
  position: Vec3Like;
  rotation: { y: number };
  userData?: Pick<SnowmanUserData, 'parts' | 'leftSki'>;
}

/** Sample the rear running bases where packed snow and spray leave the skis.
 * The arm origin is at the binding. Its flat rear section is 1.7 units back
 * and the base is 0.07 below the centerline (snowman/ski.ts). localToWorld
 * updates just the two parent chains, even before Three's render traversal. */
export class SkiContacts {
  readonly left = new THREE.Vector3();
  readonly right = new THREE.Vector3();

  sample(rider: SkiRider): boolean {
    const parts = rider.userData?.parts;
    const left = parts?.leftSkiTail, right = parts?.rightSkiTail;
    if (left instanceof THREE.Object3D && right instanceof THREE.Object3D) {
      left.localToWorld(this.left.set(0, -0.07, -1.7));
      right.localToWorld(this.right.set(0, -0.07, -1.7));
      return true;
    }
    const { x, y, z } = rider.position;
    const offX = Math.cos(rider.rotation.y) * SKI_HALF_GAUGE;
    const offZ = -Math.sin(rider.rotation.y) * SKI_HALF_GAUGE;
    this.left.set(x - offX, y, z - offZ);
    this.right.set(x + offX, y, z + offZ);
    return false;
  }
}

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

// At the rear contact the ski loft's base is ~0.445 wide. The center half of
// the profile is compressed snow, the rest is room for the two powder ridges.
// A rolled ski cuts a narrow edge. A wedged ski pushes snow farther sideways.
function grooveRadius(rider: SkiRider): number {
  const pose = rider.userData?.leftSki?.rotation;
  return pose ? 0.445 - 0.26 * Math.abs(pose.z) + 0.65 * Math.abs(pose.y) : 0.445;
}

// A short span across a convex ridge can disappear below the snow even
// with both ends above it. Probe the two diagonals around each new vertex
// at roughly one ski width. Half the rise above the higher-curvature chord
// covers small crests. Cap it so a large drop cannot lift the whole mark.
function grooveHeight(x: number, z: number, height: TerrainHeightFn): number {
  const y = height(x, z);
  const r = 0.5;
  const chord = Math.min(
    height(x - r, z - r) + height(x + r, z + r),
    height(x - r, z + r) + height(x + r, z - r)
  ) * 0.5;
  return y + THREE.MathUtils.clamp((y - chord) * 0.5, SURFACE_LIFT, 0.10);
}

class Section extends SkiContacts {
  born = 0;
  distance = 0; // zero starts a new uninterrupted path
  radius = 0;
  leftPressure = 1;
  rightPressure = 1;
}

export class SnowTrails {
  readonly scene: THREE.Scene;
  readonly count: number;
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  enabled = !prefersReducedMotion();
  getTerrainHeight: TerrainHeightFn | null = null;

  private readonly rows: Section[];
  private readonly positions: THREE.BufferAttribute;
  private readonly profiles: THREE.BufferAttribute;
  private readonly indices: THREE.BufferAttribute;
  private first = 0;
  private size = 0;
  private clock = 0;
  private readonly previous = new SkiContacts();
  private readonly contacts = new SkiContacts();
  private lastX: number | null = null;
  private lastZ = 0;
  private lastRadius = 0;
  private distance = 0;
  private nextSample = 0;
  private liveEnd = false;

  constructor(scene: THREE.Scene, count: number = POOL) {
    this.scene = scene;
    this.count = count;
    const capacity = Math.max(2, Math.floor(count / 2));
    this.rows = Array.from({ length: capacity }, () => new Section());
    this.positions = new THREE.BufferAttribute(new Float32Array(capacity * ROW_VERTICES * 3), 3);
    this.profiles = new THREE.BufferAttribute(new Float32Array(capacity * ROW_VERTICES * 4), 4);
    this.indices = new THREE.BufferAttribute(new Uint16Array(capacity * INDICES_PER_PAIR), 1);
    this.mesh = withPrivateThreeRandom(() => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', this.positions.setUsage(THREE.DynamicDrawUsage));
      geometry.setAttribute('profile', this.profiles.setUsage(THREE.DynamicDrawUsage));
      geometry.setIndex(this.indices.setUsage(THREE.DynamicDrawUsage));
      return new THREE.Mesh(geometry, grooveMaterial());
    });
    this.mesh.name = 'skiGrooves';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.reset();
    scene.add(this.mesh);
  }

  setTerrainFunction(fn: TerrainHeightFn): void {
    this.getTerrainHeight = fn;
  }

  // A wrapped strip has at most two live ranges. Keep the latest active
  // span, including when several simulation updates precede one render.
  private queueRows(attribute: THREE.BufferAttribute, first: number, size: number): void {
    const start = this.slot(first);
    const n = Math.min(size, this.rows.length - start);
    const stride = ROW_VERTICES * attribute.itemSize;
    attribute.clearUpdateRanges();
    if (n > 0) attribute.addUpdateRange(start * stride, n * stride);
    if (size > n) attribute.addUpdateRange(0, (size - n) * stride);
    attribute.needsUpdate = true;
  }

  private slot(i: number): number {
    return (this.first + i) % this.rows.length;
  }

  private append(distance: number, t: number, dt: number, radius: number): void {
    if (this.size === this.rows.length) {
      this.first = this.slot(1);
      this.size--;
    }
    const row = this.rows[this.slot(this.size++)]!;
    row.left.lerpVectors(this.previous.left, this.contacts.left, t);
    row.right.lerpVectors(this.previous.right, this.contacts.right, t);
    row.radius = THREE.MathUtils.lerp(this.lastRadius, radius, t);
    row.distance = distance;
    row.born = this.clock - dt * (1 - t);
  }

  // Only the movable endpoint and its immediate neighbor need refitting as
  // the path grows. Use the chord across the join for a single shared normal.
  private project(i: number, side: 'left' | 'right', height: TerrainHeightFn): void {
    const slot = this.slot(i);
    const row = this.rows[slot]!;
    const p = row[side];
    const a = i > 0 && row.distance > 0 ? this.rows[this.slot(i - 1)]![side] : p;
    const next = i + 1 < this.size ? this.rows[this.slot(i + 1)] : undefined;
    const b = next ? next[side] : p;
    // Round sudden steering/stance changes with a symmetric three-point
    // filter. Ramp in the correction as the live partial span grows, so the
    // contact stays pinned and the previous sample never jumps on insertion.
    let cx = p.x, cz = p.z;
    if (next && a !== p) {
      const t = (next.distance - row.distance) / SPACING;
      cx += 0.25 * ((a.x - p.x) * t + b.x - p.x);
      cz += 0.25 * ((a.z - p.z) * t + b.z - p.z);
    }
    const dx = b.x - a.x, dz = b.z - a.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = -dz / len, nz = dx / len;
    // A sideways sweep brushes a wider, softer patch than a straight cut.
    // Project travel onto the line between the actual rear contacts, so even
    // a rapid pivot of just the inside ski can wash out its own groove.
    const acrossX = row.right.x - row.left.x, acrossZ = row.right.z - row.left.z;
    const slip = (nz * acrossX - nx * acrossZ) / (Math.hypot(acrossX, acrossZ) || 1);
    const smear = THREE.MathUtils.smoothstep(Math.abs(slip), 0.18, 0.95);
    const radius = row.radius * (1 + 0.8 * smear);
    if (side === 'left') row.leftPressure = 1 - 0.82 * smear;
    else row.rightPressure = 1 - 0.82 * smear;
    const center = slot * ROW_VERTICES + (side === 'left' ? 1 : 4);
    for (let j = -1; j <= 1; j++) {
      const x = cx + j * radius * nx;
      const z = cz + j * radius * nz;
      this.positions.setXYZ(center + j, x, grooveHeight(x, z, height), z);
      this.profiles.setXYZW(center + j, j, 1, nx, nz);
    }
  }

  private extend(moved: number, dt: number, radius: number, height: TerrainHeightFn): void {
    // Replace the sub-spacing endpoint on every frame. Only distance-spaced
    // samples enter the history, even at high refresh rates or across a hitch.
    if (this.liveEnd) this.size--;
    const starting = this.nextSample === 0;
    const end = this.distance + moved;
    let added = 0;
    while (this.nextSample <= end) {
      this.append(this.nextSample, (this.nextSample - this.distance) / moved, dt, radius);
      this.nextSample += SPACING;
      added++;
    }
    this.liveEnd = end > this.nextSample - SPACING + 1e-6;
    if (this.liveEnd) {
      this.append(end, 1, dt, radius);
      added++;
    }
    this.distance = end;
    for (let i = Math.max(0, this.size - added - (starting ? 0 : 1)); i < this.size; i++) {
      this.project(i, 'left', height);
      this.project(i, 'right', height);
    }
    // Pending ranges mean that Three has not consumed the previous update.
    const dirty = this.positions.updateRanges.length ? this.size : Math.min(this.size, added + 1);
    this.queueRows(this.positions, this.size - dirty, dirty);
  }

  // Share the entire cross section at each join. No overlap band, no cap
  // between samples, and no connection across a jump or a ring wrap to old snow.
  private draw(): void {
    let index = 0;
    const buffer = this.indices.array;
    const previousCount = this.mesh.geometry.drawRange.count;
    let changed = false;
    let end = 0;
    for (let i = this.size - 1; i >= 0; i--) {
      const slot = this.slot(i);
      const row = this.rows[slot]!;
      const vertex = slot * ROW_VERTICES;
      if (i === this.size - 1 || this.rows[this.slot(i + 1)]!.distance === 0) end = row.distance;
      const age = this.clock - row.born;
      // Fast runs can fill the pool before a section ages out. Fade the
      // last few rows of capacity too, keeping the oldest edge transparent.
      const fade = THREE.MathUtils.smoothstep(this.rows.length - this.size + i, 0, 8)
        * (1 - THREE.MathUtils.smoothstep(age, 0.75, LIFETIME))
        * THREE.MathUtils.smoothstep(row.distance, 0, 1.2)
        * THREE.MathUtils.smoothstep(end - row.distance, 0, 0.35);
      for (let j = 0; j < ROW_VERTICES; j++) {
        this.profiles.setY(vertex + j, fade * (j < 3 ? row.leftPressure : row.rightPressure));
      }
      if (!i || row.distance === 0) continue;
      const previous = this.slot(i - 1) * ROW_VERTICES;
      // The first vertex identifies the entire pair: its successor is the
      // next slot modulo capacity. Motion within a partial span changes the
      // profile and positions only. Expiring the oldest span just shortens
      // the draw range. Keep any queued writes until Three consumes them.
      if (!changed && index < previousCount && buffer[index] === previous) {
        index += INDICES_PER_PAIR;
        continue;
      }
      changed = true;
      for (let j = 0; j < ROW_VERTICES; j++) {
        if (j === 2 || j === 5) continue;
        const a = previous + j, b = vertex + j;
        buffer[index++] = a;
        buffer[index++] = a + 1;
        buffer[index++] = b;
        buffer[index++] = b;
        buffer[index++] = a + 1;
        buffer[index++] = b + 1;
      }
    }
    this.mesh.visible = index > 0;
    this.mesh.geometry.setDrawRange(0, index);
    if (index > 0) {
      if (changed) {
        this.indices.clearUpdateRanges();
        this.indices.addUpdateRange(0, index);
        this.indices.needsUpdate = true;
      }
      this.queueRows(this.profiles, 0, this.size);
    }
  }

  /** Observe one displayed pose. Never join separate stretches of ground contact. */
  update(delta: number, snowman: SkiRider, isInAir: boolean): void {
    if (!this.enabled) {
      if (this.size || this.lastX !== null) this.reset();
      return;
    }
    this.clock += delta;
    while (this.size && this.clock - this.rows[this.first]!.born >= LIFETIME) {
      this.first = this.slot(1);
      this.size--;
    }
    const { x, z } = snowman.position;
    const height = this.getTerrainHeight;
    const grounded = !isInAir && height && Number.isFinite(x) && Number.isFinite(z);
    const moved = this.lastX === null ? 0 : Math.hypot(x - this.lastX, z - this.lastZ);
    const radius = grooveRadius(snowman);
    if (grounded) this.contacts.sample(snowman);
    if (grounded && moved > MIN_SPEED * Math.max(delta, 1e-3) && moved <= MAX_FRAME_TRAVEL && delta < LIFETIME) {
      this.extend(moved, delta, radius, height);
    } else {
      this.distance = this.nextSample = 0;
      this.liveEnd = false;
    }
    this.lastX = grounded ? x : null;
    this.lastZ = z;
    this.lastRadius = radius;
    this.previous.left.copy(this.contacts.left);
    this.previous.right.copy(this.contacts.right);
    this.draw();
  }

  /** Clear the strips and their distance anchors, retaining the GPU buffers. */
  reset(): void {
    this.first = this.size = this.clock = 0;
    this.lastX = null;
    this.distance = this.nextSample = 0;
    this.liveEnd = false;
    this.mesh.geometry.setDrawRange(0, 0);
    this.mesh.visible = false;
  }

  dispose(): void {
    this.scene.remove(this.mesh);
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }

  /** Number of live segments across both grooves. */
  activeCount(): number {
    return 2 * this.mesh.geometry.drawRange.count / INDICES_PER_PAIR;
  }
}
