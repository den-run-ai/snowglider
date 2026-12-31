/**
 * Active leaderboard score-time bounds (physics v8 and v9).
 *
 * `npm run test:floor` measures 60 seeds × three jump policies for each tier.
 * Fastest v8 finishes: Bunny 23.00s, Blue 17.08s, Black 18.28s, Expert 17.52s.
 * Course distance / observed peak speed (18.46 / 13.76 / 10.21 / 10.24 seconds)
 * is only an estimate, not a proven lower bound, so each floor sits at 85% of
 * it: 15 / 11 / 8 / 8 seconds. The harness fails when a ranked floor is above
 * that bound, so a faster physics version cannot ship with the old floors.
 * The v4 through v7 boards measured slower runs and keep 15 / 15 / 10 / 10.
 *
 * Firestore rules and the classic local-auth fallback duplicate these literals;
 * tests/score-limits-sync-tests.js guards drift. Historical remote eras keep
 * their original bounds and are never combined with these current boards.
 */
export const MIN_VALID_SCORE_TIME = 11;
export const MAX_VALID_SCORE_TIME = 600;
export const MIN_SCORE_TIME_BY_DIFFICULTY = {
  bunny: 15,
  blue: MIN_VALID_SCORE_TIME,
  black: 8,
  expert: 8,
} as const;
