// run-node-suite.js — auto-discovering runner for the headless Node test suite.
//
// Replaces the hand-maintained 40+-command `&&` chain that `npm test` used to be.
// That chain was brittle: every new suite had to be wired into it by hand (and the
// individual `test:*` script), and it was easy to forget one. This runner instead
// DISCOVERS the suites on disk, so dropping a new `tests/<name>-tests.js` (or a new
// `tests/verification/*.js` harness) file into the tree is enough to get it run by
// `npm test` — no package.json edit required.
//
// Node's built-in test runner starts a fresh process per file, groups the output
// by suite and preserves the inherited c8 coverage directory. One worker by
// default. CI can run up to four without splitting coverage across runners.
//
// Loader dispatch: every suite is launched with the superset
// `tests/loaders/register-firebase-mock.mjs` import hook. That hook layers the
// Firebase-CDN mock ON TOP OF the `.js`->`.ts` resolve fallback, and BOTH hooks are
// conditional no-ops unless their trigger fires (a `firebasejs` CDN specifier, or a
// `.js` specifier that only resolves as `.ts`). So a single loader covers the three
// old modes — plain `node`, `--import register-ts-resolve`, and
// `--import register-firebase-mock` — with zero per-file configuration. See the
// loader headers in tests/loaders/ for why each hook is inert when not needed.
//
// Usage:
//   node tests/run-node-suite.js            # run every discovered suite
//   NODE_SUITE_WORKERS=4 npm test           # run up to four suites at once
//   node tests/run-node-suite.js --list     # print the discovered suites and exit
//   node tests/run-node-suite.js terrain    # run only suites whose path matches a filter
//   node tests/run-node-suite.js share auth  # multiple filters = OR (any match runs)

'use strict';

const fs = require('fs');
const path = require('path');
const { run } = require('node:test');
const { spec } = require('node:test/reporters');
const { pathToFileURL } = require('url');

const TESTS_DIR = __dirname;
const VERIFICATION_DIR = path.join(TESTS_DIR, 'verification');
const LOADER = pathToFileURL(
  path.join(TESTS_DIR, 'loaders', 'register-firebase-mock.mjs')
).href;

// Browser-context suites: they import DOM/WebGL-only modules and are driven by the
// in-page `?test=` runner (tests/puppeteer-runner.js / unified-test-runner.js), not
// Node. They cannot run headless, so discovery skips them here. New browser suites
// belong in that runner, not this one.
//
// Anything following the `browser-*-tests.js` naming convention is skipped BY
// PATTERN, so a browser suite added later is left out automatically — otherwise the
// runner would try to execute a DOM/WebGL suite under Node and break `npm test`. The
// explicit set below is only for the three browser suites that predate that
// convention and don't carry the `browser-` prefix.
const BROWSER_ONLY = new Set([
  'audio-tests.js',
  'camera-tests.js',
  'controls-tests.js'
]);

function isBrowserOnly(name) {
  return name.startsWith('browser-') || BROWSER_ONLY.has(name);
}

// Suites that need external services the base `npm test` environment does not
// provide. Firestore rules need a Java-backed emulator, so they run in their own
// `npm run test:firebase` job.
const REQUIRES_EXTERNAL = new Set([
  'firestore-rules-tests.js'
]);

// tests/verification/ entries that are fixtures/support, not runnable suites.
const NOT_A_SUITE = new Set([
  'snowman_baseline.js', // frozen physics baseline loaded BY the invariant harness
  'results.txt'
]);

function listFiles(dir, predicate) {
  return fs
    .readdirSync(dir)
    .filter(predicate)
    .sort()
    .map((name) => path.join(dir, name));
}

// Discover the two on-disk suite families. Everything is keyed off naming/location
// conventions so a new file is picked up automatically.
function discoverSuites() {
  const unit = listFiles(
    TESTS_DIR,
    (name) =>
      name.endsWith('-tests.js') &&
      !isBrowserOnly(name) &&
      !REQUIRES_EXTERNAL.has(name)
  );

  const verification = listFiles(
    VERIFICATION_DIR,
    (name) => name.endsWith('.js') && !NOT_A_SUITE.has(name)
  );

  return [
    ...unit.map((file) => ({ file, group: 'unit' })),
    ...verification.map((file) => ({ file, group: 'verification' }))
  ];
}

// Dispatch the two slowest simulations first, then the other verification
// harnesses. Otherwise the long-running physics tests leave most workers idle
// at the end of the run. This is only a scheduling hint, never a selection rule.
function priority({ file, group }) {
  const name = path.basename(file);
  if (name === 'forward_stress_harness.js' || name === 'run-seed-world-tests.js') return 0;
  return group === 'verification' ? 1 : 2;
}

function main() {
  const args = process.argv.slice(2);
  const listOnly = args.includes('--list');
  const filters = args.filter((a) => !a.startsWith('--'));

  let suites = discoverSuites();
  if (filters.length) {
    suites = suites.filter((s) =>
      filters.some((f) => s.file.includes(f))
    );
  }

  if (!suites.length) {
    console.error(
      filters.length
        ? `No suites matched: ${filters.join(', ')}`
        : 'No suites discovered.'
    );
    process.exit(1);
  }

  if (listOnly) {
    for (const { file, group } of suites) {
      console.log(`${group.padEnd(12)} ${path.relative(TESTS_DIR, file)}`);
    }
    console.log(`\n${suites.length} suites discovered.`);
    return;
  }

  const concurrency = Number(process.env.NODE_SUITE_WORKERS ?? '1');
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) {
    throw new Error('NODE_SUITE_WORKERS must be an integer from 1 to 4');
  }
  if (concurrency > 1) suites.sort((a, b) => priority(a) - priority(b));
  console.log(`Running ${suites.length} Node suites (concurrency ${concurrency})\n`);

  const results = run({
    files: suites.map(({ file }) => file),
    concurrency,
    isolation: 'process',
    execArgv: ['--import', LOADER]
  });
  // The programmatic runner reports failures via events. Require a successful
  // aggregate summary so missing results cannot accidentally pass CI.
  process.exitCode = 1;
  results.on('test:fail', ({ name, details: { error } }) => {
    // The spec reporter prints only "test failed" for an abrupt exit.
    if ('signal' in error && error.signal) console.error(`${name} killed by ${error.signal}`);
    else if ('exitCode' in error && error.exitCode) console.error(`${name} exit ${error.exitCode}`);
  });
  results.on('test:summary', ({ file, success, counts }) => {
    if (!file && success && counts.topLevel >= suites.length) process.exitCode = 0;
  });
  results.pipe(new spec()).pipe(process.stdout);
}

main();
