// Node-only controls and resource-lifetime tests. The encoder and OS share
// sheet are fakes; the browser must still support video capture and sharing.
const assert = require('node:assert/strict');
const { JSDOM } = require('jsdom');

(async () => {
  const { createCrashClip } = await import('../src/ui/crash-clip.ts');
  const { window } = new JSDOM('<body></body>', { pretendToBeVisual: true });
  const { document } = window;
  const source = document.createElement('canvas');
  source.width = 3840;
  source.height = 2160;
  const url = 'https://snowglider.ai/?play=blue&via=share';
  const shares = [], downloads = [], labels = [];
  let now = 0, draws = 0, stops = 0, chunkSize = 9000, duration = 2;
  /** @type {Recorder} */
  let current;
  const stub = (target, key, value) => Object.defineProperty(target, key, { value, configurable: true });
  const navigator = {
    maxTouchPoints: 1, canShare: () => true,
    share: async (payload) => { shares.push(payload); },
  };
  Object.assign(globalThis, { document, window });
  stub(globalThis, 'navigator', navigator);
  stub(globalThis, 'performance', { now: () => now });
  stub(window.HTMLCanvasElement.prototype, 'getContext', () => ({
    fillRect() {}, fillText(label) { labels.push(label); },
    drawImage(canvas) { assert.equal(canvas, source); draws++; },
  }));
  Object.defineProperty(window.HTMLVideoElement.prototype, 'src', {
    set() {
      stub(this, 'videoWidth', 864);
      stub(this, 'duration', duration);
      this.onloadedmetadata();
    },
  });
  window.HTMLAnchorElement.prototype.click = function () { downloads.push(this.download); };
  assert.equal(createCrashClip(source, url), undefined, 'no MediaRecorder');
  class Recorder {
    static isTypeSupported(type) { return type.startsWith('video/webm'); }
    ondataavailable = null;
    onstop = null;
    constructor() { this.state = 'inactive'; current = this; }
    start() { this.state = 'recording'; }
    stop() {
      this.state = 'inactive';
      this.ondataavailable?.({ data: new Blob([new Uint8Array(chunkSize)]) });
      this.onstop?.();
    }
  }
  stub(globalThis, 'MediaRecorder', Recorder);
  assert.equal(createCrashClip(source, url), undefined, 'no captureStream');
  stub(window.HTMLCanvasElement.prototype, 'captureStream', /** @this {HTMLCanvasElement} */ function (fps) {
    assert.ok(draws > 0, 'no blank canvas captured before first debris frame');
    assert.ok(fps <= 30 && this.width <= 864 && this.height <= 1024);
    return { getTracks: () => [{ stop() { stops++; } }] };
  });
  function finish() {
    const clip = createCrashClip(source, url);
    assert.equal(clip.button.hidden, true);
    document.body.append(clip.button);
    clip.frame(false);
    clip.frame(false); // same instant, dropped by the frame cap
    now += 60;
    clip.frame(false);
    now += 60;
    clip.frame(true);
    assert.equal(clip.button.hidden, false);
    return clip;
  }
  const clip = finish();
  assert.equal(draws, 3);
  assert.ok(labels.includes('snowglider.ai'));
  assert.equal(stops, 1);
  assert.equal(shares.length, 0, 'never shares automatically');
  clip.button.click();
  clip.button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(shares.length, 1);
  assert.equal(shares[0].files[0].name, 'snowglider-crash.webm');
  assert.equal(shares[0].files[0].type, 'video/webm');
  assert.ok(shares[0].text.includes(url));
  navigator.share = async () => { throw new DOMException('cancelled', 'AbortError'); };
  clip.button.click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(downloads, [], 'cancelling cannot trigger a download');
  navigator.canShare = () => false;
  // Don't keep the Node test alive for downloadBlob's deferred URL revocation.
  const timeout = globalThis.setTimeout;
  stub(globalThis, 'setTimeout', (cb, ms) => timeout(cb, ms).unref());
  clip.button.click();
  await new Promise(resolve => setImmediate(resolve));
  stub(globalThis, 'setTimeout', timeout);
  assert.deepEqual(downloads, ['snowglider-crash.webm']);
  clip.dispose();
  assert.equal(clip.button.isConnected, false);
  assert.equal(stops, 1);
  const early = createCrashClip(source, url);
  early.frame(false);
  early.dispose();
  early.frame(true);
  assert.equal(current.state, 'inactive');
  assert.equal(early.button.hidden, true);
  const big = createCrashClip(source, url);
  big.frame(false);
  current.ondataavailable({ data: { size: 4 * 1024 * 1024 } });
  assert.equal(current.state, 'inactive');
  assert.equal(big.button.hidden, true);
  const hidden = createCrashClip(source, url);
  hidden.frame(false);
  document.dispatchEvent(new window.Event('visibilitychange'));
  assert.equal(current.state, 'inactive');
  assert.equal(hidden.button.hidden, true);
  const stalled = createCrashClip(source, url);
  duration = 0.033;
  for (const last of [false, false, true]) {
    now += 100;
    stalled.frame(last);
  }
  assert.equal(stalled.button.hidden, true, 'discard a one-frame recording even when multiple draws were submitted');
  duration = 2;
  const tiny = createCrashClip(source, url);
  chunkSize = 1024;
  for (const last of [false, false, true]) {
    now += 100;
    tiny.frame(last);
  }
  assert.equal(tiny.button.hidden, true, 'discard header-only video');
  stub(globalThis, 'MediaRecorder', class extends Recorder { constructor() { super(); throw Error('encoder refused'); } });
  const refused = createCrashClip(source, url);
  refused.frame(false);
  assert.equal(refused.button.hidden, true);
  assert.equal(stops, 7, 'every stream stopped exactly once');
  window.close();
  console.log('Crash clips: bounded capture, explicit tap, cancellation, fallback and teardown passed.');
})().catch(error => { console.error(error); process.exitCode = 1; });
