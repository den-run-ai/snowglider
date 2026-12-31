// difficulty.ts — single source of truth for the SnowGlider difficulty tiers.
//
// Mirrors the score-limits.ts pattern: one config object is the spine, everything
// *reads* it, nothing hard-codes a tier. This first stage (the config spine + the
// kernel tuning API) lands the data and the type surface; later stacked PRs wire the
// selection, terrain/obstacle/avalanche tuning, per-tier leaderboards, and assists.
//
// Design anchors (see the difficulty-tiers proposal):
//   - Ski-resort trail ratings as the names: ● Bunny (Easy) / ■ Blue (Medium) /
//     ◆ Black (Hard), matching the green/yellow/red Slope-HUD language.
//   - Live runs always pass config.ski. Untuned calls retain the original
//     kernel defaults for compatibility and the no-input identity gate.
//
// This module is intentionally dependency-free (it only reads the score-limits
// floor), so it can be imported by the physics kernel without pulling in THREE.
import { MAX_VALID_SCORE_TIME, MIN_SCORE_TIME_BY_DIFFICULTY } from './score-limits.js';
import { getRunStamp, PHYSICS_VERSION, CANONICAL_WORLD_SEED } from './run-context.js';
// Type-only import: the lane shape lives next to the centerline primitive it feeds
// (course-line.ts, also THREE-free), and `import type` erases at build time so this
// stays a runtime-dependency-free module.
import type { CourseLineParams } from './course-line.js';
// Type-only too: the corridor shape lives next to the terrain seam that reads it.
import type { TerrainCorridorParams, KickerSpec } from './mountains/terrain.js';

/** The four difficulty tiers, keyed by their ski-resort trail rating. */
export type Difficulty = 'bunny' | 'blue' | 'black' | 'expert';

/**
 * The physics-kernel tuning struct. These are exactly the constants that were
 * hard-coded as locals inside `stepSnowmanPhysics` (src/snowman/physics.ts); the
 * kernel now takes this struct as an optional, BLUE-defaulted parameter so a tier
 * can vary the handling feel without forking the kernel. Only `config.ski` (a value
 * of this type) is ever passed into the kernel — never the whole DifficultyConfig —
 * which keeps the kernel pure and the no-input baseline frozen.
 */
export interface SnowmanPhysicsTuning {
  gravity: number;            // along-slope gravity (grounded)
  airGravity: number;         // downward gravity while airborne
  baseFriction: number;       // friction floor at low speed
  frictionRamp: number;       // extra friction added at high speed (max = base + ramp)
  gripBase: number;           // terrain-grip floor (edge bite on flats)
  carveLock: number;          // carveCharge past this reads + behaves as a carve
  carveBuild: number;         // per-second carve-charge build rate (held turn)
  carveRelease: number;       // per-second carve-charge release rate
  parallelTurnForce: number;  // skidded parallel turn authority (tight/pivoty)
  carveTurnForce: number;     // carved turn authority (wide/drawn-out arc)
  tuckAccel: number;          // straight-line tuck acceleration (Up, no steer)
  plowDecelLight: number;     // light-wedge brake deceleration
  plowDecelFull: number;      // full-wedge brake deceleration
  skidScrubMax: number;       // base wash-out scrub for an uncommitted (skidded) turn
  airControl: number;         // side force available while airborne
  // Freestyle tricks (#32): whether the kernel accepts in-air trick input (spins /
  // flips / grabs) on ANY jump — a deliberate manual pop AND a terrain kicker
  // (auto-jump), since kicker air is where touch players actually rotate. Expert-only.
  // False on every other tier, so the BLUE default — the tuning the physics-invariant
  // harness runs with — is byte-identical to the pre-freestyle kernel even under
  // airborne steering input (a non-freestyle kicker stays a non-player jump).
  freestyleTricks: boolean;
  // Per-tier jump availability (#47 round 2 / jump-system completion, workstream A).
  // Both default TRUE on Blue — the tuning the physics-invariant harness runs with —
  // so every existing caller and the frozen no-input baseline are byte-identical.
  // Bunny sets both false: Space/touch does nothing (no straight jump, no hop turn)
  // and terrain lips never loft — the easy tier is a calm, grounded learning run.
  // NOTE: `manualJump: false` + `autoJump: true` is an UNSUPPORTED combination — the
  // auto-jump gate keeps its `!controls.jump` takeoff-precedence term, so holding
  // Jump on such a tier would suppress auto-pops and diverge from the no-input
  // trajectory. No shipped tier uses it (see PHYSICS.md §4).
  manualJump: boolean;        // Space/touch straight jump + hop turn available
  autoJump: boolean;          // terrain-lip auto-pop fires
  // Landing-physics upgrade (workstream C): when true, an extreme manual-jump
  // landing — slamming the surface too hard (normal-impact speed past
  // LAND_WIPEOUT_NORMAL) or coming down mid-somersault — CRASHES (the #171
  // shatter, run over) instead of merely scrubbing. Expert-only: freestyle risk
  // gets real consequences; every other tier keeps the forgiving scrub.
  wipeouts: boolean;
  // Designed air (workstream E / JP-6): when true, the terrain auto-jump's takeoff
  // velocity derives from the LIP GEOMETRY the player actually rode off (convexity
  // along travel × speed, clamped — see PHYSICS.md §4.3) instead of the legacy
  // `6 + 0.3·speed` constant, so bigger ramps at higher speed give proportionally
  // bigger, physically plausible arcs — what makes the sculpted kickers work.
  // False everywhere but Expert (designed air is Expert-exclusive for now — adopted
  // plan decision §10.4, revisit for Black), so the frozen no-input auto-jump
  // constants never move.
  lipLaunch: boolean;
}

/**
 * Historical Blue constants, extracted verbatim from the kernel's former
 * hard-coded locals. This is the default tuning the kernel uses when no tier passes
 * its own, so the physics-invariant harness (which calls with no tuning) and the
 * frozen baseline stay bit-for-bit unchanged.
 */
export const BLUE_PHYSICS_TUNING: SnowmanPhysicsTuning = {
  gravity: 9.8,
  airGravity: 16,
  baseFriction: 0.012,
  frictionRamp: 0.020,
  gripBase: 0.6,
  carveLock: 0.6,
  carveBuild: 1.5,
  carveRelease: 3.0,
  parallelTurnForce: 19.0,
  carveTurnForce: 10.0,
  tuckAccel: 10.0,
  plowDecelLight: 3.14,
  plowDecelFull: 5.68,
  skidScrubMax: 0.10,
  airControl: 5.0,
  freestyleTricks: false,
  manualJump: true,
  autoJump: true,
  wipeouts: false,
  lipLaunch: false,
};

// V8 lets the skis accelerate sooner under gravity, even without Speed held.
// Scale both brake forces by exactly the same amount to preserve the stop
// thresholds at the green and blue slope boundaries. Flight gravity is unchanged.
const SLOPE_PULL = 1.25;
const LIVE_SKI = {
  ...BLUE_PHYSICS_TUNING,
  gravity: BLUE_PHYSICS_TUNING.gravity * SLOPE_PULL,
  plowDecelLight: BLUE_PHYSICS_TUNING.plowDecelLight * SLOPE_PULL,
  plowDecelFull: BLUE_PHYSICS_TUNING.plowDecelFull * SLOPE_PULL,
};

// Bunny keeps the lowest top speed and makes it easiest to hold a carve.
const BUNNY_PHYSICS_TUNING: SnowmanPhysicsTuning = {
  ...LIVE_SKI,
  baseFriction: 0.007,
  frictionRamp: 0.027,   // max 0.034
  gripBase: 0.7,
  carveLock: 0.45,
  carveBuild: 2.0,
  tuckAccel: 9,
  skidScrubMax: 0.06,
  // No jumps on Bunny (jump-system completion, workstream A): the jump verb —
  // straight pop AND hop turn — is off, and terrain lips never auto-pop, so the
  // grounded path's `pos.y = terrain` keeps the snowman glued over lips (reads as
  // a groomed run). Held-jump on Bunny is provably ≡ no-input (invariant harness).
  manualJump: false,
  autoJump: false,
};

const LIVE_BLUE_PHYSICS_TUNING: SnowmanPhysicsTuning = {
  ...LIVE_SKI,
  baseFriction: 0.004,
  frictionRamp: 0.025,   // max 0.029
  tuckAccel: 11.5,
  parallelTurnForce: 22,
  carveTurnForce: 12,
};

// Black keeps v7 drag at high speed, so releasing Speed can still
// check the skis before a tight bend or the next kicker.
const BLACK_PHYSICS_TUNING: SnowmanPhysicsTuning = {
  ...LIVE_SKI,
  baseFriction: 0.003,
  frictionRamp: 0.019,   // max 0.022
  gripBase: 0.5,
  carveLock: 0.72,
  carveBuild: 1.2,
  tuckAccel: 16,
  parallelTurnForce: 21,
  carveTurnForce: 11,
  skidScrubMax: 0.14,
  airControl: 3.0,
};

// Expert: Black's handling with the freestyle trick system unlocked (#32). The tier
// after Hard is not a new physics feel — it is the same unforgiving Black setup plus
// the in-air trick vocabulary (spin/flip/grab on a manual jump), which adds its own
// risk: an under-rotated trick spoils the landing. Kernel gating lives behind this
// single flag, so every other tier's air phase is byte-identical to today.
const EXPERT_PHYSICS_TUNING: SnowmanPhysicsTuning = {
  ...BLACK_PHYSICS_TUNING,
  freestyleTricks: true,
  // Freestyle risk with real consequences (workstream C): an over-harsh or
  // mid-rotation landing on Expert is a crash (shatter), not just a scrub.
  wipeouts: true,
  // Designed air (workstream E): Expert's lips launch from the geometry the player
  // rode off — required for the sculpted kickers below to produce real arcs.
  lipLaunch: true,
};

/**
 * Per-tier avalanche tuning (the `avalanche` block of a difficulty config). The slide is
 * "the mountain chasing you": a tier can make it fire earlier, run faster, and pack more
 * boulders (Black), or turn it off entirely (Bunny). Only these numbers reach the
 * AvalancheSystem (via scene-setup) — never the kernel. `boulderCount` sizes the
 * InstancedMesh; `triggerDistance` is how far downhill the player travels before a slide
 * (re)arms; `slideSpeedBase`/`slideSpeedJitter` set each boulder's initial downhill speed
 * (`-(base + random()*jitter)` m/s). Black's numbers are PROVISIONAL — they are validated
 * and tuned against the follow-the-line winnability harness (D3.2d), the quantitative gate
 * the ranked flip depends on.
 */
export interface AvalancheTuning {
  enabled: boolean;         // false ⇒ this tier has no avalanche (Bunny) — the slide never arms
  triggerDistance: number;  // downhill units the player travels before a slide (re)arms
  boulderCount: number;     // boulders in the slide (sizes the InstancedMesh)
  slideSpeedBase: number;   // base initial downhill boulder speed (m/s)
  slideSpeedJitter: number; // random 0..jitter added to the base, per boulder
}

/**
 * BLUE == today's shipped slide, extracted VERBATIM: the 80 u trigger distance and 120
 * boulders that lived as `AVALANCHE_TRIGGER_DISTANCE`/`AVALANCHE_BOULDER_COUNT`, and the
 * `-(7 + random()*3)` m/s per-boulder speed that lived in avalanche.ts `trigger()`. So the
 * default tier's avalanche stays byte-identical — the same boulder count draws from the
 * same Math.random() stream in the same order (the byte-identical guardrail).
 */
export const BLUE_AVALANCHE: AvalancheTuning = {
  enabled: true,
  triggerDistance: 80,
  boulderCount: 120,
  slideSpeedBase: 7,
  slideSpeedJitter: 3,
};

/**
 * A difficulty tier's full config. This stage carries the identity, the picker copy,
 * the per-tier seed, the kernel ski tuning, and the per-tier plausibility floor.
 * Terrain / obstacle / avalanche / surface / assist tuning are added by later stacked
 * PRs as each lands, so this interface grows additively rather than shipping a wide
 * speculative surface up front.
 */
export interface DifficultyConfig {
  id: Difficulty;
  label: string;            // "● Bunny", "■ Blue", "◆ Black"
  blurb: string;            // one-line description for the start-screen picker
  seed: number;             // base seed (derives the per-tier RNG streams in a later PR)
  ski: SnowmanPhysicsTuning;
  // Each ranked tier submits to its own physics-versioned leaderboard.
  ranked: boolean;
  // Conservative per-tier score floor (seconds), measured by test:floor and kept
  // in sync with the client, offline store and Firestore rules.
  minScoreTime: number;
  // The descent centerline shape (course-line.ts reads this + `seed`). Bunny/Blue are
  // STRAIGHT (`curviness 0` ⇒ `laneX ≡ 0`), so their terrain/gates/obstacles stay
  // byte-identical to today; Black winds. Only the line *data* lands here for now — the
  // terrain corridor, gates, and obstacle field that read it are wired in later D3.2
  // sub-PRs, so this PR is no felt change for any tier.
  line: CourseLineParams;
  // The winding-corridor terrain shape (mountains/terrain.ts banks the skiable channel
  // onto the `line` and raises walls off it). Present ONLY for tiers whose terrain winds
  // (Black); absent ⇒ straight tiers build today's exact terrain — the byte-identical
  // guardrail. Wired into the run by scene-setup.ts before the mesh is built (D3.2b).
  terrain?: TerrainCorridorParams;
  // Sculpted kickers on the course line (JP-6, workstream E): ramps rising to a lip
  // that drops off, centered laterally at `laneX(z)`. Absent ⇒ byte-identical terrain
  // (the same guardrail pattern as `terrain` above). Expert-exclusive for now
  // (adopted plan decision §10.4); wired by scene-setup.ts before the mesh is built,
  // added in the ONE canonical height source (mountains/terrain.ts) that both the
  // mesh and the physics sampler consume — the §2.2 two-formula contract.
  features?: KickerSpec[];
  // The per-tier avalanche slide (scene-setup.ts builds the AvalancheSystem from it).
  // Blue is today's shipped slide (byte-identical); Bunny turns it off; Black fires
  // earlier, faster, and heavier. Required so every tier is explicit and scene-setup
  // needs no fallback. Black's numbers are provisional — the follow-the-line winnability
  // harness (D3.2d) is where they get tuned for real (the ranked-flip gate).
  avalanche: AvalancheTuning;
}

// The classic straight fall line: `laneX ≡ 0` everywhere. Shared by Bunny + Blue so
// their course is provably unchanged (the byte-identical guardrail).
const STRAIGHT_LINE: CourseLineParams = { curviness: 0, amplitude: 0, controlPoints: 0 };

const BUNNY: DifficultyConfig = {
  id: 'bunny',
  label: '● Bunny',
  // Picker copy is intentionally tier-identity only (Easy/Medium/Hard) for now: it
  // must not promise mechanics that aren't wired yet (no avalanche / gentler terrain).
  // The richer flavour copy lands with the per-tier tuning PR, where it becomes true.
  // Honest about the tier's control surface: Bunny has no jump verb at all
  // (ski.manualJump/autoJump false), so the picker says so up front.
  blurb: 'Easy — the gentlest way down. No jumps, just carving.',
  seed: 1001,
  ski: BUNNY_PHYSICS_TUNING,
  ranked: true, // independently ranked after the per-tier floor / winnability gates
  minScoreTime: MIN_SCORE_TIME_BY_DIFFICULTY.bunny,
  line: STRAIGHT_LINE, // easy tier stays a straight fall line
  // Bunny has NO avalanche — the easy tier is a calm learning run. `enabled: false` keeps
  // the AvalancheSystem inert (main-loop skips the trigger), and triggerDistance Infinity is
  // belt-and-suspenders. boulderCount stays a valid non-zero so the InstancedMesh is sound.
  avalanche: { ...BLUE_AVALANCHE, enabled: false, triggerDistance: Infinity },
};

const BLUE: DifficultyConfig = {
  id: 'blue',
  label: '■ Blue',
  blurb: 'Medium — the classic SnowGlider run.',
  seed: 1002,
  ski: LIVE_BLUE_PHYSICS_TUNING,
  ranked: true, // the classic, measured, ranked board
  minScoreTime: MIN_SCORE_TIME_BY_DIFFICULTY.blue,
  line: STRAIGHT_LINE, // the classic straight run — byte-identical to today
  avalanche: BLUE_AVALANCHE, // today's exact slide — the byte-identical guardrail
};

const BLACK: DifficultyConfig = {
  id: 'black',
  label: '◆ Black',
  blurb: 'Hard — for confident skiers.',
  seed: 1003,
  ski: BLACK_PHYSICS_TUNING,
  ranked: true, // independently ranked after the per-tier floor / winnability gates
  minScoreTime: MIN_SCORE_TIME_BY_DIFFICULTY.black,
  // The winding corridor — "the line is the difficulty". A ±18 u serpentine of ~5
  // turns over the run; the fixed seed (1003) makes it identical for everyone. Tuned
  // for real against Black's #240 physics in a later D3.2 sub-PR (terrain + winnability).
  line: { curviness: 1, amplitude: 18, controlPoints: 5 },
  // Set that line in a valley between two ridges (mountains/valley.ts): a floor at least
  // 14 u wide that is the mountain's own surface (the on-line feel is unchanged), walls of
  // about 9 u ramp and 10 u height on average that change along the run, ridge crests
  // beyond them and open slopes outside. Running straight when the line turns still
  // climbs a wall, and the walls still funnel avalanche boulders down the valley.
  // `relief` picks which valley. Candidates 0 to 9 were tried and kept only if the gates
  // hold: the scripted line-follower of tests/run-seed-world-tests.js finishes every run
  // and the winnability harness passes (a slow rider is always caught). Expert takes the
  // first that passes (0). Black takes 3: its other passing candidate, 0, leaves no
  // hazard within 4 m of the line, while 3 keeps the forest beside the line about as
  // tight as it was (docs/PHYSICS.md 2.4).
  terrain: { channelHalfWidth: 7, wallRamp: 9, wallHeight: 10, relief: 3 },
  // The Black slide is the mountain chasing you: it arms sooner (60 u vs Blue's 80 ⇒ more
  // slides over the run), the boulders start faster (-(9 + rand*3) vs -(7 + rand*3)), and it
  // packs more of them (150 vs 120 ⇒ a broader, harder-to-flank wall). PROVISIONAL — tuned
  // against the follow-the-line winnability harness so a skilled Black line still escapes
  // (D3.2d); the corridor walls funnel these boulders down the channel onto the fast line.
  avalanche: { enabled: true, triggerDistance: 60, boulderCount: 150, slideSpeedBase: 9, slideSpeedJitter: 3 },
};

// Expert (◆◆ double black): the tier after Hard. Same winding corridor + heavy slide
// as Black (values copied, own seed so the line is its own course), same ski feel —
// what changes is the unlocked freestyle trick system (ski.freestyleTricks). It
// competes on its own board, with its own measured plausibility floor.
const EXPERT: DifficultyConfig = {
  id: 'expert',
  label: '◆◆ Expert',
  blurb: 'Expert — freestyle: spin, flip & grab in the air.',
  seed: 1004,
  ski: EXPERT_PHYSICS_TUNING,
  ranked: true, // independently ranked after the per-tier floor / winnability gates
  minScoreTime: MIN_SCORE_TIME_BY_DIFFICULTY.expert,
  // Black's serpentine, re-seeded: the same difficulty of line, its own fixed course.
  line: { curviness: 1, amplitude: 18, controlPoints: 5 },
  // The same kind of valley as Black, its own mountain (`relief` 0).
  terrain: { channelHalfWidth: 7, wallRamp: 9, wallHeight: 10, relief: 0 },
  // Designed air (JP-6): three sculpted kickers spaced down the run, each centered
  // on the course line (laneX at its lip) and spanning the channel floor
  // (halfWidth == channelHalfWidth). The u² ramp profile is steepest AT the lip
  // (~0.86 rise/run for 3 u over 7 u ≈ 40° lip pitch), which is what the
  // lip-consistent launch converts to air — a committed straight run launches a
  // real arc; a cautious line can brake or skirt the taper. The lip crossing
  // and landing checks live in tests/kicker-launch-tests.js, independently
  // of the follow-the-line winnability gate.
  features: [
    { z: -70, length: 7, halfWidth: 7, height: 3.0 },
    { z: -110, length: 7, halfWidth: 7, height: 3.0 },
    { z: -150, length: 7, halfWidth: 7, height: 3.0 },
  ],
  avalanche: { enabled: true, triggerDistance: 60, boulderCount: 150, slideSpeedBase: 9, slideSpeedJitter: 3 },
};

/** All tiers in display order (easy → hard). */
export const DIFFICULTIES: readonly DifficultyConfig[] = [BUNNY, BLUE, BLACK, EXPERT];

/** Keep classic physics and legacy score APIs on Blue when no tier is supplied. */
export const DEFAULT_DIFFICULTY: Difficulty = 'blue';

/** The welcome screen and the scene it builds start new players on Bunny. */
const FIRST_RUN_DIFFICULTY: Difficulty = 'bunny';

/** localStorage key for the player's last-chosen tier. */
export const DIFFICULTY_STORAGE_KEY = 'snowgliderDifficulty';

const BY_ID: Record<Difficulty, DifficultyConfig> = {
  bunny: BUNNY,
  blue: BLUE,
  black: BLACK,
  expert: EXPERT,
};

/** Type guard: is `value` one of the known difficulty ids? */
export function isDifficulty(value: unknown): value is Difficulty {
  return value === 'bunny' || value === 'blue' || value === 'black' || value === 'expert';
}

/** Resolve a tier id to its config, falling back to the default tier. */
export function getDifficultyConfig(id: unknown): DifficultyConfig {
  return isDifficulty(id) ? BY_ID[id] : BY_ID[DEFAULT_DIFFICULTY];
}

// --- Per-tier scoring storage names (single source of truth) -----------------
// Blue maps to the ORIGINAL un-suffixed names so the existing leaderboard collection,
// the `users/{uid}.bestTime` field, and the `snowgliderBestTime` localStorage key keep
// working untouched — no migration of live Blue scores. Bunny/Black get sibling names.

/** localStorage key for a tier's best time. */
/** Sidecar key for the run-provenance stamp next to a tier's local best time. */
export function localBestMetaKey(tier: Difficulty = DEFAULT_DIFFICULTY): string {
  return `${localBestTimeKey(tier)}_meta`;
}

/** Stamp the just-recorded local best with its run provenance (#400): the run
 *  seed (null while unseeded) and the PHYSICS_VERSION that produced the time,
 *  so a future replay/ranked mode knows whether the record is reproducible and
 *  against which kernel. A SIDECAR key: the legacy bare-number best-time value
 *  and every existing reader stay byte-for-byte unchanged. Best-effort — a
 *  blocked storage write must never break score recording.
 *
 *  Lives HERE (not scores.ts) so every local-best write path can stamp without
 *  pulling the Firebase SDK into its module graph: scores.ts imports the
 *  gstatic CDN modules, and result-overlay.ts is part of the game orchestrator
 *  graph that must still boot when the CDN is blocked and the local fallback is
 *  installed (Codex review, PR #407 P1). */
export function stampLocalBestMeta(
  tier: Difficulty = DEFAULT_DIFFICULTY,
  stamp: ReturnType<typeof getRunStamp> = getRunStamp(),
): void {
  try {
    // Copied Firebase modules pass the live bundled game's captured stamp.
    localStorage.setItem(localBestMetaKey(tier), JSON.stringify(stamp));
  } catch {
    // Storage write failed (quota, private mode): the time itself already saved,
    // but a PREVIOUS run's sidecar may still sit under this key — leaving it
    // would falsely attribute the new time to the old seed/nonce. Better an
    // unstamped (non-replayable) record than a mis-stamped one (Codex review
    // PR #407).
    try { localStorage.removeItem(localBestMetaKey(tier)); } catch { /* unreachable storage; nothing to invalidate */ }
  }
}

/** Read a tier's run-provenance stamp ({seed, nonce, physicsVersion}) or null.
 *  The nonce is part of the replay identity: two runs on the SAME world seed use
 *  different run-scoped streams (physics auto-turns, avalanche spawns) unless
 *  their nonces match, so a replay consumer needs it back out of the stamp
 *  (Codex review PR #407). Stamps written before the nonce existed read as 0 —
 *  the pinned practice-world value. */
export function readLocalBestMeta(tier: Difficulty = DEFAULT_DIFFICULTY): { seed: number | null; nonce: number; physicsVersion: number } | null {
  try {
    const raw = localStorage.getItem(localBestMetaKey(tier));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const rec = parsed as { seed?: unknown; nonce?: unknown; physicsVersion?: unknown };
    if (typeof rec.physicsVersion !== 'number') return null;
    return {
      seed: typeof rec.seed === 'number' ? rec.seed : null,
      nonce: typeof rec.nonce === 'number' ? rec.nonce : 0,
      physicsVersion: rec.physicsVersion,
    };
  } catch {
    return null;
  }
}

/** Is a tier's stored local best provenance-compatible with the CURRENT world —
 *  same physics version AND same world seed as this session's run stamp?
 *
 *  The automatic leaderboard-sync paths (recordScore's stored-best backfill and
 *  the sign-in backfill) must consult this before promoting an EXISTING local
 *  best to the global board: a best carried over from a different world/kernel
 *  (a pre-canonical unstamped record, or a stamp from another physics version)
 *  was earned on a different obstacle field and would contaminate the
 *  supposedly comparable board (Codex review PR #407). An unstamped best reads
 *  as incompatible. The just-finished run's OWN time never needs this check —
 *  it was earned in the current world by construction. */
export function localBestProvenanceCompatible(tier: Difficulty = DEFAULT_DIFFICULTY): boolean {
  const meta = readLocalBestMeta(tier);
  if (!meta) return false;
  const stamp = getRunStamp();
  if (meta.physicsVersion !== stamp.physicsVersion) return false;
  // Ranked local bests are CANONICAL-world records by construction (practice
  // finishes never write one), so eligibility compares the stamp against the
  // canonical seed — NOT the active session's world, which is startup-timing
  // and URL dependent: auth can restore before setupScene installs any world
  // (stamp seed null) or while a ?seed= practice world is active, and neither
  // must reject a valid canonical best (Codex review PR #407, two rounds).
  // Harness stamps (whatever seed the suite set, incl. null) keep matching via
  // the stamp-equality clause.
  return meta.seed === CANONICAL_WORLD_SEED || meta.seed === stamp.seed;
}

/** The ACTIVE (competitive) per-tier best-time key, namespaced by the physics/
 *  world version (#403 review): a PHYSICS_VERSION bump changes the surface or
 *  the seeded obstacle field, so times across versions are not comparable — the
 *  current-ruleset PB, the leaderboard-eligible effectiveBestTime, and the
 *  sign-in backfill all read THIS key and start fresh on a bump. */
export function localBestTimeKey(tier: Difficulty): string {
  return versionedBestTimeKey(tier, PHYSICS_VERSION);
}

function versionedBestTimeKey(tier: Difficulty, version: number): string {
  const base = `snowgliderBestTime_v${version}`;
  return tier === 'blue' ? base : `${base}_${tier}`;
}

/** The pre-versioning key: retained, read-only, as the player's HISTORICAL
 *  all-time record (never resubmitted to a current-version leaderboard; an
 *  all-time display can surface it later — #247). */
export function legacyBestTimeKey(tier: Difficulty): string {
  return tier === 'blue' ? 'snowgliderBestTime' : `snowgliderBestTime_${tier}`;
}

// Split/ghost storage names. Unlike best-time, these are suffixed for EVERY tier
// (Blue included) — the historical scheme in course.ts, whose one-time
// `migrateLegacyLocalKeys` moved the pre-tier un-suffixed keys onto `…_blue`. These
// exports are the single source of truth the offline layer reuses instead of
// re-deriving the strings (see src/offline/offline-store.ts); course.ts still owns
// its own literals today — tests/offline-store-tests.js pins the format so the two
// can never drift.

/** localStorage base name for a tier's best splits (per-tier suffixed, Blue included). */
export const LOCAL_BEST_SPLITS_BASE = 'snowgliderBestSplits';

/** localStorage base name for a tier's ghost recording (per-tier suffixed, Blue included). */
export const LOCAL_GHOST_BASE = 'snowgliderGhost';

/** localStorage key for a tier's best splits. Suffixed for every tier (Blue included). */
export function localBestSplitsKey(tier: Difficulty): string {
  return `${LOCAL_BEST_SPLITS_BASE}_${tier}`;
}

/** localStorage key for a tier's ghost recording. Suffixed for every tier (Blue included). */
export function localGhostKey(tier: Difficulty): string {
  return `${LOCAL_GHOST_BASE}_${tier}`;
}

/** Firestore leaderboard collection name for a tier, namespaced by the physics/
 *  world version — the REMOTE half of the localBestTimeKey scheme (#403 review
 *  tail): a PHYSICS_VERSION bump changes the surface or the seeded obstacle
 *  field, so remote times across versions are not comparable either. Without
 *  this, a returning player's faster pre-bump REMOTE record would shadow their
 *  current-version result forever through the `Math.min`/monotonic guards in
 *  scores.ts and firestore.rules. Each version reads and writes its own board;
 *  the pre-versioning collections stay behind (historical, still readable —
 *  legacyLeaderboardCollectionName). firestore.rules must name the ACTIVE
 *  collections literally (rules cannot import JS), so the two are kept in
 *  lockstep by tests/remote-version-sync-tests.js — bumping PHYSICS_VERSION
 *  without extending the rules fails the suite, and until the new rules deploy
 *  the client's writes fail CLOSED (rejected server-side, kept locally, resynced
 *  by the sign-in backfill once the rules are live). */
export function leaderboardCollectionName(tier: Difficulty): string {
  const base = `leaderboard_v${PHYSICS_VERSION}`;
  return tier === 'blue' ? base : `${base}_${tier}`;
}

/** The pre-versioning leaderboard collection for a tier: retained, read-only
 *  historical boards (an all-time display can surface them later — #247). */
export function legacyLeaderboardCollectionName(tier: Difficulty): string {
  return tier === 'blue' ? 'leaderboard' : `leaderboard_${tier}`;
}

/** Field on `users/{uid}` holding a tier's best time — version-namespaced like
 *  the leaderboard collection above and for the same reason: the stored-best
 *  read in updateUserBestTime (scores.ts) computes `Math.min(storedBest, time)`
 *  and the rules only accept monotonic improvements per field, so an
 *  unversioned field would let a pre-bump best shadow every current-version
 *  run. Kept in lockstep with firestore.rules by
 *  tests/remote-version-sync-tests.js. */
export function userBestTimeField(tier: Difficulty): string {
  return `${legacyUserBestTimeField(tier)}V${PHYSICS_VERSION}`;
}

/** The pre-versioning `users/{uid}` best-time field for a tier: retained as the
 *  player's historical record (never compared against current-version runs). */
export function legacyUserBestTimeField(tier: Difficulty): string {
  if (tier === 'bunny') return 'bestTimeBunny';
  if (tier === 'black') return 'bestTimeBlack';
  if (tier === 'expert') return 'bestTimeExpert';
  return 'bestTime';
}

/** Resolve the Storage to read/write the tier from: the passed one, else the
 *  ambient localStorage when present (browser), else null (Node / no DOM). */
function resolveStorage(storage?: Storage | null): Storage | null {
  if (storage !== undefined) return storage;
  return typeof localStorage !== 'undefined' ? localStorage : null;
}

// Before Bunny became the welcome tier, a player could finish on Blue without
// touching the picker. Recognize those visits without migrating historic scores.
function hasBlueFinish(storage: Storage): boolean {
  for (let version = PHYSICS_VERSION; version >= 0; version--) {
    const key = version ? versionedBestTimeKey('blue', version) : legacyBestTimeKey('blue');
    const time = Number(storage.getItem(key));
    if (time >= BLUE.minScoreTime && time <= MAX_VALID_SCORE_TIME) return true;
  }
  return false;
}

/** Keep a saved choice or the old Blue default for returning finishers. */
export function readStoredDifficulty(storage?: Storage | null): Difficulty {
  try {
    const s = resolveStorage(storage);
    if (!s) return FIRST_RUN_DIFFICULTY;
    const raw = s.getItem(DIFFICULTY_STORAGE_KEY);
    if (isDifficulty(raw)) return raw;
    return hasBlueFinish(s) ? 'blue' : FIRST_RUN_DIFFICULTY;
  } catch {
    return FIRST_RUN_DIFFICULTY;
  }
}

/** Resolve the tier for a starting run: prefer a valid live picker choice (the
 *  current session's visible selection), else the welcome tier from storage.
 *  This keeps the run honest when storage writes are blocked (private mode), where
 *  the picker highlight changes but `setItem` silently fails — the live pick wins. */
export function resolveActiveDifficulty(livePick: unknown, storage?: Storage | null): Difficulty {
  return isDifficulty(livePick) ? livePick : readStoredDifficulty(storage);
}

/** Does a run on `runTier` need the scene rebuilt for it? The corridor/gates/obstacles/
 *  avalanche are baked once from `builtTier` (the tier setupScene ran on); they only match
 *  the run when the tiers agree. `legacyTestMode` suppresses rebuilds only for the in-page ?test= harness;
 *  browser E2E tests must follow the same tier transitions as players. Pure decision core of
 *  snowglider.ts `maybeRebuildForRunTier`; the scene changes stay there. */
export function runTierNeedsRebuild(runTier: Difficulty, builtTier: Difficulty, legacyTestMode: boolean): boolean {
  return !legacyTestMode && runTier !== builtTier;
}

/** Persist the player's chosen tier. No-op (never throws) when storage is
 *  unavailable (private mode / Node). */
export function storeDifficulty(id: Difficulty, storage?: Storage | null): void {
  try {
    const s = resolveStorage(storage);
    if (s) s.setItem(DIFFICULTY_STORAGE_KEY, id);
  } catch {
    /* storage unavailable; the choice simply won't persist */
  }
}
