# SnowGlider — Architecture

How the pieces fit together: the static module system, load order, the global
namespace and injection seams, the per-frame data flow, and the Firebase/scoring
subsystem. For the simulation itself see [`PHYSICS.md`](PHYSICS.md); for how snow is
lit and shaded see [`SNOW_RENDERING.md`](SNOW_RENDERING.md); for tests see
[`tests/README.md`](../tests/README.md).

---

## 1. Big picture

SnowGlider is a **Vite-bundled browser app written in TypeScript**. Every module
under `src/` is a `.ts` ES module compiled under `strict: true` (issues #84/#98);
the game modules link to each other through real ES `import`s, and Vite bundles
them into the hashed `dist/` artifact deployed to GitHub Pages. `npm start` /
`npm run dev` serve the raw `.ts` source through the same Vite pipeline.
`file://` is **no longer a supported run path** for the game — the module graph
and import map don't load from a `null` origin — so the only scripts that still
run as classic (non-module) scripts are the two boot scripts in `<head>` (see §2).

Two HTML entry points:

- **`index.html`** — the game. Contains the UI markup, links `styles/main.css`,
  loads the two classic boot scripts, then loads the ES-module bundle entry
  `src/main.ts` (which import-maps/bundles three.js).
- **`auth.html`** — a standalone Firebase auth page that loads `src/auth.js` (a
  `.ts` module; Vite resolves the `.js` specifier to `auth.ts`).

All logic lives in `src/*.ts` (the only `.js` left are the two `src/boot/*`
classic scripts); page styles live in `styles/`; tests in `tests/`.
`npm run build` emits the deployable Vite artifact to `dist/`.

---

## 2. Module loading

The game modules no longer have a hand-maintained load order — they are an ES
module graph rooted at `src/main.ts`, so the bundler/browser resolves
dependencies. `index.html` loads scripts in two places.

### 2.1 Classic boot scripts (`<head>`, protocol-branching)

`src/boot/local-auth.js` and `src/boot/firebase-bootstrap.js` are the only
remaining **classic** (non-module) scripts. They branch on protocol:

- **`file://`** — Firebase is unavailable, so `local-auth.js` defines mock
  `ScoresModule`/`AuthModule` implementations (localStorage-only). The game
  modules themselves no longer load from `file://`, so this path now matters only
  as the auth/score fallback, not as a way to run the whole game offline.
- **`http(s)://`** — `firebase-bootstrap.js` injects the auth module at runtime.
  Auth imports and publishes one scoring instance. The game falls back to
  `local-auth.js` if Firebase takes too long to load.

The production v6 shell loads its boot scripts and their relative imports from
`scores-v6/`. A returning player can still have an older game bundle while
the browser fetches fresh scoring scripts. Cached v5 pages load `scores-v5/`
and cached v4 pages use the original `src/boot/local-auth.js` tag. Each shell
keeps its own version for validation, records and leaderboards.
The standalone auth page and development server use the current version.
Keep the previous URLs available across physics releases. Verify the transition
with `node tests/run-node-suite.js cached-score-shell` after building.

`firebase-bootstrap.js` also sets `window.FIREBASE_MANUAL_INIT = true` and
intercepts the `/__/firebase/init.json` fetch to stop Firebase's auto-init 404s.

### 2.2 The ES-module bundle (bottom of `<body>`)

After the markup, `index.html` loads three `type="module"` scripts (deferred, run
in document order before `DOMContentLoaded`):

- `src/main.ts` — the **bundle entry**. It eagerly `import`s every game module
  (mountains, trees, snow, camera, snowman, audio, controls, avalanche, effects,
  course) so they join the graph, and three.js is bundled by Vite (or import-mapped
  from `node_modules` in raw source). The orchestrator `snowglider.ts` imports them
  too and drives the game.
- `src/boot/script-loader.ts` — the **startup driver**, and still load-bearing for
  normal play. Its `DOMContentLoaded` handler `initializeGameScripts()` sequences
  boot: it waits for the auth fallback (`SnowGliderFirebase.waitForAuthModule()`),
  initializes Auth (`initializeAuthModule()`), then dynamically imports and runs the
  `snowglider.ts` orchestrator through `window.__loadSnowGliderOrchestrator` (set by
  `main.ts`; if the hook is missing the chain rejects rather than hanging), and
  finally announces readiness (`window.SnowGliderGameScriptsReady` + the
  `snowglider:game-scripts-ready` event) and pre-loads audio. Its
  `GAME_SCRIPT_ORDER` is now **empty** (every game module loads via `main.ts`) and
  it appends the browser-test suite only when a `?test=` parameter is present — but
  **do not mistake it for a test-only shim**: bypass or remove it outside `?test=`
  and the orchestrator never runs, so the game never starts.
- `src/ui/start-menu.ts` — owns the start/about menu handlers and forwards game
  start to `window.initializeGameWithAudio()`. Fresh profiles start on Bunny.
  Saved choices, previous Blue finishes and explicit launch links take precedence.
  The simulation and legacy score APIs keep their Blue defaults.
- `src/snowglider.ts` owns one mounted scene. A tier change or post-run daily
  launch disposes it, retains the unlocked audio engines and prepares a new
  scene in the same document. An unchanged course reuses its existing scene.
  The explicit `?play=` URL still requires a gesture on arrival.
- The result dialog reads the furthest downhill position, including collisions
  that end the simulation before the next HUD update. Device progress is scoped
  to the tier and physics version or to a daily challenge. It is independent of
  competitive times, ghosts and leaderboards. See [Daily Mountain](DAILY_CHALLENGE.md)
  for streak and rollover behavior.

The old fixed chain (`mountains → trees → … → snowglider`) is **obsolete**:
modules resolve each other through ES imports (e.g. `camera.ts` imports
`Mountains`; `snow.ts` imports `Mountains`/`Trees`; `snowglider.ts` imports the
rest), so import order is no longer load-bearing. Test scripts are still appended
only when a `?test=` parameter is present (see [`tests/README.md`](../tests/README.md)).

> **If you add a module,** `import` it from `src/main.ts` (so it joins the bundle
> graph) and from whichever module consumes it — not from a script-order list.

---

## 3. Module exports & the global surface

Each game module `export`s a single top-level symbol that other modules `import`
by name. The per-module `window.*` namespace bridges that used to link them were
**removed in the TypeScript migration** (#84) — `camera.ts` does
`import { Mountains } from './mountains.js'`, not `window.Mountains`. The exports:

| Export | File | Style | Responsibility |
|--------|------|-------|----------------|
| `Mountains` | `mountains.ts` (facade → `src/mountains/*`) | object + fns | Terrain height field, gradient, mesh, rocks / `rockPositions`, `SimplexNoise` |
| `Trees` | `trees.ts` (facade → `src/mountains/trees.ts`) | object + fns | Tree meshes + placement; returns `treePositions` |
| `Snow` | `snow.ts` | object + fns | Snowflakes + ski snow-splash particles (drift downwind, issue #253) |
| `Sky` | `sky.ts` | object + fns | Preetham atmospheric sky + sun & horizon distance fog (gradient-dome fallback), issue #2 |
| `Wind` | `wind.ts` | object + fns | Shared deterministic horizontal wind field (a pure clock-advanced sample read by snow drift, the scarf, the tree sway, and the audio bed); cosmetic-only, no `THREE`/DOM import, issue #253 |
| `TreeShed` | `tree-shed.ts` | IIFE + pure fns | Dynamic per-tree snow load: gust fronts (Wind rising-edge) dump the most laden trees near the player — powder puffs, shelves shrink, branches spring back — then slow re-laden; drives the `trees.ts` load registry, never physics/collision; deterministic (no global `Math.random`), reduced-motion inert (#253 Phase B) |
| `Camera` | `camera.ts` | `class Camera` | Chase/orbit camera positioning & look-ahead |
| `Snowman` | `snowman.ts` | object + fns | Snowman model, `updateSnowman` physics, test hooks |
| `Flex` | `snowman-flex.ts` | object + fns | Seats the hips over the boots and animates the torso, head, scarf and ski flex after physics (#53). |
| `Expression` | `snowman-expression.ts` | object + fns | Poses the face, hat and arms after flex. Pole taps target the fitted ski plane and apply no force (#52, #364). |
| `Physics` | `player-state.ts` | object + fns | Typed per-frame `PlayerState` container over the snowman kernel |
| `AudioModule` | `audio.ts` | IIFE | Native HTML5 background music (gated by `AUDIO_ENABLED`) |
| `Sfx` | `sfx.ts` | IIFE | Procedural Web Audio sound effects (wind/carve/jump/land/avalanche/crash/finish, plus the forest needle-rustle bed and snow-shed whump, gated by `SFX_ENABLED`); synthesised at runtime (no assets), unlocked on the start gesture, off under automation, reads the physics result + the shared `Wind` field for the ambient bed (#158, #253) |
| `Controls` | `controls.ts` | object + fns | Keyboard + touch input → shared `controls` state |
| `AvalancheSystem` | `avalanche.ts` | `class` | Instanced snow-boulder physics & burial |
| `SnowTrails` | `snowtracks.ts` | `class` | Two continuous, terrain-following grooves share one indexed mesh. They fade over four seconds and respect reduced motion. `SnowDepthField` keeps the longer-lasting packed snow (#246). Both are visual only. |
| `SnowDepthField` | `mountains/snow-depth.ts` | `class` | Persistent snow-depth grid (#246, visual-only v1): a `[0..1]` per-cell depth field the skis compact and fresh snow refills, giving the slope *memory*. PR 1 is pure dependency-free logic (Node-tested, zero `Math.random`); later PRs drive it from the ski-track cadence and sample it into the terrain material. **Zero physics meaning** — never touches `pos`/`velocity`/`heightMap`/friction |
| `SnowmanDebris` | `debris.ts` | `class` | Crash-shatter wipeout: owned snow-ball fragments + puff, own settle loop, terrain-aware, disposable (#53) |
| `EffectsModule` | `effects.ts` | IIFE | Avalanche warning UI + camera FOV/shake |
| `IntroModule` | `intro.ts` | IIFE | Cinematic "fly over the mountain" intro at game start (issue #51) |
| `CourseModule` | `course.ts` | IIFE | Gates, split timing, ghost racing, result screen |
| `AuthModule` | `auth.ts` | ES module | Multi-provider Firebase auth (Google/GitHub/Apple/anonymous), user UI, Firestore lifecycle (also `window.AuthModule`) |
| `ScoresModule` | `scores.ts` | ES module | Best-time recording, leaderboard, Firestore writes (also `window.ScoresModule`) |

### What still lives on `window`

The migration kept a small, deliberate global surface:

- **Auth/scores public API** — `window.AuthModule` (`auth.ts`) and
  `window.ScoresModule` (`scores.ts`), because they're injected conditionally
  (§2.1), consumed by `auth.html`, and stubbed by `local-auth.js`.
- **Boot helpers** — `window.SnowGliderLocalAuth` (`boot/local-auth.js`),
  `window.SnowGliderFirebase` (`boot/firebase-bootstrap.js`),
  `window.SnowGliderScriptLoader` (`boot/script-loader.ts`),
  `window.SnowGliderStartMenu` (`ui/start-menu.ts`).
- **Orchestrator runtime/test hooks** — `snowglider.ts` exposes `resetSnowman`,
  `restartGame`, `showGameOver`, `toggleCameraView`, `initializeGameWithAudio`,
  plus `window.terrainMesh`, `window.treePositions`, `window.rockPositions`,
  `window.isTestMode`, and the `window.testHooks` / `window.testCollisionDetected`
  collision hooks (shared with `snowman.ts`) that the browser tests read.

> The touch/keyboard handlers in `controls.ts` and the browser tests still key off
> these symbols (e.g. `window.toggleCameraView`, `window.resetSnowman`). Preserve
> them until those callers are migrated — this is what the Refactoring Roadmap's
> R2/R3 stages are gated on.

---

## 4. Injection seams (avoid hard coupling)

Modules now `import` each other's exports directly (§3), but the cross-cutting
*runtime* dependencies are still passed in as parameters rather than hard-wired —
which is what keeps physics testable and terrain swappable:

- **Terrain into physics.** `getTerrainHeight`, `getTerrainGradient`,
  `getDownhillDirection` are passed into `Snowman.updateSnowman(...)`.
- **Obstacle positions into physics.** `treePositions` and `rockPositions` are
  passed into the typed physics wrapper and then into `Snowman.updateSnowman(...)`;
  these arrays are the collision source of truth for rendered obstacles.
- **Terrain into avalanche.** `avalanche.setTerrainFunction(getTerrainHeight)` —
  without it boulders fall to `y = 0` instead of following the slope.
- **Course init.** `CourseModule.init({ scene, getTerrainHeight, createSnowman })`;
  per frame `CourseModule.update(pos, elapsed, snowman)`; on finish
  `CourseModule.onFinish(elapsed, previousBest)`.
- **Effects.** `EffectsModule.updateAvalanche(active, distance)` and
  `EffectsModule.tickCamera(camera, dt, speed)` — the loop applies the returned
  shake offset for the render, then reverts it.
- **Auth ↔ Scores.** `AuthModule` delegates score operations to `ScoresModule`
  and calls `ScoresModule.setCurrentUser(user)` on auth state changes. They must
  init in that dependency order (Auth first).

This is also what lets the headless harnesses substitute a deterministic terrain
and a mocked `THREE`.

---

## 5. The game loop (`snowglider.ts`)

`snowglider.ts` owns the Three.js `scene`, `renderer`, `camera`/`cameraManager`,
the shared mutable run state (now a typed `GameState` + the `Physics`
player-state layer in `player-state.ts`, see #118–#121: `pos`, `velocity`, `isInAir`,
timers, avalanche flags),
and the lifecycle: `initializeGameWithAudio()` (entry from the Start button) →
`resetSnowman()` → `animate()`; `showGameOver(reason)` / `restartGame()`.

On the first real start, `initializeGameWithAudio()` plays a **cinematic intro
fly-over** (`IntroModule.play`, `intro.ts`, issue #51) before `animate()` runs:
the camera sweeps over the mountain and settles into the gameplay chase pose, then
`startGameplayLoop()` flips the run flags and starts the loop. The fly-over runs
its own short animation loop and advances wind, trees, snowfall and scenery.
It leaves physics and the race timer stopped until the handoff. It
is skipped (with loading messages cleared before skiing begins) for the
`?test=` suites (`window.isTestMode`), automated runs (`navigator.webdriver`), and
`prefers-reduced-motion`; `?intro=force` / `?intro=off` override that for QA.

**Graphics loss recovery (#431).** `game/context-loss.ts` observes the renderer's
canvas `webglcontextlost` event independently of the gameplay loop: Three.js skips
rendering silently on a lost context, including during the menu or intro. The
coordinator stops and disposes the current instance, cancels pending start/intro
work, silences audio, clears controls, and shows the accessible **Graphics
interrupted → Reload** dialog. A restored context never resumes that interrupted
run; reload constructs a fresh scene and returns to the start menu. The same
AbortSignal owns the canvas listener and lifecycle callbacks, so intentional
teardown cannot trigger recovery. Node ownership/overlay tests and Chromium's
real `WEBGL_lose_context` extension exercise this contract.

**Fixed-timestep loop.** `animate(time)` runs a fixed-timestep accumulator: physics
advances **only** in `FIXED_DT = 1/60` s steps (the rate `physics_invariant_harness.js`
pins), while cosmetics run once per render frame. This makes the live game frame-rate
independent — terminal speed and trajectory no longer scale with FPS, and the per-step
displacement is `v/60`, so a single step can never exceed the tree collision radius
(2.5) and tunnel through (the #209 bug class; see `diagnostics.ts`). `MAX_SUBSTEPS = 8`
is the spiral-of-death guard (~133 ms ceiling): below ≈8 FPS the game slows down rather
than tunnelling — the same ceiling the old `Math.min(delta, 0.1)` clamp imposed.

Per-frame order in `animate(time)`:

```
frameDelta = min((time - lastTime)/1000, MAX_SUBSTEPS*FIXED_DT)   // ceiling
accumulator += frameDelta
avalanche.trigger/update(frameDelta)             // advance boulders BEFORE the substeps so the
                                                  //   per-frame burial check (below) sees this frame's positions
while accumulator >= FIXED_DT && substeps < MAX_SUBSTEPS && gameActive:   // FIXED SUBSTEPS
    stepFixed(FIXED_DT):
        Physics.stepPlayer(...)                  // input + physics → pos/velocity (+ in-kernel collision/finish)
        CourseModule.update(pos, elapsed, ...)   // splits, progress HUD, ghost (outcome-gating)
    aggregate frame events (justLanded / tookOff / landingQuality)   // §5: don't drop a mid-frame landing
    track maxSubstepStep                         // the collision-time step (= v/60)
    accumulator -= FIXED_DT
alpha = accumulator / FIXED_DT                    // 0..1 leftover for render interpolation
                                                  // --- once per RENDER frame (cosmetic) ---
advanceWeather(frameDelta)                       // one wind sample, forest, falling snow and scenery
renderObservers(frameDelta, latestResult, events)   // HUD stats, Flex.update, Expression.update, Sfx jump/land
Diag.record(frameDelta, …, step=maxSubstepStep)  // telemetry: REAL frame dt (FPS/clamped) + substep step (tunnelRisk)
TreeShed.update(frameDelta, pos, trees, scene)   // gust fronts shed laden trees (puffs + load writes) → Sfx.treeShed per event
snowTrails.update(frameDelta, snowman, isInAir)  // read the visible ski bases and shade fresh tracks
Sky.update(frameDelta)                           // golden-hour↔midday sun cycle
avalanche.checkBurial(...)                       // burial = game over — once per frame, BEFORE hasPassed (runs on no-step frames too)
avalanche.hasPassed/reset                        // + EffectsModule.updateAvalanche + Sfx.setAvalanche
Snow.updateSnowSplash(...)  (position restored after, so particles can't move player)
snowman.position = lerp(prevState, curState, alpha)      // render at interpolated pos (anti-alias non-60 panels)
updateCamera()                                   // cameraManager follows the interpolated snowman
updateWindAudio(latestResult)                     // apparent airflow, camera-relative wind/forest stereo
updateTimerDisplay()
shake = EffectsModule.tickCamera(camera, frameDelta, speed)   // FOV + shake offset
renderer.render(scene, camera)
camera.position -= shake                          // revert so smoothing stays clean
snowman.position = curState                       // restore authoritative physics pos
```

The wind contracts, tree deformation, snow transport and sound mapping are detailed
in [WIND.md](WIND.md). Wind never writes gameplay state; all consumers share the
same clock sample, and continuous sound reads the finalized camera orientation.

`camera-terrain.ts` seats every camera mode on initialization, mode reentry, and
after position/look-target smoothing. It preserves clear views and raises blocked
views using the actual look-target→camera segment: the shared terrain grid's x, z,
and diagonal edge crossings bound the piecewise-linear surface exactly. A buried
look target is raised to the surface; clearance grows from zero at that target to
five units at the camera. Work is capped at 256 crossings (at most 258 height reads),
with a vertical seat above the target if the budget or an invalid segment sample
prevents a complete check. An invalid target/target height is rejected before
mutation. This is allocation-free, RNG-neutral camera math and never writes the
player or gameplay terrain recipe. The guarantee covers the manager's central
sight line, before the later cosmetic shake; it is not tree/rock occlusion or a
near-plane volume test. `camera-terrain-tests.js` covers actual terrain across all
six modes/four tiers, entry/reentry, diagonal ridges, bounded fallback, and RNG.

> `window.updateSnowman(delta)` is retained as a single-step test seam (physics +
> telemetry + cosmetics, no course/avalanche — exactly the pre-accumulator single-call
> behavior) that the browser suites drive directly; the live loop runs `stepFixed`
> per substep instead.

```
 input (Controls) ─┐
 terrain fns ──────┤→ stepFixed (×N @1/60) ─→ pos/velocity ─┬─→ Course (timing/ghost)
                   │                                         ├─→ Avalanche burial (game over, per render frame)
                   │  (per render frame, interpolated by α)  ├─→ Effects (warning + shake)
                   │                                         └─→ Camera ─→ render ─→ revert shake
 showGameOver(reason) ─→ Course.onFinish ─→ Scores.recordScore ─→ (localStorage + Firestore)
```

> **Coordinator split (Stages R2/R3) — complete.**
> `snowglider.ts` was thinned into `src/game/*` (scene / loop / lifecycle) and
> `src/ui/*` (HUD, overlays), and `snowman.ts` into `src/snowman/*`. Mechanical,
> behavior-preserving moves only — the published `window.*` hooks and the
> `publishGameGlobals()` proxy set stay in the coordinator. The extracted modules:
> **`src/ui/collapsible-panel.ts`** (the shared collapse / resize / horizontal-swipe
> behavior for the Game Stats and Game Controls panels, previously duplicated across
> `initializeGameStats()` and `initializeControlsToggle()`), **`src/ui/hud.ts`**
> (the Game Stats / Controls panel init plus the per-frame speed/position/technique
> readouts and the live run timer), and **`src/ui/result-overlay.ts`** (score-time
> validation, the best-time / leaderboard / login-prompt game-over screen, and
> `CourseModule.onFinish` — `createShowGameOver(deps)` returns the `showGameOver`
> the coordinator still publishes on `window`), and **`src/game/scene-setup.ts`**
> (the one-shot `setupScene()` builder: scene / renderer / camera / overlay DOM /
> lighting / terrain / avalanche / trees / snowman / snow / course+effects; it also
> owns the `GameState` type and the eager `window.terrainMesh` / `treePositions` /
> `rockPositions` / `isTestMode` data globals), and **`src/game/main-loop.ts`**
> (the fixed-timestep run loop: `createMainLoop(deps)` returns `updateSnowman` /
> `updateCamera` / `animate` / `startLoop` / `handleResize`; it owns the private
> `lastTime` / `accumulator` and steps physics at a fixed 1/60 grid, and lifecycle
> code calls `startLoop()` to seed+kick the loop), and
> **`src/game/lifecycle.ts`** (`createLifecycle(deps)` returns `resetSnowman` /
> `restartGame` / `toggleCameraView` + `initLifecycleUI()`, which wires the reset /
> camera-toggle / restart DOM controls). The coordinator calls `setupScene()` once,
> destructures the handles the loop/lifecycle/proxies use, builds the loop and
> lifecycle, and passes run state + overlay DOM nodes into the modules as parameters
> rather than letting them reach back into its bindings.
>
> **`src/game/sun-shadow.ts`** (#18) holds the two pure helpers for the player-following
> sun shadow: `configureSunShadow(light, renderer)` (called once by `setupScene()` to
> widen the directional light's default ±5 shadow frustum and enable soft shadows + bias)
> and `aimSunLight(light, sunDir, distance, x, y, z)` (called each frame by the main loop,
> on the interpolated render position, to slide the frustum over the player while keeping
> the sun direction). The sun *direction* comes from the cycle via the new
> `Sky.getSunDirection()` / `Sky.getSunDistance()` getters. See `SNOW_RENDERING.md`.
>
> After R2, `snowglider.ts` is a ~380-line coordinator: imports + `setupScene()` /
> `createMainLoop()` / `createLifecycle()` wiring, the eager `Snowman.addTestHooks`
> calls, `window.initializeGameWithAudio`, `publishGameGlobals()`, and the test-mode
> auto-start. (The dead local `addTestHooks` shim was deleted — the real browser hooks
> come from `Snowman.addTestHooks`.)
>
> Stage R3 split `snowman.ts`: the implementation moved to
> **`src/snowman/index.ts`** behind a thin **`src/snowman.ts`** facade
> (`export * from './snowman/index.js'`) so every `./snowman.js` importer keeps
> resolving a sibling file. R3.8 moved model construction into
> **`src/snowman/model.ts`**, and R3.9 moved heading/tilt/ski-pose animation into
> **`src/snowman/pose.ts`**. R3.10 moved reset + movement integration into
> **`src/snowman/physics.ts`**. R3.11 moved tree/rock/bounds/end-of-run checks
> into **`src/snowman/collision.ts`**, and R3.12 moved browser-test hook wiring
> into **`src/snowman/test-hooks.ts`**. The verification harness self-registers
> the same `.js` -> `.ts` resolver as the Node suites before importing the facade,
> so the public seam remains the thing under test while `index.ts` keeps the
> exported snowman contract types and update orchestration.
>
> **`mountains.ts`** got the same treatment (issue #34): the 1000-line module is now
> a thin **`src/mountains.ts`** facade (`export * from './mountains/index.js'`) over
> **`src/mountains/*`**, so every `./mountains.js` importer keeps resolving a sibling
> file. **`noise.ts`** holds `SimplexNoise` plus the deterministic fixed-seed fBm
> (`terrainRidgeField` / `forestDensityField`); **`terrain.ts`** holds the analytic
> height field (`getTerrainHeight` / `getTerrainGradient` / `getDownhillDirection`)
> and exact triangle interpolation with a bounded grid-corner cache. `heightMap`
> is diagnostic mesh metadata only; live sampling is independent of query order; **`snow-surface.ts`**
> holds the snow albedo/normal CanvasTextures and the vertex-colour / smoothed-normal
> passes; **`terrain-mesh.ts`** holds `createTerrain` (which pre-populates `heightMap`
> and scatters rocks + trees); **`rocks.ts`** holds rock meshes/colours/placement
> plus the collision-hazard subset; and **`contact-shadows.ts`** (#17) bakes the soft
> AO blob under each tree/large rock as one InstancedMesh (render-only grounding cue, no
> physics). `src/mountains/index.ts` is the assembly hub that
> builds the `Mountains` object and re-exports the named/type surface
> (`terrainRidgeField`, `forestDensityField`, `rockCollisionRadius`, `TerrainVec2`,
> `RockPosition`). The terrain/regression suites and the physics-invariant harness pin
> the math, so the split is behaviour-preserving.
>
> **Trees** were folded into the same feature folder as a peer of `rocks.ts`: the
> implementation moved to **`src/mountains/trees.ts`** behind a thin **`src/trees.ts`**
> facade (`export * from './mountains/trees.js'`) so every `./trees.js` importer
> (`snow.ts`, `scene-setup.ts`, the bundle) keeps resolving a sibling file. Because the
> moved module reads the terrain samplers from the leaf modules directly
> (`./terrain.js` height/gradient, `./noise.js` forest-density) instead of the
> `Mountains` facade object, the old **`mountains` ↔ `trees` circular import is gone** —
> it is now a one-way `terrain-mesh → trees → terrain/noise` dependency. The
> contract-surface guard pins both the `./mountains.js` and `./trees.js` facade
> surfaces (Sections F/G) so a dropped re-export fails fast.

### What the type system won't catch

`strict` TypeScript closed the structural-type gaps, but the bugs that matter most
here are **semantic** and compile clean either way — keep them under the test suite
and the `PHYSICS.md` discipline, not the compiler:

- **Radians vs degrees** in `heading` / rotation math — types see `number` either way.
- **Coordinate-system / up-axis assumptions** in terrain and camera-follow logic.
- **Aliasing of shared mutable state** (`scene`, `velocity`, `snowman`): types the
  reference, not action-at-a-distance from cross-module mutation. The typed
  `GameState` + `src/player-state.ts` `PlayerState` container is the mitigation, not types
  alone.
- **Disposal you don't already do** — watch new geometry / material / texture
  creation in `snow.ts` / `effects.ts` / `mountains.ts`.

---

## 6. Input

`Controls` (`controls.ts`) writes a shared `controls` state object
(`left/right/up/down/jump`) from both keyboard (Arrows/WASD, Space, `V`) and touch
(screen quadrants), using `{ passive: false }` handlers. Physics reads only that
state, so keyboard and touch are interchangeable. Button touch handlers wire
`resetSnowman`, `toggleCameraView`, and `restartGame` via the `window.*` exports.
The full input → effect → technique map (keyboard + touch) is consolidated in
[`CONTROLS.md`](CONTROLS.md).

---

## 7. Auth, scoring & persistence

**Sign-in providers.** `auth.ts` exposes popup-based **Google and GitHub** sign-in
and an anonymous **Play as Guest** option. First provider sign-in creates the
account. The provider table also supports Apple, whose button remains omitted
until server configuration is ready. Guests upgrade through `linkWithPopup`;
an existing provider account uses the recovered credential via
`signInWithCredential`, or a fresh provider click if no credential is available.
This avoids attempting a second popup after the original browser gesture expires.

Anonymous users never read or write competitive Firestore data. A guest can keep
a finished result open, choose **Sign in & save this run**, then use a provider.
The result controller retains that exact time and level and explicitly claims it
for the signed-in account. Ordinary sign-in never imports a shared device best.
Save retries stay attached to their original UID; late auth/read/write responses
cannot relabel another account's result.

Three runtime modes, auto-detected:

| Mode | Trigger | Auth | Firestore | Source |
|------|---------|------|-----------|--------|
| **File** | `file://` | mock (Local Mode banner) | no | `src/boot/local-auth.js` |
| **Local dev** | `localhost`/`127.0.0.1` | real | disabled (avoids 400s) | `auth.ts` / `scores.ts` |
| **Production** | GitHub Pages (https) | real | enabled | `auth.ts` / `scores.ts` |

> The **File** row is now only the auth/score fallback: the game's ES-module
> graph won't load from `file://`, so you serve the game through Vite
> (`npm start`) even in "local" development. The mock still matters for
> graceful degradation when Firebase is unreachable on a real origin.

**Competitive scores.** Bunny, Blue, Black and Expert each have a ranked top ten.
Rank uses the fastest valid finish time, with air points displayed separately.
The HUD's simulation time and air points remain visible when Stats is collapsed.
The result, save operation, analytics and share text use one completed-run snapshot.
Practice worlds and timing-compromised runs do not submit competitive scores.

`recordScore(time, tier)` records finish analytics once and delegates to
`saveScore(time, tier)`. The latter saves local progress and attempts account sync;
manual retries and post-finish sign-in use it without duplicating completion events.
A UID/tier pending marker is written **before** network work. Both the private
account best and its public leaderboard mirror must be server-confirmed before
the result says saved. Cached/pending snapshots cannot establish confirmation;
slower out-of-order saves cannot replace a faster best. A four-second confirmation
deadline returns a queued state while the SDK operation can finish later.
`snowglider:score-synced` updates a still-open result when confirmation arrives.

**Persistence and retrieval.** Namespace helpers in `difficulty.ts` include the
level and current physics version. `users/{uid}` holds one current-version best
field per tier; each tier's versioned leaderboard holds one document per UID.
Historical versions remain separate. Local device bests/splits/ghosts remain
usable without sign-in. Additional UID-owned best records carry UID, canonical
seed, time and physics version and are the only source for automatic backfill.
On sign-in and reconnect, `auth.ts` restores validated account bests from the user
document without overwriting device bests. Views refresh through
`snowglider:account-bests-changed` while preserving the level being browsed.

Active v6 minimum times are Bunny **15s**, Blue **15s**, Black **10s**, Expert
**10s**, with a **600s** maximum. These conservative plausibility bounds match
client validation, local fallback, the analytics report and Firestore rules.
`npm run test:floor` samples 60 seeds × three jump policies × four tiers;
its measurements are evidence for reviewing bounds, not a proof against cheating.

`ui/leaderboard-panel.ts` is the single start/result view. Its level tabs are
independent of the next run's difficulty. Signed-out, offline, failed and
confirmed-empty reads have distinct states, stale responses are discarded, and
player names are rendered as text. `ui/result-save.ts` owns explicit save/retry
actions and removes its auth/connectivity listeners on replay.

When reviewing auth/scoring changes, **preserve the `file://` and `localhost`
fallbacks** — they are what keep the game runnable without a Firebase project.

---

## 8. Testing & deployment seams

- **Node suites** (`tests/*-tests.js`) import the physics/terrain `.ts` modules
  directly (transpiled for Node) and run headless. The **verification harness**
  (`tests/verification/`) compares live physics against a frozen baseline and
  smoke-tests the DOM modules. `npm test` aggregates them via
  [`tests/run-node-suite.js`](../tests/run-node-suite.js), an auto-discovering runner
  (one child `node` process per suite) that replaced the old hand-maintained `&&`
  chain — a new `tests/*-tests.js` file is picked up with no `package.json` edit.
- **Browser suites** load inside the real game via `?test=…`, served through Vite
  so the `.ts` modules resolve, and are appended by the loader after the bundle
  (`main.ts`).
- **End-to-end** Playwright specs (`tests/e2e/`) run cross-browser + mobile
  viewports alongside the Puppeteer suite.
- **Deployment** is GitHub Pages, gated on tests, PWA validation and successful
  Firestore-rule deployment so new clients cannot precede their permissions.
  Vite builds the Pages artifact into `dist/`; a CI guard rejects raw
  TypeScript in the artifact. Workflows must stay least-privileged and must not
  publish `node_modules/`, `coverage/`, or test artifacts.

See [`tests/README.md`](../tests/README.md) for the full matrix and commands.
