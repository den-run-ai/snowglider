// @ts-check
// Stacked PRs filter on their BASE branch. Gate/review jobs must run above the
// first PR too, while production push/deploy scope stays main-only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const yaml = require('js-yaml'); // already supplied by the pinned ESLint toolchain
const coverage = require('./coverage/playwright-coverage.js');

for (const filename of ['ci.yml', 'pr-review.yml']) {
  const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/workflows', filename), 'utf8'));
  const branches = workflow.on.pull_request.branches;
  for (const base of ['main', 'claude/feature/pr1', 'codex/three-gates', 'codex/three/controls']) {
    assert.ok(branches.some(pattern => path.matchesGlob(base, pattern)), `${filename} must run for base ${base}`);
  }
  if (workflow.on.push) assert.deepEqual(workflow.on.push.branches, ['main']);
}
console.log('CI and review run for main and both stacked-PR namespaces; production pushes remain main-only.');

// Real frame probes need their own resources, but splitting the job must not
// omit other browser specs, discard capture attachments or disable UI coverage.
const ci = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/workflows/ci.yml'), 'utf8'));
const { ui, renderer, capture, e2e, pwa } = ci.jobs;
const matrix = ui.steps.find(step => step.run?.includes('--grep-invert'));
assert.equal(ui.strategy['fail-fast'], false);
assert.ok(matrix.run.includes('${{ matrix.projects }}'));
assert.equal(matrix.env.E2E_COVERAGE, '${{ matrix.coverage }}');

const projects = require('../playwright.config.ts').default.projects;
const selected = [];
const previousCoverage = process.env.E2E_COVERAGE;
try {
  for (const lane of ui.strategy.matrix.include) {
    process.env.E2E_COVERAGE = lane.coverage;
    for (const match of lane.projects.matchAll(/--project=(?:"([^"]+)"|(\S+))/g)) {
      const name = match[1] ?? match[2];
      const project = projects.find(p => p.name === name);
      assert.ok(project, 'unknown Playwright project ' + name);
      assert.equal(coverage.isEnabled(), project.use.defaultBrowserType === 'chromium', name);
      selected.push(name);
    }
  }
  assert.deepEqual(selected.sort(), projects.map(p => p.name).sort(), 'each project must run exactly once');
  for (const [job, command, artifact] of [
    [capture, 'performance-capture.spec.ts --workers=1', 'playwright-report-performance-capture'],
    [renderer, "perf-budget.spec.ts --project=chromium --workers=1 --grep-invert 'player rendering phases'", 'playwright-report-render-budget'],
    [renderer, "perf-budget.spec.ts --project=chromium --workers=1 --grep 'player rendering phases'", 'playwright-report-render-phases'],
  ]) {
    const probe = job.steps.find(step => step.run?.includes(command));
    assert.ok(probe, command);
    assert.equal(probe['continue-on-error'], undefined);
    process.env.E2E_COVERAGE = probe.env.E2E_COVERAGE ?? '';
    assert.equal(coverage.isEnabled(), false, 'frame probes must be uninstrumented');
    const report = job.steps.find(step => step.with?.name === artifact);
    assert.equal(report.uses, 'actions/upload-artifact@v7');
    assert.equal(report.if, '${{ !cancelled() }}');
    assert.equal(report.with.path.replace(/\/$/, ''), probe.env.PLAYWRIGHT_HTML_OUTPUT_DIR);
  }
} finally {
  if (previousCoverage === undefined) delete process.env.E2E_COVERAGE;
  else process.env.E2E_COVERAGE = previousCoverage;
}

const exclusion = new RegExp(matrix.run.match(/--grep-invert '([^']+)'/)[1]);
const isolatedSpecs = new Set(['perf-budget.spec.ts', 'performance-capture.spec.ts']);
for (const spec of fs.readdirSync(path.join(__dirname, 'e2e')).filter(name => name.endsWith('.spec.ts') && !name.startsWith('pwa-'))) {
  assert.equal(exclusion.test(spec), isolatedSpecs.has(spec), spec + ' must run in exactly its intended browser stage');
}

const locked = require('../package-lock.json').packages['node_modules/@playwright/test'].version;
const review = yaml.load(fs.readFileSync(path.join(__dirname, '../.github/workflows/render-review.yml'), 'utf8'));
for (const job of [ui, renderer, capture, pwa, review.jobs.compare]) {
  assert.equal(job.container.image, 'mcr.microsoft.com/playwright:v' + locked + '-noble',
    'update the browser images with the Playwright lockfile');
}

// The stable aggregate must explicitly propagate failures even though it runs
// after a failed dependency to upload partial data.
assert.deepEqual(e2e.needs, ['ui', 'renderer', 'capture']);
assert.equal(e2e.if, '${{ !cancelled() }}');
const gate = e2e.steps.find(step => step.run?.includes('needs.ui.result'));
for (const job of e2e.needs) {
  assert.ok(gate.run.includes('test "${{ needs.' + job + '.result }}" = success'));
}
for (const lane of ui.strategy.matrix.include.filter(lane => lane.coverage)) {
  assert.ok(e2e.steps.some(step => step.run?.includes('test -s coverage/shards/e2e-lcov-' + lane.group + '/lcov.info')));
}
assert.deepEqual(ci.jobs['deploy-pages'].needs, ['build-pages', 'e2e']);
assert.deepEqual(ci.jobs['build-pages'].needs, ['test', 'pwa', 'deploy-rules']);
assert.deepEqual(ci.jobs['deploy-rules'].needs, ['test', 'pwa']);
for (const key of ['build-pages', 'deploy-pages', 'deploy-rules']) {
  assert.equal(ci.jobs[key].if, "${{ github.ref == 'refs/heads/main' && github.event_name != 'pull_request' }}");
}

// Two Node tests self-skip when dist is absent. Check the build order and
// ensure PWA and Pages consume the same artifact without rebuilding it.
const steps = ci.jobs.test.steps;
const build = steps.findIndex(step => step.run?.includes('npm run build'));
assert.ok(build >= 0 && build < steps.findIndex(step => step.run === 'npm run test:coverage'));
const bundle = steps.find(step => step.with?.path === 'dist/');
assert.equal(bundle.uses, 'actions/upload-artifact@v7');
assert.equal(pwa.needs, 'test');
for (const job of [pwa, ci.jobs['build-pages']]) {
  const download = job.steps.findIndex(step => step.uses === 'actions/download-artifact@v8' &&
    step.with.name === bundle.with.name && step.with.path === 'dist');
  assert.ok(download >= 0 && download < job.steps.findIndex(step => step.run?.includes('verify-pages-dist.sh')));
  assert.ok(!job.steps.some(step => step.run?.includes('npm run build')));
}
assert.ok(pwa.steps.some(step => step.run?.includes('npm run test:pwa:built')));
assert.doesNotMatch(require('../package.json').scripts['test:pwa:built'], /npm run build/);
console.log('All Playwright projects, frame probes, coverage and deployment gates are accounted for.');
