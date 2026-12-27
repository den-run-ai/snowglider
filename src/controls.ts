// controls.ts - Keyboard and touch controls for SnowGlider game
//
// Phase 2.5 (issue #84): converted off the classic global model. `Controls` is
// now `export`ed instead of being a bare script global. This module uses no
// three.js, so there is no `import * as THREE`. It is loaded into the page
// through the bundle entry (src/main.js) and imported directly by snowglider.js
// and the controls browser test.
//
// Phase 3.4 (issue #84): renamed `.js` -> `.ts`. The `@ts-check` pragma is gone
// (implied for a real `.ts` file), the JSDoc `@typedef`s are now real
// `interface`/`type` declarations, and the JSDoc `/** @type {HTMLElement} */`
// casts are now `as` casts. This is user-input code, so the diff is a behavioural
// no-op — every edit is type-only/erasable, so esbuild (Vite) and Node's native
// type-stripping both run it exactly as before.

import { playSurfaceSize } from './ui/play-surface.js';
import { isTestModeSearch } from './test-mode.js';

/** A rectangular on-screen touch zone (CSS pixels). */
export interface TouchRegion {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The five logical controls, shared by keyboard and touch. */
export type ControlName = 'left' | 'right' | 'up' | 'down' | 'jump';

/** Boolean pressed-state for every control. */
export type ControlState = Record<ControlName, boolean>;

/** A tracked active touch point (CSS pixels). */
interface TouchPoint {
  x: number;
  y: number;
}

/** Touch tracking state: live touches, per-touch control ownership, the screen
 *  regions, and the visual flags. */
interface TouchState {
  touches: Record<string, TouchPoint>;
  /** identifier -> the control this live touch currently owns (null: in no region).
   *  Multitouch correctness (#399) hangs off this map: the control state is
   *  recomputed from ALL live owners on every touch event, so a finger sliding
   *  between regions releases its old control, and lifting one finger cannot
   *  clear a control another finger still holds. */
  owners: Record<string, ControlName | null>;
  /** Which controls the ownership pass is currently asserting. Lets the recompute
   *  release exactly the controls TOUCH was holding, without clobbering a control
   *  a keyboard key is holding at the same time. */
  touchHeld: Record<ControlName, boolean>;
  controlRegions: Partial<Record<ControlName, TouchRegion>>;
  showVisualControls: boolean;   // production pads (default ON on mobile)
  showDebugTouchZones: boolean;  // full-region debug rectangles (?debugTouchZones=1 only)
}

// Initialize controls state - used for both keyboard and touch
const gameControls: ControlState = {
  left: false,
  right: false,
  up: false,
  down: false,
  jump: false
};

// Touch state tracking
const touchState: TouchState = {
  touches: {},         // Store active touch points
  owners: {},          // identifier -> owned control (see TouchState.owners)
  touchHeld: { left: false, right: false, up: false, down: false, jump: false },
  controlRegions: {},  // Regions for touch controls on screen
  showVisualControls: false,  // Production affordances; set from shouldShowTouchAffordances() on mobile
  showDebugTouchZones: false  // Debug hit-area rectangles; set from shouldShowTouchZones() on mobile
};

// Helper to check if a point is in a region (module-scope: the ownership resolver
// below and the region handlers both use it).
function isPointInRegion(x: number, y: number, region: TouchRegion | undefined): boolean {
  if (!region) return false;
  return (
    x >= region.x &&
    x <= region.x + region.width &&
    y >= region.y &&
    y <= region.y + region.height
  );
}

/** Which control (if any) a touch at (x, y) owns right now. The center jump
 *  region is excluded while the tier has no jump verb (setJumpEnabled). */
function controlAtPoint(x: number, y: number): ControlName | null {
  if (isPointInRegion(x, y, touchState.controlRegions.left)) return 'left';
  if (isPointInRegion(x, y, touchState.controlRegions.right)) return 'right';
  if (isPointInRegion(x, y, touchState.controlRegions.up)) return 'up';
  if (isPointInRegion(x, y, touchState.controlRegions.down)) return 'down';
  if (jumpEnabled && isPointInRegion(x, y, touchState.controlRegions.jump)) return 'jump';
  return null;
}

const CONTROL_NAMES: readonly ControlName[] = ['left', 'right', 'up', 'down', 'jump'];

// The UI needs the latest held state immediately. Physics needs the state at
// each 60 Hz tick: a press and release can both arrive between two paints.
// Keep transitions only (no repeated keydowns or touch moves within a pad).
const pendingInputs: { time: number; state: ControlState }[] = [];
let sampledControls = { ...gameControls };
// Reconstructing the same 60 Hz boundary from different render intervals
// can put a 50 ms tick a fraction below 50. Allow one nanosecond of roundoff.
const TICK_EPSILON_MS = 1e-6;

function syncInputHistory(): void {
  pendingInputs.length = 0;
  sampledControls = { ...gameControls };
}

// A canceled jump must not launch on the next tick. Clear only the final
// unsampled hold, preserving earlier taps and any steering changes during it.
function cancelPendingJump(): void {
  let start = pendingInputs.length;
  while (start > 0 && pendingInputs[start - 1]!.state.jump) start--;
  if (start === 0 && sampledControls.jump) return; // already sampled, record a normal release
  for (let i = start; i < pendingInputs.length; i++) pendingInputs[i]!.state.jump = false;
}

// An input cannot happen after it is delivered. Safari can stamp events on a
// clock that drifts ahead of the frame clock while a page stays open (WebKit
// bug 217099). Left alone, such a press waits for the frame clock to catch up:
// steering lags by the drift or never arrives. Apply it on arrival instead.
// Report only a gap beyond timer coarsening, where the stamp is unusable.
const INPUT_CLOCK_SKEW_MS = 100;
let inputClockSkewed = false;

function inputTime(event: Event): number {
  // Older WebKit timestamps may be epoch-based, while rAF uses timeOrigin.
  const stamp = event.timeStamp > 1e12 ? event.timeStamp - performance.timeOrigin : event.timeStamp;
  const now = performance.now();
  if (stamp <= now) return stamp;
  if (!(stamp - now <= INPUT_CLOCK_SKEW_MS)) inputClockSkewed = true; // also a non-finite stamp
  return now;
}

/** True once since the last call if an input arrived stamped well ahead of the frame clock. */
function takeInputClockSkew(): boolean {
  const skewed = inputClockSkewed;
  inputClockSkewed = false;
  return skewed;
}

function recordInput(event: Event): void {
  const previous = pendingInputs.at(-1)?.state ?? sampledControls;
  if (CONTROL_NAMES.every(name => previous[name] === gameControls[name])) return;
  const time = inputTime(event);
  // Bound memory even during a suspended loop. Keep the most recent changes.
  if (pendingInputs.length >= 32) sampledControls = pendingInputs.shift()!.state;
  pendingInputs.push({ time, state: { ...gameControls } });
}

function sampleControls(stepEndMs: number): ControlState {
  // Preserve the mutable test seam and avoid allocations on idle frames.
  if (pendingInputs.length === 0) return gameControls;
  while (pendingInputs.length && pendingInputs[0]!.time <= stepEndMs + TICK_EPSILON_MS) {
    const previous = sampledControls;
    sampledControls = pendingInputs.shift()!.state;
    // A sub-tick jump tap must occupy one step. Keep the steering state
    // at takeoff (hop vs straight jump), and preserve the release needed
    // to arm an Expert grab even if the next press has already arrived.
    if (previous.jump !== sampledControls.jump) break;
  }
  return sampledControls;
}

// Which controls a physical KEY is currently holding. The shared gameControls bit
// is the OR of this ledger and touchState.touchHeld, so on hybrid/touchscreen
// devices (or with a Bluetooth keyboard) the two input sources subtract only their
// own contribution: a touch sliding away or lifting cannot clear a control a held
// key is still asserting, and a keyup cannot clear one a finger is still pressing
// (Codex review, PR #404).
const keyboardHeld: Record<ControlName, boolean> = {
  left: false, right: false, up: false, down: false, jump: false
};
// Physical ownership matters within the keyboard too: A and ArrowLeft may both
// hold Left. Releasing either must subtract only that key's contribution. `code`
// survives modifier/layout changes between down/up; normalized `key` supports
// synthetic callers and browsers that omit code.
const pressedKeys = new Map<string, ControlName>();
const keyIdentity = (event: KeyboardEvent): string => event.code || event.key.toLowerCase();

function applyKeyboardOwnership(): void {
  for (const name of CONTROL_NAMES) keyboardHeld[name] = false;
  for (const name of pressedKeys.values()) keyboardHeld[name] = true;
  for (const name of CONTROL_NAMES) {
    gameControls[name] = keyboardHeld[name] || touchState.touchHeld[name];
  }
}

/** Recompute the touch contribution to the shared control state from ALL live
 *  touches (#399): a control is touch-held iff at least one live touch owns it.
 *  When no touch holds a control the shared bit falls back to the keyboard
 *  ledger, so a keyboard-held control is never clobbered by a touch ending or
 *  sliding elsewhere — touch subtracts only its own contribution. */
function applyTouchOwnership(): void {
  for (const name of CONTROL_NAMES) {
    let held = false;
    for (const id in touchState.owners) {
      if (touchState.owners[id] === name) { held = true; break; }
    }
    if (held) {
      gameControls[name] = true;
      touchState.touchHeld[name] = true;
    } else if (touchState.touchHeld[name]) {
      gameControls[name] = keyboardHeld[name];
      touchState.touchHeld[name] = false;
    }
  }
}

// Per-tier jump availability (jump-system completion, workstream A). When false —
// set at run start from the tier's `ski.manualJump` via setJumpEnabled — the CENTER
// touch region is excluded from hit-testing and the `touch-jump` indicator is hidden,
// so a Bunny run's touch surface doesn't advertise a dead verb. Keyboard deliberately
// keeps writing `controls.jump`: the physics kernel's `tuning.manualJump` gate is the
// single source of truth, and a held Space on a no-jump tier is provably ≡ no-input
// (invariant harness), so no keyboard suppression is needed here.
let jumpEnabled = true;
// Fraction of the play surface above each lower centre marker. Updated at
// layout time so the camera can respect it without a per-frame DOM read.
let jumpTop = 1;
let brakeTop = 1;

// Setup controls (keyboard + touch).
//
// `signal` (optional): an AbortSignal tying EVERY listener registered here — keyboard,
// touch, the resize handlers and the button touch handlers
// — to the game's teardown (disposeGame). Aborting it removes them all, so a dev-HMR
// reload or an unmount/remount doesn't stack duplicate input handlers (e.g. `V` toggling
// the camera once per stale keydown listener). Omitted by the internal re-init call in
// toggleTouchControls and any caller that never tears down.
function setupControls(signal?: AbortSignal, onTouch?: (steering: boolean) => void): ControlState {
  signal?.addEventListener('abort', resetControls, { once: true });
  // Set up keyboard controls
  setupKeyboardControls(signal);

  // Set up touch controls
  setupTouchControls(signal, onTouch);

  // Return the shared controls object
  return gameControls;
}

// Setup keyboard control handlers
function setupKeyboardControls(signal?: AbortSignal) {
  // Press/release a control on behalf of the keyboard: the ledger records the
  // keyboard's own contribution, and a release falls back to the touch-held state
  // so lifting a key never clears a control a finger is still pressing (the mirror
  // of applyTouchOwnership's keyboard fallback; Codex review, PR #404).
  const keyPress = (name: ControlName, event: KeyboardEvent) => {
    const identity = keyIdentity(event);
    // A repeat may continue a live hold, but cannot recreate ownership cleared
    // by a tier toggle, focus loss, or reset. A fresh keydown can acquire it again.
    if (event.repeat && !pressedKeys.has(identity)) return;
    pressedKeys.set(identity, name);
    applyKeyboardOwnership();
    recordInput(event);
  };

  // Handle keyboard down events
  const handleKeyDown = (event: KeyboardEvent) => {
    // Text entry, sliders/radios, and blocking screens own their keys. Ordinary
    // in-run buttons own activation only: clicking Sound must not disable skiing
    // just because the browser leaves that button focused. Keyup always releases.
    const target = event.target as Element | null;
    if (target?.closest?.('input, select, textarea, [contenteditable="true"], [role="radio"], [role="dialog"], [role="alertdialog"], #startGameContainer')) return;
    if ((event.key === ' ' || event.key === 'Enter') && target?.closest?.('button, a, [role="button"]')) return;
    switch(event.key) {
      case 'ArrowLeft':
      case 'a':
      case 'A':
        keyPress('left', event);
        break;
      case 'ArrowRight':
      case 'd':
      case 'D':
        keyPress('right', event);
        break;
      case 'ArrowUp':
      case 'w':
      case 'W':
        keyPress('up', event);
        break;
      case 'ArrowDown':
      case 's':
      case 'S':
        keyPress('down', event);
        break;
      case ' ':  // Spacebar
        keyPress('jump', event);
        break;
      case 'v':  // Toggle camera view (edge-triggered: once per physical press)
      case 'V':
        // Ignore OS/browser key auto-repeat while V is held. Unlike the movement keys
        // (which just set an idempotent boolean), this flips a mode, so a long press
        // must toggle exactly once — without the `event.repeat` guard the repeated
        // keydowns would flicker the camera and leave it in an arbitrary mode.
        if (!event.repeat && typeof window.toggleCameraView === 'function') {
          window.toggleCameraView();
        }
        break;
    }
  };
  
  // Release by physical identity even if Shift/layout/focus changed the key's
  // text since keydown. A key not owned by gameplay cannot release another key.
  const handleKeyUp = (event: KeyboardEvent) => {
    if (pressedKeys.delete(keyIdentity(event))) {
      applyKeyboardOwnership();
      recordInput(event);
    }
  };

  // Register on `window` ONLY. A keydown dispatched at the focused element bubbles
  // up to `window`, so a single window-level listener catches every key. Registering
  // the SAME handler on both `window` and `document` (as this used to) fires it twice
  // per keypress: harmless for the movement keys, which only set a boolean, but it
  // broke the edge-triggered `V` toggle — `toggleCameraView()` ran twice and the
  // camera flipped to the new mode and immediately back, so `V` looked dead.
  // The teardown signal (when supplied) lets disposeGame remove them on HMR/unmount.
  const opts: AddEventListenerOptions | undefined = signal ? { signal } : undefined;
  window.addEventListener('keydown', handleKeyDown, opts);
  window.addEventListener('keyup', handleKeyUp, opts);
  // Browsers may deliver the release to another window/tab after focus leaves.
  // Clear BOTH keyboard and touch ownership so returning cannot resume a latched
  // turn, brake or jump. Visible-only transitions must not cancel live input.
  window.addEventListener('blur', resetControls, opts);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') resetControls();
  }, opts);
}

// Two SEPARATE visual concepts share the touch-region math (both pointer-events:none,
// neither affects touch INPUT, which is always active):
//
// 1. Production touch AFFORDANCES — compact labeled pads (one per region) that
//    tell a phone player where left/right/up/down/jump live. Gameplay UI, ON by default
//    on mobile: when they were removed outright, players reported the touch controls as
//    having disappeared (the mobile regression this guards against).
// 2. DEBUG touch zones — the original edge-to-edge screen-third rectangles, useful for
//    inspecting the real hit-areas. Drawn every run they read as "big floating white
//    plates" over the scene (the snow-plates complaint), so they stay behind the
//    explicit `?debugTouchZones=1` opt-in and are never the production UI.

// Dark, compact pads keep white labels readable against snow and sky.
const AFFORDANCE_IDLE_BG = 'rgba(16, 38, 57, 0.66)';
const AFFORDANCE_ACTIVE_BG = 'rgba(0, 100, 99, 0.95)';
const AFFORDANCE_BORDER = '1px solid rgba(255, 255, 255, 0.78)';
// Debug hit-zone styling: dimmer than the pre-gate 0.2/0.4 originals but full-region.
const DEBUG_ZONE_IDLE_BG = 'rgba(255, 255, 255, 0.16)';
const DEBUG_ZONE_ACTIVE_BG = 'rgba(255, 255, 255, 0.4)';
const DEBUG_ZONE_BORDER = '2px solid rgba(255, 255, 255, 0.28)';

// Whether to draw the production touch affordances on mobile. ON by default — they are
// gameplay UI, not debug chrome. Opt out with `?hideTouchControls` or persist the choice
// via localStorage['snowglider.showTouchControls'] = '0' (set '1' to force back on).
// Wrapped in try/catch because URLSearchParams/localStorage can throw on some mobile/
// private contexts; the fallback keeps the controls visible (hiding them is the
// regression, not the safe side). Exported as a small testable seam so the node suite
// can cover every branch without re-running setupControls (which would double-bind the
// button touch handlers).
export function shouldShowTouchAffordances(): boolean {
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.has('hideTouchControls')) return false;
    const stored = window.localStorage.getItem('snowglider.showTouchControls');
    if (stored === '0') return false;
    return true; // '1' or unset: default ON for mobile
  } catch {
    // Keep the controls visible if storage/search access is blocked.
    return true;
  }
}

// Single source of truth for "is this a touch-driven device?" — used both by
// setupTouchControls (to wire the mobile button handlers + draw the affordances) and
// exported as Controls.isTouchDevice (the two used to carry duplicate copies).
//
// Legacy signals first (window.orientation, mobile UA sniff), then the modern ones:
// a real touch digitizer (navigator.maxTouchPoints > 0) AND a coarse PRIMARY pointer
// (matchMedia('(pointer: coarse)')). Requiring BOTH keeps touchscreen laptops (fine
// mouse primary) on the desktop path while catching the UA-less cases the sniff
// misses — most notably iPadOS Safari's "desktop mode", which reports a Macintosh UA
// but maxTouchPoints=5 and a coarse pointer. try/catch because matchMedia/navigator
// access can throw in exotic embeds; the fallback is the desktop path (no overlay UI).
function isTouchCapableDevice(): boolean {
  try {
    if (typeof window.orientation !== 'undefined') return true;
    if (navigator.userAgent.indexOf('IEMobile') !== -1) return true;
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)) return true;
    if (typeof navigator.maxTouchPoints === 'number' && navigator.maxTouchPoints > 0 &&
        typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches) {
      return true;
    }
    return false;
  } catch {
    return false; // desktop path
  }
}

// Whether to draw the full-region DEBUG hit-zone rectangles. OFF by default — opt in for
// debugging touch hit-areas with `?debugTouchZones=1` or by setting
// localStorage['snowglider.debugTouchZones'] = '1'. Touch INPUT is unaffected either way.
export function shouldShowTouchZones(): boolean {
  try {
    if (new URLSearchParams(window.location.search).has('debugTouchZones')) return true;
    return window.localStorage.getItem('snowglider.debugTouchZones') === '1';
  } catch {
    return false;
  }
}

// Setup touch control handlers
function setupTouchControls(signal?: AbortSignal, onTouch?: (steering: boolean) => void) {
  // Listener options: thread the teardown signal when present (passive:false is required
  // for the touch handlers that preventDefault); else live for the page.
  const opts: AddEventListenerOptions | undefined = signal ? { signal } : undefined;
  const touchOpts: AddEventListenerOptions = signal ? { passive: false, signal } : { passive: false };

  // On a touch device, wire the mobile-only button touch handlers and decide which
  // visuals to draw: the production affordances (ON by default) and/or the full-region
  // debug zones (opt-in). The touch INPUT regions computed in updateTouchRegions()
  // below are always active regardless of either flag.
  if (isTouchCapableDevice()) {
    touchState.showVisualControls = shouldShowTouchAffordances();
    touchState.showDebugTouchZones = shouldShowTouchZones();

    // Add touch event handlers for reset and restart buttons
    setupButtonTouchHandlers(signal);
  }
  
  // Browser bars can change the visible area without a window resize.
  updateTouchRegions();
  window.addEventListener('resize', updateTouchRegions, opts);
  window.visualViewport?.addEventListener('resize', updateTouchRegions, opts);

  // Guest upgrade and account changes move Stats without a viewport resize.
  // Observe its sibling, never the pads we redraw or the ticking score.
  const account = document.getElementById('authContainer');
  if (account && isTouchCapableDevice() && typeof ResizeObserver !== 'undefined' && !signal?.aborted) {
    const observer = new ResizeObserver(updateTouchRegions);
    observer.observe(account);
    signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
  }

  // Touches that begin inside a scrollable UI panel (the Controls / Ski Techniques
  // guides, Game Stats, onboarding, feedback, or the finish/game-over result overlay)
  // go to the browser so the panel can scroll natively. The document-level handlers
  // below otherwise call preventDefault() on every move — killing the scroll — and
  // misread the drag as ski steering. A TouchEvent's target stays the element the gesture started
  // on, so excluding these targets lets the overflow areas scroll without leaking into
  // gameplay input. `#gameOverOverlay` is included because on a tall finish screen
  // (result panel + expanded share menu) it scrolls to keep RESTART reachable, and the
  // run is already over there, so a drag is never gameplay steering. The whole start
  // container owns touch, including disclosure text and blank card space: limiting
  // this to buttons/the controls guide breaks offline-help scrolling on phones.
  // Feedback is appended directly to body, so it needs its own scroll boundary.
  const isScrollableUiTouch = (event: TouchEvent): boolean => {
    const target = event.target as Element | null;
    return !!(target && typeof target.closest === 'function' &&
      target.closest('#startGameContainer, #controlsGuide, #controlsContent, #gameStatsContent, #gameOverOverlay, #feedbackOverlay'));
  };

  // Touches that land on an interactive control (any button/link/form field, or an
  // element explicitly marked interactive) must NOT be treated as gameplay steering.
  // The handlers below preventDefault() every steering touch, and on mobile a
  // preventDefault() on touchstart/touchmove/touchend suppresses the browser's
  // synthesized click — which silently kills every click-bound UI button drawn over
  // the canvas (Start/About/Close, the finish-screen share controls, the account
  // chip/logout, …). Historically each such button was rescued one at a time (the
  // restart-button defuse in #173, the auth touchend, the audio-button touchstart,
  // the share defuseTouch); keying off the element role fixes the whole class at the
  // source and covers buttons added later. Steering touches land on the canvas /
  // background, which matches none of these. Buttons that run their OWN touch handler
  // (audio/reset/camera/restart) keep working unchanged — they call their own
  // preventDefault, so bailing here only drops the now-redundant document-level
  // suppression and never double-fires.
  //
  // `#cameraControls` covers the bottom-left camera tray as a whole: its buttons match
  // the role list above, but its collapsible header/title and the gaps between widgets
  // are plain divs. On landscape phones the tray sits inside a steering region, so a
  // fold tap/swipe on that chrome would otherwise ALSO be read as ski steering. This
  // mirrors the mouse-drag/wheel exclusion lifecycle.ts already applies to the tray
  // (Codex review, PR #331). Stats chrome has the same ownership even while its
  // shared disclosure is being initialized or reset; its text is never a ski input.
  const isInteractiveUiTouch = (event: TouchEvent): boolean => {
    const target = event.target as Element | null;
    return !!(target && typeof target.closest === 'function' &&
      target.closest('button, a, summary, input, select, textarea, label, [role="button"], #cameraControls, #gameStatsContainer'));
  };

  // A touch the gameplay layer must leave entirely alone: a scroll inside a guide
  // panel or a tap on an interactive control. Both skip preventDefault() and steering
  // so the browser delivers the native scroll / click.
  const isNonGameplayTouch = (event: TouchEvent): boolean =>
    isScrollableUiTouch(event) || isInteractiveUiTouch(event);

  // Observe accepted touches before two transitions can collapse into one
  // physics sample. Never pass positions, identifiers or the event itself.
  function reportTouch(steering: boolean): void {
    try { onTouch?.(steering); } catch { /* A failed observer cannot interrupt control input. */ }
  }

  // Touch handlers (#399): every event re-registers the changed touches' ownership
  // (identifier -> control) and then recomputes the whole touch contribution from ALL
  // live touches via applyTouchOwnership(). The old per-event `processTouchInput`
  // wrote only the region the changed touch was in NOW, which broke multitouch two
  // ways: a finger sliding from `left` into `right` set `right` but never released
  // `left` (both steered until every finger lifted), and lifting one finger cleared a
  // region that a SECOND finger was still holding. The recompute also subsumes the
  // old zero-touches full reset (Codex review, PR #383): a press that drifts out of
  // its region before lifting releases its control because its owner entry is gone,
  // not because a blanket reset clobbered every control (including keyboard-held ones).

  // A touch can skip the fly-over on pointerdown. Remember that before
  // the intro removes its class so the following touchstart cannot jump.
  let skippingIntro = false;
  window.addEventListener('pointerdown', (event) => {
    skippingIntro = event.pointerType === 'touch' && document.body.classList.contains('intro-active');
  }, { ...opts, capture: true });

  // Handle touch start
  const handleTouchStart = (event: TouchEvent) => {
    if (skippingIntro) { skippingIntro = false; return; }
    if (isNonGameplayTouch(event)) return; // let UI controls + scrollable guides own their touch
    // Skip preventDefault during tests to avoid interfering with test automation
    if (!isTestModeSearch(window.location.search)) {
      event.preventDefault();
    }

    // Register each new touch point and the control it lands on
    for (let i = 0; i < event.changedTouches.length; i++) {
      const touch = event.changedTouches[i];
      if (!touch) continue;
      touchState.touches[touch.identifier] = {
        x: touch.clientX,
        y: touch.clientY
      };
      touchState.owners[touch.identifier] = controlAtPoint(touch.clientX, touch.clientY);
    }
    applyTouchOwnership();
    recordInput(event);
    // Repaint on every press/move/release so pads track the recomputed state (a pad
    // gated on the raw event used to sit stuck highlighted after a drift-out lift).
    repaintVisualControls();
    if (event.changedTouches.length) reportTouch(touchState.touchHeld.left || touchState.touchHeld.right);
  };

  // Handle touch move
  const handleTouchMove = (event: TouchEvent) => {
    if (isNonGameplayTouch(event)) return; // let UI controls + scrollable guides own their touch
    // Skip preventDefault during tests to avoid interfering with test automation
    if (!isTestModeSearch(window.location.search)) {
      event.preventDefault();
    }

    // Re-resolve only touches acquired by touchstart. A blur, hidden transition or
    // run reset cancels ownership; moving the still-held finger must not revive it.
    // Entering a new region hands a live gesture to that control and releases the old.
    const wasSteering = touchState.touchHeld.left || touchState.touchHeld.right;
    for (let i = 0; i < event.changedTouches.length; i++) {
      const touch = event.changedTouches[i];
      if (!touch || !touchState.touches[touch.identifier]) continue;
      touchState.touches[touch.identifier] = {
        x: touch.clientX,
        y: touch.clientY
      };
      const next = controlAtPoint(touch.clientX, touch.clientY);
      // Only a fresh center press can jump. A steering swipe crossing
      // the center passes through neutral instead of launching the skier.
      touchState.owners[touch.identifier] =
        next === 'jump' && touchState.owners[touch.identifier] !== 'jump' ? null : next;
    }
    applyTouchOwnership();
    recordInput(event);
    repaintVisualControls();
    if (!wasSteering && (touchState.touchHeld.left || touchState.touchHeld.right)) reportTouch(true);
  };

  // Handle touch end
  const handleTouchEnd = (event: TouchEvent) => {
    if (isNonGameplayTouch(event)) return; // matches the start/move early-out above
    // Skip preventDefault during tests to avoid interfering with test automation
    if (!isTestModeSearch(window.location.search)) {
      event.preventDefault();
    }

    // Drop each lifted touch and its ownership; the recompute below releases only
    // controls no remaining touch holds (a second finger still in the region keeps
    // its control pressed).
    for (let i = 0; i < event.changedTouches.length; i++) {
      const touch = event.changedTouches[i];
      if (!touch) continue;
      delete touchState.touches[touch.identifier];
      delete touchState.owners[touch.identifier];
    }
    const wasJumpHeld = gameControls.jump;
    applyTouchOwnership();
    // A browser can cancel just one finger. Only cancel a pending jump
    // when this event removed its last owner. Blur and reset clear all input.
    if (event.type === 'touchcancel' && wasJumpHeld && !gameControls.jump) cancelPendingJump();
    recordInput(event);
    repaintVisualControls();
  };

  // Add touch event listeners
  document.addEventListener('touchstart', handleTouchStart, touchOpts);
  document.addEventListener('touchmove', handleTouchMove, touchOpts);
  document.addEventListener('touchend', handleTouchEnd, touchOpts);
  document.addEventListener('touchcancel', handleTouchEnd, touchOpts);
}

/** Measure the same fixed play surface as the HUD. Mobile browsers can keep
 * reporting the fullscreen innerHeight after the toolbars return on replay.
 * Use one set of CSS pixels for both hit testing and the visible pads. */
function updateTouchRegions(): void {
  const { width, height } = playSurfaceSize();
  const padSize = Math.max(44, Math.min(58, width / 6, height / 7));
  const half = padSize / 2;
  const narrow = width < 480;

  // The tray's fixed bottom includes the safe area. Reserve its collapsed
  // header (44px plus borders) even when the player has opened the tray.
  const cameraBottom = document.getElementById('cameraControls')?.getBoundingClientRect().bottom || height;
  // Leave a small gap on either side of a 44px pad in the 49px strip
  // between Controls and Camera on short, notched landscape screens.
  const aboveCamera = Math.min(height - (height > 500 ? 142 : 120), cameraBottom - 46 - 3) - half;
  const left = Math.min(height * 0.73, aboveCamera);
  // On short landscape screens Stats and Camera leave no common row.
  const statsBottom = document.getElementById('liveRunSummary')?.getBoundingClientRect().bottom || 0;
  const right = Math.min(height * 0.73, Math.max(left, statsBottom + 6 + half));
  const courseBottom = document.getElementById('courseHud')?.getBoundingClientRect().bottom || 0;
  const up = Math.min(height / 3 - half, Math.max(courseBottom + 4 + half,
    narrow ? Math.max(165, height * 0.22) : height / 6));
  const nextView = document.getElementById('cameraToggleBtn')?.getBoundingClientRect();
  const actionTop = nextView && nextView.right > width / 2 - half ? nextView.top : height;
  const down = Math.min(height * 5 / 6, narrow ? aboveCamera : actionTop - 6 - half);
  const jump = Math.min(height * 0.69, down - padSize - 10);
  const padY = { left, right, up, down, jump };
  const brakeStart = (jump + down) / 2;

  touchState.controlRegions = {
    left:  { x: 0, y: height / 3, width: width / 3, height: height / 2 },
    right: { x: width * 2 / 3, y: height / 3, width: width / 3, height: height / 2 },
    up:    { x: width / 3, y: 0, width: width / 3, height: height / 3 },
    down:  { x: width / 3, y: brakeStart, width: width / 3, height: height - brakeStart },
    jump:  { x: width / 3, y: height / 3, width: width / 3, height: brakeStart - height / 3 },
  };

  if (touchState.showVisualControls || touchState.showDebugTouchZones) {
    createOrUpdateVisualControls();
  }

  // Keep every marker inside its hit region, even in short landscape viewports.
  function markerFor(region: TouchRegion, name: ControlName): TouchRegion {
    return {
      x: region.x + region.width / 2 - padSize / 2,
      y: Math.max(region.y, Math.min(padY[name] - padSize / 2, region.y + region.height - padSize)),
      width: padSize,
      height: padSize,
    };
  }

  // Create visual indicators for touch controls: small affordance pads in
  // production, or the full-region rectangles when the debug flag is on (debug wins —
  // it exists precisely to see the real hit-areas).
  function createOrUpdateVisualControls() {
    // Remove existing controls if they exist
    const existingControls = document.querySelectorAll('.touch-control');
    existingControls.forEach(control => control.remove());

    if (!touchState.showVisualControls && !touchState.showDebugTouchZones) return;
    const debug = touchState.showDebugTouchZones;

    // Helper to create a control element
    const createControlElement = (region: TouchRegion, name: ControlName) => {
      const visualRegion = debug ? region : markerFor(region, name);
      if (name === 'jump') jumpTop = visualRegion.y / height;
      if (name === 'down') brakeTop = visualRegion.y / height;
      const element = document.createElement('div');
      element.className = `touch-control touch-${name} ${debug ? 'touch-debug-zone' : 'touch-affordance'}`;
      element.style.position = 'fixed';
      element.style.boxSizing = 'border-box';
      element.style.left = `${visualRegion.x}px`;
      element.style.top = `${visualRegion.y}px`;
      element.style.width = `${visualRegion.width}px`;
      element.style.height = `${visualRegion.height}px`;
      element.style.backgroundColor = debug ? DEBUG_ZONE_IDLE_BG : AFFORDANCE_IDLE_BG;
      element.style.border = debug ? DEBUG_ZONE_BORDER : AFFORDANCE_BORDER;
      element.style.borderRadius = debug ? '8px' : '50%';
      if (!debug) element.style.boxShadow = '0 2px 6px rgba(9, 27, 48, 0.24)';
      element.style.pointerEvents = 'none'; // Don't interfere with touch events
      element.style.zIndex = debug ? '100' : '90';
      element.setAttribute('aria-hidden', 'true'); // decorative; the regions are the real input

      // Add icon or label based on control type
      const label = document.createElement('div');
      label.style.position = 'absolute';
      label.style.top = '50%';
      label.style.left = '50%';
      label.style.transform = 'translate(-50%, -50%)';
      label.style.color = 'white';
      const fontSize = name === 'left' || name === 'right' ? 28 : padSize < 52 ? 13 : 15;
      label.style.font = `bold ${fontSize}px/1 Arial, sans-serif`;
      label.style.textShadow = '0 1px 2px rgba(0, 0, 0, 0.4)';
      label.textContent = { left: '←', right: '→', up: 'Tuck', down: 'Brake', jump: 'Jump' }[name];
      
      element.appendChild(label);
      return element;
    };
    
    // Create all control elements
    for (const name of CONTROL_NAMES) {
      const region = touchState.controlRegions[name];
      if (!region) continue;
      const element = createControlElement(region, name);
      // The jump indicator respects the per-tier availability seam: created either
      // way (so a later setJumpEnabled(true) can just un-hide it) but hidden while
      // the tier has no jump verb.
      if (name === 'jump' && !jumpEnabled) element.style.display = 'none';
      document.body.appendChild(element);
    }
    repaintVisualControls();
  }
}

// Sync every pad/zone's fill to the CURRENT control state: active controls get the
// highlight, everything else returns to idle. Called on every press/release and after
// resets on blur/hidden, so cleared input never leaves a lit touch pad.
function repaintVisualControls(): void {
  if (typeof document === 'undefined') return;
  if (!touchState.showVisualControls && !touchState.showDebugTouchZones) return;
  const debug = touchState.showDebugTouchZones;
  const activeBg = debug ? DEBUG_ZONE_ACTIVE_BG : AFFORDANCE_ACTIVE_BG;
  const idleBg = debug ? DEBUG_ZONE_IDLE_BG : AFFORDANCE_IDLE_BG;
  const touchControls = document.querySelectorAll('.touch-control');
  touchControls.forEach(control => {
    const el = control as HTMLElement;
    // Highlight the active control
    if ((control.classList.contains('touch-left') && gameControls.left) ||
        (control.classList.contains('touch-right') && gameControls.right) ||
        (control.classList.contains('touch-up') && gameControls.up) ||
        (control.classList.contains('touch-down') && gameControls.down) ||
        (control.classList.contains('touch-jump') && gameControls.jump)) {
      el.style.backgroundColor = activeBg;
    } else {
      el.style.backgroundColor = idleBg;
    }
  });
}

// Reset all controls to default state
function resetControls(): ControlState {
  gameControls.left = false;
  gameControls.right = false;
  gameControls.up = false;
  gameControls.down = false;
  gameControls.jump = false;

  // Clear all tracked touches, their control ownership, and both held ledgers
  // (#399) — a stale owner or ledger entry would re-assert its control on the
  // next touch event / key release.
  touchState.touches = {};
  touchState.owners = {};
  touchState.touchHeld = { left: false, right: false, up: false, down: false, jump: false };
  pressedKeys.clear();
  for (const name of CONTROL_NAMES) keyboardHeld[name] = false;
  syncInputHistory();
  repaintVisualControls();

  return gameControls;
}

// Export controls module
export const Controls = {
  setupControls,
  resetControls,
  updateTouchRegions,
  getControls: () => gameControls,
  sampleControls,
  syncInputHistory,
  takeInputClockSkew,
  // Per-tier jump availability seam (workstream A): called at run start with the
  // tier's `ski.manualJump`. Gates the CENTER touch region out of hit-testing and
  // hides/shows the visual jump indicator; clears any latched jump state when
  // disabling so a held press can't carry across the toggle.
  setJumpEnabled: (enabled: boolean): void => {
    jumpEnabled = enabled;
    if (!enabled) {
      gameControls.jump = false;
      // Clear the source ownership too: any later gameplay key event recomputes
      // keyboardHeld from this map and would otherwise revive the latched jump.
      for (const [key, name] of pressedKeys) {
        if (name === 'jump') pressedKeys.delete(key);
      }
      keyboardHeld.jump = false;
      // Drop jump ownership from any live touch (#399): controlAtPoint stops
      // resolving the center region while disabled, but a touch that grabbed jump
      // BEFORE the toggle would otherwise re-assert it on its next recompute.
      touchState.touchHeld.jump = false;
      for (const id in touchState.owners) {
        if (touchState.owners[id] === 'jump') touchState.owners[id] = null;
      }
      syncInputHistory();
    }
    // Typed query rather than `instanceof HTMLElement`: the headless (jsdom) harness
    // only exposes window/document globals, and '.touch-jump' can only match the
    // HTMLElement the visual-controls builder created.
    const indicator = document.querySelector<HTMLElement>('.touch-jump');
    if (indicator) {
      indicator.style.display = enabled ? '' : 'none';
    }
  },
  isTouchDevice: () => isTouchCapableDevice(),
  lowerPadTop: () => touchState.showVisualControls && !touchState.showDebugTouchZones
    ? (jumpEnabled ? jumpTop : brakeTop) : undefined,
  // Toggle visibility of touch controls
  toggleTouchControls: (show?: boolean) => {
    if (typeof show === 'boolean') {
      touchState.showVisualControls = show;
      // Refresh controls
      const existingControls = document.querySelectorAll('.touch-control');
      if (show && existingControls.length === 0) {
        if (Object.keys(touchState.controlRegions).length === 0) {
          // Initialize control regions if they don't exist
          setupControls();
        } else {
          updateTouchRegions();
        }
      } else if (!show) {
        // Remove controls
        existingControls.forEach(control => control.remove());
      }
    }
    return touchState.showVisualControls;
  }
};

// Function to add explicit touch handlers for game buttons
function setupButtonTouchHandlers(signal?: AbortSignal) {
  const touchOpts: AddEventListenerOptions = signal ? { passive: false, signal } : { passive: false };
  // Add touch handlers to the reset button
  const resetBtn = document.getElementById('resetBtn');
  if (resetBtn) {
    resetBtn.addEventListener('touchstart', (event) => {
      event.preventDefault();
      // Call the resetSnowman function directly from the global scope
      if (typeof window.resetSnowman === 'function') {
        window.resetSnowman();
      }
    }, touchOpts);
  }

  // Add touch handler to camera toggle button
  const cameraToggleBtn = document.getElementById('cameraToggleBtn');
  if (cameraToggleBtn) {
    cameraToggleBtn.addEventListener('touchstart', (event) => {
      event.preventDefault();
      // Call the toggleCameraView function directly from the global scope
      if (typeof window.toggleCameraView === 'function') {
        window.toggleCameraView();
      }
    }, touchOpts);
  }
  
  // Restart uses lifecycle's native click handler. Do not intercept touchstart:
  // preventDefault suppresses the trusted click, and iOS audio activation is
  // granted on touchend/click, not on the initial finger-down event.

}

// Controls is imported directly by snowglider.js and the controls browser test
// (issue #84).
