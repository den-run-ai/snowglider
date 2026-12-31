# ❄️ SnowGlider ❄️

[![CI/CD](https://github.com/den-run-ai/snowglider/actions/workflows/ci.yml/badge.svg)](https://github.com/den-run-ai/snowglider/actions/workflows/ci.yml)
[![codecov](https://codecov.io/gh/den-run-ai/snowglider/branch/main/graph/badge.svg)](https://codecov.io/gh/den-run-ai/snowglider)

A cheerful snowman shredding mountain snow powder in a playful Three.js animation. ⛄️🎿

[Play SnowGlider](https://snowglider.ai/) · [Watch the 24-second demo](https://snowglider.ai/demo/?no-sw=1)

[![Watch SnowGlider gameplay](https://snowglider.ai/demo/media/snowglider-beb34a08.webp)](https://snowglider.ai/demo/?no-sw=1)

## Play

[Play SnowGlider](https://snowglider.ai/) as a guest on a phone or desktop.
New players start on **Bunny**, a gentle run with no jumps or avalanche.
On **Blue** and **Black**, jump obstacles and stay ahead of the slide.
On **Expert**, ride a kicker and try a spin, flip or grab. Reach the gold arch
to record a time.

After a crash, watch the snowman tumble apart or tap **Skip**. Choose **Restart**
to try again, or pick a new level first. **Share & more** opens Daily Mountain,
sharing, your account and the leaderboard. Reduced motion goes straight to the recap.

Northern lights appear at dusk. [Ski under the aurora](https://snowglider.ai/?sky=aurora)
to keep the evening sky for the whole run.

| Action | Keyboard | Touch |
|---|---|---|
| Steer | ← / → or A / D | Tap left or right to steer. Hold for a long carve. |
| Tuck | ↑ or W | Hold Tuck without steering |
| Brake | ↓ or S | Hold Brake |
| Jump on Blue, Black or Expert | Space | Tap Jump |
| Change view | V | Next view |

Hold a smooth turn to carve and carry speed. Change directions quickly to
skid and slow down. Jump while steering for a hop turn. See the
[complete controls](docs/CONTROLS.md) and [jump and trick guide](docs/MEANINGFUL_JUMPS.md).

**Physics v9** checks avalanche contact at the skier’s current height on
the slope. This can change when the slide catches you. Personal bests and
leaderboards start fresh on all four levels. Each level has its own
leaderboard. Finish time determines rank. Air points are separate. Earlier
records are preserved under their original physics version.

### Save a run

You can play every level without an account. Device bests stay local.
To claim a completed guest run, choose the sign-in and save option on the
recap. Signing in later only restores that account's records. You can play
again while a save is pending. See [offline play](docs/OFFLINE.md).

## Challenge a friend

Use **Share link** or **Copy result + link** on the run recap. A friend can open
the same difficulty without signing in. A valid finish adds a time to beat.
Regular runs keep the mountain layout, with fresh variations on each attempt.
Daily Mountain repeats the same course and hazards. Custom mountains stay in
practice mode. A shared time is for comparison only.

Share the run image for a scannable invitation. After a wipeout, compatible
browsers can also share or download a short, silent clip of the crash animation.
The clip stays on the device until you share it. Restarting discards it.
Reduced motion disables clip capture.

## Run locally

Use Node.js 22.18 or later and npm. Linux browser downloads also require
`unzip`. From the cloned repository, run

```sh
npm ci
npm start
```

Open [localhost:8080](http://localhost:8080/). Vite serves the TypeScript
modules. Opening `index.html` directly from disk is unsupported. On localhost
and 127.0.0.1, Firestore is disabled and results stay local. A LAN address
can reach the configured Firebase project.

### Check a change

```sh
npm run lint
npm run typecheck:all
npm run build
bash scripts/verify-pages-dist.sh
npm test
```

Build before running the Node suites so the offline and cached-client checks
can inspect `dist/`. The [test guide](tests/README.md) covers browser tests,
cross-browser and mobile flows, production offline checks, coverage and
the physics baseline. Run `npm run test:firebase` with Java 21 to exercise
the rules in the emulator.

### Firebase and deployment

For a separate deployment, register a web app in your Firebase project, create
a Firestore database and configure the web app in
[firebase-bootstrap.js](src/boot/firebase-bootstrap.js) and the
[standalone auth page](auth.html). Enable the providers you use and authorize
the deployed domain. The game exposes Google, GitHub and anonymous Guest.
Apple support exists in the provider table but the main page omits its button.

The [CI workflow](.github/workflows/ci.yml) builds the site once. On `main`,
the test and offline jobs gate Firestore rules deployment. Pages packages
the same build after rules publish, and deployment also waits for the browser
checks. Forks need their own Firebase deployment configuration, Pages set
to GitHub Actions, and a review of [CNAME](CNAME) and the site URLs.

## Project guide

| Topic | Read |
|---|---|
| Priorities and release checks | [Roadmap](docs/ROADMAP.md) · [Changelog](docs/CHANGELOG.md) |
| Application structure | [Architecture](docs/ARCHITECTURE.md) · [Type checking](docs/TYPE_SAFETY.md) · [UI patterns](docs/UI_PATTERNS.md) |
| Mountain and skier | [Physics](docs/PHYSICS.md) · [Snow and lighting](docs/SNOW_RENDERING.md) · [Wind](docs/WIND.md) · [Render batching](docs/RENDER_BATCHING.md) · [Long run to the lake](docs/LONG_DESCENT.md) |
| Results and challenges | [Daily Mountain](docs/DAILY_CHALLENGE.md) · [Score versions](docs/SCORE-SCHEMA-VERSIONING.md) · [Analytics](docs/ANALYTICS.md) |
| Support and maintenance | [Troubleshooting](docs/TROUBLESHOOTING.md) · [Diagnostics](docs/DIAGNOSTICS.md) · [Screenshots and media](docs/ASSETS.md) |

Use the in-game feedback form or [open an issue](https://github.com/den-run-ai/snowglider/issues/new/choose).
For control problems, include the device, orientation, level and whether
the problem occurred on the first run or after a restart.

## License and credits

SnowGlider's source code and original assets are available under the [MIT
License](LICENSE). Bundled third-party material is excluded from that grant. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for attribution and its license.
The game features [“Bad Cat [Master Version]”](https://www.newgrounds.com/audio/listen/376737)
by Skullbeatz ([CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/)). The 24-second demos use a new original instrumental.
[Issue #418](https://github.com/den-run-ai/snowglider/issues/418) tracks verification
of the bundled recording's license.
