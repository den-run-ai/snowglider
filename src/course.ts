// course.ts - Course structure, split timing, ghost racing and result screen for SnowGlider
//
// This module turns the open slope into a timed course:
//   - Visible checkpoint gates and a finish arch placed down the fall line
//   - Live split times at each checkpoint, compared against your personal best
//   - A progress bar / distance-to-finish HUD so the objective is always legible
//   - A "ghost" of your best run that you race in real time (currently HIDDEN — see
//     GHOST_VISIBLE; the trajectory is still recorded/persisted/played back so the
//     feature stays available for trajectory testing/evals)
//   - A result screen with per-checkpoint splits and a medal
//
// Design notes:
//   - The course runs from START_Z (top) to FINISH_Z (bottom); the snowman moves
//     in the -Z direction, matching the finish trigger in snowman.js (pos.z < -195).
//   - Gates are decorative (non-colliding) so they never fight the tree-collision
//     system; they exist to mark the line and the split points.
//   - Best splits and the best-run trajectory are persisted in localStorage and only
//     committed when a run sets a new personal best, so the ghost is always your best.
//
// Phase 2.2 (issue #84): second module converted off the classic global model.
// `THREE` now comes from the npm package via a real ES-module import instead of
// the CDN global, and `CourseModule` is `export`ed; it is loaded into the page
// through the bundle entry (src/main.js) and imported directly by snowglider.js.
//
// Phase 3.1 (issue #84): renamed `.js` -> `.ts`. The `@ts-check` pragma is gone
// (implied for a real `.ts` file) and the previously inferred course/ghost/HUD
// shapes are now real `interface`/`type` declarations. Behaviour is unchanged —
// every edit is type-only/erasable, so esbuild (Vite) and Node's native
// type-stripping both run it exactly as before.
import * as THREE from 'three';
import { announceGameStatus } from './ui/accessibility.js';
import { getRunStamp, PHYSICS_VERSION } from './run-context.js';
import { isPracticeMeadow } from './mountains/terrain.js';
import { getDailyChallenge, sharePracticeSeed } from './daily-session.js';
import { isDailyRunEligible } from './daily-challenge.js';
import { crossedStarGate, dailyGates, type StarGate } from './daily-gates.js';
import type { DailyBestResult } from './daily-records.js';
import { FINISH_Z } from './snowman/collision.js'; // single source of truth for the finish trigger
import { descentLaneX, getActiveDescent, inFinishBay, type DescentPlan } from './descent.js';
import { buildShareControls } from './ui/share-menu.js';
import type { CaptureContext } from './share-card.js';
import { getDifficultyConfig, DEFAULT_DIFFICULTY, type Difficulty } from './difficulty.js';
import { activeLaneX } from './course-line.js'; // gates sit on the run's centerline (0 for straight tiers)

/** Terrain sampler injected via {@link CourseModule.init}. */
export type TerrainHeightFn = (x: number, z: number) => number;

/** Factory that builds a fresh snowman group, reused to spawn the ghost. */
export type CreateSnowmanFn = (scene: THREE.Scene) => THREE.Object3D;

/** One recorded point on a run's trajectory; the persisted ghost is an array of these. */
export interface GhostSample {
  t: number;   // seconds since run start
  x: number;
  y: number;
  z: number;
  rot: number; // snowman heading (radians)
}

/** localStorage is an untrusted boundary, even for current-world records. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function decodeGhostSamples(value: unknown): GhostSample[] | null {
  if (!Array.isArray(value) || value.length < 2) return null;
  const entries: unknown[] = value;
  const samples: GhostSample[] = [];
  let previousTime = 0;
  for (const entry of entries) {
    if (!isRecord(entry)) return null;
    const { t, x, y, z, rot } = entry;
    if (!isFiniteNumber(t) || t < previousTime ||
        !isFiniteNumber(x) || !isFiniteNumber(y) ||
        !isFiniteNumber(z) || !isFiniteNumber(rot)) return null;
    samples.push({ t, x, y, z, rot });
    previousTime = t;
  }
  // onFinish appends a final sample even if update already sampled that exact
  // time. Equal timestamps are valid; backwards/negative times and a zero-time
  // record are not (the latter would permanently block future tier bests).
  return previousTime > 0 ? samples : null;
}

function decodeBestSplits(value: unknown, splitCount: number): number[] | null {
  if (!Array.isArray(value) || value.length !== splitCount) return null;
  const entries: unknown[] = value;
  const splits: number[] = [];
  let previousTime = 0;
  for (const entry of entries) {
    // These are cumulative times, not individual segment durations. A zero or
    // repeated checkpoint time is allowed, but the finish must be positive.
    if (!isFiniteNumber(entry) || entry < previousTime) return null;
    splits.push(entry);
    previousTime = entry;
  }
  return previousTime > 0 ? splits : null;
}

/** A checkpoint or the finish line along the fall line. */
export interface SplitPoint {
  z: number;
  label: string;
}

/** Options handed to {@link CourseModule.init}. */
export interface CourseInitOptions {
  scene: THREE.Scene;
  trees?: readonly { x: number; z: number }[];
  getTerrainHeight: TerrainHeightFn;
  createSnowman: CreateSnowmanFn;
  // Optional renderer/camera so the result screen's "Save image" share can
  // capture the live game frame (see src/share-card.ts). Omitted in headless
  // tests, where the share card falls back to a gradient background.
  renderer?: THREE.WebGLRenderer;
  camera?: THREE.Camera;
  // Optional getter for the run's difficulty tier, used to stamp the result screen.
  // Omitted in headless tests, where the result panel simply shows no tier label.
  getDifficulty?: () => Difficulty;
}

/** Result of {@link medalFor}: which medal a finished run earned. */
export interface Medal {
  key: 'gold' | 'silver' | 'bronze' | 'finish';
  icon: string;
  label: string;
}

/** Minimal positional shape the course reads from the player each frame. */
export interface Vec3Like {
  x: number;
  y: number;
  z: number;
}

/** Lazily-built course HUD element handles. */
interface CourseHud {
  root?: HTMLDivElement;
  fill?: HTMLDivElement;
  distance?: HTMLSpanElement;
  ghostDelta?: HTMLSpanElement;
  flash?: HTMLDivElement;
  stars?: HTMLSpanElement;
}

export const CourseModule = (function () {
  'use strict';

  // --- Course geometry (world units; 1 unit == 1 metre for the HUD) ---
  // FINISH_Z is imported from the collision kernel (the real finish trigger) so the HUD,
  // gates, ghost, and splits can't drift from where the run actually ends.
  // These are the CANONICAL course. A long-descent preview (src/descent.ts) swaps in
  // its own start, gates, finish and length while it is active: syncLayout() below
  // copies the active plan into the working values, and restores these without one.
  const CANONICAL_START_Z = -15;
  const CANONICAL_CHECKPOINT_Z = [-60, -105, -150]; // intermediate gates; finish handled separately
  const GATE_HALF_WIDTH = 9;              // poles sit at x = +/- this, framing the lane
  const FINISH_HALF_WIDTH = 14;
  let START_Z = CANONICAL_START_Z;
  let courseFinishZ = FINISH_Z;
  let CHECKPOINT_Z: number[] = CANONICAL_CHECKPOINT_Z;
  let gateHalfWidths: number[] = CANONICAL_CHECKPOINT_Z.map(() => GATE_HALF_WIDTH);
  let finishHalfWidth = FINISH_HALF_WIDTH;
  let COURSE_LENGTH = Math.abs(FINISH_Z - START_Z);
  let layoutPlan: DescentPlan | null = null;

  // Ghost sampling cadence
  const SAMPLE_INTERVAL = 0.05; // seconds between recorded trajectory samples (~20 Hz)

  // Ghost visibility. The translucent apparition of your best run reads as confusing
  // and visually blocks/distracts from the descent, so it is hidden for now. The rest
  // of the ghost feature stays fully live in the background — trajectories are still
  // recorded (`recordSamples`), persisted, loaded, and played back — so it remains
  // available for testing / evals of snowman trajectories. Flip to `true` to bring the
  // on-screen ghost + its ahead/behind HUD readout back.
  const GHOST_VISIBLE = false;

  // localStorage keys — per difficulty tier (`…_blue`, `…_bunny`, `…_black`). The
  // pre-tier un-suffixed keys are migrated to the Blue tier once (migrateLegacyLocalKeys).
  const LS_SPLITS_BASE = 'snowgliderBestSplits';
  const LS_GHOST_BASE = 'snowgliderGhost';

  // --- Module state ---
  let scene: THREE.Scene | null = null;
  let getTerrainHeight: TerrainHeightFn | null = null;
  let createSnowman: CreateSnowmanFn | null = null;
  let renderer: THREE.WebGLRenderer | null = null;  // for share-image frame capture
  let camera: THREE.Camera | null = null;
  // The finish panel's image source: the live camera unless the arrival supplies its own.
  let finishCapture: () => CaptureContext | null = getCaptureContext;
  // When the last finish's result image is taken; undefined means at once.
  let finishCaptureWhen: Promise<unknown> | undefined;
  let getDifficulty: (() => Difficulty) | null = null;  // for the result-screen tier label

  let gateGroup: THREE.Group | null = null;        // container for all gate meshes
  let ghost: THREE.Object3D | null = null;         // ghost snowman group (or null)
  let ghostSamples: GhostSample[] | null = null;   // loaded best-run trajectory for playback
  let ghostTotalTime = 0;

  let bestSplits: number[] | null = null;  // best split times (per checkpoint + finish), or null

  // Per-run state
  // Daily stars are a side objective. They never alter the timed splits,
  // eligibility, bests, streak, physics, air points or the shared target.
  let starGates: StarGate[] = [];
  let stars = 0;
  const previous = { x: 0, z: START_Z };
  let nextIndex = 0;           // index into the combined checkpoint+finish list
  let furthestZ = START_Z;
  let runSplits: number[] = [];          // split times recorded this run
  let recordSamples: GhostSample[] = []; // trajectory recorded this run
  let runActive = false;
  let airScore = 0;            // accumulated air-score for this run (meaningful jumps #47)

  // Combined list of split gates (checkpoints then finish)
  function buildSplitPoints(): SplitPoint[] {
    return CHECKPOINT_Z.map((z, i) => ({ z, label: `CHECKPOINT ${i + 1}` }))
      .concat([{ z: courseFinishZ, label: 'Finish' }]);
  }
  let splitPoints: SplitPoint[] = buildSplitPoints();

  /** Adopt the active descent's layout, or the canonical one when none is active.
   *  Cheap when nothing changed; called wherever the layout is about to be read. */
  function syncLayout(): void {
    const plan = getActiveDescent();
    if (plan === layoutPlan) return;
    layoutPlan = plan;
    START_Z = plan ? plan.startZ : CANONICAL_START_Z;
    courseFinishZ = plan ? plan.finishZ : FINISH_Z;
    CHECKPOINT_Z = plan ? plan.checkpoints.map(gate => gate.z) : CANONICAL_CHECKPOINT_Z;
    gateHalfWidths = plan
      ? plan.checkpoints.map(gate => gate.halfWidth)
      : CANONICAL_CHECKPOINT_Z.map(() => GATE_HALF_WIDTH);
    finishHalfWidth = plan ? plan.finish.halfWidth : FINISH_HALF_WIDTH;
    COURSE_LENGTH = Math.abs(courseFinishZ - START_Z);
    splitPoints = buildSplitPoints();
  }

  /** Centre of the run at `z`: the descent's lane below the forest, else the course line. */
  function gateLaneX(z: number): number {
    return layoutPlan ? descentLaneX(z, activeLaneX) : activeLaneX(z);
  }

  const reduceMotion = typeof window !== 'undefined' &&
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  // ---------------------------------------------------------------------------
  // HUD construction
  // ---------------------------------------------------------------------------
  let hud: CourseHud = {};

  function buildHud() {
    if (hud.root) return;

    const root = document.createElement('div');
    root.id = 'courseHud';
    Object.assign(root.style, {
      zIndex: '900', display: 'none', flexDirection: 'column', alignItems: 'center',
      gap: '6px', pointerEvents: 'none', fontFamily: 'Arial, sans-serif',
      textShadow: '0 1px 3px rgba(0,0,0,0.8)'
    });

    // Progress bar
    const track = document.createElement('div');
    Object.assign(track.style, {
      width: '100%', height: '8px', borderRadius: '5px',
      background: 'rgba(0,0,0,0.35)', overflow: 'hidden',
      border: '1px solid rgba(255,255,255,0.25)'
    });
    const fill = document.createElement('div');
    Object.assign(fill.style, {
      width: '0%', height: '100%', borderRadius: '5px',
      background: 'linear-gradient(90deg,#4a69bd,#74b9ff)', transition: 'width 0.12s linear'
    });
    track.appendChild(fill);

    // Distance + ghost delta row
    const row = document.createElement('div');
    Object.assign(row.style, {
      display: 'flex', justifyContent: 'space-between', width: '100%',
      fontSize: '13px', color: '#fff', fontWeight: '600'
    });
    const distance = document.createElement('span');
    distance.textContent = `${COURSE_LENGTH} m to finish`;
    const ghostDelta = document.createElement('span');
    ghostDelta.textContent = '';
    row.appendChild(distance);
    row.appendChild(ghostDelta);

    const daily = getDailyChallenge();
    if (daily) {
      const badge = document.createElement('div');
      badge.id = 'dailyGateHud';
      const name = document.createElement('span');
      name.className = 'daily-gate-name';
      name.textContent = daily.name;
      hud.stars = document.createElement('span');
      hud.stars.className = 'daily-stars';
      badge.append('Daily', name, hud.stars);
      root.appendChild(badge);
      fill.style.background = 'linear-gradient(90deg,#ff942e,#ffe38a)';
    }
    root.appendChild(track);
    root.appendChild(row);
    (document.getElementById('hudLeft') ?? document.body).prepend(root);

    // Split flash (briefly shows the time + delta when crossing a checkpoint; also
    // reused for the meaningful-jumps air toast). Given an id so it is addressable.
    const flash = document.createElement('div');
    flash.id = 'courseFlash';
    Object.assign(flash.style, {
      position: 'fixed', top: '64px', left: '50%', transform: 'translateX(-50%)',
      zIndex: '901', padding: '8px 18px', borderRadius: '10px',
      background: 'rgba(0,0,0,0.6)', color: '#fff', fontFamily: 'Arial, sans-serif',
      fontSize: '18px', fontWeight: '700', textAlign: 'center', opacity: '0',
      transition: reduceMotion ? 'none' : 'opacity 0.25s ease', pointerEvents: 'none',
      textShadow: '0 1px 3px rgba(0,0,0,0.8)'
    });
    document.body.appendChild(flash);

    Object.assign(hud, { root, fill, distance, ghostDelta, flash });
  }

  // Where the flash line sits: centred under the progress bar (the values it is
  // built with). A note on a narrow screen moves it, so every flash puts it back.
  const FLASH_PLACE = { top: '64px', left: '50%', transform: 'translateX(-50%)', padding: '8px 18px', fontSize: '18px', whiteSpace: '' };
  // A phone held upright has the folded Controls panel on the left and the timer
  // on the right of that line. One small line under the Controls panel is clear
  // of both, and of the Tuck button below.
  const NOTE_PLACE_NARROW = { top: '104px', left: '10px', transform: 'none', padding: '6px 12px', fontSize: '13px', whiteSpace: 'nowrap' };
  const NOTE_NARROW_WIDTH = 600;

  let flashTimer: ReturnType<typeof setTimeout> | null = null;
  function showFlash(html: string, color?: string, holdMs = 1600) {
    if (!hud.flash) return;
    const flashEl = hud.flash;
    Object.assign(flashEl.style, FLASH_PLACE);
    if (hud.stars) {
      // The Daily badge adds a row above the distance. On phones leave
      // enough room for the folded Controls panel below that row as well.
      flashEl.style.top = 'calc(var(--hud-top, 10px) + 72px)';
      if (window.innerWidth < NOTE_NARROW_WIDTH) {
        Object.assign(flashEl.style, NOTE_PLACE_NARROW, { top: 'calc(var(--hud-top, 10px) + 126px)' });
      }
    }
    flashEl.innerHTML = html;
    flashEl.style.color = color || '#fff';
    flashEl.style.opacity = '1';
    if (flashTimer) clearTimeout(flashTimer);
    flashTimer = setTimeout(() => { flashEl.style.opacity = '0'; }, holdMs);
  }

  /**
   * A short plain-text note on the flash line the splits use, so it never
   * covers the rider. `compact` is the wording for a narrow screen, where the
   * note is one small line under the folded panels. A split or a landing that
   * comes first replaces the note.
   */
  function flashNote(text: string, compact = text, holdMs = 3200) {
    if (!hud.flash) return;
    showFlash('', '#dff3ff', holdMs);
    const narrow = window.innerWidth < NOTE_NARROW_WIDTH;
    if (narrow) Object.assign(hud.flash.style, NOTE_PLACE_NARROW);
    hud.flash.textContent = narrow ? compact : text;
  }

  // Public, purpose-built toast for a graded manual-jump landing (meaningful jumps
  // #47 §3.6), surfaced from the main loop through the same HUD flash element +
  // styling the split timing already uses. Keeping the label/colour mapping here
  // (next to the flash element it drives) keeps the loop a thin dispatcher and makes
  // the presentation unit-testable. showFlash itself stays private. `trick` is the
  // freestyle completed-trick label (#32, Expert tier) — e.g. "360 + GRAB" — folded
  // into the same toast; null/omitted keeps the plain #47 air toast byte-identical.
  // `combo` (JP-7, optional): the live style-chain label ("×1.56"), appended when a
  // chain is running — "✈ AIR 1.2s · 360 · CLEAN ×1.56". Empty/absent keeps the
  // plain toast byte-identical.
  function flashAir(quality: 'clean' | 'ok' | 'sketchy', seconds: number, trick?: string | null, combo?: string) {
    const label = quality === 'clean' ? 'CLEAN' : quality === 'ok' ? 'OK' : 'SKETCHY';
    const color = quality === 'clean' ? '#55efc4' : quality === 'ok' ? '#74b9ff' : '#ff7675';
    const trickPart = trick ? `${trick} &middot; ` : '';
    const comboPart = combo ? ` ${combo}` : '';
    showFlash(`✈ AIR ${seconds.toFixed(1)}s &middot; ${trickPart}${label}${comboPart}`, color);
  }

  // Scored obstacle clear toast (jump-system completion JP-2, #245): a *manual* jump
  // sailing over a tree/rock the run would otherwise have hit. Same flash element +
  // pattern as flashAir; gold so it reads as a reward distinct from the landing grades.
  function flashClear(kind: 'tree' | 'rock') {
    showFlash(`✦ CLEARED! ${kind === 'tree' ? '🌲' : '🪨'}`, '#ffeaa7');
  }

  // Avalanche-dodge toast (JP-3, #47 headline): the once-per-slide reward for
  // jumping the front. Warm orange — between the gold clear and the red slide UI.
  function flashDodge() {
    showFlash('🏔 DODGED THE AVALANCHE!', '#fdcb6e');
  }

  // Bank air-score points earned this run (from a graded manual-jump landing in the
  // physics kernel). Reset to 0 each run in reset(); surfaced on the result screen.
  function addAirScore(points: number) {
    if (Number.isFinite(points) && points > 0) airScore += points;
  }

  /** Read the points already banked by the simulation, without changing the run. */
  function getAirScore(): number { return airScore; }

  // ---------------------------------------------------------------------------
  // Gate / finish meshes
  // ---------------------------------------------------------------------------
  // `laneOffset` shifts the whole gate laterally onto the run's centerline at this z
  // (0 for straight tiers ⇒ the gate is built exactly as before). The terrain heights
  // are sampled at the shifted pole positions so the poles still meet the ground.
  function makeGate(zPos: number, colorHex: number, label: string, isFinish: boolean, laneOffset = 0,
    halfW = isFinish ? FINISH_HALF_WIDTH : GATE_HALF_WIDTH, star = false): THREE.Group {
    const sampleHeight = getTerrainHeight;
    if (!sampleHeight) throw new Error('CourseModule.makeGate called before init()');
    const group = new THREE.Group();
    const poleMat = new THREE.MeshStandardMaterial({ color: colorHex, roughness: 0.6 });
    const poleHeight = star ? 10 : isFinish ? 9 : 6;
    const bannerHeight = star || isFinish ? 1.6 : 1.0;
    const poleRadius = isFinish ? 0.35 : 0.25;

    [-halfW, halfW].forEach((side) => {
      const xOff = laneOffset + side;
      const groundY = sampleHeight(xOff, zPos);
      const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(poleRadius, poleRadius, poleHeight, 10),
        poleMat
      );
      pole.position.set(xOff, groundY + poleHeight / 2, zPos);
      pole.castShadow = true;
      group.add(pole);

      // Small flag near the top of each pole, nudged toward the gate centre.
      const flag = new THREE.Mesh(
        new THREE.PlaneGeometry(1.8, 1.1),
        new THREE.MeshStandardMaterial({
          color: colorHex, side: THREE.DoubleSide, roughness: 0.8
        })
      );
      flag.position.set(xOff + (side < 0 ? 1.0 : -1.0), groundY + poleHeight - 0.9, zPos);
      group.add(flag);
    });

    // Banner across the top spanning the gate
    const midY = (sampleHeight(laneOffset - halfW, zPos) + sampleHeight(laneOffset + halfW, zPos)) / 2;
    const banner = new THREE.Mesh(
      new THREE.BoxGeometry(halfW * 2, bannerHeight, 0.2),
      new THREE.MeshStandardMaterial({ color: star ? 0x13243f : colorHex, roughness: 0.7 })
    );
    banner.position.set(laneOffset, midY + poleHeight - 0.4, zPos);
    banner.castShadow = true;
    group.add(banner);

    // Text label on the banner (canvas texture)
    if (label) {
      const canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 96;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = 'rgba(0,0,0,0)';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.font = 'bold 70px Arial';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = star ? '#ffdc73' : '#ffffff';
      ctx.fillText(label, canvas.width / 2, canvas.height / 2);
      const tex = new THREE.CanvasTexture(canvas);
      tex.colorSpace = THREE.SRGBColorSpace;
      const textMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true });
      const textPlane = new THREE.Mesh(
        new THREE.PlaneGeometry(halfW * 2 * 0.9, bannerHeight * 0.9),
        textMat
      );
      textPlane.position.set(laneOffset, midY + poleHeight - 0.4, zPos + 0.12);
      group.add(textPlane);
    }

    return group;
  }

  function buildGates() {
    if (gateGroup || !scene) return;
    const group = new THREE.Group();
    gateGroup = group;

    const palette = [0x00b894, 0x0984e3, 0xfdcb6e]; // green, blue, amber for CPs
    // Gates sit ON the run's centerline: at the line's x for this z, which alternates
    // left/right with the winding corridor (a turn rhythm). Straight tiers ⇒ x=0.
    CHECKPOINT_Z.forEach((z, i) => {
      // The narrower gold gates replace the regular meshes at the same
      // split depths. The actual opening and the star test use one layout.
      const gate = starGates[i];
      if (gate) {
        const arch = makeGate(z, 0xffab0b, `★  ${i + 1}  ★`, false, gate.x, gate.halfWidth, true);
        arch.name = `dailyGate${i + 1}`;
        group.add(arch);
        return;
      }
      // Single source of truth for the label so the 3D banner and the HUD/result
      // table never drift apart (was "CHECKPOINT n" here vs "CP n" in the HUD).
      group.add(makeGate(z, palette[i % palette.length]!, splitPoints[i]!.label, false, gateLaneX(z), gateHalfWidths[i]));
    });
    group.add(makeGate(courseFinishZ, 0xffd700, 'FINISH', true, gateLaneX(courseFinishZ), finishHalfWidth));

    scene.add(group);
  }

  // Per-tier localStorage keys for the run's difficulty. getDifficulty is injected by
  // the coordinator (reads GameState.difficulty); falls back to the default tier when
  // absent (headless tests), so the keys are stable there.
  function activeTier(): Difficulty {
    return getDifficulty ? getDifficulty() : DEFAULT_DIFFICULTY;
  }
  function splitsKey(): string { return `${LS_SPLITS_BASE}_${activeTier()}`; }
  function ghostKey(): string { return `${LS_GHOST_BASE}_${activeTier()}`; }
  // Sidecar run-provenance stamp for the stored ghost (#400): seed + physics
  // version of the run that set it, so replay/ranked modes know if the ghost is
  // reproducible. Sidecar keeps the legacy raw-array ghost format untouched.
  function ghostMetaKey(): string { return `${ghostKey()}_meta`; }

  // One-time migration: the pre-tier un-suffixed keys become the Blue tier's keys, so a
  // returning player keeps their existing best splits + ghost on the (default) Blue tier.
  function migrateLegacyLocalKeys() {
    try {
      for (const base of [LS_SPLITS_BASE, LS_GHOST_BASE]) {
        const legacy = localStorage.getItem(base);
        if (legacy === null) continue;
        const blueKey = `${base}_blue`;
        if (localStorage.getItem(blueKey) === null) localStorage.setItem(blueKey, legacy);
        localStorage.removeItem(base);
      }
    } catch { /* storage unavailable; nothing to migrate */ }
  }

  // ---------------------------------------------------------------------------
  // Ghost
  // ---------------------------------------------------------------------------
  /** A stored ghost is only replayable against the WORLD that recorded it: the
   *  ghost is a physical trajectory over the terrain surface, so after a
   *  PHYSICS_VERSION bump (e.g. the #401 one-height-field change) a stale ghost
   *  would clip through / float above the new surface and race an unfair time.
   *  Compatible == stamped with the CURRENT version; an unstamped ghost
   *  (recorded before provenance stamping existed, i.e. against a pre-#401
   *  surface) is incompatible by definition. Skipping the load also resets the
   *  tier-best commit baseline, so the FIRST run on the new world re-seeds the
   *  ghost + best splits with replayable v-current data. Local BEST TIMES are
   *  deliberately NOT invalidated: they are historical records, not physical
   *  replays (see the run-context version-anchor doc / PR #408 review). */
  function ghostStampCompatible(): boolean {
    if (isPracticeMeadow()) return false;
    try {
      const raw = localStorage.getItem(ghostMetaKey());
      if (!raw) return false;
      const meta: unknown = JSON.parse(raw);
      if (!isRecord(meta)) return false;
      // Same WORLD means same version AND same seed (Codex review PR #408): the
      // hazards stream places different rocks/trees per seed, so a ghost from
      // another seed threads an obstacle field that doesn't exist here — it
      // would replay an impossible line and its time would block this seed's
      // first run from committing its own baseline. Unseeded records carry
      // seed null and only match unseeded runs (strict equality both ways).
      const currentSeed = getRunStamp().seed;
      return meta.physicsVersion === PHYSICS_VERSION && meta.seed === currentSeed;
    } catch {
      return false;
    }
  }

  function loadGhost() {
    ghostSamples = null;
    ghostTotalTime = 0;
    try {
      if (!ghostStampCompatible()) return; // stale-world ghost: leave unloaded (#401/#408)
      const raw = localStorage.getItem(ghostKey());
      if (raw) {
        const data: unknown = JSON.parse(raw);
        const samples = decodeGhostSamples(data);
        if (samples) {
          ghostSamples = samples;
          ghostTotalTime = samples[samples.length - 1]!.t;
        }
      }
    } catch {
      ghostSamples = null;
    }
  }

  // Load the persisted best splits into module state. Used by both init() and
  // reset() so the in-memory baseline never goes stale after a personal best
  // within a session (the split flash + result table compare against this).
  function loadBests() {
    try {
      // Best splits commit ATOMICALLY with the ghost + its provenance stamp, so
      // they inherit the same world-compatibility gate (#403 review): splits
      // from another physics version / another world are not a valid delta
      // baseline — the first run on the current world re-seeds both.
      if (!ghostStampCompatible()) { bestSplits = null; return; }
      const raw = localStorage.getItem(splitsKey());
      const data: unknown = raw ? JSON.parse(raw) : null;
      bestSplits = decodeBestSplits(data, splitPoints.length);
    } catch {
      bestSplits = null;
    }
  }

  function buildGhost() {
    if (!ghostSamples || ghost || !createSnowman || !scene) return;
    ghost = createSnowman(scene);
    // Make it a translucent blue apparition that never collides or shadows.
    // Shaped skis use material arrays, and body/accessory materials are shared.
    // Clone each source once without changing the live player's pooled material;
    // the scene sweep owns all clones, including the array slots, at teardown.
    const clones = new Map<THREE.Material, THREE.Material>();
    function ghostMaterial(material: THREE.Material): THREE.Material {
      const existing = clones.get(material);
      if (existing) return existing;
      const cloned = material.clone();
      cloned.transparent = true;
      cloned.opacity = 0.32;
      if ('color' in cloned && cloned.color instanceof THREE.Color) {
        cloned.color.lerp(new THREE.Color(0x66ccff), 0.6);
      }
      if ('emissive' in cloned && cloned.emissive instanceof THREE.Color) cloned.emissive.set(0x113355);
      clones.set(material, cloned);
      return cloned;
    }
    ghost.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.isMesh && mesh.material) {
        mesh.material = Array.isArray(mesh.material)
          ? mesh.material.map(ghostMaterial)
          : ghostMaterial(mesh.material);
        obj.castShadow = false;
        obj.receiveShadow = false;
      }
    });
    ghost.visible = false;
  }

  // Interpolate the ghost's recorded position at time t (seconds since run start).
  function ghostPositionAt(t: number) {
    if (!ghostSamples) return null;
    const s = ghostSamples;
    if (t <= s[0]!.t) return s[0]!;
    if (t >= s[s.length - 1]!.t) return s[s.length - 1]!;
    // Linear scan is fine for a few hundred samples.
    for (let i = 1; i < s.length; i++) {
      if (s[i]!.t >= t) {
        const a = s[i - 1]!, b = s[i]!;
        const f = (t - a.t) / Math.max(1e-4, b.t - a.t);
        return {
          x: a.x + (b.x - a.x) * f,
          y: a.y + (b.y - a.y) * f,
          z: a.z + (b.z - a.z) * f,
          rot: a.rot + (b.rot - a.rot) * f
        };
      }
    }
    return s[s.length - 1]!;
  }

  // The time at which the ghost reached a given downhill depth (z).
  function ghostTimeAtZ(z: number) {
    if (!ghostSamples) return null;
    const s = ghostSamples;
    if (z >= s[0]!.z) return 0;
    for (let i = 1; i < s.length; i++) {
      if (s[i]!.z <= z) {
        const a = s[i - 1]!, b = s[i]!;
        const f = (a.z - z) / Math.max(1e-4, a.z - b.z);
        return a.t + (b.t - a.t) * f;
      }
    }
    return ghostTotalTime;
  }

  // ---------------------------------------------------------------------------
  // Public API
  // ---------------------------------------------------------------------------

  function init(opts: CourseInitOptions) {
    syncLayout();
    scene = opts.scene;
    getTerrainHeight = opts.getTerrainHeight;
    createSnowman = opts.createSnowman;
    renderer = opts.renderer ?? null;
    camera = opts.camera ?? null;
    getDifficulty = opts.getDifficulty ?? null;

    // Migrate the pre-tier un-suffixed keys onto the Blue tier before any read.
    migrateLegacyLocalKeys();

    // Load persisted bests
    loadBests();

    const daily = getDailyChallenge();
    starGates = daily ? dailyGates(daily, CHECKPOINT_Z, gateLaneX, opts.trees ?? []) : [];
    buildHud();
    buildGates();
    loadGhost();
    buildGhost();
  }

  function dailyStarCount(): string {
    return `★ ${stars}/${starGates.length}`;
  }

  // Called from resetSnowman(): start a fresh timed run.
  function reset() {
    syncLayout();
    nextIndex = 0;
    stars = 0;
    previous.x = 0;
    previous.z = START_Z;
    if (hud.stars) hud.stars.textContent = dailyStarCount();
    furthestZ = START_Z;
    // The last finish's capture closure holds that run's arrival camera.
    finishCapture = getCaptureContext;
    finishCaptureWhen = undefined;
    runSplits = [];
    recordSamples = [];
    runActive = true;
    airScore = 0;

    // Refresh ghost + best splits in case a previous run set a new best.
    loadBests();
    loadGhost();
    buildGhost();
    if (ghost) ghost.visible = false;

    if (hud.root && hud.fill && hud.distance && hud.ghostDelta && hud.flash) {
      hud.root.style.display = 'flex';
      hud.fill.style.width = '0%';
      hud.distance.textContent = isPracticeMeadow() ? 'Practice meadow' : `${COURSE_LENGTH} m to finish`;
      hud.ghostDelta.textContent = GHOST_VISIBLE ? (ghostSamples ? 'Racing your ghost' : 'No ghost yet') : '';
      hud.ghostDelta.style.color = '#74b9ff';
      hud.flash.style.opacity = '0';
    }
  }

  function formatTime(t: number): string {
    return `${t.toFixed(2)}s`;
  }

  function formatDelta(d: number): string {
    const sign = d <= 0 ? '−' : '+';
    return `${sign}${Math.abs(d).toFixed(2)}s`;
  }

  function distanceDown(z: number): number {
    return Math.min(COURSE_LENGTH, Math.max(0, START_Z - z));
  }

  /** A collision can end the run inside the kernel, before update sees that
   * step. Include its position without committing a split or a ghost sample. */
  function getProgress(z = furthestZ) {
    syncLayout();
    const reached = Number.isFinite(z) ? Math.min(z, furthestZ) : furthestZ;
    return {
      fraction: distanceDown(reached) / COURSE_LENGTH,
      checkpoints: CHECKPOINT_Z.filter(gate => reached <= gate).length,
      total: CHECKPOINT_Z.length,
    };
  }

  // Called on the fixed physics step from the animation loop.
  // pos: snowman position, elapsed: seconds since run start, snowman: the player group.
  function update(pos: Vec3Like, elapsed: number, snowman?: THREE.Object3D) {
    if (!runActive) return;

    // --- Progress HUD ---
    if (Number.isFinite(pos.z)) furthestZ = Math.min(furthestZ, pos.z);
    const progressed = distanceDown(pos.z);
    const frac = progressed / COURSE_LENGTH;
    if (hud.fill) hud.fill.style.width = `${(frac * 100).toFixed(1)}%`;
    // The four stretches teach one cue at a time. No splits, timing prompts,
    // ghost or trajectory recording on the meadow.
    if (isPracticeMeadow()) {
      if (hud.distance) {
        const cue = Math.abs(pos.x) > 15 ? (pos.x < 0 ? 'Turn right →' : '← Turn left')
          : frac < 0.25 ? 'Follow the dashes' : frac < 0.5 ? 'Hold to carve'
            : frac < 0.75 ? 'Try braking' : 'Tuck for speed';
        if (hud.distance.textContent !== cue) hud.distance.textContent = cue;
      }
      return;
    }
    if (hud.distance) {
      const remaining = Math.max(0, COURSE_LENGTH - progressed);
      // The preview finishes on level ice. A rider who brakes to a stop
      // needs to know how to get moving again on keyboard or touch.
      const hint = layoutPlan && inFinishBay(pos.x, pos.z) ? ' · Hold ↑ or Tuck' : '';
      hud.distance.textContent = `${remaining.toFixed(0)} m to finish${hint}`;
    }

    // --- Split detection ---
    if (nextIndex < splitPoints.length && pos.z <= splitPoints[nextIndex]!.z) {
      const idx = nextIndex;
      const sp = splitPoints[idx]!;
      runSplits[idx] = elapsed;
      nextIndex++;

      let deltaHtml = '';
      let color = '#74b9ff';
      if (bestSplits && typeof bestSplits[idx] === 'number') {
        const d = elapsed - bestSplits[idx];
        color = d <= 0 ? '#55efc4' : '#ff7675';
        deltaHtml = `<div style="font-size:14px;margin-top:2px;color:${color}">${formatDelta(d)} vs best</div>`;
      }
      const gate = starGates[idx];
      if (gate) {
        const collected = crossedStarGate(gate, previous, pos);
        if (collected) stars++;
        if (hud.stars) hud.stars.textContent = dailyStarCount();
        const outcome = collected ? '★ Star earned' : 'Gate missed';
        showFlash(`${outcome} &middot; ${formatTime(elapsed)}`, collected ? '#ffda72' : '#fff');
        announceGameStatus(`${outcome}. ${stars} of ${starGates.length} stars. ${formatTime(elapsed)}`);
      } else if (idx < splitPoints.length - 1) {
        showFlash(`${sp.label} &middot; ${formatTime(elapsed)}${deltaHtml}`, color);
        announceGameStatus(`${sp.label}. ${elapsed.toFixed(2)} seconds.`);
      }
    }

    if (starGates.length) {
      previous.x = pos.x;
      previous.z = pos.z;
    }

    // --- Ghost playback ---
    // Playback keeps running (position is interpolated + terrain-clamped every frame)
    // so the feature stays exercisable for trajectory evals, but the mesh and the
    // ahead/behind HUD readout are only shown when GHOST_VISIBLE.
    if (ghost && ghostSamples) {
      ghost.visible = GHOST_VISIBLE;
      const gp = ghostPositionAt(elapsed);
      if (gp) {
        // A ghost stores each sample's recorded y, which was the terrain height at
        // that (x, z) when the run happened. If the terrain has since changed shape
        // (e.g. the Black-tier corridor/course-line raised the surface where an older
        // ghost was recorded), that stale y ends up BELOW the current snow and the
        // ghost skis buried underground — physically impossible to follow. Clamp the
        // render height to the current surface so the ghost always rides on top,
        // while `max` preserves any real jump arc recorded above the terrain.
        // A live ghost implies init() ran, so getTerrainHeight is always set here.
        const surfaceY = getTerrainHeight!(gp.x, gp.z);
        ghost.position.set(gp.x, Math.max(gp.y, surfaceY), gp.z);
        if (typeof gp.rot === 'number') ghost.rotation.y = gp.rot;
      }
      // Ahead/behind readout, expressed in time at the player's current depth.
      // Gated off while the ghost is hidden (GHOST_VISIBLE): a delta against an invisible
      // racer reads as confusing, so gt stays null and the readout block is skipped.
      const gt = GHOST_VISIBLE ? ghostTimeAtZ(pos.z) : null;
      if (gt !== null && hud.ghostDelta) {
        const delta = elapsed - gt; // +ve: ghost was here earlier => you're behind
        if (pos.z > START_Z - 2) {
          hud.ghostDelta.textContent = 'Racing your ghost';
          hud.ghostDelta.style.color = '#74b9ff';
        } else if (delta <= 0) {
          hud.ghostDelta.textContent = `AHEAD ${formatDelta(delta).replace('−', '')}`;
          hud.ghostDelta.style.color = '#55efc4';
        } else {
          hud.ghostDelta.textContent = `BEHIND ${formatDelta(delta).replace('+', '')}`;
          hud.ghostDelta.style.color = '#ff7675';
        }
      }
    }

    // --- Record this run's trajectory for a future ghost ---
    // Throttled by wall-clock (elapsed - lastSample >= SAMPLE_INTERVAL) below.
    if (recordSamples.length === 0 ||
        elapsed - recordSamples[recordSamples.length - 1]!.t >= SAMPLE_INTERVAL) {
      recordSamples.push({
        t: elapsed,
        x: +pos.x.toFixed(2),
        y: +pos.y.toFixed(2),
        z: +pos.z.toFixed(2),
        rot: snowman ? +snowman.rotation.y.toFixed(3) : 0
      });
    }
  }

  function hideHud() {
    runActive = false;
    if (hud.root) hud.root.style.display = 'none';
    if (hud.flash) hud.flash.style.opacity = '0';
    if (ghost) ghost.visible = false;
  }

  // Decide a medal based on the player's own pace (robust without a global par).
  function medalFor(total: number, previousBest: number, isFirst: boolean): Medal {
    if (isFirst) return { key: 'gold', icon: '🥇', label: 'First descent!' };
    if (total < previousBest) return { key: 'gold', icon: '🥇', label: 'New record!' };
    if (total <= previousBest * 1.10) return { key: 'silver', icon: '🥈', label: 'Silver run' };
    if (total <= previousBest * 1.25) return { key: 'bronze', icon: '🥉', label: 'Bronze run' };
    return { key: 'finish', icon: '🏁', label: 'Finished' };
  }

  // Called from showGameOver() on a successful finish.
  // Returns a DOM node (the result panel) to insert into the game-over overlay.
  // `getCapture` lets the finish arrival supply the camera a result image uses,
  // and `captureWhen` the moment it is taken (see ShareControlsOptions).
  function onFinish(totalTime: number, previousBest: number, recordEligible = true, dailyResult?: DailyBestResult,
    getCapture?: () => CaptureContext | null, captureWhen?: Promise<unknown>): HTMLDivElement {
    hideHud();
    finishCapture = getCapture ?? getCaptureContext;
    finishCaptureWhen = captureWhen;

    // A record-ineligible finish (timing-compromised, #403 review) saved nothing,
    // so it must not CLAIM a record either: no "First descent!"/"New record!"
    // medal copy for a time that was deliberately not kept.
    const isFirst = recordEligible && !(previousBest < Infinity);
    const isBest = recordEligible && (isFirst || totalTime < previousBest);

    // Record the finish split.
    runSplits[splitPoints.length - 1] = totalTime;

    // Local per-tier save decision: persist this tier's splits + ghost when it's the
    // first run on the tier (no stored ghost) OR it beats the tier's OWN stored ghost
    // time. This is independent of the GLOBAL best-time `isBest` (which still drives the
    // result panel/medal), so a first Bunny/Black run is saved even when a faster Blue
    // best already exists. `ghostTotalTime` is the tier's stored ghost finish time
    // (loaded in reset(); 0 when none, hence the ghostSamples guard).
    const tierBestTime = ghostSamples ? ghostTotalTime : Infinity;
    const isTierBest = totalTime < tierBestTime;

    // Commit best splits + ghost if this run is the tier's best so far — and the
    // run is on a REAL world: practice (?seed=) runs never overwrite the
    // canonical-world ghost/splits records (#403 review; the shared ghost key
    // holds ONE record per tier, and a practice commit would both lose the
    // canonical ghost and leave a stamp the canonical world rejects). The caller
    // can also veto the commit (recordEligible=false) — the overlay does for a
    // timing-compromised run, whose slow-motion trajectory would poison the
    // ghost/splits records the same way it would the PB (#403 review).
    if (isTierBest && !getRunStamp().practice && recordEligible) {
      try {
        localStorage.setItem(splitsKey(), JSON.stringify(runSplits));
        // Ensure the final sample lands exactly on the finish time, but keep the
        // player's real x/y/rotation so the ghost doesn't snap to center or dip
        // at the line (terrain-y at the finish is not 0).
        const lastReal = recordSamples[recordSamples.length - 1];
        recordSamples.push({
          t: totalTime,
          x: lastReal ? lastReal.x : 0,
          y: lastReal ? lastReal.y : (getTerrainHeight ? getTerrainHeight(0, courseFinishZ) : 0),
          z: courseFinishZ,
          rot: lastReal ? lastReal.rot : Math.PI
        });
        localStorage.setItem(ghostKey(), JSON.stringify(recordSamples));
        localStorage.setItem(ghostMetaKey(), JSON.stringify(getRunStamp()));
      } catch {
        // Partial commit (e.g. the ghost wrote but the stamp hit quota): a stale
        // sidecar from the PREVIOUS record would attribute the new trajectory to
        // the old seed/nonce and a provenance-aware loader could falsely accept
        // it (Codex review PR #407). Better an unstamped (rejected) ghost than a
        // mis-stamped one.
        try { localStorage.removeItem(ghostMetaKey()); } catch { /* unreachable storage; nothing to invalidate */ }
      }
    }

    // A practice world's panel makes no competitive claims (Codex review PR
    // #407): nothing was persisted, so "record"/"first descent"/medal labels
    // would promise state that does not exist. buildResultPanel renders the
    // practice note instead.
    const daily = getDailyChallenge();
    if (daily) {
      const eligible = isDailyRunEligible(daily, getRunStamp(),
        getDifficulty ? getDifficulty() : DEFAULT_DIFFICULTY, totalTime, !recordEligible);
      // Persisted daily records use integer milliseconds. Use the actual fresh
      // write outcome, not a raw floating-point comparison or an earlier tab
      // snapshot, to claim an improvement. Storage success does not determine
      // whether a valid finish can be compared/shared with a friend.
      const savedBest = eligible && dailyResult?.status === 'saved';
      const firstSaved = savedBest && dailyResult?.previousMs === null;
      const previousDaily = dailyResult?.previousMs === null || dailyResult?.previousMs === undefined
        ? Infinity : dailyResult.previousMs / 1000;
      const medal: Medal = { key: 'finish', icon: '🏔', label: savedBest ? 'Daily best!' : 'Daily mountain' };
      return buildResultPanel(totalTime, previousDaily, savedBest, firstSaved, medal, eligible, dailyResult);
    }
    if (getRunStamp().practice) {
      return buildResultPanel(totalTime, previousBest, false, false,
        layoutPlan
          // The status line above the panel says that a long run is not ranked.
          ? { key: 'finish', icon: '\u{1F3BF}', label: 'Lake finish!' }
          : { key: 'finish', icon: '\u{1F9EA}', label: 'Practice run \u2014 custom mountain' }, false);
    }
    if (!recordEligible) {
      return buildResultPanel(totalTime, previousBest, false, false,
        { key: 'finish', icon: '🏁', label: 'Finished' }, false);
    }
    const medal = medalFor(totalTime, previousBest, isFirst);
    return buildResultPanel(totalTime, previousBest, isBest, isFirst, medal);
  }

  function buildResultPanel(totalTime: number, previousBest: number, isBest: boolean, isFirst: boolean, medal: Medal, compareBest = true, dailyResult?: DailyBestResult): HTMLDivElement {
    const panel = document.createElement('div');
    panel.id = 'courseResult';
    Object.assign(panel.style, {
      background: 'rgba(20,24,38,0.78)', borderRadius: '14px', padding: '18px 22px',
      margin: '6px auto 18px', color: '#fff', fontFamily: 'Arial, sans-serif',
      width: 'min(380px, 88vw)', boxShadow: '0 8px 30px rgba(0,0,0,0.45)',
      border: '1px solid rgba(255,255,255,0.12)'
    });

    const header = document.createElement('div');
    Object.assign(header.style, {
      display: 'flex', alignItems: 'center', gap: '12px', marginBottom: '10px'
    });
    const icon = document.createElement('div');
    icon.textContent = medal.icon;
    icon.style.fontSize = '40px';
    const titleWrap = document.createElement('div');
    const title = document.createElement('div');
    title.textContent = medal.label;
    Object.assign(title.style, { fontSize: '20px', fontWeight: '800' });
    const time = document.createElement('div');
    time.textContent = formatTime(totalTime);
    Object.assign(time.style, {
      fontSize: '30px', fontWeight: '800',
      color: isBest ? '#ffd700' : '#fff', lineHeight: '1.1'
    });
    titleWrap.appendChild(title);
    titleWrap.appendChild(time);
    header.appendChild(icon);
    header.appendChild(titleWrap);
    panel.appendChild(header);

    // Difficulty tier stamp (cosmetic): the tier this run was played on. Only shown
    // when a getDifficulty getter was injected (omitted in headless tests).
    if (getDifficulty) {
      const tier = document.createElement('div');
      tier.id = 'resultDifficulty';
      const played = getDifficulty();
      tier.dataset.difficulty = played;
      tier.textContent = getDifficultyConfig(played).label;
      if (starGates.length) {
        const score = document.createElement('span');
        score.className = 'daily-stars';
        score.textContent = ` · Daily ${dailyStarCount()}`;
        tier.appendChild(score);
      }
      panel.appendChild(tier);
    }

    // Improvement line
    const improve = document.createElement('div');
    Object.assign(improve.style, { fontSize: '14px', marginBottom: '12px' });
    if (dailyResult && compareBest) {
      const milliseconds = Math.round(totalTime * 1000);
      if (dailyResult.status === 'unavailable') {
        improve.textContent = 'This finish is not stored on this device. You can still challenge a friend.';
      } else if (dailyResult.status === 'saved' && dailyResult.previousMs === null) {
        improve.textContent = 'First daily finish saved on this device. Beat it next time!';
      } else if (dailyResult.previousMs !== null && milliseconds === dailyResult.previousMs) {
        improve.textContent = `Matched your daily best (${formatTime(milliseconds / 1000)}).`;
      } else if (dailyResult.previousMs !== null) {
        improve.textContent = `${formatDelta((milliseconds - dailyResult.previousMs) / 1000)} vs your daily best${isBest ? ' — new best saved on this device!' : ''}`;
      } else {
        improve.textContent = 'Daily finish complete. Find your line and try again.';
      }
      improve.style.color = isBest ? '#55efc4' : '#dfe6e9';
    } else if (!compareBest) {
      improve.textContent = 'This run was not saved as a personal best.';
      improve.style.color = '#dfe6e9';
    } else if (isFirst || !Number.isFinite(previousBest)) {
      improve.textContent = GHOST_VISIBLE
        ? 'Your first finish! Race your ghost next time.'
        : 'Your first finish! Beat this time on your next run.';
      improve.style.color = '#74b9ff';
    } else if (isBest) {
      const d = totalTime - previousBest;
      improve.textContent = `${formatDelta(d)} — new personal best!`;
      improve.style.color = '#55efc4';
    } else {
      const d = totalTime - previousBest;
      improve.textContent = `${formatDelta(d)} vs best (${formatTime(previousBest)})`;
      improve.style.color = '#dfe6e9';
    }
    panel.appendChild(improve);

    // Air score (meaningful jumps #47, §3.6): a per-run flourish, shown only when
    // the run actually banked air from graded manual jumps, so a no-jump run's
    // result screen is unchanged.
    if (airScore > 0) {
      const air = document.createElement('div');
      air.id = 'resultAirScore';
      Object.assign(air.style, {
        display: 'flex', alignItems: 'center', gap: '8px', marginBottom: '12px',
        fontSize: '15px', fontWeight: '700', color: '#74b9ff'
      });
      air.innerHTML = `<span style="font-size:18px">✈</span> Air score <span style="color:#fff">${airScore}</span>`;
      panel.appendChild(air);
    }

    // Split table
    const table = document.createElement('div');
    table.id = 'resultSplitTable';
    Object.assign(table.style, {
      display: 'grid', gridTemplateColumns: '1fr auto auto', gap: '4px 14px',
      fontSize: '13px', alignItems: 'center'
    });
    const head = (txt: string, align?: string) => {
      const c = document.createElement('div');
      c.textContent = txt;
      Object.assign(c.style, {
        color: '#9aa6b2', fontWeight: '700', textAlign: align || 'left',
        borderBottom: '1px solid rgba(255,255,255,0.12)', paddingBottom: '4px'
      });
      return c;
    };
    table.appendChild(head('Split'));
    table.appendChild(head('Time', 'right'));
    table.appendChild(head('Δ Best', 'right'));

    splitPoints.forEach((sp, i) => {
      const name = document.createElement('div');
      name.textContent = i < splitPoints.length - 1 ? sp.label : 'Finish';
      name.style.color = '#fff';

      const t = document.createElement('div');
      t.textContent = typeof runSplits[i] === 'number' ? formatTime(runSplits[i]) : '—';
      t.style.textAlign = 'right';
      t.style.color = '#fff';

      const d = document.createElement('div');
      d.style.textAlign = 'right';
      if (compareBest && bestSplits && typeof bestSplits[i] === 'number' && typeof runSplits[i] === 'number') {
        const diff = runSplits[i] - bestSplits[i];
        d.textContent = formatDelta(diff);
        d.style.color = diff <= 0 ? '#55efc4' : '#ff7675';
      } else {
        d.textContent = '—';
        d.style.color = '#9aa6b2';
      }
      table.appendChild(name);
      table.appendChild(t);
      table.appendChild(d);
    });
    panel.appendChild(table);

    // Capture the played world, not the next tier chosen in the replay picker.
    const dailyForShare = getDailyChallenge();
    const stamp = getRunStamp();
    // A long-descent preview on the canonical world shares no seed (and never the flag).
    const sharedSeed = dailyForShare ? undefined : sharePracticeSeed(stamp);
    panel.appendChild(buildShareControls({
      time: totalTime,
      isBest,
      difficulty: getDifficulty ? getDifficulty() : DEFAULT_DIFFICULTY,
      airScore,
      practice: stamp.practice || !compareBest,
      ...(sharedSeed !== undefined ? { practiceSeed: sharedSeed } : {}),
      ...(dailyForShare ? { dailyChallenge: dailyForShare } : {}),
      dailyEligible: dailyForShare !== null && compareBest,
      getCapture: finishCapture,
      ...(finishCaptureWhen ? { captureWhen: finishCaptureWhen } : {}),
    }));

    return panel;
  }

  /** Provide the live renderer/scene/camera for share-image capture, or null
   *  (headless tests / pre-init) so the card uses its gradient fallback. */
  function getCaptureContext(): CaptureContext | null {
    if (!renderer || !scene || !camera) return null;
    return { renderer, scene, camera };
  }

  // Remove the course HUD DOM and clear the pending flash timer (dispose-audit teardown
  // / dev-HMR). buildHud appends #courseHud + #courseFlash to document.body, and a
  // finished run may have left a #courseResult panel; without this they linger over the
  // host page after disposeGame. The ghost snowman / sparkline GPU resources live in the
  // scene and are freed by disposeGame's scene sweep. Idempotent; init() rebuilds the HUD.
  function teardown() {
    furthestZ = START_Z;
    if (flashTimer) { clearTimeout(flashTimer); flashTimer = null; }
    hud.root?.remove();
    hud.flash?.remove();
    if (typeof document !== 'undefined') {
      document.getElementById('courseResult')?.remove();
    }
    hud = {};
    // Null the scene-owned handles so a remount rebuilds them. buildGates()/buildGhost()
    // early-return while these are truthy, so leaving them pointing at the disposed
    // scene's objects would silently skip adding the gates/ghost to the new scene. Their
    // GPU resources are freed by disposeGame's scene sweep; this only drops the handles.
    gateGroup = null;
    starGates = [];
    stars = 0;
    ghost = null;
    // Drop the init() handles too, so this singleton doesn't retain the disposed
    // renderer/camera/scene (and their object graph) after an embed/HMR unmount. init()
    // re-sets all of them on the next mount.
    scene = null;
    getTerrainHeight = null;
    createSnowman = null;
    renderer = null;
    camera = null;
    getDifficulty = null;
    // The finish arrival's capture closure holds the disposed renderer and scene too.
    finishCapture = getCaptureContext;
    finishCaptureWhen = undefined;
  }

  return {
    init,
    reset,
    update,
    getProgress,
    get dailyStars() { return starGates.length ? dailyStarCount() : null; },
    get firstCheckpointZ(): number { syncLayout(); return CHECKPOINT_Z[0]!; },
    flashAir,
    flashClear,
    flashDodge,
    flashNote,
    addAirScore,
    getAirScore,
    hideHud,
    onFinish,
    getCaptureContext,
    teardown,
    // exposed for potential tests
    get _config() {
      syncLayout();
      return { START_Z, FINISH_Z: courseFinishZ, CHECKPOINT_Z, COURSE_LENGTH, splitPoints };
    }
  };
})();

// CourseModule is imported directly by snowglider.js (issue #84).
