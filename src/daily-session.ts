// A daily selection is locked when the scene is built. URL edits, midnight,
// sign-in and result-screen tier browsing cannot relabel an already-built run.
import { parseDailyChallenge, type DailyChallenge, type DailyChallengeSelection } from './daily-challenge.js';
import { CANONICAL_WORLD_SEED, parseRunSeedParam, setWorldContext } from './run-context.js';
import { readSharedRun, type SharedRun } from './shared-run.js';
import type { Difficulty } from './difficulty.js';
import { resolveDescentRun, setActiveDescent, type DescentId } from './descent.js';
import { isPracticeMeadow, setPracticeMeadow } from './mountains/terrain.js';
import { isTestModeSearch } from './test-mode.js';

let dailyFromFriend = false;
let invitation: SharedRun | null = null;
let selection: DailyChallengeSelection = { kind: 'none' };
let descent: DescentId | null = null;

/**
 * Enter the meadow only through an explicit menu gesture. Clear even a prior
 * Daily or friend invitation before the new scene draws its first world sample.
 */
export function configurePracticeMeadow(): void {
  clearDailySession();
  setWorldContext(CANONICAL_WORLD_SEED, true);
  setPracticeMeadow(true);
}

/** Capture the invitation before the first world-generation draw. */
export function configureDailySession(search: string, now = new Date()): DailyChallengeSelection {
  setPracticeMeadow(false);
  selection = parseDailyChallenge(search, now);
  invitation = selection.kind === 'none' ? readSharedRun(search) : null;
  const via = new URLSearchParams(search).getAll('via');
  dailyFromFriend = selection.kind === 'daily' && (selection.targetMs !== null ||
    (via.length === 1 && via[0] === 'share'));
  const urlSeed = parseRunSeedParam(search);
  // A long-descent preview (?descent=long) is a different course from the one the
  // boards, bests and Daily records describe, so it is always a practice run.
  // Daily Mountain, shared invitations and in-page suites keep the canonical course.
  const descentRun = resolveDescentRun(search, {
    daily: selection.kind !== 'none', invitation: invitation !== null, testMode: isTestModeSearch(search),
  });
  descent = descentRun.descent;
  // Daily and invalid invitations cannot enter canonical score/ghost storage.
  setWorldContext(selection.kind === 'daily' ? selection.challenge.seed : urlSeed ?? CANONICAL_WORLD_SEED,
    selection.kind !== 'none' || urlSeed !== null || descentRun.practice);
  return selection;
}

/** The descent this scene was built for, locked like the daily selection. */
export function getSessionDescent(): DescentId | null {
  return descent;
}

/**
 * The practice seed a share link may carry. A preview on the canonical world
 * sends none: the link then opens the ordinary game, never the canonical
 * mountain as an unranked practice world. Sharing always drops the descent flag,
 * because the link is rebuilt from the run and not from the address bar.
 */
export function sharePracticeSeed(stamp: { seed: number | null; practice: boolean }): number | undefined {
  if (isPracticeMeadow() || !stamp.practice || stamp.seed === null || selection.kind === 'daily') return undefined;
  if (descent !== null && stamp.seed === CANONICAL_WORLD_SEED) return undefined;
  return stamp.seed;
}

export function getDailySelection(): DailyChallengeSelection {
  return selection;
}

export function getDailyChallenge(): DailyChallenge | null {
  return selection.kind === 'daily' ? selection.challenge : null;
}

/** Bound to the scene like the daily selection, never to a later URL edit. */
export function getSharedRun(tier: Difficulty): SharedRun | null {
  return invitation?.difficulty === tier ? invitation : null;
}

export function isSharedDaily(): boolean {
  return dailyFromFriend;
}

export function clearDailySession(): void {
  dailyFromFriend = false;
  invitation = null;
  selection = { kind: 'none' };
  descent = null;
  setPracticeMeadow(false);
  setActiveDescent(null);
}
