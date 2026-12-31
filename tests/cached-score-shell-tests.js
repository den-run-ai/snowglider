// @ts-check
// A waiting PWA can serve yesterday's HTML against today's network-only scripts.
// Give each document its own ESM cache, as a browser navigation would.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { existsSync, readFileSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { JSDOM } = require('jsdom');

const dist = path.resolve(__dirname, '../dist');
const read = file => readFileSync(path.join(dist, file), 'utf8');
const cached = dir => `<script src="${dir}/boot/local-auth.js"></script><script src="${dir}/boot/firebase-bootstrap.js"></script>`;

async function checkShell(shell) {
  const version = shell.startsWith('cached-v') ? Number(shell.slice('cached-v'.length)) : 9;
  const dir = version === 4 || shell === 'auth' ? 'src' : `scores-v${version}`;
  const dom = new JSDOM(shell.startsWith('cached-') ? cached(dir) : read(shell + '.html'),
    { url: 'https://snowglider.ai/', runScripts: 'outside-only' });
  const win = dom.window;
  const doc = win.document;
  Object.assign(globalThis, { window: win, document: doc, localStorage: win.localStorage });
  const load = name => import(pathToFileURL(path.join(dist, dir, name)).href);
  try {
    if (shell !== 'auth') {
      for (const name of ['local-auth.js', 'firebase-bootstrap.js']) {
        const src = doc.querySelector('script[src$="/boot/' + name + '"]')?.getAttribute('src');
        assert.equal(src, dir + '/boot/' + name);
        win.eval(read(src));
      }
    } else {
      // Standalone auth loads the module directly, with no legacy boot tag.
      win.eval(read('src/boot/local-auth.js'));
    }
    assert.equal(doc.querySelector('script[type="module"][src$="/auth.js"]')?.getAttribute('src'), dir + '/auth.js');
    const context = await load('run-context.js');
    const difficulty = await load('difficulty.js');
    const store = await load('offline/offline-store.js');
    assert.equal(context.PHYSICS_VERSION, version);
    assert.equal(store.PENDING_SYNC_KEY, version < 6 ? 'snowgliderPendingSync' : 'snowgliderPendingSync_v' + version);
    assert.equal(difficulty.leaderboardCollectionName('blue'), 'leaderboard_v' + version);
    assert.equal(difficulty.userBestTimeField('blue'), 'bestTimeV' + version);
    win.SnowGliderLocalAuth.installScoresModule();
    const fallback = win.ScoresModule;
    const auth = (await load('auth.js')).default;
    assert.equal(win.AuthModule, auth);
    assert.notEqual(win.ScoresModule, fallback);
    async function checkRecord(api) {
      win.localStorage.clear();
      const stamp = { physicsVersion: version, seed: context.CANONICAL_WORLD_SEED, nonce: 1, practice: false };
      win.__snowgliderGetRunStamp = () => stamp;
      assert.equal((await api.recordScore(26, 'blue')).status, 'local');
      const key = 'snowgliderBestTime_v' + version;
      assert.equal(win.localStorage.getItem(key), '26');
      stamp.practice = true;
      assert.equal((await api.recordScore(24, 'blue')).status, 'invalid');
      stamp.practice = false;
      for (const other of [4, 5, 6, 7, 8, 9]) {
        if (other === version) continue;
        stamp.physicsVersion = other;
        assert.equal((await api.recordScore(23, 'blue')).status, 'invalid');
        assert.equal(win.localStorage.getItem(key), '26');
        assert.equal(win.localStorage.getItem('snowgliderBestTime_v' + other), null);
      }
    }
    for (const api of [fallback, auth, win.ScoresModule]) await checkRecord(api);
    // A cached copy of the previous unbundled auth.js can still request
    // scores.js. Import it last so it cannot mask a missing bundle export.
    if (dir !== 'src') await checkRecord((await load('scores.js')).default);
    console.log('PASS', shell, 'score shell v' + version);
  } finally { win.close(); }
}

if (!existsSync(path.join(dist, 'index.html'))) {
  console.log('SKIP cached score shells until npm run build');
} else if (process.argv[2]) {
  checkShell(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const loader = pathToFileURL(path.join(__dirname, 'loaders/register-firebase-mock.mjs')).href;
  for (const name of ['cached-v4', 'cached-v5', 'cached-v6', 'cached-v7', 'cached-v8', 'index', 'auth']) {
    execFileSync(process.execPath, ['--import', loader, __filename, name], { stdio: 'inherit' });
  }
}
