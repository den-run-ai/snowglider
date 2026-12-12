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
const cached = '<script src="src/boot/local-auth.js"></script><script src="src/boot/firebase-bootstrap.js"></script>';

async function checkShell(shell) {
  const version = shell === 'cached' ? 4 : 5;
  const dir = shell === 'index' ? 'scores-v5' : 'src';
  const dom = new JSDOM(shell === 'cached' ? cached : read(shell + '.html'),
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
    assert.equal(context.PHYSICS_VERSION, version);
    assert.equal(difficulty.leaderboardCollectionName('blue'), 'leaderboard_v' + version);
    assert.equal(difficulty.userBestTimeField('blue'), 'bestTimeV' + version);
    win.SnowGliderLocalAuth.installScoresModule();
    const fallback = win.ScoresModule;
    const auth = (await load('auth.js')).default;
    for (const api of [fallback, auth]) {
      win.localStorage.clear();
      const stamp = { physicsVersion: version, seed: context.CANONICAL_WORLD_SEED, nonce: 1, practice: false };
      win.__snowgliderGetRunStamp = () => stamp;
      assert.equal((await api.recordScore(26, 'blue')).status, 'local');
      const key = 'snowgliderBestTime_v' + version;
      assert.equal(win.localStorage.getItem(key), '26');
      stamp.practice = true;
      assert.equal((await api.recordScore(24, 'blue')).status, 'invalid');
      stamp.practice = false;
      stamp.physicsVersion = version === 4 ? 5 : 4;
      assert.equal((await api.recordScore(23, 'blue')).status, 'invalid');
      assert.equal(win.localStorage.getItem(key), '26');
      assert.equal(win.localStorage.getItem('snowgliderBestTime_v' + stamp.physicsVersion), null);
    }
    console.log('PASS', shell, 'score shell v' + version);
  } finally { win.close(); }
}

if (!existsSync(path.join(dist, 'index.html'))) {
  console.log('SKIP cached score shells until npm run build');
} else if (process.argv[2]) {
  checkShell(process.argv[2]).catch(error => { console.error(error); process.exitCode = 1; });
} else {
  const loader = pathToFileURL(path.join(__dirname, 'loaders/register-firebase-mock.mjs')).href;
  for (const name of ['cached', 'index', 'auth']) {
    execFileSync(process.execPath, ['--import', loader, __filename, name], { stdio: 'inherit' });
  }
}
