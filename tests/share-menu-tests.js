// @ts-check
// share-menu-tests.js
// Headless, c8-instrumented coverage for src/ui/share-menu.ts — the finish-screen
// share control. dom_smoke builds the menu and clicks the desktop primary + copy, but
// never clicks the per-platform links, the "Save image" button, or the mobile
// native-share path, so those handlers sit uncovered on Codecov. We build the control
// under jsdom and click every action, stubbing the share/clipboard/canvas/URL seams.
// Run via the register-ts-resolve loader so `../share.js`/`../share-card.js` resolve.

'use strict';

const { JSDOM } = require('jsdom');

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}: ${name}`);
  condition ? pass++ : fail++;
}
const tick = () => new Promise((r) => setTimeout(r, 10));

const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://snowglider.ai/' });
const { window } = dom;
const g = /** @type {any} */ (globalThis);
g.window = window;
g.document = window.document;
g.File = window.File || g.File;

/** @type {string[]} */
const drawnText = [];

// Give jsdom canvases a working (fake) 2D context + toBlob so composeShareCard
// returns a blob (jsdom has no real canvas backend).
window.HTMLCanvasElement.prototype.getContext = /** @type {any} */ (function () {
  return {
    set fillStyle(_) {}, set font(_) {}, set textAlign(_) {}, set textBaseline(_) {},
    createLinearGradient() { return { addColorStop() {} }; },
    fillRect() {}, fillText(t) { drawnText.push(t); }, drawImage() {},
  };
});
window.HTMLCanvasElement.prototype.toBlob = function (cb) { cb(/** @type {any} */ ({ type: 'image/png', size: 1 })); };

// Replace navigator for a scenario. prefersNativeShare()/shareResult()/shareImageFile()
// read the global navigator; jsdom's is read-only, so swap the whole global.
function setNavigator(nav) {
  Object.defineProperty(global, 'navigator', { value: nav, configurable: true, writable: true });
}
// Window.open + URL.createObjectURL stubs (downloadBlob + openIntent).
const opened = [];
window.open = (url) => { opened.push(url); return null; };
global.URL.createObjectURL = () => 'blob:fake';
global.URL.revokeObjectURL = () => {};

async function main() {
  const { buildShareControls } = await import('../src/ui/share-menu.ts');
  const { createDailyChallenge } = await import('../src/daily-challenge.ts');

  function mount(opts) {
    document.body.innerHTML = '';
    drawnText.length = 0;
    const el = buildShareControls(opts);
    document.body.appendChild(el);
    return el;
  }

  // ---- Desktop: primary toggles the menu (no native share available). ----
  console.log('--- desktop menu toggle ---');
  setNavigator({});
  let root = mount({ time: 42.13, isBest: true });
  const primary = /** @type {HTMLButtonElement} */ (root.querySelector('#shareResultBtn'));
  const menu = /** @type {HTMLDivElement} */ (root.querySelector('#shareMenu'));
  check('menu starts hidden', menu.style.display === 'none');
  primary.click();
  check('primary opens the menu on desktop', menu.style.display === 'block');
  check('primary marks itself expanded', primary.getAttribute('aria-expanded') === 'true');
  primary.click();
  check('primary closes the menu again', menu.style.display === 'none');
  primary.click();
  root.querySelector('#share-facebook-btn').dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
  check('Escape collapses social options and restores focus to their disclosure',
    menu.style.display === 'none' && document.activeElement === primary
    && primary.getAttribute('aria-expanded') === 'false');

  // ---- Per-platform links open the right share-intent URL. ----
  console.log('\n--- per-platform links ---');
  opened.length = 0;
  /** @type {HTMLElement} */ (root.querySelector('#share-x-btn')).click();
  /** @type {HTMLElement} */ (root.querySelector('#share-facebook-btn')).click();
  /** @type {HTMLElement} */ (root.querySelector('#share-telegram-btn')).click();
  check('X link opens a twitter intent', opened.some((u) => /twitter\.com\/intent\/tweet/.test(u)));
  check('Facebook link opens the sharer', opened.some((u) => /facebook\.com\/sharer/.test(u)));
  check('Telegram link opens t.me/share', opened.some((u) => /t\.me\/share\/url/.test(u)));
  check('every opened link is the public snowglider url', opened.every((u) => /snowglider\.ai/.test(decodeURIComponent(u))));

  // ---- Copy link ----
  console.log('\n--- copy link ---');
  let copied = null;
  setNavigator({ clipboard: { writeText: async (t) => { copied = t; } } });
  const copyBtn = /** @type {HTMLButtonElement} */ (root.querySelector('#shareCopyBtn'));
  copyBtn.click();
  await tick();
  check('copy writes the message to the clipboard', typeof copied === 'string' && /snowglider\.ai/.test(copied));
  check('copy button reflects the copied state', /copied/i.test(copyBtn.textContent));

  // ---- Save image, desktop: composes a card then downloads it. ----
  console.log('\n--- save image (desktop download) ---');
  setNavigator({}); // no navigator.share -> prefersNativeShare() false -> download
  root = mount({ time: 30, isBest: false, getCapture: () => null });
  const imageBtn = /** @type {HTMLButtonElement} */ (root.querySelector('#shareImageBtn'));
  check('image action announces preparation until the PNG is ready',
    imageBtn.disabled && imageBtn.getAttribute('aria-busy') === 'true');
  await tick();
  check('desktop image label describes downloading the PNG', /download run image/i.test(imageBtn.textContent));
  imageBtn.click();
  await tick();
  check('desktop image action truthfully reports starting a download', /download started/i.test(imageBtn.textContent));

  // ---- A finish arrival holds the picture until its celebration. ----
  console.log('\n--- save image (held for the arrival) ---');
  let captures = 0;
  let celebrate = () => {};
  /** @type {any} */
  const liveScene = {};
  root = mount({
    time: 30, isBest: false, getCapture: () => { captures++; return liveScene; },
    captureWhen: new Promise((resolve) => { celebrate = () => resolve(undefined); }),
  });
  const heldBtn = /** @type {HTMLButtonElement} */ (root.querySelector('#shareImageBtn'));
  await tick();
  check('no picture is taken at the line while the arrival plays',
    captures === 0 && drawnText.length === 0 && heldBtn.disabled);
  celebrate();
  await tick();
  check('the picture is taken when the celebration is reached',
    captures > 0 && drawnText.length > 0 && !heldBtn.disabled && /download run image/i.test(heldBtn.textContent));
  // Restarted before the celebration: the arrival has nothing to give, so no picture is made.
  let asked = 0;
  root = mount({ time: 30, isBest: false, getCapture: () => { asked++; return null; }, captureWhen: Promise.resolve() });
  await tick();
  check('a run restarted before the celebration makes no picture', asked === 1 && drawnText.length === 0);

  // ---- Save image, mobile: file-shares the card to the native sheet. ----
  console.log('\n--- save image (mobile file share) ---');
  /** @type {any} */
  let sharedFiles = null;
  setNavigator({
    share: async (d) => { sharedFiles = d.files; },
    canShare: () => true,
    maxTouchPoints: 5,
    userAgent: 'iPhone',
  });
  root = mount({ time: 30, isBest: false, getCapture: () => null });
  const imageBtn2 = /** @type {HTMLButtonElement} */ (root.querySelector('#shareImageBtn'));
  await tick();
  check('mobile image label describes the native share action', /share run image/i.test(imageBtn2.textContent));
  imageBtn2.click();
  check('prepared image starts native sharing synchronously inside the tap',
    Array.isArray(sharedFiles) && sharedFiles.length === 1);
  await tick();
  check('mobile save-image file-shares the PNG', Array.isArray(sharedFiles) && sharedFiles.length === 1);
  check('mobile image action returns to its label without claiming a post', /share run image/i.test(imageBtn2.textContent));

  // ---- Save image, no canvas context -> "unavailable". ----
  console.log('\n--- save image (no card) ---');
  const realGetContext = window.HTMLCanvasElement.prototype.getContext;
  window.HTMLCanvasElement.prototype.getContext = function () { return null; };
  setNavigator({});
  root = mount({ time: 30, isBest: false, getCapture: () => null });
  const imageBtn3 = /** @type {HTMLButtonElement} */ (root.querySelector('#shareImageBtn'));
  await tick();
  imageBtn3.click();
  await tick();
  check('save-image with no card -> unavailable', /unavailable/i.test(imageBtn3.textContent));
  window.HTMLCanvasElement.prototype.getContext = realGetContext;

  console.log('\n--- mobile primary always sends a playable link, even with a prepared PNG ---');
  /** @type {any} */
  let nativeShared = null;
  copied = null;
  setNavigator({
    share: async (d) => { nativeShared = d; }, canShare: () => true, maxTouchPoints: 5, userAgent: 'iPhone',
    clipboard: { writeText: async t => { copied = t; } },
  });
  root = mount({ time: 42.13, isBest: true, difficulty: 'blue' });
  await tick();
  const mobileCopy = /** @type {HTMLButtonElement} */ (root.querySelector('#shareCopyBtn'));
  check('mobile copy is directly available outside the closed share menu',
    root.querySelectorAll('#shareCopyBtn').length === 1 && !mobileCopy.closest('#shareMenu'));
  check('image is already prepared', !!root.querySelector('#shareImageBtn:enabled'));
  mobileCopy.click();
  await tick();
  check('explicit copy works without invoking the native share sheet',
    nativeShared === null && /snowglider\.ai/.test(copied));
  /** @type {HTMLElement} */ (root.querySelector('#shareResultBtn')).click();
  check('primary link share keeps the original user activation', nativeShared !== null);
  await tick();
  check('mobile primary sends the same link and result as copy, never an image',
    !!nativeShared && !nativeShared.files && /snowglider\.ai/.test(nativeShared.url)
    && copied === nativeShared.text + '\n' + nativeShared.url);
  check('mobile primary returns to its label without claiming a post', /share link/i.test(root.querySelector('#shareResultBtn').textContent));

  console.log('\n--- immediate mobile tap while PNG preparation is pending ---');
  const realToBlob = window.HTMLCanvasElement.prototype.toBlob;
  /** @type {BlobCallback} */
  let resolveBlob = () => { throw new Error('canvas export did not start'); };
  window.HTMLCanvasElement.prototype.toBlob = cb => { resolveBlob = cb; };
  nativeShared = null;
  root = mount({ time: 42.13, isBest: true });
  await tick();
  const coldPrimary = /** @type {HTMLButtonElement} */ (root.querySelector('#shareResultBtn'));
  coldPrimary.click();
  check('immediate primary tap invokes native text sharing without awaiting the PNG',
    !!nativeShared && !nativeShared.files && /snowglider\.ai/.test(nativeShared.url));
  check('native sharing marks the primary action busy',
    coldPrimary.disabled && coldPrimary.getAttribute('aria-busy') === 'true');
  resolveBlob(null);
  await tick();
  check('native completion releases the primary action',
    !coldPrimary.disabled && !coldPrimary.hasAttribute('aria-busy'));
  window.HTMLCanvasElement.prototype.toBlob = realToBlob;

  // ---- Mobile primary fallback: no file-share support -> text+link share. ----
  console.log('\n--- mobile primary fallback (no file share) ---');
  /** @type {any} */
  let textShared = null;
  setNavigator({
    share: async (d) => {
      if (d.files) throw Object.assign(new Error('files unsupported'), { name: 'NotAllowedError' });
      textShared = d;
    },
    canShare: () => false, // gates files out -> shareImageFile() returns 'unavailable'
    maxTouchPoints: 5,
    userAgent: 'iPhone',
  });
  root = mount({ time: 12, isBest: false });
  /** @type {HTMLElement} */ (root.querySelector('#shareResultBtn')).click();
  await tick();
  check('mobile primary falls back to a text+link share when files are unsupported',
    !!textShared && /snowglider\.ai/.test(textShared.url));

  console.log('\n--- native cancellation and unavailable fallbacks ---');
  let cancelledCopies = 0;
  setNavigator({
    share: async () => { throw Object.assign(new Error('cancel'), { name: 'AbortError' }); },
    canShare: () => true,
    clipboard: { writeText: async () => { cancelledCopies++; } },
    maxTouchPoints: 5,
  });
  root = mount({ time: 30, isBest: false });
  await tick();
  /** @type {HTMLButtonElement} */ (root.querySelector('#shareResultBtn')).click();
  await tick();
  check('cancelling native link share does not copy or expand fallback options',
    cancelledCopies === 0 && /** @type {HTMLElement} */ (root.querySelector('#shareMenu')).style.display === 'none');
  /** @type {HTMLButtonElement} */ (root.querySelector('#shareCopyBtn')).click();
  await tick();
  check('explicit copy still works after native cancellation', cancelledCopies === 1);

  setNavigator({ maxTouchPoints: 5 });
  root = mount({ time: 30, isBest: false });
  check('touch devices without native share still have a direct copy action',
    root.querySelectorAll('#shareCopyBtn').length === 1 && !root.querySelector('#shareMenu #shareCopyBtn'));

  setNavigator({
    share: async () => { throw new Error('sharing denied'); },
    clipboard: { writeText: async () => { throw new Error('clipboard denied'); } },
    maxTouchPoints: 5,
  });
  root = mount({ time: 30, isBest: false, getCapture: () => { throw new Error('lost renderer'); } });
  await tick();
  const fallbackPrimary = /** @type {HTMLButtonElement} */ (root.querySelector('#shareResultBtn'));
  fallbackPrimary.click();
  await tick();
  check('native and clipboard failure exposes usable social fallback options',
    /** @type {HTMLElement} */ (root.querySelector('#shareMenu')).style.display === 'block'
    && fallbackPrimary.getAttribute('aria-expanded') === 'true' && !fallbackPrimary.disabled);
  fallbackPrimary.click();
  check('the primary action can collapse the native fallback menu',
    /** @type {HTMLElement} */ (root.querySelector('#shareMenu')).style.display === 'none');
  fallbackPrimary.click();
  await tick();
  const fallbackCopy = /** @type {HTMLButtonElement} */ (root.querySelector('#shareCopyBtn'));
  fallbackCopy.focus();
  fallbackCopy.dispatchEvent(new window.KeyboardEvent('keydown', {
    key: 'Escape', bubbles: true, cancelable: true,
  }));
  check('Escape from the separate copy action collapses an open fallback menu and restores focus',
    fallbackPrimary.getAttribute('aria-expanded') === 'false' && document.activeElement === fallbackPrimary);

  console.log('\n--- completed run context reaches all share surfaces ---');
  copied = null;
  opened.length = 0;
  setNavigator({ clipboard: { writeText: async t => { copied = t; } } });
  root = mount({ time: 42.13, isBest: true, difficulty: 'expert', airScore: 125, practice: true });
  await tick();
  const contextualCopy = /** @type {HTMLButtonElement} */ (root.querySelector('#shareCopyBtn'));
  check('copy label describes the complete result payload', /copy result.*link/i.test(contextualCopy.textContent));
  contextualCopy.click();
  /** @type {HTMLButtonElement} */ (root.querySelector('#share-x-btn')).click();
  await tick();
  check('copy and social intent retain the completed tier, points and practice status',
    /practice run on Expert/.test(copied) && /Air score: 125/.test(copied)
    && opened.some(url => /practice run on Expert/.test(decodeURIComponent(url))));
  check('the prepared PNG has matching context and no competitive claim',
    drawnText.includes('Expert · Air score: 125') && drawnText.includes('PRACTICE RUN')
    && !drawnText.includes('NEW PERSONAL BEST'));

  console.log('\n--- daily primary shares the playable invitation even when a PNG is ready ---');
  /** @type {ShareData[]} */
  const dailyShares = [];
  setNavigator({
    share: async data => { dailyShares.push(data); },
    canShare: () => true,
    maxTouchPoints: 5,
    userAgent: 'iPhone',
  });
  const dailyChallenge = createDailyChallenge('2026-11-08', 'black');
  const dailyUrl = `https://snowglider.ai/?daily=2026-11-08&level=black&cv=1&pv=${dailyChallenge.physicsVersion}&beat=24500`;
  root = mount({
    time: 24.5, isBest: true, difficulty: 'black', practice: true,
    dailyChallenge, dailyEligible: true, getCapture: () => null,
  });
  await tick();
  const dailyPrimary = /** @type {HTMLButtonElement} */ (root.querySelector('#shareResultBtn'));
  const dailyImage = /** @type {HTMLButtonElement} */ (root.querySelector('#shareImageBtn'));
  check('daily image is ready before the primary action is exercised', !dailyImage.disabled);
  check('daily primary invites a friend to play', /Challenge a friend/.test(dailyPrimary.textContent));
  dailyPrimary.click();
  check('daily primary synchronously shares text and the exact versioned target URL without a file',
    dailyShares.length === 1 && !dailyShares[0]?.files
    && dailyShares[0]?.url === dailyUrl && /Can you beat my run\?/.test(dailyShares[0]?.text ?? ''));
  await tick();
  check('the separate daily image action remains available after sharing the invitation', !dailyImage.disabled);
  dailyImage.click();
  check('daily image still synchronously file-shares its PNG and invitation',
    dailyShares.length === 2 && dailyShares[1]?.files?.length === 1
    && dailyShares[1]?.files?.[0]?.type === 'image/png'
    && dailyShares[1]?.text?.includes(dailyUrl) === true);
  await tick();

  console.log('\n--- visible share actions cannot open competing native sheets ---');
  let concurrentCalls = 0;
  /** @type {() => void} */
  let resolveShare = () => {};
  setNavigator({
    canShare: () => true, maxTouchPoints: 5,
    share: () => { concurrentCalls++; return new Promise(resolve => { resolveShare = () => resolve(undefined); }); },
  });
  root = mount({ time: 42.13, isBest: true, difficulty: 'black' });
  await tick();
  const busyPrimary = /** @type {HTMLButtonElement} */ (root.querySelector('#shareResultBtn'));
  const busyImage = /** @type {HTMLButtonElement} */ (root.querySelector('#shareImageBtn'));
  busyPrimary.click();
  busyImage.click();
  check('primary sharing blocks a second image share', concurrentCalls === 1 && busyPrimary.disabled && busyImage.disabled);
  resolveShare();
  await tick();
  check('native completion restores both actions', !busyPrimary.disabled && !busyImage.disabled);
  busyImage.click();
  busyPrimary.click();
  check('image sharing also blocks the primary action', concurrentCalls === 2 && busyPrimary.disabled && busyImage.disabled);
  resolveShare();
  await tick();

  // ---- Touch defusing: button taps must NOT reach controls.ts's document-level
  // touch handlers. Those preventDefault() every touch, and on mobile a
  // preventDefault() on the first touchmove OR touchend suppresses the synthesized
  // click — so a share button bound to 'click' is dead unless its whole touch
  // sequence is kept off `document`. Regression guard for the mobile-dead-button bug. ----
  console.log('\n--- touch events are kept off document (mobile click survival) ---');
  setNavigator({});
  root = mount({ time: 42.13, isBest: true });
  const seenAtDocument = [];
  const docListener = (e) => { seenAtDocument.push(e.type); };
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    document.addEventListener(type, docListener);
  }
  // Dispatch a realistic tap sequence (bubbling, cancelable) on each share button.
  const touchTargets = ['#shareResultBtn', '#shareImageBtn', '#share-x-btn', '#shareCopyBtn'];
  for (const sel of touchTargets) {
    const btn = root.querySelector(sel);
    for (const type of ['touchstart', 'touchmove', 'touchend']) {
      btn.dispatchEvent(new window.Event(type, { bubbles: true, cancelable: true }));
    }
  }
  for (const type of ['touchstart', 'touchmove', 'touchend', 'touchcancel']) {
    document.removeEventListener(type, docListener);
  }
  check('no share-button touch event reaches the document (would kill the click on mobile)',
    seenAtDocument.length === 0);

  console.log(`\nSHARE-MENU TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('Share-menu test harness crashed:', err);
  process.exit(1);
});
