# Changelog

All notable changes to SnowGlider. The static site deploys continuously from main.
Starting with v1.0.1, named maintenance releases also have version tags; older
entries are grouped by the pull request or dated milestone that introduced them.

This file consolidates two reports that previously lived under `docs/`: the
skill-&-structure implementation report (#56) and the audio implementation /
diagnostic history. For the current design see [`ARCHITECTURE.md`](ARCHITECTURE.md),
[`PHYSICS.md`](PHYSICS.md), and [`tests/README.md`](../tests/README.md).

---

## Ground contact in physics v9

- Avalanche checks now use the snow height at the skier's current position.
  This can change when a slide catches the skier. Personal bests and
  leaderboards start fresh on all four levels. Earlier records remain
  stored separately. Daily invitations use the new physics version.

## Follow-ups to the v8 update — 2026-12-31

- The Practice meadow left the start screen. The start screen again has one way
  to begin a run. A run that ends in a crash now offers "Practice on the open
  meadow" on the result sheet: under the coaching tip while the level has no
  finish on this device, and under "Share & more" once it has. A finish, a
  Daily Mountain, a `?seed=` practice run and a long run are offered nothing.
  The meadow itself is unchanged.
- The v8 leaderboards accept the faster runs. Physics v8 shipped on the earlier
  15 / 15 / 10 / 10 second floors. The fastest measured Blue finish is now
  17.08 s, and the bound `npm run test:floor` derives from the top speed is
  11 s, so a strong Blue run under 15 s would have been refused. The v8 floors
  are 15 / 11 / 8 / 8 seconds for Bunny / Blue / Black / Expert, in the client,
  the offline fallback and the Firestore rules. Earlier boards keep their
  floors, and every v8 time already saved stays valid. The harness now fails
  when a ranked floor is above its measured bound.
- CI: the desktop browser job has 40 minutes in place of 25. It takes 15 to 25
  minutes depending on the runner and was cancelled three times after every
  test had passed.
- CI: the long run's rendering-cost test no longer fails by chance. The
  renderer counts a geometry when it is first drawn, so the count at the start
  depended on how many frames the opening camera swing drew before the first
  sample (276 or 281 for the same scene). The "geometries added" check now
  compares one frame drawn with frustum culling off, which counts the whole
  scene: 28 added on the EZ forest and 22 on the classic one, against the same
  limit of 30.

---

## A long run for finishers — 2026-12-27

- A finished run now offers a longer one. The result sheet shows "Ski on to
  the lake" above the level picker. It starts the same level again on the
  340 m course that continues below the finish arch through meadows and
  cabins to the frozen lake. Every result of a long run shows "Back to the
  classic run". The start screen is unchanged, and a crash, a Daily Mountain
  and a `?seed=` practice run are offered nothing. See
  [`LONG_DESCENT.md`](LONG_DESCENT.md).
- The long run stays unranked. It writes no best, board entry, ghost, distance
  mark or Daily result and earns no outfit piece. Classic times and boards are
  unchanged. A long run says so once at its start ("Long run · 340 m to the
  lake · not ranked") and on its result.
- The lower half is now a course on every level. Boulder gardens cross the
  meadows, the line swings wider and the street between the cabins narrows,
  each step tighter from Bunny to Expert: one garden and 5 m of free snow
  beside the line on Bunny, three gardens and 2.5 m on Expert. Before, it was
  the same open snow on every level apart from the creek.
- The lake no longer holds a rider who brakes on it. On the ice the speed
  toward the line does not fall below 1.5 m/s. The rule applies only on the
  long run's lake, so classic runs are byte-identical.
- Run events carry `course` (`classic` or `long`). The GA4 property needs that
  custom dimension registered before reports can use it; see
  [`ANALYTICS.md`](ANALYTICS.md).

## Ranked physics v7 — 2026-12-27

- Black and Expert no longer run through a trench. Until now the ground beside
  the winding line rose 10 m and stayed there, so from the fly-over the run was
  a slot cut into a level sheet. Each level now has a valley between two
  ridges: walls of changing height and pitch, crests that wander 27 to 40 m
  from the line, bowls where the floor widens, and open slopes outside with
  ribs and chutes. The floor within 7 m of the line is the same surface as
  before. Black and Expert are different mountains. See
  [PHYSICS.md §2.4](PHYSICS.md#24-the-valley-of-the-winding-levels-physics-v7).
- The forest on Black and Expert is a new draw from the same rules, because
  trees are planted by slope. Black has 193 trees and 148 rocks (was 225 and
  138), Expert 177 and 178 (was 222 and 147).
- The Black and Expert mountain was reshaped, so ranked runs moved to physics
  v7. Personal bests, leaderboards, ghosts and Daily Mountain links start fresh
  on all four levels. Bunny and Blue ski the same mountain as before, but one
  version covers every level. Earlier records stay in their
  [separate namespaces](SCORE-SCHEMA-VERSIONING.md) and are never copied forward.
- Floors stay 15 / 15 / 10 / 10 seconds for Bunny / Blue / Black / Expert with a
  600-second cap. The Firestore rules add the v7 fields and boards beside every
  earlier version, and the build keeps `scores-v5/` and `scores-v6/` for pages
  still cached on a device.

## Finish arrival — 2026-12-25

- A finish now plays about three seconds of arriving before the result. The
  snowman carves a hockey stop just past the arch and throws a sheet of snow.
  The camera swings round to his face, his arms go up, he grins and the hat
  pops. The time lands on a board hung on the finish banner, and a personal
  best adds bursts of white, gold and ice-blue snow confetti. The result then
  arrives as a compact sheet, as the crash recap does, with "Splits & more"
  for the split table, sharing, the Daily Mountain card, the board and sign-in.
- Any key, tap or click skips to the result after the first half second.
  Escape and a click or tap on the Skip button work at once; a jump key or
  Enter pressed in that half second does not, although Skip holds the focus.
  With reduced motion there is one still frame and the compact result, with no
  stop, swing or time board.
- The downloaded run image is taken when the result comes in, about three
  seconds after the line, so it shows him celebrating from the front. A run
  restarted before then makes no image.
- The run ends at the line as before. The time, splits, ghost samples, ranked
  save, analytics events and run stamp are recorded before the arrival starts,
  and the arrival runs no physics step: it moves only the displayed rider, the
  shared spray pool and a copy of the camera. He stops on existing ground,
  about three units past the line, so the terrain grid and height field are
  unchanged. `result_shown` is recorded when the result becomes visible, as
  after a crash preview.
- The arrival is off under automation unless a test sets
  `window.testHooks.arrivalEnabled`, so existing suites keep the classic result.

## The avalanche in view — 2026-12-25

- The Auto camera now rides above the slide. With the avalanche close it lifts
  and moves to one shoulder, so the front of the slide fills the bottom of the
  frame and the way ahead stays readable. It used to pull straight back, which
  put the camera inside the powder: at 13 m the screen washed out, at 6 m it was
  white.
- When the slab breaks there is a crack and, on Auto, one short look back up the
  hill. The look takes under a second. It waits for a clear moment, is skipped
  or shortened when a tree or rock is close ahead, and ends at once on any
  steering, brake or jump input. It is off with reduced motion.
- Hold **B** to look back at the slide (Auto, Follow and Orbit). The camera tray
  has a **Hold to look back** button for touch.
- The slide reads as snow: white, lumpy chunks, a tall powder front that rolls
  at the leading edge, and trees that shudder and dump their snow as the front
  reaches them. The powder thins along the line from the camera to the snowman,
  so he stays visible in every camera mode.
- The red warning vignette is removed. Over snow it came out pink, and it tinted
  the panels and buttons. Nothing colours the scene or the HUD during a slide now.
- The warning banner and the distance meter are one compact strip, so they cover
  less of the lane ahead.
- Boulder physics, the trigger, the burial rule and dodge scoring are unchanged.

## A snowman that becomes yours — 2026-12-25

- The snowman can now wear four pieces earned on the mountain. They change how
  he looks and nothing else: no speed, score, timing or seeded stream reads them.
  - **Bobble hat:** finish a Bunny run.
  - **Gold hat band:** outrun the avalanche to the finish on Blue, Black or Expert.
  - **Goggles:** land three clean jumps in a row within one Expert run. The run
    need not finish.
  - **Striped scarf:** finish a run while the Daily Mountain streak stands at
    seven days.
- An **Outfit** disclosure on the start screen lists every piece by slot. Owned
  pieces can be worn. Locked pieces say how to earn them, and the scarf shows
  the streak day. On phones it sits below the play controls and the help row.
  On the two-column desktop layout it sits in the left column, and opening it
  takes the artwork's place so Start Game stays on screen.
- A run that earns a piece adds one line to the result ("New: Bobble hat") with a
  **Wear it** button for the next run. He wears the outfit in the run, in the
  crash break-apart, in the downloaded run image and in the crash clip.
- The regular mountain, today's or yesterday's Daily Mountain and a friend's
  link count. A `?seed=` practice world and an older Daily Mountain date do not,
  because the player picks the world. Runs with compromised timing and the
  long preview earn nothing. Pieces are kept on the device under
  `snowgliderWardrobe`, with no account or Firestore involved. A write that
  fails is tried again on the next read, and pieces a newer build stored are
  left in place.
- Automation wears the starting outfit and earns nothing unless a test sets
  `window.testHooks.wardrobeEnabled`.

## Long descent preview — 2026-12-25

- `?descent=long` opens an unranked preview of a longer mountain. The run
  continues past today's finish arch through thinning forest, rolling meadows
  with a frozen creek and a lane between cabins, and finishes on the frozen
  lake: 340 m instead of 180 m. See [`LONG_DESCENT.md`](LONG_DESCENT.md).
- The preview is off by default and appears in no menu. Without the flag the
  height field, mesh, obstacles, boards and Daily Mountain are unchanged.
- A preview run is a practice run: it stores no best, ghost, board entry,
  distance mark or Daily result. Daily links, shared invitations and in-page
  suites ignore the flag, and share links never carry it.
- On the long course a slide starts only in the forest and ends in the
  meadows, before the cabins.
- `npm run test:floor -- --descent=long` reports finish times per level on the
  long course. All four levels finish.

## First-run diagnostics and steering — 2026-12-21

- A first desktop run shows the steering, speed and brake keys until the player
  steers once. The device then remembers. Phones already show these as buttons.
- #513 applies a control event stamped ahead of the frame clock when it arrives.
  Safari can stamp events on a clock that drifts ahead while a page stays open,
  which delayed steering by the drift or dropped it. `run_input_skew` reports it.
- #512 added run markers from the first frame to the replay request, and three
  funnels after Start in the [private report](ANALYTICS.md).
- #514 tags the SDK's own page views and sessions with `is_bot` and `app_build`,
  lists the [GA4 custom definitions](ANALYTICS.md#custom-definitions) the reports
  need and adds browser, system and new-or-returning groups.
- A failed startup now reports why: `startup_no_graphics`, `startup_load_failed`
  or `startup_error`. One marker previously covered a browser without WebGL, a
  file that did not load and an error in the game.
- A ranked save that fails while the browser stays online now retries while the
  page stays open: after 15 seconds, one minute, five minutes and fifteen
  minutes. It previously waited for a reconnect, a sign-in or a reload.
- Reload on the "New version available" banner applies the release that is
  waiting when it is pressed. After a second release replaced the first waiting
  one, the button did nothing.

## Skiing, replay and sharing — 2026-12-12

- #487 and #496 moved ranked runs through v5 to v6. Steering follows an arc,
  jumps carry forward momentum, and landing compression eases out over time.
  Earlier scores remain in [separate namespaces](SCORE-SCHEMA-VERSIONING.md).
- #497–#500 added articulated arms, pole plants, facial reactions, ski crossing
  and landing preparation. See the [Expert controls](CONTROLS.md).
- #489 and #495 refined fresh ski grooves, rocks and cliff faces.
- #491 starts new players on Bunny, lets players switch levels directly on
  replay and shows progress and Daily Mountain on the recap.
- #494 added playable invitations, a QR code on the result image and local
  crash clips on supported browsers.
- #493 split browser checks across runners and reuses the tested build for
  offline checks and Pages publication.

## Visible wind during the flyover and descent — 2026-12-12

- Animate the forest, snow and blowing powder from the first flyover frame.
- Let pines bend and rebound with gusts while their roots and ground snow stay fixed.
- Keep a layer of drifting crystals and powder close to the skier on narrow screens.
- Measure crown travel in rendered pixels and check reduced motion. See [Wind](WIND.md).

## Coherent wind, snow and sound — 2026-11-14

- Calibrate wind strength against a fixed 7.2-unit reference and sanitize tuning;
  a tiny steady breeze no longer drives full-strength trees and audio.
- Carry falling snow with gradual air drag and bounded flutter. Project restrained
  crystal streaks into each camera view and keep reduced-motion snowfall vertical.
- Deform tree lighting normals, world positions and shadow geometry together.
  EZ branches, needles and snow shelves share the host tree's bend/load response.
- Align clouds and terrain-hugging tapered powder wisps with the actual wind,
  integrate direction changes continuously and fade powder out in calm air.
- Replace the repetitive high-pitched whistle with broad gust turbulence;
  use apparent airflow for headwind/tailwind rush and camera-relative stereo.
  Six-second seeded noise keeps audio initialization out of gameplay RNG streams.
- Preserve gesture-based audio activation, mute, replay, physics, colliders and
  ranked records. Physical-phone audio acceptance remains in #249. See [WIND.md](WIND.md).

## Leaderboards and saved runs — 2026-11-08

- Rank Bunny, Blue, Black and Expert separately with one shared start/result
  leaderboard, per-level top tens, account/device bests and honest loading states.
- Add explicit sign-in/register-and-save after a finish, retain that run during
  authentication, and distinguish local, queued and confirmed account saves.
- Keep device records separate from account-owned progress; restore account bests
  on sign-in/reconnect, persist retry intent before network work, and reconcile
  interrupted private/public best writes without allowing slower races to win.
- Load one scoring instance at startup and use the live game's run provenance
  in the separately loaded Firebase modules as well as the local fallback.
- Keep simulation time and air points visible in collapsed Stats and include
  level, time, air points and practice context in social text and image shares.
- Align current per-level score floors across client, fallback, rules and analytics;
  retain existing physics, course generation, score version and historical boards.

## Finish and restart recovery — 2026-11-07

- Keep Restart and all four difficulty choices visible while results, sharing,
  account controls and update notices scroll inside the finish dialog.
- Stop the terminal frame before gameplay observers can revive avalanche warnings
  or audio. Optional leaderboard/status failures no longer block the result screen.
- Use the native replay click to unlock mobile audio. After a difficulty rebuild,
  prepare the course and wait for Start run instead of starting a silent descent.
- Report caught animation and result failures through the existing GA4 client-error
  path. Production event data and physical-device audio remain unverified.
- Preserve physics tuning, course layouts, score version and stored mute preferences.

## Ski controls and replay feedback — 2026-11-06

- Reset ski stance, tuck, flip and spin presentation immediately on replay, so a
  previous run's technique cannot leak into the next run or its camera heading.
- Keep cancelled touch gestures neutral after reset, focus loss or tab hiding;
  a fresh touch starts steering again. Remove camera touch listeners on teardown.
- Make slope feedback settle consistently across display refresh rates, classify
  steep first samples correctly, and clear the previous run's slope on replay.
- Preserve physics tuning, control bindings, courses and score version 3. Add
  regressions for input ownership, technique resets and refresh-rate consistency.

## Welcome screen — 2026-11-06

- Add static inline alpine artwork, a small loading indicator with reduced-motion
  support, actual startup status, and a sound preference visible before Play. No video,
  image download, animation library, or extra WebGL scene is needed.
- Paint onboarding before scene setup and prepare the existing forest in the
  background. Early Play waits for the same preparation; gameplay and its clock
  remain stopped. Keep shader compilation on the normal renderer path.
- Keep background startup failures inline and preserve explicit recovery. Respect
  saved mute on early Play, allow unmuting a run that began silent, and stop music
  and procedural effects if loading fails. Explicit sound choices survive storage
  write failure.

## 1.0.1 — 2026-10-22

- Preserve faster personal bests and their world provenance when optional analytics
  or Firestore recovery fails. Local-storage errors no longer prevent an otherwise
  valid result from reaching the signed-in sync path.
- Start the run-clock guard paused when deferred loading finishes in a hidden tab.
  The first visible frame discards the hidden backlog before simulation resumes.
- Update Vite and the js-yaml, brace-expansion, source-map-js and follow-redirects
  tooling dependencies through #448 and #451–#454. These address development/build
  advisories; the audit did not demonstrate a deployed-player P0/P1 vulnerability.
- Keep physics version 3 and existing score namespaces unchanged.

## Earlier continuously deployed updates

### Responsive HUD consistency (#428)

- Controls, Stats and Camera now share one compact header, sans-serif typography,
  centered chevron and 44px disclosure target. Removed the duplicate swipe arrows
  and isolated mode-button styling from the camera disclosure.
- The collapsed Camera chip shows the active mode; the separate action says
  “Next view.” All six modes have readable labels and wrap into a touch-sized grid.
- Natural top HUD stacks separate progress/controls and account/stats. Bottom
  actions respect safe areas; short panels scroll rather than clip content.
- Compact screens open one HUD panel at a time. Browser-toolbar resizes preserve
  explicit expansion, cancelled/vertical gestures do not toggle panels, and repeat
  initialization replaces listeners. Guest disclosure uses the same chevron style.
- The render canvas stays within the viewport after phone rotation, preventing
  a stale landscape width from shrinking the entire portrait HUD.
- CI now covers panel geometry, visible collapsed state, hit targets, scrolling,
  keyboard/touch and rotation on desktop Chromium/WebKit and phone Safari/Chrome
  in both orientations. Real-player before/after screenshots are review artifacts;
  physical-device acceptance and pixel baselines remain separate work.

### Physics v3: a fresh personal-best and leaderboard era
- Terrain contact, gameplay randomness, and avalanche stepping now use consistent
  simulation rules. Earlier times are not comparable, so current personal bests and
  the leaderboard start fresh. Historical records remain stored separately; this
  release does not delete players' previous records.
- The start screen announces the change before a player begins a new run.

### Keyboard and screen-reader controls (#420)
- Stats, controls, camera, account, and share disclosures expose their real expanded
  state. Collapsed camera controls cannot receive keyboard focus; camera glyphs and
  the sound toggle have descriptive names and synchronized state.
- Start, About, feedback, result, and recovery screens manage focus and make covered
  controls inert. About/feedback close with Escape and return focus to their trigger;
  completed runs keep focus in the result until Restart is chosen.
- Results include the existing account/sign-in controls inside the dialog, keeping
  the "Log in" prompt actionable; Restart restores their normal in-game placement.
- Start, checkpoints, avalanche onset, and results announce once at their event
  boundaries. The continuously updated timer is deliberately not a live region.
- Typing or activating a focused UI control no longer also steers, jumps, or changes
  camera. Releasing a held movement key still clears it after focus moves into UI.

### Fix: EZ forest self-upgrades after a slow or failed chunk load (mobile cone-trees regression)
- On a slow first visit (cellular), the ~4 MB EZ archetype chunk routinely outlives the
  6s run-start hold: the run correctly starts on the stylized fallback forest, but the
  session then kept cone trees FOREVER — even though the abandoned chunk load finished
  seconds later. Real-device report: realistic pines "disappeared" on iPhone while the
  desktop path was fine.
- The fallback is now tagged and **recoverable**: `abandonPendingEzBuild` and the
  failed-load path both schedule an upgrade watcher — the moment an archetype (re)load
  succeeds, the tagged stylized stand is swapped in place for the EZ evergreens on the
  SAME placements (collision `treePositions` never change; visuals are hash-driven with
  zero RNG draws; the ground snow collars survive; the load registry re-registers and
  its version bump makes the shed system resync). Failed loads retry with exponential
  backoff (4 attempts), and a failed hashed-chunk fetch nudges the service worker's
  update check (the stale-precached-shell case). Guarded by the same token/epoch
  staleness as the build itself, so re-inits and teardown cancel pending upgrades.
- Headless-tested end-to-end via the injectable importer seam:
  `tests/ez-fallback-upgrade-tests.js` (abandon → fallback → late chunk → EZ swap;
  teardown staleness), plus a puppeteer repro with the chunk request delayed past the
  run-start hold.


### Fix: EZ pines crumpled into scraggle by the widened wind sway (foreground-tree regression)
- The widened sway band (#253 follow-up: `TREE_SWAY_MAX_AMP` 0.35 → 0.9) exposed two
  scale traps in the GPU sway shader that visually destroyed the EZ-Tree evergreens —
  players saw the realistic pines "disappear" from the run corridor, replaced by bent,
  sparse diagonal scraggle:
  - the sway **phase** was derived from each **vertex's world x/z** (period ~2.5u), so
    different parts of ONE tree leaned at different magnitudes/phases (the lean factor
    stays positive — always downwind) with a spread reaching most of the amplitude —
    invisible at 0.35u, a crumple at 0.9u. The phase now comes from the tree's
    **instance origin** (`instanceMatrix[3].xz`): neighbouring trees stay
    desynchronized (the phase's purpose) while every vertex of a tree swings coherently,
    the intra-tree variation left to the height-rooted `swayWeight` (a natural
    base-anchored bend).
  - the needle **flutter** keyed its variation off raw **local-space** vertex positions
    (`position.y*2.0`/`position.x*3.0`), tuned for the small stylized cones; the EZ
    archetype geometries are ~5x their world size in local units, so the flutter flipped
    sign every ~0.3 world units and shredded each needle card into its own phase. On
    height-rooted geometry it now keys off the scale-independent `swayWeight`; the
    classic fallback foliage (no root height ⇒ constant `swayWeight`) keeps the original
    local-space frequencies, which are safe on its ~1-4 local-unit cones and preserve
    its within-cone shimmer.
- Shader-only (visible + shadow-depth materials share the injected chunk; program cache
  key bumped v4 → v5). No placement, RNG, physics, or collision change — `test:verify`
  byte-identical; `tests/trees-tests.js` pins the per-instance phase and the
  swayWeight-keyed flutter (fails against the old shader), and
  `tests/ez-sway-deformation-tests.js` mirrors the formula in JS over the REAL generated
  EZ archetypes to bound max-gust intra-tree deformation (per-card spread 0.13u vs the
  pre-fix 0.46u; equal-height scramble 0.06u vs 0.39u) so this visual regression class
  cannot land silently again.

### Procedural snowman expression rig (face + body personality) — issue #364
- The snowman now **emotes**. A new procedural face rig (`src/snowman/face.ts`) adds a
  coal-bead mouth, twig eyebrows, frosty cheeks, and white eye-highlight dots, and a new
  cosmetic controller (`src/snowman-expression.ts`, a sibling of `snowman-flex.ts`) animates
  them plus the arms, hat, and carrot from the motion the physics kernel already produced.
- **Technique face:** a small state machine maps ski technique to expression — a relaxed
  idle smile, a determined carve squint with brows angled into the turn, a braking "uh-oh"
  on snowplow, a racer squint in a tuck, a bright open smile in the air — with the arms,
  hat, and carrot posing to match (arms up in the air, swept back in a tuck, counter-
  balancing a carve; the hat leans into turns; the carrot gets a tiny wobble) and a
  deterministic blink.
- **Event reactions:** short-lived, priority-resolved reactions layer on top — a big grin +
  hat bounce on a clean landing, a one-eye wince + crooked mouth on a sketchy one, a "woo!"
  on an obstacle clear, a celebration on a freestyle trick, and panic eyes + a frantic brace
  as an avalanche closes in.
- **Invariants:** the whole layer is render-only, physics-neutral, and deterministic — it
  reads the per-frame result and writes only cosmetic child transforms on a part-set disjoint
  from both flex and `pose.ts`, uses no `Math.random`/wall-clock (blink/wobble/windmill run
  off an internal time accumulator; the hat bounce is a dt-integrated spring), and eases
  frame-rate-independently. The no-input coasting baseline stays **byte-identical** (no
  baseline regeneration) and reduced-motion snaps the whole rig rigid. Shipped as a staged
  stack of small PRs (face rig → controller → body acting → event reactions → docs/acceptance).
- **Tests:** `npm run test:face` (rig geometry), `npm run test:expression` (controller +
  reactions), and `tests/snowman-expression-integration-tests.js` (the real model driven
  through Flex + Expression together).
- **Follow-up polish (post-merge review):** two cosmetic fixes to the shipped rig. (1) The
  reshaped mouth beads now **ride the head sphere** — the controller recomputes each bead's
  surface `z` for its new latitude (matching `face.ts`'s `surfaceZ`), so a full "O"/frown no
  longer leaves coal beads floating ~0.15–0.23u proud of the face when viewed side-on; the
  neutral resting pose stays byte-identical. (2) The **tuck hat push-down eases in** with the
  arm sweep-back (scaled by the already-eased `armBack` channel) instead of snapping the full
  `0.12u` + ~7° in a single frame on tuck enter/exit. Guarded by a real-model surface-distance
  assertion in the integration suite and an ease-in unit check in `test:expression`.

### Hide the racing ghost (kept live in the background for trajectory evals)
- The translucent "ghost" of your best run is **no longer drawn**. On the slope it read
  as confusing and it visually blocked/distracted from the descent, so a new
  `GHOST_VISIBLE = false` flag in `course.ts` hides both the on-screen apparition and its
  ahead/behind HUD readout. Flip the flag to `true` to bring it back.
- The rest of the feature stays **fully live in the background**: the run trajectory is
  still recorded, persisted to `localStorage`, loaded, terrain-clamped, and played back
  every frame (just on an invisible mesh), so it remains available for testing / evals of
  snowman trajectories. Personal-best times, splits, medals, and the result screen are
  unchanged.
- User-facing copy that promised a visible ghost (start screen, About panel, meta/OG
  descriptions) was reworded to "your own best time". Purely a visibility/copy change —
  no physics, RNG stream, or persisted-data format touched; the `dom_smoke_test`
  ghost-persistence assertions still pass.

### Cinematic follow cameras: "Cameraman" ski-film chase + aerial "Drone" mode (issue #315)
- **Two cinematic modes join the `V` cycle** after First Person, so the full order is
  **Auto → Follow → Orbit → First Person → Cameraman → Drone → Auto**. Defaults (Auto/Follow)
  are unchanged; the new modes are opt-in via the cycle or the camera tray's `Cam` / `Drone` chips.
  - **Cameraman** — a low, close, side-trailing handheld chase (fellow-skier-with-a-camera
    feel) with a gentle side-to-side weave.
  - **Drone** — a high, far, slowly-circling aerial chase (an orbiting overhead view).
- **Expert/steep + jump emphasis.** Both modes lean into the drama where it matters: a
  motion-gated terrain-steepness term and the `isInAir` jump context add extra pull-back
  **and** overhead lift so the drop below the rider and the landing zone stay in shot on
  steep/expert lines — the same ethos as Auto's situational profile.
- **Deterministic + physics-safe.** The framing math (`cinematicTargets`/`cinematicOffset`)
  mirrors `followOffset` (same `8 + d·sin(pitch)` base height, so the terrain-floor clamp and
  look-ahead are identical), reads only cosmetic slope/air signals (never `pos`/`velocity`),
  and drives its oscillation/circle off the camera's own `frameCount` (no wall-clock) — so the
  fixed-timestep sim and seeded RNG streams stay byte-identical.
- **Manual view controls are inert** in the cinematic modes (they drive their own framing).
  A shared `usesOrbitControls(mode)` helper (true only for auto/follow/orbit) now gates the tray
  orbit/zoom widgets and the Q/E/±/wheel/drag hotkeys, replacing the ad-hoc first-person checks.
- **Tests.** `tests/camera-node-tests.js` gains a pure `cinematicTargets` profile section
  (drone more overhead/farther than cameraman; steep terrain + airtime pull back and lift;
  slope gated on motion; circle/weave advance with the clock) plus `cinematicOffset` /
  `usesOrbitControls` / six-mode-cycle coverage; `tests/lifecycle-tests.js` covers the six mode
  chips + new friendly labels. `npm run test:camera`, `test:lifecycle`, full `npm test`, lint,
  and build are green.

### Fix: tree-base snow collars no longer float as suspended plates
- The per-tree ground "collar" (`addTrees` in `mountains/trees.ts`) rendered as a wide
  (1.0–1.5r), near-flat disc placed right at the surface and tilted only 0.8× the local
  slope. On the falling terrain its downhill rim lifted clear of the snow, so the snow
  read as **circular plates hovering around the bottom of each trunk** rather than snow
  settled at the base.
- The collar is now a smaller, rounder mound (0.55–0.85r) **sunk** so its rim buries
  below the surface — only the crown crests the snow — and tilted the **full** slope so
  the disc plane tracks the terrain. It grounds the trunk without floating on slopes.
- Purely cosmetic and RNG-neutral: still exactly one collar per tree with one
  `Math.random()` draw, so the seeded physics/forward-stress harnesses and the
  ground-collar invariant (`tree-shed-tests`) stay byte-identical. 68/68 Node suites pass.

### Camera viewpoint options: modes, 360° orbit, zoom, and a smart Auto camera
- **Four camera modes replace the two-way toggle.** `V` (and the on-screen button)
  now cycle **Auto → Follow → Orbit → First Person → Auto** instead of flipping
  chase/normal. `Camera.toggleCameraMode()` is kept as a compatibility wrapper that
  advances the cycle, so `controls.ts` (the `V` key), the touch handler, and the
  lifecycle keep working by name.
  - **Auto** (new default) — orbit auto-centers behind the direction of travel and the
    follow distance eases out a touch with speed, so casual players get a good hands-off
    view. **Follow** — classic chase, always behind the player, honoring manual zoom.
    **Orbit** — free 360°: the player's yaw/pitch/zoom are held exactly as set.
    **First Person** — the over-the-head head cam.
- **360° orbit scroller.** A persistent orbit yaw (full 360°, wrapped) plus a clamped
  pitch layer on top of the follow rig. Drive it with `Q`/`E`, a left-mouse drag on the
  slope, or the tray's `0–360°` slider; `C` (or the ⊙ button) recenters behind the
  snowman. All orbit/zoom offsets are neutral at their defaults, so the spawn framing is
  byte-identical to the classic camera.
- **Distance/height zoom** (not FOV — the speed-FOV juice in `effects.ts` is untouched):
  mouse wheel, `+`/`−`, or the tray's zoom buttons multiply the follow distance
  (clamped 0.5×–2.5×). The terrain floor clamp still keeps the camera above ground for
  side/front orbits.
- **On-screen camera tray** (`#cameraControls`): mode chips (active one highlighted),
  the 360° orbit slider with recenter, and a zoom row — so mobile/touch players get the
  full control set without gesture conflicts (one-finger steering is untouched; the
  tray's buttons/slider ride the existing interactive-UI touch escape). First-person
  disables the orbit/zoom widgets since they only affect the third-person rig.
- **Situational Auto framing (P3+).** Auto no longer just eases zoom with speed — each
  frame it builds a target follow profile from cosmetic-only signals and eases a transient
  distance (`autoZoom`) **and** overhead pitch (`autoPitch`) toward it, so the camera
  re-frames the run as it unfolds:
  - **Expert / steep terrain** — the terrain gradient magnitude under the rider pulls the
    camera back and lifts it overhead so the fall line and the drop below stay in shot
    (the emphasis for difficult runs). Gated on actual downhill motion, so a parked/slow
    snowman on the steep spawn keeps the neutral framing.
  - **Jumps** — while airborne the camera pulls back and lifts hard so the landing zone
    stays framed through the whole arc.
  - Plus: a near avalanche widens the shot, tight/twisty carves pull the camera *in* for
    tree-line framing, and tall/portrait screens pull back for vertical context.
  - The situational transients are eased (never snapped), are **never** written into the
    persisted manual `zoom`/`orbitPitch`, and are dropped on any mode-change or restart —
    so Follow/Orbit/First-Person and the next run's spawn framing stay neutral. The game
    loop feeds the jump/avalanche signals through an optional `AutoFrameContext` on
    `cameraManager.update`; slope, turn rate, and screen aspect the camera derives itself.
    The framing math is factored into a pure `autoFrameTargets(...)` profile function.
- Physics is untouched — the camera reads the per-frame result only, never `pos`/
  `velocity` — so the invariant/stress suites are unaffected. Covered by an expanded
  `tests/camera-node-tests.js` (69 asserts, incl. the situational profile + transient-reset
  cases) and `tests/lifecycle-tests.js`; the tray node + its listeners are removed on
  `disposeGame`. Remaining follow-ups tracked in the issue: two-finger/pinch gestures,
  cinematic mode, a saved camera preference, and reduced-motion damping.

### Tree wind sway made visible (#253 sway-visibility follow-up)
- The forest's GPU wind sway (#265) was capped so low (0.35u ≈ a 1.5° treetop swing,
  mostly a fixed downwind tilt) that it was imperceptible at chase-camera distance.
  Retuned in `mountains/trees.ts`: the amplitude band widens to 0.06..0.9 world units
  and the lean is 60% static / 40% oscillating (was 75/25), so a gust now visibly whips
  the trees (~5° treetop swing) and a lull relaxes them. Cosmetic-only (shader vertex
  displacement, no `pos`/collision change) — the physics baseline is untouched.

### Trees flex under snow load, shed it in gusts, and the forest sounds like one (#253 Phase B)
- **Per-tree snow load.** Every placed tree now carries a live load (0..1) riding the
  instanced forest as two per-instance attributes: `aSnowLoad` (laden foliage sways
  damped and bows downward — shadows bow in lockstep) and `aSnowRatio` (snow caps and
  shelves scale with what the tree is still holding). Base loads reuse existing
  randomness only (the stylized path's pre-existing per-tree `snowLoad` draw; the EZ
  path's placement hash), so the seeded placement stream and the physics baseline are
  untouched. Ground collars never droop, shrink, or shed.
- **Gust shedding (`src/tree-shed.ts`).** When a gust front arrives (rising edge on
  the shared deterministic `Wind` field), the most laden trees near the player dump
  their snow — powder puffs burst off the crown, the shelves visibly shrink, the
  branches spring back — then re-laden slowly under the falling snow. Cosmetic-only,
  no global `Math.random` draws, reduced-motion inert, reset per run.
- **Forest audio (`src/sfx.ts`).** A needle-rustle noise bed gated on wind strength ×
  forest proximity around the player (an open bowl or a dead calm stays exactly
  silent), and a distance-scaled soft "whump" one-shot when a nearby tree sheds.
- Covered by `tests/tree-shed-tests.js` (`npm run test:tree-shed`) + new sfx gain-map
  asserts; the invariant, stress (seeded stream), browser, and e2e suites all pass
  unchanged.

### Style/combo chain + physical-spin seam (jump-system completion JP-7, #286)
- **Consecutive rewarded air events now compound.** CLEAN landings, scored
  obstacle clears, and avalanche dodges build a multiplier — ×1.25 per step,
  capped ×3 — applied to every point banked into the air score; an OK landing
  holds the chain, a SKETCHY or wipeout landing breaks it, and a new run resets
  it. Loop-side only (no kernel state, the #245 discipline): the pure decision
  core lives in `src/game/combo.ts` (THREE/DOM-free, pinned headlessly), the
  loop's `bankAirScore` callback multiplies at the current step, and the chain
  advances after each substep's banking — so an event's points ride the chain
  built *before* it (100 → 125 → 156 for three straight CLEANs).
- The air toast carries the live chain (`✈ AIR 1.2s · 360 · CLEAN ×1.56`) and
  the result screen's air score reflects the multiplied total.
- **Physical spins (#244) — seam reserved, not implemented:** combo.ts's event
  stream is where a switch-landing event slots in once heading becomes real
  kernel state; documented in `PHYSICS.md` §4.1. This closes the jump-system
  completion stack (JP-1…JP-7).

### Designed air — Expert kickers + lip-consistent launch (jump-system completion JP-6, #286)
- **◆◆ Expert ships three sculpted kickers on its course line**
  (`DifficultyConfig.features`): smootherstep ramps rising 2.2 u over an 8 u
  approach to a lip that drops off (the tabletop face the auto-jump launches from),
  centered at `laneX(z)` and spanning the corridor channel floor. The ramp term
  lives in the **one canonical height source** (`mountains/terrain.ts`
  `kickerRampHeight` / `setTerrainKickers`) consumed by both the mesh and the
  physics sampler — the §2.2 two-formula contract — with the corridor's guardrail
  pattern: tiers without `features` build byte-identical terrain.
- **Lip-consistent launch** (`ski.lipLaunch`, Expert-only per adopted decision
  §10.4): the terrain auto-jump's takeoff velocity now derives from the lip
  geometry actually ridden off — `v_y = clamp(speed·Δslope, 4, 16)` where `Δslope`
  is the terrain convexity along travel — so bigger ramps at speed give
  proportionally bigger arcs. Every other tier keeps the frozen `6 + 0.3·speed`
  constant, pinned by a new GATING harness check (legacy bytes off-flag; the exact
  exported formula on-flag with cap + speed-scaling asserted; off-lip descents
  byte-identical either way).
- **Winnability holds with the designed air**: the follow-the-line gate now runs
  Expert — the line rider goes straight off all three kickers with lipLaunch arcs
  and still finishes, stays in the corridor, and out-skis the slide, every seed
  (10/10). New `tests/kicker-tests.js` pins the ramp profile, lateral taper, drop,
  line centering, cache reset, and the two-formula contract.

### Jump visual correctness — COM flip pivot + air polish (jump-system completion JP-5, #286)
- **Flips now rotate about the body's center of mass, not the feet.** The snowman
  group's origin sits at the ski base, so the freestyle somersault used to orbit
  the feet. `model.ts` interposes a `flipPivot` child group at the mass-weighted
  center (y ≈ 3.1; every part re-based so world layout is identical at rest) and
  `pose.ts` applies `trickFlip` there — the root keeps position/yaw/terrain tilt,
  so the follow camera stays steady through a flip. Pose-only, pinned by a
  trajectory-identity test (flip flight with vs without the pivot: max-abs diff 0);
  debris/flex/registry layers are unaffected (world-space APIs, bases recorded
  post-restructure).
- **Air-phase polish, all provenance-gated / additive:** a deliberate takeoff dips
  the flex settle spring (1–2 frame anticipation crouch whose overshoot reads as
  stretch toward apex); the landing SFX is grade-keyed (CLEAN = crisp stomp ping,
  SKETCHY = skidding wash; auto-jumps keep the plain thump); touchdown kicks a
  one-shot radial snow burst scaled by grade (CLEAN a crisp puff, SKETCHY a wide
  wash; a wipeout leaves it to the #171 debris). Ski spray was already suppressed
  while airborne. Deferred from the plan's §6.2: the arm-reach grab pose (the flex
  layer owns the arm transforms) and the player contact-shadow fade (the player
  uses the real shadow map, which already fades with height).

### Impact-consistent landing grading + Expert wipeouts (jump-system completion JP-4, #286)
- **A manual jump's landing grade now reads the impact into the surface**, not just
  aim (`MEANINGFUL_JUMPS.md` §8.3): `vImpact = |v³·n|` at the landing point. CLEAN
  additionally requires a soft touchdown (`< 24 m/s`); past `30 m/s` the landing is
  forced SKETCHY with a deeper (×1.5) scrub and heavier shake — landing on a
  downslope transition is soft, flatting out from big air is harsh, even aligned.
  Thresholds calibrated to measured touchdown impacts (plain jumps land at ≈15–28),
  so ordinary stomps keep the #186 boost. Provenance-gated as ever: auto-jump /
  hop / coasting landings and the frozen no-input baseline are byte-identical.
- **Wipeouts on ◆◆ Expert** (`ski.wipeouts`, new tuning flag — false everywhere
  else, pinned unreachable by a harness gate): slamming past `34 m/s` or landing
  more than 120° into a somersault CRASHES — zero air score, run over via the
  crash path with the #171 shatter. Freestyle risk now has real consequences.
- New GATING harness checks: **landing monotonicity** (equal touchdown velocity —
  a downslope landing never grades worse than flat) and the **wipeout gate**;
  freestyle suite gains the wipeout residual/impact tables. Docs: new
  `PHYSICS.md` §4.2 + §10 constants.

### Avalanche-dodge window (jump-system completion JP-3, #286 — the #47 headline)
- **Jumping the slide front now saves you.** At the loop's burial-check site (never
  in the physics kernel, per #245), a frame where a boulder overlaps the player
  resolves through the pure `resolveBurialOutcome` (`avalanche.ts`): airborne on a
  *deliberate* jump (`playerJump` provenance) ⇒ immune for the air phase; the first
  dodging frame of a slide banks `DODGE_SCORE = 250` into the air score, toasts
  `🏔 DODGED THE AVALANCHE!`, and kicks a one-shot ×1.10 forward escape impulse
  (adopted plan decision: immunity + impulse) so a stomped landing can outrun the
  front. Anything else — grounded, or auto-jump/hop air — is buried exactly as
  before.
- **Exploit-guarded:** provenance-gated (auto-jump air never dodges), once per
  slide (`dodgeAwarded` on GameState, re-armed when the slide resets or a run
  restarts), and inert without airborne overlap (holding Jump near the slide does
  nothing). The decision core is pinned headlessly in `tests/avalanche-tests.js`;
  `MEANINGFUL_JUMPS.md` Phase 2 is now shipped.

### Scored obstacle clears (jump-system completion JP-2, #286 / #245)
- **Sailing a deliberate jump over a tree or rock the run would otherwise have hit
  now scores.** The collision layer's existing airborne suppression branches are
  surfaced as `ObstacleClear` observations (`collision.ts`), and `updateSnowman`
  applies the policy: **provenance-gated** on `playerJump` (auto-jump / hop air
  banks nothing and its bytes are unchanged), **deduped** per obstacle per air
  phase (one pass = one clear, however many overlap frames), **capped** at
  `CLEAR_MAX_PER_AIR = 3`, banking `CLEAR_SCORE = 75` each through the same
  `bankAirScore` path as the landing score — invoked before the finish check so a
  clear on the finish frame still counts. A gold `✦ CLEARED!` toast cues it
  (`CourseModule.flashClear`; a same-frame landing toast wins the shared element).
- **Pinned by a new GATING harness check**: exactly one scored clear per obstacle,
  zero on an auto-jump's identical flight (trajectory byte-identical), cap honoured
  over a dense row. Constants mirrored in `PHYSICS.md` §4/§10.

### Per-tier jump availability — no jumps on ● Bunny (jump-system completion JP-1, #286)
- **The jump verb is now per-tier.** `SnowmanPhysicsTuning` gains two boolean gates,
  `manualJump` (Space/touch straight jump **and** hop turn) and `autoJump`
  (terrain-lip auto-pop). Blue/Black/Expert keep both `true` — byte-identical to
  today, the defaults baked into `BLUE_PHYSICS_TUNING` so the frozen no-input
  baseline and every existing caller are unchanged. **Bunny sets both `false`**:
  Space does nothing, lips never loft, and the grounded `pos.y = terrain` keeps the
  snowman glued over lips — a calm, grounded learning run (carve + wedge only).
- **The UI stops advertising a dead verb.** `Controls.setJumpEnabled(...)` (called
  at run start from the tier's `ski.manualJump`) excludes the center touch region
  from hit-testing and hides the jump indicator; the start screen's controls-guide
  jump/hop rows and the touch-note's "center to jump" clause hide when a no-jump
  tier is selected; the Bunny picker blurb says so ("No jumps, just carving.").
- **Pinned by new gates:** the invariant harness's Bunny-suppression check (held
  Jump ≡ no-input byte-identical; a lip that auto-jumps on Blue stays grounded on
  Bunny), plus difficulty/controls suite coverage. The unsupported
  `manualJump:false + autoJump:true` combination is documented (PHYSICS.md §4) and
  asserted never to ship.

### EZ-Tree evergreen forest (#282, PRs #283/#284 + default flip)
- **The forest's tree geometry is now generated with [EZ-Tree](https://github.com/dgreenheck/ez-tree)**
  (`@dgreenheck/ez-tree`, MIT): `src/mountains/ez-forest.ts` builds three pine
  species at two detail levels each (seeded, deterministic, ~1-3k triangles per
  build) and `trees.ts` renders them through the SAME instanced pipeline as the
  stylized cones — InstancedMesh per archetype part, per-instance bark/needle
  palette tints, procedural canvas bark maps, shared-`Wind` vertex sway with
  per-archetype base rooting (`TREE_SWAY_ROOT_HEIGHT`) and matching alpha-tested
  shadow-depth materials, instanced crown snow caps + settled needle shelves, and
  ground collars. Tree snow sways on its host tree's height-rooted weight (a
  per-instance `aSwayWeight` attribute on an owned geometry clone — the 'anchored'
  profile), so a low shelf stays as still as the needles under it. Collision
  (`treePositions`) is untouched.
- **Static far LOD:** trees beyond 32u lateral of the run centerline use a ~40%-cost
  far build (same seed ⇒ same silhouette). Perf, measured on the seeded Chromium
  layout: draw calls 233 (parity with the stylized 227), triangles ~463k (~2× the
  stylized forest; whole-forest InstancedMeshes never frustum-cull), pinned by a
  dedicated `?eztrees=1` budget test in `tests/e2e/perf-budget.spec.ts`.
- **Default ON for players; stylized under automation/headless.** Mirroring the
  debris/intro/sfx gating: `window.isTestMode` / `navigator.webdriver` / no-DOM runs
  keep the stylized forest (and its exact seeded `Math.random` stream) unless a test
  opts in via `?eztrees=1` or `Trees.setEzForestEnabled(true)`. Players can opt back
  with `?classictrees`. Precedence lives in the pure `resolveEzForestEnabled`
  (tested headless in `tests/ez-forest-tests.js`).
- **Loading:** the published package eagerly embeds/loads its textures at import
  (~4 MB), so it is a lazy dynamic import — code-split by Vite, fetched only when
  the flag resolves on; headless Node gets a scoped `document` shim around the
  import. Archetype generation swaps `Math.random` to a private xorshift for the
  THREE uuid draws, so seeded harness streams never shift.

### Freestyle jumps on a new ◆◆ Expert tier (#32 first pass)
- **A fourth difficulty tier, after Hard.** `difficulty.ts` gains **◆◆ Expert** —
  Black's exact handling numbers, winding corridor, and heavy slide (its own seed, so
  it is its own fixed course), unranked practice like Bunny/Black until its floor is
  measured. The picker, HUD badge (amber ◆◆), per-tier ghost/best-time storage
  (`snowgliderBestTime_expert`, `leaderboard_expert`, `bestTimeExpert`), and the
  read-only Firestore rules all extend the existing per-tier pattern.
- **Freestyle tricks, re-using the existing controls in the air (#32).** On Expert
  only, a *manual* jump's air phase accepts trick input: **Left/Right spin** (360°/s
  yaw), **Up/Down front/backflip** (300°/s), and a **re-pressed Jump holds a grab**
  (the held takeoff press never grabs). Completed tricks are named in the landing
  toast (`✈ AIR 1.2s · 360 + GRAB · CLEAN`) and their points (40 per 180° spin, 120
  per flip, 60/s grab) ride the existing air-score channel to the result screen.
  **Landing mid-rotation is the risk:** an under-rotated spin/flip forces a SKETCHY
  landing (today's scrub) no matter how well the skis are aimed, and pays half score.
- **Kernel-safe by construction.** Trick accumulation is double-gated on the new
  `ski.freestyleTricks` tuning flag (Expert only) AND `playerJump` provenance, and the
  rotation is purely cosmetic (`pose.ts` — spin drives the heading, flips ride on the
  clamped tilt, a grab tucks the crouch): pos/velocity are never touched in the air,
  so every other tier and the no-input coasting baseline stay **byte-identical**
  (`test:verify` unchanged, no baseline regeneration). The follow camera is handed
  the trick-free heading while a spin rides on the snowman's yaw (main-loop
  `updateCamera`), so it stays behind the line of travel instead of orbiting with
  the trick (codex review). New `tests/freestyle-tests.js` pins the grading table
  (`gradeFreestyleTrick`) and the double gate end-to-end; PHYSICS.md gains §4.1.

### Wind — a resonant gust "howl" whistles on the wind (#253, Phase A)
- **You can now hear the wind howl, not just whoosh.** The procedural `sfx.ts` engine gains
  a second, distinct wind layer: alongside the broadband ambient bed, a narrow high-Q
  bandpass "howl" — the tonal, whistling resonance of a strong wind. It stays silent on a
  calm slope and emerges only when the shared `Wind` field blows hard, swelling with each
  gust; its pitch sweeps up on a gust and falls back in the lull so it wavers like real
  wind rather than droning. Two pure functions drive it: `howlGainForWind(strength)` (from
  `Wind.strength()`, with a knee below which a light breeze does not whistle) and
  `howlFreqForGust(gust)` (the pitch sweep from `Wind.gust()`). The main loop drives a new
  `Sfx.updateWindHowl(Wind.strength(), Wind.gust())` right after `Wind.update()`, so the
  howl agrees with the same field that drifts the snow, streams the scarf, and sways the
  trees.
- **Silent when there is no wind — so an unwindy run is unchanged.** Keyed on `strength`
  (which collapses to 0 in a dead-calm profile) and gated below `HOWL_KNEE`, so
  `howlGainForWind` is *exactly* 0 with no wind: no new sound on a calm slope, and the
  whistle is a separate bed from the speed-scaled bed so the two wind layers are
  independent.
- **Cosmetic / invariant-safe.** The howl touches no `pos`/`velocity` and is a no-op under
  automation (`window.isTestMode` / webdriver unless a test opts in), so the physics
  invariant stays **byte-identical** (`test:verify` unchanged) — **no baseline
  regeneration**. New `sfx-tests.js` howl checks (`npm run test:sfx`); PHYSICS.md §11
  consumers updated.

### Wind — the ambient audio bed breathes with the wind field (#253, Phase A)
- **The wind you hear now tracks the wind you see.** The procedural ambient bed in
  `sfx.ts` was purely *speed*-scaled — it only rose as the snowman sped up. It now also
  reads the shared `Wind` field, so a gusty slope hisses even at a standstill and the bed
  swells and eases as gusts roll through, in lockstep with the same field that drifts the
  snow, streams the scarf, and sways the trees. A new pure `windGainForField(speed,
  windStrength)` layers `Wind.strength() × WIND_FIELD_GAIN` (0.16 at full strength) on top
  of the existing motion whoosh, and a stronger wind also brightens the bed's lowpass
  (a faint rising whistle). The main loop passes `Wind.strength()` into `Sfx.updateSkiing`
  — the same cached pre-`Wind.update()` sample the scarf reads, so audio and the visible
  wind agree on the same gust.
- **Keyed on `strength`, not the raw gust — so a dead-calm field is silent.** In a truly
  calm profile (`Wind.configure({ baseStrength: 0, gustRange: 0 })`) the gust factor keeps
  oscillating but `Wind.strength()` collapses to 0, so `windGainForField` reduces *exactly*
  to the old `windGainForSpeed(speed)`: an unwindy run sounds identical to pre-#253.
- **Cosmetic / invariant-safe.** SFX touches no `pos`/`velocity` and is a no-op under
  automation (`window.isTestMode` / webdriver, unless a test opts in), so the physics
  invariant stays **byte-identical** (`test:verify` unchanged) — **no baseline
  regeneration**. The new field param defaults to 0, so every existing `updateSkiing`
  caller and the `?test=` suites keep the pre-#253 path. New `sfx-tests.js` field-gain
  checks (`npm run test:sfx`); docs: PHYSICS.md §11 consumers, ARCHITECTURE.md §3.

### Fix: tag bot traffic + de-duplicate the finish analytics event
- **Why.** The analytics reporter's anomaly detector traced a June-2026 GA4 event spike to
  automated/bot traffic (bursts of `game_reset` / `game_over` / `session_health` with no
  matching rise in `game_start`) rather than real players, and found that every finish was
  double-counted by firing **both** `complete_run` (scores.ts) and `complete_game`
  (result-overlay.ts).
- **`src/analytics-env.ts` (new).** `isAutomatedClient()` (reads `navigator.webdriver`) and
  `withTrafficTag(params)` add a stable `is_bot` param to every analytics event so
  automated traffic can be excluded in GA4 (register `is_bot` as a custom dimension, filter
  `is_bot = true`) without dropping the data. Wired into the `window.firebaseModules.logEvent`
  wrapper (`auth.ts`, covers game_start/game_over/game_reset/share_result/feedback_submitted/
  diagnostics) and the direct `logEvent` calls (`complete_run`, `new_high_score`, `login`).
- **De-dup.** Replaced the redundant `complete_game` emit in `result-overlay.ts` with the
  canonical `complete_run`. A ranked finish emits it once from `AuthModule.recordScore` (the
  scoring source of truth); the overlay emits it only for finishes `recordScore` skips —
  unranked tiers or a missing leaderboard API — so those runs stay in analytics without
  double-counting the ranked ones.
- **Tests.** New `tests/analytics-env-tests.js` (10 assertions) for the tag helper;
  `result-overlay-tests.js` updated to assert the overlay no longer double-logs a finish.

### Feature: in-game feedback / feature-request form (#258)
- **Gap.** A player who hit a bug or had an idea had no in-game path to report it — they
  had to leave the game and find the repo. Two backends we already run (GitHub for
  tracking, Firebase Analytics for engagement) were unused for feedback.
- **`src/ui/feedback.ts` (new).** A "💬 Feedback" button on the start screen opens a small
  modal (category: feature / bug / general, a message, and an opt-in "include diagnostics"
  checkbox). **Submit opens a GitHub _prefilled_ new-issue URL** (`/issues/new?title=…&body=…`)
  in a new tab — keyless by design: a static GitHub-Pages client must never hold a write
  token, so the player previews and submits the issue under their **own** GitHub account.
  No server, no Cloud Function. (No `labels=` param — GitHub 404s that form for users
  without label permission, i.e. ordinary players; labels come from the title prefix and
  the `.github/ISSUE_TEMPLATE/*` templates instead.)
- **Analytics.** Fires a `feedback_submitted` event (category dimension only — no message
  text/PII) through the existing `window.firebaseModules.logEvent` seam (`auth.ts`), the
  same path `share_result` / `complete_run` use; no-ops when Analytics is absent.
- Opt-in diagnostics pull build id, URL, viewport, user-agent, and `window.__snowgliderDiag.dump()`
  into the issue body. Every `window`/`navigator`/`__snowgliderDiag` read is guarded so the
  module is inert under SSR/Node/tests. Pure helpers are headless-tested
  (`tests/feedback-tests.js`, `npm run test:feedback`). Structured issue templates added
  under `.github/ISSUE_TEMPLATE/`.

### Feature: obstacle contact shadows (#17)
- **Readability gap.** Trees and rocks sat on the bright snow with no grounding cue, so a
  tree could read as floating / pasted-on. The slope/cavity shading darkens the terrain
  itself, but nothing darkened the snow where an obstacle meets it.
- **Contact-AO decals (`src/mountains/contact-shadows.ts`, new).** A soft baked AO blob is
  placed under each tree and large rock as a **single `InstancedMesh`** (one shared quad +
  one shared radial-alpha texture → one extra draw call, one geometry, one texture — the
  same perf discipline as the instanced forest; stays inside the `perf-budget.spec.ts`
  ceilings). The blobs never cast/receive shadows, so they add no shadow-pass cost.
- Reuses the tree/rock positions the placement code already produces (no duplicated
  placement logic); only reads the terrain height to sit each blob on the surface — never
  touches the height field or any physics path. Headless-safe (radial texture is
  `document`-guarded). Covered by `tests/contact-shadows-tests.js`
  (`npm run test:contact-shadows`). See [`SNOW_RENDERING.md`](SNOW_RENDERING.md).

### Feature: cavity / ambient-occlusion snow shading + single-sourced slope tiers (#17)
- **Readability gap.** The shipped per-vertex slope tint (`applySnowVertexColors`) keyed
  off slope *magnitude* only, so it darkened steep faces but left concave hollows — the
  rolls and gullies between moguls — as flat white, exactly where real snow self-shadows
  (the "occluded concavity" the rendering doc's core principle calls for).
- **Cavity/AO term.** `applySnowVertexColors` now also bakes an ambient-occlusion term
  when handed the terrain grid: each vertex is compared to its 4 grid-neighbours' mean
  height; vertices below the local mean (concave) take a subtle darken + cool blue-shift,
  a little stronger on steeper ground. Convex peaks stay bright. Build-time, deterministic,
  zero per-frame cost; reads vertex heights but never writes them, so the physics height
  field / authoritative geometry are untouched.
- **Single-sourced slope thresholds.** The HUD's `SLOPE_MODERATE` / `SLOPE_STEEP` tier
  edges moved into a shared `src/slope-tiers.ts`, consumed by both the HUD (no behaviour
  change) and the new cavity term's steep-slope gating, so the on-snow shading and the
  on-screen difficulty mark can't drift apart.
- Covered by `tests/snow-surface-tests.js` (`npm run test:snow-surface`); terrain /
  regression / physics-invariant suites unchanged (no height-field touch). See
  [`SNOW_RENDERING.md`](SNOW_RENDERING.md). The obstacle-silhouette half of the original
  readability proposal is deferred to its own perf-aware PR (per-object contact decals
  interact with the instanced-forest draw-call budget).

### Feature: player-following sun shadow + frustum fix (#18)
- **Latent bug.** Everything in the scene set `castShadow` and the terrain set
  `receiveShadow`, but nothing configured the directional (sun) light's shadow
  **camera** — it used three.js's default ±5-unit orthographic box centred on the
  world origin. The snowman spawns at `z = -15` (already outside the box) and skis far
  downhill, so it cast **no contact shadow for essentially the entire run**, while the
  2048² shadow map was spent on a patch of slope nobody skis through.
- **Fix (`src/game/sun-shadow.ts`).** `configureSunShadow()` widens the frustum to ±60
  around the player, brackets near/far to the sun distance, enables `PCFSoftShadowMap`,
  and biases away acne/peter-panning. `aimSunLight()` re-aims the light **and its
  target** at the interpolated render position each frame (before `renderer.render`), so
  the frustum follows the snowman while the sun *direction* (and thus the shadow
  direction) is preserved. The direction is read from the sun cycle via new
  `Sky.getSunDirection()` / `Sky.getSunDistance()` getters rather than from the now-
  offset light position.
- **Pure rendering change:** no `pos`/`velocity` or physics-height-field touch, so the
  no-input invariant is byte-identical; no new per-frame shadow cost (the sun cycle
  already re-rendered the shadow map every frame). Covered by `tests/sun-shadow-tests.js`
  (`npm run test:sun-shadow`). See [`SNOW_RENDERING.md`](SNOW_RENDERING.md).

### Difficulty tiers (D3.2d): per-tier avalanche + the follow-the-line winnability gate (Black)
- **The avalanche is now per-tier.** A new `avalanche` block on each `DifficultyConfig`
  (`difficulty.ts`) drives the slide: **Blue** carries today's exact numbers verbatim
  (`BLUE_AVALANCHE` — 80 u trigger, 120 boulders, `-(7 + rand*3)` m/s), so the default
  tier is byte-identical; **Bunny** turns it OFF (`enabled: false` — the easy tier is a
  calm learning run); **Black** fires **earlier** (60 u trigger ⇒ more slides over the run),
  **faster** (`-(9 + rand*3)` m/s against its faster physics), and **heavier** (150 boulders
  ⇒ a broader wall). The walls of the D3.2b corridor funnel these boulders down the channel
  onto the fast line, so the safe way down is *the line*.
- **`avalanche.ts` parameterised.** `AvalancheSystem` gains `enabled` / `triggerDistance` /
  `slideSpeedBase` / `slideSpeedJitter` (constructor `AvalancheParams`), all defaulting to
  today's Blue slide so an omitted-params `new AvalancheSystem(scene, count)` is unchanged.
  `trigger()` draws the boulder speed from `slideSpeedBase`/`Jitter` in **one** `Math.random()`
  call (same stream position ⇒ Blue byte-identical). `scene-setup.ts` builds the system from
  the active tier's block; `main-loop.ts` gates the trigger on `avalanche.enabled` and reads
  `avalanche.triggerDistance`. `AVALANCHE_TRIGGER_DISTANCE`/`AVALANCHE_BOULDER_COUNT` are now
  re-exported from `BLUE_AVALANCHE` (one source of truth).
- **The winnability harness is the ranked-flip gate.** `tests/verification/winnability_harness.js`
  gains a **follow-the-line carve controller** (`runLineDescent`) that skis each tier's real
  `laneX(z)` on its real corridor at its real physics, against its own avalanche, steering to
  the line with a downhill lookahead. New gates: **G5** — every tier's line reaches the finish
  with no burial and without climbing out of the corridor, *every seed* (this is the quantitative
  proof Black's provisional avalanche + corridor numbers are actually makeable at Black's speed);
  **G6** — a too-slow line riding perfectly ON the Black corridor is buried every seed (the
  two-sided companion, so the Black slide can't be silently neutered and still pass). Measured
  margin: Black escapes with a closest-boulder of ~7 u (comparable to Blue's), top speed ~13.5 m/s.
- **Guardrails.** `test:verify` IDENTICAL + smoke 53/0; `test:winnable` G2–G6 all green;
  `test:avalanche` 12/0; `test:difficulty` extended to 37/0 (avalanche-block checks: Blue verbatim,
  Bunny off, Black earlier+faster+heavier); the stack below (`course-line`/`terrain-corridor`/
  `corridor-obstacles`) unchanged; lint 0 errors; typecheck clean; full `npm test` exit 0; vite
  build ok. Bunny/Blue stay byte-identical (Bunny's slide never arms; Blue's numbers are verbatim).
  Like the rest of the scene, the avalanche is built once from the run's `builtDifficulty`; a run
  that locks a different tier reloads to rebuild it (D3.2b's `maybeReloadForRunTier`).

### Difficulty tiers (D3.2c): gates + obstacles on the line (Black)
- **The checkpoint + finish gates now sit ON the run's centerline.** `course.ts`
  `makeGate` takes a `laneOffset` (the whole gate — poles, banner, label, terrain
  sampling — shifts onto the line), and `buildGates` passes `activeLaneX(z)` per gate, so
  Black's gates alternate left/right with the winding corridor (a turn rhythm). Straight
  tiers pass 0 ⇒ gates at x=0, byte-identical.
- **One shared centerline registry.** `course-line.ts` gains
  `setActiveCourseLine`/`getActiveCourseLine`/`activeLaneX(z)` (the SAME `CourseLine`
  instance the terrain corridor uses). `scene-setup.ts` registers it once per scene, so
  the gates, the obstacle field, and (later) the winnability harness all read one line —
  the path math is never duplicated. `activeLaneX` returns an exact 0 for straight tiers.
- **The obstacle field follows the corridor.** `mountains/trees.ts` and
  `mountains/rocks.ts` measure lateral distance from the centerline (`Math.abs(x - lane)`
  instead of `Math.abs(x)`) for the clear lane, the density zones, and the collidable-rock
  clearance, so for Black the clear corridor + the dense flanks track the winding line
  (running straight when it turns puts you in the trees/rocks). `rocks.ts` also adds a
  deterministic **rock-gate pinch** pass: collidable rocks framing the corridor at
  intervals, placed just OUTSIDE the cleared corridor so the on-line path stays open
  (winnable) while drifting wide clips a gate. Because `lane === 0` and the pinch pass is
  skipped entirely when no corridor line is active, Bunny/Blue consume the identical
  `Math.random()` sequence and their gate/obstacle layout is byte-identical.
- **Tree placement clears the line PERPENDICULARLY.** Both tree loops (the grid jitter and the
  60 "former ski path" trees) could seat a Black tree inside the on-line route: the grid loop
  applies a ±2.5 jitter AFTER its clear-lane check, and the inner "ski path" band sits only 3u to
  the side. Measured horizontally that looked clear, but on a steep turn the line runs diagonally
  (min `|tangent.z|` ≈ 0.50 at z≈-90), so a tree 3u to the side is only ~1.5u *perpendicular* to
  the path — well inside the 2.5u collision radius, making the "clear" lane randomly crashable. A
  new pure `treeInCorridorLane(x, z)` drops any tree whose PERPENDICULAR distance to the line
  (`|x-lane| · |tangent.z|`) is under the 3u clearance; all three placement paths consult it — the
  grid jitter, the 60 "former ski path" trees, and the grid's clustered-tree branch (whose old
  horizontal `>= 3` gate is kept alongside it purely to preserve the straight-tier center strip
  byte-for-byte). It returns `false` whenever no line is active, so straight tiers cull nothing and
  stay byte-identical.
- **Guardrails.** `test:verify` IDENTICAL; `test:trees`/`test:terrain`/`test:tree-collision`/
  `test:regression` unchanged; new `tests/corridor-obstacles-tests.js`
  (`npm run test:corridor-obstacles`: clearance follows the line, on-line corridor always
  passable, the jitter re-check culls a column that jitters into the lane, pinch offset clears
  the corridor) + extended `course-line-tests.js` (active-line registry + gate-on-line
  alternation). Like D3.2b, the scene is fixed at build; a run that locks a different tier reloads
  to rebuild it (D3.2b's `maybeReloadForRunTier`). Per-tier avalanche + a follow-the-line
  winnability harness (which validates the line is makeable at speed) land in D3.2d.

### Difficulty tiers (D3.2b): winding terrain corridor (Black)
- **Black's terrain now banks into a winding skiable channel** that follows the descent
  centerline (D3.2a's `course-line.ts`). `mountains/terrain.ts` gains a corridor seam:
  `setTerrainCorridor(corridor | null)` plus one shared `corridorWallHeight(x, z)` that
  both `getTerrainHeight` and the mesh builder (`terrain-mesh.ts`) add as their last term,
  so the two-formula contract holds in lockstep. The channel FLOOR (within
  `channelHalfWidth` of the line) is a flat **0** wall term — height AND gradient are
  exactly today's, so the on-line skiing feel is unchanged and the line stays skiable;
  off the line the flanks ramp up to a wall, so running straight when the line turns
  climbs a steepening slope (and the walls funnel avalanche boulders down the channel).
- **`DifficultyConfig` gains an optional `terrain` block** (Black:
  `{channelHalfWidth, wallRamp, wallHeight}`). `scene-setup.ts` resolves the run's
  corridor from the chosen tier and calls `setTerrainCorridor` **before** building the
  mesh, so the mesh vertices and `getTerrainHeight` bake in the same walls. The corridor
  also resets the `heightMap` cache (its key has no tier dimension, so a stale entry from
  another corridor would otherwise be served as the wrong height).
- **Bunny/Blue byte-identical.** They carry no `terrain` block ⇒ a `null` corridor ⇒ the
  wall add is skipped entirely (`hasActiveCorridor()` gate) and terrain is today's exact
  mesh + `getTerrainHeight`. The no-input invariant harness uses its own constant-slope
  terrain, so no baseline regen. Covered by the new `tests/terrain-corridor-tests.js`
  (`npm run test:terrain-corridor`: on-line wall 0, off-line bounded ramp, two-formula
  delta == wall, steeper-off-line gradient, cache reset) + extended `difficulty-tests.js`.
- **Locked-tier reload guard.** `setupScene()` builds terrain once from the stored tier
  (`state.builtDifficulty`) and never rebuilds on restart, so a run that locks a *different*
  tier (the start-screen picker, or the finish "Play again on" picker) would ski a mismatched
  mountain. Instead of an in-place rebuild (a large, leak-prone teardown) the coordinator
  persists the tier and reloads on that mismatch (`maybeReloadForRunTier`) so `setupScene()`
  re-runs and reshapes the scene for it. The reload lands back on the start screen with the tier
  re-selected, so the player presses Start once more — keeping the run start a trusted user
  gesture (the audio/SFX unlock needs one; an auto-resumed run wouldn't have it). Skipped under
  test/automation (the suites stay on one reload-free path) and when the tier can't be persisted
  (private mode). Pure decision core `runTierNeedsRebuild` is unit-tested. Gates + obstacles on
  the line and a follow-the-line winnability harness land in D3.2c/d.

### Difficulty tiers (D3.2a): per-tier course-line spine (no felt change)
- **The descent has a single seeded centerline.** New `src/course-line.ts` exposes
  `createCourseLine(cfg)` → `laneX(z)` / `tangent(z)` / `heading(z)`: plain-number
  Catmull-Rom over seed-jittered, `±amplitude`-bounded control points, pinned to x=0 at
  the start + finish gates. It is THREE-free and DOM-free (like `intro.ts`), so it is
  headless-unit-testable and importable by the terrain kernel. This is the one source of
  truth the later D3.2 sub-PRs all read — terrain corridor, checkpoint gates, the obstacle
  field, and the winnability harness — so the path math is never duplicated.
- **`DifficultyConfig` gains a `line` block, and the per-tier `seed` is now used.**
  Bunny + Blue are `STRAIGHT_LINE` (`curviness 0` ⇒ `laneX ≡ 0`); Black winds (a ±18 u,
  ~5-turn serpentine fixed by `seed: 1003`, so the Black course is identical for everyone
  — required for fair ranked times + shared ghosts).
- **No felt change for any tier.** Nothing in the running game reads `laneX` yet (the
  terrain/gate/obstacle/avalanche consumers land in D3.2b–d), and Blue/Bunny resolve to an
  exact straight line, so the no-input invariant harness stays IDENTICAL. Covered by the
  new `tests/course-line-tests.js` (`npm run test:course-line`) plus extended
  `difficulty-tests.js` line-block assertions. (Terrain corridor, gates, obstacles, the
  per-tier avalanche, and the ranked flip follow in later D3.2 sub-PRs.)

### Wind — the ambient audio bed breathes with the wind field (#253, Phase A)
- **The wind you hear now tracks the wind you see.** The procedural ambient bed in
  `sfx.ts` was purely *speed*-scaled — it only rose as the snowman sped up. It now also
  reads the shared `Wind` field, so a gusty slope hisses even at a standstill and the bed
  swells and eases as gusts roll through, in lockstep with the same field that drifts the
  snow, streams the scarf, and sways the trees. A new pure `windGainForField(speed,
  windStrength)` layers `Wind.strength() × WIND_FIELD_GAIN` (0.16 at full strength) on top
  of the existing motion whoosh, and a stronger wind also brightens the bed's lowpass
  (a faint rising whistle). The main loop passes `Wind.strength()` into `Sfx.updateSkiing`
  — the same cached pre-`Wind.update()` sample the scarf reads, so audio and the visible
  wind agree on the same gust.
- **Keyed on `strength`, not the raw gust — so a dead-calm field is silent.** In a truly
  calm profile (`Wind.configure({ baseStrength: 0, gustRange: 0 })`) the gust factor keeps
  oscillating but `Wind.strength()` collapses to 0, so `windGainForField` reduces *exactly*
  to the old `windGainForSpeed(speed)`: an unwindy run sounds identical to pre-#253.
- **Cosmetic / invariant-safe.** SFX touches no `pos`/`velocity` and is a no-op under
  automation (`window.isTestMode` / webdriver, unless a test opts in), so the physics
  invariant stays **byte-identical** (`test:verify` unchanged) — **no baseline
  regeneration**. The new field param defaults to 0, so every existing `updateSkiing`
  caller and the `?test=` suites keep the pre-#253 path. New `sfx-tests.js` field-gain
  checks (`npm run test:sfx`); docs: PHYSICS.md §11 consumers, ARCHITECTURE.md §3.

### Wind — the forest sways in the wind field (#253, Phase A)
- **The trees now lean and flutter in the shared wind.** The instanced forest reads the
  same `Wind` field as the snow and the scarf and sways downwind: a GPU **vertex sway**
  (an `onBeforeCompile` injection on the instanced tree materials) bends each vertex in the
  wind direction by an amount that scales with `Wind.strength()`, so the whole forest moves
  for the cost of three uniform writes per frame — **no** per-frame CPU walk of the hundreds
  of instances. The trunk material is "rooted" (the bend is weighted 0 at the base and 1 at
  its top, so trees pivot at the ground) while the foliage/snow canopy above sways as a
  unit at the matching amplitude; a spatial phase from each vertex's world x/z desyncs
  neighbouring trees so the stand never waves in lockstep. The main loop advances it right
  after `Wind.update` (`Snow.updateTreeWind`) and rewinds it on each run reset
  (`Snow.resetTreeWind`).
- **Cosmetic-only / invariant-safe.** The sway displaces vertices in the shader and never
  touches `treePositions` or any `pos`/`velocity`, so the no-input coasting path stays
  **byte-identical** to the frozen baseline (`test:verify` reports `max abs diff 0.000e+0`)
  — **no baseline regeneration**. It needs no per-instance data, so the *shared* pooled
  tree geometry is untouched (no multi-scene hazard); the non-instanced Group-shim path is
  left un-swayed (`USE_INSTANCING`-gated). Calmed under `prefers-reduced-motion` (amplitude
  → 0) like the snow drift / Flex / Sky. New `trees-tests.js` sway checks; docs: PHYSICS.md
  §11 consumers, ARCHITECTURE.md §3.
- **Review fixes.** (1) A genuinely calm field (`Wind.strength() === 0`, e.g. a
  `Wind.configure({ baseStrength: 0, gustRange: 0 })` profile) now maps to zero amplitude — the
  0.08 breeze floor is gated on positive wind via the pure `treeSwayAmplitude` — so the canopy
  stays fully still in step with the snow/scarf consumers (the live field never reaches 0, so
  play is unchanged). (2) The forest `castShadow`s, so each InstancedMesh gets a matching
  `customDepthMaterial` carrying the same sway from the same shared uniforms, keeping the cast
  shadows leaning with the trees instead of staying put. `new MeshDepthMaterial()` draws
  `Math.random` for its uuid, and seeded harnesses place obstacles on that stream (the Node
  forward-stress seeds then `addTrees`→`addRocks`; browser perf/teardown specs seed before the
  bundle loads), so the two materials are built with `Math.random` swapped to a private RNG (in a
  try/finally) — their uuid draws never shift the caller's seeded stream, while the pre-existing
  visible materials keep drawing from it as the harnesses baseline. (3) `disposeSceneResources`
  now also collects `customDepthMaterial`/`customDistanceMaterial` (not reachable via
  `obj.material`) so the shadow-caster material is freed even without the pool reset. Covered by
  `trees-tests.js` + `teardown-tests.js`.

### Wind — scarf streams in the apparent wind (#253, Phase A)
- **The red scarf now reacts to the wind field.** The scarf tail trails the **apparent**
  wind `(wind − player velocity)` — the wind a moving snowman actually feels — resolved
  into the snowman's local frame: a crosswind streams the tail sideways, a head/tail wind
  lifts it fore/aft, and the body braces lightly *into* a crosswind. The main loop computes
  the local-frame apparent wind from `Wind.vector()`, the player velocity, and the snowman
  heading, and passes it to the cosmetic flex layer as `windSway`/`windStream`.
- **Invariant-safe & opt-in.** Both new `FlexMotion` fields **default to 0**, so every
  existing caller and the flex tests are byte-identical (a dedicated test pins "absent ==
  explicit 0"); the scarf is a child-mesh transform only, so the no-input physics path is
  untouched. Smoothed between gusts, clamped so a gust never throws the pose, and calmed
  under `prefers-reduced-motion` by the flex layer's existing gate. New flex tests cover
  the sideways/fore-aft stream, the brace, the default-0 safety, and bounded gusting.
  Docs: PHYSICS.md §11 consumers, ARCHITECTURE.md §3.

### Wind — shared wind field + snow drift (#253, Phase A)
- **New `src/wind.ts`: one deterministic wind field for the whole scene.** Until now
  "wind" was faked per-subsystem (the `sfx.ts` bed is speed-scaled only; the #172 scarf
  swings on a fixed sine). `Wind` is a single horizontal vector `W(t)` — a slowly
  wandering prevailing direction × a gusting magnitude — that consumers read so they all
  agree on the same gust at the same instant. It is a **pure function of an internal clock**
  (no `Math.random()`, no `Date.now()`, no `three`/DOM import), so it unit-tests headless
  and keeps screenshots reproducible. Advanced once per render frame (`Wind.update`) and
  rewound each run (`Wind.reset`); `configure()` can swap the profile for a future
  calm-vs-gusty difficulty tier. New `tests/wind-tests.js` (21 checks).
- **Snow drifts downwind (`snow.ts`).** Falling flakes blow sideways scaled by a per-flake
  `windFactor` (lighter flakes carried further, so the snowfall slants), and the ski splash
  is advected downwind. Honours `prefers-reduced-motion` (falls/sprays straight when calm).
- **Cosmetic-only / invariant-safe.** Nothing here touches `pos`/`velocity`, so the
  no-input coasting path stays **byte-identical** to the frozen baseline (`test:verify`
  reports `max abs diff 0.000e+0`) — **no baseline regeneration**. A wind *force* on the
  skier (gusts that push the player) is deliberately deferred to a separate, opt-in
  tier-gated follow-up because it would cross that determinism boundary. Docs: PHYSICS.md
  §11 + constants, ARCHITECTURE.md §3/§5.

### Difficulty: switch tier at the finish + colored pickers
- **Change difficulty on the game-over/finish screen and replay without reloading.** A new
  "Play again on" picker (●Bunny / ■Blue / ◆Black) sits above RESTART; picking a tier sets
  the run difficulty, persists it, and refreshes the per-tier best so the next RESTART starts
  on the new tier. The physics kernel already reads `state.difficulty` live each frame and the
  result/leaderboard read it via `getDifficulty()`, so no page reload (and no terrain rebuild,
  since terrain isn't per-tier yet) is needed.
- **The picker is now a shared widget** (`src/ui/difficulty-picker.ts`): the start screen and
  the finish screen build from the same factory, so the DOM/ARIA radiogroup + roving-tabindex
  keyboard contract can't drift. `start-menu.ts`'s inline picker logic was replaced by a call
  into it (behavior unchanged).
- **Tiers are colored by ski-trail rating on both screens**: green Bunny / blue Blue / black
  (rendered as a legible light diamond on the dark overlay) Black, reinforcing the ●■◆ glyphs
  and the Slope-HUD's green/blue/black language. The finish picker drops the blurbs to stay
  compact, and `#gameOverOverlay` gains `overflow-y:auto` so the added height can't clip RESTART
  off-screen (complements the deeper safe-centering fix in PR #251).
- Covered by a new `difficulty-picker` unit suite (build / click / arrow keys / `setSelected` /
  guards) and a result-overlay test that the finish picker is re-anchored above RESTART and
  synced to the tier just played.

### Difficulty tiers (stage 5 / D3.1): felt per-tier ski feel + unranked Bunny/Black
- **The kernel now uses the run's tier tuning.** The main loop passes
  `getDifficultyConfig(state.difficulty).ski` into `Physics.stepPlayer`, so Bunny feels
  easier (gentler carve, more friction, softer tuck) and Black harder (snappier/looser,
  less friction, faster) — the first *felt* difficulty. Blue's `ski` is
  `BLUE_PHYSICS_TUNING`, so a Blue run stays byte-for-byte identical (the no-input
  invariant harness still reports IDENTICAL).
- **Bunny/Black ship UNRANKED.** A new `DifficultyConfig.ranked` flag (Blue `true`,
  Bunny/Black `false`) gates Firestore submission: unranked finishes keep their local
  per-tier best + ghost but post nothing to the global board, and the result screen omits
  the leaderboard + "sign in to save" prompt for them. They flip to ranked in a later D3
  sub-PR once their plausibility floors are measured and a winnability gate passes — this
  is what keeps a faster Black run from being rejected by Blue's 18 s floor in the interim.
- Terrain / obstacle / avalanche tuning and seeded RNG streams are still to come (later D3
  sub-PRs). Covered by the per-tier kernel descent tests + the result-overlay ranked-gating
  test.

### Difficulty tiers (stage 4 / D2): per-tier leaderboards, rules & best times
- **Per-tier Firestore leaderboards.** Blue keeps the existing `leaderboard` collection
  and `users/{uid}.bestTime` field untouched (zero migration of live scores); Bunny/Black
  get sibling `leaderboard_bunny` / `leaderboard_black` collections and dedicated
  `bestTimeBunny` / `bestTimeBlack` user-doc fields. All names come from one place
  (`src/difficulty.ts`: `leaderboardCollectionName` / `userBestTimeField` / `localBestTimeKey`).
- **scores.ts / result-overlay.ts / auth.ts** are now tier-aware: a finish records to its
  tier's board + local best (`snowgliderBestTime_<tier>`, Blue == the original key), the
  result screen + HUD show that tier's best, the leaderboard view (in-game + start screen)
  shows that tier's board, and sign-in backfills every tier's local best. All paths default
  to Blue, so existing callers/tests are byte-for-byte unchanged.
- **firestore.rules** extends the user-doc validation to the new best-time fields (same
  plausibility floor + no-downgrade per field) and adds matching rules for the sibling
  leaderboard collections; the score-limits sync test is unaffected (one shared floor for
  now). **`scripts/purge-implausible-scores.mjs`** sweeps all three boards + all three
  user fields. Floors are a single 18 s for every tier until D3 makes them play differently.
- Covered by the rules emulator suite (per-tier fields + sibling boards), the scores mock
  suite (per-tier write/read, Blue back-compat), and the difficulty unit tests.

### Difficulty tiers (stage 3 / D1): per-tier local ghost + splits keys
- **`course.ts` now keys the best splits and best-run ghost per difficulty tier**
  (`snowgliderBestSplits_<tier>`, `snowgliderGhost_<tier>`), read/written through the
  injected `getDifficulty` getter so each run loads and saves the right tier's data.
  A one-time migration moves the pre-tier un-suffixed keys onto the **Blue** tier, so a
  returning player keeps their existing best splits + ghost on the default tier.
- No leaderboard/Firebase change (that is a later stacked PR); this is local state only.
  Covered by the headless smoke test (migration + per-tier persistence).

### Difficulty tiers (stage 2): start-screen tier picker + result label
- A `#difficultyPicker` radiogroup on the start screen (built from the difficulty
  config), remembered across sessions in `snowgliderDifficulty`, with full keyboard
  support and hidden/restored with the About panel. `GameState.difficulty` is locked in
  at run start (live pick preferred over storage), and the result screen stamps the tier.
  Still no felt gameplay change — every tier plays the frozen Blue physics for now.

### Difficulty tiers (stage 1): config spine + kernel tuning API
- **New `src/difficulty.ts`** — the single source of truth for the planned ●Bunny /
  ■Blue / ◆Black tiers, mirroring the `score-limits.ts` pattern. Carries each tier's
  id, picker label/blurb, seed, ski tuning, and per-tier plausibility floor. Blue is
  authoritative-current; Bunny/Black ski numbers are playtest starting points and the
  non-Blue floors are PROVISIONAL until measured.
- **Kernel tuning API.** The hard-coded physics locals in `stepSnowmanPhysics`
  (gravity, friction, grip, carve/turn forces, tuck accel, plow decel, skid scrub, air
  control) are extracted verbatim into `BLUE_PHYSICS_TUNING` and read through a new
  trailing **optional** `tuning` parameter (also threaded through `updateSnowman` and
  `Physics.stepPlayer`/`StepDeps`). It defaults to Blue, so the physics-invariant harness
  and every existing caller are **byte-for-byte unchanged** (the no-input identity gate
  still passes IDENTICAL). A tier varies feel by passing only its `config.ski`; the whole
  `DifficultyConfig` never enters the kernel, keeping it pure.
- **No felt gameplay change yet.** This stage lands the data + API + tests only; the
  selection UI, the live per-tier wiring, per-tier leaderboards, and assists arrive in
  later stacked PRs. `tests/difficulty-tests.js` guards the config integrity, the frozen
  Blue constants, the omit-vs-Blue byte-identity, and that the param is live (Black ends
  faster / Bunny slower on a tuck descent).
### Fix: systemic mobile dead-button class (Start-menu About/Close, logout, …)
- **Root cause, finally fixed at the source.** `controls.ts` installs document-level
  `touchstart`/`touchmove`/`touchend` handlers that `preventDefault()` *every* touch (for
  ski steering). `preventDefault()` on a touch suppresses the browser's synthesized
  `click`, so **any click-bound button drawn over the canvas was dead on mobile** unless
  individually rescued. The tree had accumulated ~6 one-off workarounds for this single
  cause: the restart-button defuse (#173), the controls-guide scroll exemption, the auth
  sign-in `touchend`, the audio-button `touchstart`, and two share-control defuses. New
  buttons (the start-menu **About Game** / **Close**, the account **logout**) kept falling
  into the same trap.
- **Systemic fix:** the gameplay touch handlers now bail (no `preventDefault`, no steering)
  whenever the touch lands on an **interactive control** — `button, a, input, select,
  textarea, label, [role="button"]` (via `closest()`, so nested icons count) — in addition
  to the existing scrollable-guide exemption. Steering touches land on the canvas and are
  unaffected; buttons with their own touch handlers (audio/reset/camera/restart) keep
  working (they call their own `preventDefault`). This covers every current **and future**
  click-bound button without per-button wiring.
- **Logout was a self-inflicted variant:** its only touch handler was a `touchstart` that
  called `preventDefault()` and nothing else — suppressing the click *and* never signing
  out. Rebound to `click` + `touchend` (mirroring the sign-in buttons), guarded against
  double-fire by the in-flight `disabled` check.
- **Tests:** `tests/controls-node-tests.js` asserts a tap on a button (and on an element
  nested in one) is never `preventDefault`ed nor read as steering; `tests/auth-tests.js`
  covers logout via `touchend`; `tests/e2e/mobile.spec.ts` adds a real-tap WebKit check
  that **About Game / Close** open and dismiss the panel. Verified the e2e fails without
  the fix.

### Fix: finish-screen share buttons dead on mobile
- **Every "Share Result" / per-platform / "Save image" / "Copy link" button on the
  finish result panel did nothing when tapped on a phone.** The buttons are bound to
  `click`, and `controls.ts` attaches document-level `touchstart`/`touchmove`/`touchend`
  handlers that `preventDefault()` every touch outside the scrollable guides. On mobile,
  a `preventDefault()` on the first `touchmove` **or** on `touchend` suppresses the
  synthesized `click` — so the tap never reached the handler. The earlier fix (#173)
  defused only `touchstart`, which left the other half live: a clean tap still bubbles a
  `touchend`, and a slightly-moving finger a `touchmove`.
- **Fix:** `defuseTouch` in `src/ui/share-menu.ts` now `stopPropagation()`s the whole
  touch sequence (`touchstart`/`touchmove`/`touchend`/`touchcancel`) so none of it reaches
  the document handlers; the button's own `click` fires normally. Added a regression guard
  in `tests/share-menu-tests.js` that dispatches a tap sequence on each share button and
  asserts no touch event reaches `document`.

### Fixed-timestep accumulator: frame-rate-independent physics (no tunneling)
- **The live run loop (`src/game/main-loop.ts`) now steps physics on a fixed grid.**
  The old loop advanced the kernel once per render frame with a variable `delta`
  (`Math.min((time-lastTime)/1000, 0.1)`), so the steady state was frame-rate dependent:
  terminal speed ballooned at low FPS and a single large step (`pos += v*delta`) could
  exceed the tree collision radius (2.5) and tunnel straight through the trees (the #209
  bug class that `diagnostics.ts` watches live). `animate()` now runs a **fixed-timestep
  accumulator**: physics advances only in `FIXED_DT = 1/60` s substeps (the exact rate
  the invariant/stress harnesses pin), so the per-step displacement is `v/60` — far under
  2.5 at any sane speed — and `tunnelRisk` frames go to **zero by construction**,
  regardless of render rate. `MAX_SUBSTEPS = 8` is the spiral-of-death guard (~133 ms
  ceiling): below ≈8 FPS the game *slows down* rather than tunnelling, the same ceiling
  the old 0.1 s clamp imposed — a strictly better failure mode.
- **Physics and cosmetics are split.** `stepFixed(1/60)` runs on the grid (physics +
  in-kernel collision/finish, plus `CourseModule.update` so a fast frame can't skip a split
  gate). The avalanche boulders are **advanced before the substeps**, and the avalanche
  **burial check runs once per render frame** — after the player's substeps and the boulder
  advance, before `hasPassed()`/reset — so a boulder overlapping the player is always tested
  before the slide can deactivate, including on a no-step >60 Hz frame (per-frame is
  sufficient: bounded speed × the broad 120-boulder slide means the player can't traverse a
  boulder between frames). The cosmetic/observer layer (`renderObservers`: HUD, `Flex`,
  `Sfx`, camera shake/toast), the avalanche survival/UI, snow particles, sky cycle, camera,
  and render run **once per render frame** on the real frame delta. Jump/land events are
  **reduced across the frame's substeps** so a landing that completes mid-frame still fires
  its whoosh/thump/toast/shake (never dropped).
- **Diagnostics record once per render frame** (`diagnostics.ts`) with the **real** frame
  delta — so the FPS-band / clamped-frame / runaway detection still sees the true device
  rate — while the tunnel-risk metric uses an explicit **max-substep** displacement
  (`v/60`), so a slow render frame doesn't read as a collision tunnel risk (collision ran
  on the 1/60 grid). `FrameSample` gained an optional `step` override for this; the
  `frameCapSec` clamp now tracks the loop's `MAX_SUBSTEPS * FIXED_DT` ceiling.
- **Render interpolation.** The snowman/camera render at `lerp(prevState, curState, alpha)`
  (the leftover-accumulator fraction), removing temporal aliasing on render rates that
  don't divide 60 (144 Hz, 50 Hz). Physics state stays authoritative on the grid; the
  authoritative position is restored after the render.
- **The kernel (`snowman/physics.ts`) is unchanged** — the accumulator lives entirely in
  the loop. The invariant harness (which drives the kernel directly at 1/60) is therefore
  unaffected, and the live build now advances physics at exactly the rate the tests pin:
  the thing tested is the thing that runs. `window.updateSnowman(delta)` is retained as a
  single-step test seam with the pre-accumulator single-call behavior (physics + telemetry
  + cosmetics, no course/avalanche), so the browser suites that drive it are unchanged.
- **New test:** `tests/verification/fixed_timestep_harness.js` (in `npm run test:stress`)
  drives the real kernel through the accumulator at 30/50/144 FPS and a jittery rate and
  asserts the trajectory is **byte-identical** to the 60 FPS run, that every fixed step
  stays under the tree radius, and that all state stays finite. `npm run test:verify`,
  `test:physics`, `test:regression`, and the rest stay green untouched.

### Three.js rendering perf: shared tree geometry/material pools + renderer tuning
- **Trees (`src/mountains/trees.ts`) were the forest's odd one out.** The avalanche
  boulders and ski tracks already share a single geometry/material, but each of the
  ~230 trees is a `Group` of ~24 meshes and `createTree()` minted a *fresh*
  `CylinderGeometry`/`ConeGeometry`/`SphereGeometry` **and** a fresh
  `MeshStandardMaterial` for almost every one — thousands of unique GPU geometries and
  materials, all re-bound every frame (shadow pass included). They now draw from tiny
  shared pools: canonical base geometries resized per mesh via `mesh.scale`, and a small
  quantised colour palette (6 bark / 12 foliage shades + one snow material) picked at
  random. GPU resource count collapses from thousands to ~20. The scene graph is
  unchanged — each tree is still a `Group` of individual meshes — so tree collision and
  the visual-tree count are byte-identical; only the colour granularity changes (palette
  vs. fully-continuous random), which is imperceptible across hundreds of small trees.
  Branches now hang off the tree group instead of the cone (so the shared unit branch
  geometry can be sized in world units); the only thing they no longer inherit is the
  cone's ±0.05 rad tilt. Also removed dead code in `addTrees` (an unused `Raycaster` /
  `downDirection` / terrain-mesh lookup).
- **Renderer (`src/game/scene-setup.ts`).** Added `setPixelRatio(min(dpr, 2))` so the
  scene is crisp on HiDPI/Retina displays instead of rendering at 1 device-pixel-per-CSS-
  pixel and looking soft (capped at 2 to bound GPU cost on 3× phone screens). Dropped the
  permanent `preserveDrawingBuffer: true`, which taxed *every* frame purely so the result
  screen's "Save image" could read the back buffer — the share path (`src/share-card.ts`)
  already re-renders one fresh frame immediately before the read (same tick, no yield), so
  the buffer is valid then without the flag.

### Runtime physics / frame-rate diagnostics (`src/diagnostics.ts`)
- PR #209 and its avalanche follow-up fixed two instances of the **same bug class** — a
  per-frame multiplier (`v *= 1 − k`) mixed in with dt-scaled forces, so a steady state
  scaled with frame rate. Both were invisible to every existing test (none *varied the
  frame time*) and invisible in play (they only bite on a slow/mobile device the
  developer never runs on). The offline stress harnesses now sweep dt in CI; this adds
  the **runtime counterpart** so the *next* bug in this class is diagnosed, not guessed.
- **`Diag`** is a read-only telemetry observer wired into the main loop beside
  `Sfx`/`Flex` (`Diag.record(...)` in `game/main-loop.ts`). It reads the per-frame
  physics result + position **only** — never `pos`/`velocity` — so the physics-invariant
  harness is byte-identical and it is a no-op under automation (off unless
  `window.testHooks.diagnosticsEnabled`, mirroring `debris`/`sfx`). It watches the dt the
  real device produces and the speed/step that ride on it, and surfaces the three
  frame-rate smells **live**: (1) a per-frame **step ≥ an obstacle's collision radius**
  (the discrete point-vs-disk check could miss it → tunnel risk — the runtime analog of
  the harness's offline tunneling probe); (2) terminal **speed that climbs as FPS
  drops**, computed as the max-speed ratio between low- and high-FPS frame bands (the
  #209 signature); (3) **NaN/Infinity** in the state.
- **How you use it.** Throttled `console.warn` breadcrumbs fire on any anomaly during
  normal play. Add `?debug` (or press `` ` ``) for a live HUD overlay — fps, dt cap hits,
  max step vs radius, and the speed-by-FPS-band table. `window.__snowgliderDiag.dump()`
  downloads a JSON trace (config, summary, health verdict, recent frames) to attach to a
  bug report — turning "the game froze / I drove through a tree" into hard numbers.
- **Broadened beyond the one bug + aggregated off-device** (review follow-up). The
  detector gained an **absolute speed-ceiling** invariant (a runaway is caught even at a
  steady frame rate, where the fps-band ratio sees nothing) and a generic
  `Diag.note(category, detail)` seam so **other subsystems** (asset loaders, avalanche,
  camera) can report into the same pipeline. Crucially, findings now leave the device: a
  `report` sink routes a **once-per-run `physics_anomaly`** verdict — plus **`client_error`
  / `unhandled_rejection`** from newly-added global handlers (the app had none, so an
  uncaught throw in the rAF loop previously vanished) — into the **existing Firebase
  Analytics** pipeline (`window.firebaseModules.logEvent`). Aggregated across real devices,
  that is how the #209 class would have surfaced in the wild rather than via a stress
  harness. The sink is wrapped so telemetry can never throw into the game loop, gated like
  the other `logEvent` call sites (modular SDK present, not `file://`), and swappable for a
  dedicated error monitor (Sentry / GlitchTip) with a one-line change at the `init()` site.
- **Healthy runs are sampled too** (`session_health`). Reporting only anomalies leaves
  nothing to compare a BAD verdict against, so a sampled baseline now fires on a periodic
  heartbeat through a long run (`healthSampleSec`, default 30s) and once at run-end — same
  shape as `physics_anomaly`, flattening the **FPS-band distribution**
  (`fps_ge50_frames`/`fps_30_50_frames`/`fps_15_30_frames`/`fps_lt15_frames`) so the
  real-world frame-rate spread is chartable and anomalies can be sliced against it. A short
  healthy run is sampled exactly once; an empty reset emits nothing.
- **Review hardening (codex P2s).** (a) The analytics sink targeted
  `window.firebaseModules.logEvent`, which **only `auth.html` ever populated** — so on the
  main game page the sink (and the pre-existing `game_start`/`game_over`/`game_reset`
  calls) silently no-oped. `auth.ts` now publishes a `logEvent` wrapper bound to the real
  Analytics instance on the main page, so all of them actually deliver. (b) The fps→speed
  ratio compared max speed across *any* populated bands, so a device fast at startup (slow
  snowman) that settled below 30 FPS at cruising speed could read as frame-rate-dependent
  from acceleration alone; the ratio now counts only **settled** (cruising-speed) frames
  and requires a minimum per band, with a regression test for the accel artifact.
  A follow-up tightened this further: the cruising floor is now near the expected terminal
  speed (so a mid-acceleration ~5 m/s frame is not "cruising"), and a BAD `physics_anomaly`
  requires an egregious, #209-scale gap (≥2×, the bug was ~4×) — a milder gap (≥1.5×) is
  WARN-only, since it can come from normal run progression / technique. Regression tests
  cover a 5→8 m/s progression (not flagged) and a modest gap (WARN, not BAD).
- **The first codex P2 was fixed:** `resetSnowman()` teleports the player to spawn, so
  `Diag.reset()` is now called in the lifecycle reset path — otherwise the first frame of a
  restarted run read as a ~135u step (old finish → spawn) and was falsely flagged a tunnel
  risk, permanently marking the run BAD. Regression-tested both ways.
- **Two more codex P2s fixed.** (c) `session_health` was only flushed on `reset()`, so a
  one-and-done run that ended via game-over/finish and was then abandoned (player never
  presses Reset) contributed no baseline. `Diag.endRun()` now flushes at run-end (called
  from `showGameOver`) and a `pagehide` listener flushes if the player just navigates away;
  all three paths share one de-duped flush so a run is never double-counted. (d) The tunnel
  check used the tree radius (2.5u) alone, but collidable rocks can be as small as
  ≈1.69u (`rockCollisionRadius(ROCK_COLLISION_MIN_SIZE)`), so a ~2u step could skip a small
  rock while diagnostics reported no tunnel risk. `Diag` is now initialised with the
  **smallest** collidable obstacle radius (`min(treeRadius, smallest-rock-radius)`).
  Both are regression-tested in `tests/diagnostics-tests.js`.
- **Analytics are pure + headlessly tested.** `percentile`, `classifyFrame`, `foldFrame`,
  `fpsSpeedRatio`, and `frameRateHealth` are exported pure functions (no DOM), unit-tested
  in `tests/diagnostics-tests.js` (`npm run test:diagnostics`, also in `npm test`). The
  tests prove the detector **fires on the real #209 numbers** (8 → 32 m/s across a 60→10
  FPS drop grades BAD; a 3.2 u step past the 2.5 u tree radius flags a tunnel risk) and
  stays **quiet on a healthy steady-60-FPS run** and on a merely-slow-but-bounded device
  (no fast band to compare against → no false "frame-rate-dependent" accusation). See
  [`DIAGNOSTICS.md`](DIAGNOSTICS.md).

### Avalanche friction made frame-rate independent (follow-up to PR #209)
- The snowman drag fix in PR #209 corrected a per-frame multiplier mixed in with
  dt-scaled forces. Stress-testing turned up the **same bug class still live in the
  avalanche kernel**: `src/avalanche.ts` applied the ground `friction = 0.98` once per
  frame instead of integrating it per second. So boulders decayed ~4× less at the
  capped 10 FPS delta than at 60 FPS, and the grounded-slide terminal speed
  `2·dt / (1 − friction)` scaled ~6× with frame time — the avalanche reached farther
  and faster on slow devices, **skewing burial (game-over) fairness by frame rate**.
- **Fix:** `friction → frictionFactor = Math.pow(0.98, dt * 60)`, mirroring the
  snowman's `dragFactor`. Byte-identical at the 60 Hz baseline (`dt·60 == 1` when
  `dt == 1/60`, `x ** 1 === x`), so the existing avalanche tests are unchanged; only
  off-60 Hz frames are corrected. The debris/powder loop (`_updatePowder`) already
  drag-scaled correctly — this brings the boulders in line.
- **New gate:** `tests/verification/avalanche_framerate_harness.js` (`npm run
  test:stress`, also in `npm test`) triggers one deterministic, seeded avalanche on flat
  terrain (so the grounded-slide regime dominates cleanly) and asserts the 10-FPS/60-FPS
  front-travel ratio stays near 1 and all boulder state stays finite. Verified to **fail
  on the pre-fix kernel (ratio ≈ 2.9) and pass on the fix (≈ 0.95)** — a passing test on
  the old code would have proven nothing.
- **Forward stress harness broadened to an input × frame-rate matrix.**
  `tests/verification/forward_stress_harness.js` (also `npm run test:stress`) — which PR
  #209 added as a hold-Up-only probe — now sweeps five input policies (hold-Up,
  deterministic slalom, time-keyed wander, an adversarial steer-into-the-nearest-tree,
  and jump-spam) across 60/30/10 FPS **plus a bursty frame-hitching run** (60 FPS with
  occasional 0.1 s GC-pause spikes). New gating checks beyond the original
  tree-tunneling + speed-ratio: **rock tunneling** (the segment probe now replays every
  rock disk at its `rockCollisionRadius`, not just trees), **speed-bounded under every
  policy** (not just hold-Up), **no NaN/Infinity** in any run, and **every descent
  terminates** (finish/crash/off-side, never spins — the closest reproducible proxy for
  the "freezes at the end" report). The broadened matrix found **no new defects** (the
  steered slalom path is frame-rate-sensitive by coarse-dt Euler integration, not a bug —
  the steer force is delta-scaled — so it is reported as a diagnostic, not gated).
  Verified to still fail hard on a reverted drag fix (3.16 m step → tunneling; speed
  ratio 3.83).

### Snowplow: stop vs. slow-down + steep-slope failure, aligned to the Slope HUD (#54)
- The snowplow was a single on/off "pizza" brake that stopped you on **any** skiable
  pitch. It is now a **graded wedge** with two real behaviors, tied to the terrain.
- **Stop vs. slow-down (hold ramp).** A new `plowCharge ∈ [0,1]` on `snowman.userData`
  builds while Brake (↓ / S) is held and decays on release (mirroring `carveCharge`).
  The brake deceleration scales with it, so a **tap only trims speed** while a
  **sustained hold deepens the wedge to a full stop**. The ski-wedge pose deepens with
  the same charge (`wedge = 0.18 + 0.32·plowCharge`), so the intent reads on the skis.
- **Steep-slope failure.** The full wedge's deceleration is **capped**, so where the
  slope's gravity component exceeds it the wedge can only hold a slow **terminal
  speed**, not stop — "you can't pizza a black diamond." This falls straight out of the
  force balance (no special-casing) and makes the steep upper mountain / avalanche
  escape demand carving or hop turns instead of a free stop anywhere.
- **Aligned to the Slope HUD tiers (#201).** The two thresholds are the slope gravity
  at the HUD's tier edges (`0.32 ≈ 18°` → `3.14 m/s²`, `0.58 ≈ 30°` → `5.68 m/s²`), so
  the readout doubles as a "can I stop here?" cue: 🟢 green (<18°) a tap stops you;
  🔵 blue (18–30°) needs a full wedge; ◆ black diamond (>30°) can only be slowed.
- **Slope HUD relabeled to ski difficulty.** The Game Stats slope readout now shows the
  familiar trail marks — `● Green` / `■ Blue` / `◆ Black` — instead of generic
  green/yellow/red, matching the snowplow thresholds (`src/ui/hud.ts`).
- **Slope readout de-flickered.** The raw per-frame gradient is noisy, so the readout
  (and its tier) used to jump several degrees every frame. It is now an exponential
  moving average, with hysteresis on the tier edges so the difficulty mark only flips
  once the pitch is clearly past a boundary. Display-only — the physics still uses the
  raw per-frame gradient.
- Removed the old fixed `+3 m/s²` uphill nudge that rode alongside the brake: as a
  constant it applied even to a feather-light wedge, which both stopped you on terrain
  too steep to wedge and pushed the stop threshold past anything the run skis (defeating
  both the gradation and the steep failure). The no-reverse guarantee comes from the
  impulse clamp, which is retained.
- **Invariant-safe**: all of this is gated on `controls.down`, so the no-input coasting
  path stays byte-identical to the frozen baseline (no `snowman_baseline.js` regen).
  New gating harness checks: the stop-vs-slow-down gradation (hold < tap < coast) and
  steep-slope failure (a full wedge stalls on a black-diamond constant slope but stops
  on a gentler one). Model + tier table in
  [`PHYSICS.md` §3.4](PHYSICS.md#34-snowplow-brake-stop-slow-down-and-steep-slope-failure).

### Realistic rock colours + cliff outcrops + terrain/tree biome alignment
- **Varied stone colours** — rocks no longer share one uniform grey. `createRock`
  now draws each rock's bare-stone base from a small weighted palette of realistic
  mountain tones (granite grey, slate/charcoal, warm brown/tan, iron-stained
  reddish, faint olive lichen), jittered per rock. Snow still accumulates on the
  up-facing faces, so the colour reads on the exposed pitches. Purely cosmetic
  (`vertexColors`); no physics/determinism path touched.
- **Cliff outcrops** — `addRocks` gains a sparse pass that places larger, more
  angular, darker `createRock(size, { cliff: true })` blocks (in tight 2–3 block
  clusters) on the steepest flanks, kept well clear of the central ski corridor and
  spawn pocket. Big-enough blocks register as collision hazards via the existing
  `rockIsCollisionHazard` rule (radius capped at 3u, in sync with snowman collision).
- **Terrain ↔ tree biome alignment** — a new deterministic `Mountains.forestDensityField(x, z)`
  (a fixed-seed fbm, like the ridge field) drives two consumers off one shared signal:
  the terrain snow shading tints gentle, forested ground with a faint warm treeline
  cast, and `Trees.addTrees` biases placement into the same stands (with a floor so
  clearings never go fully bare). Trees now gather into stands with open snowfields
  between, and the ground beneath them ties to the trees instead of a uniform sprinkle.
- All cosmetic/scenery: the physics-invariant harness still reports coasting IDENTICAL,
  and the Node + browser (94/0) suites stay green.

### Meaningful jumps — Phase 1 (#47)
- Turns the already-bound but rewardless Jump into a real risk/reward mechanic.
  Design doc: [`docs/MEANINGFUL_JUMPS.md`](MEANINGFUL_JUMPS.md); model in
  [`PHYSICS.md` §4](PHYSICS.md).
- **Jump provenance** — a `snowman.userData.playerJump` flag with a fully-specified
  lifecycle (set true at a deliberate straight-jump takeoff, false at auto-jump /
  hop takeoffs, cleared on landing and in `resetSnowman`). Every reward is gated on
  it, so auto-jump / hop / coasting paths are byte-identical and the physics-invariant
  harness still reports coasting IDENTICAL to the frozen baseline (no regen).
- **Takeoff precedence** — a deliberate Jump now wins over the terrain auto-jump on a
  combined lip+jump frame (the auto-jump branch is skipped while Jump is held); a no-op
  on every no-input frame.
- **Landing-quality grade + clean boost** — a *manual* jump's landing is graded
  CLEAN / OK / SKETCHY from how well the heading aligns with the fall line at touchdown.
  CLEAN replaces the airtime scrub with a small, capped (≤6%) forward impulse (a
  well-aimed jump becomes a speed tool, mirroring the #136 model); OK is neutral;
  SKETCHY keeps today's scrub.
- **Scoring surface** — `CourseModule` gains a public `flashAir(quality, seconds)`
  toast and an `addAirScore()` accumulator; the main loop toasts `✈ AIR <t>s · <grade>`
  on a graded landing and banks a per-run **air score** shown on the result screen. The
  score is banked from *inside* the kernel step (before its synchronous finish check),
  so a jump that lands on the finish frame still counts on the result screen.
- **New gating harness checks**: takeoff precedence, landing-grade (clean faster than
  sketchy), and the provenance gate (a non-player landing earns no boost / score).
- Phases 2 (obstacle-clear scoring + avalanche-dodge window) and 3 (#32 tricks) remain
  proposed.

### Carve vs. parallel turns — make the two distinct (follow-up to #185)
- The carve/parallel split shipped in #146/#185 was **almost indistinguishable and
  not faithful to real skiing**: both were the same input (just hold a turn), they
  differed only by a tiny turn-tax fading out, "carve" had *no* distinct pose at all,
  and the hierarchy was backwards (it treated parallel as the mastery tier *above*
  carve — in reality a carve is the advanced form of a parallel turn).
- Reworked into **two clearly distinct steered turns** (snowplow unchanged):
  - **Parallel (skidded)** — the default/uncommitted turn: brushes the skis, **scrubs
    speed**, and turns **tighter** (`turnForce → 19`); skis stay flatter, body upright.
  - **Carve** — a committed, smoothly-held turn (`carveCharge > 0.6`): **holds speed**
    (sheds ~92% of the edge wash-out) and draws a **wider** arc (`turnForce → 10`),
    with the skis rolled onto edge + drawn together and a **deep body inclination**
    into the turn (lean clamp raised to ~0.42 rad). The mastery turn above a parallel.
  - Turn **radius** is now the inverse of commitment (a carve can't be whipped tight),
    so the two *feel* different to drive, not just post different numbers.
- Input is unchanged (no new keys): hold a smooth line → it locks into a carve; abrupt
  or reversed steering stays a skidded parallel turn. HUD + the in-game/start-menu
  technique guides + `PHYSICS.md` §3.3 updated to match.
- **Test-safe.** Every change stays behind the steering gate, so the no-input coasting
  path is **byte-identical to the frozen baseline** (no baseline regen needed); the
  invariant harness still reports `max abs diff 0` and all technique gating checks pass
  (the "parallel-reachable" check is now "carve-reachable"). A new side-by-side
  technique-comparison harness (`npm run test:turn-styles`) drives a held carve vs. a
  skidded parallel turn from the same start and asserts the carve holds more speed and
  arcs wider, with the parallel scrubbing more and turning tighter.

### Fix: start-screen leaderboard rows clipped at full height
- The **Global Top Times** preview (`#startLeaderboard`) on the start screen was
  truncated — only the header and the first few of the top-5 rows showed, with the
  rest cut off and no usable scrollbar. `#startGameContainer` is a column flexbox,
  so the leaderboard (a flex item) was being shrunk *below its own `max-height`*
  whenever the panel was taller than the viewport, clipping the bottom rows. Same
  flex-overflow class of bug as the build badge (`#buildBadge`) fix.
- Fix is CSS-only (`styles/main.css`): add `flex-shrink: 0` so the leaderboard
  keeps its natural height and the container scrolls instead (`overflow-y: auto` +
  `justify-content: safe center` already keep the top reachable), and bump
  `max-height` 168px → 200px so the full top-5 (h3 + header + 5 rows) fits without
  an internal scrollbar.

### Shaped skis — sidecut / camber / shovel / tail + cosmetic flex (#189)
- The snowman's skis were two flat red `BoxGeometry` slabs with an angled box glued
  on the front. They are now real ski shapes built from a **custom lofted
  `BufferGeometry`** (`src/snowman/model.ts`, `buildSkiArm`): a sidecut top view
  (wide shovel → narrow waist → medium tail), a smooth shovel/tip rise, a small tail
  kick, rounded end caps, and a visible binding (plate + boot). Three materials give
  a red top-sheet, a dark sintered base, and a steel-edge line accent (geometry
  material groups).
- Each ski is a **pose-owned root group** holding two pivot arms (tip + tail) that
  overlap at the waist and are hidden under the binding, so the surface reads as one
  continuous ski with no visible seam. `pose.ts` still owns the root transform
  (snowplow wedge / parallel edge + draw); the arms only bend.
- The cosmetic flex layer (`src/snowman-flex.ts`) gains a **ski-flex pass** that writes
  *only* the arms' `rotation.x`: a gentle camber arch while gliding (with speed-chatter),
  a reverse-camber compression spring on landings, tip-pressure in carves (scaled by
  turn rate), a flatter/planted snowplow, and a de-cambered airborne ski. It never
  touches position/velocity, honors `prefers-reduced-motion`, and leaves the
  physics-invariant harness byte-identical (no baseline regeneration).
- Tests: `tests/snowman-flex-tests.js` adds ski arms to the stub and asserts the
  flex writes rotation only (position/scale/yaw/roll stay at base), a glide arch
  appears, a carve adds tip-pressure, and `reset()` restores the arms.

### Aperiodic terrain ridge — kills the grey "corduroy" banding source (#188 step 3)
- The terrain ridge in `mountains.ts` was the **periodic** `sin(x*0.2)*cos(z*0.3)`.
  A low directional sun raked that regular plaid into repeated grey bands (the
  `Grey corduroy` failure mode in [`SNOW_RENDERING.md`](SNOW_RENDERING.md)) and was the
  reason the sun cycle's low-sun guard (`SUN_ELEV_MIN_DEG`, `src/sky.ts`) had to sit
  at 14°.
- Replaced it with a **deterministic, domain-warped fBm** (`terrainRidgeField`): the
  ridges now meander instead of forming a lattice, so a raking light has no periodicity
  left to band. The field uses a fixed-seed integer hash (not the `Math.random`-seeded
  `SimplexNoise`), so the terrain is stable across page loads and the Node
  terrain/regression tests pin its shape; it is damped toward the peak with the same
  `(1 - exp(-distance/60))` falloff as the existing perlin layer, so the summit stays
  smooth and relief grows down the slope.
- Applied to **both** the physics sampler (`getTerrainHeight`, ×0.8) and the visual
  mesh (`createTerrain`, ×1.5), keeping their existing amplitude relationship.
- **Invariant preserved:** the no-input coasting kernel is untouched, so the physics
  invariant harness stays byte-identical; full Node suite, production build, and the
  browser suite (89/89) all pass. The companion change — dropping the low-sun guard
  toward 8° and retuning golden hour — is the separate **NS2** follow-up.

### Social sharing — link previews + screenshot in the mobile share
- Follow-up to "desktop platform menu + screenshot card" below. Three gaps made
  sharing feel broken: shared links had no preview at all, Facebook/LinkedIn
  shared "just a link" with no text, and the screenshot only ever reached the
  "Save image" button.
- **Open Graph + Twitter Card meta tags** added to `index.html`. The web
  share-intent URLs (and Facebook/LinkedIn especially, which ignore any prefilled
  text by policy) render a shared link from these tags, not from the share dialog
  — so without them every shared link unfurled bare. Now X/Facebook/LinkedIn/
  WhatsApp/Telegram/Reddit show a real card (branded image + title + description).
  The `og:image` is a 1200×630 promo card hosted off-tree on the long-lived
  `assets/og-image` branch (keeps `main` binary-free; **do not delete that branch**).
- **The mobile "Share Result" now carries the screenshot.** The primary share on
  touch devices builds the run card and file-shares the PNG via the native sheet
  (which lists Instagram / Stories), falling back to the text+link share when the
  image can't be built or the browser can't file-share. Previously the screenshot
  was only reachable through the separate "Save image" button.
- **Instagram clarity.** Instagram has no web share-intent URL, so desktop can
  only "Save image" + manual upload; the desktop menu now says so, and the
  saved-image confirmation points the player at Instagram. (On mobile the file
  share reaches the Instagram app directly.)
- **Real brand icons.** The per-platform buttons now render the official brand
  logos (Simple Icons, CC0) as inline SVG in each brand's color, replacing the
  earlier synthetic text glyphs (𝕏 / f / in / ✆ / r/ / ✈).
- Tests: `tests/share-menu-tests.js` updated — the mobile primary now asserts a
  file (image) share plus a text+link fallback path; `share`/`share-card` suites
  unchanged and green.

### Codex review follow-ups on the snow/light stack (#163, #181)
- **Golden hour no longer renders muddy (sky.ts, #163).** The cycle's golden-hour
  `THREE.Color` endpoints were built at module load — *before* `scene-setup` opts out
  of three's colour management (`ColorManagement.enabled = false`) — so they were
  sRGB→linear converted while the captured midday colours (built after the opt-out)
  stayed raw. `lerpColors` then mixed two colour spaces and darkened/muddied golden
  hour. The endpoints are now constructed inside `applyAtmosphericSky` under the same
  opted-out regime, so the authored hues survive. Guarded by a new `test:sky` check.
- **Ski trails no longer clump on fast/hitchy frames (snowtracks.ts, #181).** The
  stamping loop emitted every missed `STAMP_SPACING` dab at the *current* position, so
  a fast glide, a frame hitch, or the capped `0.1 s` delta stacked a clump of dabs
  under the snowman and left the crossed segment untracked. Missed stamps are now
  interpolated along the segment travelled that frame, with the residual carried
  across frames so spacing stays even. New `test:snowtrails` regression check. Both
  fixes are render-only — the physics-invariant harness stays byte-identical.

### Golden-hour ↔ midday sun cycle (#163)
- The atmospheric sky (#2) now **gently breathes between the static midday and a
  low, warm golden hour and back** on a 90 s loop, so the light feels alive without
  re-balancing how snow reads. It is a **bounded atmospheric layer on top of the
  settled static snow-lighting look** (#181 / [`SNOW_RENDERING.md`](SNOW_RENDERING.md)),
  not a readability pass — re-integrated onto the `src/game/*` structure that the old
  PR predated.
- **Captures the merged static state as its bright endpoint.** At setup
  `Sky.applyAtmosphericSky(scene, directionalLight)` snapshots the directional sun's
  position/colour/intensity, the Preetham `sunPosition`/`exposure`, and the fog /
  background, then drives **only** those toward warmer, dimmer golden-hour values and
  back. Midday and every frozen state are a **bit-for-bit copy** of that snapshot.
- **Stays in its lane.** The cycle never touches the `HemisphereLight` (the snow's
  cool-shadow fill), the `AmbientLight`, snow albedo/vertex tint, or terrain — so the
  warm-sun / cool-shadow snow form is preserved and the mountain is never washed warm
  or pushed back toward the old `0.5 * Math.PI` ambient whiteout. Advanced by
  `Sky.update(delta)` in `game/main-loop.ts`; **frozen at midday** under
  `prefers-reduced-motion` and the `SUN_CYCLE_ENABLED` switch.
- **Low-sun guard.** The golden-hour sun is held at `SUN_ELEV_MIN = 14°` while the
  periodic `sin(x*0.2)*cos(z*0.3)` terrain ridge survives (issue #188: `12–15°` until
  fBm/domain-warp terrain lands; `8°` only after). Purely visual — the physics-invariant
  harness stays byte-identical. Covered by `tests/sky-cycle-tests.js`
  (`npm run test:sky`): captured-midday equality, reduced-motion / disabled freeze,
  hemisphere & ambient untouched, sun above the horizon, warmer/dimmer golden hour,
  monotonic half-cycles, and periodicity.

### Snow rendering & lighting guide (docs)
- Added [`docs/SNOW_RENDERING.md`](SNOW_RENDERING.md) plus
  `docs/snow-lighting-model.svg`, versioning the rationale behind the snow-lighting
  stack (issues #17/#18/#2): warm sun + cool skylight + AO for snow form, the
  whiteout / grey-corduroy / muddy-snow failure modes to avoid, the merged static
  light values, and the per-layer ownership boundaries the sun cycle (#163) must
  respect. Linked from [`ARCHITECTURE.md`](ARCHITECTURE.md). Docs-only.

### Avalanche powder cloud (issue #49)
- An approaching avalanche now kicks up a **billowing cloud of snow powder** as it
  tumbles down the slope, so it reads as a rolling wall of snow instead of a bare
  cluster of boulder spheres. This is the "in-scene cloud" remaining item under
  ROADMAP Finding 3 (avalanche telegraphing) / issue #49 — complementing the
  warning banner, danger meter, vignette and proximity shake shipped in #56.
- Self-contained in `src/avalanche.ts`: a pool of `260` alpha-blended powder
  sprites (`depthWrite: false`) — the same sprite approach as the ski snow-splash
  in `snow.ts` — emitted from the tumbling boulders each frame from inside
  `update()`, so no game-loop wiring changed. Each puff lofts, billows (drag +
  light gravity), expands and fades over ~1–2.5 s.
- **Purely cosmetic and test-safe.** The powder never touches `pos`/`velocity` or
  the boulder physics, so the physics-invariant harness stays byte-identical and
  the burial / `getClosestDistance` / `hasPassed` contracts are unchanged. The
  pool builds only when a `document` is present, so the headless Node avalanche
  tests are unaffected (powder is a no-op there). New DOM-smoke coverage exercises
  the pool's build / activate / reset / dispose lifecycle under jsdom; existing
  Node (12), browser-avalanche (19) and full browser (89) suites stay green. See
  [`PHYSICS.md`](PHYSICS.md) §7.5.

### Ski techniques in the UI + snowplow wedge fix + slightly faster skiing
- **Techniques exposed.** The skill layer (carve, parallel turn, snowplow/pizza,
  tuck, hop turn) existed in the physics but was never explained to the player. A
  new **"Ski Techniques"** subsection now lists each one — with the input that
  triggers it — in both the start-menu controls guide and the in-game **Game
  Controls** collapsible widget. The widget content now scrolls (`overflow-y:
  auto`, taller `max-height`) so every technique row stays reachable.
- **Snowplow wedge direction fixed.** The cosmetic snowplow pose had the ski
  **tips splayed apart and tails together** — a reverse wedge, the opposite of a
  real "pizza". `src/snowman/pose.ts` swung each ski the wrong way (the comment
  said "tips inward" but the math pushed them out). Swapping the two `rotation.y`
  signs makes the **tips converge and the tails splay out**, a proper snowplow.
  Purely visual — no physics change.
- **Slightly faster skiing.** Lowered coast friction (`baseFriction 0.015 → 0.012`,
  high-speed term `0.025 → 0.020`, so the range is `0.012 .. 0.032`) for glidier
  sustained skiing and a higher top speed. This changes the no-input coasting path,
  so the frozen verification baseline (`tests/verification/snowman_baseline.js`)
  was regenerated in lockstep — the invariant harness still reports the current
  coasting trajectory as byte-identical to the baseline, and every technique gating
  check holds. Constants updated in [`PHYSICS.md`](PHYSICS.md).

### Realistic snow surface — de-striped + smoothed shading + softer light (#17)
All changes are **render-only**; the terrain height field, the two-formula contract,
and the physics-invariant harness (byte-identical no-input coasting) are untouched.
- **Killed the diagonal texture stripes.** The procedural snow normal map
  (`createSnowNormalTexture` in `src/mountains.ts`) summed wind-ripple waves all
  biased to one diagonal and tiled `8×10`, so the directional light raked them into
  regular diagonal stripes. It is now **subtle, isotropic, high-frequency powder
  grain** (mixed-direction waves, repeat `16×20`, `normalScale 0.12`) that mip-maps
  to smooth at distance — close-up sparkle, no stripes.
- **Smoothed snow *shading* normals (the real fix for the "grey lines").** The
  remaining grey banding wasn't a texture — it was the bumpy terrain's own facet
  normals being raked by the hard light (every mogul lit on one side, grey on the
  other; the regular `sin(x*0.2)*cos(z*0.3)` ridge made it periodic). New
  `applySmoothShadingNormals` low-passes a throwaway clone of the height field and
  copies its normals onto the real geometry, so the **silhouette stays the exact
  skiable terrain (physics rides the unchanged `heightMap`) but the light sees a
  soft surface.** Physics never reads mesh normals (slope forces use the analytic
  `getTerrainGradient`), so this is purely visual.
- **Softer, less-raking light.** The hard sun is dialed down (`0.8π → 0.5π`) and the
  orientation-aware sky fill raised (`HemisphereLight 0.45π → 0.62π`, neutral-er
  tint; `AmbientLight 0.15π → 0.26π`) in `game/scene-setup.ts`, so deep powder reads
  low-contrast (bright with gentle shadows) the way real snow does under an open sky.
- **Near-white slope tint.** The per-vertex "wind crust" went from a strong grey-blue
  (`0.66,0.72,0.82` @ ≤0.6) to a barely-cool near-white (`0.93,0.95,0.99` @ ≤0.5)
  derived from the *smoothed* normals — it shapes without painting grey into the snow.
- **Snow-capped rocks.** `applyRockSnowColors` widens/saturates the up-facing snow
  band and the rock material drops to `metalness 0`, so rocks read as snow-covered
  stone instead of shiny grey crystals.
- **Temporary ski tracks — new `src/snowtracks.ts` (not an accumulation model).**
  `SnowTrails` carves faint grooves behind the skis that fade over a few seconds
  (reading as fresh snow settling back). It is **transient track feedback**, not
  snow building up — a real accumulation pass (a persistent low-res `SnowDepthField`
  fed into the terrain material) is a separate follow-up. Fixed instanced-quad
  ring-buffer (one draw call), terrain-aware, `prefers-reduced-motion`-aware, cleared
  on reset, and purely cosmetic (reads `snowman.position` only). Threaded through
  `GameState.snowTrails` (`scene-setup` → `main-loop` → `lifecycle`). Covered by
  `tests/snowtrails-tests.js` (`npm run test:snowtrails`).

### Rename `src/physics.ts` → `src/player-state.ts` (#178)
- The repo had two files named `physics.ts` at different levels: the top-level
  one (the typed per-frame `PlayerState` container + step/reset wiring) and the
  physics *math* kernel at `src/snowman/physics.ts`. The top-level file holds no
  physics math, so the shared name was confusing.
- Renamed it to `player-state.ts` (and the matching `tests/physics-state-tests.js`
  → `tests/player-state-tests.js` plus its `test:physics` script). Pure rename:
  all import specifiers, the contract-surface seam, and doc references were
  updated; the `snowman/physics.ts` kernel and the exported `Physics` API object
  are unchanged.

### Social sharing — desktop platform menu + screenshot card
- Fixes the original "Share Result" being useless for social on desktop. The
  native Web Share API was the only path, but on macOS/desktop the OS share sheet
  only lists system targets (AirDrop / Mail / Messages) — never social sites —
  and Messages often opened with an empty body. The native sheet is still used on
  mobile/touch (where it surfaces installed social apps), but desktop now gets an
  explicit menu of web share-intent links.
- `src/share.ts` additions:
  - `buildShareLinks(data)` — deterministic, URL-encoded web share-intent links
    for **X/Twitter, Facebook, LinkedIn, WhatsApp, Reddit, Telegram** (Facebook
    and LinkedIn carry only the URL per their policy; the rest carry the brag
    text too). `SHARE_PLATFORMS` drives the menu order/labels.
  - `prefersNativeShare()` — true only on touch/mobile (where `navigator.share`
    lists social apps and can file-share to Instagram), so desktop falls through
    to the explicit menu.
  - `shareImageFile(blob, data)` — shares a rendered run image via the native
    file-share sheet (the only way to reach Instagram, which has no web
    share-intent URL); returns `'unavailable'` so the caller can fall back to a
    download. `copyShareMessage(data)` backs the explicit "Copy link" action.
- New `src/share-card.ts` — the **screenshot + card overlay**: `captureGameFrame`
  re-renders the live frame and reads it back as a PNG (enabled by
  `preserveDrawingBuffer: true` on the renderer in `game/scene-setup.ts`), and
  `composeShareCard` draws it as the background of a 1080×1350 (Instagram-portrait)
  card with the time/branding overlaid. `buildShareCardBlob` + `downloadBlob`
  tie it together; everything degrades to a gradient card if capture is
  unavailable.
- New `src/ui/share-menu.ts` — the hybrid result-screen control: a primary
  **🔗 Share Result** button that calls the native sheet on mobile or toggles the
  per-platform menu (social links + **📸 Save image (Instagram)** + **🔗 Copy
  link**) on desktop. Every menu button stops `touchstart` propagation so
  `controls.ts`'s document-level `preventDefault` can't kill its synthesized
  click on mobile (same class of fix as #173). `course.ts` now receives the
  `renderer`/`camera` (via `CourseModule.init`) to feed frame capture.
- Tests: `tests/share-tests.js` extended to 54 checks (`buildShareLinks`,
  `prefersNativeShare`, `shareImageFile`, `copyShareMessage`, `formatRunSeconds`);
  `tests/verification/dom_smoke_test.js` updated for the menu UX (menu hidden →
  opens on click, six platforms present, Copy link copies a stable public link).
### Intro fly-over — cinematic mountain establishing shot at game start (#51)
- On the first real "Start Game" the camera now flies over the mountain before
  the run begins: a wide establishing shot high above the peak that sweeps down
  the course and settles into the gameplay chase pose. This turns the old blank
  ~1.8 s "Loading…" pause into a cinematic, in a new `src/intro.ts` module
  (`IntroModule.play`).
- **Camera-only, zero gameplay impact.** The fly-over runs its own short
  animation loop and renders the static scene; it never calls the physics kernel,
  the snowman stays seated at the start gate, and the run timer does not start
  until the fly-over hands off to the game loop. The no-input physics invariant is
  therefore untouched (and the verification harness is unchanged).
- **Skippable.** A "Skip ▶" button plus a pointer / Escape / Enter listener jumps
  straight to the gameplay pose; movement keys (arrows/WASD/Space/V) are left for
  the controls layer and never skip. The in-game HUD/buttons are hidden during the
  fly-over (`body.intro-active`) so the shot reads cleanly.
- **Automation- and motion-safe, by design.** The cinematic is skipped — and the
  original Loading/Get-Ready timing reproduced byte-for-byte — for the `?test=`
  browser suites (`window.isTestMode`), automated runs (`navigator.webdriver`,
  i.e. Playwright/Puppeteer), and `prefers-reduced-motion`. So every existing
  Node/browser/e2e test runs on the unchanged path (browser suite stays 87/0).
  `?intro=force` plays it under automation (manual QA); `?intro=off` disables it.
- **Tested without a browser.** The path math is plain-number Catmull-Rom (no
  three.js, no DOM) and the clock / animation-frame scheduler are injectable
  seams, so `tests/intro-tests.js` drives the whole fly-over to completion
  deterministically (endpoint interpolation, skip path, mid-flight skip, terrain
  clearance, single `onComplete`).

### Social sharing — "Share Result" on the finish screen (#157)
- New `src/share.ts` module: lightweight sharing of a finished run with no
  sign-in, backend, or per-platform SDK.
  - `buildResultShareData(time, isNewBest, href?)` builds deterministic share
    copy ("I finished SnowGlider in 42.13s…" / "New SnowGlider personal best:…").
  - `cleanShareUrl(href)` keeps shared links stable and public: it strips
    local-only query params (`?test=…`) and the hash, and collapses
    local/dev/`file:`/unparseable URLs to the canonical `https://snowglider.ai/`.
  - `shareResult(data)` uses the native Web Share API when available (from the
    button's user gesture) and falls back to `navigator.clipboard.writeText()`
    on absence or any non-cancel failure; a user-cancelled share sheet
    (`AbortError`) is respected (no clipboard write). It never rejects.
- The course result panel (`src/course.ts`) appends one **🔗 Share Result**
  button, so it appears only on a valid successful finish and is cleaned up with
  the panel on restart. The button label reflects the outcome (Shared / Link
  copied / unavailable) and a best-effort `share_result` Analytics event is
  logged through the existing `window.firebaseModules.logEvent` seam.
- Fixed a latent touch-binding bug surfaced by the nested button: the game-over
  `MutationObserver` in `src/controls.ts` selected `#gameOverOverlay button`
  (first descendant, depth-first), which would now match the nested Share button
  and misbind restart on touch devices. Switched to the child combinator
  `#gameOverOverlay > button` so it always targets the direct-child restart
  button.
- Tests: new `tests/share-tests.js` (`npm run test:share`, 31 checks) for copy
  formatting, URL cleanup, and the share/clipboard/Analytics outcomes; the
  `dom_smoke_test` now asserts the Share button appears only in finish panels and
  copies a stable public link; the controls test guards the restart/share
  touch-binding regression.

### Visible sky — gradient sky, atmospheric sky + sun, distance fog (#2)
- Replaced the flat `scene.background = Color(0x87CEEB)` (and no fog) with a
  graduated sky and matching horizon fog, in a new `src/sky.ts` module.
- **Tier 1 — gradient sky + fog (`Sky.applyGradientSky`, kept as a fallback):**
  a large `BackSide` dome whose vertex shader pins it to the far plane
  (`gl_Position.z = gl_Position.w`), so it behaves as a skybox: it never clips
  against the camera far plane and fills every pixel not covered by scene
  geometry. The gradient is evaluated per-pixel from the view direction so it
  tracks the chase camera's pitch.
- **Tier 2 — atmospheric sky + sun (`Sky.applyAtmosphericSky`, what the game
  uses):** the Preetham daylight model ported from three.js's
  `examples/jsm/objects/Sky.js`, inlined so it imports only bare `three` (a
  `three/addons/*` specifier would 404 on the verbatim-copied dist `?test=`
  pages). The sun direction is the scene's directional-light position, so the
  visible sun disc and the cast shadows agree. Scattering params lean slightly
  clearer than three's ACES demo because the project runs the legacy colour
  pipeline (no tone mapping); an `exposure` uniform stands in for
  `renderer.toneMappingExposure`.
- `scene.fog` is a linear fog tinted to the horizon colour, tuned to keep the
  gameplay area crisp (`near = 140`) and fade only distant terrain / the far
  peak (`far = 750`) so the slope no longer hard-cuts at the far plane.
- Purely visual: no physics, collision, scoring, or lighting changes (the
  directional light and its shadows are untouched).
- The exact sky look (turbidity / rayleigh / exposure / fog tint) was set under
  the legacy pipeline and is tunable — eyeball on-device and adjust the
  constants in `src/sky.ts` if needed.

### Skiing skill — parallel turns & hop turns (completes #48)
- Added the two remaining ski techniques from #48 (P1 of [`ROADMAP.md`](ROADMAP.md)),
  on top of the carve/skid/snowplow/tuck model: **parallel turns** and **hop turns**.
- **Parallel turn** — the mastery tier above a carve. Once a committed carve locks
  the edge fully in (`carveCharge > 0.85`, the `PARALLEL_LOCK` threshold), the
  always-on turn tax fades out so a perfectly-held turn is nearly free, and the HUD
  reads `🎿 Parallel`. The snowman draws its skis together and rolls them onto edge
  (angulation), visually distinct from the beginner snowplow wedge. The pose is
  cosmetic; the only physics change (tax relief) is confined to `carveCharge > 0.85`,
  so carve/skid feel below that — and the gating carve-vs-skid check — are unchanged.
- **Hop turn** — Jump **+** Left/Right while grounded performs a quick edge-set
  pivot instead of a straight jump: it snaps the heading ~0.4 rad toward the steer
  direction, scrubs ~18% of speed, gives a small pop, and lands you on a fresh edge
  committed to the new line (`carveCharge` reset). It trades speed for a sharper
  direction change than carving can give — the steep-terrain / tight-spot move.
  Plain Jump (no steer) is unchanged.
- Determinism preserved: both mechanics are gated behind steering or jump+steer
  input, so no-input coasting stays byte-for-byte identical to the frozen baseline.
  The verification harness gains two **gating** checks — a held committed carve must
  reach the `parallel` tier, and a hop turn must pivot far harder than a plain steer
  frame *and* scrub speed. `npm test` (incl. verify + contract) and the 87-test
  browser suite stay green.

### Skiing skill — carve vs. skid speed trade-off (#48 / #54)
- Deepened the ski-technique model (P1 of [`ROADMAP.md`](ROADMAP.md)) from the
  intentionally-thin #56 first pass into a real speed-management trade-off: a
  committed carve holds speed, while panic-steering (reversing the edge or
  yanking a fresh one) scrubs it.
- Added a `carveCharge` edge-engagement state that builds while the player holds
  one steering direction (~0.66 s to lock in) and collapses on any reversal; the
  edge wash-out scales down with it, plus a small always-on turn tax so
  straight-lining stays the fastest line. The HUD `technique` now reads `carve`
  only once the edge is locked, otherwise `skid`.
- No-input coasting stays byte-for-byte identical to the frozen baseline (the
  load-bearing verification invariant). The verification harness's old
  terrain-dependent "turn vs. coast" diagnostic is replaced by a **gating**
  carve-vs-skid check: linked carves must finish meaningfully faster (>12%;
  measured ≈40%) than chatter-skidding the same fall line.

### Gameplay
- Large exposed rocks now participate in collision detection with a distinct rock
  crash reason, while small half-buried stones remain decorative terrain detail.
- Rock collision data is returned from terrain generation and threaded through the
  typed physics wrapper so the behavior lands cleanly after the TypeScript
  migration stack.
- Collidable rocks are kept off the central ski line (`|x| < 5`) and the spawn
  pocket (within 10u of the start) so the unseeded random placement can never wall
  off the run or crash the player on spawn; decorative rocks still render anywhere.

### Honest full-source coverage — Node + browser merged (#122)
- `npm run test:coverage` now runs c8 with `--all --src src`, so the Node and
  verification suites count every migrated `src/` file instead of only the ones
  Node tests `import`.
- The browser suite collects Chromium V8 coverage (`BROWSER_COVERAGE=1` →
  `tests/coverage/browser-coverage.js`) and attributes it back to `src/*.ts` via
  Vite's inline source maps. `tests/coverage/merge-lcov.js` line-merges that with
  the c8 LCOV into a single `coverage/lcov.info` (`npm run test:coverage:all` runs
  the whole pipeline; CI runs it across the existing test/browser steps).
- Line-level merge is deliberate: c8 instruments Node's type-stripped `.ts` while
  Vite instruments its esbuild output, so the two emit different statement
  structures for the same file; an Istanbul-object merge would mis-attribute hits.
- Net effect: browser-only modules (snowglider, course, effects, main, the boot
  and start-menu modules) and the auth/scores browser suites now report real
  coverage instead of `0%`; the merged report rose from ~28% (Node-only) to ~76%.
  Coverage stays informational and non-gating (`fail_ci_if_error: false`, no
  threshold); the Codecov badge is re-enabled now that the denominator is honest.

### TypeScript migration — Phase 2 (conversion) complete (#84)
- Every game module is now an ES module that imports `three` from npm (the CDN
  UMD global is gone) and imports the others directly. The final classic module
  `audio.js` was converted, and the last consumers reading it as a global — the
  boot script-loader (`src/boot/script-loader.js`) and the start menu
  (`src/ui/start-menu.js`) — became ES modules that `import { AudioModule }`.
- **All per-module `window.*` namespace bridges are retired** (`THREE`,
  `Avalanche`, `Camera`, `Controls`, `CourseModule`, `EffectsModule`,
  `Snow`/`Utils`, `Snowman`, `Mountains`, `Trees`, the `getTerrainHeight*`
  samplers, and finally `AudioModule`). Remaining `window.*` handles are
  deliberate boot/auth/test seams, not module-namespace bridges.
- Build, lint, `tsc --noEmit`, the Node suite, and the puppeteer browser suite
  stay green; the Vite bundle and `CNAME`/Pages artifact are unchanged.

### Onboarding / start screen
- **Self-updating build badge.** The hand-maintained `build-id` meta (stuck at
  `2025.10.06-mobile-audio-v3`) is now a `dev` placeholder that the new
  `inject-build-id` Vite plugin rewrites to the actual build timestamp at
  serve/build time — so it can never go stale again. The badge also moved off the
  primary "Start Game" CTA into an unobtrusive footer (`#buildBadge`).
- **Refreshed copy** for the description and About panel to match the shipped
  game (checkpoints, split times, ghost racing, the avalanche chase) instead of
  the old "go downhill, avoid trees" framing; removed a stale `TODO` comment.
- **Touch-controls note** added below the keyboard controls guide.
- **Global Top Times preview** on the start screen (`#startLeaderboard`),
  populated from `ScoresModule.getLeaderboard()` once scores load; hidden when no
  leaderboard is available (file:// / localhost / offline).
- **Optional sign-in** surfaced on the start screen: the existing
  `#authContainer` (login ↔ profile, managed by `auth.js`) is lifted above the
  start overlay via a `body.start-screen-active` class, plus a hint pointing to
  it. No auth wiring is duplicated — the start menu only reads auth/score state.

### Documentation
- Added [`ARCHITECTURE.md`](ARCHITECTURE.md) and [`PHYSICS.md`](PHYSICS.md);
  folded the `docs/` implementation and audio reports into this changelog.

---

## Skill & Structure layer — gates, ski technique, avalanche drama, ghost racing (#56)

The roadmap's top recommendation: turn a pleasant Three.js snowman demo into a
game with skill, tension, and a reason to replay — shipped *before* more content.

**Files:** new `course.js` (~560 lines) and `effects.js` (~190 lines); modified
`snowman.js`, `snowglider.js`, `index.html`. No new dependencies, no build step,
no changes to the Firebase/auth/audio/scores subsystems.

### Added — a legible, timed course (`course.js`)
- **Checkpoint gates** at `z = -60, -105, -150` plus a gold **finish arch** at
  `z = -195`. Gates are **purely decorative — they never collide**, so they can't
  fight the tree-collision system.
- **Progress bar + "m to finish"** HUD (1 world unit = 1 m, ~180 m course).
- **Live split times** at each checkpoint with ±delta vs. your best split
  (green/red), and a **result screen** with total time, medal, improvement line,
  and a per-checkpoint split table.

### Added — ghost racing & progression (`course.js`)
- Your best run's trajectory is recorded (~20 Hz) and replayed as a translucent
  blue **ghost**, with an AHEAD/BEHIND-by-seconds readout at your current depth.
- **Medals** relative to your own pace (first descent / new record / silver within
  +10% / bronze within +25% / finished) — robust without a hand-tuned global par.
- Best splits (`snowgliderBestSplits`) and the ghost (`snowgliderGhost`) persist to
  `localStorage`, committed **only when a run beats the stored best**. Complements,
  and does not change, the existing `snowgliderBestTime` flow.

### Changed — skiing skill, not just steering (`snowman.js`)
- **Snowplow brake (Down):** decelerates along the actual direction of travel,
  shedding real speed while granting tighter, planted turns; skis form a wedge.
- **Carve vs. skid (Left/Right):** smooth turns hold speed; hard turns at speed
  wash the edges out and scrub speed, scaled by speed and grip.
- **Tuck (Up, no steer):** least friction, most speed, least control.
- No keys added or remapped. See [`PHYSICS.md` §3](PHYSICS.md) for the model.

### Added — avalanche telegraphing & game feel (`effects.js`)
- Red **warning banner** (escalates to "RIGHT BEHIND YOU!"), a **danger meter**
  showing metres behind you, a red **vignette**, and **camera shake** that all
  scale with proximity — driven by the avalanche system's existing
  `getClosestDistance()`/`active`, so `avalanche.js` was unchanged.
- **Speed-based FOV** (75°→88°) and landing/proximity camera shake. All motion
  respects `prefers-reduced-motion`.

### Design note — the test-safe physics seam
The ski-technique model is layered so that **with no steering/brake input the
grounded physics is byte-for-byte identical to the original**, preserving the
existing test suite. This is verified, not assumed:
`tests/verification/physics_invariant_harness.js` reports max abs trajectory
difference `0` for the coasting case and gates its exit code on it. See
[`PHYSICS.md` §6](PHYSICS.md).

### Verification
- Node regression suite **31/31** (terrain 7, physics 6, regression 5,
  tree-collision 3, avalanche 10), before and after.
- Physics-invariant harness: coasting identical; snowplow brakes to a near-stop;
  edge scrub active under steering.
- DOM smoke test **16/16** (jsdom + mocked THREE): both modules build their DOM,
  the per-frame loop runs, every checkpoint and the finish are reached, ghost and
  splits persist, and a faster second run is reported as a new record.
- Puppeteer suite **51/51** against the integrated game.

### Deliberately out of scope (follow-ups)
Ski snow-trails, a day→night skybox and weather, a "Yeti" chaser, arcade
power-ups, and the AI-coach / natural-language course ideas.

---

## Audio

SnowGlider now has two independent audio subsystems: **background music** (a
single track on a native HTML5 `<audio>` element — see below) and, new in #158,
**procedural sound effects** (`src/sfx.ts`). Music has a long, troubled history
across three implementations and is currently the **simplified native HTML5**
implementation; the `AUDIO_ENABLED` flag in [`src/audio.ts`](../src/audio.ts) gates
it, and `CLAUDE.md` documents the operational guidance for re-enabling/testing on
mobile.

### Procedural sound effects (#158, Jun 2026)
A new `src/sfx.ts` engine adds the long-open "sound effects beyond music" item:
wind/whoosh that scales with speed, a ski-edge swish keyed off the carving
technique, an avalanche rumble that crescendos as the slide closes in, and
jump/land/crash/finish one-shots. Every effect is **synthesised at runtime** from
Web Audio oscillators + filtered noise, so it ships **zero binary assets**.

Deliberately separate from the music and from the THREE.Audio/Howler approaches
that caused the failures below: effects need low-latency, overlapping one-shots,
which raw Web Audio handles well and HTML5 `<audio>` does badly. The
`AudioContext` is created/resumed only inside the start/restart-button gesture
(`Sfx.unlock()`) — the thing modern mobile actually requires — and the single
mute button now governs both subsystems (shared `snowgliderMuted` key). It is
inert without Web Audio (Node/jsdom) and gated off under automation unless a test
opts in (`window.testHooks.sfxEnabled`), mirroring `debris`/`intro`, so the
physics-invariant harness and every existing suite keep their byte-identical,
music-only path. Tests: `npm run test:sfx` (27 headless unit assertions on the
exported gain-mapping pure functions + the defensive no-op/mute behaviour) plus a
live-`AudioContext` section in the browser audio suite. **iOS silent-switch and
real-device mobile playback are not yet verified** — same caveat as the music.

### Simplified native HTML5 audio (Jan 2026)
A deliberate rewrite to the simplest thing that works: native `<audio>`, no
library. **182 lines** (down from 734), a single track (`drum_loop`), two state
variables (`muted`, `initialized`), no pre-loading (loads on first play), no
visibility-change handling (the browser manages it). Howler.js and its CDN tag
were removed, along with the conflicting `initAudioContext()` in `index.html`.
Automated audio tests updated to the simplified API: **19/19 passing**. Remaining:
manual verification on real iOS/Android devices.

### Audio disabled on main — `ccdbad4` (Jan 26 2026)
After ~10 months and 8+ fix attempts, audio was intentionally disabled on `main`
(`AUDIO_ENABLED = false`, all public methods early-exit) while the approach was
reconsidered — which led to the simplified rewrite above.

### Howler.js migration — `88ee638` (Nov 23 2025)
Migrated from THREE.Audio to Howler.js for better mobile/iOS handling (automatic
unlock, HTML5-audio fallback, `onplayerror`/`onloaderror`). Public `AudioModule`
API kept stable; `addAudioListener()` became a no-op. **It did not solve the
problems** — see root-cause notes below.

### Initial Three.js audio — `1e3bf97` (Apr 2025)
First implementation using `THREE.AudioListener`/`AudioLoader`/`Audio`.

### Why it kept failing (root-cause notes, kept for whoever re-enables audio)
- **THREE.Audio:** thin Web-Audio wrapper with no mobile-quirk handling; required
  manual `AudioContext.resume()` at exactly the right time; no HTML5 fallback.
  Mobile contexts suspended and wouldn't reliably resume; no reliable iOS silent-
  switch detection; inconsistent autoplay-policy enforcement; flag sprawl.
- **Howler.js:** `html5: true` (needed for iOS) raised latency → audible lag;
  Howler's own `AudioContext` fought the page's temporary unlock context; pre-load
  vs. lazy-load race conditions; visibility-change resume sometimes failed silently
  with no retry. Code grew to 734 lines with overlapping flags.
- **Takeaway / current approach:** the simplest native implementation (Option 1)
  was chosen over Tone.js or raw Web Audio. When re-enabling, test thoroughly on
  iOS Safari (silent switch on/off), Android Chrome, and desktop, and verify the
  unlock happens inside a user gesture.

### References
- Howler.js: https://howlerjs.com/ · https://github.com/goldfire/howler.js
- Autoplay policy: https://developer.chrome.com/blog/autoplay/
- Web Audio API (MDN): https://developer.mozilla.org/en-US/docs/Web/API/Web_Audio_API

---

## Earlier improvements

Foundational work that predates the structured entries above, consolidated here
from the README. Audio-related items live in the [Audio](#audio) section.

### Gameplay, terrain & effects
- Avalanche system: snow boulders triggered when traveling far enough downhill,
  with physics simulation and burial detection (game over on collision).
- Converted the terrain from a groomed ski run to a natural backcountry mountain;
  distributed trees and rocks across the whole mountain; strengthened the downhill
  gradient for a consistent skiing experience.
- Fixed tree-collision detection in the extended terrain areas.
- Enhanced the snow particle effects.

### Camera
- Improved camera tracking with smooth transitions.

### Auth & leaderboard
- Added Firebase authentication and a user account system; a global leaderboard
  with the top 10 player times; and automatic score syncing between `localStorage`
  and Firebase.
- Split scoring/leaderboard into a separate `scores.js` module, with clearer
  separation of concerns and backward-compatible interfaces.
- Hardened error handling and Firebase service-availability management.
- Mobile auth: improved Chrome popup handling, popup-blocked / cancellation
  recovery with automatic retry, an optimized mobile auth flow, responsive visual
  feedback, and a debug overlay (`?debug=auth`).

### Mobile & controls
- Mobile-friendly touch controls with on-screen visual indicators; an adaptive
  layout for screen size / orientation; and automatic mobile-device detection.

### UI
- Collapsible Game Controls panel matching the Game Stats panel; consistent
  left/right swipe gestures to collapse panels; and cross-device fixes for the
  collapsible panels.

### Code structure & testing
- Renamed `utils.js` → `snow.js`; extracted tree logic into `trees.js`; separated
  the snowman into its own module.
- Added comprehensive test hooks for verifying game mechanics.
