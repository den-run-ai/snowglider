// tree-shed.ts — gust-driven snow shedding off laden trees (issue #253, Phase B).
//
// The forest carries a per-tree snow load (see the load registry in
// src/mountains/trees.ts): laden trees sway damped and bow under the weight. This
// module makes that load DYNAMIC — when a strong gust arrives, the most laden trees
// near the player dump their snow (a soft powder puff bursts off the crown, the
// shelves visibly shrink, the branches spring back up) and then re-laden slowly as
// the snowfall settles back in. update() returns the frame's shed events so the
// caller can voice them (Sfx.treeShed) without this module knowing about audio.
//
// DESIGN CONSTRAINTS (mirroring wind.ts / snowtracks.ts / the sway in trees.ts):
//   - **Cosmetic only.** Loads drive shader attributes and sprites; collision
//     (treePositions) and the physics kernel are never touched, so the grounded
//     no-input baseline (docs/PHYSICS.md §6) stays byte-identical.
//   - **Deterministic.** Shedding keys off the shared Wind field's gust cycle (a
//     seeded clock), target selection is a pure sort, and the puff jitter draws from
//     a private xorshift — this module never calls the global Math.random, so
//     seeded placement streams and screenshot reproducibility are unaffected.
//   - **Headless-safe.** No DOM requirement: the puff pool is guarded on `document`
//     (like the avalanche powder), so Node tests drive the load dynamics directly.
//   - **Reduced-motion aware.** Under prefers-reduced-motion the whole system is
//     inert: loads stay at their static base, no puffs burst.
//
// AVALANCHE FRONT. A running slide is a second trigger: as its leading edge reaches a
// tree, the tree shudders and dumps its snow. update() takes the slide as an optional
// read-only `SlideFront`; the same load/puff machinery does the rest, so the slide
// visibly tears through the forest instead of passing through it untouched.
import * as THREE from 'three';
import { snowBillboardsFor, type SnowBillboards } from './snow-billboards.js';
import { Wind } from './wind.js';
import { Trees } from './trees.js';
import type { TreePosition } from './trees.js';

/** One shed this frame: where it happened and how far from the player (for audio). */
export interface ShedEvent {
  x: number;
  z: number;
  distance: number;
}

/** The leading edge of a running avalanche, as the shedding front reads it. Both are
 *  cosmetic reads of the boulder positions; AvalancheSystem implements them. */
export interface SlideFront {
  /** Most downhill boulder z; Infinity while no slide is running. */
  getFrontZ(): number;
  /** True when any boulder is within `radius` (horizontal) of (x, z). */
  reaches(x: number, z: number, radius: number): boolean;
}

/** Tunables; configure() lets tests (and future difficulty tiers) retune them. */
export interface TreeShedConfig {
  /** Gust factor (Wind.gust(), 0..1) whose upward crossing triggers a shed check. */
  gustEdge: number;
  /** Field strength (Wind.strength(), 0..1) floor: light winds never shed. */
  minStrength: number;
  /** Trees below this load have nothing worth dumping. */
  minLoad: number;
  /** World-unit radius around the player eligible to shed (the audible/visible band). */
  radius: number;
  /** How many trees a single gust can strip. */
  maxTrees: number;
  /** Seconds between shed events (a gust front, not a machine gun). */
  cooldown: number;
  /** Fraction of the load that survives a shed (branches keep a dusting). */
  keep: number;
  /** Load units/s the dump sheds at (fast: the visible spring-back). */
  shedRate: number;
  /** Load units/s the snowfall re-ladens at (slow: ~1.5 min back to base). */
  reloadRate: number;
}

const DEFAULT_CONFIG: TreeShedConfig = {
  gustEdge: 0.78,
  minStrength: 0.55,
  minLoad: 0.45,
  radius: 42,
  maxTrees: 3,
  cooldown: 2.0,
  keep: 0.22,
  shedRate: 1.6,
  reloadRate: 1 / 90
};

const MAX_DT = 0.1;           // clamp a hitch frame so loads can't teleport
const PUFF_POOL_SIZE = 18;    // round-robin sprite pool (2-3 puffs per shed tree)
const PUFF_LIFE = 1.5;        // seconds a puff billows before it's reclaimed
const PROXIMITY_RADIUS = 24;  // world units the rustle bed "hears" trees within
const PROXIMITY_SATURATION = 5; // ~this many close trees = a full forest around you

// --- Avalanche front ---------------------------------------------------------------
// A tree reacts a moment BEFORE the snow reaches it (the air blast a slide pushes
// ahead), so the shudder and the dump play out in clear air at the edge of the
// powder wall instead of hidden inside it.
const FRONT_LEAD = 8;          // m ahead of the leading boulder a tree starts to react
const FRONT_DEPTH = 14;        // m behind the leading edge still counted as "just hit"
const FRONT_REACH = 9.5;       // m from a boulder that counts as the slide reaching a tree
const FRONT_RADIUS = 75;       // m from the player beyond which a strike is not staged
const FRONT_INTERVAL = 0.2;    // s between staged strikes (the 18-puff pool's budget)
const FRONT_MIN_LOAD = 0.1;    // below this a tree only shudders: nothing left to dump
const FRONT_BURST = 1.6;       // a slide strike throws a bigger cloud than a gust
const SHAKE_TIME = 0.7;        // s a struck tree shudders for
const SHAKE_RATE = 34;         // rad/s of the shudder (about 5.4 Hz)
const SHAKE_AMOUNT = 0.3;      // load units the shudder swings the canopy by

const clamp01 = (n: number): number => (n < 0 ? 0 : n > 1 ? 1 : n);
const finite = (n: number, fallback = 0): number => (Number.isFinite(n) ? n : fallback);

// --- Pure helpers (exported for the headless Node tests) --------------------------

/** True when the gust factor crosses `threshold` upward between two samples — the
 *  moment a gust front ARRIVES, which is when real trees dump their snow. */
export function gustRisingEdge(prev: number, cur: number, threshold: number): boolean {
  return Number.isFinite(prev) && Number.isFinite(cur) && prev < threshold && cur >= threshold;
}

/** Options for {@link selectShedTargets}; mirrors the relevant config subset. */
export interface ShedSelectOptions {
  radius: number;
  maxTrees: number;
  minLoad: number;
}

/** Pick which trees a gust strips: the most laden trees within `radius` of the
 *  player (ties broken by distance, then index — fully deterministic). Pure. */
export function selectShedTargets(
  positions: readonly TreePosition[],
  loads: ArrayLike<number>,
  px: number,
  pz: number,
  opts: ShedSelectOptions
): number[] {
  const r2 = opts.radius * opts.radius;
  const count = Math.min(positions.length, loads.length);
  const candidates: Array<{ i: number; load: number; d2: number }> = [];
  for (let i = 0; i < count; i++) {
    const load = loads[i]!;
    if (!(load >= opts.minLoad)) continue;
    const t = positions[i]!;
    const dx = t.x - px;
    const dz = t.z - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 > r2) continue;
    candidates.push({ i, load, d2 });
  }
  candidates.sort((a, b) => (b.load - a.load) || (a.d2 - b.d2) || (a.i - b.i));
  return candidates.slice(0, opts.maxTrees).map(c => c.i);
}

/**
 * Which tree the slide front strikes next: the unstruck tree nearest the player that
 * the slide has just reached. Pure apart from `struck`, which it marks for trees the
 * front has already left behind or that are too far to stage, so each tree is
 * considered once per slide. Returns -1 when no tree is being reached right now.
 */
export function selectFrontStrike(
  positions: readonly TreePosition[],
  struck: Uint8Array,
  front: SlideFront,
  px: number,
  pz: number
): number {
  const frontZ = front.getFrontZ();
  if (!Number.isFinite(frontZ)) return -1;
  const count = Math.min(positions.length, struck.length);
  let best = -1;
  let bestD2 = Infinity;
  for (let i = 0; i < count; i++) {
    if (struck[i]) continue;
    const t = positions[i]!;
    if (t.z < frontZ - FRONT_LEAD) continue;   // still downhill of the slide: not yet
    if (t.z > frontZ + FRONT_DEPTH) {          // the front is long past it
      struck[i] = 1;
      continue;
    }
    if (!front.reaches(t.x, t.z, FRONT_REACH)) continue; // beside the slide, so far
    const dx = t.x - px;
    const dz = t.z - pz;
    const d2 = dx * dx + dz * dz;
    if (d2 > FRONT_RADIUS * FRONT_RADIUS) {
      struck[i] = 1;
      continue;
    }
    if (d2 < bestD2) {
      best = i;
      bestD2 = d2;
    }
  }
  return best;
}

/** The canopy load a shuddering tree shows `elapsed` seconds into its shake: the
 *  real load plus a decaying wobble. Pure; clamps to the load range. */
export function shudderLoad(load: number, elapsed: number): number {
  if (!(elapsed >= 0) || elapsed >= SHAKE_TIME) return clamp01(finite(load));
  const decay = 1 - elapsed / SHAKE_TIME;
  return clamp01(finite(load) + SHAKE_AMOUNT * Math.sin(elapsed * SHAKE_RATE) * decay);
}

/** How much forest surrounds (x, z), 0..1: closer trees weigh more, saturating at a
 *  handful of close trees. Feeds the needle-rustle bed's gain (sfx.ts) — skiing a
 *  tight glade rustles, an open bowl doesn't. Pure and cheap (one pass). */
export function forestProximityAt(
  positions: readonly TreePosition[] | null | undefined,
  x: number,
  z: number,
  radius = PROXIMITY_RADIUS
): number {
  if (!positions || positions.length === 0 || !(radius > 0)) return 0;
  const r2 = radius * radius;
  let sum = 0;
  for (const t of positions) {
    const dx = t.x - x;
    const dz = t.z - z;
    const d2 = dx * dx + dz * dz;
    if (d2 >= r2) continue;
    sum += 1 - Math.sqrt(d2) / radius;
    if (sum >= PROXIMITY_SATURATION) return 1;
  }
  return sum / PROXIMITY_SATURATION;
}

// --- The live system ---------------------------------------------------------------

interface Puff {
  sprite: THREE.Sprite;
  life: number;       // seconds remaining; <= 0 means free
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
  grow: number;       // scale units/s the puff expands at
  peakOpacity: number;
}

export const TreeShed = (function() {
  let config: TreeShedConfig = { ...DEFAULT_CONFIG };

  // Per-tree dynamics, indexed like treePositions / the trees.ts load registry.
  let loads: Float32Array | null = null;
  let targets: Float32Array | null = null;
  let baseLoads: Float32Array | null = null;
  let dumping: Uint8Array | null = null;
  // Avalanche front: which trees this slide has already dealt with, and the seconds
  // of shudder each struck tree has left.
  let struck: Uint8Array | null = null;
  let shake: Float32Array | null = null;
  let frontCooldown = 0;
  const active = new Set<number>(); // trees currently dumping, shuddering or recovering
  let registryVersion = -1;
  let prevGust = 0;
  let cooldown = 0;

  // Private deterministic RNG for cosmetic puff jitter AND for the uuid draws three
  // makes while the pool is built — this module must never advance the global
  // Math.random stream (the verification harnesses seed and baseline it). xorshift32.
  let rngState = 0x9e3779b9;
  function rng(): number {
    rngState ^= rngState << 13;
    rngState ^= rngState >>> 17;
    rngState ^= rngState << 5;
    return (rngState >>> 0) / 0x100000000;
  }

  // Puff pool (lazy; requires a document for the radial-gradient texture).
  let puffTexture: THREE.CanvasTexture | null = null;
  let puffMaterialTemplate: THREE.SpriteMaterial | null = null;
  let puffs: Puff[] = [];
  let puffNext = 0;
  let puffBatch: SnowBillboards | null = null;
  let puffScene: THREE.Scene | null = null;

  function prefersReducedMotion(): boolean {
    return typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function ensurePuffPool(): boolean {
    if (puffs.length > 0) return true;
    if (typeof document === 'undefined') return false;
    const savedRandom = Math.random;
    Math.random = rng; // stream-neutral: textures/materials/sprites mint uuids
    try {
      if (!puffTexture) {
        const size = 64;
        const canvas = document.createElement('canvas');
        canvas.width = canvas.height = size;
        const ctx = canvas.getContext('2d');
        if (!ctx || typeof ctx.createRadialGradient !== 'function') return false;
        const grad = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
        grad.addColorStop(0, 'rgba(250, 252, 255, 0.9)');
        grad.addColorStop(0.55, 'rgba(240, 246, 253, 0.42)');
        grad.addColorStop(1, 'rgba(235, 242, 250, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, size, size);
        puffTexture = new THREE.CanvasTexture(canvas);
        puffTexture.colorSpace = THREE.SRGBColorSpace;
      }
      if (!puffMaterialTemplate) {
        puffMaterialTemplate = new THREE.SpriteMaterial({
          map: puffTexture,
          transparent: true,
          opacity: 0,
          depthWrite: false
        });
      }
      for (let i = 0; i < PUFF_POOL_SIZE; i++) {
        const sprite = new THREE.Sprite(puffMaterialTemplate.clone());
        sprite.visible = false;
        sprite.name = 'treeShedPuff';
        puffs.push({ sprite, life: 0, maxLife: PUFF_LIFE, vx: 0, vy: 0, vz: 0, grow: 0, peakOpacity: 0 });
      }
    } finally {
      Math.random = savedRandom;
    }
    return true;
  }

  function spawnPuffs(scene: THREE.Scene, tree: TreePosition, load: number, burst = 1): void {
    if (!ensurePuffPool()) return;
    if (puffScene !== scene) {
      const sprites = puffs.map((puff) => puff.sprite);
      puffBatch?.remove(sprites);
      puffBatch = snowBillboardsFor(scene);
      puffBatch.add(sprites, () => 4);
      puffScene = scene;
    }
    const wv = Wind.vector();
    const scale = tree.scale || 1.0;
    const crownY = tree.y + (5.5 + 3.5 * rng()) * scale; // upper canopy band
    const count = 2 + (load > 0.7 ? 1 : 0);
    for (let n = 0; n < count; n++) {
      const puff = puffs[puffNext]!;
      puffNext = (puffNext + 1) % puffs.length;
      const s = puff.sprite;
      s.position.set(
        tree.x + (rng() - 0.5) * 1.6 * scale,
        crownY - n * 1.1 * scale,
        tree.z + (rng() - 0.5) * 1.6 * scale
      );
      const startScale = (1.4 + rng() * 0.8) * scale * burst;
      s.scale.set(startScale, startScale * 0.85, 1);
      s.visible = true;
      puff.life = puff.maxLife = PUFF_LIFE * (0.8 + rng() * 0.4);
      // Falling snow dust: drops with a touch of the wind that knocked it loose.
      puff.vx = wv.x * 0.35 + (rng() - 0.5) * 0.6;
      puff.vy = -(1.0 + rng() * 0.8);
      puff.vz = wv.z * 0.35 + (rng() - 0.5) * 0.6;
      puff.grow = (2.2 + rng() * 1.2) * scale * burst;
      puff.peakOpacity = Math.min(0.85, (0.28 + 0.32 * clamp01(load)) * (burst > 1 ? 1.3 : 1));
      (s.material).opacity = 0;
    }
  }

  function advancePuffs(dt: number): void {
    for (const puff of puffs) {
      if (puff.life <= 0) continue;
      puff.life -= dt;
      const s = puff.sprite;
      if (puff.life <= 0) {
        s.visible = false;
        (s.material).opacity = 0;
        continue;
      }
      s.position.x += puff.vx * dt;
      s.position.y += puff.vy * dt;
      s.position.z += puff.vz * dt;
      s.scale.x += puff.grow * dt;
      s.scale.y += puff.grow * 0.85 * dt;
      // Quick bloom, long dissolve.
      const t = 1 - puff.life / puff.maxLife;
      const envelope = t < 0.15 ? t / 0.15 : 1 - (t - 0.15) / 0.85;
      (s.material).opacity = puff.peakOpacity * Math.max(0, envelope);
    }
  }

  function hidePuffs(): void {
    for (const puff of puffs) {
      puff.life = 0;
      puff.sprite.visible = false;
      (puff.sprite.material).opacity = 0;
      puff.sprite.removeFromParent();
    }
  }

  /** Re-sync the per-tree dynamics with a (re)built forest's load registry. */
  function syncRegistry(version: number, base: readonly number[]): void {
    registryVersion = version;
    loads = Float32Array.from(base);
    targets = Float32Array.from(base);
    baseLoads = Float32Array.from(base);
    dumping = new Uint8Array(base.length);
    struck = new Uint8Array(base.length);
    shake = new Float32Array(base.length);
    frontCooldown = 0;
    active.clear();
    cooldown = 0;
    hidePuffs(); // a rebuilt forest orphans in-flight puffs (and maybe their scene)
  }

  /** Advance the dump/recover dynamics for the trees that are off their base load. */
  function advanceLoads(dt: number): void {
    if (!loads || !targets || !baseLoads || !dumping) return;
    for (const i of active) {
      // A struck tree shudders: the canopy shows its load plus a decaying wobble,
      // while `loads` keeps the true value the dump and reload integrate.
      const shaking = shake !== null && shake[i]! > 0;
      if (shaking) shake![i] = Math.max(0, shake![i]! - dt);
      const elapsed = shaking ? SHAKE_TIME - shake![i]! : SHAKE_TIME;
      if (dumping[i]) {
        const next = Math.max(targets[i]!, loads[i]! - config.shedRate * dt);
        loads[i] = next;
        Trees.setTreeLoad(i, shaking ? shudderLoad(next, elapsed) : next);
        if (next <= targets[i]! + 1e-4) dumping[i] = 0;
      } else {
        const base = baseLoads[i]!;
        const next = Math.min(base, loads[i]! + config.reloadRate * dt);
        loads[i] = next;
        Trees.setTreeLoad(i, shaking ? shudderLoad(next, elapsed) : next);
        if (next >= base - 1e-4 && !(shake !== null && shake[i]! > 0)) active.delete(i);
      }
    }
  }

  /** The slide front reaches a tree: shudder it, dump its snow, throw a cloud. */
  function strikeTree(
    i: number, tree: TreePosition, playerPos: { x: number; z: number },
    scene: THREE.Scene | null | undefined, events: ShedEvent[]
  ): void {
    if (!loads || !targets || !dumping || !struck || !shake) return;
    struck[i] = 1;
    shake[i] = SHAKE_TIME;
    active.add(i);
    const load = loads[i]!;
    if (load < FRONT_MIN_LOAD) return; // bare tree: it shudders, with nothing to throw
    targets[i] = Math.min(targets[i]!, load * config.keep);
    dumping[i] = 1;
    if (scene) spawnPuffs(scene, tree, Math.max(load, 0.75), FRONT_BURST);
    events.push({
      x: tree.x,
      z: tree.z,
      distance: Math.hypot(tree.x - playerPos.x, tree.z - playerPos.z)
    });
  }

  return {
    /** Advance the shed system one render frame. `treePositions` is the live
     *  collision array (pass the collider-gated one so invisible forests don't
     *  shed); returns this frame's shed events for the caller to voice. `front` is a
     *  running avalanche (or null): trees its leading edge reaches shudder and dump. */
    update: function(
      dt: number,
      playerPos: { x: number; y: number; z: number },
      treePositions: readonly TreePosition[] | null | undefined,
      scene: THREE.Scene | null | undefined,
      front: SlideFront | null = null
    ): ShedEvent[] {
      const events: ShedEvent[] = [];
      const state = Trees.getTreeLoadState();
      if (state.version !== registryVersion) syncRegistry(state.version, state.baseLoads);
      if (!loads || loads.length === 0) return events;
      if (prefersReducedMotion()) return events; // fully inert: static loads, no puffs

      const d = Math.min(MAX_DT, Math.max(0, finite(dt)));
      cooldown = Math.max(0, cooldown - d);
      advanceLoads(d);
      advancePuffs(d);

      const gust = Wind.gust();
      const strength = Wind.strength();
      if (
        cooldown === 0 &&
        treePositions && treePositions.length > 0 &&
        gustRisingEdge(prevGust, gust, config.gustEdge) &&
        strength >= config.minStrength
      ) {
        const picks = selectShedTargets(treePositions, loads, playerPos.x, playerPos.z, {
          radius: config.radius,
          maxTrees: config.maxTrees,
          minLoad: config.minLoad
        });
        if (picks.length > 0) {
          cooldown = config.cooldown;
          for (const i of picks) {
            targets![i] = loads[i]! * config.keep;
            dumping![i] = 1;
            active.add(i);
            const tree = treePositions[i]!;
            if (scene) spawnPuffs(scene, tree, loads[i]!);
            events.push({
              x: tree.x,
              z: tree.z,
              distance: Math.hypot(tree.x - playerPos.x, tree.z - playerPos.z)
            });
          }
        }
      }
      prevGust = gust;

      // Avalanche front: one tree at a time, nearest the player first, so the pool of
      // puffs follows the part of the slide the player can see.
      frontCooldown = Math.max(0, frontCooldown - d);
      if (front && struck && treePositions && treePositions.length > 0) {
        const i = selectFrontStrike(treePositions, struck, front, playerPos.x, playerPos.z);
        if (i >= 0 && frontCooldown === 0) {
          frontCooldown = FRONT_INTERVAL;
          strikeTree(i, treePositions[i]!, playerPos, scene, events);
        }
      }
      return events;
    },

    /** Restore every tree to its base load and clear in-flight puffs (run reset). */
    reset: function(): void {
      if (loads && baseLoads && dumping) {
        for (const i of active) {
          loads[i] = baseLoads[i]!;
          if (targets) targets[i] = baseLoads[i]!;
          dumping[i] = 0;
          Trees.setTreeLoad(i, baseLoads[i]!);
        }
      }
      active.clear();
      struck?.fill(0);
      shake?.fill(0);
      frontCooldown = 0;
      cooldown = 0;
      prevGust = 0;
      hidePuffs();
    },

    /** Merge in partial tunables (tests, future difficulty tiers, demos). */
    configure: function(partial: Partial<TreeShedConfig>): void {
      config = { ...config, ...partial };
    },

    /** Current tunables (copy). */
    getConfig: function(): TreeShedConfig {
      return { ...config };
    },

    /** Snapshot of a tree's current load (tests/diagnostics); NaN when unknown. */
    getLoad: function(index: number): number {
      return loads && index >= 0 && index < loads.length ? loads[index]! : NaN;
    },

    /** Detached simulation handles for diagnostics; the batch renders them. */
    getPuffSprites: function(): readonly THREE.Sprite[] {
      return puffs.map((puff) => puff.sprite);
    },

    /** Dispose the pooled puff resources (dispose-audit teardown / dev-HMR). */
    teardown: function(): void {
      hidePuffs();
      puffBatch?.remove(puffs.map((puff) => puff.sprite));
      puffBatch = null;
      puffScene = null;
      for (const puff of puffs) {
        puff.sprite.material.dispose();
      }
      puffs = [];
      puffNext = 0;
      if (puffMaterialTemplate) {
        puffMaterialTemplate.dispose();
        puffMaterialTemplate = null;
      }
      if (puffTexture) {
        puffTexture.dispose();
        puffTexture = null;
      }
      loads = targets = baseLoads = null;
      dumping = null;
      struck = null;
      shake = null;
      frontCooldown = 0;
      active.clear();
      registryVersion = -1;
      // A rebuilt world starts from a clean gust edge, not mid-gust state.
      prevGust = 0;
      cooldown = 0;
    }
  };
})();
