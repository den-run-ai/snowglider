// @ts-check
/**
 * The Practice meadow's way in on the result sheet (src/ui/meadow-offer.ts).
 *
 *  1. Which results are offered the meadow, and where on the sheet.
 *  2. The control itself: one labelled button that starts the meadow once.
 *  3. The start screen carries no meadow control.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

let passed = 0, failed = 0;
async function runTest(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.log(`❌ FAIL: ${name}\n   ${e && /** @type {Error} */ (e).message}`); }
}

async function main() {
  console.log('\n🌱 PRACTICE MEADOW: RESULT-SHEET OFFER TESTS 🌱');
  console.log('===============================================\n');

  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom({ url: 'https://snowglider.ai/' });
  const { meadowOfferFor, meadowOfferCopy, createMeadowOffer } = await import('../src/ui/meadow-offer.ts');
  const crash = { finished: false, daily: false, practice: false, hasFinish: false, testMode: false };

  // ---------- 1) who is offered it, and where ----------
  await runTest('a crash before the level has a finish offers the meadow under the tip', () => {
    assert.equal(meadowOfferFor(crash), 'tip');
  });

  await runTest('a crash on a level already finished keeps the offer under Share & more', () => {
    assert.equal(meadowOfferFor({ ...crash, hasFinish: true }), 'more');
  });

  await runTest('a finish, a Daily, a practice world and a test suite are offered nothing', () => {
    for (const hasFinish of [false, true]) {
      assert.equal(meadowOfferFor({ ...crash, hasFinish, finished: true }), null, 'finish');
      assert.equal(meadowOfferFor({ ...crash, hasFinish, daily: true }), null, 'Daily Mountain');
      // A ?seed= practice run, a long run and the meadow itself are practice worlds.
      assert.equal(meadowOfferFor({ ...crash, hasFinish, practice: true }), null, 'practice world');
      assert.equal(meadowOfferFor({ ...crash, hasFinish, testMode: true }), null, '?test= suite');
    }
  });

  // ---------- 2) the control ----------
  await runTest('the offer says what the meadow is and that it is not timed', () => {
    const copy = meadowOfferCopy();
    assert.equal(copy.title, 'Practice on the open meadow');
    assert.match(copy.caption, /No rocks or trees/);
    assert.match(copy.caption, /not timed/);
  });

  await runTest('the offer is one labelled button that starts the meadow once', () => {
    let starts = 0;
    const offer = createMeadowOffer('tip', () => { starts++; });
    document.body.appendChild(offer.element);
    assert.equal(offer.element.tagName, 'BUTTON');
    assert.equal(offer.element.type, 'button', 'never submits a form');
    assert.equal(offer.element.id, 'meadowOffer');
    assert.ok(offer.element.classList.contains('meadow-offer-tip'));
    assert.equal(offer.element.getAttribute('aria-label'), 'Practice on the open meadow. No rocks or trees · not timed');
    offer.element.click();
    assert.equal(starts, 1);
    assert.equal(offer.element.disabled, true, 'the scene is already being swapped');
    offer.element.click();
    assert.equal(starts, 1, 'a second press starts no second build');
    offer.dispose();
    assert.equal(document.getElementById('meadowOffer'), null);
  });

  await runTest('a disposed offer no longer starts anything', () => {
    let starts = 0;
    const offer = createMeadowOffer('more', () => { starts++; });
    assert.ok(offer.element.classList.contains('meadow-offer-more'));
    offer.dispose();
    offer.element.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    assert.equal(starts, 0);
  });

  // ---------- 3) the start screen ----------
  await runTest('the start screen has no meadow control and one way to start a run', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
    const start = html.slice(html.indexOf('id="startGameContainer"'), html.indexOf('id="controlsGuide"'));
    assert.ok(start.includes('id="startGameButton"'));
    assert.doesNotMatch(start, /meadow/i);
    const menu = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'start-menu.ts'), 'utf8');
    assert.doesNotMatch(menu, /meadow/i);
  });

  env.teardown();
  console.log(`\nMEADOW OFFER TEST TOTAL: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
