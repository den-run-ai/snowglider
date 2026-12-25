// @ts-check
// What a device keeps of the wardrobe (src/wardrobe-store.ts): one localStorage
// key, page memory when storage is blocked, and nothing at all under automation.
const assert = require('node:assert/strict');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const { DEFAULT_OUTFIT } = await import('../src/wardrobe.ts');
  const KEY = 'snowgliderWardrobe';
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNavigator = (value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
  const player = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', webdriver: false };
  let instance = 0;
  // Each page load starts with empty page memory.
  const load = () => import(`../src/wardrobe-store.ts?page=${++instance}`);
  const bunnyFinish = { counts: true, finished: true, difficulty: 'bunny', dailyStreakDays: 0 };
  const read = (env) => JSON.parse(env.localStorage.getItem(KEY));

  try {
    // A player's fresh device: the starting outfit, nothing stored until earned.
    let env = setupDom();
    setNavigator(player);
    let store = await load();
    assert.equal(store.WARDROBE_KEY, KEY);
    assert.equal(store.wardrobeEnabled(), true);
    assert.deepEqual(store.readWardrobe(), { owned: [], worn: DEFAULT_OUTFIT });
    assert.deepEqual(store.wornOutfit(), DEFAULT_OUTFIT);
    assert.equal(store.chooseItem('hat', 'bobble'), false, 'an unearned piece cannot be chosen');
    assert.equal(env.localStorage.getItem(KEY), null, 'reading and refused choices store nothing');

    // A Bunny finish earns the bobble hat once and stores it. It is not put on.
    let changes = 0;
    const stop = store.onWardrobeChange(() => { changes++; });
    store.beginRunTally();
    assert.deepEqual(store.settleRun(bunnyFinish), ['hat:bobble']);
    assert.deepEqual(read(env), { v: 1, owned: ['hat:bobble'], worn: DEFAULT_OUTFIT });
    assert.equal(changes, 1);
    assert.deepEqual(store.settleRun(bunnyFinish), ['hat:bobble'], 'a result shown twice reports the same piece');
    assert.equal(changes, 1, 'and stores it once');
    store.beginRunTally();
    assert.deepEqual(store.settleRun(bunnyFinish), [], 'the next Bunny finish has nothing new');

    // Choosing it stores the choice and tells listeners.
    assert.equal(store.chooseItem('hat', 'bobble'), true);
    assert.equal(store.chooseItem('hat', 'bobble'), false, 'choosing what he wears changes nothing');
    assert.equal(changes, 2);
    assert.equal(store.wornOutfit().hat, 'bobble');
    assert.equal(read(env).worn.hat, 'bobble');
    stop();
    assert.equal(store.chooseItem('hat', 'classic'), true);
    assert.equal(changes, 2, 'an unsubscribed listener is left alone');
    store.chooseItem('hat', 'bobble');
    const outfit = store.wornOutfit();
    outfit.hat = 'classic';
    assert.equal(store.wornOutfit().hat, 'bobble', 'callers get a copy');

    // The loop's two events: graded landings and the avalanche's release.
    store.beginRunTally();
    for (const quality of ['clean', 'ok', 'clean', 'clean']) store.noteGradedLanding(quality);
    const expertCrash = { counts: true, finished: false, difficulty: 'expert', dailyStreakDays: 0 };
    assert.deepEqual(store.settleRun(expertCrash), [], 'two in a row is not three');
    // The step that ends a run shows its result before the loop reports that
    // step's landing, so the landing arrives after the run was settled.
    store.noteGradedLanding('clean');
    assert.deepEqual(read(env).owned, ['hat:bobble', 'eyewear:goggles'], 'a landing on the run\'s last step is stored');
    assert.deepEqual(store.settleRun(expertCrash), ['eyewear:goggles'], 'three clean in a row, even in a crashed run');
    store.beginRunTally();
    const blueFinish = { counts: true, finished: true, difficulty: 'blue', dailyStreakDays: 0 };
    assert.deepEqual(store.settleRun(blueFinish), [], 'no avalanche this run');
    store.noteAvalancheReleased();
    assert.deepEqual(store.settleRun(blueFinish), ['band:gold']);
    store.beginRunTally();
    assert.deepEqual(store.settleRun({ ...blueFinish, dailyStreakDays: 7, counts: false }), [], 'a practice run earns nothing');
    assert.deepEqual(store.settleRun({ ...blueFinish, dailyStreakDays: 7 }), ['scarf:striped']);
    assert.deepEqual(read(env).owned, ['hat:bobble', 'eyewear:goggles', 'band:gold', 'scarf:striped']);

    // A later visit reads the same device.
    store = await load();
    assert.equal(store.wornOutfit().hat, 'bobble');
    assert.equal(store.readWardrobe().owned.length, 4);
    // Another tab earned or chose something since: storage is read fresh.
    env.localStorage.setItem(KEY, JSON.stringify({ v: 1, owned: ['hat:bobble', 'scarf:striped'],
      worn: { ...DEFAULT_OUTFIT, scarf: 'striped' } }));
    assert.deepEqual(store.wornOutfit(), { ...DEFAULT_OUTFIT, scarf: 'striped' });
    assert.equal(store.readWardrobe().owned.length, 4, 'pieces this page knows about are kept');
    env.teardown();

    // Corrupt or foreign values fall back to the starting outfit, then heal. A
    // piece this build does not have may be a newer build's: it is never owned
    // here, and a write hands it back.
    const later = '{"owned":["hat:crown"],"worn":{"hat":"bobble","scarf":"plaid"}}';
    for (const corrupt of ['{{{', '[]', later]) {
      env = setupDom();
      setNavigator(player);
      env.localStorage.setItem(KEY, corrupt);
      store = await load();
      assert.deepEqual(store.readWardrobe(), { owned: [], worn: DEFAULT_OUTFIT }, corrupt);
      assert.deepEqual(store.wornOutfit(), DEFAULT_OUTFIT);
      store.beginRunTally();
      assert.deepEqual(store.settleRun(bunnyFinish), ['hat:bobble']);
      assert.deepEqual(read(env), { v: 1, owned: corrupt === later ? ['hat:bobble', 'hat:crown'] : ['hat:bobble'],
        worn: DEFAULT_OUTFIT });
      assert.deepEqual(store.readWardrobe().owned, ['hat:bobble'], 'only pieces this build has are owned');
      env.teardown();
    }

    // Blocked storage: nothing throws, and this visit still remembers.
    env = setupDom();
    setNavigator(player);
    const blocked = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() {} };
    /** @type {any} */ (globalThis).localStorage = blocked;
    store = await load();
    assert.deepEqual(store.wornOutfit(), DEFAULT_OUTFIT);
    store.beginRunTally();
    assert.deepEqual(store.settleRun(bunnyFinish), ['hat:bobble']);
    assert.equal(store.chooseItem('hat', 'bobble'), true);
    assert.equal(store.wornOutfit().hat, 'bobble', 'page memory holds the choice');
    env.teardown();

    // A write that fails while reads still work keeps the newer choice of this page.
    env = setupDom();
    setNavigator(player);
    env.localStorage.setItem(KEY, JSON.stringify({ v: 1, owned: ['hat:bobble'], worn: DEFAULT_OUTFIT }));
    let room = false;
    const full = {
      getItem: env.localStorage.getItem,
      setItem(key, value) { if (!room) throw new Error('quota'); env.localStorage.setItem(key, value); },
      removeItem() {},
    };
    /** @type {any} */ (globalThis).localStorage = full;
    store = await load();
    assert.equal(store.chooseItem('hat', 'bobble'), true);
    assert.equal(store.wornOutfit().hat, 'bobble');
    assert.equal(read(env).worn.hat, 'classic', 'storage kept the old value');
    // Once there is room again, the next read stores what the page was holding.
    room = true;
    assert.equal(store.wornOutfit().hat, 'bobble');
    assert.equal(read(env).worn.hat, 'bobble', 'the failed write is tried again');
    env.teardown();

    // Automation wears the starting outfit, earns nothing and stores nothing.
    const everything = JSON.stringify({ v: 1, owned: ['hat:bobble', 'band:gold', 'eyewear:goggles', 'scarf:striped'],
      worn: { hat: 'bobble', band: 'gold', eyewear: 'goggles', scarf: 'striped' } });
    const automation = [
      ['navigator.webdriver', () => setNavigator({ ...player, webdriver: true }), undefined],
      ['window.isTestMode', (e) => { setNavigator(player); /** @type {any} */ (e.window).isTestMode = true; }, undefined],
      ['a ?test= page', () => setNavigator(player), 'https://snowglider.ai/?test=unified'],
    ];
    for (const [name, arrange, url] of /** @type {[string, (e: any) => void, string | undefined][]} */ (automation)) {
      env = setupDom(url ? { url } : {});
      arrange(env);
      env.localStorage.setItem(KEY, everything);
      store = await load();
      assert.equal(store.wardrobeEnabled(), false, name);
      assert.deepEqual(store.wornOutfit(), DEFAULT_OUTFIT, `${name}: the starting outfit`);
      assert.deepEqual(store.readWardrobe(), { owned: [], worn: DEFAULT_OUTFIT }, `${name}: nothing owned`);
      assert.equal(store.chooseItem('hat', 'classic'), false, `${name}: no choice is stored`);
      store.beginRunTally();
      store.noteAvalancheReleased();
      assert.deepEqual(store.settleRun({ ...bunnyFinish, dailyStreakDays: 9 }), [], `${name}: nothing is earned`);
      assert.equal(env.localStorage.getItem(KEY), everything, `${name}: the stored value is untouched`);
      // A test opts in with one flag and then sees the player's wardrobe.
      /** @type {any} */ (env.window).testHooks = { wardrobeEnabled: true };
      assert.equal(store.wardrobeEnabled(), true);
      assert.equal(store.wornOutfit().hat, 'bobble', `${name}: opted in`);
      /** @type {any} */ (env.window).testHooks = { wardrobeEnabled: 'yes' };
      assert.equal(store.wardrobeEnabled(), false, 'only the boolean opts in');
      env.teardown();
    }
  } finally {
    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  }

  console.log('PASS: wardrobe store keeps one device key, survives blocked and corrupt storage, and stays off under automation');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
