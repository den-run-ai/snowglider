// @ts-check
// share-tests.js
// Focused, headless coverage for src/share.ts — the social-sharing helper behind
// the finish result screen's "Share Result" button (see CHANGELOG #157).
//
// share.ts uses the pure daily-challenge identity helper (no renderer/Firebase/DOM
// module). We import the REAL `.ts` with the resolver hook; c8 instruments it with correct
// source-mapped lines. The Web Share / clipboard / Analytics seams are reached via
// the `navigator` and `window` globals, so each case installs a small stub and
// restores it afterwards. Run via the `test:share` npm script (`node tests/share-tests.js`).

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS ✅' : 'FAIL ❌'}: ${name}`);
  if (condition) pass++; else fail++;
}

// Override a configurable global (Node 23 exposes a getter-only `navigator`).
function setGlobal(name, value) {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
}
function clearGlobal(name) {
  if (Object.prototype.hasOwnProperty.call(globalThis, name)) delete globalThis[name];
}

async function main() {
  const {
    buildResultShareData, shareMessage, shareResult,
    buildShareLinks, prefersNativeShare, shareImageFile, copyShareMessage,
    formatRunSeconds, shareAirScoreLabel, SHARE_PLATFORMS
  } = await import('../src/share.ts');

  // ---- buildResultShareData: deterministic copy ----
  console.log('--- buildResultShareData ---');
  const normal = buildResultShareData(42.13, false, 'https://snowglider.ai/');
  check('normal finish copy matches the plan', normal.text === 'I finished SnowGlider in 42.13s. Can you beat my run?');
  check('normal finish carries the cleaned url', normal.url === 'https://snowglider.ai/');
  check('share title is SnowGlider', normal.title === 'SnowGlider');

  const best = buildResultShareData(42.13, true, 'https://snowglider.ai/');
  check('new personal best copy matches the plan', best.text === 'New SnowGlider personal best: 42.13s. Can you beat it?');

  check('time is rounded to 2 decimals (42.129 -> 42.13)', buildResultShareData(42.129, false, 'https://snowglider.ai/').text.includes('42.13s'));
  check('NaN/garbage time collapses to 0.00s', buildResultShareData(NaN, false, 'https://snowglider.ai/').text.includes('0.00s'));
  check('negative time collapses to 0.00s', buildResultShareData(-5, false, 'https://snowglider.ai/').text.includes('0.00s'));

  // Every tier must be distinguishable in a post; air score stays a separate metric.
  for (const [difficulty, label] of [['bunny', 'Bunny'], ['blue', 'Blue'], ['black', 'Black'], ['expert', 'Expert']]) {
    const context = /** @type {any} */ ({ difficulty, airScore: 125 });
    const result = buildResultShareData(42.13, true, 'https://snowglider.ai/', context);
    check(`${label} share names its level, time and air score`,
      result.text === `New SnowGlider ${label} personal best: 42.13s. Air score: 125. Can you beat it?`);
  }
  const practice = buildResultShareData(42.13, true, 'https://snowglider.ai/?seed=7', {
    difficulty: 'expert', airScore: 125, practice: true,
  });
  check('practice share does not claim a competitive best or challenge time',
    practice.text === 'SnowGlider practice run on Expert: 42.13s. Air score: 125. Try the mountain!');
  check('air score only describes banked positive whole points',
    [undefined, 0, -1, NaN, Infinity, 1.5, Number.MAX_SAFE_INTEGER + 1].every(v => shareAirScoreLabel(v) === ''));
  check('unknown tier input is not reflected into the result',
    !buildResultShareData(42.13, false, null, /** @type {any} */ ({ difficulty: 'constructor' })).text.includes('constructor'));

  // Outbound invitations are a new acquisition path, never an echo of the
  // previous player's URL, tracking identifiers, local settings or target.
  const { readSharedRun } = await import('../src/shared-run.ts');
  const { PHYSICS_VERSION } = await import('../src/run-context.ts');
  const { parseDailyChallenge, createDailyChallenge } = await import('../src/daily-challenge.ts');
  const dirty = 'https://example.org/local?play=expert&seed=7&target=43333&ref=tw&fbclid=x&utm_source=instagram#test';
  const finish = buildResultShareData(24.5, false, dirty, { difficulty: 'blue' });
  check('regular invitation starts clean and preserves the played tier, time and version',
    finish.url === 'https://snowglider.ai/?play=blue&via=share&target=24500&runv=' + PHYSICS_VERSION);
  const query = new URL(finish.url).search;
  check('a recipient opens a regular time target, never a malformed daily invitation',
    readSharedRun(query)?.targetMs === 24500 && readSharedRun(query)?.difficulty === 'blue'
    && parseDailyChallenge(query).kind === 'none');
  check('ambiguous, stale, unversioned, non-integer or implausible times are ignored',
    [query + '&target=24500', query + '&play=bunny', query + '&via=share', query + '&seed=123',
      query + '&runv=2', query.replace('runv=', 'v='), query.replace(/runv=.*/, 'runv=0'),
      ...['14999', '600001', '24500.0', '2e4', 'Infinity', '-1', ''].map(t => query.replace('24500', t))]
      .every(input => readSharedRun(input)?.targetMs == null));
  const noTarget = 'https://snowglider.ai/?play=blue&via=share';
  check('compromised runs, bad clocks and wipeouts never issue targets or records',
    [{ practice: true }, { crashed: true }, { time: 14.9 }, { time: Infinity }].every(opts => {
      const result = buildResultShareData(opts.time ?? 24.5, true, dirty, { ...opts, difficulty: 'blue' });
      return result.url === noTarget && !/personal best|beat my run|I finished/.test(result.text);
    }));
  check('custom mountain only carries its stamped seed as practice',
    buildResultShareData(24.5, true, dirty, { difficulty: 'blue', practice: true, practiceSeed: 0 }).url === noTarget + '&seed=0');
  const dailyChallenge = createDailyChallenge('2026-01-01', 'blue');
  const crash = buildResultShareData(24.5, true, dirty, { dailyChallenge, dailyEligible: true, crashed: true });
  const daily = parseDailyChallenge(new URL(crash.url).search, new Date('2026-01-02'));
  check('a crash on a daily invites a retry without a completed time',
    daily.kind === 'daily' && daily.targetMs === null && daily.challenge.id === dailyChallenge.id
      && !/24.50|beat my run|personal best/.test(crash.text));
  check('missing tier always resolves to the canonical homepage',
    [dirty, 'file:///tmp/index.html', 'http://localhost:8080', '', null].every(url =>
      buildResultShareData(24.5, true, url).url === 'https://snowglider.ai/'));

  // ---- shareMessage ----
  console.log('\n--- shareMessage ---');
  check('clipboard message joins text + url with a newline',
    shareMessage(normal) === 'I finished SnowGlider in 42.13s. Can you beat my run?\nhttps://snowglider.ai/');

  // ---- shareResult: native share, cancel, and clipboard fallback ----
  console.log('\n--- shareResult ---');
  const data = buildResultShareData(42.13, false, 'https://snowglider.ai/');

  // (a) Native Web Share API present and succeeds.
  /** @type {any} */ let shared = null;
  setGlobal('navigator', { share: async (d) => { shared = d; } });
  check('uses navigator.share when available -> "shared"', (await shareResult(data)) === 'shared');
  check('native share receives title/text/url', !!shared && shared.text === data.text && shared.url === data.url);

  // (b) User dismisses the native sheet (AbortError) -> "cancelled", no clipboard write.
  let clipboardCalls = 0;
  setGlobal('navigator', {
    share: async () => { const e = new Error('cancel'); e.name = 'AbortError'; throw e; },
    clipboard: { writeText: async () => { clipboardCalls++; } }
  });
  check('AbortError from native share -> "cancelled"', (await shareResult(data)) === 'cancelled');
  check('cancelled share does NOT touch the clipboard', clipboardCalls === 0);

  // (c) Non-cancel share failure falls back to the clipboard -> "copied".
  let copied = null;
  setGlobal('navigator', {
    share: async () => { const e = new Error('nope'); e.name = 'NotAllowedError'; throw e; },
    clipboard: { writeText: async (t) => { copied = t; } }
  });
  check('non-cancel share failure falls back to clipboard -> "copied"', (await shareResult(data)) === 'copied');
  check('clipboard fallback writes the joined message', copied === shareMessage(data));

  // (d) No native share, clipboard available -> "copied".
  copied = null;
  setGlobal('navigator', { clipboard: { writeText: async (t) => { copied = t; } } });
  check('no native share but clipboard present -> "copied"', (await shareResult(data)) === 'copied');
  check('clipboard receives the joined message', copied === shareMessage(data));

  // (e) Neither share nor clipboard -> "unavailable".
  setGlobal('navigator', {});
  check('no share and no clipboard -> "unavailable"', (await shareResult(data)) === 'unavailable');

  // (f) Clipboard write rejects -> "unavailable" (and never throws).
  setGlobal('navigator', { clipboard: { writeText: async () => { throw new Error('denied'); } } });
  check('clipboard rejection -> "unavailable"', (await shareResult(data)) === 'unavailable');

  // ---- Analytics seam: best-effort logEvent, never required ----
  console.log('\n--- analytics seam ---');
  const events = [];
  setGlobal('window', { firebaseModules: { logEvent: (name, params) => events.push({ name, params }) } });
  setGlobal('navigator', { share: async () => {} });
  await shareResult(data);
  check('logs a share_result event with method on success',
    events.length === 1 && events[0].name === 'share_result' && events[0].params.method === 'shared');

  // A throwing analytics seam must not break sharing.
  events.length = 0;
  setGlobal('window', { firebaseModules: { logEvent: () => { throw new Error('analytics down'); } } });
  setGlobal('navigator', { clipboard: { writeText: async () => {} } });
  check('analytics failure does not break sharing', (await shareResult(data)) === 'copied');
  clearGlobal('window');

  // ---- formatRunSeconds: shared 2-decimal clock (also used by the share card) ----
  console.log('\n--- formatRunSeconds ---');
  check('formats to 2 decimals', formatRunSeconds(42.129) === '42.13');
  check('guards NaN -> 0.00', formatRunSeconds(NaN) === '0.00');
  check('guards negative -> 0.00', formatRunSeconds(-3) === '0.00');

  // ---- buildShareLinks: per-platform web share-intent URLs ----
  console.log('\n--- buildShareLinks ---');
  // Pass a dirty href so the cleaned (?test stripped) url flows through the links.
  const linkData = finish;
  const links = buildShareLinks(linkData);
  const encUrl = encodeURIComponent(finish.url);
  const encText = encodeURIComponent(finish.text);
  const encTextUrl = encodeURIComponent(finish.text + ' ' + finish.url);
  check('all six platforms present', Object.keys(links).length === 6 && SHARE_PLATFORMS.length === 6);
  check('x/twitter intent carries cleaned url + text', links.x === `https://twitter.com/intent/tweet?text=${encText}&url=${encUrl}`);
  check('facebook sharer carries only the url', links.facebook === `https://www.facebook.com/sharer/sharer.php?u=${encUrl}`);
  check('linkedin carries only the url', links.linkedin === `https://www.linkedin.com/sharing/share-offsite/?url=${encUrl}`);
  check('whatsapp carries text + url combined', links.whatsapp === `https://wa.me/?text=${encTextUrl}`);
  check('reddit carries url + title', links.reddit === `https://www.reddit.com/submit?url=${encUrl}&title=${encText}`);
  check('telegram carries url + text', links.telegram === `https://t.me/share/url?url=${encUrl}&text=${encText}`);
  check('every intent is a valid https URL', Object.values(links).every((u) => {
    try { return new URL(u).protocol === 'https:'; } catch { return false; }
  }));

  // ---- prefersNativeShare: native sheet only on touch/mobile ----
  console.log('\n--- prefersNativeShare ---');
  setGlobal('window', {});
  setGlobal('navigator', {});
  check('no navigator.share -> desktop menu (false)', prefersNativeShare() === false);
  setGlobal('navigator', { share: async () => {}, userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', maxTouchPoints: 0 });
  check('desktop Safari (share, no touch) -> menu (false)', prefersNativeShare() === false);
  setGlobal('navigator', { share: async () => {}, userAgent: 'Mozilla/5.0 (Macintosh)', maxTouchPoints: 5 });
  check('touch device (maxTouchPoints>0) -> native (true)', prefersNativeShare() === true);
  setGlobal('navigator', { share: async () => {}, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)', maxTouchPoints: 0 });
  check('mobile UA -> native (true)', prefersNativeShare() === true);
  setGlobal('navigator', { share: async () => {}, userAgent: 'X', maxTouchPoints: 0 });
  setGlobal('window', { matchMedia: (q) => ({ matches: q === '(pointer: coarse)' }) });
  check('coarse pointer (matchMedia) -> native (true)', prefersNativeShare() === true);
  clearGlobal('window');

  // ---- copyShareMessage: explicit "Copy link" action ----
  console.log('\n--- copyShareMessage ---');
  let cm = null;
  setGlobal('navigator', { clipboard: { writeText: async (t) => { cm = t; } } });
  check('copyShareMessage writes the joined message + returns true',
    (await copyShareMessage(data)) === true && cm === shareMessage(data));
  setGlobal('navigator', {});
  check('copyShareMessage with no clipboard returns false', (await copyShareMessage(data)) === false);

  // ---- shareImageFile: native file share (the only path to Instagram) ----
  console.log('\n--- shareImageFile ---');
  const blob = new Blob(['fake-png'], { type: 'image/png' });
  setGlobal('navigator', {});
  check('no navigator.share -> image share unavailable', (await shareImageFile(blob, data)) === 'unavailable');
  let unverifiedFileShares = 0;
  setGlobal('navigator', { share: async () => { unverifiedFileShares++; } });
  check('text-only share implementations must not silently discard the image',
    (await shareImageFile(blob, data)) === 'unavailable' && unverifiedFileShares === 0);
  setGlobal('navigator', { share: async () => {}, canShare: () => false });
  check('canShare rejects files -> unavailable', (await shareImageFile(blob, data)) === 'unavailable');
  setGlobal('navigator', { share: async () => {}, canShare: () => { throw new Error('permissions policy'); } });
  check('throwing canShare safely reports unavailable', (await shareImageFile(blob, data)) === 'unavailable');
  /** @type {any} */ let sharedFiles = null;
  setGlobal('navigator', { share: async (d) => { sharedFiles = d.files; }, canShare: () => true });
  check('native file share succeeds -> shared', (await shareImageFile(blob, data)) === 'shared');
  check('native file share receives a single File payload',
    Array.isArray(sharedFiles) && sharedFiles.length === 1 && sharedFiles[0] instanceof File);
  setGlobal('navigator', {
    share: async () => { const e = new Error('cancel'); e.name = 'AbortError'; throw e; },
    canShare: () => true
  });
  check('user cancels file share -> cancelled', (await shareImageFile(blob, data)) === 'cancelled');

  clearGlobal('navigator');
  clearGlobal('window');

  console.log(`\nSHARE TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error('Share test harness crashed:', err);
  process.exit(1);
});
