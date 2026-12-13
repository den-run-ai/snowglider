// @ts-check
// share-card-tests.js
// Headless, c8-instrumented coverage for src/share-card.ts — frame capture +
// Instagram share-card compositing + download.
//
// The browser suites render the game but never click "Save image", so the capture /
// Canvas2D / download paths sit uncovered on Codecov. jsdom has no 2D canvas context
// (the native `canvas` pkg isn't installed), so we install small global stubs for
// document / URL and a fake CanvasRenderingContext2D, then drive every branch
// and assert the control flow + the canvas calls it makes. Run via the
// register-ts-resolve loader so the module's `./share.js` import resolves to `.ts`.

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS ✅' : 'FAIL ❌'}: ${name}`);
  condition ? pass++ : fail++;
}
function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function clearGlobal(name) {
  if (Object.prototype.hasOwnProperty.call(globalThis, name)) delete globalThis[name];
}

// A fake 2D context that records what the card drew.
function makeCtx2d(calls, opts = {}) {
  return {
    set fillStyle(_) {}, set font(_) {}, set textAlign(_) {}, set textBaseline(_) {},
    createLinearGradient() { calls.gradients++; return { addColorStop() {} }; },
    fillRect(x, y, w, h) { calls.rectangles.push([x, y, w, h]); },
    fillText(t) { if (opts.drawThrows) throw new Error('context lost'); calls.texts.push(t); },
    drawImage(source) {
      if (opts.drawImageThrows) throw new Error('frame unavailable');
      calls.drawImage++;
      calls.source = source;
    },
  };
}

// Install document/URL stubs. opts toggles the failure branches.
function installDom(opts = {}) {
  const calls = { gradients: 0, rectangles: [], drawImage: 0, source: null, texts: [], exports: 0, clicked: 0, revoked: 0, removed: 0 };
  const anchor = { click() { if (opts.clickThrows) throw new Error('download blocked'); calls.clicked++; } };
  const canvas = {
    width: 0, height: 0,
    getContext: () => {
      if (opts.contextThrows) throw new Error('canvas unavailable');
      return opts.noCtx ? null : makeCtx2d(calls, opts);
    },
    toBlob: (cb) => {
      if (opts.toBlobThrows || (opts.tainted && calls.source && ++calls.exports === 1)) throw new Error('toBlob boom');
      cb(opts.nullBlob ? null : { type: 'image/png', size: 1 });
    },
  };
  setGlobal('document', {
    createElement: (tag) => (tag === 'canvas' ? canvas : tag === 'a' ? anchor : {}),
    body: { appendChild() {}, removeChild() { calls.removed++; } },
  });
  setGlobal('URL', opts.noObjectUrl ? {} : {
    createObjectURL: () => 'blob:fake', revokeObjectURL: () => { calls.revoked++; },
  });
  return { calls, anchor, canvas };
}

async function main() {
  const { encode } = await import('uqr');
  const { createDailyChallenge } = await import('../src/daily-challenge.ts');
  const {
    captureGameFrame, composeShareCard, buildShareCardBlob, downloadBlob
  } = await import('../src/share-card.ts');

  // Reconstruct the stamped matrix from canvas pixels. A QR for the homepage
  // or another run (including the wrong target) must fail this comparison.
  function qrMatches(rectangles, url) {
    const start = rectangles.findIndex(([, , w, h]) => w === h);
    if (start < 0) return false;
    const [x, y, size] = rectangles[start];
    const qr = encode(url, { ecc: 'M', border: 4 });
    const cell = Math.floor(size / qr.size);
    const inset = Math.floor((size - cell * qr.size) / 2);
    const pixels = rectangles.slice(start + 1);
    const drawn = new Set(pixels.map(([i, j]) => `${i},${j}`));
    return cell >= 4 && x >= 0 && y >= 0 && x + size <= 1080 && y + size <= 1350
      && pixels.every(([, , w, h]) => w === cell && h === cell)
      && qr.data.every((row, j) => row.every((dark, i) =>
        drawn.has(`${x + inset + i * cell},${y + inset + j * cell}`) === dark));
  }

  // ---- captureGameFrame ----
  console.log('--- captureGameFrame ---');
  check('null ctx -> null', captureGameFrame(null) === null);
  check('missing renderer fields -> null', captureGameFrame(/** @type {any} */ ({ renderer: {}, scene: {}, camera: {} })) === null);
  let rendered = 0;
  let readbacks = 0;
  const source = /** @type {any} */ ({ width: 1200, height: 800, toDataURL() { readbacks++; } });
  const okCtx = /** @type {any} */ ({
    renderer: { render() { rendered++; }, domElement: source },
    scene: {}, camera: {},
  });
  check('happy path renders one fresh frame and returns the renderer canvas',
    captureGameFrame(okCtx) === source && rendered === 1);
  const throwCtx = { ...okCtx, renderer: { domElement: source, render() { throw new Error('context lost'); } } };
  check('render throwing -> null (never throws)', captureGameFrame(throwCtx) === null);
  const lostCtx = { ...okCtx, renderer: { ...okCtx.renderer, getContext: () => ({ isContextLost: () => true }) } };
  check('lost WebGL context skips the render', captureGameFrame(lostCtx) === null && rendered === 1);

  // ---- composeShareCard ----
  console.log('\n--- composeShareCard ---');
  clearGlobal('document');
  check('no document -> null', (await composeShareCard({ frame: null, time: 1, isBest: false, url: 'https://x/' })) === null);

  installDom({ noCtx: true });
  check('no 2d context -> null', (await composeShareCard({ frame: null, time: 1, isBest: false, url: 'https://x/' })) === null);

  installDom({ contextThrows: true });
  check('throwing getContext degrades to null instead of rejecting the share menu',
    (await composeShareCard({ frame: null, time: 42, isBest: false, url: 'https://x/' })) === null);
  installDom({ drawThrows: true });
  check('lost drawing context degrades to null instead of rejecting',
    (await composeShareCard({ frame: null, time: 42, isBest: false, url: 'https://x/' })) === null);

  let dom = installDom();
  const best = await composeShareCard({ frame: null, time: 42.13, isBest: true, url: 'https://snowglider.ai/' });
  check('no-frame (gradient) card -> blob', !!best);
  check('gradient fallback is drawn (no captured image)', dom.calls.drawImage === 0 && dom.calls.gradients >= 1);
  check('best card shows the NEW PERSONAL BEST headline', dom.calls.texts.some((t) => /NEW PERSONAL BEST/.test(t)));
  check('card shows the formatted time + brand + host',
    dom.calls.texts.includes('42.13s') &&
    dom.calls.texts.some((t) => /SnowGlider/.test(t)) &&
    dom.calls.texts.includes('snowglider.ai'));

  dom = installDom();
  const fromFrame = await composeShareCard({ frame: source, time: 10, isBest: false, url: 'https://snowglider.ai/' });
  check('captured-frame card -> blob', !!fromFrame);
  check('captured frame is drawn as the cover background', dom.calls.drawImage === 1);
  check('non-best card shows the RUN COMPLETE headline', dom.calls.texts.some((t) => /RUN COMPLETE/.test(t)));
  check('time guard renders 10.00s', dom.calls.texts.includes('10.00s'));

  for (const [difficulty, label] of [['bunny', 'Bunny'], ['blue', 'Blue'], ['black', 'Black'], ['expert', 'Expert']]) {
    dom = installDom();
    await composeShareCard(/** @type {any} */ ({
      frame: null, time: 42.13, isBest: true, difficulty, airScore: 125, url: 'https://snowglider.ai/?ref=tw',
    }));
    check(`${label} image includes the same level and air score as its post`,
      dom.calls.texts.includes(`${label} · Air score: 125`) && dom.calls.texts.includes('42.13s'));
    check(`${label} card footer omits tracking queries`, dom.calls.texts.includes('snowglider.ai'));
  }
  dom = installDom();
  await composeShareCard({
    frame: null, time: 42, isBest: true, difficulty: 'black', practice: true, url: 'https://snowglider.ai/',
  });
  check('practice images cannot claim a new personal best',
    dom.calls.texts.includes('PRACTICE RUN') && !dom.calls.texts.includes('NEW PERSONAL BEST')
    && !dom.calls.texts.some(t => /beat/i.test(t)));

  const dailyChallenge = createDailyChallenge('2026-11-08', 'blue');
  const dailyUrl = `https://snowglider.ai/?daily=${dailyChallenge.date}&level=blue&cv=${dailyChallenge.challengeVersion}&pv=${dailyChallenge.physicsVersion}`;
  const targetUrl = dailyUrl + '&beat=24500';
  dom = installDom();
  await buildShareCardBlob(null, 24.5, true, targetUrl, { dailyChallenge, dailyEligible: true, practice: true });
  check('daily image includes the tier, day and a scannable matrix for the exact target',
    dom.calls.texts.includes('DAILY MOUNTAIN') && dom.calls.texts.includes('2026-11-08 · Blue')
    && dom.calls.texts.includes('24.50s') && qrMatches(dom.calls.rectangles, targetUrl));

  dom = installDom();
  await buildShareCardBlob(null, 24.5, true, dailyUrl, { dailyChallenge, dailyEligible: false });
  check('an ineligible daily card explicitly labels practice and invites without a target',
    dom.calls.texts.includes('PRACTICE RUN') && !dom.calls.texts.some(t => /beat|best/i.test(t))
    && qrMatches(dom.calls.rectangles, dailyUrl));

  const crashUrl = 'https://snowglider.ai/?play=expert&via=share';
  dom = installDom();
  await buildShareCardBlob(null, 24.5, true, crashUrl, { difficulty: 'expert', crashed: true });
  check('a crash card links to the level and never claims a finish, record or time',
    dom.calls.texts.includes('WIPEOUT') && dom.calls.texts.includes('Expert')
    && !dom.calls.texts.some(t => /best|beat|complete|24.50s/i.test(t))
    && qrMatches(dom.calls.rectangles, crashUrl));

  dom = installDom();
  const customUrl = crashUrl + '&seed=42';
  await buildShareCardBlob(null, 24.5, true, customUrl, { difficulty: 'expert', practiceSeed: 42 });
  check('custom mountains remain practice even if a best is supplied',
    dom.calls.texts.includes('PRACTICE RUN') && qrMatches(dom.calls.rectangles, customUrl));

  dom = installDom();
  await buildShareCardBlob(null, 2, true, dailyUrl, { dailyChallenge, dailyEligible: true });
  check('a daily time below the target floor never gets a competitive caption',
    dom.calls.texts.includes('PRACTICE RUN') && !dom.calls.texts.some(t => /beat|best/i.test(t)));

  dom = installDom({ drawImageThrows: true });
  const frameFailed = await composeShareCard({ frame: source, time: 5, isBest: false, url: 'https://snowglider.ai/' });
  check('unreadable frame falls back to gradient -> still a blob', !!frameFailed && dom.calls.drawImage === 0);
  dom = installDom({ tainted: true });
  const tainted = await buildShareCardBlob(okCtx, 5, false, 'https://snowglider.ai/');
  check('tainted frame retries with a clean gradient canvas', !!tainted && dom.calls.exports === 2);

  installDom({ nullBlob: true });
  check('toBlob yielding null -> null', (await composeShareCard({ frame: null, time: 1, isBest: false, url: 'https://x/' })) === null);

  installDom({ toBlobThrows: true });
  check('toBlob throwing -> null (never throws)', (await composeShareCard({ frame: null, time: 1, isBest: false, url: 'https://x/' })) === null);

  // ---- buildShareCardBlob ----
  console.log('\n--- buildShareCardBlob ---');
  installDom();
  check('null ctx -> composes a gradient card blob', !!(await buildShareCardBlob(null, 5, false, 'https://snowglider.ai/')));
  dom = installDom();
  const pending = buildShareCardBlob(okCtx, 5, true, 'https://snowglider.ai/');
  check('live frame copies synchronously without PNG readback',
    dom.calls.source === source && dom.calls.drawImage === 1 && readbacks === 0);
  check('live ctx -> captures the frame then composes', !!(await pending));

  // ---- downloadBlob ----
  console.log('\n--- downloadBlob ---');
  dom = installDom();
  check('downloadBlob -> true and clicks an anchor', downloadBlob(/** @type {any} */ ({ type: 'image/png' }), 'run.png') === true && dom.calls.clicked === 1);
  check('downloadBlob removes the temp anchor', dom.calls.removed === 1);
  dom = installDom({ clickThrows: true });
  check('failed downloads remove the temporary anchor and release the screenshot URL',
    downloadBlob(/** @type {any} */ ({ type: 'image/png' })) === false
    && dom.calls.removed === 1 && dom.calls.revoked === 1);
  installDom({ noObjectUrl: true });
  check('no URL.createObjectURL -> false', downloadBlob(/** @type {any} */ ({ type: 'image/png' })) === false);
  clearGlobal('document');
  check('no document -> false', downloadBlob(/** @type {any} */ ({ type: 'image/png' })) === false);

  clearGlobal('document'); clearGlobal('URL');
  console.log(`\nSHARE-CARD TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('Share-card test harness crashed:', err);
  process.exit(1);
});
