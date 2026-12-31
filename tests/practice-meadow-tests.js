// @ts-check
const assert = require('node:assert/strict');

async function main() {
  const session = await import('../src/daily-session.ts');
  const terrain = await import('../src/mountains/terrain.ts');
  const context = await import('../src/run-context.ts');
  const { runTelemetryContext } = await import('../src/run-telemetry.ts');
  const { runTierDescent } = await import('./helpers/tier-descent.mjs');
  const { meadowLine, meadowHeight } = await import('../src/practice-meadow.ts');
  const { createDailyChallenge, buildDailyChallengeUrl } = await import('../src/daily-challenge.ts');
  const now = new Date('2026-12-28T10:00:00Z');
  const challenge = createDailyChallenge('2026-12-28', 'expert');
  session.configureDailySession(new URL(buildDailyChallengeUrl(challenge)).search, now);
  const canonicalHeight = terrain.getTerrainHeight(10, -48);
  assert.equal(session.getDailyChallenge()?.seed, challenge.seed);
  session.configurePracticeMeadow();
  assert.equal(session.getDailyChallenge(), null);
  assert.equal(session.getSessionDescent(), null);
  assert.equal(context.getRunStamp().practice, true);
  assert.equal(session.sharePracticeSeed(context.getRunStamp()), undefined);
  assert.equal(runTelemetryContext('bunny').course, 'meadow');
  assert.equal(runTelemetryContext('bunny').run_mode, 'practice');
  for (const z of [-15, -60, -105, -150, -195]) assert.ok(Math.abs(meadowLine(z)) < 1e-12);
  for (let z = -15; z >= -195; z -= 2.7) {
    for (const x of [-39.5, -10, meadowLine(z), 10, 39.5]) {
      const gradient = terrain.getTerrainGradient(x, z);
      assert.ok(Math.abs(gradient.x) < 1e-10 && Math.abs(gradient.z - 0.22) < 1e-10);
      assert.ok(Math.abs(terrain.getTerrainHeight(x, z) - meadowHeight(z)) < 1e-10);
    }
  }
  Object.assign(globalThis, { window: { location: { search: "" } } });
  for (const direction of [-1, 0, 1]) {
    const run = runTierDescent(3, 'bunny', {
      steer: () => ({ left: direction < 0, right: direction > 0, up: true, down: false, jump: true }),
    });
    assert.ok(run.finished && !run.buried && run.launches === 0, JSON.stringify(run));
    assert.ok(run.maxOffLine <= 40.001);
    if (direction === 0) assert.ok(run.maxOffLine < 1e-8, 'a straight tuck never wanders');
    else assert.ok(run.maxOffLine > 30, 'a sustained traverse reaches the soft shoulder');
  }
  let stopped = false;
  const braking = runTierDescent(3, 'bunny', {
    steer: ({ pos, velocity }) => {
      if (Math.hypot(velocity.x, velocity.z) < 0.01) stopped = true;
      const down = pos.z < -36 && !stopped;
      return { left: false, right: false, up: !down, down, jump: false };
    },
  });
  assert.ok(stopped && braking.finished, 'a full wedge stops the skis, then tuck restarts');
  session.clearDailySession();
  assert.equal(terrain.isPracticeMeadow(), false);
  assert.equal(terrain.getTerrainHeight(10, -48), canonicalHeight);
  session.configureDailySession('');
  assert.equal(context.getRunStamp().practice, false);
  assert.equal(runTelemetryContext('bunny').course, 'classic');
  console.log('Practice meadow passed for isolated session, terrain, guide, held turns and return.');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
