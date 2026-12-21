# Troubleshooting SnowGlider

## A button moves or stops responding on replay

Record the browser, device, orientation, selected level and whether you started
from a shared link. Compare a same-level restart with a level change. Changing
levels rebuilds the scene and can expose a different problem from a simple reset.
Check the [control map](CONTROLS.md) first. Bunny hides Jump by design.

For a layout issue, include a screenshot showing the controls, HUD and browser
bars. For stuttering, use [local performance capture](DIAGNOSTICS.md) over
several runs. The [debug HUD](https://snowglider.ai/?debug) reports frame
timing and physics. Inspect private traces before sharing them.

## A score is missing

1. Check the level and run type. Each regular level has its own board. Daily
   results stay on the device. Practice runs and runs with compromised timing
   cannot set a ranked record.
2. Check whether the recap shows a device best, a pending save or a confirmed
   account save. A guest can claim the completed run from that screen. Signing
   into another account does not transfer the device best.
3. If a save is queued, stay signed in to the same account. The game retries
   while the page stays open, on reconnect and on the next visit. Both the user
   record and the leaderboard write must succeed. A confirmed personal best may be
   outside the public top ten.

## Sign-in fails

Use the Google or GitHub button directly so the browser can open the popup.
Check connectivity, popup blocking and whether the provider and domain are
enabled for the Firebase project. On localhost and 127.0.0.1, Firestore is
disabled. Test live saving on the deployed site.

Report the failed step, browser, OS and sanitized error code in
[#28](https://github.com/den-run-ai/snowglider/issues/28). Leave out account
identifiers and credentials. Avoid clearing site data while results are pending.

## The game fails to load

- **Local development.** Run `npm ci` and `npm start`, then open
  [localhost:8080](http://localhost:8080/). The module graph requires Vite
  when loading source files. For a production build, serve `dist/`.
- **Installed game.** Reconnect and apply a pending update from the start or
  result screen. See [offline recovery](OFFLINE.md#escape-hatch) if the old
  service worker keeps serving a broken build.
- **Deployment.** Check the [workflow](../.github/workflows/ci.yml) for the
  intended commit. Verify the tested artifact, offline checks, Firestore rule
  deployment and browser checks before diagnosing a Pages failure. See
  [score compatibility](SCORE-SCHEMA-VERSIONING.md) if older clients are affected.
