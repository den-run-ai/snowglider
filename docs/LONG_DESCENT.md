# Long descent preview

`?descent=long` opens a playable preview of a longer mountain. The run does not
end at today's finish arch: it continues through thinning forest into rolling
meadows with a creek, between cabins, and finishes on the frozen lake. The
course is 340 m instead of 180 m.

The preview is off by default, appears in no menu, and is **unranked**: a
preview run cannot write a best time, a board entry, a ghost, a distance mark
or a Daily Mountain result. With the flag absent the game is unchanged.

This is the first stage of a larger plan ("a mountain you travel down"). The
pure plan lives in `src/descent.ts`; the wiring reads it wherever the game
previously assumed the 180 m course.

## How to open it

- Locally: `npm start`, then `http://localhost:8080/?descent=long`.
- Deployed: `https://snowglider.ai/?descent=long`.
- Pick the level in the menu as usual, or add `&play=bunny|blue|black|expert`.
- For pictures of what a player sees, add `&eztrees=1` (see CLAUDE.md).

The flag is honoured only when the address holds exactly one `descent=long`.
It is ignored, and the ordinary course is built, when:

- the link is a Daily Mountain link or a shared invitation;
- the page runs an in-page test suite (`?test=`);
- the value is repeated or is anything other than `long`.

It combines with a practice seed: `?seed=123&descent=long` skis the long course
on that practice world.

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
  into rolling snow, 100 m long, with scattered boulders. The racing line
  meanders gently. A frozen creek crosses at z ≈ −262.
- **Creek.** Its shape depends on the level, and it never runs uphill on any
  of them, so a rider who does not hop it cannot be trapped:

  | Level | Creek | Shape |
  |---|---|---|
  | Bunny (no jump) | swale | 0.35 m deep, gentle on both banks |
  | Blue | dip | 0.5 m deep, a short near bank |
  | Black, Expert | gully | 1.1 m deep, a steep near bank to hop and a long far side |

- **Run-out.** Six cabins flank a lane about 29 m wide that runs down to the
  shore. A cabin is solid: hitting one ends the run ("You hit a cabin!").
- **Lake.** The last 13 m are on the ice. Slow riders glide: the ice has a
  tenth of the snow's friction at 2 m/s or less, rising to the snow's friction
  at 6 m/s, so a coasting rider reaches the line and a fast one is not slung
  across it.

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
  in the bay, valley floor elsewhere. The scenery's valley, lake and lodges are
  not moved.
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
| Friction on the ice | `src/snowman/physics.ts` | scaled on the bay ice only |
| Snow-depth field | `src/game/scene-setup.ts` | stretched to z = −400 at the same cell size |
| EZ-tree detail | `src/mountains/trees.ts` | full detail within 16 m of the lane below the seam |

The camera, snow tracks, effects and sound follow the rider and the sampled
ground and needed no change. Teardown needed none: the added meshes are in the
scene that the existing sweep disposes.

## Unranked, and what sharing does

A preview run reuses the existing practice mechanism instead of a parallel one.
`configureDailySession()` marks the world as practice when the flag is active,
so `getRunStamp().practice` is true for the whole run. Everything that already
refuses a practice run refuses a preview run:

- `ScoresModule.saveScore` / `recordScore` return `invalid`: no account best,
  no board write, no queued save.
- No device best, ghost, split or distance mark is stored.
- Daily Mountain credit is impossible: the flag is ignored on a Daily link.
- Analytics report the run as `run_mode: practice`, `score_eligible: false`.
  There is no new analytics parameter, so a preview run is not distinguishable
  from a `?seed=` practice run in the report.

The result screen says "Preview run — long descent, unranked" and "Long descent
preview. This run is unranked and nothing was saved."

**Sharing drops the flag.** A share link is rebuilt from the run, not from the
address bar, so it never contains `descent`. A preview on the canonical world
also shares no seed and no time to beat: the link opens the ordinary game. A
preview on a `?seed=` world shares that seed, as a practice world on the
ordinary 180 m course. Play again and a level change keep the flag.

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
- **Boulders:** 15 on the canonical world, merged into one batch, at least 8 m
  from the lane. As on today's course, only those of size 1.25 or more are
  hazards (13 of the 15); the smaller ones are detail.
- **Cabins:** one merged, vertex-coloured mesh. Each cabin has a grid of six
  circle colliders in the rock list, marked `kind: 'cabin'`, that covers its
  whole footprint and stands no more than 0.75 m outside a wall. Three more
  guard the middle of the scenery lodge that stands near the apron's east edge.

Mesh construction is wrapped in `withPrivateThreeRandom()`.

## Measurements

### Rendering cost

Chromium with software GL, 1280 × 720, Blue, Follow camera looking downhill,
rider held still, avalanche suppressed, `Math.random` seeded. Measured by
`tests/e2e/long-descent.spec.ts`. Each cell is canonical → preview.

Stylized forest (automation default):

| View | Draw calls | Triangles | Geometries | Textures | Programs |
|---|---:|---:|---:|---:|---:|
| Start (z = −15) | 258 → 277 | 282,828 → 333,874 | 208 → 227 | 23 → 25 | 29 → 30 |
| Mid forest (z = −100) | 164 → 180 | 210,966 → 248,764 | | | |
| Low forest (z = −180) | 117 → 135 | 182,598 → 233,292 | | | |
| Meadows (z = −235) | 118 | 204,814 | | | |
| Run-out (z = −300) | 97 | 79,826 | | | |

Player forest (`?eztrees=1`):

| View | Draw calls | Triangles | Geometries | Textures | Programs |
|---|---:|---:|---:|---:|---:|
| Start (z = −15) | 304 → 331 | 454,548 → 530,800 | 281 → 306 | 23 → 25 | 45 → 46 |
| Mid forest (z = −100) | 186 → 212 | 313,784 → 393,232 | | | |
| Low forest (z = −180) | 119 → 149 | 184,704 → 283,522 | | | |
| Meadows (z = −235) | 128 | 238,082 | | | |
| Run-out (z = −300) | 97 | 79,830 | | | |

The added sheet is 27,000 triangles, drawn in the colour and the shadow pass;
the rest is two gates (nine draw calls and one banner texture each), the trees,
the boulder batch and the cabins. The preview stays inside the canonical
ceilings of `tests/e2e/perf-budget.spec.ts` for draw calls, geometries,
textures and programs. Two margins are thin:

- Stylized-forest textures are 25, exactly the canonical ceiling.
- Stylized-forest start-view triangles are 333,874 against a canonical ceiling
  of 350,000. The spec bounds the difference from the canonical run instead.

These counters are not device frame times. The preview has not been run on a
phone.

### Finish times

`npm run test:floor -- --descent=long`: 60 seeds per level and policy, the
level's real tuning and avalanche, trees and rocks cleared. Seconds,
min / median / p95 / max.

| Level | Policy | Finished | Time | Canonical median |
|---|---|---:|---|---:|
| Bunny | tuck | 60/60 | 67.00 / 67.43 / 67.72 / 67.77 | 33.33 |
| Blue | tuck | 60/60 | 43.90 / 44.25 / 44.45 / 44.55 | 21.97 |
| Blue | one jump | 60/60 | 44.92 / 45.25 / 45.48 / 45.52 | 22.98 |
| Blue | chained jumps | 60/60 | 53.88 / 53.88 / 54.83 / 54.83 | 24.77 |
| Black | tuck | 60/60 | 35.25 / 35.52 / 35.70 / 35.72 | 21.25 |
| Black | one jump | 60/60 | 36.53 / 36.88 / 37.12 / 37.13 | 22.68 |
| Black | chained jumps | 0/60 | buried by the slide | also 0/60 |
| Expert | tuck | 60/60 | 34.88 / 35.17 / 35.42 / 35.42 | 21.45 |
| Expert | one jump | 60/60 | 36.28 / 36.48 / 36.72 / 36.73 | 22.80 |
| Expert | chained jumps | 0/60 | buried by the slide | 27.72 |

A rider who steers without tucking finishes on every level, with the avalanche
off: 353 s on Bunny, 239 s on Blue, 209 s on Black and 211 s on Expert
(medians of six). Coasting is slow on today's course too: a Bunny coaster
needs more than 100 s for the canonical 180 m.

The Expert chained-jump rider finishes the canonical course ahead of the slide
and is buried on the long one, because the slide now follows it past the old
finish line.

`tests/descent-world-tests.js` runs a cautious rider through the real trees,
rocks, cabins and avalanche, ten seeds per level:

| Level | Finished | Time (min / median / max) |
|---|---:|---|
| Bunny | 10/10 | 68.8 / 69.1 / 69.5 |
| Blue | 10/10 | 48.0 / 48.2 / 48.5 |
| Black | 10/10 | 53.6 / 53.6 / 53.6 |
| Expert | 9/10 | 42.9 / 43.0 / 43.1 |

The one Expert loss is a burial at z = −113, inside today's forest. No run was
lost on the added ground.

## Tests

| Suite | Covers |
|---|---|
| `tests/descent-tests.js` | The pure plan: flag parsing, stretches, gates, seam continuity, slope limits, creek shapes, ice, cabins, slide rules, seeded obstacles |
| `tests/descent-world-tests.js` | Real headless builds per level: flag-off layout fingerprint, canonical sheet byte-identical, one height field for mesh and gameplay, watertight seam, grounded trees and cabins, no new forest chunk, cabin crash, whole-course riders |
| `tests/descent-session-tests.js` | Flag gating, practice stamp, a refused save with a positive control, no Daily credit, share links, course layout swap and restore, crash recap, result copy |
| `tests/e2e/long-descent.spec.ts` | In a browser: course length, HUD distance, the old finish is a gate, a finish on the ice, the unranked result, share links, the unchanged ordinary address, and the rendering counters |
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
- **No start-of-run label.** Only the result screen says the run is a preview.
  The address is the opt-in.
- **Analytics.** A preview run is reported as an ordinary practice run.

## Known gaps

- Not run on a physical phone. The counters above are a regression guard, not
  a frame-time measurement.
- The browser spec runs on desktop Chromium and WebKit, not on the phone
  projects. Its rendering counters are Chromium only.
- A no-input rider takes several minutes. The game expects the tuck key.
- The preview keeps today's side boundary: |x| > 120 ends the run.
- The scenery lodge near the east edge stands about 3 m into the apron's
  flank, about 100 m off the lane. Its size and turn are seeded, so its three
  colliders guard only its middle: its outer walls can be skied through.
- The lake is level. A rider who brakes to a stop on the ice, or on the flat
  beside the bay, stays there until the tuck key is pressed. A rider who does
  not brake carries enough speed off the bank to cross the line.
- Render-review scenarios do not cover the preview.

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
5. Per-level start heights ("harder levels start higher"): one plan per level
   instead of one plan with a per-level creek.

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
3. The ice glide and the slide rules recorded in [`PHYSICS.md`](PHYSICS.md) as
   part of that version.
4. The practice gate removed from `resolveDescentRun()`, and Daily Mountain
   and shared invitations taught which course they describe.
5. A decision on today's 180 m records: kept as a separate course, or retired.
6. Physical-device frame times, and render-review scenarios for the new
   stretches.
