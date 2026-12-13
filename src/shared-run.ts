// A friend's target is display-only. Never use it as the player's best, a
// leaderboard time, a clock input, or a source of world/physics configuration.
import { isDifficulty, type Difficulty } from './difficulty.js';
import { isValidDailyTargetMs, parseDailyChallenge } from './daily-challenge.js';
import { PHYSICS_VERSION } from './run-context.js';

export const PUBLIC_URL = 'https://snowglider.ai/';

export interface SharedRun {
  readonly difficulty: Difficulty;
  readonly targetMs: number | null;
}

/** Construct from the completed run, never from incoming tracking parameters. */
export function buildSharedRunUrl(difficulty: Difficulty, targetMs?: number, practiceSeed?: number): string {
  if (!isDifficulty(difficulty)) return PUBLIC_URL;
  const url = new URL(PUBLIC_URL);
  url.searchParams.set('play', difficulty);
  url.searchParams.set('via', 'share');
  if (practiceSeed !== undefined) {
    // Only the game's own normalized practice seed can travel. The receiving
    // session is still classified as practice and can't accept a target.
    if (Number.isInteger(practiceSeed) && practiceSeed >= 0 && practiceSeed <= 0xffffffff) {
      url.searchParams.set('seed', String(practiceSeed));
    }
  } else if (isValidDailyTargetMs(targetMs, difficulty)) {
    url.searchParams.set('target', String(targetMs));
    url.searchParams.set('runv', String(PHYSICS_VERSION));
  }
  return url.href;
}

/** Daily invitations have their own stricter identity and reserved beat/pv fields. */
export function readSharedRun(search: string): SharedRun | null {
  if (parseDailyChallenge(search).kind !== 'none') return null;
  const params = new URLSearchParams(search);
  const single = (key: string) => {
    const values = params.getAll(key);
    return values.length === 1 ? values[0] : undefined;
  };
  const difficulty = single('play');
  if (!isDifficulty(difficulty) || single('via') !== 'share') return null;
  const raw = single('target');
  const ms = raw && /^[1-9]\d{4,5}$/.test(raw) ? Number(raw) : null;
  const comparable = !params.has('seed') && single('runv') === String(PHYSICS_VERSION)
    && isValidDailyTargetMs(ms, difficulty);
  return { difficulty, targetMs: comparable ? ms : null };
}
