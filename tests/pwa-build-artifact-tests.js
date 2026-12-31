// @ts-check
// pwa-build-artifact-tests.js — asserts the BUILT service worker (dist/sw.js) is
// shaped correctly (issue #358, PR 3): it precaches the true app shell and NOTHING
// forbidden (copied src/tests/node_modules, the auth page, the large MP3 / ez-tree
// chunk, source maps). This is the Node twin of the cache-safety check in
// scripts/verify-pages-dist.sh. It runs after `npm run build` (the CI `test` job
// builds before the Node suite); when dist/sw.js is absent (a bare `npm test` with no
// prior build) it self-skips rather than fail. Auto-discovered by run-node-suite.js.
'use strict';

const fs = require('fs');
const path = require('path');
const { gzipSync } = require('node:zlib');
const ts = require('typescript');

let pass = 0;
let fail = 0;
function check(name, condition) {
  console.log(`  ${condition ? 'PASS' : 'FAIL'}: ${name}`);
  if (condition) pass++;
  else fail++;
}

const root = path.resolve(__dirname, '..');
const swPath = path.join(root, 'dist', 'sw.js');

if (!fs.existsSync(swPath)) {
  console.log('  SKIP: dist/sw.js not present (run `npm run build` first) — build-artifact checks skipped.');
  console.log('\nPWA BUILD-ARTIFACT TEST TOTAL: 0 passed, 0 failed (skipped, no build)');
  process.exit(0);
}

const sw = fs.readFileSync(swPath, 'utf8');

// Extract the precache URLs — the `"url":"…"` values are unique to the injected
// manifest (routing code uses url.pathname, so it legitimately contains '/src/' etc.).
const urls = [];
for (const m of sw.matchAll(/"url":"([^"]*)"/g)) {
  urls.push(m[1]);
}
check('precache manifest has entries', urls.length > 0);

// Forbidden: copied source/tests/node_modules, the auth page, media, maps, ez-tree.
const FORBIDDEN = [
  '/src/', 'src/', '/tests/', 'tests/', 'node_modules/', 'auth.html', '.mp3',
  '.mp4', 'demo/', '.map', 'ez-tree', 'scores-v', 'README', 'LICENSE', 'THIRD_PARTY_NOTICES',
];
const offenders = urls.filter((u) => FORBIDDEN.some((f) => u.includes(f)));
check(`precache excludes all forbidden paths (offenders: ${JSON.stringify(offenders)})`, offenders.length === 0);

// The true app shell IS precached.
check('precaches index.html', urls.some((u) => u === 'index.html' || u.endsWith('/index.html')));
check('precaches the manifest', urls.some((u) => u.includes('manifest.webmanifest')));
check('precaches a hashed JS chunk', urls.some((u) => /assets\/.*\.js$/.test(u)));
check('precaches the CSS', urls.some((u) => /assets\/.*\.css$/.test(u)));
check('precaches the icon', urls.some((u) => u.includes('icons/') && u.endsWith('.svg')));

// The large ez-tree chunk is runtime-cached, NOT precached.
check('does NOT precache the ez-tree chunk (runtime-cached)', !urls.some((u) => u.includes('ez-tree')));

const assets = path.join(root, 'dist', 'assets');
// The menu needs only the entry and its static imports. Count unique JS
// bundles loaded by the generated HTML, including Vite's modulepreload links.
const html = fs.readFileSync(path.join(root, 'dist', 'index.html'), 'utf8');
const eager = new Set(Array.from(html.matchAll(/(?:src|href)="\/assets\/([^"/]+\.js)"/g), m => m[1]));
let eagerBytes = 0;
for (const file of eager) eagerBytes += gzipSync(fs.readFileSync(path.join(assets, file))).byteLength;
check(`menu JS fits 40 KiB compressed (${eagerBytes} bytes)`, eager.size > 0 && eagerBytes <= 40 * 1024);

// The menu reads the revision, but the renderer and optional forest own
// Three. The shared module must still be available on an offline reload.
const core = fs.readdirSync(assets).filter(name => /^three-core-.*\.js$/.test(name));
check('one shared Three core, precached and deferred until scene startup',
  core.length === 1 && !eager.has(core[0]) && urls.includes('assets/' + core[0]));

// Cached shells pull their own auth module directly over the network.
// Keep the four Firebase SDK imports external and avoid a local waterfall.
for (const version of [5, 6, 7, 8, 9]) {
  const name = `scores-v${version}/auth.js`;
  const code = fs.readFileSync(path.join(root, 'dist', name), 'utf8');
  const imports = ts.preProcessFile(code, true, true).importedFiles.map(file => file.fileName);
  const services = ['app', 'auth', 'analytics', 'firestore'];
  check(`${name} imports only the four Firebase SDK modules`,
    imports.length === services.length && services.every(service => imports.some(url =>
      url.startsWith('https://www.gstatic.com/firebasejs/') && url.endsWith(`/firebase-${service}.js`))));
  const bytes = gzipSync(code).byteLength;
  check(`${name} fits 16 KiB compressed (${bytes} bytes)`, bytes <= 16 * 1024);
}

// The chunk name is also the worker route. Keep the original needle sprite
// inside that single offline-cacheable response and bound cellular cost.
const forest = fs.readdirSync(assets).filter((name) => /^ez-tree.*\.js$/.test(name));
check('one lazy chunk matches the EZ-Tree runtime route', forest.length === 1);
if (forest.length === 1) {
  const code = fs.readFileSync(path.join(assets, forest[0]), 'utf8');
  const imports = ts.preProcessFile(code, true, true).importedFiles;
  check('the forest depends only on Three so menu edits can reuse the cached forest',
    imports.length === 1 && imports[0].fileName === './' + core[0]);
  const sprite = fs.readFileSync(path.join(root,
    'node_modules/@dgreenheck/ez-tree/src/lib/assets/leaves/pine_color.png'), 'base64');
  check('retains the full pine needle sprite', code.includes('data:image/png;base64,' + sprite));
  const bytes = gzipSync(code).byteLength;
  check(`compressed EZ-Tree chunk fits 350 KiB (${bytes} bytes)`, bytes <= 350 * 1024);
}

// The raw worker TypeScript must not ship in the copied source tree.
check('no raw dist/src/pwa/sw.ts in the artifact', !fs.existsSync(path.join(root, 'dist', 'src', 'pwa', 'sw.ts')));

// The worker references the app-shell fallback + a skip-waiting message hook.
check('worker binds the /index.html app-shell fallback', sw.includes('/index.html'));
check('worker honors a SKIP_WAITING message', sw.includes('SKIP_WAITING'));

console.log(`\nPWA BUILD-ARTIFACT TEST TOTAL: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
