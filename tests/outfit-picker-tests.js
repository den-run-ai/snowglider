// @ts-check
// The outfit picker on the start screen and the "New" notice on the result
// (src/ui/outfit-picker.ts): groups, keyboard, locked pieces and which runs count.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const HTML = `<!doctype html><body><div id="gameAnnouncements" role="status"></div>
    <span id="outfitSummary"></span><div id="outfitPicker"></div><div id="result"></div></body>`;
  const KEY = 'snowgliderWardrobe';
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNavigator = (value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
  const player = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', webdriver: false };
  const tick = () => new Promise(resolve => setTimeout(resolve, 5));

  try {
    // Automation first, while this file's one store still has empty page memory.
    let env = setupDom({ html: HTML });
    setNavigator({ ...player, webdriver: true });
    env.localStorage.setItem(KEY, JSON.stringify({ v: 1, owned: ['hat:bobble'], worn: { hat: 'bobble' } }));
    const ui = await import('../src/ui/outfit-picker.ts');
    const store = await import('../src/wardrobe-store.ts');
    const { setWorldContext, CANONICAL_WORLD_SEED } = await import('../src/run-context.ts');
    const { configureDailySession, clearDailySession } = await import('../src/daily-session.ts');
    const { buildDailyChallengeUrl, createDailyChallenge, utcDayString } = await import('../src/daily-challenge.ts');
    const el = (id) => /** @type {HTMLElement} */ (document.getElementById(id));
    const option = (slot, item) => /** @type {HTMLButtonElement} */ (
      document.querySelector(`#outfitPicker [data-slot="${slot}"][data-item="${item}"]`));
    const press = (button, key) => button.dispatchEvent(new env.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    const bunnyFinish = { finished: true, validFinish: true, tier: 'bunny' };

    let picker = ui.buildOutfitPicker(el('outfitPicker'), el('outfitSummary'));
    assert.equal(el('outfitSummary').textContent, '0 of 4 earned', 'automation owns nothing');
    assert.equal(option('hat', 'classic').getAttribute('aria-checked'), 'true');
    assert.equal(option('hat', 'bobble').getAttribute('aria-disabled'), 'true');
    option('hat', 'bobble').click();
    assert.equal(option('hat', 'bobble').getAttribute('aria-checked'), 'false');
    store.beginRunTally();
    assert.equal(ui.buildOutfitNotice(bunnyFinish), null, 'automation earns nothing and sees no notice');
    picker.dispose();
    env.teardown();

    // A player's fresh device: four labelled radio groups, starting pieces chosen.
    env = setupDom({ html: HTML });
    setNavigator(player);
    picker = ui.buildOutfitPicker(el('outfitPicker'), el('outfitSummary'));
    const groups = [...document.querySelectorAll('#outfitPicker [role="radiogroup"]')];
    assert.deepEqual(groups.map(group => el(group.getAttribute('aria-labelledby') ?? '').textContent),
      ['Hat', 'Hat band', 'Eyewear', 'Scarf']);
    for (const group of groups) {
      const radios = [...group.querySelectorAll('[role="radio"]')];
      assert.equal(radios.length, 2);
      assert.equal(radios.filter(radio => radio.getAttribute('aria-checked') === 'true').length, 1);
      assert.deepEqual(radios.map(radio => /** @type {HTMLElement} */ (radio).tabIndex), [0, -1], 'one tab stop per group');
      for (const radio of radios) assert.equal(/** @type {HTMLButtonElement} */ (radio).type, 'button');
    }
    assert.equal(el('outfitSummary').textContent, '0 of 4 earned');
    // A locked piece says so, and how to earn it, to sight and to a screen reader.
    const bobble = option('hat', 'bobble');
    assert.equal(bobble.getAttribute('aria-disabled'), 'true');
    assert.equal(bobble.getAttribute('aria-label'), 'Bobble hat. Locked. Finish a Bunny run.');
    assert.equal(bobble.querySelector('.outfit-earn')?.textContent, 'Finish a Bunny run');
    assert.ok(bobble.classList.contains('locked'));
    assert.equal(option('hat', 'classic').getAttribute('aria-label'), 'Top hat');
    assert.equal(option('hat', 'classic').hasAttribute('aria-disabled'), false);
    assert.equal(/** @type {HTMLElement} */ (option('hat', 'classic').querySelector('.outfit-earn')).hidden, true);
    assert.equal(bobble.querySelector('.outfit-swatch')?.getAttribute('aria-hidden'), 'true');
    // Clicking it changes nothing and explains why.
    bobble.click();
    assert.equal(bobble.getAttribute('aria-checked'), 'false');
    assert.equal(env.localStorage.getItem(KEY), null);
    assert.match(el('gameAnnouncements').textContent ?? '', /Bobble hat is locked\. Finish a Bunny run\./);
    // Arrow keys move within a group. Focus reaches a locked piece, the choice does not.
    option('eyewear', 'none').focus();
    press(option('eyewear', 'none'), 'ArrowRight');
    assert.equal(document.activeElement, option('eyewear', 'goggles'), 'focus moves to the locked piece');
    assert.equal(option('eyewear', 'none').getAttribute('aria-checked'), 'true', 'the choice stays');
    press(option('eyewear', 'goggles'), 'ArrowLeft');
    assert.equal(document.activeElement, option('eyewear', 'none'));
    // The scarf shows how far the streak has come.
    assert.equal(option('scarf', 'striped').querySelector('.outfit-name')?.textContent, 'Alpine blue scarf');
    const today = Math.floor(Date.now() / 86_400_000);
    assert.equal(option('scarf', 'striped').querySelector('.outfit-earn')?.textContent,
      'Finish the Daily Mountain seven days in a row');
    env.localStorage.setItem('snowgliderDailyStreak', JSON.stringify({ day: today, days: 3 }));
    picker.refresh();
    assert.equal(option('scarf', 'striped').querySelector('.outfit-earn')?.textContent,
      'Finish the Daily Mountain seven days in a row. Day 3 of 7');
    // The streak is read without changing it. A broken or unreadable one is zero.
    const { currentDailyStreak } = await import('../src/daily-streak.ts');
    const streaks = /** @type {[string, number][]} */ ([
      [JSON.stringify({ day: today, days: 5 }), 5], [JSON.stringify({ day: today - 1, days: 5 }), 5],
      [JSON.stringify({ day: today - 2, days: 5 }), 0], [JSON.stringify({ day: today, days: 0 }), 0],
      ['{', 0], ['null', 0], ['[]', 0],
    ]);
    for (const [raw, days] of streaks) {
      env.localStorage.setItem('snowgliderDailyStreak', raw);
      assert.equal(currentDailyStreak(today), days, raw);
      assert.equal(env.localStorage.getItem('snowgliderDailyStreak'), raw, 'reading leaves the record alone');
    }
    env.localStorage.removeItem('snowgliderDailyStreak');
    assert.equal(currentDailyStreak(today), 0);

    // A practice seed earns nothing: its obstacles can be chosen.
    store.beginRunTally();
    setWorldContext(1234, true);
    assert.equal(ui.buildOutfitNotice(bunnyFinish), null, 'a ?seed= practice finish does not count');
    assert.equal(env.localStorage.getItem(KEY), null);
    setWorldContext(CANONICAL_WORLD_SEED, false);
    // Neither does a finish in a time the level does not accept, or a crash.
    assert.equal(ui.buildOutfitNotice({ ...bunnyFinish, validFinish: false }), null);
    assert.equal(ui.buildOutfitNotice({ ...bunnyFinish, finished: false }), null);

    // A real Bunny finish: one line, one button, and the picker unlocks.
    const notice = /** @type {HTMLElement} */ (ui.buildOutfitNotice(bunnyFinish));
    el('result').appendChild(notice);
    assert.equal(notice.id, 'outfitNotice');
    assert.equal(notice.querySelector('p')?.textContent, 'New: Bobble hat');
    const wear = /** @type {HTMLButtonElement} */ (notice.querySelector('button'));
    assert.equal(wear.type, 'button');
    assert.equal(wear.textContent, 'Wear it');
    assert.equal(wear.getAttribute('aria-pressed'), 'false');
    assert.equal(document.getElementById(wear.getAttribute('aria-describedby') ?? '')?.textContent, 'New: Bobble hat',
      'the button is described by the piece it puts on');
    assert.equal(wear.hasAttribute('aria-label'), false, 'its name is its visible label');
    assert.equal(store.wornOutfit().hat, 'classic', 'earning does not change what he wears');
    el('gameAnnouncements').textContent = 'You reached the end of the slope! 41.30s';
    await tick();
    assert.equal(el('gameAnnouncements').textContent, 'You reached the end of the slope! 41.30s New outfit piece: Bobble hat.',
      'the result announcement gains the piece');
    assert.equal(el('outfitSummary').textContent, '1 of 4 earned', 'the open picker follows');
    assert.equal(bobble.hasAttribute('aria-disabled'), false);
    assert.equal(bobble.getAttribute('aria-label'), 'Bobble hat');
    // Wear it, then change your mind.
    wear.click();
    assert.equal(wear.getAttribute('aria-pressed'), 'true');
    assert.equal(wear.textContent, 'Wearing it');
    assert.equal(store.wornOutfit().hat, 'bobble');
    assert.equal(bobble.getAttribute('aria-checked'), 'true');
    assert.deepEqual([option('hat', 'classic').tabIndex, bobble.tabIndex], [-1, 0], 'the tab stop follows the choice');
    assert.match(el('gameAnnouncements').textContent ?? '', /Bobble hat on for the next run\./);
    wear.click();
    assert.equal(wear.getAttribute('aria-pressed'), 'false');
    assert.equal(store.wornOutfit().hat, 'classic');
    // The same result shown again reports the same piece. The next run has none.
    assert.equal(ui.buildOutfitNotice(bunnyFinish)?.querySelector('p')?.textContent, 'New: Bobble hat');
    store.beginRunTally();
    assert.equal(ui.buildOutfitNotice(bunnyFinish), null);

    // Mouse and keyboard both choose an owned piece.
    bobble.click();
    assert.equal(store.wornOutfit().hat, 'bobble');
    press(bobble, 'ArrowDown');
    assert.equal(document.activeElement, option('hat', 'classic'));
    assert.equal(store.wornOutfit().hat, 'classic', 'arrowing onto an owned piece chooses it');
    press(option('hat', 'classic'), 'ArrowUp');
    assert.equal(store.wornOutfit().hat, 'bobble');
    assert.equal(JSON.parse(env.localStorage.getItem(KEY) ?? '{}').worn.hat, 'bobble');

    // The Daily Mountain is a practice-stamped world, and it counts. A run that
    // earns two pieces offers both with one button.
    const now = new Date();
    const playDaily = (daysAgo, tier) => {
      const challenge = createDailyChallenge(utcDayString(now.getTime() - daysAgo * 86_400_000), tier);
      const url = buildDailyChallengeUrl(challenge, 'https://snowglider.ai/');
      assert.equal(configureDailySession(new URL(url).search, now).kind, 'daily');
      setWorldContext(challenge.seed, true);
    };
    playDaily(0, 'blue');
    env.localStorage.setItem('snowgliderDailyStreak', JSON.stringify({ day: today, days: 7 }));
    store.beginRunTally();
    store.noteAvalancheReleased();
    const two = /** @type {HTMLElement} */ (ui.buildOutfitNotice({ finished: true, validFinish: true, tier: 'blue' }));
    assert.equal(two.querySelector('p')?.textContent, 'New: Gold band, Alpine blue scarf');
    const both = /** @type {HTMLButtonElement} */ (two.querySelector('button'));
    assert.equal(both.textContent, 'Wear them');
    both.click();
    assert.deepEqual(store.wornOutfit(), { hat: 'bobble', band: 'gold', eyewear: 'none', scarf: 'striped' });
    assert.equal(both.textContent, 'Wearing them');

    // An older Daily Mountain date is a world the player picked, like a practice
    // seed, so it earns nothing. Yesterday's counts: a run can cross midnight UTC.
    const expertCrash = { finished: false, validFinish: false, tier: 'expert' };
    store.beginRunTally();
    for (let landing = 0; landing < 3; landing++) store.noteGradedLanding('clean');
    playDaily(2, 'expert');
    assert.equal(ui.buildOutfitNotice(expertCrash), null, 'a Daily Mountain from two days ago does not count');
    assert.equal(store.readWardrobe().owned.includes('eyewear:goggles'), false);
    playDaily(1, 'expert');
    assert.equal(ui.buildOutfitNotice(expertCrash)?.querySelector('p')?.textContent, 'New: Goggles');
    clearDailySession();
    setWorldContext(CANONICAL_WORLD_SEED, false);
    picker.dispose();
    env.teardown();
  } finally {
    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  }

  // The page puts the picker after the play controls and the help row, behind a
  // native disclosure, with full-size targets.
  const root = join(__dirname, '..');
  const page = readFileSync(join(root, 'index.html'), 'utf8');
  assert.match(page, /<details id="outfitDetails" class="menu-details">\s*<summary class="menu-disclosure">Outfit /);
  assert.ok(page.indexOf('id="outfitDetails"') > page.indexOf('id="startSecondaryActions"'), 'after the help row');
  assert.ok(page.indexOf('id="outfitDetails"') > page.indexOf('id="startGameButton"'), 'after Start');
  assert.ok(page.indexOf('id="outfitDetails"') < page.indexOf('id="leaderboardsDetails"'));
  const styles = readFileSync(join(root, 'styles', 'menu.css'), 'utf8');
  assert.match(styles, /\.outfit-option \{[^}]*min-height: 44px;/);
  assert.match(readFileSync(join(root, 'styles', 'main.css'), 'utf8'), /#wearOutfitPiece \{[^}]*min-height: 44px;/s);

  console.log('PASS: outfit picker groups, keyboard, locked pieces, the result notice and which runs count');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
