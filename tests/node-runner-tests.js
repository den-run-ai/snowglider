// @ts-check
// Drive a copy of the real runner without recursively discovering this suite.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'snowglider-node-runner-'));
const write = (name, body) => fs.writeFileSync(path.join(root, name), body);

function invoke(workers, ...filters) {
  // The nested driver is its own coordinator, not a worker of the outer run.
  /** @type {NodeJS.ProcessEnv} */
  const env = { ...process.env, NODE_SUITE_WORKERS: workers, NODE_V8_COVERAGE: path.join(root, 'coverage') };
  delete env.NODE_TEST_CONTEXT;
  const result = spawnSync(process.execPath, ['run-node-suite.js', ...filters], {
    cwd: root, env, encoding: 'utf8', timeout: 30000
  });
  assert.ifError(result.error);
  return result;
}

try {
  fs.copyFileSync(path.join(__dirname, 'run-node-suite.js'), path.join(root, 'run-node-suite.js'));
  fs.mkdirSync(path.join(root, 'loaders'));
  fs.mkdirSync(path.join(root, 'verification'));
  write('loaders/register-firebase-mock.mjs', 'globalThis.loaded = true;');
  // Both suites must be in flight to proceed. No timing comparison is needed.
  for (const [name, other] of [['a', 'b'], ['b', 'a']]) {
    write(name === 'a' ? 'a-tests.js' : 'verification/b.js', `
      const fs = require('node:fs');
      if (!globalThis.loaded || !process.env.NODE_V8_COVERAGE) throw Error('missing loader or coverage');
      console.log('${name}-begin');
      fs.writeFileSync('${name}', String(process.pid), { flag: 'wx' });
      const deadline = setTimeout(() => { throw Error('workers did not overlap'); }, 15000);
      const timer = setInterval(() => {
        if (!fs.existsSync('${other}')) return;
        clearInterval(timer);
        clearTimeout(deadline);
        console.log('${name}-end');
      }, 10);
    `);
  }
  write('browser-skip-tests.js', 'throw Error("browser only")');
  write('firestore-rules-tests.js', 'throw Error("emulator only")');
  const parallel = invoke('2');
  assert.equal(parallel.status, 0, parallel.stdout + parallel.stderr);
  assert.notEqual(fs.readFileSync(path.join(root, 'a'), 'utf8'), fs.readFileSync(path.join(root, 'b'), 'utf8'));
  assert.match(parallel.stdout, /b-begin[\s\S]*b-end[\s\S]*a-begin[\s\S]*a-end/, 'grouped verification output first');

  write('later-tests.js', 'console.log("later-ran")');
  for (const failure of ['process.exit(7)', 'throw Error("failure")', 'process.kill(process.pid, "SIGTERM")']) {
    write('bad-tests.js', failure);
    const failed = invoke('2', 'bad-tests', 'later-tests');
    assert.equal(failed.status, 1, failure);
    assert.match(failed.stdout, /later-ran/);
    assert.doesNotMatch(failed.stdout, /[ab]-begin/);
  }
  assert.match(invoke('0').stderr, /NODE_SUITE_WORKERS must be an integer/);
  console.log('Node runner preserves isolated parallel suites, loader, coverage, filters and failures.');
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
