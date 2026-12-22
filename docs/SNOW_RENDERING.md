# Snow Rendering & Lighting Guide

## Adaptive render budgets

Normal player runs start at the existing high quality (device pixel ratio capped at
2 and a 2048² sun shadow map). Sustained slow frame delivery can step down to
balanced (DPR cap 1.5, 1024² shadows), then low (DPR cap 1, 512² shadows).
The policy waits through three seconds of startup/resume, evaluates two-second
windows, lowers quality above 22 ms average frame time, and requires twelve seconds
below 18 ms to recover one level. Invalid samples, loading and hidden spans do not
count. Long frame samples are capped at 250 ms so one stall cannot force a change,
while sustained overload still reduces quality. These thresholds are a policy, not a claim
of measured phone FPS. Quality changes only framebuffer and shadow resources;
physics, obstacle layout, particle simulation and scoring remain unchanged.

Automated runs retain high quality for reproducible render budgets. `?quality=auto`
explicitly exercises adaptation; `?quality=high`, `balanced` or `low` pins a level
for repeatable measurements and image comparisons. Canvas `data-render-quality`
records the current level. Resize updates the capped device ratio without resetting
the chosen level. Old shadow targets are disposed before replacement.

The sun uses `PCFShadowMap` directly. Three.js r184 automatically replaces the
deprecated `PCFSoftShadowMap` with this mode, so the configuration now agrees with
the renderer's effective mode. The legacy color pipeline below is unchanged.

This is the design rationale for how SnowGlider lights and shades snow. It is the
reference the snow/lighting PRs (issues #17, #18, and the #2 sky work) converged on,
and the contract any later atmospheric layer — notably the #163 sun cycle — must
preserve. For the module wiring see [`ARCHITECTURE.md`](ARCHITECTURE.md); for the
simulation model see [`PHYSICS.md`](PHYSICS.md). The static lighting lives in
[`src/game/snow-lighting.ts`](../src/game/snow-lighting.ts), the sky/fog in
[`src/sky.ts`](../src/sky.ts), and the snow textures/normals in
[`src/mountains/snow-surface.ts`](../src/mountains/snow-surface.ts).

## Core visual principle

Snow form should come from **warm sun, cool skylight, and occluded concavities** —
not from grey paint or broad intensity changes.

![Snow lighting model: a warm directional key light lights the slope, cool blue
skylight fills the shadows, and ambient occlusion darkens concavities. The bottom
row contrasts flat-white whiteout, muddy grey shading, and the target warm-plus-cool
snow form.](snow-lighting-model.svg)

- **Sunlit snow** is warm and near-white.
- **Shaded snow** is cool blue, not grey.
- **Troughs, lee sides, and track grooves** get their form from
  ambient-occlusion / concavity, not from a grey vertex tint.
- **Distant snow** fades cool and hazy, so far-field banding is less visible.

## Failure modes to avoid

| Failure | Cause | Fix |
|---|---|---|
| **Whiteout** | Combined fill and sun exceed the framebuffer ceiling, clipping different slopes to the same white | Bound the complete light budget; preserve highlight headroom for normals and surface detail |
| **Grey corduroy** | Low sun raking repeated ridges or a crossed-wave normal map into regular bands | Use irregular relief and bounded smoothing; inspect both midday and low sun |
| **Muddy snow** | Neutral grey shadows instead of cool blue ones | Shadows are filled by a cool-blue hemisphere sky color, never neutral grey |
| **Flat snow** | Broad fill, excessive normal smoothing, and detail too fine to survive the gameplay camera | Keep a directional key, preserve terrain rolls, and provide visible drift relief at metre scales |
| **Painted stripes** | Albedo bands that do not agree with the surface or light | Derive the material's colour, normal and roughness variation from the same irregular snow field |

There have been two distinct sources of repeated lines: periodic terrain relief
under directional light, and the material's crossed sine-wave normal map. Shading
normals are smoothed without changing the skiable height field; the material now
uses irregular noise instead of a small set of repeating waves.

The banding *source* itself — that periodic ridge — has now been removed (issue #188
step 3): `mountains.ts` replaces `sin(x * 0.2) * cos(z * 0.3)` with a **deterministic
domain-warped fBm** (`terrainRidgeField`), so the ridges meander instead of forming a
regular lattice. The field
is fixed-seed (an integer hash, not the `Math.random`-seeded SimplexNoise) so terrain
is stable across loads and the Node terrain/regression tests pin its shape, and it is
damped toward the peak like the existing perlin layer (smooth summit, relief growing
down-slope). This is what let the sun cycle's low-sun guard drop from 14° to **8°**
(NS2, completion-plan PR-V2 — the guard change + golden-hour retune shipped, with a
fresh `test:sky` capture).

Lower sun also reduces **shadow quality**: the ±60 ortho
shadow frustum's ground footprint stretches by ~1/sin(elevation) along the sun axis —
≈4.1× at 14°, ≈**7.2× at 8°** — so effective shadow-texel density on the slope drops
exactly when shadows are longest. `game/sun-shadow.ts` compensates the shadow
**normal bias** on an elevation-aware curve (`shadowNormalBiasForElevation`:
`SHADOW_NORMAL_BIAS × clamp(sin(elevMidday)/sin(elev), 1, 3)`), driven per-frame from
the live sun elevation. **This is a stability compensation only** — it mitigates
acne / peter-panning; it does **not** restore texel density. If low-sun blockiness
ever fails the visual gate, the density lever is fitting the ortho box
anisotropically along the sun's ground-projected axis, *not* raising the bias or the
2048² map size. If 8° still artefacts on low-end mobile GPUs, fall back to 10° and
note the residual here rather than growing the map.

## Static lighting (source of truth: `game/snow-lighting.ts`)

The renderer retains authored linear colours, linear output, and no tone mapping.
Intensities are multiplied by `Math.PI` to compensate for Three.js's diffuse BRDF.
The previous `0.26 / 0.62 / 0.50` ambient/hemisphere/sun budget produced diffuse
values above `1.2` on bright snow, clipping away terrain form. The first bounded
rig removed clipping but its strong fill still flattened terrain. The current rig
gives the directional key enough weight to reveal drift shoulders and troughs,
with cool skylight keeping shade readable. Increasing ambient to hide a surface
artifact can reintroduce whiteout or flatten the relief again.

| Element | Value | Role |
|---|---|---|
| `AmbientLight` | `0xffffff` at `0.10 * Math.PI` | Low uniform floor |
| `HemisphereLight` | sky `0xdcebfb` / ground `0xbcc7d4` at `0.56 * Math.PI` | Cool, orientation-dependent sky and snow-bounce fill |
| `DirectionalLight` | `0xfff4e6` at `0.34 * Math.PI`, position `(50, 100, 50)` | Warm midday key, visible relief and cast shadows |
| Sky (`src/sky.ts`) | Preetham atmospheric sky, `exposure 0.45` | Bright azure sky + visible sun aligned to the directional light |
| Fog / distance | horizon-tinted `Fog`, near `140` / far `750` | Distant snow fades cool and hazy |

`tests/snow-lighting-tests.js` evaluates the production lights across slope aspects
and the full sun cycle. It checks highlight headroom, cool shadow fill, and visible
sun-facing/lee contrast. This diffuse calculation complements browser pixel checks;
it does not model specular highlights, texture filtering, or display calibration.

## Snow form at gameplay scale

The terrain uses `createTerrainSnowTextures()` to bake three aligned 256² maps
from one shallow snow field in `mountains/snow-texture.ts`. Its 32-metre tile
combines rounded drifts, broken wind ribs and fine grain. Fixed-hash noise warps
the rib spacing, strength and curvature; periodic boundaries join seamlessly.

- **Normals** come from height derivatives in metres/metre, with material
  `normalScale = (1, 1)`. This preserves meaningful drift slopes instead of
  reducing all detail to barely visible grain.
- **Albedo** stays near-white, with a small cool tint in the same field's concave
  pockets. Colour and lighting therefore describe the same relief.
- **Roughness** varies from `0.58` on compressed shoulders to `0.93` on loose
  powder. Three reads the map's green channel; the material factor is `1` so it
  does not shrink that range. The persistent track field still blends packed
  snow toward its existing `0.58` roughness.

Terrain shading normals use two smoothing passes instead of seven, retaining
the larger rolls and gullies. The material field changes neither mesh positions
nor silhouettes: it is a snow-surface shading model, not displacement or collision
geometry. The snowman and crash debris retain their finer 256² hand-packed grain.

The maps are baked once at scene construction. They add one roughness texture
and its shader sample, with no per-frame CPU bake. The three RGBA maps occupy
about 1 MiB including mipmaps, up from 0.67 MiB. The additional texture's Three.js
UUIDs use a private random stream; the replacement albedo/normal maps retain the old draw order so
obstacle placement is unchanged. All three maps use the existing texture teardown.
Review gameplay-distance and close-up views at midday and low sun, including
phone framing; an unclipped top-down image alone does not establish readable snow.

## Snowfall and ski spray batching

`src/snow-billboards.ts` renders the 1000 falling flakes, 250-slot ski-spray pool,
260 avalanche puffs and 18 tree-shed puffs as one instanced billboard mesh. The
simulation modules retain detached particle handles
for simulation and inspection; they are not scene objects and issue no individual
draws. Wind, terrain recycling, emission cadence, lifetimes, opacity and rotation
keep their existing simulation code and cosmetic RNG streams.

The batch uses the installed Three.js Sprite shader's billboard and fog equations,
with per-particle attributes replacing object uniforms. The original five textures
remain separate samplers, preserving their filtering and alpha; normal blending and
`depthWrite: false` remain unchanged. Each render culls particles individually, sorts
all five texture families back to front, and uploads only the active attribute
range. An empty batch has zero instances. Packing runs in `Scene.onBeforeRender`,
before Three uploads geometry buffers, including intro and share-image renders.

Batching preserves the ordering between flakes, spray, avalanche and tree-shed
powder. The batch's sorting center follows the median visible particle so other
transparent scenery is not sorted against a stale world-origin anchor. As with the
existing instanced cloud meshes, blending between the particle batch and large
transparent scenery remains an object-level approximation; include scenery overlap
in player-path visual review.
The headless `snow-billboards-tests.js` suite checks camera-dependent ordering,
Sprite corner parity, culling, RNG isolation, and owned-resource teardown. Renderer
budgets and screenshots verify the actual GPU path on desktop and phone viewports.

## Contact shadows follow the player (#18)

A grounding shadow is the strongest "this object is on the snow" cue on an all-white
slope. Every shadow-caster was already configured (`castShadow` on the snowman,
trees, rocks, boulders, gates; `receiveShadow` on the terrain), but the directional
(sun) light's shadow **camera** was left at three.js's default ±5-unit orthographic
box centred on the world origin. The snowman spawns at `z = -15` — already outside
that box — and skis far downhill, so it cast **no** contact shadow for essentially
the whole run while the 2048² shadow map was spent on a patch nobody skis through.

`src/game/sun-shadow.ts` configures a ±60 orthographic box with PCF filtering.
Each frame, `aimSunLight` centers the light target on the interpolated player.
`Sky.getSunDirection()` and `Sky.getSunDistance()` supply the light offset.

To keep the shadow edges from crawling across stationary snow, each main loop
tracks the fraction of a shadow pixel traveled since the last whole pixel.
It projects player movement onto the average of the previous and current
light axes. This keeps the correction local as the sun turns. The camera's
view offset cancels that fraction, up to half a pixel on each axis. The sun,
its target and the shadow map dimensions stay unchanged.

The tracker runs after adaptive quality selection so each frame uses the
current 2048, 1024 or 512 map size. Retry, teleport and resolution changes
discard the old offset. Moving branches and changing sun angles still move
their shadows. Run `npm run test:sun-shadow` to check actual shadow coordinates
at multiple resolutions and frame rates.

## Frost on fir needles

The player forest uses the four rest vertices of each needle card to calculate
where snow settles. Each species and detail level shares these weights across
its instanced tree batches. The visible material combines them with the existing
tree snow load, so gusts shed frost along with the snow caps. The mask stays
attached during wind deformation. Highlights fade between 12 and 44 world units
from the camera to preserve distant obstacle contrast. The cutout alpha and
shadow material remain unchanged. Run `npm run test:ez-forest` to check both
detail levels, sharing and material behavior.

## Cavity / ambient-occlusion shading (#17)

The "Core visual principle" above asks for troughs and lee sides to get their form
from **occluded concavity**, not a grey tint. The shipped slope tint
(`applySnowVertexColors`) only keyed off slope *magnitude* (normal tilt), so it
darkened steep faces but left concave hollows — the rolls and gullies between moguls —
as flat white, exactly where snow self-shadows. `applySnowVertexColors` now also bakes a
**cavity/AO term** when handed the terrain grid (`cols`/`rows`):

- For each vertex it compares the height to its 4 grid neighbours' mean. A vertex that
  sits *below* the local mean is concave (a hollow) and takes a subtle darken + cool
  blue-shift toward an occluded-pocket tint; convex peaks go negative and stay bright.
- The wider shelter sample checks opposite slopes up to four grid cells (8 m)
  away. A straight pitch cancels out. A broad gully can pick up cool fill even
  where its floor is locally flat.
- The term is a little stronger on steeper ground, gated by the **shared** `SLOPE_STEEP`
  boundary from `src/slope-tiers.ts` — the same constant the HUD's difficulty mark uses,
  so the on-snow shading and the on-screen tier never drift.
- It reads vertex *heights* but never writes them, so the physics height field and the
  authoritative terrain geometry are untouched (same render-only contract as the slope
  tint and smoothed shading normals). It is build-time and deterministic — zero per-frame
  cost. Covered by `tests/snow-surface-tests.js` (`npm run test:snow-surface`).

## Obstacle contact shadows (#17)

Trees and rocks sat ON the bright snow with no grounding cue, so on an all-white slope
a tree could read as floating / pasted-on. The slope tint and lighting shade the terrain
itself, but nothing darkened the snow right where an obstacle meets it.
`mountains/contact-shadows.ts` adds a soft baked **contact shadow** (ambient-occlusion
blob) under each tree and large rock:

- One `InstancedMesh` of a single shared horizontal quad + one shared radial-alpha
  texture — so the whole forest's grounding cue is **one extra draw call, one geometry,
  one texture** (the same perf discipline as the instanced forest; it stays well inside
  the `perf-budget.spec.ts` ceilings). The blobs never cast or receive shadows — they ARE
  the (fake) shadow — so they add no shadow-pass cost.
- It reuses the tree/rock positions the placement code already computed (no duplicated
  placement logic) and only READS the terrain height to sit each blob on the surface;
  it never touches the height field or any physics path. Headless-safe (the radial
  texture is `document`-guarded). Covered by `tests/contact-shadows-tests.js`
  (`npm run test:contact-shadows`).

This complements, rather than duplicates, the player-following directional shadow: the
contact blob is a tight AO darkening right at the base, independent of sun direction.

## Fresh ski grooves

`src/snowtracks.ts` samples the same two rear ski bases as the powder spray.
Each quarter unit of travel adds a shared cross section to one indexed mesh.
A movable endpoint follows the visible skis between samples. Each edge and
center follows the terrain independently. Stops and jumps break both lines.

`src/snowtrack-material.ts` shades a compressed center and two powder ridges
using the sun direction and grain fixed in world space. Edging narrows the
cut. Braking and sideways travel broaden it. Opacity falls over four seconds
without shrinking the tracks. The overlay uses one draw call, no textures and
a fixed pool of 384 paired sections. Reduced motion disables it.

## Persistent snow-depth field (#246, visual-only v1)

The coarser field below keeps a packed line as the fresh grooves fade.

| PR | Scope | Status |
|---|---|---|
| **PR 1** | `src/mountains/snow-depth.ts` — the pure `SnowDepthField` grid logic + Node tests. **No renderer integration.** | ✅ landed |
| **PR 2** | Drive the field's `compactAt` from the grounded ski-track cadence (`SnowDepthField.update`, wired in `game/scene-setup.ts` / `game/main-loop.ts` / `game/lifecycle.ts` / `game/teardown.ts`); no visible change, transient trails stay, field carries no GPU texture yet. | ✅ landed |
| **PR 3** | One `DataTexture` sampled by the terrain material (`applySnowDepthModulation` → `onBeforeCompile`): packed → darker/icier (`vec3(0.86,0.90,0.98)` tint + roughness `0.58`), powder → brighter/softer. No displacement, no geometry / height-map mutation; full-powder start renders identically. | ✅ landed |
| **PR 4** | Perf/upload discipline: near-player windowed refill (`refillNear`, `updateRadius`), dirty-**row** byte sync (only the changed rows are re-copied; full GPU re-upload — `addUpdateRange` is unsafe on a single-channel `RedFormat` texture, Codex #352), resolution scaling (coarser grid on mobile/low-power, `?snowdepth=off\|low\|high` override), and a `stats()` debug seam. Verified against `tests/e2e/perf-budget.spec.ts`. | this stack |
| **PR 5** | Integrate the transient `SnowTrails` overlay: it becomes the **fresh-cut cue** (crisp groove, trimmed lifetime) while `SnowDepthField` carries the **lasting** memory. Overlay deliberately kept (sharp groove reads more immediately than the broad material modulation); final opacity/lifetime + any removal are a visual-tuning call. | this stack |

**The field logic (`SnowDepthField`).** A bounded 2D grid (`Float32Array depth`, one cell
per ~2 world units over the terrain footprint) storing snow depth in `[0..1]` — `1` is
undisturbed powder, `0` is fully packed / skied-out.

- `compactAt(x, z, radius?, strength?)` — a ski pass removes depth in cells near `(x,z)`,
  most at the centre and tapering to `0` at the rim (clamped `>= 0`).
- `refill(dt)` — fresh snow settles: every packed cell recovers toward `1` at a constant
  `refillRate` per second (a linear recovery, not a proportional lerp; clamped `<= 1`).
  `refillNear(dt, x, z)` does the same over only the `updateRadius` window (PR 4 perf).
- `update(dt, player, isInAir, speed)` — the main-loop driver: refill the near-player window,
  then, while grounded and moving, lay compaction stamps along the travelled path — one every
  `stampSpacing` world units of distance (1.1 by default), so the packed line is
  continuous and frame-rate independent — then `flush()` the changed rows to the texture.
- `sample(x, z)` / `reset()` / `dispose()` (frees the DataTexture as of PR 3) / `stats()`.

**Perf / upload discipline (PR 4).** Per-frame cost is bounded to the near-player window, not
the whole grid: `update()` refills only cells within `updateRadius` (far tracks stop aging and
persist as lasting memory), and `flush()` re-copies only the **dirty row range** into the byte
mirror, so a moving frame's CPU work never touches the full 30k-cell grid. The GPU upload is a
full `needsUpdate` re-upload from the always-consistent byte mirror — deliberately **not**
`addUpdateRange`, whose uploader assumes an RGBA 4-byte component stride and would misalign a
partial range on this single-channel `RedFormat` texture (Codex #352); a 30 KB full upload is
trivial. The grid resolution scales down on mobile/low-power devices (a coarser
`cols`×`rows`), and `?snowdepth=off` skips the field + terrain modulation entirely (`scene-setup`
leaves `state.snowDepth` null, so the loop/lifecycle/teardown all no-op). The DataTexture upload
stays a +1 texture within the `tests/e2e/perf-budget.spec.ts` ceiling.

**The GPU seam (PR 3).** `flush()` mirrors changed cells into a single-channel
`THREE.DataTexture` (guarded by a private random stream so its UUID draw can't perturb the
seeded placement RNG). `applySnowDepthModulation(terrainMaterial, field)` samples it in the
terrain material's `onBeforeCompile` — the mesh sits at the origin with its rotation baked
into the geometry, so vertex `position.xz` indexes the field directly — and scales
`diffuseColor` (toward a cool icy grey-blue) and `roughnessFactor` (down, for a sharper
icy glint) by how packed each texel is. It moves **no vertex**, so the two-formula terrain
height contract is untouched, and a stable `customProgramCacheKey` keeps the modulated
terrain program distinct. Live shader compile + per-frame program/texture budget are
verified by `tests/e2e/perf-budget.spec.ts` (the terrain program adds exactly one; standard
peak 25, EZ peak 42).

**Hard guardrail — "persistent visual snow memory, zero physics meaning."** v1 carries
**no** physics: the field never reads or writes `pos`/`velocity`, the authoritative
`heightMap`, terrain vertex positions, friction, grip, or scoring. The physics-invariant
harness (`npm run test:verify`) therefore stays byte-identical. The logic is
dependency-free (no THREE / DOM), so it consumes zero `Math.random` (stream-neutral by
construction) and is exhaustively Node-tested (`npm run test:snow-depth`): compaction
lowers depth, refill raises it, values stay bounded in `[0..1]`, and a fixed input
sequence is deterministic.

## Ownership boundaries

Keeping each layer in its lane is what prevents the whiteout / grey / muddy
regressions from creeping back when one piece is retuned:

| Layer | Owns | Must not own |
|---|---|---|
| Static snow-lighting (`game/snow-lighting.ts`, `mountains/snow-surface.ts`) | shared material relief, albedo/normal/roughness maps, smoothed render normals, static light balance, near-white slope tint | sun-cycle animation |
| Terrain (`mountains.ts` height field) | the slope geometry; replacing the periodic ridge that bands under low sun | lighting rebalance |
| Cavity / AO readability (`mountains/snow-surface.ts`, #17) | per-vertex concavity darken + cool-shift baked into the slope tint; the capped sastrugi wind-drift streaks (aligned with the shared `wind.ts` prevailing direction) | terrain physics changes / height field |
| Snow palette (`mountains/snow-palette.ts`) | shared snow colours (`SNOW_WHITE`, `SNOW_SHADE`, `CAVITY_COLOR`) and snowman/cap roughness; terrain roughness comes from its snow-field map | any behaviour — it is constants only, so it can be imported from anywhere (including headless tests) without cycles |
| Obstacle contact shadows (`mountains/contact-shadows.ts`, #17) | baked AO blobs under trees/rocks (one InstancedMesh) | casting real shadows / physics |
| Tree snow load + shedding (`mountains/trees.ts` registry, `src/tree-shed.ts`, #253) | per-tree load attributes (foliage droop/damping, snow-shelf scale), gust-shed puffs, slow re-laden | terrain snow depth, collision positions, physics |
| Persistent snow-depth field (`mountains/snow-depth.ts`, #246) | the `[0..1]` per-cell snow-depth grid + its compaction/refill math (later: a DataTexture the terrain material samples for packed-vs-powder albedo/roughness) | pos/velocity, `heightMap`, terrain vertices, friction, grip, scoring — **visual memory only, zero physics meaning** |
| Sun cycle (`src/sky.ts`, #163) | directional sun position/color/intensity, Preetham `sunPosition`/`exposure`, bounded fog/background tint | snow albedo, vertex tint, smoothed normals, terrain, **hemisphere fill** |

## Alpine panorama and valley

The five ridge meshes spend more of their 15,570 triangles on the downhill
view. The nearest foothills leave a pass through the centre. From the start
and the last gate, the highest point in the central 12° stays below 11° of
elevation on every tier. This leaves room for the aurora above the saddle.

The rings share one unlit material. The mesh carries broad light, shelter and
distance values. A periodic shader breaks up the snow line along gullies and
across rock strata. Haze increases on the outer ridges and at the foot of
each ridge. No extra light, texture or reflection pass is required.

The frozen lake and six chalets stand beyond the course on a separate floor.
The mountain snow, valley ice, roofs and windows sample the sky's evening
blend at draw time, including a still evening under reduced motion. The
terrain multiplies its material colour by that tint. Snow depth, lighting
intensities, collision geometry and terrain heights stay unchanged.

To compare views, use the same tier, seed and camera, with `?eztrees=1`
and `?eztrees=1&sky=aurora`. Check the crest and the snow in front of
the rider, then orbit to check the uphill seam. Run `npm run test:scenery-ridges`,
`npm run test:scenery-valley` and the browser rendering budgets.

## Sun cycle and evening aurora

The 90-second cycle starts at midday. Northern lights fade in around 27 seconds
of active play, peak near 45 seconds and fade out by 63 seconds. The sky clock
continues across same-level retries. The `?sky=aurora` option holds the sun at
its low point while the curtains drift. Reduced motion freezes the starting sky.

The existing sky dome blends in a star field and two curtains above the horizon
(`src/sky-aurora.ts`). The effect uses world direction, so it stays in place as
the camera turns. At the horizon the blend is zero to preserve the fog match.
Daytime clouds fade out. On gentle runs Auto eases up by at most 9° to show
the skyline. It returns toward normal framing on steep drops, during jumps,
near an avalanche or when the player adjusts the camera. On touch screens the
camera limits this extra tilt to keep the skier above the Jump or Brake pad.
Other camera modes keep their framing. The sun stays at or above 8° to preserve
shadow quality and snow contrast.

The cycle keeps these lighting guarantees.

- Warm sunlight and cool shadows stay distinct.
- The `HemisphereLight` and `AmbientLight` stay fixed.
- Midday reproduces the original static lighting exactly. Disabling the cycle
  always restores midday, including when the URL requests an aurora.

See the `#163 implementation contract` in issue #188 for the full set of invariants
and the `test:sky` coverage that enforces them.

### Fog ↔ horizon coupling + warm midday key (completion-plan PR-V3)

Two colour-truth fixes on top of the cycle:

- **Fog is the sky.** The distance fog / background is no longer a hand-tuned constant
  (`ATMOSPHERE_FOG_COLOR`) lerping to a warm golden constant. It is now the Preetham
  dome's *own* colour at the **view-forward horizon** (−z, y≈0 — the run heads downhill,
  so the player mostly faces the anti-solar horizon), evaluated per cycle phase by a
  pure port of the dome fragment math (`src/sky-preetham-eval.ts`,
  `evalPreethamColor`). Terrain therefore fades into exactly the colour the sky paints
  where they meet, at every phase — killing the golden-hour seam where warm terrain fog
  used to meet the cool anti-solar sky band. The midday fog endpoint is still *captured*
  (from the eval), not hardcoded, so the frozen/reduced-motion state reproduces it
  exactly. `sky-preetham-eval.ts` and the dome `SKY_SHADER` share the same scattering
  constants and must stay in lockstep.
- **Warm midday key.** The directional key uses `#FFF4E6`; the cycle captures its
  intensity from the bounded static rig above. Hemisphere and ambient fill stay
  fixed. Bright snow must retain shading differences instead of saturating to
  `(255,255,255)`. `test:sky-preetham` pins the fog/evaluation identity and the cooler
  anti-solar horizon; `snow-lighting-tests.js` guards the light budget.

## Reading turns on Black and Expert

A soft change in snow grain follows the same curve as the banks. It indicates
the bend direction. Trees and rocks can still reach into the channel. The cue
fades at Expert takeoffs to preserve the edge of the jump. The firm-looking
snow has the same friction as the surrounding powder.

The terrain shader interpolates signed distance from the center and corrects
for diagonal turns. It reuses the roughness map and leaves both tracks and
compaction visible. Firs near the turns have darker base tints under the
existing frost. Their contact shadows tilt with the slope in the existing
instance batch. These effects leave the height sampler, obstacle placement,
and course random streams unchanged.

Run `npm test -- bank-rock-tests contact-shadows-tests ez-forest-tests` for
the curve, ramp and tree checks. For visual review, compare the first turn
and the first Expert jump at noon and dusk with the full forest loaded.
