// The long run's way in and way out, on the result sheet (docs/LONG_DESCENT.md).
//
// A finished regular run is offered the long run to the lake. Any result of a
// long run is offered the way back to the classic run. Nothing is added to the
// start menu. The link carries a real address, so it also opens in a new tab; a
// plain click swaps the scene in place and starts the run.
import { isAutomatedClient } from '../analytics-env.js';
import { CANONICAL_FINISH_Z, CANONICAL_START_Z, DESCENT_PARAM, createLongDescent } from '../descent.js';
import type { Difficulty } from '../difficulty.js';

/** Parameters that name one particular run: a Daily, a friend's link or a practice seed. */
const RUN_IDENTITY_PARAMS = ['daily', 'level', 'cv', 'pv', 'beat', 'seed', 'via', 'target', 'runv'] as const;

/** Metres of each course, read from the plan so the copy cannot drift from it. */
export const CLASSIC_COURSE_LENGTH = CANONICAL_START_Z - CANONICAL_FINISH_Z;
export const LONG_COURSE_LENGTH = createLongDescent().courseLength;

/** Shown once when a long run starts, and its wording for a narrow screen. */
export const LONG_RUN_START_NOTE = `Long run · ${LONG_COURSE_LENGTH} m to the lake · not ranked`;
export const LONG_RUN_START_NOTE_COMPACT = `Long run · ${LONG_COURSE_LENGTH} m · not ranked`;

/**
 * Whether the start note may show. Off under automation, like the steer prompt,
 * so captured HUD layouts stay as they were. A test opts in with
 * `window.testHooks.longRunNoteEnabled`.
 */
export function longRunNoteWanted(): boolean {
  try {
    return !isAutomatedClient() || window.testHooks?.longRunNoteEnabled === true;
  } catch { return false; }
}

/**
 * The address of the classic or the long course on `tier`, built from the current
 * one. Whatever names another run (a Daily date, a friend's target, a practice
 * seed) is dropped, because the destination is a different course. Every other
 * parameter (render quality, forest choice, debug switches) is kept.
 */
export function courseUrl(href: string, tier: Difficulty, long: boolean): string {
  const url = new URL(href);
  for (const key of RUN_IDENTITY_PARAMS) url.searchParams.delete(key);
  url.searchParams.set('play', tier);
  if (long) url.searchParams.set(DESCENT_PARAM, 'long');
  else url.searchParams.delete(DESCENT_PARAM);
  return url.href;
}

export type CourseSwitchKind = 'offer' | 'back';

export interface CourseSwitchRun {
  /** The run crossed the finish line. */
  finished: boolean;
  /** The finish time is a plausible one for the level. */
  validFinish: boolean;
  /** The run was a Daily Mountain. */
  daily: boolean;
  /** The run's world was a practice world (`?seed=`, a Daily or a long run). */
  practice: boolean;
  /** The run was a long run. */
  long: boolean;
  /** An in-page `?test=` suite is running; it always gets the classic course. */
  testMode: boolean;
}

/**
 * What the result sheet offers after `run`, if anything. The long run is a
 * reward for finishing: it is offered after a finished regular run (a friend's
 * link counts), never after a crash, a Daily or a `?seed=` practice run. A long
 * run always shows the way back, whether it ended on the lake or on a boulder.
 */
export function courseSwitchFor(run: CourseSwitchRun): CourseSwitchKind | null {
  if (run.testMode) return null;
  if (run.long) return 'back';
  if (run.daily || run.practice || !run.finished || !run.validFinish) return null;
  return 'offer';
}

const COPY: Record<CourseSwitchKind, { title: string; caption: string }> = {
  offer: { title: 'Ski on to the lake', caption: `Bonus run · ${LONG_COURSE_LENGTH} m · harder · not ranked` },
  back: { title: 'Back to the classic run', caption: `${CLASSIC_COURSE_LENGTH} m · ranked` },
};

/** The words on the link, for tests and screen readers. */
export function courseSwitchCopy(kind: CourseSwitchKind): { title: string; caption: string } {
  return COPY[kind];
}

/**
 * Build the link. `onSwitch` receives the destination and the level picked on the
 * result sheet; without it the link is an ordinary one and loads the address.
 */
export function createCourseSwitch(
  kind: CourseSwitchKind,
  tier: Difficulty,
  onSwitch?: (url: string, tier: Difficulty) => void,
) {
  const link = document.createElement('a');
  link.id = 'courseSwitch';
  link.className = `course-switch course-switch-${kind}`;
  const title = document.createElement('strong');
  title.textContent = COPY[kind].title;
  const caption = document.createElement('span');
  caption.textContent = COPY[kind].caption;
  link.append(title, caption);
  link.setAttribute('aria-label', `${COPY[kind].title}. ${COPY[kind].caption}`);

  let selected = tier;
  function update() {
    link.href = courseUrl(window.location.href, selected, kind === 'offer');
  }

  function activate(event: MouseEvent) {
    // The address bar may have changed since the sheet opened (a level change).
    update();
    if (!onSwitch || event.defaultPrevented || event.button !== 0
      || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    onSwitch(link.href, selected);
  }

  update();
  link.addEventListener('click', activate);
  return {
    element: link,
    kind,
    setTier(next: Difficulty) {
      selected = next;
      update();
    },
    dispose() {
      link.removeEventListener('click', activate);
      link.remove();
    },
  };
}
