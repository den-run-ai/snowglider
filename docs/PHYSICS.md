# SnowGlider — Physics Reference

This document describes the simulation model behind SnowGlider: terrain, skiing,
jumps, collisions, and the avalanche. It is a reference for anyone changing
gameplay feel or debugging a physics regression. All numbers below are the actual
constants in the source as of writing — when you change a constant, update this
file. Preserve the frozen no-input verification baseline unless an explicitly reviewed physics-version change requires a new baseline (see [Determinism & the test seam](#6-determinism--the-test-safe-seam)).

Companion docs: [`ARCHITECTURE.md`](ARCHITECTURE.md) (how the modules fit together),
[`tests/README.md`](../tests/README.md) (how the physics is tested).

---

## 1. Conventions

- **Units.** 1 world unit = 1 metre for HUD purposes. Time is in seconds; `delta`
  is the physics timestep. The live loop runs a **fixed-timestep accumulator**
  (`src/game/main-loop.ts`): physics advances only in `FIXED_DT = 1/60` s steps,
  with `MAX_SUBSTEPS = 8` capping how many steps a single slow render frame may run
  (~133 ms) so a stalled
  tab cannot teleport the snowman, and the game slows down rather than tunnelling
  below ≈8 FPS. The fixed grid makes the live build frame-rate independent and is the
  exact `dt` the invariant/stress harnesses drive the kernel at. The kernel itself
  accepts any `delta` (the headless harnesses sweep it); only the live loop pins 1/60.
- **Run time.** Player physics and avalanche outcomes advance on the same fixed grid.
  Ranked finish times and splits use accumulated simulated time. Excess discarded
  time marks the run timing-compromised, preventing a ranked record; hidden tabs
  pause both simulation and timing.
- **Axes.** `+y` is up. The fall line runs along `-z`: the player starts near
  `z = -15` and skis toward `z = -195`. `x` is the cross-slope (left/right) axis.
- **Downhill velocity is negative `z`.** Spawning, the avalanche, and the finish
  trigger all rely on this sign convention.
- **State.** Ground forces adjust `velocity` before the position step
  `pos += velocity * delta`. Flight uses the ballistic integration in §4.

---

## 2. Terrain

Terrain is the foundation of every other system: skiing forces, tree/rock
placement, gates, and the avalanche all sample terrain height. Implemented in
[`src/mountains.ts`](../src/mountains.ts).

### 2.1 Height field

The base mountain is a radial exponential peak with layered noise:

```
distance = sqrt(x² + z²)
y  = 40 * exp(-distance / 40)                                   // base peak
y += 1.5 * sin(x*0.05) * cos(z*0.05) * (1 - exp(-distance/60))  // low-freq roll
y += terrainRidgeField(x,z) * 0.8 * (1 - exp(-distance/60))    // aperiodic ridges
y += corridorWallHeight(x,z) + kickerRampHeight(x,z)           // when enabled (§2.4, §4.3)
if (z < -30) y += (z + 30) * 0.12                               // downhill bias
```

The last term is critical: below `z = -30` it adds a **consistent downhill
gradient (0.12 per unit)** so the run never flattens out or turns uphill, even
where noise would otherwise create a basin.

### 2.2 One rendered and simulated surface (physics v3)

`analyticTerrainHeight(x,z)` defines the mountain recipe, including the current
corridor and kickers. `createTerrain()` samples it at the rendered grid vertices.
`getTerrainHeight(x,z)` and its cache-neutral leaf interpolate those exact triangles
between vertices, including the mesh diagonal and Float32 vertex heights. Physics,
collisions, placement and cameras therefore sample the surface players see.

The bounded grid-corner cache avoids repeated analytic evaluations and resets when
the terrain recipe changes. The exported `heightMap` is a diagnostic mesh snapshot;
live queries never read or write it. Do not restore rounded-position memoization:
first-writer values let cosmetic camera queries and prior runs change physics.

The old Simplex-mesh/analytic-physics split is retired. Standing guards include
`height-field-parity-tests.js` (vertices, triangle interiors and discontinuities)
and `terrain-query-isolation-tests.js` (all camera modes, refresh rates, query order
and replay history). Cameras and other cosmetic readers must remain state-neutral.

### 2.3 Gradient & downhill direction

```
getTerrainGradient(x,z): forward difference, eps = 0.1
    grad = { (h(x+eps,z) - h)/eps , (h(x,z+eps) - h)/eps }
getDownhillDirection(x,z): normalize(-grad), fallback {x:0, z:1} when flat
steepness = |grad|   // magnitude, drives gravity along the slope
```

The physics uses `getDownhillDirection` for the direction of the gravity pull and
`steepness` for its magnitude. The [ski frame](../src/snowman/ski-contact.ts)
fits the terrain under four corners of the running surface and accounts for
tail support while crossing a kicker lip.

---

### 2.4 The valley of the winding levels (physics v7)

Black and Expert follow a winding line. `corridorWallHeight(x,z)` is the ground
added beside that line, and since v7 it returns `valleyRelief` from
[`src/mountains/valley.ts`](../src/mountains/valley.ts): a valley between two
ridges.

Through v6 the term was one uniform wall: 0 within 7 m of the line, a 9 m ramp,
then +10 m everywhere else. Both rims ran parallel to the line at one height and
the rest of the mountain was a level sheet, so from above the run read as a
trench cut into a slab.

The cross-section now has five parts, measured out from the line:

1. **Floor.** Exactly 0 within `channelHalfWidth` (7 m) of the line, in height
   and gradient, so the surface on the line is the mountain's own. In places
   the floor widens by up to 4.5 m into a bowl.
2. **Wall.** A smooth ramp up to a shoulder. Shoulder height and ramp width
   change along the run and differ between the two sides. The mean pitch of a
   wall never exceeds 1.15.
3. **Crest.** The ground keeps rising 1 to 5 m to a ridge crest 8 to 19 m past
   the shoulder.
4. **Back slope.** Beyond the crest the ground falls 20 to 38 m to the open
   slopes, which sit 1.5 to 4.5 m above the old mountain.
5. **Ribs and chutes.** The open slopes carry ribs up to 5 m high, 26 m apart,
   that run with the fall line. The chutes between them stay at the slope's own
   level.

The rim also wanders up to 3.2 m against the line, and the whole term fades out
above the start (full at `z = -12`, none from `z = 22`), so the summit is the
bare peak. Every signal is fixed-seed lattice noise of `(x, z)`; nothing draws
from `Math.random`. `relief` in a level's `terrain` block shifts every signal,
so Black (3) and Expert (0) are different mountains.

**Nothing dams.** A rib only adds height, keeps its place across the slope all
the way down, and stops 5 m short of the foot of the ridge, so a chute drains
between its ribs and then along that foot. A first version with chutes cut
below the slope left closed hollows up to 1.8 m deep where a chute met a ridge,
and a rider who stopped in one had nowhere to slide. The deepest closed hollow
is now 0.08 m on Black and 0.10 m on Expert (v6: 0.13 m), found by filling the
height field from its border. `tests/terrain-corridor-tests.js` holds both
levels under 0.5 m.

Measured on the built worlds (1 m samples, start to finish, |x| ≤ 118):

| | v6 wall | Black v7 | Expert v7 |
|---|---|---|---|
| Added height 20 m from the line (min / median / max) | 10 / 10 / 10 | 6.8 / 10.2 / 12.7 | 6.4 / 9.8 / 13.6 |
| 30 m from the line | 10 / 10 / 10 | 8.0 / 12.3 / 14.3 | 9.9 / 12.9 / 17.2 |
| 70 m from the line | 10 / 10 / 10 | 2.0 / 2.9 / 4.4 | 2.5 / 3.6 / 4.8 |
| Ridge crest, height | 10 | 8.5 to 14.8 | 10.0 to 17.5 |
| Ridge crest, distance from the line | none | 29.5 to 39.5 m | 27 to 39 m |
| Steepest cross-slope | 2.07 | 2.78 | 2.94 |
| Steepest slope | 4.05 (Black), 3.68 (Expert) | 5.16 | 4.04 |
| Ground off the floor steeper than 2.1 | 2.66% (Black), 2.42% (Expert) | 2.21% | 2.16% |
| Deepest closed hollow | 0.13 m | 0.08 m | 0.10 m |

The steepest slope is where the steepest wall meets the most slanted stretch
of the line; the wall term measures distance across `x`, as it did in v6.

Riders can leave the floor anywhere (a rider who holds one arrow reaches the
side boundary on both levels), so this is a change to ranked ground and ships
as physics v7.

**The forest moves with it.** `Trees.addTrees` draws its placement roll only
where the ground is gentler than 0.5, so a different slope changes every later
draw: Black goes from 225 trees and 138 rocks to 193 and 148, Expert from 222
and 147 to 177 and 178. The rules are unchanged, and the layouts are pinned in
`tests/helpers/course-layout.ts`. Hazards with under 2 / 4 / 6 m of free snow
between them and the line: Black 1 / 2 / 14 (v6: 1 / 4 / 19), Expert 1 / 3 / 17
(v6: 3 / 4 / 17). The tightest tree leaves 1.50 m on Black (v6: 1.94 m) and
1.17 m on Expert (v6: 0.65 m).

**Choosing `relief`.** One tree decides whether a scripted rider finishes, so
candidates 0 to 9 were tried and kept only if these hold: the line-follower of
`tests/run-seed-world-tests.js` finishes 10 of 10 with the real hazards and the
level's slide, and `tests/verification/winnability_harness.js` passes (the line
is winnable, and a rider at 4 m/s is caught on every seed). Two candidates
passed on each level: 0 and 4 on Expert, 0 and 3 on Black. Expert takes 0.
Black takes 3, because its candidate 0 leaves no hazard within 4 m of the line.

The same scripted riders, 20 seeds each, real hazards and slide:

| Rider | Black v6 | Black v7 | Expert v6 | Expert v7 |
|---|---|---|---|---|
| Holds the line | 19 | 19 | 15 | 20 |
| Drifts 2 m either side | 1 | 3 | 1 | 7 |
| Full tuck on the line | 0 | 0 | 7 | 0 |

These riders do not dodge, so each count turns on one or two trees. The
full-tuck rider on Expert meets one on every run now.
`npm run test:floor` (hazards and slide cleared): the fastest sampled finish is
20.65 s on Black (v6: 21.25 s) and 21.50 s on Expert (v6: 21.45 s), so the 10 s
floors stand. The harness's two riders that jump without steering now crash on
a landing at `z = -44` on Expert, where they come down 11.75 m off the line on a
wall; 72 line-following riders that jump at set depths finish on both the v6
and the v7 mountain.

Not checked: a physical phone, a person's finish times on the new ground, and
the renderer cost beyond what `tests/e2e/perf-budget.spec.ts` gates in CI (the
terrain mesh, its material and its draw calls are the same; tree and rock
counts moved as listed above).

## 3. Skiing model

[`updateSnowman`](../src/snowman/index.ts) calls the
[physics kernel](../src/snowman/physics.ts) once per simulation step.
On the ground, slope forces, steering, braking and drag determine the new
velocity. After integration, the update applies the pose, banks any landing
score and checks for collisions and the finish.

The formulas use **Blue** tuning unless marked otherwise. Every live run
supplies its level's settings, including Blue. Calling the kernel without a
level retains the original Blue constants for backward compatibility and the
frozen coasting test. New players start on **Bunny**. See
[`src/difficulty.ts`](../src/difficulty.ts) for the complete settings.

| Level | Coast drag range | Carve lock above | Charge per second | Tuck acceleration |
|---|---|---|---|---|
| Bunny | 0.007–0.034 | 0.45 | 2.0 | 9 |
| Blue | 0.004–0.029 | 0.60 | 1.5 | 11.5 |
| Black and Expert | 0.003–0.022 | 0.72 | 1.2 | 16 |

> For the player-facing input → technique map (which keys/touches trigger each
> technique below), see [`CONTROLS.md`](CONTROLS.md).

### 3.1 Gravity along the slope

```
gravity = 12.25
velocity.x += dir.x * steepness * gravity * delta
velocity.z += dir.z * steepness * gravity * delta
```

Acceleration scales with `steepness`, so steeper pitches accelerate harder, just
like a real slope.

### 3.2 Friction (coasting)

Dynamic friction that is gentle at low speed (smooth starts) and firmer at speed:

```
speedFactor = min(1, currentSpeed / 8)
baseFriction = 0.004
friction = baseFriction + 0.025 * speedFactor        // 0.004 .. 0.029
velocity *= (1 - friction) ** (60 * delta)          // no steering, braking or tuck
```

### 3.3 Ski technique (the skill layer)

With no input from spawn, `edgePressure` and `skidScrub` stay at zero.
A steered turn starts as a skidded parallel and can develop into a carve
as the skier commits to the edge. Holding Brake selects the snowplow.

| Technique | Trigger | Effect |
|-----------|---------|--------|
| **Parallel (skidded)** | Left/Right, uncommitted (fresh, *reversed*, or abrupt) | Skis brush sideways and **scrub speed** (`skidScrub` near full); **tighter** turn (base authority → 22); skis stay flatter, body upright |
| **Carve** | Left/Right, *committed* (held smoothly, `carveCharge > 0.6`) | **Holds speed** — the locked edge sheds ~92% of the wash-out; **wider** arc (base authority → 12); skis roll onto edge + draw together with a deep body lean. The mastery turn above a parallel |
| **Snowplow** | Down (hold ramp) | Sheds real speed, sharper planted turns (authority = 24, grip = 1.0); skis form a wedge that **deepens the longer you hold** (`plowCharge`): a tap only trims speed, a full wedge stops you — but only where the slope isn't too steep (§3.4) |
| **Tuck**  | Up, no steer or brake, grounded | 25% less base drag (`TUCK_DRAG_FACTOR = 0.75`), with `accel = 11.5` on `-z` (Blue). Steering, braking, releasing Up, or taking off restores the corresponding normal drag model. |
| **Hop turn** | Jump **+** Left/Right (grounded) | A quick edge-set pivot: snaps heading ~0.4 rad toward the steer, scrubs ~18% speed, small pop; lands on a fresh edge (see §4) |

**Ground contact in v9.** After moving in X and Z on the ground, sample the
height at the new coordinates before checking avalanche contact. Keep the
previous ground sample in `lastTerrainHeight` for natural drop detection and
for takeoff from the high side of a sharp lip. A landing resets this history
at the final point of contact. The ski rig still adjusts for the width of
the skis and for rendering between simulation ticks.

**Acceleration since v8.** The game applies 25% more downhill force and less
drag at low speed. Both brake forces rise by the same 25%, keeping the slope
thresholds for stopping intact. The simulation still advances at 60 Hz.
Course geometry, airborne gravity and collision radii are unchanged.

After three seconds on the Blue course, the skier covers 15.43 m in a glide
and 33.91 m in a tuck. The same inputs on v7 covered 12.21 m and 27.13 m.
[`tests/tuck-response-tests.js`](../tests/tuck-response-tests.js) checks both
distances, brake precedence, frame-rate independence and terminal speed.
Scores and Daily Mountain links use v9 on all four levels. Previous clients
retain their own records. The v8 and v9 floors are 15 / 11 / 8 / 8 seconds for
Bunny / Blue / Black / Expert: the faster glide brought Blue's quickest
measured finish to 17.08 s, too close to the earlier 15-second floor.

**Edge engagement — carve vs. skidded parallel (issues #48 / #54).** A turn is only a
skill if a clean, committed turn costs less speed than a panicked one. `carveCharge`
∈ [0,1] tracks how locked-in the current edge is: it builds while the player holds
*one* steering direction and collapses to 0 the instant they reverse it or first set
an edge out of a straight line. Past the level's `carveLock` threshold the turn is a **carve** (wide
arc, holds speed); below it the turn is a **skidded parallel** turn (tighter, scrubs
speed). So anticipating and holding a smooth line carves and keeps speed, while
abrupt or flip-flopping steering skids and bleeds it. The state lives on
`snowman.userData` (like the pose state), persists across frames, and is cleared by
`resetSnowman`.

Key terms:

```
terrainGrip = 0.6 + min(0.4, steepness * 0.5)        // more bite on pitches

// Edge engagement (per-frame, on snowman.userData):
if steering != 0:
    carveCharge = (steering == lastSteerDir)          // same way as last frame?
                ? min(1, carveCharge + delta * 1.5)   // ~0.4 s of a held turn locks the carve in
                : 0                                    // reversal / fresh edge breaks it
else:
    carveCharge = max(0, carveCharge - delta * 3.0)   // releases ~2x faster than it engages

// Signed edge pressure crosses neutral on reversal and releases faster than it loads.
rate = steering == 0 ? 30 : 17
edge = steering + (edge - steering) * exp(-rate * delta)
pivot = steering * edge > 0 ? 1 - carveCharge : 0
authority = snowplow ? 24 : (0.8 + 0.4 * terrainGrip) * (12 + 10 * pivot)
omega = edge * authority * speed / (speed² + 3²)
skidScrub = 0  unless (steering && currentSpeed > 4):
    speedFactor2 = min(1, currentSpeed / 22)
    grip = snowplow ? 1.0 : terrainGrip
    edgeScrub = 0.10 * speedFactor2 * (1 - grip*0.85) * (1 - 0.92 * carveCharge)  // carve sheds ~92%
    skidScrub = edgeScrub + 0.008 * speedFactor2 * (1 - carveCharge)              // turn tax, faded by a carve
```

Rotate the post-force velocity by `omega * delta`. Steering tapers over
the final 0.5 rad before a ±1.2 rad traverse. Rotation preserves speed
and makes the radius grow with speed. Up directs up to 45% of its push
along travel on edge. While steering without braking, the edge reduces
base drag by up to 45% (25% under Up) and reduces the calculated skid
loss by up to 85%. Rapid reversals keep crossing neutral and shed speed.

`technique` is classified each frame and returned for the HUD and ski pose: a steered
turn reads as **`parallel`** (skidded) until the edge locks in, then **`carve`** once
`carveCharge > tuning.carveLock`. The snowplow forms a ski wedge whose depth tracks the
brake commitment (`wedge = 0.10 + 0.14 * plowCharge` rad — a light check that opens
into a deep "pizza") with the **tips converging and the tails splayed out**; a **carve**
rolls the skis hard onto their edges, draws them together, and inclines the whole body
into the turn (lean clamp raised to ~0.42 rad); a **skidded parallel** turn keeps the
skis flatter and the body upright; a **tuck** (Up, no steer) folds the body forward
into the fall line and crouches low over skis drawn parallel and narrow — an
aerodynamic egg, the visible "go fast" cue (pitch clamp raised to ~0.5 rad, `scale.y`
compressed about the foot-level origin); and a hard snowplow adds a knees-bent squat
that deepens with `plowCharge` (a dig-in, not a lean back). The pose is purely
cosmetic — it never touches the physics. The turn tax fades to zero on a fully engaged edge.
The verification harness compares final speed on linked turns and rapid
reversals (§6).

### 3.4 Snowplow brake: stop, slow-down, and steep-slope failure

Snowplow decelerates **along the actual direction of travel**, so it bleeds
genuine speed rather than only downhill velocity. The wedge is a **hold ramp**, not an
on/off brake: `plowCharge ∈ [0,1]` builds while Down is held and decays when released
(mirroring `carveCharge`), and the deceleration scales with it. A tap gives a shallow
wedge that only trims speed; a sustained hold deepens it into a full "pizza" that can
bring you to a stop.

```
// wedge depth (per-frame, on snowman.userData; cleared by resetSnowman):
plowCharge = down     ? min(1, plowCharge + delta * 1.6)   // ~0.6 s of holding => full wedge
                      : max(0, plowCharge - delta * 4.0)   // relaxes quickly on release

snowplow = down && !isInAir                                // charge tracks input even in flight
brakeSpeed = |velocity|                                    // AFTER this frame's gravity
if (snowplow && brakeSpeed > 0.001):
    brakeDecel   = 3.925 + (7.10 - 3.925) * plowCharge        // light -> full wedge
    brakeImpulse = min(brakeDecel * delta, brakeSpeed)      // clamp: never reverse velocity
    velocity    -= (velocity / brakeSpeed) * brakeImpulse
```

The clamp limits the brake impulse to the current speed after gravity
and steering. Braking cannot reverse the skier uphill. Holding Brake also
overrides acceleration.

**Steep slopes.** A full wedge can stop the skier where downhill gravity
(`steepness × 12.25`) stays below the maximum braking force (7.10).
On steeper terrain it only slows the skier. The [Slope HUD](../src/ui/hud.ts)
smooths its reading near the [thresholds](../src/slope-tiers.ts), so its
labels are approximate guides. They describe the local pitch on any level.

| Slope HUD | Approximate pitch | Full wedge |
|---|---|---|
| ● Green | Below 18° | Can stop |
| ■ Blue | 18–30° | Can stop |
| ◆ Black | Above 30° | Slows descent |

### 3.5 Automatic turning (idle wander)

When neither Left nor Right is pressed, a gentle sinusoidal wander keeps an
unattended snowman looking alive and biased back toward center:

```
turnPhase += delta * 0.5
// every 3–5 s pick a turn direction, biased toward center when |x| is large
turnIntensity = min(currentSpeed, 10) / 10
velocity.x += sin(turnPhase*0.3) * (turnAmplitude*0.7) * delta * turnIntensity * dir
```

### 3.6 Orientation and load transfer

Each grounded fixed step computes the signed angle between its incoming
and outgoing horizontal velocities using cross and dot products. The bank
signal is `clamp(atan2(meanSpeed * angle / dt, 9.81) / 0.70, -1, 1)`.
A straight traverse, a stop and free flight have zero turn load. This
one signal drives ski roll, inclination, hip shift, shoulders, head and
arms. The articulated groups under the body pivot react at different rates
while the lower ski frame continues to fit the terrain.

Above 0.5 units/s, yaw follows the shortest arc toward the travel tangent
with exponential response at 22/s and a 4 rad/s cap. A freestyle spin
has a separate camera correction. The skis pivot about the bearing edge
when rolled. `tests/ski-heading-tests.js` checks the world-space direction
of the pair during linked turns and braking.

---

## 4. Jumps & air

[`src/difficulty.ts`](../src/difficulty.ts) enables both `manualJump`
(straight jump and hop turn) and `autoJump` (terrain launch) on Blue, Black
and Expert. Bunny disables both. A held Space on Bunny produces the same
trajectory as coasting. See [jump eligibility](MEANINGFUL_JUMPS.md) for
which takeoffs qualify for tricks, landing grades and bonuses.

⚠️ `manualJump: false` + `autoJump: true` is **unsupported**: the auto-jump gate keeps
its `!jump` takeoff-precedence term, so holding Jump on such a tier would suppress
auto-pops and diverge from the no-input trajectory. No shipped tier uses it.

```
// Natural terrain lips / moguls. The separate designed-ramp test (§4.3) runs
// on the resulting grounded step. Skipped while Jump is held so a deliberate
// jump input wins on a combined lip+jump frame (#47); the
// `!jump` term is a no-op on every no-input/coasting frame, so the baseline is
// unchanged. A terrain auto-jump is never player-initiated: playerJump := false.
// `tuning.autoJump` gates the whole branch per tier.
if (!isInAir && tuning.autoJump && !jump && heightDifference < -0.8 && currentSpeed > 12 && jumpCooldown <= 0):
    verticalVelocity = lipLaunch ? naturalLipVelocity : 6 + currentSpeed * 0.3  // §4.3
    isInAir = true
    playerJump = false

// Manual jump (Space / touch) — straight pop when NOT steering. Marks this air
// phase player-initiated so the landing can grade it and award a boost (#47).
// `tuning.manualJump` gates the jump VERB per tier — this
// branch AND the hop turn below (a hop is bound to the jump input).
if (tuning.manualJump && jump && !isInAir && jumpCooldown <= 0 && steering == 0):
    tangent = clamp(gradient · horizontalVelocity, -10, 6)
    pop = min(14.5, 10 + currentSpeed * 0.4)
    dropPop = crossedDrop ? 7 + currentSpeed * 0.3 : 0
    verticalVelocity = min(16, max(dropPop, tangent + pop))
    isInAir = true
    jumpCooldown = 0.5
    playerJump = true

// Hop turn — Jump WHILE steering Left/Right (issue #48). A quick edge-set pivot:
// rotate the horizontal velocity toward the steer direction and scrub speed, with
// a small pop; land on a fresh edge committed to the new direction. Gated entirely
// behind jump+steer input, so it touches no coasting/plain-steer path.
if (tuning.manualJump && jump && !isInAir && jumpCooldown <= 0 && steering != 0):
    theta = steering * 0.4                          // HOP_PIVOT_ANGLE (~23°), right => +x
    (velocity.x, velocity.z) = rotate(velocity, theta) * 0.82   // HOP_SPEED_KEEP (scrub ~18%)
    verticalVelocity = tangent + 5.0                // small hop relative to the surface
    isInAir = true ; jumpCooldown = 0.45            // HOP_COOLDOWN
    carveCharge = 0 ; lastSteerDir = steering       // re-set the edge for the new line
    playerJump = false                              // a hop is a steering move, not a graded jump

// During flight, use only the airborne fraction dt of a crossing step.
// Held steering trims heading by up to 0.45 rad/s, within ±1.2 rad.
positionXZ += velocityXZ * (1 - exp(-0.05 * dt)) / 0.05
velocityXZ *= exp(-0.05 * dt)
pos.y += verticalVelocity * dt - airGravity * dt² / 2
verticalVelocity -= airGravity * dt
airTime += dt

// Bracket first contact within the fixed step by bisection. Resolve the
// normal and score there, then ride out the remaining fraction on the snow.
landingAirTime = airTime
vImpact = max(0, -dot(velocity3D, surfaceNormal))
landingForce = vImpact
landingImpact = min(0.5, vImpact * 0.015)
if (playerJump or freestyleAir):
    alignment = dot(velocityHeading, downhill)
    if wipeout (§4.2, Expert only):
        quality = WIPEOUT
        velocity *= (1 - landingImpact)
    elif !underRotated and alignment > 0.85 and vImpact < 24:
        quality = CLEAN
        velocity *= (1 + min(0.06, airTime*0.04))
    elif !underRotated and alignment > 0.55 and vImpact <= 30:
        quality = OK
    else:
        quality = SKETCHY
        velocity *= (1 - scrub)                 // §4.2
    airScoreDelta = quality==WIPEOUT ? 0 : round(airTime*100 + (quality==CLEAN ? 50 : 0) + trickScore)
else:                                           // ungraded auto-jump or hop
    velocity *= (1 - landingImpact)             // bleed speed on impact
jumpCooldown = 0.3
```

The timer and points use `landingAirTime` in seconds. The animation uses
`landingForce`, the incoming normal speed in world units/s. The ski spring
compresses first, followed by the body, a small rebound and a damped return.
Both springs use the analytic response to an impulse at contact. The main
loop forwards the contact once even when a frame spans several physics ticks.
Shake and audio use the same impact divided by 12.

Manual pops and Expert freestyle kickers receive a grade. The loop displays
the time and grade via `CourseModule.flashAir`. The kernel banks any air score
before a synchronous finish check, so a landing on the finish step still counts.
Only deliberate straight jumps set `playerJump` and qualify for clears and dodges.

**Scored obstacle clears (JP-2, #245 item 1).** The collision layer (§5) already
*suppresses* tree/rock hits while airborne-clear (`isJumpingHighAboveTrees` /
`isJumpingOverRock`); those silent saves are now surfaced and rewarded. Detection
lives in `collision.ts` (`ObstacleClear`: "the horizontal-overlap test would have
collided, but the suppression branch fired"), reported through an
`onObstaclesCleared` callback that runs **before** the finish check so a clear on
the finish frame still banks (#186 rationale). The policy is applied in
`snowman/index.ts`:

- **Clear bonus.** Only a straight manual jump earns this bonus. Expert terrain
  launches still qualify for separate trick and landing points.
- **Dedup:** one pass over an obstacle spans many overlap frames; the per-air-phase
  `clearedObstacles` set (fresh at every manual takeoff) counts it once.
- **Cap:** at most `CLEAR_MAX_PER_AIR = 3` scored clears per air phase.
- **Banking:** `CLEAR_SCORE = 75` per clear, via the same `bankAirScore` path as the
  landing score. `UpdateResult.obstacleCleared` (`'tree' | 'rock' | null`) surfaces
  the cue; the loop toasts `✦ CLEARED!` (`CourseModule.flashClear`).

Clears never touch `pos`/`velocity` — pinned by the harness's clear-provenance
check (identical trajectories with and without provenance; exactly one scored clear
per obstacle; cap honoured).

**Avalanche-dodge window (JP-3 — the #47 headline).** A *deliberate* jump carrying
the player over the slide front survives it. Implemented **at the loop's
`checkBurial()` site in `game/main-loop.ts`, never in the kernel** (#245): the pure
`resolveBurialOutcome(overlapping, isInAir, playerJump, dodgeAwarded)`
(`src/avalanche.ts`, pinned headlessly in `tests/avalanche-tests.js`) maps each
step's burial overlap to `safe` / `buried` / `dodgedFirst` / `dodged`:

- immune while the `playerJump` air phase lasts; the **first** dodging step of a
  slide banks `DODGE_SCORE = 250` (same air-score channel), toasts
  `🏔 DODGED THE AVALANCHE!`, and applies a one-shot `×1.10` horizontal escape
  impulse to help outrun the front after landing;
- **exploit guards:** auto-jump / hop air (`playerJump` false) is buried like
  grounded (provenance); `dodgeAwarded` (GameState, re-armed when the slide resets
  or a new run starts) caps it at one award per slide; without overlap the outcome
  is `safe` regardless of input, so holding Jump early does nothing — the award
  needs airborne overlap.
- **Timing.** Each 1/60 s step advances the boulders, then the skier. If the
  run is still active, the loop checks burial using the new physics position.
  A straight jump on the first overlapping step can dodge the slide. A later
  step in the same render frame cannot undo an earlier burial.

### 4.1 Freestyle tricks (#32 — Expert tier only)

On **Expert** (`ski.freestyleTricks`), manual jumps and terrain launches
both set `freestyleAir`. That flag enables airborne tricks and a graded landing.
Only a straight manual jump sets `playerJump`, which grants eligibility for
avalanche dodges and obstacle-clear rewards. Hop turns set neither flag.

**Held controls on a passive takeoff.** The kernel records the four direction
buttons held when a ramp or natural terrain lip launches the skier. A continuous
tuck or brake does not start a flip. Held steering keeps its lateral drift
without adding spin. A new press in the air starts the corresponding trick,
including a change of direction. Releasing a button re-arms only that button.
Landing, resetting or jumping manually clears the held-button mask. A deliberate
jump still accepts an immediate flip.

```
// Double gate: tuning.freestyleTricks (Expert only) AND the freestyleAir flag —
// set at a deliberate manual pop AND at an Expert kicker, so kicker air is a full
// freestyle phase (manual pops and kickers both count). playerJump (dodge/clear) is
// left FALSE on a kicker, so a passive lip launch is never dodge-worthy.
// Apply only newly pressed or re-armed directions. Air steering runs independently.
Left/Right : trickSpin ∓= 360 * delta      // SPIN_RATE_DEG (deg/s of yaw, right = +)
Up/Down    : trickFlip ±= 300 * delta      // FLIP_RATE_DEG (+ = frontflip, − = backflip)
Jump       : press in air → grab           // release a manual takeoff press first
             trickGrabTime += delta

// At touchdown, the landing branch settles the tricks (gradeFreestyleTrick):
spinHalves = floor((|trickSpin| + 60) / 180)   // completed 180s within SPIN_LAND_TOL_DEG
flips      = floor((|trickFlip| + 75) / 360)   // completed 360s within FLIP_LAND_TOL_DEG
underRotated = residual(trickSpin, 180) > 60 || residual(trickFlip, 360) > 75
trickScore = spinHalves*40 + flips*120 + (grab >= 0.25s ? grabTime*60 : 0)
if underRotated: trickScore *= 0.5   // SKETCHY unless WIPEOUT takes precedence
trickScore = round(trickScore)
airScoreDelta = quality==WIPEOUT ? 0 : round(airTime*100 + cleanBonus + trickScore)
trickName = "540 + BACKFLIP + GRAB"-style label (null when nothing completed)
```

**Launch, aerial pose and touchdown.** The rider crouches as a launchable
Expert crest approaches, then extends off the lip. A slower crossing keeps
the tails supported as the boots roll over the crest. The visual stance
uses the same speed and rise thresholds as the jump decision.

A straight pop staggers the skis. In Expert air, a spin, flip or grab draws
the bindings inward and crosses the shovels. The first trick sets which ski
passes over the other. Flex folds the torso, then the reaching arm follows
the moving tail in shoulder space. The body rotates about its mass centre
at y ≈ 3.1. Flip timing eases near upright and accelerates through inversion.
The camera cancels trick yaw, including a reversal through zero.

The pose previews up to 0.42 seconds along the current ballistic path, using
the same horizontal drag, gravity and snow surface as the kernel. It checks
a kicker crest separately when the preview ends beyond the drop. The rider
opens the skis before contact, matches the slope and transfers the remaining
spin bank into the torso. Near-complete flips ease upright while missed flips
stay visible. The actual input angles, flight path, landing grade, collision
tests and v6 score rules are unchanged. Reduced motion suppresses the new
ski crossing, scissor kick, grab reach and tuck.

See `src/snowman/flight.ts`, `air-pose.ts`, `ski-contact.ts` and `pose.ts`.
The tests in `aerial-pose-tests.js`, `ski-grab-tests.js` and
`kicker-rollover-tests.js` exercise the actual ski, arm and body geometry.
`tests/freestyle-tests.js` covers trick scoring, the camera and resets.

**Style/combo chain (JP-7 — loop-side, no kernel state).** Consecutive rewarded air
events — CLEAN landings, scored clears (JP-2), avalanche dodges (JP-3) — build a
multiplier on every point banked into the air score: ×1.25 per step, capped ×3
(`src/game/combo.ts`, the pure decision core). An OK landing holds the chain;
SKETCHY/wipeout breaks it; a run reset clears it. Order contract: an event's own
points ride the multiplier built by the events *before* it (the loop's
`bankAirScore` callback multiplies at the current step, then `aggregateEvents`
advances the chain from the substep result). The air toast carries the live label
(`✈ AIR 1.2s · 360 · CLEAN ×1.56`), and the result screen's air score total
reflects the multiplied points. **Physical spins (#244) — reserved seam:** once
heading is real kernel state, a landed 180 rides switch and the grade reads
heading-vs-velocity; combo.ts's event stream is where a switch-landing event slots
in without touching the multiplier math.

### 4.2 Impact-consistent grading & wipeouts (JP-4)

Landing harshness is **physical, not just aim**: the grade also reads the velocity
component *into* the landing surface —

```
n       = normalize(-∇x, 1, -∇z)                       // surface normal at the landing point
vImpact = max(0, -(vx, verticalVelocity, vz) · n)             // computed before verticalVelocity is zeroed
```

Touching down where the surface falls away along travel (a downslope transition)
absorbs the fall — `vImpact` drops — while flatting out from big air reads harsh
even perfectly aligned. Manual pops and Expert freestyle kickers use these grades.

- **CLEAN** additionally requires `vImpact < LAND_SOFT_NORMAL (24)`;
- `vImpact > LAND_HARSH_NORMAL (30)` forces **SKETCHY** with a deeper scrub
  (`min(0.5, landingImpact × 1.5)`). Other SKETCHY landings lose
  `max(0.08, landingImpact)` of horizontal speed.
- **WIPEOUT** (`tuning.wipeouts` tiers — Expert only): `vImpact >
  LAND_WIPEOUT_NORMAL (34)` **or** landing more than 120° into a somersault
  (`WIPEOUT_FLIP_RESIDUAL_DEG`; the flip is the only rotation whose residual can
  exceed 120° — a spin's residual to the nearest 180° maxes at 90°). A wipeout
  banks **zero** air score and `updateSnowman` routes it to the crash path
  (`showGameOver` → the #171 shatter): freestyle risk with real consequences.

The landing-monotonicity and wipeout checks cover these thresholds.
`tests/jump-flight-tests.js` also checks momentum, timing, surface contact
and normal impact across frame rates.

### 4.3 Designed air: kickers + lip-consistent launch (JP-6 — Expert)

**Kickers** (`DifficultyConfig.features?: KickerSpec[]` — Expert ships three;
absent ⇒ byte-identical terrain, the `terrain`-corridor guardrail pattern): sculpted
ramps sitting ON the course line, each `{ z, length, halfWidth, height }` — the
approach rises by a **quadratic ease (u²)** to the lip at `z` and then **drops**
(the tabletop face the auto-jump launches off), tapering smoothly (smootherstep) to
0 at `±halfWidth` around `laneX(z)`. u² is deliberate: flat at the entry (no kink
riding on) and **steepest at the lip** — how a real kicker is shaped, and what the
launch below converts to air; a smoothstep profile would flatten at the lip and
launch nothing on a steep base slope. The ramp term is added in the **one canonical height source**
(`mountains/terrain.ts` `kickerRampHeight`), consumed by both the mesh builder and
the physics sampler — the §2.2 shared-surface contract — and `setTerrainKickers`
resets the height cache like the corridor. Pinned by `tests/kicker-tests.js`.

**Designed lip crossing (introduced in v5).** The mesh spreads the drop over a two-unit
cell. A centered rider approaching at 13–25 m/s saw a maximum drop of 0.712
units in one 60 Hz step, below the natural jump threshold of 0.8. The Expert
kernel now intersects the grounded step with the lip after steering and drag.
It samples the shared taper at the crossing, starts at the rendered crest height
and integrates vertical motion only for the remaining fraction of that step.

```
crossing    = previousZ >= lip.z && nextZ < lip.z
forward     = -velocity.z
rise        = kickerRampHeight(crossingX, lip.z)
launch      = crossing && forward > 7 && rise > 0.8
pitch       = 2 × rise / length
initial_v_y = clamp(forward × pitch × LIP_K, LIP_MIN, LIP_MAX)
```

The speed component normal to the lip prevents a sideways skid from
triggering a launch. The center of the ramp gives more lift than the shoulders.
The pitch comes from the quadratic ramp at a fixed offset from the course
line. The launch requires `autoJump` and `lipLaunch`, an expired cooldown and
no manual jump or hop. A passive launch enables tricks on Expert and leaves
`playerJump` false, so the skier gains no dodge or clear reward.

Riders can coast over a ramp below the forward-speed threshold or build
speed to launch. The full-course tests include a clean landing from spawn.
`tests/kicker-launch-tests.js` checks a real approach, takeoff timing, side
and cooldown exclusions, control precedence and 15 centered takeoffs and
landings across all three ramps. Holding Up throughout must give the same
grade and air score as releasing it at takeoff. The full-course winnability
test separately checks that riders can out-ski the avalanche.

**Natural terrain launches.** The original one-tick drop trigger remains in
place for unmarked terrain. Expert derives lift from these slope samples.
The other jumping tiers keep the original velocity formula.

```
// In the auto-jump branch, when tuning.lipLaunch. NOTE: by the time the auto-jump
// condition (heightDifference < -0.8) has fired, pos is already PAST the drop, so
// the approach pitch is measured entirely from samples BEHIND pos — never against
// the dropped current height (which would read the ramp as negative slope and
// collapse every kicker to the LIP_MIN floor — Codex on #292).
u          = velocity / |velocity|                       // travel direction
slopeBehind = (h(pos − u·2) − h(pos − u·4)) / 2          // approach-ramp pitch (behind-only)
slopeAhead  = (h(pos + u·2) − h(pos)) / 2                // − = keeps dropping away ahead
Δslope      = max(0, slopeBehind − slopeAhead)           // convexity along travel
v_y         = clamp(speed · Δslope · LIP_K(1), LIP_MIN(4), LIP_MAX(16))
```

The physics harness checks the natural launch formula, cap and speed scaling.
Ordinary descents away from lips remain identical with either flag setting.

---

## 5. Collisions, bounds & game over

### 5.1 Trees

The [collision checks](../src/snowman/collision.ts) use a horizontal radius
of 2.5 units around each tree by default. An airborne skier clears the tree
when `pos.y > treePos.y + 5`, whether rising or descending. The live loop
enables these colliders when the forest is ready.

### 5.2 Rocks

[`src/mountains/rocks.ts`](../src/mountains/rocks.ts) gives rocks of
`size >= 1.25` a collision radius of `clamp(size * 0.75 + 0.75, 1.25, 3.0)`.
Scattered rocks and cliffs must clear both the current course line by
`5 + radius` and the spawn point by `10 + radius`. This exclusion also applies
to small decorative rocks. The winding courses add rock gates centered
8 units to either side of the line.

An airborne skier clears a rock when `pos.y > topY + 0.5`, including after
the apex. The hazard stores its summit height using the canonical sink
depth. Fixtures without `topY` fall back to `rock.y + rock.size * 0.7`.
See [rock clearance tests](../tests/rock-collision-height-tests.js) and
[tree clearance tests](../tests/tree-jump-collision-tests.js).

### 5.3 Boundaries & reset reasons

`updateSnowman` ends the run (`showGameOver(reason)`) when any of:

| Condition | Reason string |
|-----------|---------------|
| `pos.z < -195` | "You reached the end of the slope!" (a **finish**, not a crash) |
| `abs(pos.x) > 120` | "You went off the mountain!" |
| `!isInAir && pos.y < terrain - 0.5` (`fallThreshold`) | "You fell off the terrain!" |
| tree collision | "BANG!!! You hit a tree!" |
| exposed-rock collision | "BANG!!! You hit a rock!" |
| Expert wipeout | "WIPEOUT!!! Crashed on the landing!" |
| avalanche burial (main loop) | "Buried by avalanche!" |

The finish string is load-bearing — `showGameOver` keys the result screen,
best-time recording, and `CourseModule.onFinish` off it.

---

## 6. Determinism & the test-safe seam

Several browser tests drive the **real** `updateSnowman`, and a headless harness
compares trajectories against a frozen baseline. Two properties make this work:

1. **No-input identity.** The
   [physics invariant harness](../tests/verification/physics_invariant_harness.js)
   compares an untouched Blue coast with the frozen baseline and requires a
   maximum absolute trajectory difference of zero. It also checks braking,
   the transition from parallel to carve, the hop pivot and speed loss,
   and a final speed advantage of more than 12% for linked carves over
   rapid steering reversals. Jump checks cover takeoff precedence, grades,
   Bunny suppression, scored clear limits and lip launches. In the Blue
   fixture, a passive landing earns no boost or air score. Expert passive
   launches follow the separate freestyle rules in §4.1.
2. **Sources of randomness.** `RunContext` owns named seeded streams for gameplay,
   world construction and cosmetics. Auto-turn and avalanche decisions do not share
   draws with audio or particles. Run stamps include seed and physics version; custom
   `?seed=` worlds remain practice. The historical no-input kernel harness uses its
   own deterministic terrain and stays byte-identical; the world/camera/clock suites
   separately guard the shipped surface and loop.

The harnesses drive the kernel at a fixed `dt = 1/60`, and so does the **live loop**
(the fixed-timestep accumulator, §1) — the thing that runs is the thing that's tested.
`tests/verification/fixed_timestep_harness.js` proves it: stepping the kernel through
the accumulator at 30/50/144 FPS and a jittery rate traces a **byte-identical** path to
the 60 FPS run, and every fixed step stays under the tree collision radius (no tunneling
by construction). The accumulator changes only *when* steps run, never their content, so
the no-input identity above is untouched and the invariant harness is unaffected.

Regenerate the baseline only on a **deliberate** physics change — and note it is
**not** a verbatim copy of `src/snowman.ts`. The harness loads the baseline as a
*classic script* through `vm.runInContext` and reads `window.Snowman.updateSnowman`,
whereas `src/snowman.ts` re-exports `src/snowman/index.ts` as an ES module. A raw `git show <ref>:src/snowman.ts > …snowman_baseline.js`
would therefore write ESM `import`/`export` with no `window.Snowman`, and the next
`npm run test:verify` would fail. Instead, port the changed `updateSnowman` (plus the
helpers it calls) into the existing classic-wrapper shape: drop the
`import * as THREE from 'three'` line (the harness supplies a global `THREE` stub) and
the `export`s, and keep the trailing
`const Snowman = { … }; if (typeof window !== 'undefined') window.Snowman = Snowman;`
block. Re-add the header, then re-run `npm run test:verify`. (`tests/README.md` carries
the same note.)

---

## 7. Avalanche

Implemented in [`src/avalanche.ts`](../src/avalanche.ts) (`AvalancheSystem`), driven
from the main loop in [`src/game/main-loop.ts`](../src/game/main-loop.ts).

### 7.1 Trigger

The trigger distance is **per difficulty tier** (D3.2d): once the player has descended
`avalanche.triggerDistance` units past the last trigger point
(`lastAvalancheZ - pos.z > triggerDistance`) and `avalanche.enabled`, `trigger(playerPos)`
fires. **Blue** uses `80`. **Black** and **Expert** arm sooner at `60`.
**Bunny** disables the slide. The
tier's `avalanche` block lives in [`src/difficulty.ts`](../src/difficulty.ts) and is passed to
the `AvalancheSystem` by `scene-setup.ts`; `main-loop.ts` reads `avalanche.triggerDistance`.
`AVALANCHE_TRIGGER_DISTANCE`/`AVALANCHE_BOULDER_COUNT` are re-exported from `BLUE_AVALANCHE`
as the single source of truth for Blue.

### 7.2 Spawn (per-tier boulder count; 120 on Blue)

```
angle = (rand - 0.5) * π * 0.6         // arc behind the player
dist  = 25 + rand*15
pos   = playerPos + ( sin(angle)*dist , 8 + rand*6 , dist*cos(angle) )  // +z = uphill/behind
vel.z = -(slideSpeedBase + rand*slideSpeedJitter)   // toward player (downhill); Blue 7/3, Black 9/3
vel.x = (rand - 0.5) * 2
size  = 0.4 + rand*1.2
```

The boulder count and `slideSpeedBase`/`slideSpeedJitter` are the tier's `avalanche` block:
Blue spawns 120 boulders at `-(7 + rand*3)` m/s. Black and Expert spawn 150
at `-(9 + rand*3)`. The boulders draw from `gameplayRandom('avalanche')`
independently of powder effects.

### 7.3 Fixed-step physics

```
gravity = 18 ; friction = 0.98 ; bounce = 0.25
frictionFactor = friction ** (dt * 60)         // per-second decay (see note below)
vel.y -= gravity * dt ; pos += vel * dt
floorY = getTerrainHeight(pos.x, pos.z)        // requires setTerrainFunction()
if (pos.y < floorY + radius):                  // ground contact
    pos.y = floorY + radius
    vel.y *= -bounce
    vel.x *= frictionFactor ; vel.z *= frictionFactor
    vel.z -= 2 * dt                            // downhill slide acceleration
```

`setTerrainFunction(fn)` must be called before `update()` or boulders fall to
`y = 0` instead of following the slope.

**Frame-rate-independent friction.** Ground friction is a continuous per-second
decay, so — like the snowman's coast drag (§3.2, `dragFactor`) — it is raised to
`dt * 60` rather than applied once per frame. Applying the raw `0.98` each frame
made boulders decay ~4× less at the capped 10 FPS delta than at 60 FPS, so the
grounded-slide terminal speed `2·dt / (1 − friction)` scaled ~6× with frame time —
the avalanche reached farther and faster on slow devices, skewing burial (game-over)
fairness by frame rate. This is the same bug class as the snowman drag fix (PR #209).
`frictionFactor` is byte-identical at the 60 Hz baseline (`dt·60 == 1` exactly when
`dt == 1/60`, and `x ** 1 === x`), so existing avalanche tests are unchanged; only
off-60 Hz frames are corrected. Gated by
[`tests/verification/avalanche_framerate_harness.js`](../tests/verification/avalanche_framerate_harness.js)
(`npm run test:stress`), which fails hard on the per-frame-friction regression.

### 7.4 Queries (used by gameplay & UI)

| Method | Purpose | Metric |
|--------|---------|--------|
| `checkBurial(playerPos, hitRadius=2)` | burial unless dodged (§4) | **3D** dist < `hitRadius + size` |
| `getClosestDistance(playerPos)` | drives the warning UI | **2D** (x,z) nearest boulder |
| `hasPassed(playerPos)` | "you survived" → reset | more than 80% of boulders at `z < playerZ - 10` |

Two more reads serve the cosmetic layers only and decide nothing in gameplay:
`getFrontZ()` (the most downhill boulder as of the last render frame) and
`reaches(x, z, radius)` (any boulder within a horizontal radius). Tree shedding
uses them (§7.6).

### 7.5 Powder cloud (purely cosmetic — issue #49)

The slide is drawn as snow. The boulders are white, lumpy chunks (a detail-1
icosphere with fixed radial lumps from `shapeSnowClump`, with a cool emissive so
shadowed sides stay blue and not grey). They stay flat shaded, so the material
compiles to the same shader program as before. The clump mesh has a mean
radius of 1, so a boulder still looks its collision size; the collision radius
itself is `sizes[]`, not the mesh.

The tumbling boulders throw a **billowing powder cloud**. It is a pool of
`POWDER_COUNT = 260` alpha-blended (`depthWrite: false`) sprites drawn through the
shared snow billboard batch, the same approach as the ski snow-splash in
`snow.ts`, because each puff fades, expands and tints independently. The pool
size, and so the draw-call and triangle cost, did not change when the cloud was
reshaped.

- **Lifecycle.** Built once in the constructor (`_initPowder`), but **only when a
  `document` exists** — the headless Node avalanche tests construct the system with
  no DOM, so the pool stays empty and every powder call is a no-op there. Driven
  from `updateCosmetics(dt, viewer?, subject?)` once per render frame (so it only
  runs while the slide is `active`), cleared by `reset()` (`_hidePowder`), and freed
  by `dispose()`. Inactive puffs are kept `visible = false` so three skips them in
  the render traversal / transparent sort on the idle menu/gameplay path; emission
  flips a puff visible only while it is live.
- **Emission.** `_updatePowder` spawns 3–7 puffs per accumulated 1/60 s. About 62%
  (`POWDER_FRONT_SHARE`) are **front** puffs: born on the most downhill of three
  random boulders (`leadingBoulder`, biased toward the rider's lane), dense, carried
  along at 0.85× the boulder's downhill speed, and a third of them start 2.5–6 m up
  as the crown of the wall. The rest are the lighter haze the body of the slide
  trails. Round-robin over the pool; emission stops early once all puffs are in
  use, so the cloud reaches a steady density.
- **Per-puff motion.** Light gravity (`4.5`) and air drag (`0.55/s` front,
  `1.4/s` haze); the sprite expands as it ages (front up to 2.2×, haze up to 3×)
  over a `0.9–2.3 s` life (quick fade-in, then fade-out below 55% life remaining).
  Young puffs at the base are tinted cool and brighten to white as they rise.
- **The rider stays visible.** `powderSightFade` thins each puff by two rules: a
  lens fade (gone within `POWDER_LENS_NEAR = 3` of the camera, full by
  `POWDER_LENS_FAR = 13`) and a corridor fade along the line from the camera to the
  rider (down to `POWDER_SIGHT_MIN = 0.1` on the line, full
  `POWDER_SIGHT_RADIUS = 3.5` plus half the puff away from it). Puffs beyond the
  rider are untouched. A faded puff keeps `visible = true`; the batch skips it by
  opacity.
- **Determinism.** The powder is entirely cosmetic — it never reads or writes the
  snowman's `pos`/`velocity` or the boulder physics, and every draw comes from the
  private `cosmeticRandom('avalanchePowder')` stream, so the physics-invariant
  harness and the burial/`getClosestDistance`/`hasPassed` contracts are unchanged.
  Powder remains active under reduced motion, while the camera shake in §9 is disabled.

### 7.6 Trees in the slide's path (purely cosmetic)

[`src/tree-shed.ts`](../src/tree-shed.ts) takes the running slide as an optional
`SlideFront`. A tree is **struck** once per slide when the leading boulder is
within `FRONT_LEAD = 8` of it (and has not passed it by more than
`FRONT_DEPTH = 14`), a boulder is within `FRONT_REACH = 9.5`, and it is within
`FRONT_RADIUS = 75` of the rider. The lead is deliberate: the tree reacts a moment
before the snow arrives, like the air blast ahead of a real slide, so the reaction
is seen at the edge of the powder wall and not hidden inside it. One tree is
struck per `FRONT_INTERVAL = 0.2 s`, nearest the rider first. A struck tree
shudders for `SHAKE_TIME = 0.7 s` (a decaying wobble of its snow load,
`shudderLoad`), dumps its load to `keep × load`, and throws a burst of the
existing shed puffs (1.6× size). The tree re-ladens slowly afterwards, and a run
reset restores every tree. Inert under `prefers-reduced-motion`, like gust
shedding. Trees are not moved and their colliders are not touched.

---

## 8. Course timing & ghost

Implemented in [`src/course.ts`](../src/course.ts). Physics-adjacent: it reads the
snowman's position but applies no forces (gates are decorative and never collide).

- Geometry: `START_Z = -15`, `FINISH_Z = -195`, checkpoints at `-60, -105, -150`,
  `COURSE_LENGTH = 180` (1 unit = 1 m).
- The game samples the trajectory at a target interval of 0.05 s.
  Eligible canonical bests store splits and a trajectory per level, with a
  world seed and physics version for compatibility. The ghost skier and its
  live ahead/behind display are hidden (`GHOST_VISIBLE = false`).
- Regular eligible finishes compare against the player's previous best.
  A faster time earns a new record, a time within 10% earns silver, and a
  time within 25% earns bronze. [Daily Mountain](DAILY_CHALLENGE.md) keeps
  its own results.

---

## 9. Camera "juice"

In [`src/camera.ts`](../src/camera.ts) Auto limits its base distance to 17.5 m
so the ground moves visibly past the skis as the rider accelerates. Auto still
widens for obstacles, steep terrain, speed and jumps. Follow retains the
original 15–25 m range.

Effects in [`src/effects.ts`](../src/effects.ts) are applied in the render step and
then reverted so the camera manager's smoothing never re-ingests its own shake.

- **Speed FOV.** `BASE_FOV = 75` widens toward `MAX_FOV = 88` as speed approaches
  `FOV_SPEED_REF = 28`, smoothed at `dt*3`.
- **Shake.** Transient impulses (`addShake`, capped 2.5, decay `dt*4`) plus a
  sustained avalanche-proximity shake `danger² * 0.25`, where
  `danger = clamp((WARN_FAR - dist)/(WARN_FAR - WARN_NEAR))`, `WARN_NEAR = 9`,
  `WARN_FAR = 70`.
- All of the above is disabled under `prefers-reduced-motion`.
- **No screen tint.** The red screen-edge vignette was removed. A red gradient
  over white snow came out pink and read as a colour fault, and it sat above the
  HUD, so it discoloured the panels and buttons. The slide is now in frame (§9.1),
  so the tint is not needed to tell the player.
- **Warning strip.** `#avalancheBanner` is one compact row at the top centre: a
  red alert label (`avalancheWarningLabel`), the danger meter (`#avalancheMeter`)
  and the distance behind. It replaced a tall red banner with the meter under it,
  which covered the lane ahead in the chase view.

### 9.1 The avalanche view

The framing math is pure and lives in
[`src/camera-avalanche.ts`](../src/camera-avalanche.ts); `Camera` applies it. None
of it reads or writes simulation state, and all of it is dropped on
`initialize` / `setMode` / `resetView`.

- **Chase (Auto only).** `avalancheChaseWeight(distance)` runs from 0 at
  `CHASE_FAR = 46` to 1 at `CHASE_NEAR = 18`. With the slide close, Auto drops the
  old pull-back (which seated the camera inside the powder), lifts its transient
  pitch toward `CHASE_PITCH = 0.74` and eases its transient yaw to one shoulder
  (`CHASE_SIDE = 0.3` rad, the side Auto's clear-view choice already leans to, else
  the outside of the course; the side is held for the whole slide). The persisted
  manual zoom and orbit are never written. Follow and Orbit keep the player's own
  framing.
- **Look back (Auto, Follow, Orbit).** While **B** or the tray button is held the
  camera sweeps round the rider to a seat `LOOKBACK_RADIUS = 21` ahead of travel
  and `LOOKBACK_HEIGHT = 8.5` up, off one shoulder, aimed back up the hill
  (`lookBackPose`). It takes 0.22 s in and 0.24 s out, or cuts under reduced
  motion. It is a render-only override: the follow smoothing never sees the
  look-back seat, so releasing lands exactly on the normal view.
- **Release glance (Auto only).** On the frame the slab breaks the loop offers the
  camera one glance (`armAvalancheGlance`). The camera takes it only when the
  rider is on the snow and moving, no steering, brake or jump is held, the view is
  not being nudged by hand, and `laneObstacleEta` finds no tree or rock within
  `GLANCE_MIN_ETA = 1.8 s` ahead in a `GLANCE_LANE_HALF_WIDTH = 4.5` lane (widened
  by each obstacle's own size). A lane
  clear for `GLANCE_FULL_ETA = 3 s` gets the full glance (0.26 s in, 0.30 s hold,
  0.30 s out); a shorter clear lane gets a 0.08 s hold. If no clear moment comes
  within `GLANCE_PENDING = 1.2 s` the offer lapses. Any steering, brake or jump
  input, or an obstacle inside `GLANCE_ABORT_ETA = 1.1 s`, ends a running glance
  with a 0.12 s return. Input is never blocked. The glance is skipped under
  `prefers-reduced-motion` and under automation unless a test sets
  `window.testHooks.avalancheGlanceEnabled`.
- **First Person, Cameraman and Drone** take none of this. First Person has no
  rider to keep in frame, and the two cinematic cameras own their pose.

---

## 10. Constants quick reference

Tier-dependent values refer to Blue unless specified. See [§3](#3-skiing-model)
for the other levels. Source paths are relative to `src/`.

| Constant | Value | Where |
|----------|-------|-------|
| Fixed step / max steps per frame | 1/60 s / 8 | `game/main-loop.ts` |
| Start position / velocity | `z=-15`, `vz=-3.0` | `snowman/physics.ts` |
| Ground gravity (slope pull) | 12.25 | `difficulty.ts` |
| Air gravity | 16 | `difficulty.ts` |
| Base / max coast friction | 0.004 / 0.029 | `difficulty.ts` |
| Base authority (parallel/snowplow/carve) | 22 / 24 / 12 | `difficulty.ts`, `snowman/physics.ts` |
| Accel (tuck) | 11.5 | `difficulty.ts` |
| Straight grounded tuck drag factor | 0.75 × base drag | `snowman/physics.ts` |
| Brake decel (light → full wedge) | 3.925 → 7.10 (lerp by `plowCharge`) | `difficulty.ts` |
| Plow build / release rate | 1.6 / 4.0 per s | `snowman/physics.ts` |
| Max skid scrub (uncommitted) | 0.10 + 0.008 tax | `difficulty.ts`, `snowman/physics.ts` |
| Carve scrub relief | 0.92 | `snowman/physics.ts` |
| Carve build / release rate | 1.5 / 3.0 per s | `difficulty.ts` |
| Carve lock threshold (Blue) | `carveCharge > 0.6` | `difficulty.ts` |
| Hop turn pivot / speed-keep / pop / cooldown | 0.4 rad / 0.82 / 5.0 / 0.45 s | `snowman/physics.ts` |
| Manual pop relative to slope / natural lip (Blue) | `min(14.5, 10 + 0.4v)` / `6 + 0.3v` | `snowman/physics.ts` |
| Air drag rate | 0.05/s | `snowman/physics.ts` |
| Base landing scrub | `min(0.5, vImpact*0.015)` | `snowman/physics.ts` |
| Jump landing grade (CLEAN / OK align) | `> 0.85` / `> 0.55` | `snowman/physics.ts` |
| Landing impact bands (soft / harsh / wipeout, JP-4) | `vImpact` 24 / 30 / 34 m/s | `snowman/physics.ts` |
| Wipeout flip residual / harsh scrub factor (JP-4) | 120° / ×1.5 | `snowman/physics.ts` |
| Clean-landing boost (per s / cap) | `airTime*0.04` / `0.06` | `snowman/physics.ts` |
| Air score (per s / clean bonus) | `airTime*100` / `+50` | `snowman/physics.ts` |
| Obstacle clear score / cap per air (JP-2) | 75 / 3 | `snowman/physics.ts` |
| Avalanche dodge score / escape impulse (JP-3) | 250 / ×1.10 (once per slide) | `game/main-loop.ts` |
| Lip launch (JP-6): K / min / max / sample dist | 1.0 / 4 / 16 m/s / 2 u | `snowman/physics.ts` |
| Combo chain (JP-7): step factor / cap | ×1.25 / ×3 | `game/combo.ts` |
| Expert lip crossing | Forward > 7 m/s, rise > 0.8 u | `snowman/physics.ts` |
| Expert kickers (JP-6) | 3 × `{length 7, halfWidth 7, height 3.0}` (u² ramp) | `difficulty.ts` `features` |
| Freestyle spin / flip rate (Expert, #32) | 360 / 300 deg/s | `snowman/physics.ts` |
| Freestyle score (per 180° spin / 360° flip / grab s) | 40 / 120 / 60 | `snowman/physics.ts` |
| Freestyle landing tolerance (spin / flip residual) | 60° / 75° | `snowman/physics.ts` |
| Freestyle grab min hold / under-rotation penalty | 0.25 s / ×0.5 + SKETCHY | `snowman/physics.ts` |
| Body roll / tuck pitch limits | 0.42 / 0.50 rad | `snowman/pose.ts` |
| Tree collision radius | 2.5 | `snowman/collision.ts` |
| Rock hazard min size / radius clamp | 1.25 / `1.25 .. 3.0` | `mountains/rocks.ts`, `snowman/collision.ts` |
| Rock exclusion from lane / spawn | 5 / 10 plus radius | `mountains/rocks.ts` |
| Off-mountain / fall bounds | `abs(x)>120` / `terrain−0.5` | `snowman/collision.ts` |
| Downhill terrain bias | `(z+30)*0.12` for `z<-30` | `mountains/terrain.ts` |
| Avalanche trigger distance | Blue 80 / Black and Expert 60 / Bunny off | `difficulty.ts` |
| Avalanche count / initial speed | Blue 120 / `-(7+r*3)` · Black and Expert 150 / `-(9+r*3)` | `difficulty.ts` |
| Avalanche gravity / bounce / friction | 18 / 0.25 / 0.98 | `avalanche.ts` |
| Course length / checkpoints | 180 / `-60,-105,-150` | `course.ts` |
| FOV range / ref speed | 75–88 / 28 | `effects.ts` |
| Wind base / gust range / prevailing angle / gust rate | 2.4 / 4.8 / 0.35 rad / 0.7 rad/s | `wind.ts` |

---

## 11. Wind (cosmetic)

The [wind field](../src/wind.ts) advances once per rendered frame during
the intro and live descent. Trees, powder, flakes, scarf and sound share
the same sample. They do not move the skier or the collision geometry.
See [Wind, snow and sound](WIND.md) for current sway, snow-load and
audio behavior, including reduced motion and verification.
