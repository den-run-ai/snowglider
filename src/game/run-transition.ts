// Explicit launch links preselect the level. They always wait for a real
// gesture, while in-page level changes pass their tier directly to setupScene.
import { isTestModeSearch } from '../test-mode.js';
import { DEFAULT_DIFFICULTY, isDifficulty, readStoredDifficulty, type Difficulty } from '../difficulty.js';
import { buildDailyChallengeUrl, createDailyChallenge, parseDailyChallenge } from '../daily-challenge.js';
import { readSharedRun } from '../shared-run.js';

const LAUNCH_PARAM = 'play';

export function readRunLaunch(search: string): Difficulty | null {
  const values = new URLSearchParams(search).getAll(LAUNCH_PARAM);
  if (values.length !== 1) return null;
  const value = values[0];
  return isDifficulty(value) ? value : null;
}

export function runLaunchUrl(
  href: string, difficulty: Difficulty, daily = parseDailyChallenge(new URL(href).search),
): string {
  if (daily.kind === 'daily') {
    // Changing level keeps the date, but drops a friend's time from another
    // course. The new scene rebuilds terrain and obstacles for that level.
    const challenge = createDailyChallenge(daily.challenge.date, difficulty);
    return buildDailyChallengeUrl(challenge, href,
      difficulty === daily.challenge.difficulty ? daily.targetMs ?? undefined : undefined);
  }
  const url = new URL(href);
  const invite = readSharedRun(url.search);
  if (invite && invite.difficulty !== difficulty) {
    for (const key of ['via', 'target', 'runv']) url.searchParams.delete(key);
  }
  url.searchParams.set(LAUNCH_PARAM, difficulty);
  return url.href;
}

// Captured before either the menu or scene initializes. Consuming the intent must
// not change the tier setupScene subsequently builds if boot timing changes.
const launchDifficulty = typeof window === 'undefined' ? null : readRunLaunch(window.location.search);
const dailyLaunch = typeof window === 'undefined' ? { kind: 'none' as const } : parseDailyChallenge(window.location.search);
let launchConsumed = false;

export function initialRunDifficulty(): Difficulty {
  if (dailyLaunch.kind === 'daily') return dailyLaunch.challenge.difficulty;
  if (launchDifficulty) return launchDifficulty;
  // The in-page regression harness exercises the original jump/avalanche model.
  if (typeof window !== 'undefined' && isTestModeSearch(window.location.search)) return DEFAULT_DIFFICULTY;
  return readStoredDifficulty();
}

export function isRunTransition(): boolean {
  return launchDifficulty !== null;
}

export function consumeRunLaunch(): Difficulty | null {
  if (launchConsumed || launchDifficulty === null) return null;
  launchConsumed = true;
  const url = new URL(window.location.href);
  // Preserve share links on reload and when copied from the address bar.
  // Unlike one-shot transitions, these must still describe the same run.
  if (readSharedRun(url.search)) return launchDifficulty;
  url.searchParams.delete(LAUNCH_PARAM);
  window.history.replaceState(window.history.state, '', url.href);
  return launchDifficulty;
}
