# SnowGlider telemetry

The browser sends gameplay events and bounded diagnostic summaries to Firebase Analytics.
The private reporter reads Firestore score/profile data and, when configured, GA4 reports.
These answer different questions: Firestore records signed-in players and their current
personal bests; GA4 measures visits, events and diagnostics, including signed-out players.
Neither is a complete census when collection is blocked or unavailable.

## Private reports

```bash
npm run analytics -- --sa /private/path/service-account.json --ga-property <numeric-id> --hostname snowglider.ai
# After registering the is_bot custom dimension:
npm run analytics -- --sa /private/path/service-account.json --ga-property <numeric-id> --hostname snowglider.ai --traffic human
# List the custom definitions the property lacks. Add --apply to register them:
npm run analytics:definitions -- --sa /private/path/service-account.json --ga-property <numeric-id>
```

The output is `analytics-out/report.html` and `report.json`. On POSIX systems, report files
are owner-only (`0600`), including overwritten exports; newly created output directories
use `0700`. Existing directory permissions are unchanged. Keep the service-account key
outside the repository; `--sa`, `SNOWGLIDER_SA` or `GOOGLE_APPLICATION_CREDENTIALS` selects
it. Legacy auto-discovery of ignored key files in the checkout remains supported.

| Option | Effect |
|---|---|
| `--ga-property <id>` / `GA4_PROPERTY_ID` | Query a GA4 numeric property ID, not a `G-…` measurement ID |
| `--hostname <hostname>` | Restrict GA4 to one exact host; omitted means all hosts. Use `snowglider.ai` for production reports |
| `--traffic all` (default) | All traffic; explicitly includes automation and untagged events |
| `--traffic human` | Only events explicitly tagged `is_bot=false` |
| `--traffic bot` | Only events explicitly tagged `is_bot=true` |
| `--redact` | Replace player names/IDs with stable pseudonyms; still a private report |
| `--out <dir>` | Change output directory; only the default `analytics-out/` is automatically ignored |
| `--json-only` / `--open` | Skip HTML / open HTML locally |

GA4 requires the **Analytics Data API** enabled on the service account's project and the
service-account email added as a **Viewer** in GA4 → Admin → Property Access Management.
Firebase administrator access alone does not grant GA4 report access. Missing credentials,
disabled APIs or denied permissions are access failures, not evidence of zero traffic.
The reporter explains GA4 failures while preserving the Firestore report. Every HTTP
request has a 30-second deadline.

### Interpreting the results

- Gameplay scores use the current `PHYSICS_VERSION` and the per-level limits in
  [score-limits.ts](../src/score-limits.ts). All four regular levels have ranked
  boards. Daily and practice finishes do not appear on them. The report excludes
  previous seasons.
- Firestore timelines show latest login/current personal-best dates, **not** visit/run
  counts. The finish distribution includes a player's best in each completed tier; it is
  not a distribution of every attempt. Guests are intentionally absent from Firestore.
- GA4 totals cover **28 complete days ending yesterday**. Spike detection uses 90 complete
  days in the **GA4 property's timezone**, preserves zero-event days, and paginates the
  event history. It fails visibly when the timezone or full history cannot be verified.
  Yesterday can still change as delayed events arrive; an alert is a lead to investigate.
- Anomalies compare each day to the preceding 28-day median/MAD and require at least seven
  days of history, 15 events, 3× baseline and robust-z ≥ 3.5. They do not establish causation
  or distinguish a release, a new event, automation, renewed traffic or a regression.
- Hostname filtering uses GA4's built-in `hostName` dimension and requires no custom
  definition. Use `--hostname snowglider.ai` for production reports; it does not include
  subdomains automatically. It applies together with any traffic filter. This only changes
  the GA4 report; Firestore is still the selected project's current score/profile snapshot.
- Traffic filters require an event-scoped custom dimension named `is_bot`. They include
  **only explicit tags**. The Analytics tag configuration carries `is_bot` and `app_build`,
  so the SDK's own page views, sessions and engagement events are tagged like gameplay
  events. Events from older clients, and everything sent before the dimension was
  registered, stay untagged and disappear from either filtered view. Filtered
  session/user metrics must not be treated as a complete human audience. A filtered
  report stops with the cause when `is_bot` is not registered.
- The report surfaces thresholding, sampling, `(other)` aggregation and data-truncation
  warnings from every response, including empty reports and later pages. Historical
  retention or other truncation can omit events: zero rows do not prove there were none.
  Event-name source scanning is a coverage hint, not proof of delivered events or correct
  parameters; parameters, asset failures and production delivery remain explicit manual checks.

Analytics initializes only on `snowglider.ai` and `www.snowglider.ai`. Local, LAN,
preview and fork hosts skip the Analytics SDK, including its automatic page-view/session
collection. This gate does not change authentication or Firestore availability.

### Custom definitions

GA4 reports can read an event parameter only after it is registered on the property as
an event-scoped custom dimension or metric. **Registration is not retroactive.** Events
sent before it keep the parameter in storage that reports cannot reach. Until a
parameter is registered, the fixed event names (`run_bunny`, `run_automated` and the
other markers) and GA4's built-in dimensions are the only way to split results.

[`scripts/ga4-definitions.mjs`](../scripts/ga4-definitions.mjs) holds the list the
client needs. `npm run analytics:definitions` compares it with the property and
changes nothing. Add `--apply` to register what is missing. Both use the Google
Analytics Admin API, which must be enabled on the service account's project. Listing
needs the Viewer role on the property and `--apply` needs Editor. The same list can
be entered by hand under GA4 → Admin → Custom definitions.

Every private report repeats this check through the Data API, which needs no extra
access. It names the unregistered parameters in a warning. A test fails when a run
event sends a parameter the list lacks.

| Dimension | Parameter of | Values |
|---|---|---|
| `is_bot`, `app_build` | Every event | `true`/`false`; the deployed build label |
| `difficulty` | Run events and page markers | `bunny`, `blue`, `black`, `expert` |
| `run_attempt`, `run_mode`, `course`, `challenge_entry`, `funnel_version` | Run events | See the funnel below |
| `sim_bucket` | Run markers | `under_5`, `5_to_20`, `20_plus` |
| `reason` | `game_over`, `scene_rebuild_failed` | Fixed crash message or startup failure category |
| `score_eligible`, `timing_compromised`, `practice`, `physics_version` | Run events | Ranking context |
| `level` | `session_health`, `physics_anomaly` | Frame-rate verdict |
| `error_type`, `error_code`, `error_source` | `client_error`, `unhandled_rejection` | Allowlisted values |
| `stage` | `share_result`, `startup_failed` | Share action (`intent`, `clipboard`, `handoff`) or startup phase (`preload`, `after_play`) |
| `category` | `feedback_submitted`, `diag_note` | Form or note category |

The custom metrics are `time` (seconds at the result) and `fps` (average frame rate
of a health sample). `method` on `share_result` and `login` needs no registration.
GA4 reports it through a built-in dimension.

### Campaign links

GA4 reads `utm_source`, `utm_medium` and `utm_campaign` from the landing address.
A visitor who types the address, or follows a link without these, is reported as
Direct and cannot be told apart from a returning player's bookmark. Give every
video description, post and profile link its own tagged address.

`?play=<level>` preselects a level on the start menu and still waits for the
player to press Start. Use it when the linked material shows one level, for
example `https://snowglider.ai/?play=expert&utm_source=<site>&utm_medium=video&utm_campaign=<name>`.
The level key does not start a run by itself and does not mark the run as a
friend invitation.

## Gameplay and performance dimensions

Count finishes with `complete_run`. The separate `new_high_score` signal compares a
signed-in player's time with their locally known account best before server confirmation.
Run events include `difficulty`, `physics_version`, `practice`
and `timing_compromised` context. Register event-scoped dimensions for filtering and
comparing releases. The four fixed course markers below also work on GA4 properties
without custom dimensions. Never construct event names from parameters or release IDs.

### Playable-run funnel (version 2)

Filter new funnel analysis to `funnel_version = 2`; older start/reset counts used different
boundaries and cannot be repaired retrospectively.

| Event | Boundary |
|---|---|
| `game_start` | First active, visible gameplay frame, after assets and any intro. Includes in-game Reset and same-level Restart; loading intent and visibility resumes do not add a start. |
| `game_reset` | A previously playable attempt is replaced. Initial setup and repeated preparation do not count. Its context describes the replaced attempt. |
| `complete_run` | Reaching the finish, once per attempt, whether or not score storage/auth works. `score_eligible` separates valid ranked results from practice, compromised timing and invalid score times. |
| `game_over` | A crash, once per attempt. Fatal animation-loop failures use the fixed `runtime_error` reason; raw exceptions remain in the sanitized diagnostics channel. |

`run_attempt` is bounded to `first`, `second` or `later`. A counter capped at three lives
in `sessionStorage` so a difficulty change/reload in the same tab preserves replay context.
It contains no account identifier, run seed, nonce or timestamp. If storage is blocked,
the count falls back to this page's memory. This is a **tab-run category**, not a first-ever
player or a GA4-session identifier; browser session restoration can retain the counter. Register
`run_attempt`, `funnel_version` and `score_eligible` as event-scoped dimensions for GA4
explorations. Use GA4's audience/cohort tools separately for next-day returns.

`run_mode` is bounded to `regular`, `practice` or `daily`; `challenge_entry` is
`none`, `daily` or `friend`. Both describe the locked run at its playable start,
not later URL edits. Register both as event-scoped dimensions. Daily finishes
deliberately retain `practice = true` and `score_eligible = false` to isolate them
from canonical ranking; include them when measuring gameplay, completion and replay.
These fields emit no challenge date, seed, identifier, nonce or shared target.

`course` is `classic` or `long`. It names the course the scene was built with and is
fixed at the playable start, like `run_mode`. `long` is the unranked long run to the
lake that a finished run is offered on its result sheet (see
[LONG_DESCENT.md](LONG_DESCENT.md)); such a run always has `practice = true` and
`score_eligible = false`. Count `course_switch_requested` with `course = classic`
to identify players who took the offer. Direct links can also start a long run.
Split `game_start`, `game_over` and `complete_run` by `course` to measure each
course separately. Only events after registration of the event-scoped `course`
dimension can be split this way in GA4 reports.

`challenge_entry=friend` indicates a run opened from a shared link. A daily link
qualifies with a valid `beat` target or a single `via=share` marker. Regular and
practice links use `via=share` with a matching `play` level. Count targetless
invitations, including shared crashes, when measuring incoming play.

For outgoing actions, `share_result` records the `method` and `stage`. The stage
distinguishes a platform link (`intent`), a copy (`clipboard`) and a native share
(`handoff`). None confirms that a post was published or a friend played.

### Investigating gaps after Start

The private HTML and JSON reports cover the last seven complete GA4 property days,
broken down by device, first acquisition channel, browser, operating system and new
or returning visitor. A change confined to one browser engine or one platform shows
in the browser and system groups. New or returning separates first visits from
players who already knew the game. Five closed GA4 funnels start at `game_start`
and count active users who reach the first checkpoint, exceed the timing limit,
crash or finish, crash or finish within 20 seconds, or start again within 10 minutes. A second start can
follow Reset or a course switch. A fast crash can increase the 20-second rate.

A sixth funnel starts at `replay_requested` and checks for `replay_first_frame`
within two minutes. A seventh applies the same window to `course_switch_requested`
and `course_switch_first_frame`. Each counts its own requesters. Older clients
can include course changes in replays or lack frame confirmation. Compare complete
days after deployment.
GA4 can match across attempts or sessions, so these are user counts. A later
successful retry can mask a failed request by the same person.
Use the first step of each funnel as its denominator. This is not a day-one cohort.
The separate event table uses distinct total users per event. Users can appear in
multiple groups. Do not subtract these rows to infer a sequence or an exit count.
A failed funnel query is marked unavailable. The other reports stay usable.

The tables break down starts, finishes, crashes and switches by course, startup
failures by stage, and crashes and failed scene changes by reason. They also show
starts by `run_attempt` and `app_build`, first steering and interruptions by
`sim_bucket`, and `run_slow` by `sim_bucket` and `app_build`. Each is marked
unavailable until its parameter is registered.
Check the build label on the client when evaluating a deployment. Cached clients
can keep running older code. A missing marker on a build from before its introduction
cannot establish that the corresponding action failed.

Each page marker fires at most once per document, even when a tier change remounts
the scene. Menu readiness and loading can occur in either order relative to input.

| Page marker | Observation |
|---|---|
| `menu_ready`, `play_requested` | A playable start menu was built, then the menu accepted a play request. |
| `mountain_ready`, `startup_failed` | The startup status reported ready or failed with the menu still open. The failure stage is `preload` before a play request or `after_play` after one. Very early script failures can precede telemetry. |
| `startup_no_graphics`, `startup_load_failed`, `startup_error` | Why the startup counted by `startup_failed` failed, at most one per document. The browser could not create a WebGL context, a script or module did not load, or the game raised another error. A lost context reports `graphics_lost` instead. |
| `graphics_lost` | A WebGL context loss reached the scene handler. This can happen outside a run. |

After the menu closes, a failed level or course rebuild sends `scene_rebuild_failed`
with the destination difficulty and one of the three startup causes as its reason.
It creates no playable attempt. A lost context still has its own marker.

Each run marker fires at most once per playable attempt. Some carry a `sim_bucket`
of `under_5`, `5_to_20` or `20_plus` based on simulated seconds, with cutoffs at
5 and 20. Register it as an event-scoped dimension to inspect timing. The markers
do not contain raw input, precise positions, a persistent ID or an input timeline.

| Run marker | Observation |
|---|---|
| `run_bunny`, `run_blue`, `run_black`, `run_expert` | One selected course at playable start. |
| `run_automated` | The client's existing automation check matched. Absence cannot certify a human. |
| `run_first_frame` | Rendering returned after a physics step. Actual display on the GPU is unverified. |
| `run_touch`, `run_touch_steer` | First gameplay touch and first touch that acquired a steering pad, including a slide onto it. UI gestures are excluded. A brief tap can end between physics ticks. |
| `run_first_steer`, `run_first_tuck` | First sampled single steering direction and first sampled acceleration, independently. |
| `run_held_steer` | A continuous half second in one steering direction, measured over 30 fixed steps. |
| `run_input_skew` | A control event was stamped more than 100 ms ahead of the frame clock, so it was applied on arrival. Compare its users with `run_first_steer` by browser. It does not measure the size of the gap. |
| `run_5s`, `run_first_checkpoint` | Five simulated seconds and reaching the first checkpoint plane, independently. A collision on the crossing step still counts once. |
| `run_slow` | More than 250 ms of simulation time was dropped over the attempt. Timing excludes the initial synchronous draw at spawn. A stall between that draw and the first advancing frame still counts. |
| `run_slow_opening`, `run_slow_spike`, `run_slow_cumulative` | One category per threshold crossing. Opening means the first advancing render had yet to complete. After that, a spike dropped more than 250 ms in one interval, while cumulative loss needed multiple intervals. |
| `finish_timing_blocked` | A plausible finish on a ranked world lost eligibility due to dropped time. Excludes crashes, practice and invalid finish times. This measures eligibility before any account save. |
| `run_hidden`, `run_resumed` | A running page went into the background or received pagehide, then became visible again if it resumed. A hidden tab can return. |
| `result_hidden` | The page was hidden after the outcome but before the visible recap, including during crash or finish animations. A later return can still record `result_shown`. |
| `result_shown` | The recap was revealed while visible, after any crash or finish preview. |
| `replay_requested` | Restart or the daily action followed a visible recap. Earlier clients could also report restarts before the recap appeared. This event uses the previous level. |
| `replay_first_frame` | The destination run rendered after advancing physics following a visible recap and a replay request. Includes same-level retries, level changes and the daily action. Excludes in-game Reset and menu starts. Uses the destination level. |
| `course_switch_requested`, `course_switch_first_frame` | A player switched between Classic and Long from a visible recap. The request carries the source course. The first frame after advancing physics carries the destination course. These switches are excluded from the replay pair. |

A first desktop run shows the steering keys until the player steers
([`steer-prompt.ts`](../src/ui/steer-prompt.ts)). It sends no event of its own.
Compare `run_first_steer` users with `game_start` users on desktop across that
release, and read `run_first_steer` by `sim_bucket` once it is registered.

For an apparent loss before a result, check first frame, input, five seconds and
checkpoint reach by tier. Check interruptions and timing flags separately. For a
loss after a result, inspect reveal, replay intent and subsequent starts. A later
result can mean longer survival. Compare checkpoint reach alongside result timing.
New markers increase raw event totals. Use stable measures like users and starts
for comparisons across the instrumentation release.

The result boundary owns completion telemetry. Score saving and later sign-in/retry
do not emit another `complete_run`. Up to 16 batches are held in memory across
attempts and page markers while Analytics loads. They flush on active frames or
readiness, including after a finish. No event payload is persisted. Overflow drops
the oldest batch. A sink throwing on a start discards its remaining attempt, while
an optional marker failure leaves later outcomes enabled. Delivery is best effort.
A blocked SDK, closing tab or the end of the reporting window can hide a result.
Late flushing can compress GA4 event intervals. Missing telemetry cannot prove
abandonment or a game failure.

### Health and errors

`session_health` contains bounded frame/performance summaries; `physics_anomaly` and
`diag_note` cover specific failures. Browser errors use `client_error` and
`unhandled_rejection`. Error telemetry must remain sanitized, rate-limited and best-effort:
never upload profile identity, raw feedback, arbitrary exception text or full URL queries.
Remote error fields are `error_type`, `error_code`, `error_source`, a validated public
`script` path, `line`/`column`, and bounded frame/health context. `app_build` identifies
the deployed build; `is_bot` uses explicit `true`/`false` strings. Raw messages/stacks
remain in the local diagnostic export. GA4 is an aggregate diagnostic channel, not a
full stack-trace or distributed tracing store. The diagnostic `error_source` field is
separate from GA campaign attribution; do not use the campaign `source` parameter for errors.
For local reproduction, use `?debug` and the private diagnostic export documented in
[DIAGNOSTICS.md](DIAGNOSTICS.md).

When validating a release, verify a human browser session's start → finish/reset events,
error categories and frame summaries in DebugView/Realtime, then check the processed
reports after ingestion. Keep automation separate and do not fabricate failures on a
production audience simply to populate dashboards.

## Crashlytics and tracing

Crashlytics is not integrated in this repository. **Web support now exists in public
preview**: Firebase JS SDK 13.2.0 introduced it on October 30, 2026, after this app's pinned
11.5.0 SDK. Google's current API reference explicitly advises against production use of
the preview. Evaluate an SDK upgrade and staged integration separately, including
source-map handling, collection controls, retention and costs. Do not assume native/mobile
Crashlytics setup applies unchanged to this static web application.

The preview's optional breadcrumbs also collect navigation, user-action and network trace
information. Enabling them changes the data collected; review redaction and delivery before
using them. The GA4 diagnostics do not enable Crashlytics or Cloud Trace.

## Firebase Performance on the web

The public game loads Firebase Performance after startup when the browser has
idle time or the fallback timer fires. Puppeteer, Playwright, test mode,
preview hosts and the standalone auth page skip this SDK. The game explicitly
disables automatic network and page tracing so profile image URLs cannot enter
network traces. The SDK includes the page URL without its query string. Only
the root and index.html with no fragment are eligible for run traces.

The custom `snowglider_run` trace covers an active attempt that reaches a
crash or finish in the loop. Duration sums active frame intervals, including
the terminal interval and excluding background time. `dropped_ms` measures
time discarded by both simulation guards. `max_frame_ms` is the longest active
frame interval and `frame_intervals` counts positive intervals. Use `app_build`,
`difficulty` and `timing_compromised` to compare releases. The trace adds no
player IDs or free text. GA4 remains the source for start counts and early exits.
A reset or an abandoned run can have no trace. While the SDK loads, only the
most recent completed run is buffered. Sampling and blocking can also reduce
the number of traces that arrive.

After deployment, check a finish and a crash on physical iOS and Android devices,
including a background/resume, then confirm the trace and its metrics in the
Firebase Performance dashboard. Check the corresponding events in GA4 separately.
See [Firebase web setup](https://firebase.google.com/docs/perf-mon/get-started-web).

Official references:

- [Firebase JS release notes](https://firebase.google.com/support/release-notes/js)
- [Crashlytics Web API and preview status](https://firebase.google.com/docs/reference/js/crashlytics)
- [GA4 report pagination and response metadata](https://developers.google.com/analytics/devguides/reporting/data/v1/rest/v1beta/RunReportResponse)

## Privacy

Private reports, service-account keys and production counts belong outside pull requests,
CI logs and public artifacts. Default reports omit email addresses but contain player names,
identifiers and activity times. `--redact` is pseudonymization, **not anonymization**; exact
scores/timestamps and stable pseudonyms can still identify players. Review any export before
sharing, and do not commit it even if redacted.

The client does not add provider emails to new Firestore profile writes. Existing Auth,
Firestore and Analytics records are not erased by this policy; historical cleanup, account
deletion and retention remain separate administrative work tracked in #419. Provider
inference from profile-photo hosts is approximate, not an authoritative sign-in count.
