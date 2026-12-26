# UI patterns and release checks

The start screen, result screen, account controls and in-game HUD use the same
dark translucent surfaces, rounded borders, readable labels and 44px minimum
interactive targets. Color supplements text and symbols; it never identifies a
difficulty or action on its own.

## Start and replay

- Keep the difficulty choices, Start and Offline play visible in the initial
  viewport. Use two columns for difficulty. Short landscape screens place play
  and help side by side; small portrait screens keep the same reading order.
- Put optional instructions behind native `details`/`summary` disclosures. Their
  chevrons match Camera, Controls, Stats and the guest account chip. Enter and
  Space toggle the focused disclosure without starting a run.
- The start card owns vertical scrolling. Expanded instructions must remain
  reachable without horizontal clipping or trapping the primary action.
- Reserve space for the account controls above the start card. Keep game HUD
  controls hidden while onboarding is active. Sign-in is optional for play.
- `styles/hud.css` owns HUD geometry; `styles/menu.css` owns onboarding geometry.
  Use the shared difficulty-picker factory for start and results. Do not restore
  inline `display:flex` when a layout is CSS-controlled.
- Start intent survives slow script loading and a required mountain rebuild.
  Only one run starts per gesture. Same-tier replay reuses the scene; changing
  tiers rebuilds geometry and resumes the requested run without a second menu.
  A shared run can preselect the level. Changing levels must clear a previous
  time to beat and preserve the date for a daily challenge.
- Unlock audio directly in the start or replay gesture, before a slow terrain
  rebuild. Keep local play available if sound or network initialization fails.
- The outfit picker is a disclosure that follows the play controls and the help
  row in the document, so Start comes first for keyboard users and opening it on
  a phone never moves Start. In the two-column desktop layout it sits under the
  title; when open, the title becomes one line and the picker takes the
  artwork's column, so the level picker and Start stay on screen beside it. On
  a phone the open picker is taller than the room below Start. Each slot is a
  `radiogroup` with one tab stop on the worn piece; arrow keys move within it. A locked piece stays focusable,
  is marked `aria-disabled`, and names how to earn it in its label and in visible
  text. A tick and a padlock mark the chosen and locked states without relying
  on colour.

## Welcome artwork and preparation

- The static inline SVG mountain and snowman need no external assets or extra renderer.
  Keep animation on the small HTML loading indicator: moving SVG groups caused
  startup driver waits in the phone diagnostic, even with transform/opacity-only
  animation. Pause the indicator when hidden and disable it with
  `prefers-reduced-motion`; it stops when loading finishes. Keep controls visible
  on short phones.
- Paint the menu before building the existing game scene. Share one preparation
  promise with early Start requests; never warm up by running physics or a second
  animation loop. Report actual loading/building/warming/ready milestones, not
  simulated percentages or a minimum loading duration.
- Required forest assets use the existing six-second fallback with identical
  placements. “Ready” describes the scene and its required assets; GPU uploads
  and shader compilation use the normal renderer path. Extra shader warmup needs
  device startup measurements and safe teardown handling. Three r184's
  `compileAsync()` also owns an internal polling timer that cannot be cancelled
  on teardown; an application timeout does not cancel that work.
- Welcome stays silent. The sound preference can change without downloading or
  playing the track; Play starts the existing music and effects in its gesture.
  Honor stored mute even before scene setup, and stop both audio systems on failure.
- A background startup error stays inline so the menu remains usable. An attempted
  Start opens recovery. Context loss after play begins retains the recovery modal.

## Offline, account and sharing

- Offline play is always discoverable. Explain that the game must finish loading
  online first in the same browser; sign-in/global scores require connectivity.
  Keep the install prompt inside the offline disclosure and update notifications
  inside the visible safe screen. Never imply that installing is required.
- Provider buttons show a busy state while auth initializes or a popup is open.
  Google, GitHub and Guest share one visual pattern. Apple remains hidden until
  configured. Guest bests stay local; guest upgrades retain their existing guards.
- Native sharing must start from the click/tap itself. Prepare optional images
  ahead of time; share text/link if the image is not ready. Cancellation is quiet,
  unsupported/failed sharing opens the explicit alternatives, and closing the
  alternatives restores focus. Never post automatically.
- Social options wrap within the viewport, with readable labels and at least
  44px targets. Do not truncate platform names or attach duplicate handlers on
  repeated results.
- Hide inactive floating controls using the dialog's existing `inert` state so
  they cannot cover result/share actions; restore them when play resumes.
- Results must show finite times and comparisons. Practice or ineligible
  finishes must not claim records or medals. Clear start/countdown messages before
  presenting results so they cannot cover replay or sharing controls.
- A result may carry one short notice under its summary, such as a newly earned
  outfit piece with a toggle to wear it. It stays inside the scrolling content,
  never among the pinned actions, and leaves focus on replay. Its text is added
  to the result announcement.
- Unavailable browser storage must not block boot, mute controls, results or
  replay. Use the safe offline-store helpers; persistence remains best-effort.

## Evidence required for UI changes

Run lint, all type-check projects, Node/physics invariants and the production
build. The CI browser matrix covers desktop Chromium/WebKit and iPhone/Android
portrait and landscape. `onboarding.spec.ts` checks viewport bounds and actual
hit targets, including 320×568 and 568×320; `panels.spec.ts` checks the HUD.
Startup/replay tests must exercise the real tier-rebuild path rather than a
webdriver-only shortcut. Auth/share tests mock provider boundaries without
signing into real accounts or posting to social networks.

`controls-node-tests.js` verifies that menu and summary touch events retain their
native default behavior without clearing a separate held gameplay input. A CSS
fix cannot compensate for a document handler that cancels the synthesized tap.

The production PWA suite separately verifies cached offline reloads, local
results and update behavior. Logic tests alone cannot prove responsive layout.
Keep before/after screenshots with the PR using `scripts/capture-hud-review.mjs`;
the script uses the player scene with EZ trees, not the automation fallback.

An announcement check also needs real provider popup completion, platform link
previews and real-device audio/native-share testing. Automated mocked providers
and emulated phones do not establish those external/device behaviors.
