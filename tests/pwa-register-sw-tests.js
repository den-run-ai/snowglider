// @ts-check
// pwa-register-sw-tests.js — headless coverage for src/pwa/register-sw.ts (issue
// #358, PR 3): the registration gating, the ?sw=reset escape hatch, and the safe
// update flow. Driven with a fake `win` (+ navigator.serviceWorker / global caches
// mocks) so no real SW is needed. Auto-discovered by tests/run-node-suite.js.
'use strict';

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}: ${name}`);
  if (condition) pass++;
  else fail++;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

/**
 * A listenable fake ServiceWorker with a controllable state.
 * @returns {any}
 */
function fakeWorker() {
  const listeners = {};
  return {
    state: 'installing',
    postMessage() { this._posted = true; this._posts = (this._posts || 0) + 1; },
    addEventListener(type, cb) { (listeners[type] ||= []).push(cb); },
    _fire(type) { (listeners[type] || []).forEach((cb) => cb()); },
  };
}

/** @returns {any} */
function makeFakeWin(opts = {}) {
  const {
    protocol = 'https:', hostname = 'snowglider.ai', pathname = '/', search = '',
    hasSW = true, readyState = 'complete', controller = null, registrations = [],
  } = opts;
  const winListeners = {};
  const swListeners = {};
  const reg = { installing: null, waiting: null, _found: [], addEventListener(t, cb) { (reg._found ||= []); if (t === 'updatefound') reg._found.push(cb); } };
  let registered = null;
  const serviceWorker = {
    controller,
    register(url) { registered = url; return Promise.resolve(reg); },
    getRegistrations() { return Promise.resolve(registrations); },
    addEventListener(t, cb) { (swListeners[t] ||= []).push(cb); },
    _fire(t) { (swListeners[t] || []).forEach((cb) => cb()); },
  };
  const win = {
    location: {
      protocol, hostname, pathname, search,
      href: `${protocol}//${hostname}${pathname}${search}`,
      replace() { this._replaced = true; },
      reload() { this._reloaded = true; this._reloads = (this._reloads || 0) + 1; },
    },
    navigator: hasSW ? { serviceWorker } : {},
    document: { readyState },
    addEventListener(t, cb) { (winListeners[t] ||= []).push(cb); },
    _fire(t) { (winListeners[t] || []).forEach((cb) => cb()); },
  };
  return { win, reg, serviceWorker, get registered() { return registered; } };
}

/** Install a global caches mock; returns the deleted-keys log. */
function installCachesMock(keys) {
  const deleted = [];
  globalThis.caches = /** @type {any} */ ({
    keys: () => Promise.resolve(keys.slice()),
    delete: (k) => { deleted.push(k); return Promise.resolve(true); },
  });
  return deleted;
}

async function main() {
  const rs = await import('../src/pwa/register-sw.ts');

  // --- Gating: unsupported / test / auth / reset / secure ---
  check('no register when serviceWorker unsupported', rs.initServiceWorker({}, makeFakeWin({ hasSW: false }).win) === false);
  check('no register under ?test=', rs.initServiceWorker({}, makeFakeWin({ search: '?test=unified' }).win) === false);
  check('no register on auth.html', rs.initServiceWorker({}, makeFakeWin({ pathname: '/auth.html' }).win) === false);
  check('no register under ?no-sw=1', rs.initServiceWorker({}, makeFakeWin({ search: '?no-sw=1' }).win) === false);

  // --- Happy path: registers /sw.js on a complete https document ---
  const h = makeFakeWin({ readyState: 'complete' });
  check('registers on https root (returns true)', rs.initServiceWorker({}, h.win) === true);
  await flush();
  check('called navigator.serviceWorker.register with /sw.js', h.registered === '/sw.js');

  // Registers after `load` when the document is still loading.
  const loading = makeFakeWin({ readyState: 'loading' });
  rs.initServiceWorker({}, loading.win);
  check('does not register before load when document still loading', loading.registered === null);
  loading.win._fire('load');
  await flush();
  check('registers once the load event fires', loading.registered === '/sw.js');

  // --- ?sw=reset: does NOT register; unregisters + clears caches + reloads ---
  const resetReg = { unregister() { this._unregistered = true; return Promise.resolve(true); } };
  const r = makeFakeWin({ search: '?sw=reset', registrations: [resetReg] });
  const deleted = installCachesMock(['snowglider-audio', 'workbox-precache-v2', 'unrelated-cache']);
  check('?sw=reset does not register', rs.initServiceWorker({}, r.win) === false);
  await flush(); await flush();
  check('reset unregistered the existing SW', resetReg._unregistered === true);
  check('reset deleted our caches (snowglider-* + workbox-*)', deleted.includes('snowglider-audio') && deleted.includes('workbox-precache-v2'));
  check('reset left unrelated caches alone', !deleted.includes('unrelated-cache'));
  check('reset reloaded from the network', r.win.location._replaced === true);

  // resetServiceWorker is safe with no serviceWorker + no caches.
  delete globalThis.caches;
  let resetThrew = false;
  try { await rs.resetServiceWorker(makeFakeWin({ hasSW: false }).win); } catch { resetThrew = true; }
  check('resetServiceWorker is safe without SW/caches', resetThrew === false);

  // --- Update flow: an installed worker with an existing controller notifies ---
  /** Finish installing `worker` the way a browser does: it replaces any waiting one. */
  const finishInstall = (reg, worker) => {
    reg.installing = worker;
    reg._found.forEach((cb) => cb()); // updatefound
    if (reg.waiting) reg.waiting.state = 'redundant';
    reg.waiting = worker;
    reg.installing = null;
    worker.state = 'installed';
    worker._fire('statechange');
  };
  const u = makeFakeWin({ controller: {} });
  /** @type {any[]} */
  const applies = [];
  rs.wireUpdateFlow(u.reg, u.win, (apply) => { applies.push(apply); });
  const worker = fakeWorker();
  finishInstall(u.reg, worker);
  check('update flow surfaced an apply() callback', applies.length === 1 && typeof applies[0] === 'function');
  applies[0]();
  check('apply() posted SKIP_WAITING to the waiting worker', worker._posted === true);
  // A second press before the new worker takes over must not queue a second reload.
  applies[0]();
  // controllerchange after activation reloads.
  u.serviceWorker._fire('controllerchange');
  check('controllerchange reloaded the page once, however often Reload was pressed',
    u.win.location._reloads === 1);

  // A later release replaces the waiting worker while the banner is still showing.
  // The banner keeps the first callback, so that callback must reach the new worker.
  const s = makeFakeWin({ controller: {} });
  /** @type {any[]} */
  const kept = [];
  rs.wireUpdateFlow(s.reg, s.win, (apply) => { kept.push(apply); });
  const second = fakeWorker();
  const third = fakeWorker();
  finishInstall(s.reg, second);
  finishInstall(s.reg, third);
  kept[0]();
  check('Reload from the first banner applies the release that superseded it',
    second.state === 'redundant' && second._posted === undefined && third._posts === 1);
  s.serviceWorker._fire('controllerchange');
  check('and reloads once that release takes over', s.win.location._reloads === 1);

  // Another tab applied the update: nothing waits, and this page runs the old bundle.
  const o = makeFakeWin({ controller: {} });
  /** @type {any} */
  let otherTabApply = null;
  rs.wireUpdateFlow(o.reg, o.win, (apply) => { otherTabApply = apply; });
  const applied = fakeWorker();
  finishInstall(o.reg, applied);
  o.reg.waiting = null;
  applied.state = 'activated';
  otherTabApply();
  check('Reload with no waiting worker reloads without messaging the active one',
    o.win.location._reloads === 1 && applied._posted === undefined);

  // An update downloaded on an earlier visit is already waiting at registration.
  const w = makeFakeWin({ controller: {} });
  const already = fakeWorker();
  already.state = 'installed';
  w.reg.waiting = already;
  /** @type {any} */
  let waitingApply = null;
  rs.wireUpdateFlow(w.reg, w.win, (apply) => { waitingApply = apply; });
  check('a worker already waiting at registration surfaces the prompt', typeof waitingApply === 'function');
  waitingApply();
  check('and its Reload messages that worker', already._posts === 1);

  // First install (no existing controller) does NOT notify — not an update.
  const first = makeFakeWin({ controller: null });
  let firstNotified = false;
  rs.wireUpdateFlow(first.reg, first.win, () => { firstNotified = true; });
  finishInstall(first.reg, fakeWorker());
  check('first install does NOT show an update prompt', firstNotified === false);

  console.log(`\nPWA REGISTER-SW TEST TOTAL: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
