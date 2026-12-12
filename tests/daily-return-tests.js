// @ts-check
const assert = require('node:assert/strict');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const { buildDailyChallengeUrl, createDailyChallenge, utcDayString } = await import('../src/daily-challenge.ts');
  const { configureDailySession, clearDailySession } = await import('../src/daily-session.ts');
  const { recordDailyBest } = await import('../src/daily-records.ts');
  const { getRunStamp } = await import('../src/run-context.ts');
  const { createDailyReturn } = await import('../src/ui/daily-return.ts');
  const env = setupDom({ url: 'https://snowglider.ai/play/?seed=123&play=blue#sample' });
  const realNow = Date.now;
  let now = Date.parse('2028-02-28T23:59:58.120Z');
  Date.now = () => now;
  /** @type {() => void} */
  let tick;
  /** @type {Window} */
  const timerHost = window;
  timerHost.setInterval = (fn, delay) => {
    assert.equal(delay, 1000);
    assert.equal(tick, undefined);
    tick = /** @type {() => void} */ (fn);
    return 7;
  };
  timerHost.clearInterval = id => {
    assert.equal(id, 7);
    tick = undefined;
  };
  const store = env.localStorage;
  const key = 'snowgliderDailyStreak';

  /** @param {import('../src/difficulty.ts').Difficulty} tier */
  function daily(tier = 'bunny', date = utcDayString(now)) {
    const challenge = createDailyChallenge(date, tier);
    const url = new URL(buildDailyChallengeUrl(challenge, window.location.href, 26000));
    configureDailySession(url.search, new Date(now));
    return challenge;
  }
  function finish(challenge, compromised = false) {
    return recordDailyBest(challenge, getRunStamp(), challenge.difficulty, 25, compromised);
  }

  try {
    const launches = [];
    const card = createDailyReturn('blue', null, (url, tier) => launches.push({ url, tier }));
    document.body.append(card.element);
    const link = document.querySelector('#playDailyMountain');
    assert.ok(link instanceof window.HTMLAnchorElement && !link.hidden);
    assert.match(card.element.textContent, /Finish today to start a streak/);
    assert.match(card.element.querySelector('[role=timer]').textContent, /00:00:02/);
    now += 1000;
    tick();
    assert.match(card.element.textContent, /00:00:01/);
    card.setTier('expert');
    assert.match(link.textContent, /Expert/);
    assert.equal(link.href, buildDailyChallengeUrl(createDailyChallenge('2028-02-28', 'expert'), window.location.href));

    // Native modified / middle clicks must not also start the run in this tab.
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { button: 1 }]) {
      link.addEventListener('click', e => {
        assert.equal(e.defaultPrevented, false);
        e.preventDefault(); // suppress jsdom navigation
      }, { once: true });
      link.dispatchEvent(new window.MouseEvent('click', { cancelable: true, ...options }));
    }
    assert.deepEqual(launches, []);

    // A suspended tab can receive a click before its next timer tick.
    now = Date.parse('2028-02-29T00:00:00Z');
    link.click();
    assert.deepEqual(launches, [{
      tier: 'expert', url: buildDailyChallengeUrl(createDailyChallenge('2028-02-29', 'expert'), window.location.href),
    }]);
    assert.equal(store.getItem(key), null);
    card.dispose();
    assert.equal(tick, undefined);
    assert.equal(card.element.isConnected, false);

    const bunny = daily();
    for (const result of [null, finish(bunny, true)]) {
      const miss = createDailyReturn('bunny', result);
      assert.equal(store.getItem(key), null, 'no streak from a target, crash or ineligible result');
      assert.equal(miss.element.querySelector('a').hidden, true, 'Replay already points to today');
      miss.dispose();
    }
    const first = createDailyReturn('bunny', finish(bunny));
    assert.match(first.element.textContent, /1-day streak · Come back tomorrow/);
    first.dispose();
    const black = daily('black');
    const again = createDailyReturn('black', finish(black));
    assert.match(again.element.textContent, /1-day streak/, 'a second tier cannot double-count the date');
    const saved = store.getItem(key);

    now = Date.parse('2028-03-01T00:02:03Z');
    tick();
    assert.match(again.element.textContent, /1-day streak · Finish today/);
    assert.match(again.element.textContent, /23:57:57/);
    assert.equal(again.element.querySelector('a').hidden, false);
    assert.equal(again.element.querySelector('a').href, buildDailyChallengeUrl(createDailyChallenge('2028-03-01', 'black'), window.location.href));
    again.dispose();

    const old = createDailyReturn('black', finish(black));
    assert.equal(store.getItem(key), saved, 'playing a previous invitation must not extend a streak');
    old.dispose();
    const dayTwo = daily();
    finish(dayTwo); // an existing PB must not prevent credit for an eligible tie
    const tie = createDailyReturn('bunny', finish(dayTwo));
    assert.match(tie.element.textContent, /2-day streak/);
    tie.dispose();

    now = Date.parse('2028-03-03T04:30:00Z');
    const gap = createDailyReturn('bunny', null);
    assert.match(gap.element.textContent, /start a streak/);
    gap.dispose();
    const restart = createDailyReturn('bunny', finish(daily()));
    assert.match(restart.element.textContent, /1-day streak/);
    restart.dispose();

    for (const corrupt of ['invalid', JSON.stringify({ day: Math.floor(now / 86400000), days: -2 })]) {
      store.setItem(key, corrupt);
      const repaired = createDailyReturn('bunny', finish(daily()));
      assert.match(repaired.element.textContent, /1-day streak/);
      repaired.dispose();
    }
    const valid = store.getItem(key);
    const result = finish(daily());
    const get = store.getItem;
    store.getItem = () => { throw new Error('denied'); };
    const denied = createDailyReturn('bunny', result);
    assert.match(denied.element.textContent, /Streak unavailable/);
    assert.equal(get(key), valid, 'an unread streak is preserved');
    denied.dispose();
    store.getItem = get;
    now += 86400000;
    store.setItem = () => { throw new Error('quota'); };
    const full = createDailyReturn('bunny', finish(daily()));
    assert.match(full.element.textContent, /Streak unavailable/);
    assert.match(full.element.textContent, /19:30:00/);
    full.dispose();
    assert.equal(tick, undefined);
  } finally {
    Date.now = realNow;
    clearDailySession();
    env.teardown();
  }
  console.log('PASS: daily return link, countdown, UTC rollover, streak eligibility and storage failures');
})().catch(error => { console.error(error); process.exitCode = 1; });
