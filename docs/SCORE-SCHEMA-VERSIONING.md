# Changing the physics / remote score version

Physics versions have independent best-time fields and leaderboards. Updating the
active client must also preserve every earlier deployed schema: historical fields
remain on user documents, and cached clients can still write their own version.
Removing a historical field from either rules allowlist breaks ordinary profile
updates for players whose documents contain it.

For each `PHYSICS_VERSION` bump:

1. Append the version to `SHIPPED_REMOTE_VERSIONS` in
   `tests/lib/remote-score-schemas.js`. V3 is the first versioned remote schema;
   retain the unversioned schema and every version from V3 onward. Never rename
   the previous entry to the new version.
2. Add the new fields to both create and update allowlists in `firestore.rules`,
   with their plausibility bounds and independent monotonic-improvement checks.
   Keep all earlier fields, bounds, and checks. If the new version changes score
   limits, add a separate validator; do not change historical score validation.
3. Add the new tier collections with the intended authenticated-read and
   ranked/unranked write policies. Keep every historical collection's policy.
4. Update the classic fallback in `src/boot/local-auth.js`, the score script
   version in `vite.config.js`, the Daily Mountain link fixtures and the
   [example invitations](DAILY_CHALLENGE.md#link-format-and-validation). Keep
   earlier scoring graphs available for cached shells: add the outgoing version
   to the folders `publishScoreScripts` builds in `vite.config.js` and to the
   shell lists in `tests/cached-score-shell-tests.js` and
   `tests/pwa-build-artifact-tests.js`. After building, run
   `node tests/run-node-suite.js cached-score-shell` to exercise every path.
5. Run `node --import ./tests/loaders/register-ts-resolve.mjs
   tests/remote-version-sync-tests.js` and `npm run test:firebase`. Both consume
   the complete schema history. The emulator verifies historical profile updates,
   bounds, monotonic scores, independent versions, and collection permissions.
6. Deploy the additive Firestore rules before serving the new client. The existing
   CI `test` job builds the client once and `pwa` validates the artifact.
   `deploy-rules` then publishes the rules via the Rules REST API using the
   repository service-account secret. `build-pages` packages that same artifact
   after the rules succeed. Publication also requires the `e2e` gate.
7. Tell players that comparable personal bests and boards start fresh under the
   new physics version; existing historical data is retained.

The fast gate replaces the active schema with its successor: complete new-version
rules still fail compatibility checks if the edit drops a previously shipped
version. The Firebase mock accepts only the exact legacy and numeric-version tier
naming shapes; typos fail immediately.

Physics v9 uses the current ground height for the rider's 3D position. This
can change avalanche contact timing and whether the rider finishes. All tiers
start separate v9 bests and boards, using v8's per-tier bounds and 600-second
cap. Cached v8 clients retain `scores-v8/` and their own pending queue.
The new client uses `scores-v9/` and `snowgliderPendingSync_v9`.

Physics v8 increases ground acceleration and glide on every level. It shipped
on the v4 tier limits for a few hours; `npm run test:floor` then showed Blue's
15-second floor above the bound it derives from the fastest v8 runs. The v8
fields and boards now have their own validators (`isValidScoreTimeV8` and the
per-tier `...BunnyV8`, `...BlackV8`, `...ExpertV8`) with floors of
15 / 11 / 8 / 8 seconds for Bunny / Blue / Black / Expert. The change only
widens the v8 range, so every v8 record already stored stays valid and a page
cached from those hours keeps working. v4 through v7 keep their validators and
their 15 / 15 / 10 / 10 floors. Cached v7 pages still write v7 records through `scores-v7/`.
Their pending writes remain in `snowgliderPendingSync_v7` and stay separate
from the new v8 queue.

Physics v7 separates times set on the reshaped Black and Expert mountain from
v6 times. The ground beside those two runs changed. The floor of the run, Bunny
and Blue did not. One version covers every level, so personal bests and boards
start fresh on all four, as they did when v5 changed only the Expert kickers.
v7 keeps the 15 / 15 / 10 / 10 second floors and the 600-second cap, reuses the
v4 validators and ranks all four levels. The build publishes `scores-v5/`,
`scores-v6/` and `scores-v7/`. A v6 page still waiting on a device keeps
writing v6 records to the v6 boards and to its own pending queue
(`snowgliderPendingSync_v6`); the v7 client never reads or uploads them.

Physics v6 separates times set with the new steering and jump dynamics from
v5 times. Both versions rank all four levels independently using the same
15 / 15 / 10 / 10 second floors for Bunny / Blue / Black / Expert and a
600-second cap. Daily invitations carry the physics version alongside their
date and tier. A client rejects invitations for a different physics version.

Physics v5 changed Expert kicker takeoffs and moved touch jumps onto the fixed
input queue. It kept v4's per-tier limits and started fresh records on all levels.

Physics v4 separates the corrected tuck acceleration from v3 scores. The additive
rules retain unversioned and v3 fields/boards; personal bests and ranked Blue times
start fresh in v4. Bunny, Black and Expert were initially unranked and later
gained separate v4 boards. Historical records are retained and are never copied
into the v4 leaderboard.

v4 uses a 15 s active Blue plausibility floor; legacy/v3 keep 18 s. The sampled
fastest clean run was 21.87 s. Course length divided by the observed peak speed
gives a 17.75 s estimate, not a proven bound; 15 s leaves conservative headroom.
