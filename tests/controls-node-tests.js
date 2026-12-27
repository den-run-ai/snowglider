// @ts-check
// controls-node-tests.js
// Headless, c8-instrumented coverage for src/controls.ts (keyboard + touch input).
//
// controls.ts uses no three.js and no Firebase — only the DOM — so the harness just
// sets up jsdom and `import`s the real `.ts` under the existing .js->.ts resolve hook;
// c8 then instruments it with correct source-mapped lines. The browser suite already
// exercises the keyboard path on desktop, so this run targets the gap: the mobile
// touch path (`setupTouchControls` / `setupButtonTouchHandlers`), which the desktop
// browser run can't reach.
//
// Two jsdom-specific tricks make the touch path testable:
//  - `window.orientation = 0` makes isMobileDevice() true, so setup builds the visual
//    controls + button handlers.
//  - jsdom has no TouchEvent, but the handlers only read `event.changedTouches`, so a
//    plain Event with a changedTouches array drives them faithfully.
const { JSDOM } = require('jsdom');

const dom = new JSDOM(`<!doctype html><html><body>
  <button id="resetBtn">Reset</button>
  <button id="cameraToggleBtn">Camera</button>
  <div id="gameOverOverlay" style="display:none"><button>Restart</button></div>
</body></html>`, { url: 'https://snowglider.ai/' });

const { window } = dom;
const g = /** @type {any} */ (globalThis);
g.window = window;
g.document = window.document;
// Mark the environment "mobile" so setupTouchControls enables the visual controls and
// the reset/camera/restart button touch handlers.
/** @type {any} */ (window).orientation = 0;

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}: ${name}`);
  if (condition) {
    pass++;
  } else {
    fail++;
  }
}
const flush = () => new Promise(r => setTimeout(r, 0));

function keydown(key) {
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
}
// A held-key auto-repeat keydown (event.repeat === true), as the OS/browser emit while
// a key is held down.
function keydownRepeat(key) {
  document.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, repeat: true }));
}
function keyup(key) {
  document.dispatchEvent(new window.KeyboardEvent('keyup', { key, bubbles: true }));
}
// jsdom lacks TouchEvent; the handlers only read event.changedTouches, so a plain
// Event carrying a changedTouches array exercises them exactly.
function dispatchTouch(type, target, points, timeStamp) {
  const event = /** @type {any} */ (new window.Event(type, { bubbles: true, cancelable: true }));
  event.changedTouches = points;
  if (timeStamp !== undefined) Object.defineProperty(event, 'timeStamp', { value: timeStamp });
  target.dispatchEvent(event);
  return event;
}

async function main() {
  const { Controls, shouldShowTouchZones, shouldShowTouchAffordances } = await import('../src/controls.ts');

  console.log('--- module surface ---');
  check('exposes the Controls API',
    !!Controls && ['setupControls', 'resetControls', 'getControls', 'isTouchDevice', 'toggleTouchControls', 'setJumpEnabled']
      .every(k => typeof Controls[k] === 'function'));

  const touchSignals = [];
  const controls = Controls.setupControls(undefined, steering => touchSignals.push(steering));
  check('setupControls returns the shared control-state object',
    controls && ['left', 'right', 'up', 'down', 'jump'].every(k => controls[k] === false));
  check('isTouchDevice reports true when window.orientation is defined',
    Controls.isTouchDevice() === true);

  console.log('\n--- keyboard controls ---');
  keydown('ArrowLeft');
  check('ArrowLeft press sets left', controls.left === true);
  keyup('ArrowLeft');
  check('ArrowLeft release clears left', controls.left === false);
  keydown('d');
  check('"d" press sets right', controls.right === true);
  keyup('d');
  keydown('w');
  check('"w" press sets up', controls.up === true);
  keyup('w');
  keydown('s');
  check('"s" press sets down', controls.down === true);
  keyup('s');
  keydown(' ');
  check('Spacebar press sets jump', controls.jump === true);
  keyup(' ');
  check('Spacebar release clears jump', controls.jump === false);

  let cameraToggles = 0;
  window.toggleCameraView = () => { cameraToggles++; };
  keydown('v');
  // `V` is edge-triggered: each physical keypress must toggle the camera EXACTLY once.
  // controls.ts registers the keydown handler on `window` only, so the bubbling keydown
  // fires it a single time. (It used to be registered on BOTH window and document, which
  // fired toggleCameraView twice per press — the camera flipped and immediately flipped
  // back, so `V` looked dead. Regression guard: assert === 1, not >= 1.)
  check('"v" key invokes window.toggleCameraView exactly once', cameraToggles === 1);
  // Holding V emits OS/browser auto-repeat keydowns (event.repeat === true). The toggle
  // is edge-triggered, so a long press must NOT keep flipping the camera — the V branch
  // ignores repeats. Regression guard: a burst of repeat keydowns adds zero toggles.
  keydownRepeat('v');
  keydownRepeat('v');
  keydownRepeat('V');
  check('held "v" auto-repeat does not re-toggle the camera', cameraToggles === 1);

  console.log('\n--- focused UI does not drive gameplay (#420) ---');
  const input = document.createElement('textarea');
  document.body.appendChild(input);
  const resetButton = document.getElementById('resetBtn');
  for (const key of ['ArrowLeft', 'ArrowRight', 'w', 's', ' ', 'v']) {
    input.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true }));
  }
  resetButton.dispatchEvent(new window.KeyboardEvent('keydown', { key: ' ', bubbles: true }));
  check('typing and button Space activation leave all movement/jump controls clear',
    Object.values(controls).every((value) => value === false));
  check('typing v in UI never changes the camera', cameraToggles === 1);
  resetButton.focus(); // pointer clicks commonly retain this button focus
  resetButton.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
  check('ski steering still works after an in-run button retains focus', controls.left === true);
  keyup('ArrowLeft');
  resetButton.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'w', bubbles: true }));
  check('WASD still works after an in-run button retains focus', controls.up === true);
  keyup('w');
  resetButton.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'v', bubbles: true }));
  check('camera cycling still works after an in-run button retains focus', cameraToggles === 2);
  keydown('ArrowLeft');
  input.dispatchEvent(new window.KeyboardEvent('keyup', { key: 'ArrowLeft', bubbles: true }));
  check('a key released after focus enters UI still clears its held state', controls.left === false);
  input.remove();

  console.log('\n--- touch controls (region mapping) ---');
  const W = window.innerWidth;
  const H = window.innerHeight;
  // Every one of the five regions maps to its control (regression: cover all five, not
  // just left+jump). Region centres per updateTouchRegions: left/right thirds at mid
  // height, up/down middles at top/bottom thirds, jump dead centre.
  const regionCentres = {
    left: [W / 6, H / 2],
    right: [(W * 5) / 6, H / 2],
    up: [W / 2, H / 6],
    down: [W / 2, (H * 5) / 6],
    jump: [W / 2, H / 2],
  };
  {
    const button = document.createElement('button');
    document.body.appendChild(button);
    const pad = { identifier: 98, clientX: W / 6, clientY: H / 2 };
    const center = { ...pad, clientX: W / 2, clientY: H / 6 };
    dispatchTouch('touchstart', button, [pad]);
    dispatchTouch('touchmove', document, [pad]);
    check('keyboard, UI touches and unowned moves do not count as gameplay touches', !touchSignals.length);
    button.remove();
    dispatchTouch('touchstart', document, [center]);
    dispatchTouch('touchmove', document, [pad]);
    dispatchTouch('touchmove', document, [pad]);
    dispatchTouch('touchend', document, [pad]);
    check('a touch can acquire steering on a slide without reporting every move',
      touchSignals.length === 2 && touchSignals[0] === false && touchSignals[1] === true);
    Controls.resetControls();
    dispatchTouch('touchstart', document, [pad], 1);
    dispatchTouch('touchend', document, [pad], 2);
    check('a sub-tick pad tap is observed even when the next physics step sees neutral',
      touchSignals.length === 3 && touchSignals[2] === true && !Controls.sampleControls(17).left);
  }
  let touchId = 1;
  for (const [name, [x, y]] of Object.entries(regionCentres)) {
    Controls.resetControls();
    dispatchTouch('touchstart', document, [{ identifier: touchId, clientX: x, clientY: y }]);
    check(`touch in the ${name} region sets ${name}`, controls[name] === true);
    dispatchTouch('touchend', document, [{ identifier: touchId, clientX: x, clientY: y }]);
    check(`lifting the ${name} touch clears ${name}`, controls[name] === false);
    touchId++;
  }

  console.log('\n--- multitouch ownership (#399) ---');
  // The control state is recomputed from ALL live touches (identifier -> owned
  // control), not from each event in isolation. Old behavior failed all of these:
  // moving a touch left its previous action latched, and lifting one finger cleared
  // an action another finger still held.
  const L = /** @type {[number, number]} */ ([W / 6, H / 2]);
  const R = /** @type {[number, number]} */ ([(W * 5) / 6, H / 2]);
  Controls.resetControls();

  // Two fingers in the SAME region: lifting one must not release the other's hold.
  dispatchTouch('touchstart', document, [{ identifier: 60, clientX: L[0], clientY: L[1] }]);
  dispatchTouch('touchstart', document, [{ identifier: 61, clientX: L[0] + 10, clientY: L[1] }]);
  check('two fingers in the left region hold left', controls.left === true);
  dispatchTouch('touchend', document, [{ identifier: 60, clientX: L[0], clientY: L[1] }]);
  check('lifting ONE of two fingers keeps left held (second finger still owns it)',
    controls.left === true);
  dispatchTouch('touchend', document, [{ identifier: 61, clientX: L[0] + 10, clientY: L[1] }]);
  check('lifting the last finger releases left', controls.left === false);

  // A finger sliding from one region into another hands ownership over: the old
  // region must release, the new one press — no both-held "steer both ways" state.
  dispatchTouch('touchstart', document, [{ identifier: 62, clientX: L[0], clientY: L[1] }]);
  check('slide: press in left sets left', controls.left === true);
  dispatchTouch('touchmove', document, [{ identifier: 62, clientX: R[0], clientY: R[1] }]);
  check('slide into right releases left (no latched old action)', controls.left === false);
  check('slide into right presses right', controls.right === true);
  dispatchTouch('touchend', document, [{ identifier: 62, clientX: R[0], clientY: R[1] }]);
  check('lifting the slid finger releases right', controls.right === false);

  // Two fingers in DIFFERENT regions: lifting one releases only its own control.
  dispatchTouch('touchstart', document, [{ identifier: 63, clientX: L[0], clientY: L[1] }]);
  dispatchTouch('touchstart', document, [{ identifier: 64, clientX: R[0], clientY: R[1] }]);
  check('two fingers hold left and right together', controls.left === true && controls.right === true);
  dispatchTouch('touchend', document, [{ identifier: 63, clientX: L[0], clientY: L[1] }]);
  check('lifting the left finger releases left only', controls.left === false && controls.right === true);
  dispatchTouch('touchend', document, [{ identifier: 64, clientX: R[0], clientY: R[1] }]);
  check('lifting the right finger releases right', controls.right === false);

  // Sliding out of every region (dead corner) releases the control WHILE the finger
  // is still down — not only at lift.
  dispatchTouch('touchstart', document, [{ identifier: 65, clientX: L[0], clientY: L[1] }]);
  dispatchTouch('touchmove', document, [{ identifier: 65, clientX: 5, clientY: 5 }]);
  check('sliding into a dead zone releases the control mid-gesture', controls.left === false);
  dispatchTouch('touchend', document, [{ identifier: 65, clientX: 5, clientY: 5 }]);

  // A touch release must not clobber a control the KEYBOARD is holding (the old
  // zero-touches blanket reset cleared every control, keyboard-held ones included).
  keydown('ArrowLeft');
  dispatchTouch('touchstart', document, [{ identifier: 66, clientX: R[0], clientY: R[1] }]);
  dispatchTouch('touchend', document, [{ identifier: 66, clientX: R[0], clientY: R[1] }]);
  check('releasing the last touch leaves a keyboard-held control pressed',
    controls.left === true && controls.right === false);
  keyup('ArrowLeft');
  Controls.resetControls();

  // Hybrid input on the SAME control (Codex review, PR #404): keyboard and touch
  // each subtract only their own contribution. A touch that also owned a
  // keyboard-held control sliding away (or lifting) must fall back to the keyboard
  // ledger, not clear the shared bit until the next keydown/auto-repeat.
  keydown('ArrowLeft');
  dispatchTouch('touchstart', document, [{ identifier: 67, clientX: L[0], clientY: L[1] }]);
  check('keyboard and touch can hold the same control together', controls.left === true);
  dispatchTouch('touchmove', document, [{ identifier: 67, clientX: R[0], clientY: R[1] }]);
  check('touch sliding away keeps the keyboard-held control pressed',
    controls.left === true && controls.right === true);
  dispatchTouch('touchend', document, [{ identifier: 67, clientX: R[0], clientY: R[1] }]);
  check('touch lifting keeps the keyboard-held control pressed', controls.left === true);
  keyup('ArrowLeft');
  check('keyup finally releases the keyboard-held control', controls.left === false);

  // ... and the mirror: a keyup must not clear a control a finger still presses.
  dispatchTouch('touchstart', document, [{ identifier: 68, clientX: L[0], clientY: L[1] }]);
  keydown('ArrowLeft');
  keyup('ArrowLeft');
  check('keyup does not clear a control a live touch still holds', controls.left === true);
  dispatchTouch('touchend', document, [{ identifier: 68, clientX: L[0], clientY: L[1] }]);
  check('lifting the touch after the keyup releases the control', controls.left === false);
  Controls.resetControls();

  console.log('\n--- partial touch cancellation across physics ticks ---');
  const turn = { identifier: 80, clientX: L[0], clientY: L[1] };
  const jump = { identifier: 81, clientX: W / 2, clientY: H / 2 };
  const tick = 1000 / 60;
  // The same gesture at 30 fps delivers all four events before the first
  // fixed step. At 60 fps the first step runs before either finger lifts.
  for (const fps of [30, 60]) {
    Controls.resetControls();
    dispatchTouch('touchstart', document, [turn], 1);
    dispatchTouch('touchstart', document, [jump], 5);
    let takeoff = fps === 60 ? Controls.sampleControls(tick) : null;
    dispatchTouch('touchend', document, [jump], 20);
    dispatchTouch('touchcancel', document, [turn], 28);
    takeoff ??= Controls.sampleControls(tick);
    check(`${fps} fps: canceling steering preserves the completed jump and takeoff direction`,
      takeoff.jump && takeoff.left);
    check(`${fps} fps: the jump releases on the next step and steering clears`,
      !Controls.sampleControls(2 * tick).jump && !Controls.sampleControls(3 * tick).left);
  }

  // Cancel the second press before a paint. Keep the first completed tap
  // and the steering change made while the canceled finger was still down.
  Controls.resetControls();
  dispatchTouch('touchstart', document, [jump], 1);
  dispatchTouch('touchend', document, [jump], 5);
  dispatchTouch('touchstart', document, [jump], 8);
  dispatchTouch('touchstart', document, [turn], 10);
  dispatchTouch('touchcancel', document, [jump], 12);
  check('canceling a second jump keeps the first tap', Controls.sampleControls(tick).jump);
  check('the first jump releases', !Controls.sampleControls(2 * tick).jump);
  const afterCancel = Controls.sampleControls(3 * tick);
  check('canceling a queued jump prevents takeoff and preserves steering', !afterCancel.jump && afterCancel.left);
  Controls.resetControls();

  // Once sampled, an active hold ends at the cancellation time.
  dispatchTouch('touchstart', document, [jump], 1);
  Controls.sampleControls(tick);
  dispatchTouch('touchstart', document, [turn], 20);
  dispatchTouch('touchcancel', document, [jump], 40);
  const beforeRelease = Controls.sampleControls(2 * tick);
  check('canceling a sampled jump preserves its timing', beforeRelease.jump && beforeRelease.left
    && !Controls.sampleControls(3 * tick).jump);
  Controls.resetControls();

  console.log('\n--- input stamped ahead of the frame clock ---');
  // Safari's event clock can drift ahead of performance.now() (WebKit bug 217099).
  // The press must reach the next physics tick, not wait out the drift.
  const ahead = performance.now() + 60_000;
  Controls.takeInputClockSkew();
  dispatchTouch('touchstart', document, [turn], ahead);
  check('a press stamped a minute ahead steers on the next tick',
    Controls.sampleControls(performance.now() + tick).left === true);
  dispatchTouch('touchend', document, [turn], ahead + 400);
  check('its release arrives on the next tick too',
    Controls.sampleControls(performance.now() + tick).left === false);
  check('the skewed clock is reported once until it happens again',
    Controls.takeInputClockSkew() === true && Controls.takeInputClockSkew() === false);
  Controls.resetControls();
  // A stamp in the past keeps its historical tick and raises no report.
  dispatchTouch('touchstart', document, [turn], 20);
  check('an ordinary stamp keeps its own tick and reports nothing',
    !Controls.sampleControls(tick).left && Controls.sampleControls(2 * tick).left
    && Controls.takeInputClockSkew() === false);
  dispatchTouch('touchend', document, [turn], 40);
  Controls.resetControls();

  console.log('\n--- scrollable controls guide: touch passthrough (mobile) ---');
  // A touch that begins inside #controlsContent (the Ski Techniques scroller) must be
  // left to the browser: NOT preventDefaulted (so the panel scrolls natively) and NOT
  // read as ski steering — even when its coordinates fall in a control region.
  const guide = document.createElement('div');
  guide.id = 'controlsContent';
  const guideRow = document.createElement('div');
  guideRow.className = 'control-item';
  guide.appendChild(guideRow);
  document.body.appendChild(guide);
  controls.left = false;
  // Sanity: a normal document touch in the left region IS preventDefaulted.
  const gameEvt = /** @type {any} */ (new window.Event('touchstart', { bubbles: true, cancelable: true }));
  gameEvt.changedTouches = [{ identifier: 7, clientX: W / 6, clientY: H / 2 }];
  document.dispatchEvent(gameEvt);
  check('a normal game touch is preventDefaulted', gameEvt.defaultPrevented === true);
  dispatchTouch('touchend', document, [{ identifier: 7, clientX: W / 6, clientY: H / 2 }]);

  window.history.replaceState({}, '', '/?contest=1');
  const contestEvt = /** @type {any} */ (new window.Event('touchstart', { bubbles: true, cancelable: true }));
  contestEvt.changedTouches = [{ identifier: 71, clientX: W / 6, clientY: H / 2 }];
  document.dispatchEvent(contestEvt);
  check('unrelated contest query keeps production touch prevention',
    contestEvt.defaultPrevented === true);
  dispatchTouch('touchend', document, [{ identifier: 71, clientX: W / 6, clientY: H / 2 }]);

  window.history.replaceState({}, '', '/?test=controls');
  const testEvt = /** @type {any} */ (new window.Event('touchstart', { bubbles: true, cancelable: true }));
  testEvt.changedTouches = [{ identifier: 72, clientX: W / 6, clientY: H / 2 }];
  document.dispatchEvent(testEvt);
  check('exact test query still leaves automation touches unprevented',
    testEvt.defaultPrevented === false);
  dispatchTouch('touchend', document, [{ identifier: 72, clientX: W / 6, clientY: H / 2 }]);
  window.history.replaceState({}, '', '/');

  controls.left = false;
  // Same left-region coordinates, but the gesture starts on the scroller row.
  const point = [{ identifier: 8, clientX: W / 6, clientY: H / 2 }];
  for (const type of ['touchstart', 'touchmove', 'touchend']) {
    const evt = /** @type {any} */ (new window.Event(type, { bubbles: true, cancelable: true }));
    evt.changedTouches = point;
    guideRow.dispatchEvent(evt);
    check(`${type} inside #controlsContent is NOT preventDefaulted (native scroll)`,
      evt.defaultPrevented === false);
  }
  check('a drag inside #controlsContent is never read as ski steering', controls.left === false);
  document.body.removeChild(guide);

  // Stats now has a scrollable body too. Exercise its actual non-button text,
  // where browser-native scrolling must survive the document gameplay handlers.
  // A second finger and a keyboard key may already be steering: the UI gesture
  // must neither claim its own control nor release those independent inputs.
  const statsPanel = document.createElement('div');
  statsPanel.id = 'gameStatsContainer';
  statsPanel.innerHTML = '<div id="gameStatsHeader"><h3>Stats</h3></div><div id="gameStatsContent"><span id="speedValue">12 km/h</span></div>';
  document.body.appendChild(statsPanel);
  const heldPoint = [{ identifier: 81, clientX: W * 5 / 6, clientY: H / 2 }];
  dispatchTouch('touchstart', document, heldPoint);
  keydown('ArrowUp');
  const heldControls = JSON.stringify(Controls.getControls());
  for (const selector of ['#speedValue', '#gameStatsHeader h3']) {
    for (const type of ['touchstart', 'touchmove', 'touchend']) {
      const event = /** @type {any} */ (new window.Event(type, { bubbles: true, cancelable: true }));
      event.changedTouches = [{ identifier: 82, clientX: W / 6, clientY: H / 2 }];
      statsPanel.querySelector(selector).dispatchEvent(event);
      check(`${type} on ${selector} leaves native UI gestures unprevented`, !event.defaultPrevented);
      check(`${type} on ${selector} preserves existing touch/keyboard ownership`,
        JSON.stringify(Controls.getControls()) === heldControls);
    }
  }
  dispatchTouch('touchend', document, heldPoint);
  keyup('ArrowUp');
  check('Stats interaction leaves no phantom steering after held inputs end',
    !Controls.getControls().left && !Controls.getControls().right && !Controls.getControls().up);
  statsPanel.remove();

  console.log('\n--- onboarding disclosures and scroll area own native touch gestures ---');
  // These are the real menu boundaries, including non-interactive paragraphs and
  // blank card space. Suppressing any part of a touch sequence prevents native
  // details activation or vertical scrolling even though click() tests pass.
  const startPanel = document.createElement('div');
  startPanel.id = 'startGameContainer';
  startPanel.innerHTML = '<div class="start-dialog"><h1>SnowGlider</h1><details><summary><span>Offline play</span></summary><p>Offline instructions</p></details></div>';
  const standaloneDisclosure = document.createElement('details');
  standaloneDisclosure.innerHTML = '<summary><span>Other options</span></summary>';
  document.body.append(startPanel, standaloneDisclosure);
  dispatchTouch('touchstart', document, heldPoint);
  keydown('ArrowUp');
  const controlsBeforeMenuTouch = JSON.stringify(Controls.getControls());
  const menuTargets = [
    startPanel,
    ...startPanel.querySelectorAll('.start-dialog, h1, summary, summary span, p'),
    standaloneDisclosure.querySelector('summary span'),
  ];
  for (const target of menuTargets) {
    for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
      const event = /** @type {any} */ (new window.Event(type, { bubbles: true, cancelable: true }));
      event.changedTouches = [{ identifier: 83, clientX: W / 6, clientY: H / 2 }];
      target.dispatchEvent(event);
      check(`${type} on menu ${target.tagName} allows native activation/scroll`, !event.defaultPrevented);
      check(`${type} on menu ${target.tagName} never changes held gameplay inputs`,
        JSON.stringify(Controls.getControls()) === controlsBeforeMenuTouch);
    }
  }
  dispatchTouch('touchend', document, heldPoint);
  keyup('ArrowUp');
  startPanel.remove();
  standaloneDisclosure.remove();

  console.log('\n--- feedback panel owns native touch scrolling ---');
  // Feedback is appended directly to body, outside the start-menu touch boundary.
  // Exercise its real non-interactive copy so a scroll cannot become ski input or
  // release a separate finger/key that was already held when the modal opened.
  const { openFeedback } = await import('../src/ui/feedback.ts');
  dispatchTouch('touchstart', document, heldPoint);
  keydown('ArrowUp');
  const controlsBeforeFeedbackTouch = JSON.stringify(Controls.getControls());
  openFeedback();
  const feedbackCopy = document.querySelector('#feedbackPanel > p');
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    const event = dispatchTouch(type, feedbackCopy,
      [{ identifier: 84, clientX: W / 6, clientY: H / 2 }]);
    check(`${type} on feedback copy allows native scrolling`, !event.defaultPrevented);
    check(`${type} on feedback copy preserves held gameplay inputs`,
      JSON.stringify(Controls.getControls()) === controlsBeforeFeedbackTouch);
  }
  document.getElementById('feedbackCancel').click();
  document.getElementById('feedbackOverlay').remove();
  dispatchTouch('touchend', document, heldPoint);
  keyup('ArrowUp');

  console.log('\n--- interactive UI controls: touch passthrough (mobile) ---');
  // A tap on any interactive control (button/link/form field) drawn over the canvas
  // must be left to the browser: NOT preventDefaulted, so the synthesized click still
  // fires on mobile (else every click-bound UI button — Start/About/Close, the share
  // controls, the account chip — is silently dead), and NOT read as ski steering even
  // when the tap lands in a control region. Regression guard for the systemic fix that
  // retired the per-button workarounds.
  const uiBtn = document.createElement('button');
  uiBtn.id = 'aboutGameButton';
  uiBtn.textContent = 'About Game';
  document.body.appendChild(uiBtn);
  controls.left = false;
  // Left-region coordinates, but the gesture starts on the button.
  const btnPoint = [{ identifier: 9, clientX: W / 6, clientY: H / 2 }];
  for (const type of ['touchstart', 'touchmove', 'touchend']) {
    const evt = /** @type {any} */ (new window.Event(type, { bubbles: true, cancelable: true }));
    evt.changedTouches = btnPoint;
    uiBtn.dispatchEvent(evt);
    check(`${type} on a button is NOT preventDefaulted (synthesized click survives)`,
      evt.defaultPrevented === false);
  }
  check('a tap on a button is never read as ski steering', controls.left === false);
  // A nested element inside a button (e.g. an icon span) is still treated as the button.
  const icon = document.createElement('span');
  uiBtn.appendChild(icon);
  const nestedEvt = /** @type {any} */ (new window.Event('touchstart', { bubbles: true, cancelable: true }));
  nestedEvt.changedTouches = [{ identifier: 10, clientX: W / 6, clientY: H / 2 }];
  icon.dispatchEvent(nestedEvt);
  check('a touch on an element nested in a button is NOT preventDefaulted',
    nestedEvt.defaultPrevented === false);
  document.body.removeChild(uiBtn);

  // The camera tray's fold header/title is a plain div (not a button), and on landscape
  // phones the bottom-left tray sits inside a steering region. A fold tap/swipe that
  // starts on that chrome must be treated as UI — NOT preventDefaulted and NOT read as
  // ski steering — via the `#cameraControls` exclusion (Codex review, PR #331).
  const camTray = document.createElement('div');
  camTray.id = 'cameraControls';
  const camHeader = document.createElement('div');
  camHeader.id = 'cameraControlsHeader';
  const camTitle = document.createElement('h3');
  camTitle.textContent = '🎥 Camera';
  camHeader.appendChild(camTitle);
  camTray.appendChild(camHeader);
  document.body.appendChild(camTray);
  controls.left = false;
  const camPoint = [{ identifier: 13, clientX: W / 6, clientY: H / 2 }];
  for (const type of ['touchstart', 'touchmove', 'touchend']) {
    const evt = /** @type {any} */ (new window.Event(type, { bubbles: true, cancelable: true }));
    evt.changedTouches = camPoint;
    camTitle.dispatchEvent(evt); // touch on the header TITLE (a non-button div)
    check(`${type} on the camera tray header is NOT preventDefaulted (fold gesture, not steering)`,
      evt.defaultPrevented === false);
  }
  check('a fold gesture on the camera tray header is never read as ski steering',
    controls.left === false);
  document.body.removeChild(camTray);

  console.log('\n--- visual touch controls (mobile) ---');
  // REGRESSION GUARD: the touch affordances are gameplay UI and must be ON by default on
  // mobile — when the zone visuals were debug-gated off entirely (the "snow plates"
  // over-fix), players reported the touch controls as having disappeared. The initial
  // setupControls() above ran with no URL flag and no localStorage override, so the five
  // AFFORDANCE pads (left/right/up/down/jump) must have been drawn — and NOT the
  // full-region debug rectangles, which would reintroduce the plates. The URL-flag paths
  // are covered end-to-end in tests/e2e/mobile.spec.ts (re-running setupControls() here
  // would double-bind the reset/camera button handlers checked below).
  check('mobile setup draws five visible touch affordances by default (regression: controls disappeared)',
    document.querySelectorAll('.touch-control.touch-affordance').length === 5);
  check('default mobile affordances are not debug hit-zone panels',
    document.querySelectorAll('.touch-control.touch-debug-zone').length === 0);
  check('touch affordances do not intercept input (pointer-events: none)',
    [...document.querySelectorAll('.touch-control')]
      .every(el => /** @type {HTMLElement} */ (el).style.pointerEvents === 'none'));
  const padEl = /** @type {HTMLElement} */ (document.querySelector('.touch-control.touch-left'));
  check('affordance pads use the dark idle fill (no "snow plates")',
    padEl.style.backgroundColor === 'rgba(16, 38, 57, 0.66)');
  // The pad is a small marker, NOT the full screen-third hit region.
  check('affordance pads are far smaller than the hit region they mark',
    parseFloat(padEl.style.width) <= 72 && parseFloat(padEl.style.height) <= 72);
  for (const [width, height] of [[320, 568], [390, 844], [568, 320], [844, 390]]) {
    Object.assign(window, { innerWidth: width, innerHeight: height });
    window.dispatchEvent(new window.Event('resize'));
    for (const name of Object.keys(regionCentres)) {
      const pad = /** @type {HTMLElement} */ (document.querySelector('.touch-' + name));
      const size = parseFloat(pad.style.width);
      const x = parseFloat(pad.style.left) + size / 2;
      const y = parseFloat(pad.style.top) + size / 2;
      check(name + ' marker has a usable target at ' + width, size >= 44 && y + size / 2 <= height);
      if (name === 'jump') {
        check('Jump sits below the rider at ' + width, y - size / 2 > height / 2);
        check('Auto sees Jump top at ' + width, Math.abs((Controls.lowerPadTop() ?? 0) * height - parseFloat(pad.style.top)) < 0.01);
        Controls.setJumpEnabled(false);
        const brake = /** @type {HTMLElement} */ (document.querySelector('.touch-down'));
        check('Bunny uses Brake top at ' + width, Math.abs((Controls.lowerPadTop() ?? 0) * height - parseFloat(brake.style.top)) < 0.01);
        Controls.setJumpEnabled(true);
      }
      const point = { identifier: 92, clientX: x, clientY: y };
      dispatchTouch('touchstart', document, [point]);
      check(name + ' marker activates the matching action at ' + width, Controls.getControls()[name]);
      dispatchTouch('touchend', document, [point]);
    }
  }
  Object.assign(window, { innerWidth: W, innerHeight: H });
  window.dispatchEvent(new window.Event('resize'));
  Controls.resetControls();
  check('toggleTouchControls(false) removes the visual controls and returns false',
    Controls.toggleTouchControls(false) === false &&
    document.querySelectorAll('.touch-control').length === 0);
  check('hidden controls do not affect Auto', Controls.lowerPadTop() === undefined);
  // With every visual hidden (affordances toggled off, debug zones never enabled),
  // touch INPUT still drives the shared controls — the repaint helper's "nothing to
  // paint" early-out is the only visual code that runs.
  dispatchTouch('touchstart', document, [{ identifier: 22, clientX: W / 6, clientY: H / 2 }]);
  // Read via getControls(): tsc's flow analysis has narrowed `controls.left` to a
  // literal `false` from an earlier assignment (it can't see the dispatch side-effects),
  // so a direct `=== true` comparison is a TS2367 in typecheck:tests.
  check('touch input still works with all visuals hidden', Controls.getControls().left === true);
  dispatchTouch('touchend', document, [{ identifier: 22, clientX: W / 6, clientY: H / 2 }]);
  check('touch release still clears the control with all visuals hidden', controls.left === false);
  check('toggleTouchControls(true) recreates the visual controls and returns true',
    Controls.toggleTouchControls(true) === true &&
    document.querySelectorAll('.touch-control').length === 5);

  console.log('\n--- touch affordance visual feedback (press/release repaint) ---');
  // Pressing a region highlights its pad; releasing must repaint it back to idle (the
  // repaint used to be gated on isActive, leaving the pad stuck highlighted after the
  // finger lifted — only visible once the visuals were on by default again).
  const leftPad = /** @type {HTMLElement} */ (document.querySelector('.touch-control.touch-left'));
  dispatchTouch('touchstart', document, [{ identifier: 20, clientX: W / 6, clientY: H / 2 }]);
  check('touching a region paints its pad with the active highlight',
    leftPad.style.backgroundColor === 'rgba(0, 100, 99, 0.95)');
  dispatchTouch('touchend', document, [{ identifier: 20, clientX: W / 6, clientY: H / 2 }]);
  check('releasing the touch repaints the pad back to idle',
    leftPad.style.backgroundColor === 'rgba(16, 38, 57, 0.66)');
  // A press that starts on a control and DRIFTS OUT of its region before lifting: the
  // release coordinates match no region, so processTouchInput can't clear the original
  // flag — the zero-touches reset does. The reset must also repaint, or the pad sits
  // stuck highlighted until the next touch (Codex review, PR #383).
  dispatchTouch('touchstart', document, [{ identifier: 21, clientX: W / 6, clientY: H / 2 }]);
  check('drift-out: the press paints the left pad', leftPad.style.backgroundColor === 'rgba(0, 100, 99, 0.95)');
  dispatchTouch('touchend', document, [{ identifier: 21, clientX: 5, clientY: 5 }]);
  check('drift-out release still clears the control', controls.left === false);
  check('drift-out release repaints the pad back to idle (no stuck highlight)',
    leftPad.style.backgroundColor === 'rgba(16, 38, 57, 0.66)');

  console.log('\n--- shouldShowTouchAffordances (production visibility gate) ---');
  // Pure predicate, so drive its branches directly (no setupControls re-run, which would
  // double-bind the button handlers checked below). dom.reconfigure swaps window.location.search.
  dom.reconfigure({ url: 'https://snowglider.ai/' });
  window.localStorage.removeItem('snowglider.showTouchControls');
  check('no URL flag and no localStorage key => true (visible by default)',
    shouldShowTouchAffordances() === true);
  dom.reconfigure({ url: 'https://snowglider.ai/?hideTouchControls' });
  check('?hideTouchControls in the URL => false (explicit opt-out)',
    shouldShowTouchAffordances() === false);
  dom.reconfigure({ url: 'https://snowglider.ai/' });
  window.localStorage.setItem('snowglider.showTouchControls', '0');
  check('persisted localStorage opt-out => false', shouldShowTouchAffordances() === false);
  window.localStorage.setItem('snowglider.showTouchControls', '1');
  check('persisted localStorage force-on => true', shouldShowTouchAffordances() === true);
  window.localStorage.removeItem('snowglider.showTouchControls');
  // A throwing storage access (private-mode / blocked) is caught and falls back to the
  // player-facing default: SHOW the controls (hiding them is the regression, not the safe
  // side). NOTE: the throw must come from the `window.localStorage` ACCESSOR itself —
  // assigning to `localStorage.getItem` doesn't replace the method (Storage's named
  // setter just stores a key called "getItem"), so a method mock never actually throws.
  const origLocalStorage = window.localStorage;
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() { throw new Error('storage blocked'); },
  });
  check('localStorage access throwing => true (caught, player-facing default)',
    shouldShowTouchAffordances() === true);
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => origLocalStorage });

  console.log('\n--- shouldShowTouchZones (debug-flag gate) ---');
  dom.reconfigure({ url: 'https://snowglider.ai/' });
  window.localStorage.removeItem('snowglider.debugTouchZones');
  check('no URL flag and no localStorage key => false (debug zones off by default)',
    shouldShowTouchZones() === false);
  dom.reconfigure({ url: 'https://snowglider.ai/?debugTouchZones=1' });
  check('?debugTouchZones in the URL => true', shouldShowTouchZones() === true);
  dom.reconfigure({ url: 'https://snowglider.ai/' });
  window.localStorage.setItem('snowglider.debugTouchZones', '1');
  check('persisted localStorage flag => true', shouldShowTouchZones() === true);
  window.localStorage.removeItem('snowglider.debugTouchZones');
  // A throwing storage access (private-mode / blocked) is caught and falls back to false
  // (same accessor-level throw as the affordance test above — a getItem method mock
  // never fires because Storage's named setter swallows the assignment).
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    get() { throw new Error('storage blocked'); },
  });
  check('localStorage access throwing => false (caught)', shouldShowTouchZones() === false);
  Object.defineProperty(window, 'localStorage', { configurable: true, get: () => origLocalStorage });

  console.log('\n--- per-tier jump availability (setJumpEnabled, workstream A) ---');
  // On a no-jump tier (Bunny) the CENTER touch region must be excluded from
  // hit-testing and the visual jump indicator hidden — the touch surface must not
  // advertise a dead verb. Keyboard deliberately still writes `jump` (the kernel's
  // tuning.manualJump gate is the physics source of truth).
  Controls.setJumpEnabled(false);
  dispatchTouch('touchstart', document, [{ identifier: 11, clientX: W / 2, clientY: H / 2 }]);
  check('centre-region touch does NOT set jump while disabled', controls.jump === false);
  dispatchTouch('touchend', document, [{ identifier: 11, clientX: W / 2, clientY: H / 2 }]);
  const jumpIndicator = /** @type {HTMLElement|null} */ (document.querySelector('.touch-jump'));
  check('the touch-jump indicator is hidden while disabled',
    !!jumpIndicator && jumpIndicator.style.display === 'none');
  keydown(' ');
  check('keyboard Space still writes jump (kernel tuning gates the physics)', controls.jump === true);
  keyup(' ');
  // Disabling mid-hold must clear a latched jump so it can't carry across the toggle.
  keydown(' ');
  Controls.setJumpEnabled(false);
  check('disabling clears a latched jump press', controls.jump === false);
  keyup(' ');
  Controls.setJumpEnabled(true);
  dispatchTouch('touchstart', document, [{ identifier: 12, clientX: W / 2, clientY: H / 2 }]);
  check('re-enabling restores the centre jump region', controls.jump === true);
  dispatchTouch('touchend', document, [{ identifier: 12, clientX: W / 2, clientY: H / 2 }]);
  check('re-enabling un-hides the touch-jump indicator',
    !!jumpIndicator && jumpIndicator.style.display !== 'none');
  // A live touch that grabbed jump BEFORE the tier toggle: disabling must strip its
  // ownership (not just the flag), or the touch's next move event would recompute
  // ownership and re-assert the disabled verb (#399 / PR #404).
  dispatchTouch('touchstart', document, [{ identifier: 70, clientX: W / 2, clientY: H / 2 }]);
  check('precondition: a live touch owns jump', controls.jump === true);
  Controls.setJumpEnabled(false);
  check('disabling clears a touch-held jump', controls.jump === false);
  dispatchTouch('touchmove', document, [{ identifier: 70, clientX: W / 2 + 1, clientY: H / 2 }]);
  check('the touch moving after the toggle does NOT re-assert jump (ownership stripped)',
    controls.jump === false);
  dispatchTouch('touchend', document, [{ identifier: 70, clientX: W / 2 + 1, clientY: H / 2 }]);
  Controls.setJumpEnabled(true);
  // Rebuilding the visual controls while disabled creates the indicator hidden.
  Controls.setJumpEnabled(false);
  Controls.toggleTouchControls(false);
  Controls.toggleTouchControls(true);
  const rebuilt = /** @type {HTMLElement|null} */ (document.querySelector('.touch-jump'));
  check('visual controls rebuilt while disabled keep the jump indicator hidden',
    !!rebuilt && rebuilt.style.display === 'none');
  Controls.setJumpEnabled(true);

  console.log('\n--- button touch handlers ---');
  let resetCalls = 0;
  window.resetSnowman = () => { resetCalls++; };
  dispatchTouch('touchstart', document.getElementById('resetBtn'), [{ identifier: 3, clientX: 0, clientY: 0 }]);
  check('resetBtn touchstart invokes window.resetSnowman', resetCalls === 1);

  const cameraTogglesBefore = cameraToggles;
  dispatchTouch('touchstart', document.getElementById('cameraToggleBtn'), [{ identifier: 4, clientX: 0, clientY: 0 }]);
  check('cameraToggleBtn touchstart invokes window.toggleCameraView',
    cameraToggles === cameraTogglesBefore + 1);

  console.log('\n--- restart preserves the native audio gesture ---');
  let restarts = 0;
  window.restartGame = () => { restarts++; };
  const overlay = document.getElementById('gameOverOverlay');
  const restartButton = overlay.querySelector('button');
  restartButton.id = 'restartButton';
  // Mirror lifecycle's single click binding. Test both the original DOM and the
  // nested footer: neither may start the run or cancel clicks on finger-down.
  restartButton.addEventListener('click', () => window.restartGame());
  const resultPanel = document.createElement('div');
  resultPanel.id = 'courseResult';
  resultPanel.innerHTML = '<button id="shareResultBtn">Share Result</button>';
  overlay.insertBefore(resultPanel, restartButton);
  overlay.style.display = 'flex';
  await flush();
  await flush();
  const down = dispatchTouch('touchstart', restartButton, [{ identifier: 5, clientX: 0, clientY: 0 }]);
  check('finger-down does not restart before audio activation', restarts === 0);
  check('restart touch does not suppress the native click', !down.defaultPrevented);
  const actions = document.createElement('div');
  actions.id = 'gameOverActions';
  overlay.appendChild(actions);
  actions.appendChild(restartButton);
  restartButton.click();
  check('nested replay button click restarts exactly once', restarts === 1);
  dispatchTouch('touchstart', document.getElementById('shareResultBtn'), [{ identifier: 6, clientX: 0, clientY: 0 }]);
  check('share touch never invokes restart', restarts === 1);

  console.log('\n--- resetControls ---');
  keydown('ArrowRight');
  const afterReset = Controls.resetControls();
  check('resetControls clears every control',
    ['left', 'right', 'up', 'down', 'jump'].every(k => afterReset[k] === false));
  check('getControls returns the same shared object', Controls.getControls() === controls);

  // --- teardown signal threading (disposeGame listener hygiene; Codex review #226) ---
  // setupControls(signal) must thread the AbortSignal into EVERY listener it registers
  // (keyboard, resize, touch) so disposeGame's single abort() removes them on HMR/unmount
  // — otherwise a remount stacks duplicate handlers (e.g. `V` toggling once per stale
  // keydown). Spy on addEventListener to confirm the signal reaches each listener class,
  // then abort to drop the duplicates this extra setup added (keeps the process clean).
  console.log('\n--- teardown signal threading ---');
  // jsdom validates that an addEventListener signal is its OWN realm's AbortSignal, so
  // use window.AbortController (in a real browser the global IS the window's — no mismatch).
  const ac = new window.AbortController();
  // Browser toolbars can resize only the visual viewport. This listener belongs
  // to the new setup, so we can check both active input and cleanup on remount.
  const viewport = Object.assign(new window.EventTarget(), { scale: 1, width: W, height: H });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  const seen = [];
  const realDocAdd = document.addEventListener;
  const realWinAdd = window.addEventListener;
  document.addEventListener = function (type, fn, opts) { seen.push({ type, opts }); return realDocAdd.call(this, type, fn, opts); };
  window.addEventListener = function (type, fn, opts) { seen.push({ type, opts }); return realWinAdd.call(this, type, fn, opts); };
  try {
    Controls.setupControls(ac.signal);
  } finally {
    document.addEventListener = realDocAdd;
    window.addEventListener = realWinAdd;
  }
  const withSignal = seen.filter(s => s.opts && s.opts.signal === ac.signal).map(s => s.type);
  check('setupControls(signal) threads the teardown signal into the keyboard listeners',
    withSignal.includes('keydown') && withSignal.includes('keyup'));
  check('setupControls(signal) threads the signal into the resize + touch listeners',
    withSignal.includes('resize') && withSignal.includes('touchstart'));
  viewport.width = 428;
  viewport.height = 600;
  viewport.dispatchEvent(new window.Event('resize'));
  const brake = /** @type {HTMLElement} */ (document.querySelector('.touch-down'));
  const brakePoint = {
    identifier: 95,
    clientX: parseFloat(brake.style.left) + parseFloat(brake.style.width) / 2,
    clientY: parseFloat(brake.style.top) + parseFloat(brake.style.height) / 2,
  };
  check('visual-only resize moves the brake above Camera without a window resize',
    brakePoint.clientX === 214 && brakePoint.clientY < 480);
  dispatchTouch('touchstart', document, [brakePoint]);
  check('the resized brake marker brakes instead of jumping', controls.down && !controls.jump);
  dispatchTouch('touchend', document, [brakePoint]);
  check('an aborted signal removes the keyboard handler (no state mutation after abort)',
    (() => {
      // Verify removal end-to-end on an ISOLATED handler set: a fresh keydown handler
      // registered with this signal stops firing once aborted (the singleton's earlier
      // no-signal listeners are a separate set and intentionally untouched here).
      let hits = 0;
      window.addEventListener('keydown', () => { hits++; }, { signal: ac.signal });
      keydown('ArrowLeft');
      const firedWhileLive = hits;
      ac.abort();
      keydown('ArrowLeft');
      return firedWhileLive === 1 && hits === 1; // fired once live, not after abort
    })());
  // Balance the keydowns above (they also hit the suite's original no-signal
  // handler): with the keyboard-held ledger (PR #404) an unreleased key would
  // otherwise keep its control asserted through the touch tests below.
  keyup('ArrowLeft');

  viewport.height = H;
  viewport.dispatchEvent(new window.Event('resize'));
  check('visual viewport resize after abort leaves the old controls alone', document.querySelector('.touch-down') === brake);
  Reflect.deleteProperty(window, 'visualViewport');

  // --- debug touch zones (?debugTouchZones=1) ---
  // Re-run setup under the debug flag (with the affordance opt-out alongside, which
  // also exercises the "affordances off / debug on" halves of the visual gates). A
  // dedicated AbortController tears this extra listener set down afterwards so it
  // can't double-process anything later.
  console.log('\n--- debug touch zones (?debugTouchZones=1) ---');
  {
    dom.reconfigure({ url: 'https://snowglider.ai/?debugTouchZones=1&hideTouchControls' });
    const acDbg = new window.AbortController();
    Controls.setupControls(acDbg.signal);
    check('debug flag draws the five full-region debug rectangles',
      document.querySelectorAll('.touch-control.touch-debug-zone').length === 5);
    check('?hideTouchControls suppresses the affordances while debug zones render',
      document.querySelectorAll('.touch-control.touch-affordance').length === 0);
    const dbgLeft = /** @type {HTMLElement} */ (document.querySelector('.touch-control.touch-left'));
    check('debug rectangles span the full hit region (not the shrunken pad)',
      parseFloat(dbgLeft.style.left) === 0 &&
      Math.round(parseFloat(dbgLeft.style.width)) === Math.round(W / 3));
    dispatchTouch('touchstart', document, [{ identifier: 40, clientX: W / 6, clientY: H / 2 }]);
    check('debug zone press paints the debug highlight',
      dbgLeft.style.backgroundColor === 'rgba(255, 255, 255, 0.4)');
    dispatchTouch('touchend', document, [{ identifier: 40, clientX: W / 6, clientY: H / 2 }]);
    check('debug zone release repaints the debug idle fill',
      dbgLeft.style.backgroundColor === 'rgba(255, 255, 255, 0.16)');
    acDbg.abort();
    dom.reconfigure({ url: 'https://snowglider.ai/' });
  }

  // --- touch-device detection (modernized; follow-up to PR #383) ---
  // isTouchDevice / the internal setup gate share one isTouchCapableDevice(): legacy
  // signals (window.orientation, mobile UA sniff) plus the modern pair — a touch
  // digitizer (navigator.maxTouchPoints > 0) AND a coarse primary pointer
  // (matchMedia('(pointer: coarse)')). Requiring both keeps touchscreen laptops on
  // the desktop path while catching UA-less tablets (iPadOS "desktop mode").
  console.log('\n--- touch-device detection (isTouchDevice) ---');
  {
    const setNavigator = (nav) => Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav });
    const origNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const origMatchMedia = window.matchMedia;
    // any-cast for the mocks below: lib.dom types window.orientation readonly and
    // matchMedia as a full MediaQueryList factory; the code under test only reads
    // `.matches`, and jsdom lets us swap both freely.
    const w = /** @type {any} */ (window);
    delete w.orientation; // drop the suite-wide mobile short-circuit

    const DESKTOP_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
    const IPAD_DESKTOP_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';

    setNavigator({ userAgent: DESKTOP_UA, maxTouchPoints: 0 });
    w.matchMedia = () => ({ matches: false });
    check('plain desktop (no touch signals) => false', Controls.isTouchDevice() === false);

    setNavigator({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)', maxTouchPoints: 5 });
    check('mobile UA sniff still detects an iPhone => true', Controls.isTouchDevice() === true);

    // iPadOS Safari "desktop mode": Macintosh UA the sniff misses, but a real touch
    // digitizer + coarse primary pointer. This is the case the modern clause exists for.
    setNavigator({ userAgent: IPAD_DESKTOP_UA, maxTouchPoints: 5 });
    w.matchMedia = (q) => ({ matches: q === '(pointer: coarse)' });
    check('UA-less tablet (maxTouchPoints + coarse pointer) => true', Controls.isTouchDevice() === true);

    // Touchscreen laptop: touch digitizer present but the PRIMARY pointer is a fine
    // mouse — must stay on the desktop path (no mobile overlay UI).
    setNavigator({ userAgent: DESKTOP_UA, maxTouchPoints: 2 });
    w.matchMedia = () => ({ matches: false });
    check('touchscreen laptop (fine primary pointer) => false', Controls.isTouchDevice() === false);

    // matchMedia unavailable: the coarse-pointer confirmation can't run, so the
    // conservative answer is the desktop path.
    setNavigator({ userAgent: DESKTOP_UA, maxTouchPoints: 5 });
    w.matchMedia = undefined;
    check('maxTouchPoints without matchMedia support => false (conservative)', Controls.isTouchDevice() === false);

    // A throwing navigator access (exotic embeds) is caught => desktop path.
    Object.defineProperty(globalThis, 'navigator', { configurable: true, get() { throw new Error('blocked'); } });
    check('navigator access throwing => false (caught)', Controls.isTouchDevice() === false);

    // Restore the suite-wide environment.
    if (origNavigatorDesc) Object.defineProperty(globalThis, 'navigator', origNavigatorDesc);
    w.matchMedia = origMatchMedia;
    w.orientation = 0;
    check('window.orientation restored => true (legacy short-circuit intact)',
      Controls.isTouchDevice() === true);
  }

  console.log(`\nCONTROLS TEST TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch(error => {
  console.error(error);
  process.exit(1);
});
