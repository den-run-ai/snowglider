# SnowGlider — Controls & Techniques

For the in-game guide and Controls panel, see [`index.html`](../index.html).
[Architecture §6](ARCHITECTURE.md#6-input) explains input handling and
[Physics §3](PHYSICS.md#3-skiing-model) covers the technique model.

## 1. Inputs

Keyboard and touch both drive the five ski inputs in
[`controls.ts`](../src/controls.ts). The pads show your current presses.
The simulation samples changes at each 60 Hz tick, so a quick tap between
screen refreshes still registers as a jump. Camera controls work separately.

| Keyboard or mouse | Touch | Effect | Authoritative detail |
|---|---|---|---|
| **← / →** or **A / D** | Tap ← / → | **Steer.** Start with short taps and release between turns. Hold for a longer carve. | [Physics §3.3](PHYSICS.md#33-ski-technique-the-skill-layer) |
| **↑ / W** | Hold Tuck (top center) | **Speed up.** The skier tucks when you accelerate without steering or braking. | [Physics §3.3](PHYSICS.md#33-ski-technique-the-skill-layer) |
| **↓ / S** | Hold Brake (bottom center) | **Brake.** Tap to slow down. Hold to stop on moderate slopes. | [Physics §3.4](PHYSICS.md#34-snowplow-brake-stop-slow-down-and-steep-slope-failure) |
| **Space** | Tap Jump (center) | **Jump.** A clean landing can earn a speed boost. | [Jump rewards](MEANINGFUL_JUMPS.md) |
| **Space + ← / →** | Hold ← / → and tap Jump with a second finger | **Hop turn.** Pivot quickly and lose some speed. | [Physics §4](PHYSICS.md#4-jumps--air) |
| **V** | Next view | Cycle through Auto → Follow → Orbit → First Person → Cameraman → Drone | [Camera controls](../src/game/lifecycle.ts) |
| **Q / E** or mouse drag | Camera tray orbit slider | Orbit around the skier. Mouse drag also adjusts pitch. | [Camera controls](../src/game/lifecycle.ts) |
| **C** | Recenter button | Recenter behind the skier | [Camera controls](../src/game/lifecycle.ts) |
| **+ / −** or mouse wheel | Camera tray + / − | Adjust zoom | [Camera controls](../src/game/lifecycle.ts) |
| Hold **B** | Hold **Hold to look back** in the camera tray | **Look back.** The camera swings round to face up the hill for as long as you hold, then returns. Steering keeps working. | [Avalanche view](../src/camera-avalanche.ts) |
| *(no input)* | — | **Idle wander** — a gentle auto-turn biased back toward center nudges the skier when neither steering direction is held. No-input coasting is the **deterministic baseline** and must stay byte-identical | [`PHYSICS.md` §3.5](PHYSICS.md#35-automatic-turning-idle-wander), §6 |

Manual orbit, recenter, zoom and look back work in Auto, Follow and Orbit. Use
**Next view** or a mode in the camera tray to change the view.

On a phone the camera tray starts folded, so looking back takes a tap to open
it first. With reduced motion the look back is a cut and not a sweep.

**Reset** starts the current run over. After a finish or crash, **Restart**
uses the selected level. Both paths clear held inputs and refresh the Jump pad
and trick hints for the level being played.

### Per-tier control availability

New players start on **Bunny**. A saved level takes precedence. Returning
players with a qualifying Blue finish and no saved choice start on Blue.

[`difficulty.ts`](../src/difficulty.ts) sets `ski.manualJump` and `ski.autoJump`.
The touch controls and guide hide Jump on Bunny. The physics kernel ignores
Space on that level and keeps the skier grounded over lips.

| Action | ● Bunny | ■ Blue | ◆ Black | ◆◆ Expert |
|---|---|---|---|---|
| Steer / Carve, Speed/Tuck, Brake/Snowplow | ✅ | ✅ | ✅ | ✅ |
| Jump (Space / center tap) | — | ✅ | ✅ | ✅ |
| Hop turn (Space + steer) | — | ✅ | ✅ | ✅ |
| Terrain auto-jump (lips loft you) | — | ✅ | ✅ | ✅ |
| Freestyle tricks in the air (#32) | — | — | — | ✅ |

## 2. Ski techniques

Control speed through the timing of your turns and how long you hold
Brake or Tuck. Watch the HUD for the change from parallel to carve.

| Technique | How to do it | Feel / trade-off |
|---|---|---|
| **Parallel turn** | Press or reverse ← / → | Skis skid into a tighter arc and lose speed. |
| **Carve** | Hold a smooth turn until the edge locks | A wider arc with deeper lean preserves more speed. Bunny engages sooner than Blue, Black or Expert. |
| **Snowplow / pizza** | Hold Brake | The wedge deepens as you hold. On steep pitches (◆ Black on the Slope HUD), even a full wedge only slows you. |
| **Tuck** | Hold ↑ / W with no steering | Gain speed in a straight line. Brake takes priority if both are held. |
| **Hop turn** | Jump while steering on the ground | Pivot quickly to change direction on a steep slope. |

### Freestyle tricks (◆◆ Expert)

Launch with a straight jump or ride a terrain lip on **Expert**. A hop turn
does not enable tricks. On a terrain launch, a direction held from the approach
will not start a trick. Release and press it again in the air, or press a new
direction. Holding Tuck across a kicker lets you take off without flipping.

| Trick | Keyboard | Touch | Notes |
|---|---|---|---|
| **Spin** | Hold ← / → in the air | Hold ← / → | Aim for a multiple of 180° |
| **Flip** | Hold ↑ / ↓ in the air | Hold Tuck / Brake | Up flips forward, Down flips backward |
| **Grab** | Hold Space in the air | Hold Jump | Release a manual takeoff press first. Hold the grab for at least 0.25 s to score. |

Combine spin and flip for a corked rotation. Landing mid-rotation costs
speed and trick points. A head-first landing ends the run. See
[Physics §4.1](PHYSICS.md#41-freestyle-tricks-32--expert-tier-only).

## 3. Notes for contributors

- **Coasting.** Preserve the frozen no-input trajectory. See
  [Physics §6](PHYSICS.md#6-determinism--the-test-safe-seam) for the
  verification harness and baseline.
- **Input ownership.** Each key and finger owns its own press. Sliding into
  another region releases the previous one. A key or finger still pressing
  the old region keeps that input active. Losing focus or hiding the tab
  clears held inputs. Keep the steering handler out of interactive controls,
  scrollable panels, the camera tray and the stats panel.
- **Check mobile changes.** Use `?debugTouchZones=1` to compare the pads with
  their active regions. Test rotation and replay across levels. Hiding the
  pads with `?hideTouchControls` leaves touch input enabled. The
  [input ownership](../tests/controls-input-ownership-tests.js) and
  [timing](../tests/controls-cadence-tests.js) suites cover mixed inputs and
  short taps.
- **Reduced motion.** The intro and cosmetic flex respect reduced motion.
  Automation skips the intro. Keep animation independent of scoring and
  movement.
