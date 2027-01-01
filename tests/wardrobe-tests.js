// @ts-check
// The wardrobe's rules (src/wardrobe.ts): what exists, how each piece is earned,
// and what stored text may put on the snowman. Pure functions, no DOM.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

(async () => {
  const w = await import('../src/wardrobe.ts');

  // The module stays dependency-free, so no rule can reach physics or scoring.
  const source = readFileSync(join(__dirname, '../src/wardrobe.ts'), 'utf8');
  assert.equal(/^\s*import\s/m.test(source), false, 'the rules import nothing');
  for (const banned of ['Math.random', 'Date.now', 'localStorage', 'document', 'window']) {
    assert.equal(source.includes(banned), false, `the rules never touch ${banned}`);
  }

  // Every slot starts with a free piece, and every other piece says how to earn it.
  assert.deepEqual([...w.WARDROBE_SLOTS], ['hat', 'band', 'eyewear', 'scarf']);
  for (const slot of w.WARDROBE_SLOTS) {
    const { label, items } = w.WARDROBE[slot];
    assert.ok(label.length > 0);
    assert.equal(items[0].earn, null, `${slot} starts with a free piece`);
    assert.equal(items[0].id, w.DEFAULT_OUTFIT[slot]);
    assert.equal(new Set(items.map(item => item.id)).size, items.length, `${slot} ids are unique`);
    for (const item of items.slice(1)) assert.ok(item.earn && item.earn.length > 10, `${item.name} says how to earn it`);
  }
  assert.deepEqual(w.DEFAULT_OUTFIT, { hat: 'classic', band: 'classic', eyewear: 'none', scarf: 'classic' });
  assert.equal(w.itemForKey('hat:bobble')?.item.name, 'Bobble hat');
  for (const bad of ['hat', 'hat:', ':bobble', 'shoes:red', 'hat:crown', 7, null, undefined, {}]) {
    assert.equal(w.itemForKey(bad), null, `${String(bad)} is not a piece`);
  }

  // A fresh device owns the starting pieces only.
  const empty = w.emptyWardrobe();
  assert.deepEqual(empty, { owned: [], worn: w.DEFAULT_OUTFIT });
  assert.equal(w.isOwned(empty, 'hat', 'classic'), true);
  assert.equal(w.isOwned(empty, 'hat', 'bobble'), false);
  assert.equal(w.isOwned(empty, 'hat', 'crown'), false);
  assert.equal(w.wearItem(empty, 'hat', 'bobble'), empty, 'an unearned piece cannot be worn');
  assert.equal(w.wearItem(empty, 'hat', 'crown'), empty, 'an unknown piece cannot be worn');
  assert.equal(w.wearItem(empty, 'hat', 'classic'), empty, 'wearing what he wears changes nothing');

  // Earning adds a piece once. Wearing it is a separate choice.
  const granted = w.grantItems(empty, ['hat:bobble', 'hat:bobble', 'hat:classic', 'nope:x', 3]);
  assert.deepEqual(granted.added, ['hat:bobble'], 'only earnable, known pieces are added, once');
  assert.deepEqual(granted.state.worn, w.DEFAULT_OUTFIT, 'earning does not change what he wears');
  assert.deepEqual(w.grantItems(granted.state, ['hat:bobble']).added, [], 'a piece is new only once');
  assert.equal(w.grantItems(granted.state, ['hat:bobble']).state, granted.state);
  const wearing = w.wearItem(granted.state, 'hat', 'bobble');
  assert.equal(wearing.worn.hat, 'bobble');
  assert.equal(granted.state.worn.hat, 'classic', 'states are not mutated');
  assert.equal(w.wearItem(wearing, 'hat', 'classic').worn.hat, 'classic', 'the starting piece stays wearable');

  // Stored text round-trips, and anything else falls back to the starting outfit.
  const stored = w.serializeWardrobe(wearing);
  assert.deepEqual(w.parseWardrobe(stored), wearing);
  for (const corrupt of [null, undefined, '', 'not json', '[]', '7', 'null', '"hat:bobble"', '{"owned":7,"worn":[]}']) {
    assert.deepEqual(w.parseWardrobe(corrupt), empty, `${String(corrupt)} reads as a fresh device`);
  }
  // A worn piece that is not owned, or not in the game, falls back slot by slot.
  assert.deepEqual(w.parseWardrobe(JSON.stringify({
    owned: ['band:gold', 'band:gold', 'eyewear:none', 'hat:crown', 42, 'scarf:plaid'],
    worn: { hat: 'bobble', band: 'gold', eyewear: 'laser', scarf: 'striped', shoes: 'red' },
  })), { owned: ['band:gold'], worn: { hat: 'classic', band: 'gold', eyewear: 'none', scarf: 'classic' } });
  assert.deepEqual(w.parseWardrobe('{"owned":["hat:bobble"]}'), { owned: ['hat:bobble'], worn: w.DEFAULT_OUTFIT });
  assert.deepEqual(w.parseWardrobe('{"worn":{"hat":"bobble"}}'), empty);
  // Pieces a newer build stored are handed back on the next write, never owned here.
  const newer = JSON.stringify({ v: 2, owned: ['hat:bobble', 'hat:crown', 'boots:red', 'hat:crown', 'hat:classic',
    42, 'Hat:Crown', 'hat:', `hat:${'x'.repeat(25)}`, 'no colon'], worn: { hat: 'crown' } });
  assert.deepEqual(w.unknownOwned(newer), ['hat:crown', 'boots:red']);
  assert.deepEqual(w.parseWardrobe(newer), { owned: ['hat:bobble'], worn: w.DEFAULT_OUTFIT });
  assert.deepEqual(JSON.parse(w.serializeWardrobe(w.parseWardrobe(newer), w.unknownOwned(newer))).owned,
    ['hat:bobble', 'hat:crown', 'boots:red']);
  for (const corrupt of [null, undefined, '', 'not json', '[]', '7', 'null', '{"owned":7}']) {
    assert.deepEqual(w.unknownOwned(corrupt), [], `${String(corrupt)} lists nothing to keep`);
  }
  const flood = JSON.stringify({ owned: Array.from({ length: 80 }, (_, i) => `hat:later-${i}`) });
  assert.equal(w.unknownOwned(flood).length, 32, 'stored text cannot grow the record without bound');
  // Another tab's pieces fold in without changing this tab's choice.
  const merged = w.mergeOwned(wearing, { owned: ['band:gold', 'hat:bobble'], worn: w.DEFAULT_OUTFIT });
  assert.deepEqual(merged, { owned: ['hat:bobble', 'band:gold'], worn: wearing.worn });

  // The run tally counts only what the loop reports.
  const tally = w.newRunTally();
  assert.deepEqual(tally, { avalancheReleased: false, cleanStreak: 0, bestCleanStreak: 0 });
  for (const quality of ['clean', 'clean', 'ok', 'clean']) w.tallyLanding(tally, quality);
  assert.deepEqual([tally.cleanStreak, tally.bestCleanStreak], [1, 2], 'an OK landing ends the row');
  w.tallyLanding(tally, null);
  w.tallyLanding(tally, undefined);
  assert.equal(tally.cleanStreak, 1, 'an ungraded landing neither counts nor breaks the row');
  for (const quality of ['clean', 'clean']) w.tallyLanding(tally, quality);
  assert.deepEqual([tally.cleanStreak, tally.bestCleanStreak], [3, 3]);
  for (const quality of ['sketchy', 'wipeout']) {
    w.tallyLanding(tally, quality);
    assert.equal(tally.cleanStreak, 0, `${quality} ends the row`);
    w.tallyLanding(tally, 'clean');
  }
  assert.equal(tally.bestCleanStreak, 3, 'the best row of the run is kept');

  // What a run earns.
  const quiet = w.newRunTally();
  const run = (overrides = {}) => w.earnedByRun({
    counts: true, finished: true, difficulty: 'blue', tally: quiet, dailyStreakDays: 0, ...overrides,
  });
  assert.deepEqual(run(), [], 'an ordinary finish earns nothing');
  // Bobble hat: a Bunny finish.
  assert.deepEqual(run({ difficulty: 'bunny' }), ['hat:bobble']);
  assert.deepEqual(run({ difficulty: 'bunny', finished: false }), [], 'a Bunny crash does not');
  // Gold band: a finish in a run whose avalanche was released.
  const chased = { ...quiet, avalancheReleased: true };
  for (const difficulty of ['blue', 'black', 'expert']) {
    assert.deepEqual(run({ difficulty, tally: chased }), ['band:gold']);
  }
  assert.deepEqual(run({ tally: chased, finished: false }), [], 'buried or crashed is not outrun');
  // Goggles: three clean landings in a row within one Expert run, finished or not.
  const three = { ...quiet, cleanStreak: 0, bestCleanStreak: w.CLEAN_LANDINGS_FOR_GOGGLES };
  assert.equal(w.CLEAN_LANDINGS_FOR_GOGGLES, 3);
  assert.deepEqual(run({ difficulty: 'expert', tally: three }), ['eyewear:goggles']);
  assert.deepEqual(run({ difficulty: 'expert', tally: three, finished: false }), ['eyewear:goggles']);
  assert.deepEqual(run({ difficulty: 'expert', tally: { ...three, bestCleanStreak: 2 } }), []);
  assert.deepEqual(run({ difficulty: 'black', tally: three }), [], 'only Expert counts');
  // Alpine blue scarf: a finish while the Daily Mountain streak stands at seven days.
  assert.equal(w.DAILY_DAYS_FOR_SCARF, 7);
  assert.deepEqual(run({ dailyStreakDays: 7 }), ['scarf:striped']);
  assert.deepEqual(run({ dailyStreakDays: 12 }), ['scarf:striped']);
  assert.deepEqual(run({ dailyStreakDays: 6 }), []);
  assert.deepEqual(run({ dailyStreakDays: 7, finished: false }), []);
  for (const days of [NaN, Infinity, -1]) assert.deepEqual(run({ dailyStreakDays: days }), []);
  // One run can earn several, and a run that does not count earns none.
  const everything = { difficulty: 'expert', tally: { ...three, avalancheReleased: true }, dailyStreakDays: 7 };
  assert.deepEqual(run(everything), ['band:gold', 'eyewear:goggles', 'scarf:striped']);
  assert.deepEqual(run({ ...everything, counts: false }), [], 'practice and automation earn nothing');
  assert.deepEqual(run({ difficulty: 'bunny', counts: false }), []);
  // Every earnable piece in the catalog has a rule that can award it.
  const reachable = new Set([...run(everything), ...run({ difficulty: 'bunny' })]);
  for (const slot of w.WARDROBE_SLOTS) {
    for (const item of w.WARDROBE[slot].items) {
      if (item.earn !== null) assert.ok(reachable.has(w.itemKey(slot, item.id)), `${item.name} can be earned`);
    }
  }

  console.log('PASS: wardrobe rules cover the catalog, stored state, the run tally and every unlock');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
