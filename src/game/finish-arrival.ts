// The finish arrival: a hockey stop past the arch, a camera on his face, and
// (on a personal best) bursts of snow confetti. It plays after the run has
// ended and been recorded, on its own frame loop, and writes only render
// state: the rider's displayed pose, the shared spray pool and a camera copy.
// The run's position, velocity, clock and records are not read back from
// anything here, and a restart restores every node it touches.
import * as THREE from 'three';
import { Snow } from '../snow.js';
import { Flex } from '../snowman-flex.js';
import { Expression } from '../snowman-expression.js';
import { resetAirPose } from '../snowman/air-pose.js';
import { fitSkiFrame, BASE_CLEARANCE } from '../snowman/ski-contact.js';
import { SKI_ROOT_Y } from '../snowman/ski.js';
import { getSnowmanUserData } from '../snowman/user-data.js';
import { FINISH_Z } from '../snowman/collision.js';
import { descentLaneX, getActiveDescent } from '../descent.js';
import { GRID_X0, GRID_Z0, GRID_STEP, GRID_NX, GRID_NZ } from '../mountains/terrain.js';
import type { PlanarVelocity, TerrainHeightFn } from '../snowman/index.js';
import { arrivalSeatDistance, bannerCrossing, createArrivalCamera, type ArrivalArch } from './arrival-camera.js';
import {
  ARRIVAL_CELEBRATE_AT, ARRIVAL_CONFETTI, ARRIVAL_CONFETTI_LIFE, ARRIVAL_END_AT, ARRIVAL_REVEAL_AT,
  ARRIVAL_TIME_AT, arrivalPose, planArrival, sprayHash, sprayRate,
  type ArrivalObstacle, type ArrivalPlan, type ArrivalPose,
} from './arrival-timeline.js';

/** Keep his centre on the rendered snow, short of its last row at the valley edge. */
const GROUND_MARGIN = 1.6;
const BLEND_SECONDS = 0.16;
const MAX_FRAME = 0.1;
const STILL: PlanarVelocity = { x: 0, z: 0 };
/** The finish arch as course.ts builds it: poles 14 either side of the lane,
 * and a 1.6 tall banner centred 8.6 above the ground between them. */
const ARCH_HALF_WIDTH = 14;
const BANNER_BOTTOM = 7.8;
const BANNER_TOP = 9.4;
/** Where the time sits when no banner hangs over him: above the hat. */
const OVERHEAD = 10.6;
/** White snow, gold and ice blue. */
const CONFETTI_COLOURS = [[1, 1, 1], [1, 0.8, 0.22], [0.62, 0.86, 1]] as const;

type SprayPool = NonNullable<Parameters<typeof Snow.updateSnowSplash>[0]>;
type SprayParticle = SprayPool['particles'][number];

export interface FinishArrivalDeps {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  snowman: THREE.Object3D;
  /** Read once at the line. The arrival never writes the run's velocity. */
  velocity: Readonly<PlanarVelocity>;
  state: {
    gameActive: boolean;
    snowTrails?: { update(delta: number, snowman: THREE.Object3D, isInAir: boolean): void } | null;
  };
  snowSplash: SprayPool | null;
  treePositions: readonly { x: number; z: number }[];
  rockPositions: readonly { x: number; z: number; size?: number }[];
  getTerrainHeight: TerrainHeightFn;
  /** Wind, snowfall and ambient scenery keep moving behind him. */
  advanceWeather(dt: number): void;
  /** A head view cuts to a trailing camera before the swing. */
  isHeadView(): boolean;
  /** Middle of the canonical finish arch. */
  archX(): number;
}

/** What the recap needs from one arrival. */
export interface ArrivalRun {
  /** Resolves when the recap should come in. Absent when nothing animates. */
  preview?: Promise<void>;
  /** Resolves when the finish time lands. */
  landed?: Promise<void>;
  /** Where the time belongs, as a fraction of the canvas: on the banner above
   * his head, or over his hat away from the arch. Null when out of view. */
  anchor(): { x: number; y: number } | null;
  /** The camera a result image should use. Null once a new run has taken the scene back. */
  getCapture(): { renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.Camera } | null;
}

export interface FinishArrival {
  /** True while frames are still being drawn. */
  readonly active: boolean;
  start: (options: { best: boolean; reducedMotion: boolean }) => ArrivalRun;
  /** Advance by `dt` seconds and pose the scene. Returns false once finished. */
  update: (dt: number) => boolean;
  /** Draw the current frame again, for a resize after the animation. */
  repaintStill: () => void;
  /** Stop and let go of the rider. Safe to call at any time, any number of times. */
  reset: () => void;
}

interface Entry {
  lift: number;
  wedge: [number, number];
  edge: [number, number];
  skiX: [number, number];
  bodyX: number; bodyY: number; bodyZ: number; bodyScale: number;
  flipX: number; flipZ: number;
}

interface Running {
  plan: ArrivalPlan;
  entry: Entry;
  shot: ReturnType<typeof createArrivalCamera>;
  view: THREE.PerspectiveCamera;
  rider: THREE.Vector3;
  stop: { x: number; y: number; z: number };
  arch: ArrivalArch;
  seconds: number;
  best: boolean;
  /** Fractional spray particles owed, particles thrown, and bursts fired. */
  owed: number;
  thrown: number;
  bursts: number;
  /** Confetti particles whose colour a reset must hand back white. */
  tinted: SprayParticle[];
  popped: boolean;
  done: boolean;
  frame: number | null;
  resolveLanded: (() => void) | null;
  resolvePreview: (() => void) | null;
}

function shortAngle(angle: number): number {
  return Math.atan2(Math.sin(angle), Math.cos(angle));
}

function smooth(value: number): number {
  return THREE.MathUtils.smoothstep(value, 0, 1);
}

/** Build the arrival for one mounted scene. Nothing runs until `start`. */
export function createFinishArrival(deps: FinishArrivalDeps): FinishArrival {
  const { scene, camera, renderer, snowman, getTerrainHeight } = deps;
  const anchorPoint = new THREE.Vector3();
  let run: Running | null = null;

  function obstacles(arch: ArrivalArch): ArrivalObstacle[] {
    const near = (o: { x: number; z: number }) => o.z < arch.z + 40;
    return [
      ...deps.treePositions.filter(near).map(({ x, z }) => ({ x, z, radius: 3.5 })),
      ...deps.rockPositions.filter(near).map(({ x, z, size }) => ({ x, z, radius: 0.6 + (size ?? 1) * 1.2 })),
      // The arch poles stand on the line itself.
      { x: arch.x - arch.halfWidth, z: arch.z, radius: 0.35 },
      { x: arch.x + arch.halfWidth, z: arch.z, radius: 0.35 },
    ];
  }

  function readEntry(): Entry {
    const data = getSnowmanUserData(snowman);
    // A finish in the air lands him: uncross the skis as a touchdown does.
    if (data.technique === 'air' || data.technique === 'hop') resetAirPose(data);
    const { leftSki, rightSki, bodyPose, flipPivot } = data;
    return {
      lift: Math.max(0, snowman.position.y - getTerrainHeight(snowman.position.x, snowman.position.z)),
      wedge: [leftSki?.rotation.y ?? 0, rightSki?.rotation.y ?? 0],
      edge: [leftSki?.rotation.z ?? 0, rightSki?.rotation.z ?? 0],
      skiX: [leftSki?.position.x ?? -1, rightSki?.position.x ?? 1],
      bodyX: bodyPose?.rotation.x ?? 0, bodyY: bodyPose?.rotation.y ?? 0, bodyZ: bodyPose?.rotation.z ?? 0,
      bodyScale: bodyPose?.scale.y ?? 1,
      flipX: shortAngle(flipPivot?.rotation.x ?? 0), flipZ: shortAngle(flipPivot?.rotation.z ?? 0),
    };
  }

  /** Write the displayed rider. Only nodes that a run reset restores. */
  function poseRider(active: Running, pose: ArrivalPose): void {
    const data = getSnowmanUserData(snowman);
    const { entry } = active;
    const blend = smooth(active.seconds / BLEND_SECONDS);
    const ground = getTerrainHeight(pose.x, pose.z);
    snowman.position.set(pose.x, ground + entry.lift * (1 - blend) ** 2, pose.z);
    const full = Math.PI * 2;
    snowman.rotation.y = ((pose.yaw % full) + full) % full;

    const skis = [data.leftSki, data.rightSki];
    const bases = [data.leftSkiBaseX ?? -1, data.rightSkiBaseX ?? 1];
    for (const [i, ski] of skis.entries()) {
      if (!ski) continue;
      ski.rotation.y = entry.wedge[i as 0 | 1] * (1 - blend);
      ski.rotation.z = THREE.MathUtils.lerp(entry.edge[i as 0 | 1], pose.edge, blend);
      ski.position.x = THREE.MathUtils.lerp(entry.skiX[i as 0 | 1], bases[i]!, blend);
      if (ski.position.y !== undefined) ski.position.y = SKI_ROOT_Y + 0.15 * Math.abs(Math.sin(ski.rotation.z));
    }
    const { bodyPose, skiFrame, flipPivot } = data;
    if (flipPivot) {
      flipPivot.rotation.x = entry.flipX * (1 - blend);
      flipPivot.rotation.z = entry.flipZ * (1 - blend);
    }
    if (!bodyPose || !skiFrame || !flipPivot) return;
    fitSkiFrame(skiFrame, snowman.position, snowman.rotation.y, flipPivot.position.y, getTerrainHeight);
    bodyPose.position.y = skiFrame.position.y + BASE_CLEARANCE;
    bodyPose.scale.y = THREE.MathUtils.lerp(entry.bodyScale, pose.crouch, blend);
    bodyPose.rotation.set(
      THREE.MathUtils.lerp(entry.bodyX, skiFrame.rotation.x * 0.6, blend),
      entry.bodyY * (1 - blend),
      THREE.MathUtils.lerp(entry.bodyZ, skiFrame.rotation.z * 0.24 + pose.lean, blend));
  }

  /** The next free particle of the shared pool, or null when it is full. */
  function claim(pool: SprayPool): SprayParticle | null {
    let index = pool.nextParticle, tries = 0;
    while (pool.particles[index]!.userData.active && tries < pool.particleCount) {
      index = (index + 1) % pool.particleCount;
      tries++;
    }
    if (tries >= pool.particleCount) return null;
    pool.nextParticle = (index + 1) % pool.particleCount;
    return pool.particles[index]!;
  }

  /** Launch one particle `age` seconds ago, so a slow frame throws the same shape. */
  function launch(particle: SprayParticle, x: number, z: number, age: number, size: number, life: number): void {
    const state = particle.userData;
    particle.position.set(x + state.xSpeed * age,
      getTerrainHeight(x, z) + 0.15 + (state.ySpeed - 6 * age) * age, z + state.zSpeed * age);
    state.ySpeed -= 12 * age;
    state.size = size;
    particle.scale.set(size, size, size);
    particle.material.opacity = 0.95;
    state.maxLifetime = life;
    state.lifetime = life - age;
    state.active = true;
    particle.visible = true;
  }

  /** Throw a sheet of snow off the scraping edges into the shared spray pool. */
  function throwSpray(active: Running, pose: ArrivalPose, dt: number): void {
    const pool = deps.snowSplash;
    if (!pool) return;
    const speed = Math.hypot(pose.vx, pose.vz);
    const { power } = active.plan;
    active.owed += sprayRate(pose.skid, power) * dt;
    const count = Math.floor(active.owed);
    active.owed -= count;
    if (speed <= 1e-3) return;
    const tx = pose.vx / speed, tz = pose.vz / speed;
    const hx = Math.sin(pose.yaw), hz = Math.cos(pose.yaw);
    const push = 0.55 + 0.45 * power;
    for (let n = 0; n < count; n++) {
      const particle = claim(pool);
      if (!particle) break; // the pool is full: drop the rest
      const i = active.thrown++;
      // Along both skis, off the edges that face the way he is sliding. The
      // sheet fans wide and high so it stands against the valley behind him.
      const along = (sprayHash(i, 0) - 0.5) * 6.4;
      const lead = 0.9 + 0.7 * sprayHash(i, 1);
      const out = (3 + 5.5 * sprayHash(i, 2)) * push;
      const fan = Math.sign(along) * (1 + 10 * sprayHash(i, 3)) * push;
      const state = particle.userData;
      state.xSpeed = tx * out + hx * fan;
      state.zSpeed = tz * out + hz * fan;
      state.ySpeed = (7 + 8.5 * sprayHash(i, 4)) * push * (0.65 + 0.35 * pose.skid);
      launch(particle, pose.x + hx * along + tx * lead, pose.z + hz * along + tz * lead,
        dt * (n + 0.5) / count, (1.7 + 2.3 * sprayHash(i, 5)) * push, 0.9 + 0.7 * sprayHash(i, 6));
    }
  }

  /** One personal-best burst: snow confetti fired up and over him. */
  function throwConfetti(active: Running, burst: typeof ARRIVAL_CONFETTI[number], age: number): void {
    const pool = deps.snowSplash;
    if (!pool) return;
    const { stop, plan } = active;
    // Across the picture and away from the camera, on the ground plane.
    let bx = stop.x - plan.seat.x, bz = stop.z - plan.seat.z;
    const length = Math.hypot(bx, bz) || 1;
    bx /= length; bz /= length;
    const ax = -bz, az = bx;
    for (let n = 0; n < burst.count; n++) {
      const particle = claim(pool);
      if (!particle) break;
      const i = active.thrown++;
      // Beside and just behind him, so it showers round him and not over his face.
      const side = burst.side || (n % 2 ? 1 : -1);
      const offset = burst.side ? 4.8 : 2.8, back = burst.side ? 1 : 2.2;
      const across = side * (0.8 - 2.6 * sprayHash(i, 1));
      const depth = (sprayHash(i, 2) - 0.3) * 2.4;
      const state = particle.userData;
      state.xSpeed = ax * across + bx * depth;
      state.zSpeed = az * across + bz * depth;
      state.ySpeed = 9.5 + 7 * sprayHash(i, 3);
      const colour = CONFETTI_COLOURS[Math.min(2, Math.floor(sprayHash(i, 4) * 2.6))]!;
      particle.material.color.setRGB(colour[0], colour[1], colour[2]);
      active.tinted.push(particle);
      launch(particle, stop.x + ax * side * offset + bx * back, stop.z + az * side * offset + bz * back,
        age, 0.3 + 0.36 * sprayHash(i, 5), ARRIVAL_CONFETTI_LIFE * (0.72 + 0.28 * sprayHash(i, 6)));
    }
  }

  function paint(active: Running): void {
    active.view = active.shot(active.seconds, active.rider.copy(snowman.position));
    renderer.render(scene, active.view);
  }

  function update(dt: number): boolean {
    const active = run;
    if (!active || active.done) return false;
    // A new run owns the rider again: let go without writing another pose.
    if (deps.state.gameActive) { reset(); return false; }
    const step = THREE.MathUtils.clamp(Number.isFinite(dt) ? dt : 0, 0, MAX_FRAME);
    active.seconds += step;
    const pose = arrivalPose(active.plan, active.seconds);
    poseRider(active, pose);
    const celebrating = active.seconds >= ARRIVAL_CELEBRATE_AT;
    const pop = celebrating && !active.popped;
    if (pop) active.popped = true;
    const speed = Math.hypot(pose.vx, pose.vz);
    const turn = active.plan.side * pose.skid;
    Flex.update(snowman, step, {
      speed, technique: pose.skid > 0.2 ? 'parallel' : 'glide', turnRate: turn,
      justLanded: false, landingForce: 0, isInAir: false,
    });
    Expression.update(snowman, step, {
      speed, technique: pose.skid > 0.2 ? 'skid' : 'glide', turnRate: turn, isInAir: false,
      finished: celebrating,
      // A clean-landing kick is what bounces the hat. The finish face outranks it.
      justLanded: pop, landingQuality: pop ? 'clean' : null,
    });
    throwSpray(active, pose, step);
    while (active.best && active.bursts < ARRIVAL_CONFETTI.length
      && active.seconds >= ARRIVAL_CONFETTI[active.bursts]!.at) {
      const burst = ARRIVAL_CONFETTI[active.bursts++]!;
      throwConfetti(active, burst, Math.min(active.seconds - burst.at, MAX_FRAME));
    }
    // Advance every live particle. A zero velocity emits no ordinary ski spray.
    if (deps.snowSplash) Snow.updateSnowSplash(deps.snowSplash, step, snowman, STILL, false, scene);
    deps.state.snowTrails?.update(step, snowman, false);
    deps.advanceWeather(step);
    paint(active);
    if (active.seconds >= ARRIVAL_TIME_AT) { active.resolveLanded?.(); active.resolveLanded = null; }
    if (active.seconds >= ARRIVAL_REVEAL_AT) { active.resolvePreview?.(); active.resolvePreview = null; }
    if (active.seconds >= ARRIVAL_END_AT) {
      // Every particle has faded by now. Hand the pool back as it was found.
      active.done = true;
      whiten(active);
    }
    return !active.done;
  }

  function loop(active: Running): void {
    let last: number | undefined;
    const tick = (now: number) => {
      if (run !== active) return;
      active.frame = null;
      // Always show a first frame, however long the result took to build.
      const dt = last === undefined ? 1 / 60 : (now - last) / 1000;
      last = now;
      try {
        if (update(dt) && run === active) active.frame = requestAnimationFrame(tick);
      } catch (error) {
        console.warn('Finish arrival interrupted', error);
        active.resolveLanded?.();
        active.resolvePreview?.();
        reset();
      }
    };
    active.frame = requestAnimationFrame(tick);
  }

  function start(options: { best: boolean; reducedMotion: boolean }): ArrivalRun {
    reset();
    const position = snowman.position.clone();
    // The preview's finish arch and braking room are both on the lower sheet.
    const descent = getActiveDescent();
    const finishZ = descent?.finishZ ?? FINISH_Z;
    const halfWidth = descent?.finish.halfWidth ?? ARCH_HALF_WIDTH;
    const archX = descent ? descentLaneX(finishZ, () => deps.archX()) : deps.archX();
    const archGround = (getTerrainHeight(archX - halfWidth, finishZ)
      + getTerrainHeight(archX + halfWidth, finishZ)) / 2;
    const arch: ArrivalArch = {
      x: archX, z: finishZ, halfWidth,
      bottom: archGround + BANNER_BOTTOM, top: archGround + BANNER_TOP,
    };
    const sheet = descent?.sheet;
    const gridMinZ = sheet ? sheet.zTop - (sheet.nz - 1) * sheet.step : GRID_Z0;
    const gridMaxX = GRID_X0 + (GRID_NX - 1) * GRID_STEP;
    const plan = planArrival({
      x: position.x, z: position.z, vx: deps.velocity.x, vz: deps.velocity.z, yaw: snowman.rotation.y,
      bounds: {
        minX: GRID_X0 + GROUND_MARGIN, maxX: gridMaxX - GROUND_MARGIN,
        minZ: gridMinZ + GROUND_MARGIN, maxZ: GRID_Z0 + (GRID_NZ - 1) * GRID_STEP - GROUND_MARGIN,
      },
      obstacles: obstacles(arch), towardX: archX, seatDistance: arrivalSeatDistance(camera.aspect),
    });
    const stop = { x: plan.x1, y: getTerrainHeight(plan.x1, plan.z1), z: plan.z1 };
    const shot = createArrivalCamera(camera, {
      seat: plan.seat, stop, arch, ground: getTerrainHeight,
      position, velocity: { x: deps.velocity.x, z: deps.velocity.z }, headView: deps.isHeadView(),
    });
    const active: Running = {
      plan, shot, stop, arch, best: options.best,
      entry: readEntry(), view: shot(0, position), rider: position,
      seconds: 0, owed: 0, thrown: 0, bursts: 0, tinted: [], popped: false, done: false, frame: null,
      resolveLanded: null, resolvePreview: null,
    };
    run = active;
    const result: ArrivalRun = {
      anchor() {
        if (run !== active) return null;
        const eye = active.view.position;
        const share = bannerCrossing(eye, stop, arch);
        if (share) {
          anchorPoint.set(THREE.MathUtils.lerp(eye.x, stop.x, share), (arch.bottom + arch.top) / 2, arch.z);
        } else {
          anchorPoint.set(stop.x, stop.y + OVERHEAD, stop.z);
        }
        anchorPoint.project(active.view);
        if (Math.abs(anchorPoint.x) > 1 || Math.abs(anchorPoint.y) > 1 || anchorPoint.z > 1) return null;
        return { x: (anchorPoint.x + 1) / 2, y: (1 - anchorPoint.y) / 2 };
      },
      getCapture: () => (run === active ? { renderer, scene, camera: active.view } : null),
    };
    if (options.reducedMotion) {
      // No stop, no swing: one still from the cutaway, as the crash recap does.
      active.done = true;
      try { renderer.render(scene, active.view); } catch (error) { console.warn('Finish still failed', error); }
      return result;
    }
    result.landed = new Promise(resolve => { active.resolveLanded = resolve; });
    result.preview = new Promise(resolve => { active.resolvePreview = resolve; });
    loop(active);
    return result;
  }

  /** Confetti borrowed the shared pool's particles: give their colour back. */
  function whiten(active: Running): void {
    for (const particle of active.tinted) particle.material.color.setRGB(1, 1, 1);
    active.tinted.length = 0;
  }

  function repaintStill(): void {
    if (run?.done && !deps.state.gameActive) paint(run);
  }

  function reset(): void {
    const active = run;
    if (!active) return;
    run = null;
    if (active.frame !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(active.frame);
    active.frame = null;
    active.done = true;
    active.resolveLanded?.();
    active.resolvePreview?.();
    whiten(active);
  }

  return {
    get active() { return !!run && !run.done; },
    start, update, repaintStill, reset,
  };
}
