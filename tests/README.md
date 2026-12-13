# SnowGlider Tests

This directory contains tests for the SnowGlider game. The tests are designed to verify core game functionality including terrain generation, physics, collision detection, and user controls.

## Test Types

There are eleven main types of tests:

1. **Terrain Tests** (`terrain-tests.js`)
   - Tests for terrain height calculations
   - Downhill direction vector validation
   - Terrain gradient calculations
   - Ski path width and smoothness
   - Noise implementation

2. **Physics Tests** (`physics-tests.js`)
   - Tests for player movement physics
   - Jump mechanics and gravity
   - Collision detection
   - Boundary checks
   - Friction and deceleration

3. **Browser Tests** (`browser-tests.js`)
   - In-browser tests that run within the actual game context
   - Tests real gameplay interactions
   - Visual feedback in the browser

4. **Audio Tests** (`audio-tests.js`)
   - Tests for the native HTML5 `<audio>` integration (Howler.js was removed; see [`CHANGELOG.md`](../docs/CHANGELOG.md))
   - Module init, status, and mute/unmute
   - Volume control
   - Backward-compatibility stubs for the previous Howler.js API
   - Mute-button UI creation

5. **Auth Tests** (`auth-tests.js`)
   - Loads the real `src/auth.ts` module under jsdom with mocked Firebase
   - Tests popup sign-in, touch sign-in, sign-out, and auth error handling

6. **Scores Tests** (`scores-tests.js`)
   - Loads the real `src/scores.ts` module under jsdom with mocked Firestore
   - Tests score validation, local best-time storage, leaderboard reconciliation, and leaderboard filtering

7. **Regression Tests** (`regression-tests.js` and `browser-regression-tests.js`)
   - Targets specific functionality that may have regressed based on git history
   - Tests fixes for known issues to prevent regressions
   - Includes both Node.js and browser-based tests

8. **Tree Collision Tests** (`tree-collision-tests.js` and `browser-tree-tests.js`)
   - Specialized tests focused on tree collision detection issues
   - Verifies consistency between visual tree rendering and collision detection
   - Tests tree collision in extended ski run area
   - Validates snow splash effect interaction with collision detection

9. **Avalanche Tests** (`avalanche-tests.js` and `browser-avalanche-tests.js`)
   - Node.js tests for core avalanche physics and logic
   - Browser tests for avalanche UI integration
   - Tests avalanche trigger mechanics, burial detection, visual rendering
   - Verifies avalanche reset and game over behavior

10. **Verification Harness** (`tests/verification/`)
   - Headless, deterministic checks that guard the physics contract and the DOM modules
   - Run via `npm run test:verify` (also included in `npm test`)
   - See [Verification Harness](#verification-harness) below

11. **Playwright E2E** (`tests/e2e/`)
   - Cross-browser (Chromium + WebKit) end-to-end tests that drive the real game
   - Added *alongside* the Puppeteer suite, not as a replacement — for the things
     the in-page `?test=` runner can't reach: the Safari engine, real menu+keyboard
     user flows, and emulated mobile touch
   - Run via `npm run test:e2e` (not part of `npm test`; runs as its own CI job)
   - See [Playwright E2E](#playwright-e2e-cross-browser--mobile) below

## Running Tests

### Command-line Tests

Build the production artifacts first so the Node suite can check cached shells and the service worker.

```bash
npm run build
npm test
```
`npm test` runs [`tests/run-node-suite.js`](run-node-suite.js), an
**auto-discovering** runner (it replaced the old hand-maintained 40+-command `&&`
chain). It finds every headless suite on disk — the `tests/*-tests.js` files plus
the `tests/verification/*.js` harnesses — and runs each in its own child `node`
process, so **dropping a new `tests/<name>-tests.js` file in is enough to get it run
by `npm test`; no `package.json` edit is needed.** It prints a per-suite pass/fail
line and a final summary, and exits non-zero if any suite fails.

Local runs default to one worker. Use `NODE_SUITE_WORKERS=4 npm run test:coverage`
to match CI. The range is 1–4. Parallel runs schedule the longest simulations
first and keep process isolation and the c8 coverage directory for each file.

`npm run typecheck:all` uses the locked TypeScript compiler in build mode across
all four no-emit projects and then audits file inclusion. To force a cold run,
remove the ignored root `tsconfig*.tsbuildinfo` files. The CI cache is keyed by
lockfile and compiler configuration. Type-aware ESLint still checks all sources.
Linux x64 runners use `bash scripts/lint-workflows.sh` to verify workflows with
a checksum-pinned actionlint release.

Discovery skips two documented sets (see the header of `run-node-suite.js`):
- **Browser-context suites** (`browser-*-tests.js`, `audio-tests.js`,
  `camera-tests.js`, `controls-tests.js`) — these need a DOM/WebGL and are driven by
  the in-page `?test=` runner (`npm run test:browser`), not Node.
- **`firestore-rules-tests.js`** — needs the Java-backed Firestore emulator, so it
  runs in its own `npm run test:firebase` job.

Remote score schema changes also run `remote-version-sync-tests.js`: it preserves
the unversioned schema and every shipped version, including historical fields
still present on user documents. See the [version bump checklist](../docs/SCORE-SCHEMA-VERSIONING.md)
before changing `PHYSICS_VERSION` or the Firestore rules.

Every suite is launched with the superset `--import
tests/loaders/register-firebase-mock.mjs` hook. That hook layers the Firebase-CDN
mock on top of the `.js`→`.ts` resolve fallback, and **both hooks are conditional
no-ops unless their trigger fires**, so one loader covers the plain-`node`,
`register-ts-resolve`, and `register-firebase-mock` cases that the old per-suite
`test:*` scripts wired by hand.

Run (or filter to) specific suites without editing anything:
```bash
node tests/run-node-suite.js --list       # list every discovered suite
node tests/run-node-suite.js terrain      # run only suites whose path matches "terrain"
node tests/run-node-suite.js share auth   # multiple filters = OR
```

The individual `test:*` scripts below are kept for convenience and backward
compatibility (docs, muscle memory, targeted CI steps); they are no longer the way
the full suite is aggregated.

Run specific test categories:
```bash
npm run test:terrain        # Terrain generation / height-consistency tests
npm run test:physics        # Physics simulation tests
npm run test:regression     # Regression tests
npm run test:tree-collision # Tree collision tests
npm run test:avalanche      # Avalanche physics tests
npm run test:auth           # Auth module tests with mocked Firebase
npm run test:scores         # Scores module tests with mocked Firestore
npm run test:intro          # Intro fly-over module (path math, skip, completion)
npm run test:firebase       # Firestore Security Rules tests (requires Java)
npm run test:verify         # Verification harness (physics invariant + DOM smoke)
```

Other useful commands:
```bash
npm run test:coverage       # Node + verification suites under c8 coverage
npm run test:browser        # Puppeteer browser suite
npm run test:browser:coverage  # Puppeteer suite with Chromium V8 coverage
npm run coverage:merge      # Line-merge c8 + browser LCOV -> coverage/lcov.info
npm run test:coverage:all   # Full pipeline: c8 + browser + merge
npm run test:all            # Node suite + Puppeteer (no coverage)
```

Coverage is collected from every suite and merged into a single
`coverage/lcov.info`:

- `npm run test:coverage` passes `--all --src src` to c8 so the Node and
  verification suites count every source file in the migrated `src/` tree, not
  only files imported by Node tests.
- `npm run test:browser:coverage` sets `BROWSER_COVERAGE=1`, so
  `tests/puppeteer-runner.js` records Chromium V8 coverage while the unified
  browser suite runs. `tests/coverage/browser-coverage.js` converts that V8
  coverage to Istanbul/LCOV, using Vite's inline source maps to attribute it back
  to `src/*.ts` lines, and writes `coverage/browser/lcov.info`.
- `npm run coverage:merge` (`tests/coverage/merge-lcov.js`) unions the two reports
  at the LCOV line level — required because c8 (Node type-stripping) and Vite
  (esbuild) emit different statement structures for the same file, so an
  Istanbul-object merge would mis-attribute hits.

This keeps Codecov honest: browser-only game modules are counted instead of
showing as `0%`. The auth/scores modules are exercised by the browser auth/scores
suites, so they now report real browser coverage too. CI runs `test:coverage`,
then the browser suite with `BROWSER_COVERAGE`, then `coverage:merge`, and uploads
the merged LCOV to Codecov. A second upload combines desktop Chromium and Android
UI results under the `e2e` flag. [Codecov](../codecov.yml) sets 90% project and
patch targets. Branch protection determines which statuses block merging.

`npm run test:firebase` starts the Firestore emulator with `firebase-tools` and
runs `firestore.rules` through `tests/firestore-rules-tests.js`. It is separate
from `npm test` because the emulator requires a local Java runtime.

### Browser Tests

`npm run test:browser` requires all seven unified suites to complete exactly once,
report assertions, and finish without suite errors or a timeout. Uncaught page
errors and shader/WebGL failures also fail the process; expected logged audio or
storage fallback errors do not. `test-results/results.json` records per-suite
assertions, runner/page/renderer errors, and the final validation failures.
`unified-runner-tests.js` exercises the actual runner's failure paths headlessly.
The result collector gives the page's 90-second deadline a one-second Node grace
period, preserving partial results when the page remains responsive. Coverage,
screenshot, and final-state reads each have a 15-second Node deadline. Console
logs and results are saved before these requests and updated with any failures;
the initial snapshot remains available. Browser cleanup is bounded and kills its
owned browser if graceful close stalls. `puppeteer-deadline-tests.js` exercises
responsive suite timeouts and stalled collection, artifact, and cleanup requests.
When adding a browser suite, update both the unified runner's manifest and
`helpers/browser-results.js`; their agreement is checked by that Node suite.

Append a `?test=` parameter to the game URL to load a suite in-browser; results
display on-screen. The game must be **served** — `npm start` runs Vite on port 8080
(the `?test=` URLs below assume that port); `npm run dev` also works but uses the
port Vite prints. After the ES-module migration the suites can no longer load from a
`file://` / `open index.html` null origin (see
[`ARCHITECTURE.md`](../docs/ARCHITECTURE.md) §2.2). Available parameters:

| Parameter | Suite |
|-----------|-------|
| `?test=true` | Basic gameplay tests |
| `?test=trees` | Tree collision tests |
| `?test=camera` | Camera tracking tests |
| `?test=audio` | Audio playback tests |
| `?test=controls` | Controls tests |
| `?test=avalanche` | Avalanche system tests |
| `?test=regression` | Regression tests |
| `?test=unified` | All suites (controls, camera, audio, gameplay, tree, avalanche, regression) |

1. Serve the game, then open the test URL:
```
http://localhost:8080/?test=true
```
   (run `npm start` first; the suites need the Vite-served origin, not `file://`)

2. The tests will run automatically and display results in the top-left corner of the screen

### Browser Regression Tests

The renderer has two complementary tiers:

- `tests/e2e/perf-budget.spec.ts` retains the historical startup resource ceilings
  and adds desktop/phone phase replays with the full EZ forest, snowfall, spray,
  avalanche powder, and crash debris. Prescribed positions cover the course; this
  is not a continuous autonomous winning run. A controlled 60 Hz RAF clock makes
  state reproducible while real physics, shaders, camera and effects execute.
  Both Web Audio constructors are disabled before app boot: muted SFX would still
  fill a random noise buffer and shift later crash debris. The pre-boot regression
  calls the real SFX unlock method and verifies zero audio allocations/RNG draws.
  Each phase batches its eight settling frames and twelve measured frames inside
  the page: all 100 frame callbacks and GPU finishes still run, with two browser
  evaluations per phase instead of a round trip per frame. This avoids the CI
  instrumentation overhead that consumed the 180-second test deadline; the
  timeout, coverage collection, and measured sample count remain unchanged.
  Structural checks require live instances in one shared 1,528-particle allocation and spatial
  forest chunks. CPU submission and GPU-finished frame-service p50/p95 timings
  are diagnostic observations from this CI machine, never FPS pass thresholds.
- `.github/workflows/render-review.yml` captures BASE and HEAD on the same pinned
  Playwright image using one candidate-owned harness. It publishes 16 paired
  canvas images: five gameplay phases plus Orbit initialization/first/second
  update at the obstructed camera repro, on desktop and phone. `comparison/index.html`
  shows before/after/diff and metrics; JSON records exact commits and seed. Canvas
  images exclude HTML overlays so crash debris remains visible. Recovery/UI
  screenshots are covered separately by their E2E specs.

PR comparisons resolve an exact merge-base between the candidate and the
repository's default branch, so stacked PRs show the cumulative rendering change.
They are review evidence, not an approved visual baseline. A manual run can
override that choice by supplying a full `baseline_sha`. Missing commits/images,
incomplete captures, blank images and
runtime/shader errors fail; the workflow never generates a baseline to make a
missing-baseline check pass, and stores no image binaries in the repository.

After a maintainer explicitly approves a commit's images, a manual run can set
`approved_baseline: true`. That mode requires the supplied full SHA to match the
captured baseline and fails if any image differs by more than 0.1% of pixels
(maximum per-channel delta greater than 16), or its dimensions change. The
comparison script also supports `RENDER_APPROVED_BASELINE_SHA` and
`RENDER_MAX_CHANGED_RATIO` for an explicitly configured acceptance gate. This
simple pixel tolerance is not a perceptual judgement; review the images before
approving a new baseline. Baseline capture files are never updated by comparison.

`npm run test:render-review` requires `RENDER_COMMIT` to be a full SHA; optionally
set `RENDER_APP_DIR` to another installed checkout and `RENDER_OUTPUT_DIR` for
off-tree artifacts. `node scripts/compare-render-review.mjs BASE_DIR HEAD_DIR OUTPUT_DIR`
builds the portable review report. `render-review-tests.js` tests its actual PNG,
manifest and process-exit failure paths without a browser.

1. Serve the game, then open the regression test URL:
```
http://localhost:8080/?test=regression
```
   (run `npm start` first; the suites need the Vite-served origin, not `file://`)

2. The regression tests will run automatically and display results in the top-left corner of the screen

### Browser Tree Collision Tests

1. Serve the game, then open the tree tests URL:
```
http://localhost:8080/?test=trees
```
   (run `npm start` first; the suites need the Vite-served origin, not `file://`)

2. The tree collision tests will run automatically and display results in the top-left corner of the screen

### Browser Audio Tests

1. Serve the game, then open the audio tests URL:
```
http://localhost:8080/?test=audio
```
   (run `npm start` first; the suites need the Vite-served origin, not `file://`)

2. The audio tests will run automatically and display results on the screen

### Browser Avalanche Tests

1. Serve the game, then open the avalanche tests URL:
```
http://localhost:8080/?test=avalanche
```
   (run `npm start` first; the suites need the Vite-served origin, not `file://`)

2. The avalanche tests will run automatically and display results on the screen

### Unified Test Runner

Run all tests in sequence (serve first with `npm start`):
```
http://localhost:8080/?test=unified
```
   This will run all test suites (controls, camera, audio, gameplay, tree, avalanche, regression) in sequence with a unified results display

## Verification Harness

`tests/verification/` holds headless, deterministic harnesses that run under Node
(no browser) and are wired into `npm test` via `npm run test:verify`. They guard
the two contracts that the browser/Node unit tests can't easily assert end-to-end.

- **`physics_invariant_harness.js`** — loads the frozen baseline
  `snowman_baseline.js` and the live `src/snowman.js` against a shared
  deterministic terrain and a seeded RNG, then compares trajectories. The
  load-bearing check is that **coasting with no input is byte-for-byte identical**
  to the baseline (max abs difference `0`); the harness's exit code gates on it.
  It also confirms the snowplow brake and edge-skid scrub behave as designed. See
  [`PHYSICS.md` §6](../docs/PHYSICS.md) for the seam this protects.
- **`snowman_baseline.js`** — the frozen pre-feature snapshot of `updateSnowman`,
  kept as a **classic script** (global `THREE`, ends in
  `window.Snowman = { … }`, no ESM `import`/`export`) because the harness loads it via
  `vm.runInContext` and reads `window.Snowman.updateSnowman`. Regenerate it **only** on a
  deliberate physics change, and **not** by copying `src/snowman.ts` verbatim — that file
  is an ES module, so a raw `git show <ref>:src/snowman.ts > …snowman_baseline.js` would
  write `import`/`export` with no `window.Snowman` and break `npm run test:verify`. Instead
  port the changed `updateSnowman` (and the helpers it calls) into the classic-wrapper shape
  above: drop the `import * as THREE from 'three'` line (the harness supplies a global
  `THREE` stub) and the `export`s, keep the trailing
  `const Snowman = { … }; if (typeof window !== 'undefined') window.Snowman = Snowman;`
  block, re-add the file header, then re-run `npm run test:verify`.
- **`dom_smoke_test.js`** — boots `effects.ts` + `course.ts` under jsdom with a
  mocked THREE: both modules build their DOM/gates, the per-frame loop runs, every
  checkpoint and the finish are reached, the ghost trajectory and best splits
  persist, and a faster second run is reported as a new record.
- **`turn_styles_compare.js`** — drives the real `Snowman.updateSnowman` (physics
  **and** `applySnowmanPose`) to compare the two steered turns — a committed
  **carve** vs. a skidded **parallel** turn — side by side. It animates both as a
  top-down ASCII map for human review and gates the distinctions the carve-vs-parallel
  rework promises: the carve locks in (the parallel never does), the parallel pivots
  harder (tighter) while the carve draws a wider arc, the carve leans the body deeper
  and rolls/draws the skis together, and — via linked turns around the fall line —
  the carve holds clearly more speed. Run via `npm run test:turn-styles` (also
  included in `npm test`).
- **`forward_stress_harness.js`** — frame-rate robustness gate for the "floor it
  forward and blow past the obstacles" bug class (PR #209), broadened in the #209
  follow-up to a full **input × frame-rate matrix**: it drives the real kernel over the
  real terrain + procedurally placed trees **and** rocks under five input policies
  (hold-Up, deterministic slalom, time-keyed wander, an adversarial steer-into-the-
  nearest-tree, and jump-spam) at 60/30/10 FPS plus a bursty frame-hitching run (60 FPS
  with occasional 0.1 s GC-pause spikes). Gates: **no collision tunneling** (trees and
  rocks; replays each prev→cur segment against every obstacle disk), **speed does not
  balloon at low FPS under any policy** (the #209 drag bug), **no NaN/Infinity**, and
  **every descent terminates** (finish/crash/off-side, never spins — the closest proxy
  for the "freezes at the end" report). Steered-path convergence is reported as a
  diagnostic, not gated (coarse-dt Euler on the radial fall line drifts the slalom path
  by design). Run via `npm run test:stress` (also in `npm test`).
- **`avalanche_framerate_harness.js`** — frame-rate-independence gate for the avalanche
  boulder kernel (`AvalancheSystem.update`). Triggers one deterministic, seeded
  avalanche on **flat** terrain (so the grounded-slide regime — where the friction term
  dominates — shows cleanly, mirroring how the invariant harness pins the snowman on a
  synthetic slope) and asserts the 10-FPS/60-FPS front-travel ratio stays near 1 and all
  boulder state stays finite. Guards the per-frame-friction regression fixed alongside
  this harness (the same bug class as PR #209). Also run via `npm run test:stress`.
- **`fixed_timestep_harness.js`** — frame-rate **equivalence** gate for the live loop's
  fixed-timestep accumulator (`src/game/main-loop.ts`). Drives the real kernel through
  the *same* accumulator the loop uses at 30/50/144 FPS and a jittery variable rate, and
  asserts the per-fixed-step trajectory is **byte-identical** to the 60 FPS run (the
  accumulator steps physics only at 1/60, so render rate can't move the path), that every
  fixed step stays under the tree collision radius (**no tunneling by construction** —
  the `tunnelRiskFrames == 0` guarantee), and that all state stays finite. A diagnostic
  contrasts the pre-accumulator variable-`dt` loop (which drifts the path). Where
  `forward_stress_harness.js` *bounds the damage* of a variable `dt`, this proves the
  accumulator *removes the cause*. Also run via `npm run test:stress`.
- **`results.txt`** — the recorded output from the last full verification run.

```bash
npm run test:verify        # physics_invariant_harness.js + dom_smoke_test.js
npm run test:turn-styles   # carve vs. parallel turn side-by-side comparison
npm run test:stress        # forward_stress + avalanche_framerate + fixed_timestep harnesses
```

## Playwright E2E (cross-browser + mobile)

`tests/e2e/` holds Playwright specs that drive the **real game** in real browser
engines. They were added *alongside* the Puppeteer suite, not as a replacement:
the Puppeteer runner still owns the in-page `?test=` suites and the honest-coverage
pipeline, while Playwright covers what that setup structurally can't —

- **Cross-browser / Safari** — specs run on **Chromium and WebKit** (`webkit` is
  the closest CI proxy for desktop/iOS Safari; nothing ran on the Safari engine
  before). It does **not** cover the iOS hardware silent-switch audio caveat in
  `CLAUDE.md` — that still needs a real device.
- **Real user flows** — start from the menu, ski with real keyboard input, observe
  the snowman move / the timer advance / reset — black-box, not poking unit suites.
- **Mobile touch** — emulated iPhone (WebKit) verifying touch regions drive the
  shared controls state and the mobile HUD renders.

Specs (each maps to one PR commit):

- `boot.spec.ts` — boot smoke: menu loads, the three.js WebGL canvas mounts, WebGL2
  is available, no uncaught errors. (chromium + webkit)
- `gameplay.spec.ts` — start → ski downhill → timer advances; arrow keys steer;
  reset returns to start. (chromium + webkit)
- `mobile.spec.ts` — touch regions drive controls; canvas + on-screen touch
  controls render. (emulated iPhone / WebKit)
- `panels.spec.ts` — shared Controls / Stats / Camera disclosures, 44 px hit targets,
  unclipped HUD geometry, nonoverlapping auth/course/buttons, all six camera modes,
  keyboard and touch activation, inert collapsed content, compact accordion behavior,
  and resize/orientation preservation. Runs on desktop Chromium/WebKit and emulated
  iPhone Safari / Android Chrome in portrait and landscape. The HTML report includes
  collapsed/expanded screenshots with the real EZ forest; geometry assertions avoid
  brittle 3D pixel baselines. The Chromium layout check also covers 768×768 and
  640×540 tablet windows with all panels expanded and 320×568 / 568×320 small phones.
  Provider buttons are hit-tested before starting, so an overlay cannot silently
  block sign-in even when the buttons remain visible.
  Device emulation does not replace physical-phone checks.

```bash
npm run test:e2e          # all specs, all projects (boots its own Vite server)
npm run test:e2e:webkit   # WebKit (Safari engine) only
npm run test:e2e:ui       # interactive Playwright UI mode
npm run test:e2e -- panels.spec.ts # responsive HUD gate across all six projects
```

`playwright.config.ts` boots a dedicated Vite dev server (port 8082, separate from
the Puppeteer runner's 8081) so the two suites can run side by side. The shared
helpers in `tests/e2e/helpers.ts` use the live `window.*` game/test handles the
orchestrator re-publishes (see [`ARCHITECTURE.md`](../docs/ARCHITECTURE.md) §3).
First run needs the browsers: `npx playwright install chromium webkit`.

CI divides the functional suite by measured running time. Desktop Chromium,
Android Chrome (both orientations), and WebKit (desktop and both iPhone
orientations) each get two workers on a separate runner. Each group keeps its
own HTML report. The renderer budgets and six performance captures each have
a dedicated runner with one worker and no V8 instrumentation. The player phase
probes start a fresh browser after the Auto sweeps to avoid a recurring startup
timeout. A failed group does not cancel the others. The
`Playwright E2E (cross-browser)` check requires
all groups to pass and both Chromium coverage reports to arrive.

Reproduce a functional group by substituting the project flags from
[ci.yml](../.github/workflows/ci.yml) in this desktop example.

```bash
E2E_COVERAGE=1 npm run test:e2e -- --workers=2 --project=chromium --grep-invert '(perf-budget|performance-capture)\.spec\.ts'
npm run test:e2e -- perf-budget.spec.ts --project=chromium --workers=1 --grep-invert 'player rendering phases'
npm run test:e2e -- perf-budget.spec.ts --project=chromium --workers=1 --grep 'player rendering phases'
npm run test:e2e -- performance-capture.spec.ts --workers=1
```

`npm run test:pwa` builds and tests locally. CI uses `npm run test:pwa:built`
on the checked `production-dist` artifact. Pages packages the same artifact
after the rules deployment. No CI job restores production output from another run.

## Test Implementation Details

- **Command-line tests** use Node.js with minimal dependencies to test core functionality.
- **Browser tests** run in the actual game environment to test integrated behavior.
- **Audio tests** verify the native HTML5 `<audio>` integration (Howler.js was removed — see [`CHANGELOG.md`](../docs/CHANGELOG.md)):
  - **Module init & status** - `AudioModule.init()`/`isEnabled()`/`getStatus()` and default track
  - **Controls** - mute/unmute toggle and volume control
  - **Backward-compatibility stubs** - the previous Howler.js API surface (`preloadAudio`, `playPreloadedAudio`, `resumeAudioContext`, `changeTrack`, `addAudioListener`, …) is retained as no-ops/Promises so existing callers keep working
  - **UI** - mute button is created in the DOM with the correct icon
- **Regression tests** focus on specific fixes identified in the git history to prevent regressions.
- **Tree collision tests** specifically target tree collision detection issues:
  - Mismatch between tree positions in `snowglider.js` and `snow.js`
  - Tree collision in extended ski run areas (z < -80)
  - Snow splash effect interference with collision detection (fixed in commit a6d88c5)
  - Testing edge cases like jumping over trees

## Tree Collision Issue Analysis

Based on git history analysis, the tree collision detection issue stems from:

1. **Code Duplication**: There are two functions that place trees:
   - `addTreesWithPositions()` in `snowglider.js` (places trees from z=-80 to z=80)
   - `addTrees()` in `snow.js` (places trees from z=-180 to z=80)

2. **Position Mismatch**: The visual trees and collision detection trees have different ranges:
   - Visual trees exist in the extended ski run (z < -80), but collision detection doesn't check there
   - This causes "phantom trees" that are visible but don't have collision detection

3. **Coordinate Range Differences**:
   - `snowglider.js` uses x-range of ±60 units
   - `snow.js` uses x-range of ±100 units
   - This causes inconsistent tree placement

4. **Snow Effect Interference**: Fixed in commit a6d88c5, but requires testing to ensure it stays fixed

## Issue Fix

The tree collision detection issue has been fixed by:

1. **Eliminating Code Duplication**: The `addTreesWithPositions()` function was first changed to call `Snow.addTrees()` instead of duplicating the placement logic with different parameters; #397 then removed that second build entirely — scene setup now consumes the `treePositions` returned by `createTerrain`'s single forest build.

2. **Using a Single Source of Truth**: Instead of maintaining separate tree position arrays for visuals and collision detection, the ONE forest built by `createTerrain` supplies the rendered trees, the collision positions, and the baked contact shadows.

3. **Ensuring Complete Coverage**: All visible trees now have proper collision detection, including trees in the extended ski run (z < -80) and wider terrain (beyond x=±60).

The tests verify that these issues are properly detected and resolved.

The tests are designed to be non-invasive and not require modifications to the core game code.

### Deterministic balance and tier timing (September 2026 audit)

`npm run test:winnable` retains the ten historical seeds for the all-seeds threat
and skilled-line gates. G4's 80% casual-escape gate uses 60 fixed seeds: the original
ten followed by the first 50 distinct integers from 6 upward. Seeds are selected
without reference to outcomes. The final terrain query-isolation release gives 58/60 casual
escapes (93.3%), versus 8/10 at the old gate's exact pass boundary. This measures the
scripted controller on a fixed course; it is not a player population success rate.

`tests/helpers/tier-descent.mjs` is the shared G5 corridor/kicker rider and timing
probe. `npm run test:floor` uses it for all four tiers, with 60 seeds and no-manual-
jump, single-jump, and repeated-jump input policies. It reports finish counts,
min/median/p95/max times, DNFs and observed peak speed; jump policies are samples,
not an optimizer. Static obstacles and the avalanche are cleared for timing, while
G5 retains each tier's real avalanche. The larger no-jump timing ensemble must all
finish, and currently ranked floors must accept every observed honest finish.

Reference measurements on the original physics-v3 stack before the final query-isolation fix (rerun `npm run test:floor` for the current distribution):

| Tier | No-jump min / median / p95 / max (s) | Observed peak (m/s) | Current client floor (s) |
| --- | --- | --- | --- |
| Bunny | 40.55 / 40.65 / 40.70 / 40.73 | 5.58 | 28 (practice) |
| Blue | 26.20 / 26.33 / 26.45 / 26.48 | 8.21 | 18 (ranked) |
| Black | 21.63 / 21.63 / 21.63 / 21.63 | 13.54 | 13 (practice) |
| Expert | 20.32 / 20.32 / 20.32 / 20.32 | 13.56 | 13 (practice) |

Black and Expert's equal times across seeds reflect this controller's deterministic
steering on the canonical corridor, not 60 independently varied courses. None of
these sampled finishes falls below the shared 18-second server floor. However,
`course distance / observed peak speed` is only an observed-speed equivalent;
it is **not a proven lower bound**, because an untested input sequence may reach a
higher speed. The harness's 15%-margin floor candidates (27/18/11/11 seconds) are
review inputs only. They do not certify ranking, cheating, or real-world realism.
Before ranking additional tiers, validate faster input policies and actual play,
align per-tier client/server floors, test and deploy server rules, and keep G5 green.

Both `forward_stress_harness.js` and `fixed_timestep_harness.js` now drive the actual
`createMainLoop` accumulator through `tests/helpers/live-physics-loop.mjs`. No test
copy of the accumulator or timestep constants controls these gates. The fixture
supplies inputs and observes each call to the real `Physics.stepPlayer`; rendering
and DOM dependencies are stubbed. The stress matrix includes 500 ms stalls, probes
collisions on every fixed substep, and gates zero slalom path drift across refresh
rates. The obsolete direct-variable-delta path remains only as a diagnostic in the
fixed-timestep suite. These headless gates do not replace browser rendering or
mobile-control tests.
