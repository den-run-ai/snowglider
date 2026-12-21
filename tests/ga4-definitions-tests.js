// @ts-check
// The GA4 custom-definition list and its registration tool. Only the HTTP boundary
// is stubbed: no credentials are read and no requests leave the tests.
const assert = require('node:assert/strict');
const { readFileSync, readdirSync } = require('node:fs');
const { join } = require('node:path');

(async () => {
  const { CUSTOM_DIMENSIONS, CUSTOM_METRICS, registeredFromMetadata, planDefinitions,
    listRegistered, registerMissing } = await import('../scripts/ga4-definitions.mjs');

  // GA4 rejects names and labels outside these documented shapes.
  const all = [...CUSTOM_DIMENSIONS, ...CUSTOM_METRICS];
  assert.equal(new Set(all.map(d => d.parameterName)).size, all.length, 'a parameter is registered once');
  assert.equal(new Set(all.map(d => d.displayName)).size, all.length, 'display names must be distinct');
  for (const item of all) {
    assert.match(item.parameterName, /^[a-z][a-zA-Z0-9_]{0,39}$/, item.parameterName);
    assert.match(item.displayName, /^[A-Za-z][A-Za-z0-9 _]{0,81}$/, item.displayName);
    assert(item.description.length > 0 && item.description.length <= 150, item.parameterName);
  }
  for (const metric of CUSTOM_METRICS) {
    assert(['STANDARD', 'SECONDS', 'MILLISECONDS'].includes(metric.measurementUnit), metric.parameterName);
  }
  // GA4 already reports `method` (share and login) through a built-in dimension.
  assert(!all.some(d => d.parameterName === 'method'));
  assert(CUSTOM_DIMENSIONS.length <= 50 && CUSTOM_METRICS.length <= 50, 'standard property limits');

  // A listed parameter that no client code sends would waste a registration slot.
  const sources = [];
  (function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (/\.(ts|js)$/.test(entry.name)) sources.push(readFileSync(path, 'utf8'));
    }
  })(join(__dirname, '..', 'src'));
  const client = sources.join('\n');
  for (const item of all) {
    assert(new RegExp(`\\b${item.parameterName}\\b`).test(client), `${item.parameterName} is not sent by the client`);
  }

  // The Data API lists a registered parameter as customEvent:<name>.
  const registered = registeredFromMetadata({
    dimensions: [{ apiName: 'eventName' }, { apiName: 'customEvent:is_bot' }, { apiName: 'customUser:plan' }, null],
    metrics: [{ apiName: 'totalUsers' }, { apiName: 'customEvent:fps' }],
  });
  assert.deepEqual(registered, { dimensions: ['is_bot'], metrics: ['fps'] });
  assert.deepEqual(registeredFromMetadata(null), { dimensions: [], metrics: [] });
  const plan = planDefinitions(registered);
  assert.deepEqual(plan.dimensions.present, ['is_bot']);
  assert.equal(plan.dimensions.missing.length, CUSTOM_DIMENSIONS.length - 1);
  assert.deepEqual(plan.metrics.missing.map(m => m.parameterName), ['time']);
  const empty = planDefinitions(undefined);
  assert.equal(empty.dimensions.missing.length, CUSTOM_DIMENSIONS.length);

  // Listing follows pages and counts event scope only.
  const listed = [];
  const listing = async (url, options) => {
    listed.push(String(url));
    assert.equal(options.headers.Authorization, 'Bearer synthetic-token');
    assert(options.signal instanceof AbortSignal, 'requests must have a deadline');
    if (String(url).includes('/customMetrics')) return Response.json({});
    if (!String(url).includes('pageToken=')) {
      return Response.json({ nextPageToken: 'next page', customDimensions: [
        { parameterName: 'is_bot', scope: 'EVENT' }, { parameterName: 'difficulty', scope: 'USER' }] });
    }
    return Response.json({ customDimensions: [{ parameterName: 'reason', scope: 'EVENT' }] });
  };
  assert.deepEqual(await listRegistered('123', 'synthetic-token', listing), { dimensions: ['is_bot', 'reason'], metrics: [] });
  assert.deepEqual(listed, [
    'https://analyticsadmin.googleapis.com/v1beta/properties/123/customDimensions?pageSize=200',
    'https://analyticsadmin.googleapis.com/v1beta/properties/123/customDimensions?pageSize=200&pageToken=next%20page',
    'https://analyticsadmin.googleapis.com/v1beta/properties/123/customMetrics?pageSize=200',
  ]);

  // Access failures name the missing step. Server text is bounded.
  const disabled = async () => Response.json({ error: { message: 'x', details: [
    { reason: 'SERVICE_DISABLED', metadata: { consumer: 'projects/42' } }] } }, { status: 403 });
  await assert.rejects(listRegistered('123', 't', disabled), /Admin API is not enabled on projects\/42/);
  await assert.rejects(listRegistered('123', 't', async () => Response.json({}, { status: 403 })), /Viewer role/);
  await assert.rejects(listRegistered('123', 't', async () => new Response('gateway', { status: 502 })), /HTTP 502/);
  const long = await listRegistered('123', 't', async () => Response.json({ error: { message: 'y'.repeat(5000) } }, { status: 400 }))
    .catch(error => error.message);
  assert(long.length < 400);

  // Registration sends each missing definition once, with event scope.
  const posts = [];
  const creating = async (url, options) => {
    posts.push({ url: String(url), method: options.method, body: JSON.parse(options.body) });
    return Response.json({});
  };
  const created = await registerMissing('123', 'synthetic-token', plan, creating);
  assert.deepEqual(created, [...plan.dimensions.missing, ...plan.metrics.missing].map(d => d.parameterName));
  assert(posts.every(p => p.method === 'POST' && p.body.scope === 'EVENT'));
  assert(!posts.some(p => p.body.parameterName === 'is_bot' || p.body.parameterName === 'fps'), 'registered names are left alone');
  const metricPost = posts.find(p => p.body.parameterName === 'time');
  assert(metricPost.url.endsWith('/properties/123/customMetrics') && metricPost.body.measurementUnit === 'SECONDS');
  const dimensionPost = posts.find(p => p.body.parameterName === 'reason');
  assert(dimensionPost.url.endsWith('/properties/123/customDimensions') && !('measurementUnit' in dimensionPost.body));
  assert.deepEqual(Object.keys(dimensionPost.body).sort(), ['description', 'displayName', 'parameterName', 'scope']);

  // A failure stops the run and reports what was already registered.
  let attempts = 0;
  const failing = async () => (++attempts < 3 ? Response.json({}) : Response.json({}, { status: 403 }));
  const failure = await registerMissing('123', 't', plan, failing).catch(error => error);
  assert.match(failure.message, /Editor role/);
  assert.equal(failure.created.length, 2);
  assert.equal(attempts, 3, 'nothing is sent after a failure');

  console.log('GA4 DEFINITIONS TESTS: list shape, client coverage, planning, paging, access failures and registration passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
