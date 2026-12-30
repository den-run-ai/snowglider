// @ts-check
// Current-version analytics must count current finishes (including Expert), ignore
// historical bests, and preserve the report's private-email exclusion.
const assert = require('node:assert/strict');
const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync,
  statSync, chmodSync, symlinkSync, linkSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

(async () => {
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Analytics unit tests must not access the network'); };
  try {
    const { readTiers, buildInsights, completeDays, fetchAllReportRows, fetchGa4, gameplayHtml,
      detectAnomalies, scanTrackedEvents, auditCoverage, writePrivateReport, readScoreLimits } = await import('../scripts/analytics-report.mjs');
    const D = await import('../src/difficulty.ts');
    const { PHYSICS_VERSION } = await import('../src/run-context.ts');
    const { MIN_VALID_SCORE_TIME, MAX_VALID_SCORE_TIME, MIN_SCORE_TIME_BY_DIFFICULTY } = await import('../src/score-limits.ts');
    const limits = readScoreLimits();
    assert.deepEqual(limits, { min: MIN_VALID_SCORE_TIME, max: MAX_VALID_SCORE_TIME,
      minByTier: MIN_SCORE_TIME_BY_DIFFICULTY });
    const tiers = readTiers();
    assert.deepEqual(tiers, D.DIFFICULTIES.map(({ id, ranked }) => ({
      id, ranked, field: D.userBestTimeField(id), collection: D.leaderboardCollectionName(id),
    })), 'every configured tier must use the current client schema');
    assert(tiers.some(t => t.id === 'expert'), 'Expert must be included');

    const users = [
      { id: 'current', displayName: 'Current', email: 'private-current@example.test',
        bestTime: 18, [`bestTimeV${PHYSICS_VERSION - 1}`]: 19, [D.userBestTimeField('blue')]: 25 },
      { id: 'expert', displayName: 'Expert', email: 'private-expert@example.test',
        [D.userBestTimeField('expert')]: 30 },
      { id: 'historical', displayName: 'Historical', email: 'private-old@example.test',
        bestTime: 19, bestTimeExpert: 20, [`bestTimeV${PHYSICS_VERSION - 1}`]: 21 },
    ];
    const board = [{ id: 'current', user: 'users/current', time: 25, tier: 'blue', achievedAt: '2026-09-08T00:00:00Z' }];
    const insights = buildInsights(users, board, Date.parse('2026-09-08'), tiers,
      limits);
    assert.equal(insights.kpis.completedRun, 2, 'current Blue and Expert finishes count; historical-only does not');
    assert.equal(insights.kpis.medianBestTime, 27.5, 'a faster legacy or prior-version Blue best cannot shadow the current version');
    assert.equal(insights.health.staleBoard, 0, 'current board rows compare against current user fields');
    assert.equal(insights.health.completedNotOnBoard, 1, 'Expert finish requires its own current board record');
    assert.equal(insights.players.find(u => u.id === 'historical').bestTime, null);
    assert(!JSON.stringify(insights).includes('@example.test'), 'private emails stay out of exports');

    const redacted = buildInsights(users, board, Date.parse('2026-09-08'), tiers,
      limits, { redact: true });
    assert(!JSON.stringify(redacted.players).includes('Current'));
    assert(redacted.players.every(u => u.id.startsWith('player_')));
    assert.equal(redacted.leaderboard[0].name, redacted.players[0].id);

    const multiTier = { id: 'multi', [D.userBestTimeField('blue')]: 25,
      [D.userBestTimeField('black')]: 12, [D.userBestTimeField('expert')]: 11,
      [D.userBestTimeField('bunny')]: 12 };
    const partialBoard = [{ id: 'multi', user: 'users/multi', time: 25, tier: 'blue' }];
    const tierInsights = buildInsights([multiTier], partialBoard, 0, tiers, limits);
    assert.equal(tierInsights.plausibility.excludedUserTimes, 1,
      '12 seconds is valid for Black but remains below Bunny and Blue floors');
    assert.equal(tierInsights.players[0].bestTime, 11, 'Expert uses its own floor');
    assert.equal(tierInsights.health.completedNotOnBoard, 1,
      'presence on Blue must not hide a missing Black or Expert board record');
    const completeBoard = [...partialBoard, { id: 'multi', user: 'users/multi', time: 12, tier: 'black' },
      { id: 'multi', user: 'users/multi', time: 11, tier: 'expert' }];
    const completeInsights = buildInsights([multiTier], completeBoard, 0, tiers, limits);
    assert.equal(completeInsights.health.completedNotOnBoard, 0);
    assert.equal(completeInsights.kpis.leaderboardEntries, 3);
    const malformedBoard = buildInsights([multiTier], [
      { id: 'different-user', user: 'users/multi', time: 25, tier: 'blue' },
      { id: 'multi', user: 42, time: 12, tier: 'black' },
    ], 0, tiers, limits);
    assert.equal(malformedBoard.kpis.leaderboardEntries, 0, 'malformed and mismatched owner references never rank');
    assert.equal(malformedBoard.health.orphanBoard, 2);
    assert.equal(malformedBoard.health.completedNotOnBoard, 1);

    // UTC has already rolled into tomorrow while the property is still on today.
    const now = Date.parse('2026-11-08T01:30:00Z');
    const dates = completeDays(now, 'America/Los_Angeles', 90);
    assert.equal(dates.length, 90);
    assert.equal(dates.at(-1), '20261106');
    assert.deepEqual(completeDays(Date.parse('2026-03-10T05:00:00Z'), 'America/Los_Angeles', 3),
      ['20260306', '20260307', '20260308'], 'DST does not duplicate or omit calendar days');
    const quietThenSpike = new Map([['finish', new Map([[dates.at(-1), 30]])]]);
    assert.equal(detectAnomalies(quietThenSpike, dates).length, 1, 'quiet days must remain in baseline');

    const calls = [];
    const all = await fetchAllReportRows(async body => {
      calls.push(body);
      return { rows: body.offset === 0 ? [{ id: 1 }, { id: 2 }] : [{ id: 3 }], rowCount: 3 };
    }, { dimensions: [{ name: 'eventName' }] }, 2);
    assert.equal(all.rows.length, 3);
    assert.deepEqual(calls.map(c => c.offset), [0, 2]);
    await assert.rejects(fetchAllReportRows(async () => ({ rows: [], rowCount: 4 }), {}),
      /before the reported row count/);

    // Stub only the HTTP boundary: no credentials are read and no requests leave tests.
    const requests = [];
    const isMetadata = url => String(url).endsWith('/properties/123/metadata');
    const definitions = (...names) => Response.json({
      dimensions: [{ apiName: 'eventName' }, ...names.map(name => ({ apiName: `customEvent:${name}`, customDefinition: true }))],
      metrics: [{ apiName: 'totalUsers' }],
    });
    globalThis.fetch = async (url, options) => {
      assert(options.signal instanceof AbortSignal, 'requests must have a deadline');
      if (isMetadata(url)) return definitions('is_bot');
      const body = JSON.parse(String(options.body));
      requests.push(body);
      return Response.json({ rows: [], rowCount: 0,
        metadata: { timeZone: 'America/Los_Angeles', subjectToThresholding: true } });
    };
    const queryOptions = { propertyId: '123', getToken: async () => 'synthetic-token', nowMs: now };
    const ga = await fetchGa4({ project_id: 'test-project', client_email: 'test@example.test' },
      { ...queryOptions, traffic: 'human' });
    assert(ga.available);
    assert.equal(ga.anomalies.days.at(-1), '20261106');
    assert(ga.warnings.some(w => w.includes('threshold')));
    assert(requests.every(r => r.dateRanges[0].endDate === 'yesterday'));
    assert(requests.every(r => r.dimensionFilter.filter.stringFilter.value === 'false'));
    assert.deepEqual(ga.definitions.dimensions.present, ['is_bot']);
    assert(ga.definitions.dimensions.missing.includes('reason') && ga.definitions.metrics.missing.includes('fps'));
    assert(ga.warnings.some(w => w.includes('not registered') && w.includes('reason') && w.includes('analytics:definitions')),
      'unreadable parameters must be named in the report');
    assert(ga.gameplay.parameters.length > 0 && ga.gameplay.parameters.every(v => !v.available && /not registered/.test(v.reason)));
    requests.length = 0;
    const production = await fetchGa4({}, { ...queryOptions, hostname: 'SNOWGLIDER.AI' });
    assert(production.available);
    assert.equal(production.hostname, 'snowglider.ai');
    assert(requests.every(r => r.dimensionFilter.filter.fieldName === 'hostName'));
    assert(requests.every(r => r.dimensionFilter.filter.stringFilter.value === 'snowglider.ai'));
    for (const traffic of ['human', 'bot']) {
      requests.length = 0;
      await fetchGa4({}, { ...queryOptions, hostname: 'snowglider.ai', traffic });
      assert(requests.length > 0);
      for (const request of requests) {
        assert.deepEqual(request.dimensionFilter.andGroup.expressions, [
          { filter: { fieldName: 'customEvent:is_bot',
            stringFilter: { matchType: 'EXACT', value: traffic === 'bot' ? 'true' : 'false' } } },
          { filter: { fieldName: 'hostName',
            stringFilter: { matchType: 'EXACT', value: 'snowglider.ai', caseSensitive: false } } },
        ], 'both filters apply to every report, including anomaly pages');
      }
    }
    requests.length = 0;
    const unfiltered = await fetchGa4({}, queryOptions);
    assert.equal(unfiltered.hostname, null);
    assert(requests.every(r => !('dimensionFilter' in r)), 'no implicit hostname or traffic filter');
    assert(unfiltered.warnings.some(w => w.includes('hostname is unfiltered')));
    for (const hostname of ['https://snowglider.ai', 'snowglider.ai/path', 'snowglider.ai:443',
      'snowglider.ai?token=test', '', 'bad..host', '-bad.host', 'bad-.host', 'a'.repeat(64) + '.test']) {
      await assert.rejects(fetchGa4({}, { ...queryOptions, hostname }), /--hostname/);
    }

    {
      const registeredFetch = globalThis.fetch;
      let reports = 0;
      globalThis.fetch = async (url, options) => {
        if (isMetadata(url)) return definitions('difficulty');
        reports++;
        return registeredFetch(url, options);
      };
      for (const traffic of ['human', 'bot']) {
        const blocked = await fetchGa4({}, { ...queryOptions, traffic });
        assert.equal(blocked.available, false);
        assert.match(blocked.reason, /is_bot custom dimension is not registered/);
      }
      assert.equal(reports, 0, 'a filter on an unregistered dimension must not be sent');
      assert((await fetchGa4({}, queryOptions)).available, 'unfiltered reports do not need the dimension');

      // A registered parameter gets its own view, inside the shared filters.
      const views = [];
      let timingViews = false;
      globalThis.fetch = async (url, options) => {
        if (isMetadata(url)) return timingViews ? definitions('is_bot', 'app_build', 'sim_bucket', 'course', 'stage') : definitions('is_bot', 'reason');
        const body = JSON.parse(String(options.body));
        const dimension = body.dimensions?.[0]?.name;
        if (!dimension?.startsWith('customEvent:')) {
          return Response.json(String(url).endsWith(':runFunnelReport') ? { funnelTable: { rows: [] } } : { rows: [], rowCount: 0 });
        }
        views.push(body);
        const value = dimension === 'customEvent:app_build' ? '2026-12-27 06:23 UTC'
          : dimension === 'customEvent:sim_bucket' ? 'under_5' : 'BANG!!! <tree>';
        return Response.json({ rows: [{ dimensionValues: [{ value }], metricValues: [{ value: '4' }, { value: '9' }] }] });
      };
      const viewed = await fetchGa4({}, { ...queryOptions, traffic: 'human', hostname: 'snowglider.ai' });
      assert.equal(views.length, 2);
      assert.equal(views[1].dimensionFilter.andGroup.expressions[2].filter.stringFilter.value, 'scene_rebuild_failed');
      assert.deepEqual(views[0].dimensionFilter.andGroup.expressions.map(e => e.filter.fieldName),
        ['customEvent:is_bot', 'hostName', 'eventName'], 'the event filter narrows the traffic and hostname filters');
      assert.equal(views[0].dimensionFilter.andGroup.expressions[2].filter.stringFilter.value, 'game_over');
      assert.deepEqual(views[0].metrics, [{ name: 'totalUsers' }, { name: 'eventCount' }]);
      const crashView = viewed.gameplay.parameters.find(v => v.title === 'Crashes by reason');
      assert.deepEqual(crashView.rows, [{ value: 'BANG!!! <tree>', users: 4, events: 9 }]);
      const viewHtml = gameplayHtml(viewed.gameplay);
      assert(viewHtml.includes('BANG!!! &lt;tree&gt;') && !viewHtml.includes('<tree>'));
      assert(viewHtml.includes('sim_bucket is not registered as a custom dimension.'));
      views.length = 0;
      await fetchGa4({}, queryOptions);
      assert.deepEqual(views[0].dimensionFilter, { filter: { fieldName: 'eventName',
        stringFilter: { matchType: 'EXACT', value: 'game_over' } } }, 'an unfiltered report keeps only the event filter');
      views.length = 0;
      timingViews = true;
      const timed = await fetchGa4({}, { ...queryOptions, traffic: 'human', hostname: 'snowglider.ai' });
      const timingQueries = views.filter(v => v.dimensionFilter.andGroup.expressions[2].filter.stringFilter.value === 'run_slow');
      assert.deepEqual(timingQueries.map(v => v.dimensions[0].name), ['customEvent:app_build', 'customEvent:sim_bucket']);
      for (const request of timingQueries) {
        assert.deepEqual(request.dimensionFilter.andGroup.expressions.map(e => e.filter.fieldName),
          ['customEvent:is_bot', 'hostName', 'eventName']);
      }
      const timedHtml = gameplayHtml(timed.gameplay);
      const eventsBy = dimension => views.filter(v => v.dimensions[0].name === dimension)
        .map(v => v.dimensionFilter.andGroup.expressions[2].filter.stringFilter.value);
      assert.deepEqual(eventsBy('customEvent:course'), ['game_start', 'complete_run', 'game_over',
        'course_switch_requested', 'course_switch_first_frame']);
      assert.deepEqual(eventsBy('customEvent:stage'), ['startup_failed']);
      assert(timedHtml.includes('Starts by app build') && timedHtml.includes('Runs over the timing limit by app build'));
      assert(timedHtml.includes('Runs over the timing limit by run time') && timedHtml.includes('under_5'));
      globalThis.fetch = registeredFetch;
    }

    await assert.rejects(fetchGa4({}, { ...queryOptions, traffic: 'invalid' }), /--traffic/);
    await assert.rejects(fetchGa4({}, { ...queryOptions, propertyId: '../invalid' }), /numeric/);
    globalThis.fetch = async () => Response.json({ error: { message: 'API disabled' } }, { status: 403 });
    const unavailable = await fetchGa4({}, queryOptions);
    assert.equal(unavailable.available, false);
    assert.match(unavailable.reason, /API disabled/);
    globalThis.fetch = async () => Response.json({ rows: [], rowCount: 0 });
    const noZone = await fetchGa4({}, queryOptions);
    assert(noZone.available);
    assert.equal(noZone.anomalies.available, false, 'unverifiable date window is not a clean bill of health');
    assert.match(noZone.anomalies.reason, /timezone/);

    // Retention/truncation warnings survive empty results from every report.
    const syntheticOptions = { ...queryOptions, nowMs: Date.parse('2025-01-07T12:00:00Z') };
    let reportIndex = 0;
    globalThis.fetch = async url => {
      if (isMetadata(url)) return definitions();
      const report = { rows: [], rowCount: 0, metadata: {
        timeZone: 'UTC', dataTruncationReasons: [{
          dataTruncationType: 'DATA_TRUNCATION_TYPE_PROPERTY', dataTruncationDate: '2025-01-01',
          dataTruncationMessage: `Synthetic report ${++reportIndex} retention limit.`,
        }],
      } };
      return Response.json(String(url).endsWith(':runFunnelReport') ? { funnelTable: report } : report);
    };
    const emptyTruncated = await fetchGa4({}, syntheticOptions);
    assert(emptyTruncated.available);
    assert.equal(reportIndex, 45);
    // Distinct reasons are bounded at 20 across the whole export.
    for (let index = 1; index <= 20; index++) {
      assert(emptyTruncated.warnings.some(w => w.includes('DATA_TRUNCATION_TYPE_PROPERTY') &&
        w.includes('before 2025-01-01') && w.includes(`Synthetic report ${index} retention limit.`)),
      'each empty report must retain its truncation reason');
    }
    assert(emptyTruncated.warnings.some(w => w.includes('additional reasons omitted')),
      'reasons past the bound must be acknowledged');

    const pageOffsets = [];
    globalThis.fetch = async (_url, options) => {
      const body = JSON.parse(String(options.body));
      if (body.dimensions?.length !== 2 || body.dimensions[0].name !== 'date') return Response.json({ rows: [], rowCount: 0,
        metadata: { timeZone: 'UTC', dataTruncationReasons: [] } });
      pageOffsets.push(body.offset);
      return Response.json({ rowCount: 2, rows: [{
        dimensionValues: [{ value: `2025010${body.offset + 1}` }, { value: 'synthetic_event' }],
        metricValues: [{ value: '1' }],
      }], metadata: { dataTruncationReasons: [{
        dataTruncationType: 'DATA_TRUNCATION_TYPE_DATE_RANGE',
        dataTruncationDateRanges: [{ startDate: '2025-01-01', endDate: '2025-01-02' }],
        dataTruncationMessage: `Synthetic page ${body.offset}.`,
      }] } });
    };
    const pagedTruncated = await fetchGa4({}, syntheticOptions);
    assert(pagedTruncated.available && pagedTruncated.anomalies.available);
    assert.deepEqual(pageOffsets, [0, 1]);
    for (const offset of pageOffsets) {
      assert(pagedTruncated.warnings.some(w => w.includes(`Synthetic page ${offset}.`) &&
        w.includes('2025-01-01 → 2025-01-02')), 'earlier and later page metadata must survive');
    }

    // The ordered union comes from GA4. An individual can both crash and win.
    const funnelRequests = [];
    const milestones = ['game_start', 'run_first_checkpoint', 'replay_requested', 'run_touch', 'run_touch_steer',
      'scene_rebuild_failed', 'course_switch_requested', 'course_switch_first_frame',
      'result_hidden', 'run_slow_opening', 'run_slow_spike', 'run_slow_cumulative', 'finish_timing_blocked', 'run_slow'];
    globalThis.fetch = async (url, options) => {
      if (isMetadata(url)) return definitions();
      const body = JSON.parse(String(options.body));
      if (body.dateRanges[0].startDate !== '7daysAgo') return Response.json({ metadata: { timeZone: 'UTC' } });
      if (!body.funnel) {
        assert.deepEqual(body.metrics, [{ name: 'totalUsers' }]);
        const group = body.dimensions[0].name === 'deviceCategory' ? 'desktop' : 'Direct';
        return Response.json({ rows: [...milestones, 'other'].map(name => ({
          dimensionValues: [{ value: group }, { value: name }], metricValues: [{ value: '8' }],
        })) });
      }
      funnelRequests.push({ url: String(url), body });
      const step = body.funnel.steps[1];
      if (body.funnelBreakdown.breakdownDimension.name !== 'deviceCategory') {
        return Response.json({ error: { message: 'unsupported <channel>' } }, { status: 400 });
      }
      return Response.json({ funnelTable: {
        metricHeaders: [{ name: 'activeUsers' }, { name: 'funnelStepCompletionRate' },
          { name: 'funnelStepAbandonments' }, { name: 'activeUsers' }],
        rows: [`1. ${body.funnel.steps[0].name}`, `2. ${step.name}`].map(name => ({
          dimensionValues: [{ value: name }, { value: 'desktop' }],
          metricValues: [{ value: '7' }, { value: '0.1' },
            { value: step.name === 'result' ? '3' : step.name === 'handoff' ? '1' : step.name === 'slow' ? '5' : '7' }],
        })), metadata: { samplingMetadatas: [{}] },
      } });
    };
    const weekly = await fetchGa4({}, queryOptions);
    assert(weekly.available && weekly.warnings.some(w => w.includes('sampled')));
    assert.equal(funnelRequests.length, 35);
    assert.deepEqual([...new Set(funnelRequests.map(r => r.body.funnelBreakdown.breakdownDimension.name))],
      ['deviceCategory', 'firstUserDefaultChannelGroup', 'browser', 'operatingSystem', 'newVsReturning']);
    assert(funnelRequests.every(({ url, body }) => url.endsWith('/v1alpha/properties/123:runFunnelReport') &&
      body.funnel.isOpenFunnel === false && body.funnel.steps[0].filterExpression.funnelEventFilter.eventName ===
        (body.funnel.steps[1].name === 'handoff' ? 'replay_requested' :
          body.funnel.steps[1].name === 'switch_frame' ? 'course_switch_requested' : 'game_start')));
    const steps = funnelRequests.slice(0, 7).map(r => r.body.funnel.steps[1]);
    assert.equal(steps[6].filterExpression.funnelEventFilter.eventName, 'course_switch_first_frame');
    assert.equal(steps[6].withinDurationFromPriorStep, '120s');
    assert.deepEqual(steps[0].filterExpression.orGroup.expressions.map(e => e.funnelEventFilter.eventName),
      ['complete_run', 'game_over']);
    assert.equal(steps[1].withinDurationFromPriorStep, '20s');
    assert.equal(steps[2].withinDurationFromPriorStep, '600s');
    assert.equal(steps[2].filterExpression.funnelEventFilter.eventName, 'game_start');
    assert.equal(steps[3].filterExpression.funnelEventFilter.eventName, 'run_first_checkpoint');
    assert.equal(steps[4].filterExpression.funnelEventFilter.eventName, 'replay_first_frame');
    assert.equal(steps[4].withinDurationFromPriorStep, '120s');
    assert.equal(steps[5].filterExpression.funnelEventFilter.eventName, 'run_slow');
    assert.equal(steps[5].withinDurationFromPriorStep, undefined);
    const { device, firstChannel, browser, operatingSystem, newVsReturning } = weekly.gameplay;
    for (const added of [browser, operatingSystem, newVsReturning]) {
      assert.equal(added.outcomes.available, false);
      assert.equal(added.events.rows.length, milestones.length);
    }
    assert.deepEqual(device.outcomes.rows, [{ group: 'desktop', starters: 7, reached: 4, missing: 3 }]);
    assert.equal(device.replay.rows[0].reached, 0);
    assert.equal(device.handoff.rows[0].reached, 6);
    assert.deepEqual(device.slow.rows, [{ group: 'desktop', starters: 7, reached: 2, missing: 5 }],
      'use the ordered funnel instead of dividing independent event totals');
    assert.equal(firstChannel.outcomes.available, false);
    assert.equal(firstChannel.slow.available, false);
    assert.deepEqual(firstChannel.events.rows.map(r => r.event), milestones);
    assert.deepEqual(firstChannel.events.rows[1], { group: 'Direct', event: 'run_first_checkpoint', users: 8 });
    const table = gameplayHtml(weekly.gameplay);
    assert(table.includes('3 / 7') && table.includes('0 / 7') && table.includes('unsupported &lt;channel&gt;'));
    for (const title of ['By browser', 'By operating system', 'By new or returning']) assert(table.includes(title));
    assert(table.includes('First checkpoint') && table.includes('Replay frame within 2m / requesters') && table.includes('6 / 7'));
    assert(table.includes('Course switch frame within 2m / requesters'));
    assert(table.includes('Exceeded the timing limit after starting') && table.includes('2 / 7'));
    for (const event of milestones) assert(table.includes(`<td>${event}</td>`));
    const old = { ...device, checkpoint: undefined, handoff: undefined, slow: undefined };
    const oldTable = gameplayHtml({ device: old, firstChannel: old });
    assert(oldTable.includes('By device') && !oldTable.includes('Replay frame within 2m / requesters')
      && !oldTable.includes('Exceeded the timing limit after starting'),
      'a saved report without the newer groups and funnels still renders');

    for (const malformed of [null, {}, 'unexpected', [null, 7, {}, ['unexpected']]]) {
      globalThis.fetch = async () => Response.json({ rows: [], rowCount: 0, metadata: {
        timeZone: 'UTC', dataTruncationReasons: malformed,
      } });
      const malformedReport = await fetchGa4({}, syntheticOptions);
      assert(malformedReport.available);
      assert.equal(malformedReport.warnings.filter(w => w.includes('reason details unavailable')).length, 1,
        'repeated malformed reasons across reports must deduplicate');
    }
    let boundedBatch = 0;
    globalThis.fetch = async () => Response.json({ rows: [], rowCount: 0, metadata: {
      timeZone: 'UTC', dataTruncationReasons: Array.from({ length: 30 }, (_, index) => ({
        dataTruncationType: `SYNTHETIC_${boundedBatch++}_${index}`, dataTruncationMessage: 'x'.repeat(2000),
      })),
    } });
    const boundedReport = await fetchGa4({}, syntheticOptions);
    const boundedWarnings = boundedReport.warnings.filter(w => w.startsWith('GA4 data truncation:'));
    assert.equal(boundedWarnings.length, 21, 'bound distinct reasons across all reports');
    assert(boundedWarnings.every(w => w.length < 400), 'server-provided messages must be bounded');
    assert(boundedWarnings.some(w => w.includes('additional reasons omitted')));

    const tracked = scanTrackedEvents(join(__dirname, '..'));
    for (const event of ['game_start', 'game_reset', 'complete_run', 'game_over', 'new_high_score', 'login', 'client_error', 'unhandled_rejection']) {
      assert(tracked.some(e => e.event === event), `${event} must be discovered through its wrapper`);
    }
    assert(!auditCoverage(tracked).gaps.some(g => g.key === 'error-tracking'),
      'wired error capture must not be falsely reported as missing');
    assert(!auditCoverage(tracked).gaps.some(g => g.key === 'bot-filtering'),
      'literal event scanning cannot prove that traffic tags are absent');

    // A future bump and ranked flip must change the read plan automatically.
    // Malformed configuration must fail visibly, never fall back to old boards.
    const temp = mkdtempSync(join(tmpdir(), 'snowglider-analytics-schema-'));
    try {
      mkdirSync(join(temp, 'src'));
      writeFileSync(join(temp, 'src', 'wrappers.ts'), `
        logEvent(analytics, 'direct_event', {});
        logAnalyticsEvent('login', {});
        logScoreEvent('new_high_score', 30);
        logPageStep('menu_ready', {});
        markRunStep(state, 'run_first_checkpoint', {});
        this.captureError('client_error', error, 'test');
        this.captureError('unhandled_rejection', reason, 'test');
        this.emit('session_health', {});
      `);
      assert.deepEqual(scanTrackedEvents(temp).map(e => e.event), [
        'client_error', 'direct_event', 'login', 'menu_ready', 'new_high_score',
        'run_first_checkpoint', 'session_health', 'unhandled_rejection',
      ]);

      const reportPath = join(temp, 'report.json');
      writePrivateReport(reportPath, '{"synthetic":true}');
      assert.equal(readFileSync(reportPath, 'utf8'), '{"synthetic":true}');
      if (process.platform !== 'win32') {
        assert.equal(statSync(reportPath).mode & 0o777, 0o600, 'new exports are private');
        chmodSync(reportPath, 0o644);
        writePrivateReport(reportPath, '{}');
        assert.equal(statSync(reportPath).mode & 0o777, 0o600, 'existing exports are made private');
        assert.equal(readFileSync(reportPath, 'utf8'), '{}', 'shorter reports truncate previous content');
        const outside = join(temp, 'unrelated.json');
        writeFileSync(outside, 'untouched', { mode: 0o644 });
        const beforeMode = statSync(outside).mode;
        symlinkSync(outside, join(temp, 'symlink.json'));
        assert.throws(() => writePrivateReport(join(temp, 'symlink.json'), 'changed'));
        linkSync(outside, join(temp, 'hardlink.json'));
        assert.throws(() => writePrivateReport(join(temp, 'hardlink.json'), 'changed'), /hard-link/);
        assert.equal(readFileSync(outside, 'utf8'), 'untouched');
        assert.equal(statSync(outside).mode, beforeMode, 'unrelated permissions stay unchanged');
      }
      const source = readFileSync(join(__dirname, '..', 'src', 'difficulty.ts'), 'utf8');
      writeFileSync(join(temp, 'src', 'difficulty.ts'), source.replace('ranked: true', 'ranked: false'));
      writeFileSync(join(temp, 'src', 'run-context.ts'), `export const PHYSICS_VERSION = ${PHYSICS_VERSION + 1};`);
      const next = readTiers(temp);
      assert(next.every(t => t.field.endsWith(`V${PHYSICS_VERSION + 1}`)
        && t.collection.startsWith(`leaderboard_v${PHYSICS_VERSION + 1}`)));
      assert.equal(next.find(t => t.id === 'bunny').ranked, false);
      writeFileSync(join(temp, 'src', 'run-context.ts'), 'export const PHYSICS_VERSION = NaN;');
      assert.throws(() => readTiers(temp), /Could not read the current physics version/);
    } finally {
      rmSync(temp, { recursive: true, force: true });
    }
    console.log('ANALYTICS REPORT TESTS: schema, privacy, complete-day windows, pagination, traffic filters and failure paths passed');
  } finally {
    globalThis.fetch = savedFetch;
  }
})().catch(error => { console.error(error); process.exit(1); });
