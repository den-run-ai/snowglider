# Physics / Frame-Rate Diagnostics

`src/diagnostics.ts` (`Diag`) is a **runtime telemetry observer** for the physics loop.
It exists to catch one specific, expensive class of bug — and the next one like it.

## The bug class it targets

PR #209 and its avalanche follow-up fixed two instances of the **same shape of bug**: a
quantity integrated as a *per-frame* multiplier (`v *= 1 − k`) sitting next to forces that
are *delta-scaled* (`v += a · dt`). Mix the two and the steady state scales with frame
rate. The snowman's terminal speed ballooned **~8 → ~32 m/s from 60 to 10 FPS**, fast
enough to slip between — and, when a per-frame step exceeded an obstacle's collision
radius, **tunnel straight through** — the trees.

Why it was so hard to find:

- **No existing test varied the frame time.** Every harness ran at a fixed `dt = 1/60`, so
  the whole dimension the bug lived in was unexercised.
- **It only bites on slow/mobile devices.** The developer's 60 FPS machine never sees it;
  the bug report is "the game freezes / I drove through a tree with no warning" — with no
  way to reproduce.

The offline stress harnesses (`tests/verification/forward_stress_harness.js`,
`physics_invariant_harness.js`) now **sweep `dt` in CI**. `Diag` is the **runtime
counterpart**: it watches the `dt` the *real device* produces and the speed/step that ride
on it, and surfaces the same smells live.

## What it detects

For every frame the main loop feeds it (`Diag.record(...)`), it classifies:

| Signal | Meaning | Verdict |
| --- | --- | --- |
| **step ≥ collision radius** | The per-frame move jumped farther than an obstacle's radius, so the discrete point-vs-disk collision check could skip the disk entirely. The radius is the **smallest** collidable obstacle — `min(tree 2.5u, smallest collidable rock ≈1.69u)` — so a step that would tunnel a small rock isn't masked by the larger tree radius. Runtime analog of the harness's offline tunneling probe. | **BAD** |
| **fps→speed ratio ≥ 2.0** | Max **cruise-speed** speed in low-FPS frames is ≥2× the max in high-FPS frames → a force path scales with frame time (the #209 signature, which was ~4×). Only *genuine cruising* frames (≥85% of the expected terminal speed) count, and each band needs a minimum of them — so a steady frame rate, an accelerating start, or a normal mid-run speed rise (e.g. 5→8 m/s) never reaches BAD. A milder gap (≥1.5×) is **WARN-only**, since it can come from run progression / technique rather than a frame-rate-dependent force. | **BAD** (≥1.5 → WARN) |
| **speed past the absolute ceiling** | A frame above `speedCeiling` (50 m/s) — impossible for legit play even buggy. Caught independent of frame rate, so a runaway with *no* FPS tell still fires. | **BAD** |
| **NaN / Infinity** | Non-finite physics state. | **BAD** |
| **≥10% of frames at the delta cap** | The device is below 1/cap FPS (the regime the bug bites). Informational, not an accusation. | **WARN** |

## How to use it

- **Console breadcrumbs.** During normal play, throttled `console.warn`s fire on any
  anomaly — so even a tester who never opened a panel leaves a trail in the console.
- **Live overlay.** Load the game with `?debug` (or press `` ` `` at any time) for a HUD:
  current/avg FPS, dt-cap hits, max step vs radius, the **speed-by-FPS-band** table, and
  the health verdict with reasons.
- **Bug-report export.** `window.__snowgliderDiag.dump()` returns *and downloads* a JSON
  trace — config, running summary, health verdict, recent frames, and any `note()`s —
  plus bounded raw error messages/stacks. Inspect this private download before sharing.
  `snapshot()` omits raw errors, so the in-game feedback form receives only the aggregate
  error fields. `reset()` clears the trace; `overlay(true|false)` toggles the HUD.

## Local phone performance capture

The debug HUD has **Start capture** and **Stop and download** controls. Capture is
off until explicitly started. It reuses the real gameplay frame intervals already
observed by `Diag`, survives Replay/Reset, and downloads
`snowglider-performance.json`. It sends no capture data to Analytics and writes no
browser storage. The report remains in memory for a download retry; reloading,
leaving the page, teardown or starting a new capture discards it. A download request
does not prove the browser saved the file: check Downloads/Files before leaving.

Each ten-second window with observed frames reports exact sample p50/p95/p99,
mean/max interval, and counts above 16.7, 33.3, 50, 100 and 250 ms. These thresholds
describe the sample, not a performance pass/fail verdict. Frames belong to the
window in which they are observed; a long interval is retained whole, not clamped.
Windows use elapsed capture time, so menu/hidden gaps are not invented as frames.
Renderer checkpoints occur at most once per second during observed gameplay,
plus capture/reset/stop boundaries. They include current quality/mode, actual
pixel ratio and canvas size, viewport, draw/triangle counts, geometries, textures
and programs from the existing renderer. Draw calls and triangles include the main view and
the sun shadow pass for the last scene submission. Older builds reported only the
main view. Compare runs from the same build or account for this change first.
Resource counters count allocated objects, not GPU-memory bytes. Quality transitions are
observed at checkpoint granularity, not timestamped at the exact policy decision.

The cap is **10 minutes**, **60 windows**, **4,096 samples per window**, and **720
checkpoints**. Duration/frame caps stop recording; checkpoint overflow is marked
and later checkpoints are omitted. Caps are checked on the next observed frame or
control action, without a background timer. `stopReason`, `truncated`, and fixed
error counters make limits, invalid samples, unavailable renderer/quality fields,
probe failures and export failures explicit. Missing measurements are `null` or
`unknown`, never an invented zero. A duration-cap stop marker has no renderer
probe: a later observation after a long gap is outside the capture. Build ID,
coarse device/browser family and
browser major version supply context; full user-agent strings, URLs, identities,
run seeds/trajectories and raw error messages/stacks are excluded. The ordinary
physics `snapshot()`/`dump()` stay separate from this local performance report.

### Repeatable physical-phone procedure

1. Record the phone model, OS/browser version, battery/charging and power-saving
   state separately. Use the same deployed build, course, camera, orientation and
   quality mode on each comparison. Begin with `?debug&eztrees=1&intro=off` and the
   normal adaptive quality; use `&quality=high` or `&quality=low` only for a separate,
   labelled comparison. Do not use `?test=` or browser emulation as phone evidence.
2. Start a run, then tap **Start capture**. Ski and replay repeatedly for five to
   ten minutes. Include the same representative turns, avalanche area and jumps;
   note visible hitches, control/audio problems and device warmth separately.
   Avoid backgrounding during the comparison and note any interruptions.
3. Tap **Stop and download**, including from the result/menu. Confirm the JSON is
   saved. Keep one initial run and the sustained repeated-run capture identifiable
   in your notes. Review any cap, error or missing-data fields before interpreting it.
4. Compare early and late windows at comparable course/quality states. Inspect
   frame-time tails and stalls, quality reductions, and resource counts at repeated
   reset checkpoints after the initial resource warmup. Resource counts should
   plateau; new effects first becoming visible may legitimately allocate resources.
   Establish actual iPhone and midrange Android baselines before adopting budgets.

This observes **active gameplay intervals only**. The existing frame hook excludes
startup/intro, menus, hidden time and the terminal frame that ends a run. It does
not measure input latency, isolated CPU/GPU time, OS memory, temperature or thermal
throttling. Degradation over time is evidence of a slowdown, not proof of its cause.
The diagnostic HUD itself adds work and covers part of the view; confirm playability
again with it closed. Passing CI and collecting a report do not establish smoothness
until someone actually performs and reviews the physical-device run.

`tests/performance-capture-tests.js` and `performance-capture-dom-tests.js` cover
bounds, statistics, resets, unavailable probes, privacy, debug controls and export
cleanup. `tests/e2e/performance-capture.spec.ts` drives the real touch controls and
download on the browser matrix, checks the attached EZ forest, and attaches the
debug UI screenshot and JSON. Its functional checks contain no phone-FPS threshold.

## Aggregation: Firebase Analytics + global error capture

A detector whose output dies in the device console can't catch the *next* bug in the
wild. `Diag` therefore routes its findings into the **existing Firebase Analytics
pipeline** (`window.firebaseModules.logEvent`, the same seam `game_start`/`game_over`/
`game_reset` already use) via a `report` sink injected at `init()`:

- **`physics_anomaly`** — emitted **once per run** the moment a run's health first reaches
  BAD, with the structured summary (fps, dtMax, speedMax, tunnel/runaway/non-finite frame
  counts, fps→speed ratio). Aggregated across real devices, this is exactly how the #209
  class would have surfaced — low-FPS sessions correlating with runaway speed / tunnel
  events — instead of as an unreproducible "I drove through a tree".
- **`session_health`** — a **sampled baseline** so HEALTHY runs contribute data too, not
  just anomalies (an anomaly is only meaningful against a baseline). Same shape as
  `physics_anomaly` minus `reasons`, and it flattens the **FPS-band distribution**
  (`fps_ge50_frames`, `fps_30_50_frames`, `fps_15_30_frames`, `fps_lt15_frames`) so you can
  chart the real-world frame-rate spread and slice anomalies against it. Emitted on a
  periodic heartbeat through a long run (`healthSampleSec`, default 30s) **and once at
  run-end** — at the game-over/finish (`Diag.endRun()` from `showGameOver`), on the next
  `reset()`, or on `pagehide` if the player just navigates away — so even a short
  one-and-done run (finish/crash, then leave without pressing Reset) is sampled exactly once.
  All three paths share one de-duped flush, so a run is never double-counted; a
  trivial/empty run emits nothing.
- **`client_error` / `unhandled_rejection`** — uncaught browser errors and promise
  rejections, plus recovery boundaries calling `Diag.reportError(error, source)`.
  Events contain allowlisted `error_type`, `error_code`, and `error_source`, a same-origin
  static-code `script`/`line`/`column`, and `frames`/`fps`/`speedMax`/`health`.
  Query strings, fragments, external script URLs, messages and stacks are excluded.
  Identical groups emit once; at most 20 distinct groups are uploaded per recorder
  lifetime, across run restarts. Counts represent reported groups, not every throw.
  Raw text remains only in the explicit local `dump()` download. Hostile error getters
  and an unavailable Analytics transport cannot interrupt recovery.
- **`diag_note`** — the generic `Diag.note(category, detail)` seam lets **other
  subsystems** (asset loaders, avalanche, camera) report anomalies into the same pipeline,
  so diagnostics is not limited to the physics kernel. e.g.
  `Diag.note('asset_load_failed', { asset: 'tree_model' })`. Use fixed labels and
  numeric measurements only; never include private input or credential URLs.

The sink is wrapped so a telemetry failure can never throw into the game loop, is gated
exactly like the other `logEvent` call sites (modular SDK present, not `file://`), and is
inert under automation (the recorder is off there). Swapping the sink for a dedicated
error monitor (Sentry / self-hosted GlitchTip) later is a one-line change at the `init()`
call site — `Diag` itself stays decoupled from the transport. Events also carry
`is_bot` and the validated `app_build` deployment timestamp from the shared Analytics wrapper.

These are Analytics events, not Crashlytics reports. This app uses Firebase 11.5.0
and does not initialize Crashlytics. Firebase's [Web Crashlytics API](https://firebase.google.com/docs/reference/js/crashlytics)
arrived in [13.2.0 public preview](https://firebase.google.com/support/release-notes/js);
adding it is a separate SDK/configuration change. A layout that hides Restart below a
scrollable result, a stale avalanche banner, or a swallowed audio-play rejection does
not automatically produce `client_error`. Use the browser regression tests for those
behaviors; event counts alone cannot establish that a player encountered them. Checking
recorded production events also requires access to the GA4 property (see
[`ANALYTICS.md`](ANALYTICS.md)); source instrumentation is not proof of delivery.

## Design constraints (shared with `sfx`/`intro`/`debris`)

- **Read-only.** `record()` takes the per-frame result + `pos`; it never writes
  `pos`/`velocity` or any kernel state, so the physics-invariant harness stays
  byte-identical.
- **Automation-safe.** Off by default under `?test=` suites (`window.isTestMode`) and
  webdriver runs, unless a test opts in via `window.testHooks.diagnosticsEnabled`.
- **Cheap by default.** The ordinary recorder is O(1) per frame — a fixed ring
  buffer plus an incremental summary fold, without a full-history rescan. The
  optional local capture sorts only its bounded ten-second sample bucket when
  closing a window for exact quantiles; it never rescans the session. The overlay
  repaints at a throttled ~6 Hz; warnings are rate-limited per category.
- **Headless-testable.** All analytics (`percentile`, `classifyFrame`, `foldFrame`,
  `fpsSpeedRatio`, `frameRateHealth`) are exported pure functions with no DOM dependency,
  unit-tested in `tests/diagnostics-tests.js` (`npm run test:diagnostics`).

## Tests

`npm run test:diagnostics` proves the detector both **fires and stays quiet**:

- the real #209 numbers (8 → 32 m/s across a 60→10 FPS drop) grade **BAD** and the verdict
  cites both the tunnel risk and the frame-rate-dependent force;
- a steady 60 FPS run grades **OK**;
- a steady-slow-but-bounded device is **WARN**ed about the delta cap but **not** accused of
  the speed bug (the guard against crying wolf).

To disable the subsystem entirely, set `DIAG_ENABLED = false` in `src/diagnostics.ts`
(every method early-exits).
