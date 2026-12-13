// The game loop stops at impact. A private render loop lets the parts tumble
// before the recap opens, then finish settling for the optional share clip.
// Only the powder geometry belongs to this effect. The animated copies borrow
// the live model's geometry and materials and must never dispose or modify them.
import * as THREE from 'three';
import { getSnowmanSnowMaterial } from './snowman/snow-material.js';
import { getSnowmanUserData } from './snowman/user-data.js';
import { withPrivateThreeRandom } from './scenery/scenery-rng.js';

type TerrainFn = (x: number, z: number) => number;
interface PlanarVelocityLike { x: number; z: number; }
interface ShatterOptions { reducedMotion?: boolean; render?: (seconds: number) => void; }

interface Fragment {
  mesh: THREE.Object3D;
  vel: THREE.Vector3;
  angVel: THREE.Vector3;
  radius: number;
  puffLife?: number;
  contacts?: THREE.Vector3[];
}

const GRAVITY = 18;
const BOUNCE = 0.35;
const FRICTION = 0.9;
const PREVIEW_SECONDS = 1.15;
const SETTLE_SECONDS = 2.5;
const STEP = 1 / 60;

const finite = (n: number): number => (Number.isFinite(n) ? n : 0);
const rand = (a: number, b: number): number => a + Math.random() * (b - a);

/** The snow material needs a color attribute even on loose powder. */
function withWhiteVertexColors<T extends THREE.BufferGeometry>(geo: T): T {
  const count = geo.attributes.position!.count;
  geo.setAttribute('color', new THREE.BufferAttribute(new Float32Array(count * 3).fill(1), 3));
  return geo;
}

/** Keep the articulated pose (even a mirrored arm under a bent torso) exactly
 * as it appeared on impact. Rotate each copy about its own center of mass. */
function detach(root: THREE.Object3D, center: THREE.Vector3): THREE.Group {
  const pivot = new THREE.Group();
  pivot.position.copy(center);
  const copy = root.clone();
  copy.matrixAutoUpdate = false;
  copy.matrix.makeTranslation(-center.x, -center.y, -center.z).multiply(root.matrixWorld);
  pivot.add(copy);
  return pivot;
}

/** Long gear can touch the slope well before its center does. Keep the ends
 * of each rigid mesh along its longest axis in the spinning pivot's frame. */
function gearContacts(root: THREE.Object3D, center: THREE.Vector3): THREE.Vector3[] {
  const contacts: THREE.Vector3[] = [];
  root.traverse(part => {
    if (!(part instanceof THREE.Mesh) || !(part.geometry instanceof THREE.BufferGeometry)) return;
    const box = part.geometry.boundingBox; // populated by setFromObject()
    if (!box) return;
    const size = box.getSize(new THREE.Vector3());
    const axis = size.y > size.z ? 'y' : 'z';
    const longest = size.x > size[axis] ? 'x' : axis;
    for (const end of [box.min, box.max]) {
      const point = box.getCenter(new THREE.Vector3());
      point[longest] = end[longest];
      contacts.push(point.applyMatrix4(part.matrixWorld).sub(center));
    }
  });
  return contacts;
}

export class SnowmanDebris {
  private getTerrainHeight: TerrainFn | null = null;
  private snowman: THREE.Object3D | null = null;
  private fragments: Fragment[] = [];
  private powder: THREE.BufferGeometry | null = null;
  private _active = false;
  private rafId: number | null = null;
  private settleTime = 0;
  private render?: ShatterOptions['render'];
  private contact = new THREE.Vector3();

  /** True while the burst is still settling. */
  get active(): boolean { return this._active; }

  /** Inject the terrain sampler so fragments rest on the slope (not at y=0). */
  setTerrainFunction(fn: TerrainFn): void { this.getTerrainHeight = fn; }

  /** Resizing clears WebGL. Once the animation stops there is no next frame. */
  repaintStill(): void {
    if (!this.active) this.render?.(this.settleTime);
  }

  /** Return a preview only when there is an actual animation to wait for. */
  shatter(scene: THREE.Scene, snowman: THREE.Object3D, velocity: PlanarVelocityLike,
    opts: ShatterOptions = {}): Promise<void> | undefined {
    this.reset();
    this.render = opts.render;
    this.snowman = snowman;
    this._active = true;
    snowman.visible = false;

    try {
      // Keep both clone UUIDs and cosmetic variation off the gameplay RNG.
      withPrivateThreeRandom(() => this.spawn(scene, snowman, velocity, !!opts.reducedMotion));
      if (opts.reducedMotion) {
        // One still instead of delaying replay or animating behind the dialog.
        for (let i = 0; i < 30; i++) this.update(STEP);
        this._active = false;
        this.repaintStill();
      } else if (typeof requestAnimationFrame === 'function') {
        return this.startLoop();
      }
    } catch (error) {
      this.reset();
      throw error;
    }
    return undefined;
  }

  private spawn(scene: THREE.Scene, snowman: THREE.Object3D, velocity: PlanarVelocityLike, reduced: boolean) {
    const { parts, shatterRoots, leftSki, rightSki } = getSnowmanUserData(snowman);
    snowman.updateWorldMatrix(true, true);
    const forward = new THREE.Vector3(finite(velocity.x), 0, finite(velocity.z));
    const impact = Math.min(1, forward.length() / 22);
    if (!forward.lengthSq()) forward.z = -1;
    forward.normalize();
    const lateral = new THREE.Vector3(-forward.z, 0, forward.x);
    const origin = snowman.getWorldPosition(new THREE.Vector3());

    for (const root of shatterRoots ?? []) {
      const head = root === parts?.headGroup;
      const middle = root === parts?.middle;
      const bottom = root === parts?.bottom;
      const ski = root === leftSki || root === rightSki;
      const center = new THREE.Vector3();
      if (head && parts?.head) parts.head.getWorldPosition(center);
      else if (middle || bottom) root.getWorldPosition(center);
      else new THREE.Box3().setFromObject(root).getCenter(center);
      const mesh = detach(root, center);
      // The obstacle stops forward travel. Rebound toward the chase camera
      // instead of flinging everything through the trunk or into the rock.
      // Separate the two lower balls and let the head rise and spin above them.
      const gear = ski || root === parts?.leftArmGroup || root === parts?.rightArmGroup;
      const left = gear ? center.clone().sub(origin).dot(lateral) < 0 : bottom || root === parts?.scarf;
      const side = left ? -1 : 1;
      const spread = head ? -1.6 : side * (bottom || middle ? 4 : ski ? 3 : 4.8);
      // Large boulders extend beyond the gameplay radius. Give low, long
      // pieces extra clearance before they start sliding across the snow.
      const rebound = head ? 3.5 : ski ? 6.8 : middle ? 5.4 : rand(3.6, 4.5);
      const vel = forward.clone().multiplyScalar(-rebound)
        .addScaledVector(lateral, spread * (0.9 + impact * 0.25));
      vel.y = (head ? 7.4 : bottom ? 3.2 : middle ? 5.4 : rand(4, 7)) + impact;
      const angVel = head ? new THREE.Vector3(-0.65, 3.65, 0.55)
        : new THREE.Vector3(rand(-2, 2), side * rand(2, 4), rand(-2, 2));
      const radius = bottom ? 2 : middle ? 1.5 : head ? 1 : gear ? 0.3 : 0.8;
      const fragment: Fragment = { mesh, vel, angVel, radius };
      if (gear) fragment.contacts = gearContacts(root, center);
      this.fragments.push(fragment);
      scene.add(mesh);
    }

    origin.y += 3;
    this.powder = withWhiteVertexColors(new THREE.IcosahedronGeometry(0.35, 1));
    const snowMat = getSnowmanSnowMaterial();
    for (let i = 0; i < (reduced ? 4 : 16); i++) {
      const angle = rand(0, Math.PI * 2);
      const speed = rand(4, 9) + impact * 2;
      const mesh = new THREE.Mesh(this.powder, snowMat);
      mesh.position.set(rand(-0.7, 0.7), rand(-1, 1), rand(-0.7, 0.7)).add(origin);
      this.fragments.push({
        mesh, radius: 0.35, puffLife: rand(0.55, 1.15),
        vel: new THREE.Vector3(Math.cos(angle) * speed, rand(3, 8), Math.sin(angle) * speed),
        angVel: new THREE.Vector3(),
      });
      scene.add(mesh);
    }
  }

  private startLoop(): Promise<void> {
    return new Promise(resolve => {
      let last: number | undefined;
      const tick = (now: number) => {
        // Always show the first separation, even if UI setup took a long time.
        // Bound catch-up after stalls but allow slow phones to reach the preview.
        const dt = last === undefined ? STEP : (now - last) / 1000;
        last = now;
        try {
          this.update(dt);
          this.render?.(this.settleTime);
          if (this.settleTime >= PREVIEW_SECONDS) resolve();
          this.rafId = this.active ? requestAnimationFrame(tick) : null;
        } catch (error) {
          this.reset();
          console.warn('Crash animation interrupted', error);
          resolve();
        }
      };
      this.rafId = requestAnimationFrame(tick);
    });
  }

  /** Substep slower renders so gravity and bounce still have stable contacts. */
  update(dt: number): boolean {
    let remaining = Math.min(0.15, Math.max(0, finite(dt)));
    while (this._active && remaining > 1e-9) {
      const step = Math.min(STEP, remaining);
      this.settleTime += step;
      this.advance(step);
      remaining -= step;
      if (this.settleTime >= SETTLE_SECONDS) this._active = false;
    }
    return this._active;
  }

  private advance(dt: number): void {
    for (const f of this.fragments) {
      if (f.puffLife) {
        if (this.settleTime >= f.puffLife) {
          f.mesh.visible = false;
          continue;
        }
        f.mesh.scale.setScalar(1 - this.settleTime / f.puffLife);
      }

      f.vel.y -= GRAVITY * dt;
      const pos = f.mesh.position.addScaledVector(f.vel, dt);
      f.mesh.rotation.x += f.angVel.x * dt;
      f.mesh.rotation.y += f.angVel.y * dt;
      f.mesh.rotation.z += f.angVel.z * dt;

      let floor = (this.getTerrainHeight?.(pos.x, pos.z) ?? 0) + f.radius;
      if (f.contacts) {
        for (const point of f.contacts) {
          const { x, y, z } = this.contact.copy(point).applyQuaternion(f.mesh.quaternion);
          floor = Math.max(floor, (this.getTerrainHeight?.(pos.x + x, pos.z + z) ?? 0) - y);
        }
      }
      if (pos.y < floor) {
        pos.y = floor;
        if (f.vel.y < 0) f.vel.y *= -BOUNCE;
        const friction = FRICTION ** (dt / STEP);
        f.vel.x *= friction;
        f.vel.z *= friction;
        f.angVel.multiplyScalar(friction);
      }
    }
  }

  /** Drop the copies and free only the geometry we created for the powder. */
  reset(): void {
    if (this.rafId != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(this.rafId);
    this.rafId = null;
    this.render = undefined;
    for (const f of this.fragments) f.mesh.removeFromParent();
    this.fragments = [];
    this.powder?.dispose();
    this.powder = null;
    if (this.snowman) this.snowman.visible = true;
    this.snowman = null;
    this._active = false;
    this.settleTime = 0;
  }
}
