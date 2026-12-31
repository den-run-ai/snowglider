import { isAutomatedClient } from './analytics-env.js';
import type { StartupFailureCause } from './boot/startup-status.js';
import type { Difficulty } from './difficulty.js';
import { getDailySelection, getSharedRun, isSharedDaily } from './daily-session.js';
import { isPracticeMeadow } from './mountains/terrain.js';
import { getActiveDescent } from './descent.js';
import { getRunStamp } from './run-context.js';

/** Low-cardinality run context, without IDs, dates, seeds, targets or nonces. */
export function runTelemetryContext(
  difficulty: Difficulty,
  timingCompromised = false,
): Record<string, string | number> {
  const stamp = getRunStamp();
  const selection = getDailySelection();
  // The scene's locked invitation must describe the actual run. Never infer
  // entry from the current URL, or label an unrelated practice world as daily.
  const daily = selection.kind === 'daily' && stamp.practice &&
    selection.challenge.difficulty === difficulty &&
    selection.challenge.seed === stamp.seed &&
    selection.challenge.nonce === stamp.nonce &&
    selection.challenge.physicsVersion === stamp.physicsVersion;
  return {
    difficulty,
    physics_version: stamp.physicsVersion,
    practice: stamp.practice ? 'true' : 'false',
    timing_compromised: timingCompromised ? 'true' : 'false',
    run_mode: daily ? 'daily' : stamp.practice ? 'practice' : 'regular',
    // A course is locked to the scene, even when the URL has no practice flag.
    course: isPracticeMeadow() ? 'meadow' : getActiveDescent() !== null ? 'long' : 'classic',
    challenge_entry: daily ? (isSharedDaily() ? 'friend' : 'daily')
      : getSharedRun(difficulty) ? 'friend' : 'none',
  };
}

type RunAttempt = 'first' | 'second' | 'later';
export type RunHandoff = 'replay' | 'course_switch';
type RunEventName = 'game_start' | 'game_reset' | 'complete_run' | 'game_over';
type PageStep = 'menu_ready' | 'play_requested' | 'mountain_ready' | 'startup_failed'
  | 'startup_no_graphics' | 'startup_load_failed' | 'startup_error' | 'graphics_lost';
type RunStep = 'run_automated' | 'run_bunny' | 'run_blue' | 'run_black' | 'run_expert'
  | 'run_first_frame' | 'run_first_tuck' | 'run_held_steer'
  | 'run_touch' | 'run_touch_steer' | 'result_hidden'
  | 'run_slow_opening' | 'run_slow_spike' | 'run_slow_cumulative'
  | 'run_first_steer' | 'run_input_skew' | 'run_5s' | 'run_first_checkpoint' | 'run_slow'
  | 'run_hidden' | 'run_resumed' | 'result_shown' | 'replay_requested' | 'replay_first_frame'
  | 'course_switch_requested' | 'course_switch_first_frame';
interface PendingEvent {
  name: RunEventName | RunStep | PageStep | 'finish_timing_blocked' | 'scene_rebuild_failed';
  params: Record<string, string | number>;
}
interface Batch {
  queued: PendingEvent[];
  discarded: boolean;
}
interface TrackedRun extends Batch {
  steps: Set<RunStep>;
  started: boolean;
  handoff: RunHandoff | null;
  ended: boolean;
  context: Record<string, string | number>;
}

// Key by the existing game state, so disposal releases the tracker with the game.
// Resetting physics/intro preparation is not itself a playable start.
const runs = new WeakMap<object, TrackedRun>();
const TAB_RUNS_KEY = 'snowgliderTabRuns';
let tabRuns = 0;
// Auth/Analytics may finish loading after play or even after the result. Retain
// only bounded, primitive event data in memory, never game state or identity.
const pendingRuns = new Set<Batch>();
const MAX_PENDING_RUNS = 16;
let flushing = false;

function nextRunAttempt(): RunAttempt {
  try {
    const stored = typeof window === 'undefined' ? null : window.sessionStorage.getItem(TAB_RUNS_KEY);
    if (stored !== null && /^[0-3]$/.test(stored)) tabRuns = Math.max(tabRuns, Number(stored));
  } catch { /* In-memory counting still works when browser storage is denied. */ }
  tabRuns = Math.min(3, tabRuns + 1);
  try { window.sessionStorage.setItem(TAB_RUNS_KEY, String(tabRuns)); }
  catch { /* Telemetry must never prevent play in a restricted browser. */ }
  return tabRuns === 1 ? 'first' : tabRuns === 2 ? 'second' : 'later';
}

/** Flush on active frames and auth readiness, without delaying gameplay. */
export function flushRunTelemetry(): void {
  if (flushing || pendingRuns.size === 0) return;
  try {
    if (typeof window === 'undefined' || window.location.protocol === 'file:') return;
    const analytics = window.firebaseModules;
    if (typeof analytics?.logEvent !== 'function') return;
    flushing = true;
    for (const run of pendingRuns) {
      for (const event of run.queued) {
        try { analytics.logEvent(event.name, event.params); }
        catch {
          // Never follow a failed start with an orphan result. An optional
          // diagnostic failing must not suppress a later crash or finish.
          if (event.name === 'game_start') {
            run.discarded = true;
            break;
          }
        }
      }
      run.queued.length = 0;
      pendingRuns.delete(run);
    }
  } catch { /* Optional Analytics must never interrupt the run or its result. */ }
  finally { flushing = false; }
}

function logRunEvent(run: Batch, name: PendingEvent['name'],
                     params: Record<string, string | number>): void {
  if (run.discarded) return;
  run.queued.push({ name, params });
  pendingRuns.add(run);
  if (pendingRuns.size > MAX_PENDING_RUNS) {
    const oldest = pendingRuns.values().next().value;
    if (oldest) {
      oldest.discarded = true;
      oldest.queued.length = 0;
      pendingRuns.delete(oldest);
    }
  }
  flushRunTelemetry();
}

// One document can mount many scenes. Keep initial menu steps independent of
// attempts and queue them through the same bounded, late-Analytics path.
const pageSteps = new Set<PageStep>();
/** Returns whether this document had not yet reported the step. */
export function logPageStep(name: PageStep, difficulty: Difficulty): boolean {
  if (pageSteps.has(name)) return false;
  pageSteps.add(name);
  const params: PendingEvent['params'] = { difficulty, funnel_version: 2 };
  if (name === 'startup_failed') params.stage = pageSteps.has('play_requested') ? 'after_play' : 'preload';
  logRunEvent({ queued: [], discarded: false }, name, params);
  return true;
}

/** The menu is already closed and there is no playable destination attempt.
 * Keep the diagnostic independent of the disposed scene and any prior run. */
export function logSceneRebuildFailure(difficulty: Difficulty, reason: StartupFailureCause): void {
  const batch: Batch = { queued: [], discarded: false };
  logRunEvent(batch, 'scene_rebuild_failed', { difficulty, reason, funnel_version: 2 });
}

/** One observation of each boundary per playable attempt. The outcome and
 * replay controls belong to the old tier even after changing the next tier. */
export function markRunStep(state: object, name: RunStep, seconds?: number): void {
  const run = runs.get(state);
  if (!run || run.discarded || run.steps.has(name)) return;
  if (!run.started) {
    // Reset and early Replay may reuse a queued frame. Retain just the two
    // accepted touch flags until that frame, without claiming a start.
    if (name === 'run_touch' || name === 'run_touch_steer') run.steps.add(name);
    return;
  }
  const postRun = name === 'result_shown' || name === 'replay_requested' ||
    name === 'course_switch_requested' || name === 'result_hidden';
  if (run.ended !== postRun) return;
  if (name === 'result_hidden' && run.steps.has('result_shown')) return;
  if (name === 'run_resumed' && !run.steps.has('run_hidden')) return;
  run.steps.add(name);
  const params = { ...run.context };
  if (seconds !== undefined && Number.isFinite(seconds) && seconds >= 0) {
    params.sim_bucket = seconds < 5 ? 'under_5' : seconds < 20 ? '5_to_20' : '20_plus';
  }
  if (name === 'run_slow') run.context.timing_compromised = params.timing_compromised = 'true';
  logRunEvent(run, name, params);
  if (name === 'run_first_frame') {
    if (run.handoff === 'replay') markRunStep(state, 'replay_first_frame', seconds);
    if (run.handoff === 'course_switch') markRunStep(state, 'course_switch_first_frame', seconds);
  }
}

/** Carry only this decision into the destination attempt. A failed remount
 * cannot arm an unrelated start, and no previous scene is retained. */
export function requestRunHandoff(state: object, kind: RunHandoff): RunHandoff | null {
  const run = runs.get(state);
  if (!run?.ended || !run.steps.has('result_shown') ||
      run.steps.has('replay_requested') || run.steps.has('course_switch_requested')) return null;
  if (kind === 'replay') markRunStep(state, 'replay_requested');
  else markRunStep(state, 'course_switch_requested');
  return run.steps.has(kind === 'replay' ? 'replay_requested' : 'course_switch_requested') ? kind : null;
}

/** Prepare an attempt without claiming that the intro/assets have handed off.
 * Only replacing a previously playable attempt counts as the legacy reset event. */
export function prepareRunTelemetry(state: object, timingCompromised = false, handoff: RunHandoff | null = null): void {
  const previous = runs.get(state);
  // A repeated activation or a reset during the intro still prepares the same
  // handoff. Once play starts, a later Reset belongs to a separate attempt.
  if (previous?.handoff && !previous.started) handoff = previous.handoff;
  if (previous?.started) {
    logRunEvent(previous, 'game_reset', {
      ...previous.context,
      timing_compromised: timingCompromised ? 'true' : 'false',
    });
  }
  runs.set(state, { handoff, started: false, ended: false, steps: new Set(), context: {}, queued: [], discarded: false });
}

/** Called from the first active, visible loop frame, including Reset/Restart.
 * Repeated frames, visibility resumes and late start callbacks are idempotent. */
export function startRunTelemetry(state: object, difficulty: Difficulty): void {
  flushRunTelemetry();
  const current = runs.get(state);
  if (current?.started || current?.ended) return;
  const context = { ...runTelemetryContext(difficulty), run_attempt: nextRunAttempt(), funnel_version: 2 };
  const run: TrackedRun = { handoff: current?.handoff ?? null, started: true, ended: false, steps: new Set(), context, queued: [], discarded: false };
  runs.set(state, run);
  logRunEvent(run, 'game_start', { ...context });
  // The fixed event names are queryable even before GA4 custom dimensions
  // exist. Never generate a name from URL parameters or other player input.
  switch (difficulty) {
    case 'bunny': markRunStep(state, 'run_bunny'); break;
    case 'blue': markRunStep(state, 'run_blue'); break;
    case 'black': markRunStep(state, 'run_black'); break;
    case 'expert': markRunStep(state, 'run_expert'); break;
  }
  if (current?.steps.has('run_touch')) markRunStep(state, 'run_touch', 0);
  if (current?.steps.has('run_touch_steer')) markRunStep(state, 'run_touch_steer', 0);
  try {
    if (isAutomatedClient()) markRunStep(state, 'run_automated');
  } catch { /* Restricted browsers may not expose navigator or location. */ }
}

export interface RunEndTelemetry {
  outcome: 'finish' | 'crash';
  time: number;
  timingCompromised?: boolean;
  scoreEligible?: boolean;
  /** A plausible time on a ranked world would have qualified with intact timing. */
  eligibleWithoutTimingCheck?: boolean;
  reason?: string;
}

/** One terminal event per playable attempt, independent of auth/score saving.
 * Finish means reaching the end; score_eligible distinguishes ranked results
 * from practice, compromised timing or invalid score times. */
export function endRunTelemetry(state: object, result: RunEndTelemetry): void {
  const run = runs.get(state);
  if (!run?.started || run.ended) return;
  run.ended = true;
  const params: Record<string, string | number> = {
    ...run.context,
    timing_compromised: result.timingCompromised === true ? 'true' : 'false',
  };
  if (Number.isFinite(result.time) && result.time >= 0) params.time = result.time;
  if (result.outcome === 'finish') {
    params.score_eligible = result.scoreEligible === true ? 'true' : 'false';
    logRunEvent(run, 'complete_run', params);
    if (result.timingCompromised && result.eligibleWithoutTimingCheck && !result.scoreEligible) {
      // Leave the time metric on complete_run so it is counted only once.
      logRunEvent(run, 'finish_timing_blocked', {
        ...run.context, timing_compromised: 'true', score_eligible: 'false',
      });
    }
  } else {
    if (result.reason) params.reason = result.reason;
    logRunEvent(run, 'game_over', params);
  }
}
