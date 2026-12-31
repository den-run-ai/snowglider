# SnowGlider roadmap

[Open issues](https://github.com/den-run-ai/snowglider/issues?q=is%3Aissue+is%3Aopen)
track the remaining work. This page groups it by the player experience it affects.
For completed changes see the [changelog](CHANGELOG.md). The
[original design reviews and refactoring plan](https://github.com/den-run-ai/snowglider/blob/0daaae395582a3e7aed9cf7f1a735567b329f887/docs/ROADMAP.md)
remain available for historical context.

## Release checks

| Area | What to verify next |
|---|---|
| First run and replay | On a physical phone, start on Bunny, crash, restart, then switch to a jumping level and back. Check that steering and Brake stay clear of the HUD, Jump follows the selected level, and held inputs clear. Repeat in landscape and after a Daily Mountain run. See [controls](CONTROLS.md) and [UI checks](UI_PATTERNS.md). |
| Input timing and analytics | On Safari for macOS and iOS, leave the game open across a sleep, then start a run and steer. `run_input_skew` reports runs whose control events were stamped ahead of the frame clock. Register the [GA4 custom definitions](ANALYTICS.md#custom-definitions), then compare first steering and results by browser and by new or returning visitor. On desktop, check that a first run shows the keys and that steering puts them away. |
| Account saving [#28](https://github.com/den-run-ai/snowglider/issues/28) | Exercise Google and GitHub popups on desktop and mobile, a guest claiming a finished run, a second account on the same device, and reconnect after an interrupted save. Confirm the account best and matching leaderboard entry. Keep replay available during a pending save. |
| Audio [#249](https://github.com/den-run-ai/snowglider/issues/249) | Verify music, effects, mute, interruption and replay on iOS and Android hardware, including a level change. |
| Snow [#246](https://github.com/den-run-ai/snowglider/issues/246) and lighting [#297](https://github.com/den-run-ai/snowglider/issues/297) | Review the appearance and refill time of packed tracks separately from fresh grooves. Check low-sun shadows and horizon seams at sun phases 0, 0.5 and 1 on desktop and mobile GPUs. |
| Rendering [#248](https://github.com/den-run-ai/snowglider/issues/248) | Reuse the [render comparison workflow](../.github/workflows/render-review.yml) for scene captures. Reconcile the overlay work in [draft #219](https://github.com/den-run-ai/snowglider/pull/219) and approve persistent baselines before relying on pixel comparisons to block regressions. |
| Repeated play [#227](https://github.com/den-run-ai/snowglider/issues/227) | Check listener and GPU resource lifetimes over repeated course rebuilds. Changing a level can now dispose and remount the scene. Measure frame times and stalls across runs with [performance capture](DIAGNOSTICS.md). |

Emulated phones help catch layout regressions. Physical devices are still needed
to assess touch comfort, audio behavior and sustained performance. A frame-time
trace alone cannot establish thermal throttling.

## Playing again and sharing

- **First descent.** New players start on Bunny. All four levels are open to
  guests. The recap shows progress and offers another run or the daily challenge.
  Use [attempt and return events](ANALYTICS.md) to compare retries after crashes
  and finishes, separating known automation from player activity.
- **Daily Mountain.** [Daily invitations](DAILY_CHALLENGE.md) reproduce the
  mountain and hazards for the selected UTC date, level and rules. Ordinary
  shared runs retain the layout but allow fresh variation. Verify a friend's
  target, a retry and the next day's rollover. Daily records stay on the device.
  Global daily ranking would need its own eligibility and storage rules.
- **Ranked runs.** [Physics v8](PHYSICS.md) has separate boards for Bunny, Blue,
  Black and Expert. Time determines rank. Air points reward tricks and clean
  landings. Keep [previous score schemas](SCORE-SCHEMA-VERSIONING.md) readable
  and isolated. Signing in must never claim another player's device best.
- **Historical scores and ghosts** [#235](https://github.com/den-run-ai/snowglider/issues/235).
  Review old data by version and level before any cleanup. The old purge script
  only scans three unversioned boards using one floor. Local ghost samples and
  splits are recorded, but [visible playback](../src/course.ts) is disabled.
  A global ghost or server-side replay check would be a separate feature.

## Before wider distribution

- [Music rights #418](https://github.com/den-run-ai/snowglider/issues/418).
  Confirm the grant for the exact bundled recording or replace it before using
  that track in promotional clips or expanding to monetized distribution.
- [Data retention #419](https://github.com/den-run-ai/snowglider/issues/419).
  New profile writes omit provider email. Address historical fields, retention
  and export or deletion across Auth, profiles, all boards, analytics and local
  data. Include recovery from partial failures.
- [Media and screenshots](ASSETS.md). Keep existing asset URLs working. The
  [demo recorder proposal](https://github.com/den-run-ai/snowglider/pull/208)
  still needs verification against the current game.

## Gameplay experiments

| Proposal | Starting point and remaining question |
|---|---|
| [Descent variety #381](https://github.com/den-run-ai/snowglider/issues/381) | Build on the existing course, Expert kickers, avalanche, [wind](WIND.md) and [combos](MEANINGFUL_JUMPS.md). Try alternate lines, surface changes, tier-specific hazards or near misses one at a time. Preserve a learnable route. The agent proposal in #366 was dropped. |
| [Long run to the lake](LONG_DESCENT.md) | A finisher is offered an unranked 340 m run on the result sheet (`?descent=long`). It continues below today's finish through meadows, boulder gardens and cabins to the lake, and its lower half tightens from Bunny to Expert. Not built: the summit ridge and the chute above the start, per-level start heights, and a best time of its own. Open questions: how many finishers take the offer (the `course` analytics label, once its GA4 dimension is registered) and whether the gardens are the right difficulty for real players. Before it can be ranked it needs its own world or physics version, new boards and rules, re-measured floors and physical-phone frame times. |
| [Independent heading #244](https://github.com/den-run-ai/snowglider/issues/244) | Carving already turns the velocity vector. Compare independent ski heading against the current ranked physics for slip, S-turns, traverses and switch landings. Verify no-input coasting and all-tier completion before changing ranked physics. |
| [Night skiing #300](https://github.com/den-run-ai/snowglider/issues/300) | Evaluate exposure, sky and shadow behavior beyond the current bounded daylight cycle. See [snow rendering](SNOW_RENDERING.md). |
| [Tilt controls #24](https://github.com/den-run-ai/snowglider/issues/24) and [pause/save #39](https://github.com/den-run-ai/snowglider/issues/39) | Explicit tilt input, optional assists and resuming a saved run are separate proposals. The existing background pause does not save a run. |

## Engineering backlog

- [Deterministic world #403](https://github.com/den-run-ai/snowglider/issues/403).
  The shared terrain surface, fixed-step simulation, named random streams,
  terrain sightline check, batching and adaptive quality are in place. Remaining
  work includes serializable simulation state, an immutable obstacle description
  and full obstacle and near-plane camera clearance. See [architecture](ARCHITECTURE.md).
- [Type coverage #367](https://github.com/den-run-ai/snowglider/issues/367)
  and [baseline regeneration #137](https://github.com/den-run-ai/snowglider/issues/137).
  Reduce the [legacy exceptions](TYPE_SAFETY.md) and simplify deliberate updates
  to the [physics verification harness](../tests/README.md#verification-harness).
- [Preview deployments #190](https://github.com/den-run-ai/snowglider/issues/190)
  and [Firebase Performance #30](https://github.com/den-run-ai/snowglider/issues/30)
  remain separate infrastructure proposals. Local diagnostics are available now.
- The framework and map ideas in [#36](https://github.com/den-run-ai/snowglider/issues/36),
  [#38](https://github.com/den-run-ai/snowglider/issues/38),
  [#40](https://github.com/den-run-ai/snowglider/issues/40) and
  [#41](https://github.com/den-run-ai/snowglider/issues/41) are exploratory.
