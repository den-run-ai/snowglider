# SnowGlider — Architecture

How the pieces fit together: the static module system, load order, the global
namespace and injection seams, the per-frame data flow, and the Firebase/scoring
subsystem. For the simulation itself see [`PHYSICS.md`](PHYSICS.md); for how snow is
lit and shaded see [`SNOW_RENDERING.md`](SNOW_RENDERING.md); for tests see
[`tests/README.md`](../tests/README.md).

---

## 1. Big picture

SnowGlider is a **Vite-bundled browser app written in TypeScript**. The game
modules under `src/` use `strict: true` (issues #84/#98). They link to each
other through ES `import`s. Vite bundles them into the hashed `dist/` artifact
deployed to GitHub Pages. `npm start` /
`npm run dev` serve the raw `.ts` source through the same Vite pipeline.
`file://` is **no longer a supported run path** for the game — the module graph
and import map don't load from a `null` origin — so the only scripts that still
run as classic (non-module) scripts are the two boot scripts in `<head>` (see §2).

Two HTML entry points:

- **`index.html`** — the game. Contains the UI markup, links the stylesheets in `styles/`,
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
remaining **classic** (non-module) scripts. Both use `defer` to let the menu
markup parse during download. The local fallback still executes before
Firebase and before `DOMContentLoaded`. They branch on protocol:

- **`file://`** — Firebase is unavailable, so `local-auth.js` defines mock
  `ScoresModule`/`AuthModule` implementations (localStorage-only). The game
  modules themselves no longer load from `file://`, so this path now matters only
  as the auth/score fallback, not as a way to run the whole game offline.
- **`http(s)://`** — `firebase-bootstrap.js` injects the auth module at runtime.
  Auth imports and publishes one scoring instance. The game falls back to
  `local-auth.js` if Firebase takes too long to load.

The production v9 shell loads its two boot scripts and a single bundled
`auth.js` from `scores-v9/`. Cached v5 through v8 pages use their own
`scores-v5/`, `scores-v6/`, `scores-v7/` and `scores-v8/` folders. The build pins each version's
validation and leaderboard rules before bundling its local auth and scoring code. The Firebase SDK still loads
from gstatic. Keep every version outside the service worker precache and retain
their individual module files for browsers with an older cached `auth.js`.
Cached v4 pages use the original `src/boot/local-auth.js` tag.
The standalone auth page and development server use the current version.
Keep the previous URLs available across physics releases. Verify the transition
with `node tests/run-node-suite.js cached-score-shell` after building.

`firebase-bootstrap.js` also sets `window.FIREBASE_MANUAL_INIT = true` and
intercepts the `/__/firebase/init.json` fetch to stop Firebase's auto-init 404s.

### 2.2 The ES-module bundle (bottom of `<body>`)

After the markup, `index.html` loads four `type="module"` scripts (deferred, run
in document order before `DOMContentLoaded`):

- `src/main.ts` registers the offline worker and exposes a dynamic import of
  the game. The menu imports audio and sound effects so Play can unlock both
  during the original gesture. Scene code loads after the menu paints.
  Rolldown inlines the Three revision string. The renderer and detailed
  forest share a separate Three core chunk that the worker precaches for
  offline play. This keeps the forest URL stable across menu-only edits.
- `src/boot/script-loader.ts` — starts optional authentication in parallel with
  scene preparation on `DOMContentLoaded`. After the menu paints, it calls
  `window.__loadSnowGliderOrchestrator` to import `snowglider.ts` and awaits
  `prepareGameForStart()`. When detailed trees are enabled, scene setup starts
  their shared import after WebGL initialization, overlapping the download
  with terrain construction. The forest must be ready or fall back to visible
  trees before the loader sets `window.SnowGliderGameScriptsReady` and dispatches
  `snowglider:game-scripts-ready`. Slow sign-in does not block local play.
- `src/ui/start-menu.ts` — owns the start/about menu handlers and forwards game
  start to `window.initializeGameWithAudio()`. Fresh profiles start on Bunny.
  Saved choices, previous Blue finishes and explicit launch links take precedence.
  The simulation and legacy score APIs keep their Blue defaults. Music loads
  on the player's start gesture, including when a link contains `?play=`.
- `src/ui/feedback.ts` — handles the feedback form and opens a prefilled
  GitHub issue for the player to submit.

`src/snowglider.ts` owns one mounted scene. A tier change or post-run daily
launch disposes it, retains the unlocked audio engines and prepares a new
scene in the same document. An unchanged course reuses its existing scene.

The result dialog reads the furthest downhill position, including collisions
that end the simulation before the next HUD update. Device progress is scoped
to the tier and physics version or to a daily challenge. It is independent of
competitive times, ghosts and leaderboards. See [Daily Mountain](DAILY_CHALLENGE.md)
for streak and rollover behavior.

The old fixed chain (`mountains → trees → … → snowglider`) is **obsolete**:
modules resolve each other through ES imports (e.g. `camera.ts` imports
`Mountains`; `snow.ts` imports `Mountains`/`Trees`; `snowglider.ts` imports the
rest), so import order is no longer load-bearing. Test scripts are still appended
only when a `?test=` parameter is present (see [`tests/README.md`](../tests/README.md)).

> **If you add a module,** import it from the code that consumes it. An eager
> import in `src/main.ts` can pull scene dependencies into the menu. Run
> `npm run build` and `node tests/pwa-build-artifact-tests.js` to check the
> menu, offline shell and auth bundles.

---

## 3. Module exports & the global surface

Game modules import named exports from each other. The per-module
`window.*` namespace bridges that used to link them were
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
| *(avalanche view)* | `camera-avalanche.ts` | pure fns | Framing math the camera applies while a slide is close: the Auto chase profile, the hold-to-look-back pose and the release glance with its safety rules ([Physics §9.1](PHYSICS.md#91-the-avalanche-view)) |
| `Snowman` | `snowman.ts` | object + fns | Snowman model, `updateSnowman` physics, test hooks |
| `Flex` | `snowman-flex.ts` | object + fns | Seats the hips over the boots and animates the torso, head, scarf and ski flex after physics (#53). |
| `Expression` | `snowman-expression.ts` | object + fns | Poses the face, hat and arms after flex. Pole taps target the fitted ski plane and apply no force (#52, #364). |
| `Physics` | `player-state.ts` | object + fns | Typed per-frame `PlayerState` container over the snowman kernel |
| `AudioModule` | `audio.ts` | IIFE | Native HTML5 background music (gated by `AUDIO_ENABLED`) |
| `Sfx` | `sfx.ts` | IIFE | Procedural Web Audio sound effects (wind/carve/jump/land/avalanche/crash/finish, plus the forest needle-rustle bed and snow-shed whump, gated by `SFX_ENABLED`); synthesised at runtime (no assets), unlocked on the start gesture, off under automation, reads the physics result + the shared `Wind` field for the ambient bed (#158, #253) |
| `Controls` | `controls.ts` | object + fns | Keyboard + touch input → shared `controls` state |
| `AvalancheSystem` | `avalanche.ts` | `class` | Instanced snow-boulder physics & burial |
| `SnowTrails` | `snowtracks.ts` | `class` | Two continuous, terrain-following grooves share one indexed mesh. They fade over four seconds and respect reduced motion. `SnowDepthField` keeps the longer-lasting packed snow (#246). Both are visual only. |
| `SnowDepthField` | `mountains/snow-depth.ts` | `class` | Skis compact the snow and fresh snowfall refills it (#246). The terrain shader samples this grid. Height, friction and other gameplay state stay unchanged. |
| `SnowmanDebris` | `debris.ts` | `class` | Crash animation with detached copies of the posed skier and a terrain-aware render loop. Only the powder geometry is owned by the effect (#53). |
| `EffectsModule` | `effects.ts` | IIFE | Avalanche warning UI + camera FOV/shake |
| `IntroModule` | `intro.ts` | IIFE | Cinematic "fly over the mountain" intro at game start (issue #51) |
| `CourseModule` | `course.ts` | IIFE | Gates, splits, stored trajectories and result screen. `GHOST_VISIBLE = false` hides the ghost and live delta. |
| `AuthModule` | `auth.ts` | ES module | Multi-provider Firebase auth (Google/GitHub/Apple/anonymous), user UI, Firestore lifecycle (also `window.AuthModule`) |
| `ScoresModule` | `scores.ts` | ES module | Best-time recording, leaderboard, Firestore writes (also `window.ScoresModule`) |

### The outfit he wears

Four cosmetic pieces are earned on the mountain and picked on the start screen:
a bobble hat, a gold hat band, goggles and an alpine blue scarf.

| File | Responsibility |
|------|----------------|
| `wardrobe.ts` | The rules, with no imports: the catalog, what a run earns (`earnedByRun`), the run tally and what stored text may put on him (`parseWardrobe`). |
| `wardrobe-store.ts` | The device's copy under `snowgliderWardrobe`, the automation gate and the tally of the run in progress. |
| `snowman/outfit.ts` | `applyOutfit(snowman, outfit)` swaps geometry on the hat and scarf meshes the model registered, and hangs the pom-pom and the goggles under the hat. |
| `ui/outfit-picker.ts` | The start-screen picker and the result notice. It also decides which runs count. |

- **Nothing reads it back.** Physics, scoring, timing and the seeded streams
  never see the outfit. The loop reports two facts the fixed step already has
  (a graded landing, the avalanche's release) and the result reports the
  finish. `test:verify` stays byte-identical.
- **One rig.** The pieces reuse the registered `hatBase`, `hatTop` and scarf
  meshes, so `Flex`, `Expression` and the crash break-apart drive them unchanged.
  The classic hat and scarf keep their construction order: their object UUIDs
  are public `Math.random` draws that later seeded consumers depend on. Every
  other object is built inside `withPrivateThreeRandom`.
- **Cost.** The pom-pom and the goggles are one merged mesh each. The goggles
  own the one extra material, which shares the standard shader program.
  Replaced geometry is disposed on the swap.
- **When it changes.** The scene is built wearing the stored outfit, and
  `resetSnowman` applies the stored outfit again after the crash debris is
  cleared. Fragments borrow his geometry, so it never changes while debris is
  on screen.
- **Which runs count.** The regular mountain, the Daily Mountain and a friend's
  link. A `?seed=` practice world does not, because its obstacles can be chosen.
  Goggles are awarded when the run ends, finished or not. The other three need
  a finish in a time the level accepts.
- **Automation** wears the starting outfit, earns nothing and stores nothing
  unless a test sets `window.testHooks.wardrobeEnabled`.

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
> them until those callers are migrated.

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
- **Course init.** `CourseModule.init({ scene, getTerrainHeight, createSnowman })`.
  Each fixed step calls `CourseModule.update(pos, simTime, snowman)`.
  The result overlay calls `CourseModule.onFinish` with the finish time,
  previous best, timing eligibility and optional daily result.
- **Effects.** `EffectsModule.updateAvalanche(active, distance)` and
  `EffectsModule.tickCamera(camera, dt, speed)` — the loop applies the returned
  shake offset for the render, then reverts it.
- **Auth ↔ Scores.** `AuthModule` delegates score operations to `ScoresModule`
  and calls `ScoresModule.setCurrentUser(user)` on auth state changes. They must
  init in that dependency order (Auth first).

This is also what lets the headless harnesses substitute a deterministic terrain
and a mocked `THREE`.

---

## 5. The game loop (`game/main-loop.ts`)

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
pins), while cosmetics run once per render frame. The loop caps catch-up at
`MAX_SUBSTEPS = 8` (~133 ms) so slow frames cannot enlarge a collision step.
Only simulated steps advance the race clock. More than 250 ms of cumulative
dropped time disqualifies the run from ranking. A hidden-tab pause freezes
the simulation and timer together and does not add to that budget.

Per-frame order in `animate(time)`:

```
rawDelta = (time - lastTime)/1000
frameDelta = min(rawDelta, MAX_SUBSTEPS*FIXED_DT)
account for dropped time before any step can finish the run
avalanche.updateCosmetics(frameDelta)            // powder only
accumulator += frameDelta
while accumulator >= FIXED_DT && substeps < MAX_SUBSTEPS && gameActive:   // FIXED SUBSTEPS
    stepFixed(FIXED_DT, stepEndMs):
        check avalanche trigger and call avalanche.updatePhysics(FIXED_DT)
        advance simTime and publish state.simElapsed
        Physics.stepPlayer(...)                  // sampled input, movement, collision or finish
        CourseModule.update(pos, simTime, ...)   // splits, progress and trajectory
        if still active: resolve burial/dodge, then check for a passed slide and re-arm
    aggregate frame events (justLanded / tookOff / landingQuality)   // §5: don't drop a mid-frame landing
    track maxSubstepStep                         // the collision-time step (= v/60)
    accumulator -= FIXED_DT
if the run ended: return                         // keep the last frame behind the dialog
alpha = accumulator / FIXED_DT                    // 0..1 leftover for render interpolation
                                                  // --- once per RENDER frame (cosmetic) ---
advanceWeather(frameDelta)                       // one wind sample, forest, falling snow and scenery
renderObservers(frameDelta, latestResult, events)   // HUD stats, Flex.update, Expression.update, Sfx jump/land
recordDiag(rawDelta, result, maxSubstepStep)     // uncapped duration on positive intervals with a result
TreeShed.update(frameDelta, pos, trees, scene)   // gust fronts shed laden trees (puffs + load writes) → Sfx.treeShed per event
snowman.position = lerp(prevState, curState, alpha)
snowTrails.update(frameDelta, snowman, isInAir)  // read the visible ski bases and shade fresh tracks
snowDepth.update(...)                            // pack and refill persistent snow
Sky.update(frameDelta)                           // golden-hour↔midday sun cycle
EffectsModule.updateAvalanche(...) + Sfx.setAvalanche(...)  // proximity warnings only
Snow.updateSnowSplash(...)
aim sunlight and adjust shadow bias
updateCamera(frameDelta)                         // cameraManager follows the interpolated snowman
updateWindAudio(latestResult)                     // apparent airflow, camera-relative wind/forest stereo
updateTimerDisplay()
shake = EffectsModule.tickCamera(camera, frameDelta, speed)   // FOV + shake offset
renderQuality.sample(rawDelta, ...)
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
> camera-toggle / restart DOM controls). The coordinator calls `setupScene()` once per mount,
> destructures the handles the loop/lifecycle/proxies use, builds the loop and
> lifecycle, and passes run state + overlay DOM nodes into the modules as parameters
> rather than letting them reach back into its bindings.
>
> **`src/game/sun-shadow.ts`** (#18) configures the sun's shadow camera at setup.
> Each frame, `aimSunLight` places the target at the interpolated player position
> and keeps the direction from `Sky.getSunDirection()`. Each main loop owns a
> `createShadowTracker` instance. It adjusts the shadow projection after quality
> sampling and resets with the run. See `SNOW_RENDERING.md`.
>
> After R2, `snowglider.ts` coordinates the imports and `setupScene()` /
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

`Controls` (`controls.ts`) tracks each physical key and touch separately. A
direction or jump stays held while any input owns it. The UI sees the latest
state immediately. Each physics step calls `Controls.sampleControls(stepEndMs)`
to read timestamped changes, preserving even a jump tap between paints.
Reset and camera touch handlers call `window.resetSnowman` and
`window.toggleCameraView`. Restart uses the native click in `game/lifecycle.ts`
so a tap can activate audio.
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
| **Remote** | Other HTTP(S) hosts, including GitHub Pages and LAN previews | real | enabled if Auth initializes | `auth.ts` / `scores.ts` |

Only `snowglider.ai` and `www.snowglider.ai` initialize gameplay Analytics.
That restriction does not disable Firestore on other remote hosts.

> The **File** row is now only the auth/score fallback: the game's ES-module
> graph won't load from `file://`, so you serve the game through Vite
> (`npm start`) even in "local" development. The mock still matters for
> graceful degradation when Firebase is unreachable on a real origin.

**Competitive scores.** Bunny, Blue, Black and Expert each have a ranked top ten.
Rank uses the fastest valid finish time, with air points displayed separately.
The HUD's simulation time and air points remain visible when Stats is collapsed.
The result, save operation, analytics and share text use one completed-run snapshot.
Practice worlds and timing-compromised runs do not submit competitive scores.

The result overlay calls `endRunTelemetry` before saving. This counts a finish
once even if storage or sign-in fails. For eligible times, `recordScore(time, tier)`
can also report a new account best. Both it and the explicit claim/retry path
(`saveScore`) validate the result and call `persistScore` in `scores.ts`.
A UID/tier pending marker is written **before** network work. Both the private
account best and its public leaderboard mirror must be server-confirmed before
the result says saved. Cached/pending snapshots cannot establish confirmation;
slower out-of-order saves cannot replace a faster best. A four-second confirmation
deadline returns a queued state while the SDK operation can finish later.
A queued save retries on reconnect, on sign-in and, while the page stays open
and online, after 15 seconds, one minute, five minutes and fifteen minutes.
`snowglider:score-synced` updates a still-open result when confirmation arrives.

**Persistence and retrieval.** Namespace helpers in `difficulty.ts` include the
level and current physics version. `users/{uid}` holds one current-version best
field per tier; each tier's versioned leaderboard holds one document per UID.
Historical versions remain separate. The device stores bests, splits and
trajectories without sign-in. Additional UID-owned best records carry UID, canonical
seed, time and physics version and are the only source for automatic backfill.
On sign-in and reconnect, `auth.ts` restores validated account bests from the user
document without overwriting device bests. Views refresh through
`snowglider:account-bests-changed` while preserving the level being browsed.

Active v9 minimum times are Bunny **15s**, Blue **11s**, Black **8s**, Expert
**8s**, with a **600s** maximum. These conservative plausibility bounds match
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
