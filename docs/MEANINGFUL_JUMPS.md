# Jumps, tricks and air score

SnowGlider ranks runs by **finish time**. Air points reward jumps and tricks
during a run. A clean landing can also improve the time by giving the skier
a small speed boost. See [Controls](CONTROLS.md)
for the inputs and [Physics §4](PHYSICS.md#4-jumps--air) for the equations.

## Which takeoffs qualify?

Bunny keeps the skier on the snow. On every other level, Jump takes
precedence over a terrain launch on the same simulation step. Steering
at takeoff turns a manual jump into a hop turn.

| Takeoff | Graded landing | Tricks | Clear bonus and avalanche dodge |
|---|---|---|---|
| Straight jump on Blue or Black | Yes | No | Yes |
| Straight jump on Expert | Yes | Yes | Yes |
| Natural lip on Blue or Black | No | No | No |
| Natural lip or designed kicker on Expert | Yes | Yes | No |
| Hop turn on any jumping level | No | No | No |

The [physics kernel](../src/snowman/physics.ts) sets two flags at takeoff.
`playerJump` identifies a straight manual jump. `freestyleAir` allows
Expert tricks. Either flag qualifies a landing for grading. Landing and
reset clear both flags so one jump cannot give the next one a bonus.

On Expert, hold Tuck over a kicker to fly straight. Release and press
it again in the air to start a frontflip. The same rule applies to any
direction held on a passive launch. To grab, hold Jump in the air for at
least 0.25 seconds. Release any manual takeoff press first. Ski crossing
and the extension before touchdown follow the pose automatically.

## What changes the result?

- **Landing.** The skier's alignment with the downhill direction, impact
  speed into the surface and completion of any rotations determine the grade.
  CLEAN boosts speed by up to 6% and adds 50 points. OK preserves speed.
  SKETCHY costs speed. A graded landing earns 100 points per second airborne
  plus trick credit, except for an Expert wipeout, which ends the run and
  awards no landing points.
- **Obstacle clear.** Any skier high enough in the air can pass over a tree or
  rock, including on descent. Only a straight manual jump earns the 75-point
  bonus, once per obstacle and up to three times per flight. The
  [collision checks](../src/snowman/collision.ts) detect clearance and
  [the snowman update](../src/snowman/index.ts) applies the scoring limits.
- **Avalanche dodge.** During a straight manual jump, overlapping a boulder
  protects the skier from burial while airborne. The first such overlap per
  slide awards 250 points and a 10% horizontal speed boost. The
  [fixed-step loop](../src/game/main-loop.ts) checks this after advancing the
  skier on each tick. Protection ends on landing.
- **Combos.** CLEAN landings, scored clears and dodges multiply subsequent
  air points by 1.25 per step, capped at 3×. OK holds the chain. SKETCHY,
  wipeout and a run reset clear it. [Combo logic](../src/game/combo.ts)
  stays separate from movement and ranking.

## Regression checks

Run `npm run test:verify` for no-input coasting, takeoff precedence, landing
grades, clear limits and Bunny jump suppression. Run the focused suites with

```sh
node tests/run-node-suite.js controls-cadence jump-flight kicker-launch freestyle \
  ski-grab aerial-pose tree-jump-collision rock-collision-height main-loop-avalanche
```

When checking a build on a phone, try a two-thumb hop turn, a held Tuck across
an Expert lip, a fresh flip input in flight and a grab after releasing Jump.
Retry on Bunny and verify that no Jump pad or trick prompt remains.
