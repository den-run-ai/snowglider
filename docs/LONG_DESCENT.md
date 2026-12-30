# Long run to the lake

A player who finishes a run is offered a longer one. "Ski on to the lake" on
the result sheet starts the same level again on a 340 m course instead of
180 m. The run does not end at the finish arch: it continues through thinning
forest into rolling meadows with a creek and boulder gardens, between cabins,
and finishes on the frozen lake. The lower half is harder than open snow on
every level, and it tightens from Bunny to Expert.

The long run is **unranked**. It cannot write a best time, a board entry, a
ghost, a distance mark or a Daily Mountain result, and the classic times and
boards stay exactly as they were. It appears in no menu. The start screen is
unchanged, and a player who has not finished a run does not meet it. Its
address is `?descent=long`. With the flag absent the game is unchanged.

This is the first stage of a larger plan ("a mountain you travel down"). The
pure plan lives in `src/descent.ts`; the wiring reads it wherever the game
previously assumed the 180 m course.

## How a player reaches it

- **From a finish.** The result sheet of a finished run shows one link above
  the level picker: "Ski on to the lake", with the caption "Bonus run · 340 m ·
  harder · not ranked". A click rebuilds the scene as the long run on the level
  picked on the sheet and starts the run. The page is not reloaded.
- **Who is offered it.** A finished regular run with a plausible time,
  including a run opened from a friend's link. A crash, a Daily Mountain and a
  `?seed=` practice run are offered nothing.
- **The way back.** Every result of a long run shows "Back to the classic run"
  (caption "180 m · ranked"). After a finish it sits above the level picker.
  After a crash it sits with the other run options behind "Share & more".
- **Staying.** Restart and a level change on the sheet keep the course the
  player is on, long or classic.
- **At the start.** A long run shows "Long run · 340 m to the lake · not
  ranked" once, on the line the split times use. On a narrow screen the note is
  one shorter line under the folded panels. A restart on the same course does
  not repeat it.
- **By address.** `https://snowglider.ai/?descent=long`, or locally `npm start`
  and `http://localhost:8080/?descent=long`. Add
  `&play=bunny|blue|black|expert` for a level, and `&eztrees=1` for pictures of
  what a player sees (see CLAUDE.md).

`src/ui/long-run-offer.ts` holds the rules and the link. `courseUrl()` builds
both addresses from the current one: it sets `play` and sets or removes
`descent`, drops whatever names another run (`daily`, `level`, `cv`, `pv`,
`beat`, `seed`, `via`, `target`, `runv`) and keeps every other parameter. The
link carries that address, so it also opens in a new tab. A plain click calls
`replaceScene()` in `src/snowglider.ts`, the same in-place scene swap the Daily
Mountain card uses.

The flag is honoured only when the address holds exactly one `descent=long`.
It is ignored, and the ordinary course is built, when:

- the link is a Daily Mountain link or a shared invitation;
- the page runs an in-page test suite (`?test=`);
- the value is repeated or is anything other than `long`.

By address it combines with a practice seed: `?seed=123&descent=long` skis the
long course on that practice world. The link on the result sheet never does.

## What the player skis

| Stretch | z | Length | State |
|---|---|---:|---|
| Summit ridge | above the start | 120 m planned | not built |
| Chute | above the start | 100 m planned | not built |
| Forest | −15 … −200 | 185 m | today's course, unchanged |
| Meadows | −200 … −300 | 100 m | built |
| Run-out | −300 … −342 | 42 m | built |
| Frozen lake | −342 … −355 | 13 m | built |

The start gate is at z = −15 and the finish arch at z = −355, on the ice.
There are five checkpoint gates: today's three (−60, −105, −150), the old
finish line (−195) and one between the first cabins (−312).

- **Forest.** Identical to the canonical course: same height field, same trees
  and rocks in the same order, same jumps. The old finish line is a gate.
- **Meadows.** The forest thins out over the first 40 m and the ground opens
  into rolling snow, 100 m long. The racing line swings twice, and boulder
  gardens cross it: bands of boulders whose gaps the rider picks between, as
  between trees. A frozen creek crosses at z ≈ −262. How far the line swings
  and how tight the gardens are depends on the level (see the lower course).
- **Creek.** Its shape depends on the level, and it never runs uphill on any
  of them, so a rider who does not hop it cannot be trapped:

  | Level | Creek | Shape |
  |---|---|---|
  | Bunny (no jump) | swale | 0.35 m deep, gentle on both banks |
  | Blue | dip | 0.5 m deep, a short near bank |
  | Black, Expert | gully | 1.1 m deep, a steep near bank to hop and a long far side |

- **Run-out.** Six cabins flank a street that runs down to the shore. The
  street narrows by level. A cabin is solid: hitting one ends the run ("You hit
  a cabin!").
- **Lake.** The last 13 m are on the ice. Slow riders glide: the ice has a
  tenth of the snow's friction at 2 m/s or less, rising to the snow's friction
  at 6 m/s, so a coasting rider reaches the line and a fast one is not slung
  across it. The ice also never holds a rider. Whatever the rider does, the
  speed toward the line does not fall below 1.5 m/s (`ICE_GLIDE_SPEED`), so
  braking on the lake slows a run and cannot strand it. At that speed the 13 m
  take about nine seconds.

### The lower course by level

`LOWER_COURSES` in `src/descent.ts` holds one row per level. From Bunny to
Expert each value tightens or holds, and `tests/descent-tests.js` checks that
order.

| | Bunny | Blue | Black | Expert |
|---|---:|---:|---:|---:|
| Creek | swale | dip | gully | gully |
| Swing of the line | 6 m | 8 m | 11 m | 12 m |
| Boulder gardens | 1 | 2 | 3 | 3 |
| Boulders on each side of the line in a garden | 3 | 4 | 4 | 5 |
| Spacing of a garden's boulders | 12 m | 10 m | 9 m | 8 m |
| Free snow from the line to the nearest boulder's edge | 5 m | 3.5 m | 3 m | 2.5 m |
| Single boulders between the gardens | 4 | 5 | 6 | 6 |
| Free snow from the line to the nearest cabin | 10 m | 7.5 m | 6 m | 5 m |
| Boulders on the canonical world | 10 | 19 | 27 | 31 |

- A garden is a band across the fall line. Its boulders step outward from the
  line on both sides, each up to 5 m up or down the slope of the band's centre.
  The gap on the line is the widest one.
- Gardens stand at z = −230 (one), at −224 and −289 (two), or at −218, −240
  and −289 (three). Every second garden is shifted by half a spacing, so one
  garden's gaps face the next one's boulders.
- The creek's approach and landing are kept clear on every level.
- The street is narrowed by moving each cabin toward the line.

Measured on the built canonical world, before and after the lower course was
scaled by level (a one-off script, not part of the suite). A path here keeps a
fixed distance from the line all the way down a stretch. Free room is measured
from the built line to each obstacle's collision circle, so it differs a little
from the plan's figures above.

| | Before | Bunny | Blue | Black | Expert |
|---|---:|---:|---:|---:|---:|
| Paths within 12 m of the line that meet a boulder in the meadows | 0% | 35% | 49% | 52% | 56% |
| Least free room beside the line in the meadows | | 5.9 m | 4.0 m | 2.9 m | 2.9 m |
| Free room beside the line in the cabin street | 13.4 m | 9.7 m | 7.2 m | 5.7 m | 4.7 m |

Before, the lower half was the same open snow on every level apart from the
creek, with every boulder at least 8 m from the line. It is still easier than
the forest, where the tightest spot leaves 0.6 m and 80 to 95% of such paths
meet a tree or a rock. Open ground is skied faster, so it leaves more room.

The lane's grade below the seam averages 0.117 (0.088 to 0.160 across the
rollers). The last 45 m of today's forest average 0.138. The drop is fixed by
the canonical field at the seam (y ≈ −20) and the scenery's lake (y = −36.55).

## Terrain

The canonical height field and the canonical mesh grid are not edited.

- **A second sheet.** `plan.sheet` is a 151 × 91 grid with the canonical 2 m
  spacing, from z = −200 to z = −380. Its first row is the canonical sheet's
  bottom row, so the two sheets share their edge vertices exactly.
- **The seam.** Below the seam the height is
  `canonical + (design − canonical) · w`, where `w` is a smootherstep of the
  distance below the seam over 40 m. `w` and its slope are zero on the seam, so
  the join is continuous in height and in slope. The seam row also copies the
  canonical row's normals and vertex colours, so lighting does not show it.
- **One height field.** `lowerSheetCorner()` in `src/mountains/terrain.ts` is
  the only source of the added sheet's vertex heights. The mesh
  (`src/mountains/descent-ground.ts`) reads it for every vertex, and
  `getTerrainHeight()` interpolates the same corners with the same triangle
  split. This is the canonical sheet's contract, repeated.
- **Shape.** The sheet is a fan-shaped apron. Its flanks and lower edge fall
  below the valley floor and it dips below the lake ice inside a finish bay
  (|x| ≤ 48, z ≤ −335) that lies inside the scenery's lake for every seed. The
  surface a rider stands on is the higher of the sheet and that level: lake ice
  in the bay, valley floor elsewhere. The valley floor and lake stay in place.
  During the preview, the east lodge and its baked shadow move from z = −339
  to z = −400, beyond the lower sheet. All scenery lodges stay clear of the run.
- **Off by default.** With no active descent every sampler takes the canonical
  path. `tests/descent-world-tests.js` checks that the canonical sheet's
  vertices are byte-identical with the preview on and off.

## What reads the active course

`setActiveDescent(plan)` is called in `game/scene-setup.ts` before the terrain
is built, and cleared (`null`) for every ordinary scene.

| Reader | Where | With a descent active |
|---|---|---|
| Finish trigger | `src/snowman/collision.ts` | ends the run at `plan.finishZ` |
| Gates, splits, HUD distance and bar, crash recap | `src/course.ts`, `src/ui/run-progress.ts` | the plan's gates, finish and length |
| Gameplay height sampling | `src/mountains/terrain.ts` | continues below z = −200 |
| Ground mesh, cabins | `src/mountains/descent-ground.ts` | added to the scene |
| Trees and rocks, collision arrays | `src/mountains/trees.ts`, `rocks.ts`, `terrain-mesh.ts` | appended after the canonical ones |
| Avalanche start and end | `src/game/main-loop.ts` | see below |
| Friction on the ice | `src/snowman/physics.ts` | scaled on the bay ice only, with a least speed toward the line |
| Result sheet link | `src/ui/long-run-offer.ts`, `src/ui/result-overlay.ts` | "Back to the classic run" instead of the offer |
| Start note | `src/snowglider.ts`, `src/course.ts` | shown once when the built scene's first run starts |
| Run events | `src/run-telemetry.ts` | `course: long` |
| Snow-depth field | `src/game/scene-setup.ts` | stretched to z = −400 at the same cell size |
| EZ-tree detail | `src/mountains/trees.ts` | full detail within 16 m of the lane below the seam |

The camera, snow tracks, effects and sound follow the rider and the sampled
ground and needed no change. Teardown needed none: the added meshes are in the
scene that the existing sweep disposes.

## Unranked, and what sharing does

A long run reuses the existing practice mechanism instead of a parallel one.
`configureDailySession()` marks the world as practice when the flag is active,
so `getRunStamp().practice` is true for the whole run. Everything that already
refuses a practice run refuses a long run:

- `ScoresModule.saveScore` / `recordScore` return `invalid`: no account best,
  no board write, no queued save.
- No device best, ghost, split or distance mark is stored.
- Daily Mountain credit is impossible: the flag is ignored on a Daily link.
- No outfit piece is earned (`src/ui/outfit-picker.ts` counts no practice run).
- Analytics report the run as `run_mode: practice`, `score_eligible: false`
  and `course: long`. A classic run reports `course: classic`. The parameter
  needs one more custom dimension on the GA4 property (see
  [`ANALYTICS.md`](ANALYTICS.md)).

The result screen says "Lake finish!" and "Long run to the lake. Not ranked:
your classic times and boards are unchanged."

**Sharing drops the flag.** A share link is rebuilt from the run, not from the
address bar, so it never contains `descent`. A long run on the canonical world
also shares no seed and no time to beat: the link opens the ordinary game. A
long run on a `?seed=` world shares that seed, as a practice world on the
ordinary 180 m course. Play again and a level change keep the flag. Only "Back
to the classic run" removes it.

## Avalanche

Bunny has no avalanche. On the other levels:

- A slide breaks loose only in a stretch that allows it. Today that is the
  forest; the chute will allow it when it is built.
- Canonically a slide the rider outruns lives until the finish. On the long
  course it follows the rider out of the forest, then ends when the rider is
  more than 45 m ahead of it below z = −225, and ends unconditionally below
  z = −300. No slide reaches the cabins.
- The trigger is re-armed where the slide ends, but no new slide starts in the
  meadows, the run-out or on the lake.

A rider slow enough to be caught just before today's finish can be buried in
the upper meadows instead. The finish line no longer saves them.

## Obstacles and determinism

`descentObstacles(plan, worldSeed, forestLane)` places the added trees and
boulders from a private generator keyed on the world seed. It draws nothing
from `Math.random` or from the canonical named streams, and the canonical
trees and rocks keep their order as an unchanged prefix of the collision
arrays.

- **Trees:** about 32 on the canonical world, all above z = −240 and within
  |x| ≤ 78. Trees are drawn in 80 m forest chunks, and a new chunk costs draw
  calls for every tree part in the colour and the shadow pass. These bounds
  keep the added trees inside chunks the canonical forest already fills.
- **Boulders:** 10, 19, 27 and 31 on the canonical world from Bunny to
  Expert, merged into one batch. Each keeps its edge at least the level's free
  room from the line. As on today's course, only those of size 1.25 or more
  are hazards (7, 19, 27 and 30); the smaller ones are detail.
- **Cabins:** one merged, vertex-coloured mesh. Each cabin has a grid of six
  circle colliders in the rock list, marked `kind: 'cabin'`, that covers its
  whole footprint and stands no more than 0.75 m outside a wall. Only these six
  playable cabins contribute colliders.

Mesh construction is wrapped in `withPrivateThreeRandom()`.

## Measurements

### Rendering cost

Chromium with software GL, 1280 × 720, Blue, Follow camera looking downhill,
rider held still, avalanche suppressed, `Math.random` seeded. Measured by
`tests/e2e/long-descent.spec.ts`. Each cell is classic → long.

Stylized forest (automation default):

| View | Draw calls | Triangles | Geometries | Textures | Programs |
|---|---:|---:|---:|---:|---:|
| Start (z = −15) | 260 → 282 | 253,026 → 304,848 | 208 → 230 | 22 → 24 | 29 → 30 |
| Mid forest (z = −100) | 165 → 187 | 171,602 → 223,424 | | 23 → 25 | |
| Low forest (z = −180) | 116 → 138 | 134,198 → 186,020 | | 23 → 25 | |
| Meadows (z = −235) | 120 | 142,260 | | 25 | |
| Run-out (z = −300) | 101 | 66,840 | | 25 | |

Player forest (`?eztrees=1`):

| View | Draw calls | Triangles | Geometries | Textures | Programs |
|---|---:|---:|---:|---:|---:|
| Start (z = −15) | 310 → 338 | 426,480 → 507,442 | 281 → 309 | 22 → 24 | 29 → 30 |
| Mid forest (z = −100) | 193 → 221 | 271,084 → 352,046 | | 23 → 25 | |
| Low forest (z = −180) | 119 → 148 | 136,082 → 213,770 | | 23 → 25 | |
| Meadows (z = −235) | 124 | 161,434 | | 25 | |
| Run-out (z = −300) | 101 | 66,846 | | 25 | |

The added sheet is 27,000 triangles, drawn in the colour and the shadow pass;
the rest is two gates (nine draw calls and one banner texture each), the trees,
the boulder batch and the cabins. The boulders are one batch on every level, so
more of them add triangles and no draw call: scaling the lower course changed
a level's scene by at most about 3,100 triangles. The long run stays inside
the classic ceilings of `tests/e2e/perf-budget.spec.ts` for draw calls,
geometries, textures and programs. One margin is thin:

- Stylized-forest textures reach 25 below the start, exactly the classic
  ceiling.

The spec bounds each counter's difference from the classic run, measured in
the same session, instead of repeating the absolute ceilings.

These counters are not device frame times. The long run has not been run on a
phone.

### Finish times

`npm run test:floor -- --descent=long`: 60 seeds per level and policy, the
level's real tuning and avalanche, trees and rocks cleared. Seconds,
min / median / p95 / max. Measured on physics v7, with the reshaped Black and
Expert valley above the old finish.

| Level | Policy | Finished | Time | Classic median |
|---|---|---:|---|---:|
| Bunny | tuck | 60/60 | 66.43 / 66.75 / 67.03 / 67.12 | 33.33 |
| Blue | tuck | 60/60 | 43.90 / 44.25 / 44.45 / 44.55 | 21.97 |
| Blue | one jump | 60/60 | 44.92 / 45.25 / 45.48 / 45.52 | 22.98 |
| Blue | chained jumps | 60/60 | 53.88 / 53.88 / 54.83 / 54.83 | 24.77 |
| Black | tuck | 60/60 | 35.38 / 35.55 / 35.73 / 35.78 | 20.65 |
| Black | one jump | 60/60 | 36.62 / 36.80 / 36.97 / 37.02 | 21.88 |
| Black | chained jumps | 0/60 | buried by the slide | also 0/60 |
| Expert | tuck | 60/60 | 35.97 / 36.18 / 36.37 / 36.42 | 21.50 |
| Expert | one jump | 0/60 | crashes on a landing | also 0/60 |
| Expert | chained jumps | 0/60 | crashes on a landing | also 0/60 |

Measured before physics v7, against the earlier course, which had one line
for every level: Bunny's gentler swing is 0.7 s faster, Blue is unchanged, and
the wider swings cost Black 0.5 s and Expert 1.0 s. The harness clears the boulders, so these times
do not show the gardens.

A rider who steers without tucking finishes on every level, with the avalanche
off: 334 s on Bunny, 238 s on Blue, 215 s on Black and 214 s on Expert
(medians of six). Coasting is slow on the classic course too: a Bunny coaster
needs more than 100 s for 180 m.

The two Expert riders that jump without steering crash on a landing at
`z = -44`, where they come down off the line on a valley wall. That is in the
classic part of the run and happens on the classic course too since physics v7
([PHYSICS.md §2.4](PHYSICS.md#24-the-valley-of-the-winding-levels-physics-v7)).

`tests/descent-world-tests.js` runs a cautious rider through the real trees,
rocks, cabins and avalanche, ten seeds per level:

| Level | Finished | Time (min / median / max) |
|---|---:|---|
| Bunny | 10/10 | 68.1 / 68.3 / 68.5 |
| Blue | 10/10 | 48.0 / 48.2 / 48.5 |
| Black | 10/10 | 53.6 / 53.6 / 53.6 |
| Expert | 9/10 | 43.8 / 43.9 / 43.9 |

The one Expert loss is a burial at z = −113, inside today's forest. No run was
lost on the added ground. The same suite sends a rider who holds Brake from
the shore across the lake on every level and checks that the run ends at the
line.

## Tests

| Suite | Covers |
|---|---|
| `tests/descent-tests.js` | The pure plan: flag parsing, stretches, gates, seam continuity, slope limits, creek shapes, the lower course's order from Bunny to Expert, ice and the least glide speed, cabins, slide rules, seeded obstacles |
| `tests/descent-world-tests.js` | Real headless builds per level: flag-off layout fingerprint, canonical sheet byte-identical, one height field for mesh and gameplay, watertight seam, grounded trees and cabins, no new forest chunk, cabin crash, whole-course riders, a braking rider crossing the lake |
| `tests/descent-session-tests.js` | Flag gating, practice stamp, a refused save with a positive control, no Daily credit, share links, course layout swap and restore, crash recap, result copy, the start note, the `course` label, the two course addresses |
| `tests/long-run-offer-tests.js` | Who is offered what, the wording, the address rules, the link's plain and modified clicks, disposal, the start note's automation gate |
| `tests/result-overlay-tests.js` | The link on the real result sheet: placement, the level it follows, the cases that show nothing, the way back after a finish and a crash, no save |
| `tests/e2e/long-descent.spec.ts` | In a browser: course length, HUD distance, the old finish is a gate, a finish on the ice, the unranked result, share links, the unchanged ordinary address, the offer and the way back without a reload, and the rendering counters |
| `npm run test:floor -- --descent=long` | Finish-time distributions per level |

## Judgement calls

- **340 m, not longer.** The scenery's lake fixes where the run can end. Moving
  the valley backdrop would have changed the canonical render scenarios.
- **Five gates.** Each gate costs nine draw calls and a texture. The meadows
  have none, which keeps the stylized forest at the texture ceiling.
- **Trees only above z = −240.** The lower meadows and the village are open
  snow with boulders. Trees there would open new forest chunks.
- **The creek never runs uphill.** A creek with a real far bank trapped slow
  riders. The Black and Expert gully keeps a steep near bank to hop.
- **One physics hook.** The ice glide is a change to the kernel
  (`src/snowman/physics.ts`). It is inactive unless a descent is active and
  the rider is on the bay ice, so canonical trajectories are unchanged.
- **A least speed, not a push.** The lake is level, so a rider who braked on
  it used to stay there. A gentle push toward the line cannot beat a held
  Brake, so the ice sets a floor on the speed toward the line instead.
- **Offered after a finish, not in the menu.** The start screen already
  carries the level picker, the Daily Mountain and the outfit. The long run is
  a reward a finisher finds, and one link on a sheet the player is already
  reading.
- **One link, both ways.** The same element is the offer on a classic result
  and the way back on a long one, so the sheet never grows by more than a row.
- **Boulder gardens, not more trees.** Trees below z = −240 would open new
  forest chunks. Boulders are one batch on every level.
- **The start note uses the split line.** A centred message would cover the
  rider at the moment the run starts. The note is skipped under automation
  unless a test sets `window.testHooks.longRunNoteEnabled`.
- **Analytics.** A long run stays a practice run (`run_mode: practice`). The
  `course` label tells it from a `?seed=` practice run. The offer and return
  link send `course_switch_requested` on the source course, followed by
  `course_switch_first_frame` on the destination once physics advances and the
  frame renders. Both directions are tracked separately from replays.

## Known gaps

- Not run on a physical phone. The counters above are a regression guard, not
  a frame-time measurement.
- The browser spec runs on desktop Chromium and WebKit, not on the phone
  projects. Its rendering counters are Chromium only.
- Coasting can take several minutes. At the lake the distance display prompts
  the rider to hold the up arrow or the Tuck pad to carry speed across the ice.
- The long run keeps today's side boundary: |x| > 120 ends the run.
- The flat snow beside the finish bay is not ice. A rider who leaves the lane
  there and brakes to a stop stays until the tuck key is pressed.
- The gardens were tuned with scripted riders and measured geometry. No player
  has been timed on them.
- The long run keeps no best time of its own, so a second long run has nothing
  to beat.
- Render-review scenarios do not cover the long run.

## Building the stretches above the start

The plan already carries its own start (`plan.startZ`), its stretches in order,
and per-stretch slide rules, and the course layout, HUD and gates read them.
Adding the summit ridge and the chute needs:

1. An upper sheet above the canonical top edge (z = +200), joined the same way
   as the lower one: shared edge row, smootherstep blend, one corner source.
2. A new `startZ`, and a start pose and intro that read it. The start is
   currently assumed at z = −15 in `rocks.ts` (start clearance) and by the
   spawn framing.
3. Wind on the ridge as gameplay, which is a physics change (see
   [`WIND.md`](WIND.md)).
4. The avalanche breaking loose in the chute: `slides: true` is already set on
   that stretch, and the trigger distance needs tuning for a higher start.
5. Per-level start heights ("harder levels start higher"). The plan is
   already built per level (`createLongDescent({ level })`), so this is a new
   field on the level's course.

## Promoting it to a ranked world

A ranked long descent is a different course, so its times are not comparable
with today's. It needs, at least:

1. A new world or physics version, so records are kept apart. Follow
   [`SCORE-SCHEMA-VERSIONING.md`](SCORE-SCHEMA-VERSIONING.md) step by step:
   schema history, additive Firestore rules deployed before the client, the
   classic fallback, cached score shells.
2. New boards for each level, and new plausibility floors measured with
   `npm run test:floor`. Today's 15 / 15 / 10 / 10 s floors and the 600 s cap
   were measured on 180 m.
3. The ice glide, its least speed and the slide rules recorded in
   [`PHYSICS.md`](PHYSICS.md) as part of that version.
4. The practice gate removed from `resolveDescentRun()`, and Daily Mountain
   and shared invitations taught which course they describe.
5. A decision on today's 180 m records: kept as a separate course, or retired.
6. Physical-device frame times, and render-review scenarios for the new
   stretches.
