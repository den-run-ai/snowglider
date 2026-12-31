// snow.ts - Utility functions for the snowman skiing game
//
// Phase 2.6/cluster (issue #84): converted off the classic global model. `THREE`,
// `Mountains` and `Trees` now come from real ES-module imports, and `Snow` is
// `export`ed. snow.js builds its `Snow` namespace from `Mountains.*` and `Trees.*`
// at module-eval time; the imports guarantee both are evaluated first, so the
// previous bare-global reads (via window bridges) are gone. Loaded via the bundle
// entry, not the classic script-loader.
//
// Phase 3.5 (issue #84): renamed `.js` -> `.ts`. The `@ts-check` pragma is gone
// (implied for a real `.ts` file) and the snow particle/splash state, helper
// params and the `SnowSplash` pool shape are now real `interface`/`type`
// declarations. The `Snow` facade keeps delegating to the imported `Mountains`/
// `Trees` modules unchanged. Behaviour is unchanged — every edit is
// type-only/erasable, so esbuild (Vite) and Node's native type-stripping both run
// it exactly as before. The `./mountains.js` / `./trees.js` specifiers stay `.js`
// (Vite/tsc resolve them to the `.ts` files; the Node terrain/regression tests use
// the `.js`->`.ts` resolve hook added in PR 3.3).
import * as THREE from 'three';
import { cosmeticRandom } from './run-context.js';
import { Mountains } from './mountains.js';
import { Trees } from './trees.js';
import { Wind } from './wind.js';
import { SkiContacts } from './snowtracks.js';
import type { SnowmanUserData } from './snowman/user-data.js';
import type { LandingQuality } from './snowman.js';
import { snowBillboardsFor, type SnowBillboards } from './snow-billboards.js';

/** Minimal positional shape the snow systems read from the player. */
interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** Horizontal velocity the splash reads (only x/z are used). */
interface PlanarVelocity {
  x: number;
  z: number;
}

/** App-owned state shared by checked construction and every particle update. */
interface FlakeState {
  near: boolean;
  edgeFade?: number;
  speed: number;
  wobble: number;
  wobbleSpeed: number;
  wobblePos: number;
  /** Wind susceptibility (#253); optional so flakes created before the field existed
   *  fall back to 1 (defensive). */
  windFactor?: number;
  /** Air drag preserves momentum through a changing gust (world units/second). */
  windVelocityX?: number;
  windVelocityZ?: number;
  /** The billboard projects this motion into each camera's plane. */
  windStreak?: boolean;
}

interface FlakeSprite extends THREE.Sprite {
  userData: FlakeState;
}
interface SplashState {
  active: boolean;
  lifetime: number;
  maxLifetime: number;
  xSpeed: number;
  ySpeed: number;
  zSpeed: number;
  size: number;
  rotationSpeed: number;
  type: number;
}
interface SplashSprite extends THREE.Sprite {
  userData: SplashState;
}

/** Pooled snow-splash particle system returned by {@link createSnowSplash}. */
interface SnowSplash {
  particles: SplashSprite[];
  particleCount: number;
  nextParticle: number;
  /** Real pools use the shared billboard batch; hand-built test pools retain the
   * old lightweight Sprite seam without needing a scene/rendering subsystem. */
  batched?: boolean;
  batch?: SnowBillboards;
  contacts?: SkiContacts;
  emitTicks?: number;
}

// Mountains features are now in mountains.js
// This file now delegates terrain/mountain calls to mountains.js

// --- Snow Particle System ---
const snowflakes: FlakeSprite[] = [];
let snowfallBatch: SnowBillboards | null = null;
let snowfallScene: THREE.Scene | null = null;
const snowflakeCount = 1000;
const snowflakeSpread = 100; // Spread area around player
const snowflakeHeight = 50; // Height above player
const snowflakeFallSpeed = 4.5;
// Keep a fraction of the existing pool within readable distance on narrow
// screens. Only the recycling volume follows the skier. Flakes travel in world
// space, crossing the camera even when the skier is still.
const NEAR_FLAKES = 220;
const NEAR_HALF_WIDTH = 18;
const NEAR_HEIGHT = 26;
const NEAR_AHEAD = 6;

// --- Wind drift (issue #253) ---
// The shared wind field (wind.ts) blows the falling snow sideways and pushes the ski
// splash downwind. Cosmetic only — like the rest of this module it never touches the
// player. How strongly a particle drifts is its WIND FACTOR: lighter (smaller) flakes
// are carried further, so the snowfall reads as slanted rather than rigidly vertical.
const SPLASH_WIND = 0.5; // fraction of the wind vector the spray is advected by

/** Honour prefers-reduced-motion (same gating as Flex/Sky/snowtracks): the snowfall
 *  falls straight and the splash stays put when the user asks for calmer motion. */
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** The wind vector the snow systems should drift by this frame — the live field, or a
 *  zero vector under reduced motion so everything falls/sprays straight. */
function windDrift(): { x: number; z: number } {
  if (prefersReducedMotion()) return { x: 0, z: 0 };
  return Wind.vector();
}

// Snowman code moved to snowman.js

// Flutter is a bounded displacement about the wind-carried trajectory. Treating
// its amplitude as a 60 Hz velocity used to overwhelm the actual wind direction.

// Shared flake materials, bucketed by opacity. Snow is a diffuse scatterer, not an
// emitter: NormalBlending keeps flakes readable *against* the bright sky/snow (slightly
// darker, correctly occluding) instead of additive-glowing cyan over dark trees — the
// same reasoning as the avalanche powder cloud (avalanche.ts). A radially symmetric
// sprite needs no per-flake rotation, and opacity variance only needs a few discrete
// levels, so ALL flakes share these few materials instead of cloning one each (1000
// clones -> FLAKE_OPACITY_BUCKETS.length). depthWrite stays off so the transparent
// sprites never punch holes in each other.
const FLAKE_OPACITY_BUCKETS: readonly number[] = [0.7, 0.85, 1.0];

/** Soft, near-white radial puff with a faint cool edge (SNOW_RENDERING.md palette):
 *  alpha carries visibility; the colour stays in "snow" range. */
function createFlakeTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 16;
  canvas.height = 16;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(8, 8, 0, 8, 8, 8);
  gradient.addColorStop(0, 'rgba(250, 252, 255, 0.95)'); // near-white core
  gradient.addColorStop(0.4, 'rgba(242, 247, 253, 0.75)');
  gradient.addColorStop(1, 'rgba(228, 238, 250, 0)');    // faint cool edge -> transparent
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 16, 16);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

function createSnowflakes(scene: THREE.Scene): readonly THREE.Sprite[] {
  if (snowflakes.length > 0) teardownSnowflakes();
  const texture = createFlakeTexture();
  // One material per opacity bucket, all sharing the one texture.
  const materials = FLAKE_OPACITY_BUCKETS.map((opacity) => new THREE.SpriteMaterial({
    map: texture,
    transparent: true,
    opacity,
    blending: THREE.NormalBlending, // diffuse snow: never additive (see bucket note)
    depthWrite: false
  }));

  // Create individual snowflakes
  for (let i = 0; i < snowflakeCount; i++) {
    const snowflake = new THREE.Sprite(materials[i % materials.length]);

    // More varied size range for realistic snow
    const near = i >= snowflakeCount - NEAR_FLAKES;
    const sizeNorm = cosmeticRandom('snowParticles');
    const size = near ? 0.09 + sizeNorm * 0.18 : 0.1 + sizeNorm * 0.4;
    snowflake.scale.set(size, size, size);

    // Random positions in a box above the player
    resetSnowflakePosition(snowflake, { x: 0, y: 0, z: -40 });

    // Movement state (typed — see FlakeState) for realistic snow behaviour.
    const flake: FlakeState = {
      near,
      speed: (0.5 + cosmeticRandom('snowParticles') * 1.0) * snowflakeFallSpeed,
      wobble: 0.05 + cosmeticRandom('snowParticles') * 0.15,      // More natural wobble
      wobbleSpeed: 0.3 + cosmeticRandom('snowParticles') * 2.0,   // Varied wobble speeds
      wobblePos: cosmeticRandom('snowParticles') * Math.PI * 2,
      windFactor: 1 - (near ? 0.15 : 0.35) * sizeNorm,
      windVelocityX: 0,
      windVelocityZ: 0,
      windStreak: true,
    };
    const typedSnowflake: FlakeSprite = Object.assign(snowflake, { userData: flake });

    snowflakes.push(typedSnowflake);
  }
  snowfallBatch = snowBillboardsFor(scene);
  snowfallScene = scene;
  snowfallBatch.add(snowflakes, () => 0);
  // Detached handles remain inspectable by particle tests; they never submit
  // per-flake draws or participate in Object3D matrix traversal.
  return snowflakes.slice();
}

// Clear the module-level snowflake pool (dispose-audit teardown / dev-HMR). The pool is
// a module-level array, so on an embed/remount path that reuses this module instance,
// createSnowflakes() would append another snowfall on top of the previous (detached)
// sprites while updateSnowflakes() kept iterating the stale ones. Detach every sprite,
// then dispose each UNIQUE material/texture exactly once — the flakes share the few
// opacity-bucket materials (and one texture), so a per-sprite dispose would free the
// same resource hundreds of times. Self-contained so it does not depend on disposeGame's
// scene sweep order; the array is emptied so a later createSnowflakes() starts clean.
// Idempotent.
function teardownSnowflakes(scene?: THREE.Scene): void {
  if (scene && snowfallScene !== scene) return;
  snowfallBatch?.remove(snowflakes);
  snowfallBatch = null;
  snowfallScene = null;
  const mats = new Set<THREE.SpriteMaterial>();
  const texes = new Set<THREE.Texture>();
  for (const flake of snowflakes) {
    flake.parent?.remove(flake);
    mats.add(flake.material);
    if (flake.material.map) texes.add(flake.material.map);
  }
  for (const mat of mats) mat.dispose();
  for (const tex of texes) tex.dispose();
  snowflakes.length = 0;
}

function resetSnowflakePosition(snowflake: THREE.Sprite, playerPos: Vec3Like) {
  // Position snowflakes randomly in a box above the player
  snowflake.position.x = playerPos.x + (cosmeticRandom('snowParticles') * snowflakeSpread - snowflakeSpread/2);
  snowflake.position.z = playerPos.z + (cosmeticRandom('snowParticles') * snowflakeSpread - snowflakeSpread/2);
  snowflake.position.y = playerPos.y + cosmeticRandom('snowParticles') * snowflakeHeight;
}

/** Start and replay with airborne crystals over the actual start gate, already
 * travelling with the wind. The first frame should not wait for a drag ramp. */
function resetSnowflakes(playerPos: Vec3Like): void {
  const reduced = prefersReducedMotion();
  const wind = Wind.sample();
  for (const sprite of snowflakes) {
    const flake = sprite.userData;
    const coupling = reduced ? 0 : flake.windFactor ?? 1;
    flake.windVelocityX = wind.x * coupling;
    flake.windVelocityZ = wind.z * coupling;
    flake.windStreak = !reduced;
    flake.edgeFade = 1;
    flake.wobblePos = cosmeticRandom('snowParticles') * Math.PI * 2;
    const half = flake.near ? NEAR_HALF_WIDTH : snowflakeSpread / 2;
    const x = playerPos.x + (2 * cosmeticRandom('snowParticles') - 1) * half;
    const z = playerPos.z + (2 * cosmeticRandom('snowParticles') - 1) * half - (flake.near ? NEAR_AHEAD : 0);
    const ground = Mountains.getTerrainHeightUncached(x, z);
    const height = flake.near ? NEAR_HEIGHT : snowflakeHeight;
    sprite.position.set(x, ground + cosmeticRandom('snowParticles') * height, z);
  }
}

function updateSnowflakes(delta: number, playerPos: Vec3Like, _scene: THREE.Scene) {
  if (!Number.isFinite(delta) || delta <= 0) return;
  // Sample the shared wind once per frame (zero under reduced motion); each flake drifts
  // by it scaled by its own wind factor, so the whole snowfall leans the same way (#253).
  const wind = windDrift();
  const reducedMotion = prefersReducedMotion();
  snowflakes.forEach(snowflake => {
    const flake = snowflake.userData;
    // Apply falling movement
    snowflake.position.y -= flake.speed * delta;

    const phase = flake.wobblePos;
    flake.wobblePos += flake.wobbleSpeed * delta;
    if (!reducedMotion) {
      // Difference of offsets, not an accumulated velocity: bounded at every FPS.
      snowflake.position.x += (Math.sin(flake.wobblePos) - Math.sin(phase)) * flake.wobble;
      snowflake.position.z += (Math.cos(flake.wobblePos * 0.7) - Math.cos(phase * 0.7)) * flake.wobble * 0.5;
    }

    const windFactor = flake.windFactor ?? 1;
    flake.windStreak = !reducedMotion;
    if (reducedMotion || windFactor === 0) {
      flake.windVelocityX = flake.windVelocityZ = 0;
    } else {
      // Integrate dv/dt = response * (airVelocity - v) analytically for this
      // sample. Both distance and terminal velocity agree across frame rates.
      const response = 2.5 + windFactor * 2.5;
      const ease = -Math.expm1(-response * delta);
      const vx = flake.windVelocityX ?? 0, vz = flake.windVelocityZ ?? 0;
      const tx = wind.x * windFactor, tz = wind.z * windFactor;
      snowflake.position.x += tx * delta + (vx - tx) * ease / response;
      snowflake.position.z += tz * delta + (vz - tz) * ease / response;
      flake.windVelocityX = vx + (tx - vx) * ease;
      flake.windVelocityZ = vz + (tz - vz) * ease;
    }

    const p = snowflake.position;
    if (flake.near) {
      // Wrap at the edge instead of respawning in front of the lens. The
      // relative box moves downhill, the velocity inside it stays wind-only.
      const span = 2 * NEAR_HALF_WIDTH;
      p.x -= span * Math.floor((p.x - playerPos.x + NEAR_HALF_WIDTH) / span);
      p.z -= span * Math.floor((p.z - playerPos.z + NEAR_AHEAD + NEAR_HALF_WIDTH) / span);
      const ground = Mountains.getTerrainHeightUncached(p.x, p.z);
      p.y -= NEAR_HEIGHT * Math.floor((p.y - ground) / NEAR_HEIGHT);
      // Hide the wrap while the volume moves across the slope.
      const margin = Math.min(NEAR_HALF_WIDTH - Math.abs(p.x - playerPos.x),
        NEAR_HALF_WIDTH - Math.abs(p.z - playerPos.z + NEAR_AHEAD),
        p.y - ground, NEAR_HEIGHT - (p.y - ground));
      flake.edgeFade = THREE.MathUtils.smoothstep(margin, 0, 2);
    } else {
      // Keep moving particles out of the gameplay height cache (#401).
      const ground = Mountains.getTerrainHeightUncached(p.x, p.z);
      if (p.y < ground || Math.hypot(p.x - playerPos.x, p.z - playerPos.z) > snowflakeSpread) {
        resetSnowflakePosition(snowflake, playerPos);
      }
    }
  });
}

/** Soft near-white radial puff — the base ski-spray mist. */
function createSplashPuffTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  const gradient = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  gradient.addColorStop(0, 'rgba(250, 252, 255, 0.95)'); // near-white core
  gradient.addColorStop(0.3, 'rgba(244, 249, 254, 0.8)');
  gradient.addColorStop(0.7, 'rgba(236, 244, 252, 0.5)');
  gradient.addColorStop(1, 'rgba(226, 237, 249, 0)');    // faint cool edge
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, 32, 32);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/** A second, irregular puff (a few overlapping soft blobs). Ski spray is an aggregate
 *  powder mist, so this replaces the old star/crystal texture that read as one giant
 *  snow crystal. */
function createSplashClumpTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 32;
  canvas.height = 32;
  const ctx = canvas.getContext('2d')!;
  // Overlapping off-centre blobs -> an uneven, clumpy mist silhouette.
  const blobs: Array<[number, number, number, number]> = [
    [14, 15, 11, 0.85], // [cx, cy, radius, core alpha]
    [21, 12, 7, 0.6],
    [11, 21, 6, 0.55],
    [20, 21, 5, 0.5]
  ];
  for (const [cx, cy, r, a] of blobs) {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    g.addColorStop(0, `rgba(248, 251, 255, ${a})`);
    g.addColorStop(0.6, `rgba(240, 246, 253, ${a * 0.55})`);
    g.addColorStop(1, 'rgba(230, 240, 250, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 32, 32);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

// Create a snow splash particle system for ski effects
function createSnowSplash(): SnowSplash {
  const texture = createSplashPuffTexture();
  const texture2 = createSplashClumpTexture();

  // Sprite-shaped CPU state preserves the simulation/test seam. The live scene
  // renders these through the same sorted billboard batch as the snowfall.
  const splashParticles: SplashSprite[] = [];
  const particleCount = 250; // Increased for more dramatic effect

  // Base materials the pool clones from. NormalBlending like the flakes and the
  // avalanche powder — additive spray washed out to invisible over bright snow and
  // glowed cyan against dark trees. The pool DOES keep one material per sprite
  // (cloned once here, never per frame): unlike the flakes' static opacity buckets,
  // the splash animates `material.opacity`/`rotation` per particle over its lifetime,
  // and the billboard batch reads those values into per-instance attributes. The
  // two textures above are the shared resources; no per-particle draw is issued.
  const materials = [
    new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false
    }),
    new THREE.SpriteMaterial({
      map: texture2,
      transparent: true,
      blending: THREE.NormalBlending,
      depthWrite: false
    })
  ];

  // Create individual particles
  for (let i = 0; i < particleCount; i++) {
    // Randomly choose between the two texture types
    const materialIndex = cosmeticRandom('snowParticles') > 0.3 ? 0 : 1;
    const particle = new THREE.Sprite(materials[materialIndex]!.clone());
    particle.visible = false;
    
    // Start with zero size (invisible)
    particle.scale.set(0, 0, 0);
    
    // Store particle-specific data
    const state: SplashState = {
      active: false,
      lifetime: 0,
      maxLifetime: 0,
      xSpeed: 0,
      ySpeed: 0,
      zSpeed: 0,
      size: 0, // Store base size
      rotationSpeed: (cosmeticRandom('snowParticles') - 0.5) * 0.8, // Add rotation for some particles
      type: materialIndex // Remember texture type
    };
    
    // Add to tracking array
    const typedParticle: SplashSprite = Object.assign(particle, { userData: state });
    splashParticles.push(typedParticle);
  }
  
  return {
    particles: splashParticles,
    particleCount,
    nextParticle: 0,
    batched: true,
  };
}

/** Clear the reused pool on a new run, including any banked emission tick. */
function resetSnowSplash(splash: SnowSplash | null): void {
  if (!splash) return;
  splash.emitTicks = 0;
  for (const particle of splash.particles) {
    particle.userData.active = false;
    particle.visible = false;
    particle.scale.set(0, 0, 0);
  }
  splash.nextParticle = 0;
}

/** Detached CPU handles are not reachable by the scene-resource sweep. Release
 * their owned materials/textures and unregister them from the shared batch. */
function teardownSnowSplash(splash: SnowSplash | null): void {
  if (!splash) return;
  resetSnowSplash(splash);
  splash.batch?.remove(splash.particles);
  delete splash.batch;
  const materials = new Set<THREE.SpriteMaterial>();
  const textures = new Set<THREE.Texture>();
  for (const particle of splash.particles) {
    particle.removeFromParent();
    materials.add(particle.material);
    if (particle.material.map) textures.add(particle.material.map);
  }
  for (const material of materials) material.dispose();
  for (const texture of textures) texture.dispose();
  splash.particles.length = 0;
  splash.particleCount = 0;
}

/** Match the depth of the touchdown plume to impact normal to the slope.
 * Keep the grade cue, including a small ungraded plume for hard terrain landings. */
export function landingSpray(grade: LandingQuality | null, force: number): number {
  if (grade === 'wipeout') return 0; // crash debris takes over
  const impact = Number.isFinite(force) ? THREE.MathUtils.clamp((force - 3) / 18, 0, 1) : 0;
  if (grade === null) return 0.65 * impact;
  const base = grade === 'sketchy' ? 0.7 : grade === 'ok' ? 0.4 : 0.22;
  return base + impact * 0.3;
}

// SkiContacts.sample has already updated the tail matrices. Project each ski's
// +Z axis onto the horizontal plane so a braking wedge opens both fans. The
// position-only rig falls back to the rider's heading.
function launchSpray(state: SplashState, tail: THREE.Object3D | undefined,
  sin: number, cos: number, side: number, back: number, velocity: PlanarVelocity): void {
  const axis = tail?.matrixWorld.elements;
  if (axis) {
    const length = Math.hypot(axis[8], axis[10]);
    if (length > 1e-6) {
      sin = axis[8] / length;
      cos = axis[10] / length;
    }
  }
  state.xSpeed = side * cos - back * sin + velocity.x * 0.2;
  state.zSpeed = -side * sin - back * cos + velocity.z * 0.2;
}

/** Advance ski spray and optionally kick up a landing burst (0 to 1). */
function updateSnowSplash(splash: SnowSplash | null, delta: number, snowman: THREE.Object3D, velocity: PlanarVelocity, isInAir: boolean, scene: THREE.Scene, landingBurst?: number) {
  // Early return if not initialized
  if (!splash || !splash.particles || splash.particles.length === 0) return;
  if (splash.batched && !splash.batch) {
    splash.batch = snowBillboardsFor(scene);
    splash.batch.add(splash.particles, (particle) => particle.userData.type === 0 ? 1 : 2);
  }
  
  // Calculate current speed
  const speed = Math.sqrt(velocity.x * velocity.x + velocity.z * velocity.z);

  // Wind advection for the spray (issue #253): the kicked-up snow blows downwind as it
  // hangs in the air. Sampled once per frame; zero under reduced motion.
  const wind = windDrift();

  // Integrate drag and gravity over the frame, including slow render frames.
  const drag = Math.exp(-0.2 * delta);
  const travel = (1 - drag) / 0.2;
  splash.particles.forEach(particle => {
    if (!particle.userData.active) return;
    
    // Decrease lifetime
    particle.userData.lifetime -= delta;
    
    // Deactivate if lifetime is over
    if (particle.userData.lifetime <= 0) {
      particle.userData.active = false;
      particle.visible = false; // zero scale alone still submits a Sprite draw
      particle.scale.set(0, 0, 0); // Make invisible
      return;
    }
    
    // Move particle
    particle.position.x += particle.userData.xSpeed * travel;
    particle.position.y += (particle.userData.ySpeed - 6 * delta) * delta;
    particle.position.z += particle.userData.zSpeed * travel;

    // Drift the airborne spray downwind (#253).
    particle.position.x += wind.x * SPLASH_WIND * delta;
    particle.position.z += wind.z * SPLASH_WIND * delta;

    // One gravity value avoids drawing from the emission RNG per render frame.
    particle.userData.ySpeed -= 12 * delta;
    
    // Apply slight air resistance/drag
    particle.userData.xSpeed *= drag;
    particle.userData.zSpeed *= drag;
    
    // Fade out based on lifetime with improved curve
    const lifeRatio = particle.userData.lifetime / particle.userData.maxLifetime;
    // Use cubic ease-out for more natural fade
    const opacity = lifeRatio < 0.3 ? lifeRatio * 3 * lifeRatio : lifeRatio;
    particle.material.opacity = opacity * 0.95;
    
    // Apply rotation if this particle has rotation
    if (particle.userData.rotationSpeed) {
      particle.material.rotation += particle.userData.rotationSpeed * delta;
    }
    
    // Fine mist blooms as it fades. Heavier clumps stay compact and settle.
    const scaleRatio = particle.userData.type === 0 ? 1.5 - lifeRatio * 0.5 : 0.2 + lifeRatio * 0.8;
    const size = particle.userData.size * scaleRatio;
    particle.scale.set(size, size, size);
  });
  
  const moving = !isInAir && speed > 1.3;
  if (!moving) splash.emitTicks = 0; // no phantom backlog on touchdown
  if (!moving && !landingBurst) return;
  const contacts = splash.contacts ??= new SkiContacts();
  const hasSkis = contacts.sample(snowman);
  const sin = Math.sin(snowman.rotation.y), cos = Math.cos(snowman.rotation.y);
  const rider: SnowmanUserData | undefined = snowman.userData;
  const parts = hasSkis ? rider?.parts : undefined;
  if (moving) {
    // Positive roll weights the outside (local +X) ski. Use the displayed
    // edge through a reversal. On flatter skis, lateral slip sets the bias.
    const edge = THREE.MathUtils.clamp((rider?.leftSki?.rotation.z ?? 0) / 0.52, -1, 1);
    const slip = (velocity.x * cos - velocity.z * sin) / speed;
    const bias = edge + slip * (1 - Math.abs(edge));
    const brake = rider?.technique === 'snowplow' ? 0.35 + 0.65 * (rider.plowCharge ?? 0) : 0;
    const load = Math.min(1, Math.abs(slip) + brake + 0.45 * Math.abs(edge));
    const emissionChance = Math.min(1, 0.7 + speed / 16 + load * 0.8);
    // A bounded 60 Hz accumulator per pool. Preserve fractional ticks at high
    // refresh rates and cap catch-up after a stall. More pressure widens the
    // fan without adding a second particle pool or draw call.
    splash.emitTicks = Math.min((splash.emitTicks ?? 0) + delta * 60, 4);
    while (splash.emitTicks >= 1 - 1e-10) {
      splash.emitTicks = Math.max(0, splash.emitTicks - 1);
      if (cosmeticRandom('snowParticles') >= emissionChance) continue;
      // Choose which ski to emit from (or both at high speeds)
      const emitBoth = speed > 7 || cosmeticRandom('snowParticles') < 0.8; // Increased chance for both
      const emitLeft = emitBoth || cosmeticRandom('snowParticles') < 0.5;
      const emitRight = emitBoth || !emitLeft;
      
      const particlesToEmit = Math.floor(1 + Math.min(speed / 8, 2) + load * 3);
      
      // Emit particles
      for (let i = 0; i < particlesToEmit; i++) {
        // Get next available particle
        let nextIdx = splash.nextParticle;
        const maxTries = splash.particleCount;
        let tries = 0;
        
        // Find an inactive particle
        while (splash.particles[nextIdx]!.userData.active && tries < maxTries) {
          nextIdx = (nextIdx + 1) % splash.particleCount;
          tries++;
        }
        
        // Update next particle index
        splash.nextParticle = (nextIdx + 1) % splash.particleCount;
        
        if (tries >= maxTries) break; // the whole pool is occupied
        const particle = splash.particles[nextIdx]!;
        const left = emitLeft && (!emitRight || nextIdx % 2 === 0);
        const contact = left ? contacts.left : contacts.right;
        const x = contact.x + (cosmeticRandom('snowParticles') - 0.5) * 0.30;
        const z = contact.z + (cosmeticRandom('snowParticles') - 0.5) * 0.30;
        const y = hasSkis ? Mountains.getTerrainHeightUncached(x, z) : contact.y;
        particle.position.x = x;
        particle.position.y = y + 0.04 + cosmeticRandom('snowParticles') * 0.12;
        particle.position.z = z;

        const sign = left ? -1 : 1;
        const pressure = THREE.MathUtils.clamp(load + sign * bias * 0.55, 0, 1);
        const side = sign * (1.2 + pressure * 4 + cosmeticRandom('snowParticles') * speed / 5);
        const back = 0.8 + cosmeticRandom('snowParticles') * 2;
        launchSpray(particle.userData, left ? parts?.leftSkiTail : parts?.rightSkiTail,
          sin, cos, side, back, velocity);
        particle.userData.ySpeed = 1.1 + pressure * 2 + cosmeticRandom('snowParticles') * speed / 5;

        const baseSize = 0.45 + Math.min(speed / 32, 0.65) + pressure * 0.75;
        particle.userData.size = baseSize * (1 + cosmeticRandom('snowParticles') * 0.6);

        // Set initial scale
        particle.scale.set(
          particle.userData.size,
          particle.userData.size,
          particle.userData.size
        );
        
        // Set higher opacity for better visibility
        particle.material.opacity = 0.9 + cosmeticRandom('snowParticles') * 0.1;
        
        // Short-lived powder keeps room in the pool for braking and impacts.
        particle.userData.maxLifetime = 0.5 + cosmeticRandom('snowParticles') * 0.4;
        particle.userData.lifetime = particle.userData.maxLifetime;
        particle.userData.active = true;
        particle.visible = true;
        
        // Add to scene if not already added
        if (!splash.batched && !particle.parent) {
          scene.add(particle);
        }
      }
    }
  }

  // Split the touchdown burst outward from both edges instead of crossing
  // two radial puffs through the skier.
  if (landingBurst && landingBurst > 0) {
    const burstCount = Math.floor(6 + landingBurst * 16);
    for (let i = 0; i < burstCount; i++) {
      let nextIdx = splash.nextParticle;
      let tries = 0;
      while (splash.particles[nextIdx]!.userData.active && tries < splash.particleCount) {
        nextIdx = (nextIdx + 1) % splash.particleCount;
        tries++;
      }
      splash.nextParticle = (nextIdx + 1) % splash.particleCount;
      if (tries >= splash.particleCount) break;
      const particle = splash.particles[nextIdx]!;

      // Two small fans from the contact patches. Keep the touchdown burst
      // on the slope even when one ski is higher than the other.
      const left = i % 2 === 0;
      const contact = left ? contacts.left : contacts.right;
      const ang = (i / burstCount) * Math.PI * 2 + cosmeticRandom('snowParticles') * 0.5;
      const ringR = 0.04 + cosmeticRandom('snowParticles') * 0.20;
      const x = contact.x + Math.cos(ang) * ringR;
      const z = contact.z + Math.sin(ang) * ringR;
      const y = hasSkis ? Mountains.getTerrainHeightUncached(x, z) : contact.y;
      particle.position.x = x;
      particle.position.y = y + 0.05 + cosmeticRandom('snowParticles') * 0.15;
      particle.position.z = z;

      const kick = 2.5 + landingBurst * 5;
      const side = (left ? -1 : 1) * kick * (0.45 + cosmeticRandom('snowParticles') * 0.65);
      const back = kick * (0.1 + cosmeticRandom('snowParticles') * 0.8);
      launchSpray(particle.userData, left ? parts?.leftSkiTail : parts?.rightSkiTail,
        sin, cos, side, back, velocity);
      particle.userData.ySpeed = 2 + landingBurst * 3 * cosmeticRandom('snowParticles');

      particle.userData.size = 1.1 + landingBurst * 1.2 * cosmeticRandom('snowParticles');
      particle.scale.set(particle.userData.size, particle.userData.size, particle.userData.size);
      particle.material.opacity = 0.85 + cosmeticRandom('snowParticles') * 0.15;
      particle.userData.maxLifetime = 0.5 + landingBurst * 0.6 + cosmeticRandom('snowParticles') * 0.3;
      particle.userData.lifetime = particle.userData.maxLifetime;
      particle.userData.active = true;
      particle.visible = true;
      if (!splash.batched && !particle.parent) scene.add(particle);
    }
  }
}

// Export utility functions and classes
// We leverage the Mountains export from mountains.js and add our own.
// `Mountains` and `Trees` are read from the ES-module imports above, so this
// object literal must evaluate after those modules — guaranteed by main.js's
// import order (and by the static imports at the top of this file).
export const Snow = {
  // Mountain features are now imported from mountains.js
  // For backward compatibility, provide the same API via delegation
  SimplexNoise: Mountains.SimplexNoise,
  getTerrainHeight: Mountains.getTerrainHeight,
  getTerrainGradient: Mountains.getTerrainGradient,
  getDownhillDirection: Mountains.getDownhillDirection,
  createTerrain: Mountains.createTerrain,
  setTerrainCorridor: Mountains.setTerrainCorridor,
  setTerrainKickers: Mountains.setTerrainKickers,
  createTree: Trees.createTree,
  createRock: Mountains.createRock,
  addTrees: Trees.addTrees,
  addRocks: Mountains.addRocks,
  addBranchesAtLayer: Trees.addBranchesAtLayer,
  addSnowCaps: Trees.addSnowCaps,
  // Wind sway for the instanced forest (issue #253) — advanced/rewound by the main loop
  // alongside the snow drift, so the whole scene reads one wind clock.
  updateTreeWind: Trees.updateWind,
  resetTreeWind: Trees.resetWind,
  debugHeightMap: Mountains.debugHeightMap,
  heightMap: Mountains.heightMap,
  
  // Snow effects (snowman code moved to snowman.js)
  createSnowflakes,
  resetSnowflakes,
  updateSnowflakes,
  teardownSnowflakes,
  createSnowSplash,
  resetSnowSplash,
  teardownSnowSplash,
  updateSnowSplash
};

// Snow is imported directly by snowglider.js, and the browser tests import it as
// `Snow as Utils` (issue #84). Mountains/Trees are read via the ES-module imports
// at the top of this file.
