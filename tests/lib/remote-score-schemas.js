// @ts-check
// Append-only history shared by the fast drift gate and the Firestore emulator.
// V1/V2 never shipped versioned remote names; V3 is the first. Never replace an
// old version: stored fields and old clients still require their original rules.
const SHIPPED_REMOTE_VERSIONS = Object.freeze([3, 4, 5, 6, 7, 8, 9]);
const TIERS = Object.freeze(/** @type {const} */ (['blue', 'bunny', 'black', 'expert']));

/** Score floors in seconds by validator family: v4 through v7 share one, v8 and v9 share another. */
const TIER_FLOORS = Object.freeze({
  4: Object.freeze({ blue: 15, bunny: 15, black: 10, expert: 10 }),
  // Physics v8 glides and tucks faster; tests/verification/plausibility_floor_harness.js
  // measures these bounds.
  8: Object.freeze({ blue: 11, bunny: 15, black: 8, expert: 8 }),
});

function schemaForVersion(version) {
  // v5 through v7 start new records with the same shape and per-tier score bounds as v4.
  // v8 and v9 keep the shape with new bounds. Pin the validator family independently
  // of the board and field namespaces.
  const validatorVersion = version >= 8 ? 8 : version >= 4 ? 4 : null;
  const floors = validatorVersion === null ? null : TIER_FLOORS[validatorVersion];
  const fieldSuffix = version === null ? '' : `V${version}`;
  const boardSuffix = version === null ? '' : `_v${version}`;
  return {
    version,
    label: version === null ? 'legacy' : `v${version}`,
    // Keep historical floors unchanged when a future version changes its floor.
    scoreValidator: version >= 4 ? `isValidScoreTimeV${validatorVersion}` : 'isValidScoreTime',
    leaderboardDocValidator: version >= 4 ? `validLeaderboardDocV${validatorVersion}` : 'validLeaderboardDoc',
    leaderboardUpdateValidator: version >= 4 ? `validLeaderboardUpdateV${validatorVersion}` : 'validLeaderboardUpdate',
    minTime: floors ? floors.blue : 18,
    maxTime: 600,
    tiers: TIERS.map(tier => ({
      tier,
      field: `bestTime${tier === 'blue' ? '' : tier[0].toUpperCase() + tier.slice(1)}${fieldSuffix}`,
      board: `leaderboard${boardSuffix}${tier === 'blue' ? '' : `_${tier}`}`,
      ranked: version >= 4 || tier === 'blue',
      minTime: floors ? floors[tier] : 18,
      scoreValidator: version >= 4 ? `isValidScoreTime${tier === 'blue' ? '' : tier[0].toUpperCase() + tier.slice(1)}V${validatorVersion}` : 'isValidScoreTime',
      leaderboardDocValidator: version >= 4 ? `validLeaderboardDoc${tier === 'blue' ? '' : tier[0].toUpperCase() + tier.slice(1)}V${validatorVersion}` : 'validLeaderboardDoc',
      leaderboardUpdateValidator: version >= 4 ? `validLeaderboardUpdate${tier === 'blue' ? '' : tier[0].toUpperCase() + tier.slice(1)}V${validatorVersion}` : 'validLeaderboardUpdate'
    }))
  };
}

const REMOTE_SCORE_SCHEMAS = Object.freeze([
  schemaForVersion(null),
  ...SHIPPED_REMOTE_VERSIONS.map(schemaForVersion)
]);

module.exports = { SHIPPED_REMOTE_VERSIONS, REMOTE_SCORE_SCHEMAS, schemaForVersion };
