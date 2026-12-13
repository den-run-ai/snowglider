// A daily selection is locked when the scene is built. URL edits, midnight,
// sign-in and result-screen tier browsing cannot relabel an already-built run.
import { parseDailyChallenge, type DailyChallenge, type DailyChallengeSelection } from './daily-challenge.js';
import { CANONICAL_WORLD_SEED, parseRunSeedParam, setWorldContext } from './run-context.js';
import { readSharedRun, type SharedRun } from './shared-run.js';
import type { Difficulty } from './difficulty.js';

let dailyFromFriend = false;
let invitation: SharedRun | null = null;
let selection: DailyChallengeSelection = { kind: 'none' };

/** Capture the invitation before the first world-generation draw. */
export function configureDailySession(search: string, now = new Date()): DailyChallengeSelection {
  selection = parseDailyChallenge(search, now);
  invitation = selection.kind === 'none' ? readSharedRun(search) : null;
  const params = new URLSearchParams(search);
  const via = params.getAll('via');
  dailyFromFriend = selection.kind === 'daily' && (selection.targetMs !== null ||
    (via.length === 1 && via[0] === 'share'));
  const urlSeed = parseRunSeedParam(search);
  // Lock the handling trial with the scene. Daily worlds are also marked
  // practice, but their timed results must always use the regular handling.
  const headingTrial = selection.kind === 'none' && invitation === null && urlSeed !== null
    && params.getAll('seed').length === 1
    && params.getAll('heading').length === 1 && params.get('heading') === '1';
  // Daily and invalid invitations cannot enter canonical score/ghost storage.
  setWorldContext(selection.kind === 'daily' ? selection.challenge.seed : urlSeed ?? CANONICAL_WORLD_SEED,
    selection.kind !== 'none' || urlSeed !== null, headingTrial);
  return selection;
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
}
