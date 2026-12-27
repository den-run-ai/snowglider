// @ts-check
/**
 * The long run's way in and way out on the result sheet (src/ui/long-run-offer.ts).
 *
 *  1. The address of each course: what is dropped, what is kept.
 *  2. Which results are offered the long run, and which show the way back.
 *  3. The link itself: a real address, an in-place switch on a plain click,
 *     the browser's own behaviour on a modified click, and the picked level.
 *  4. The copy and the start note's automation gate.
 */
const assert = require('node:assert/strict');

let passed = 0, failed = 0;
async function runTest(name, fn) {
  try { await fn(); passed++; console.log(`✅ PASS: ${name}`); }
  catch (e) { failed++; console.log(`❌ FAIL: ${name}\n   ${e && /** @type {Error} */ (e).message}`); }
}

async function main() {
  console.log('\n🏔️  LONG RUN: RESULT-SHEET OFFER TESTS 🏔️');
  console.log('=========================================\n');

  const { setupDom } = await import('./mocks/dom.mjs');
  const env = setupDom({ url: 'https://snowglider.ai/?eztrees=1' });
  const D = await import('../src/descent.ts');
  const offer = await import('../src/ui/long-run-offer.ts');
  const { courseUrl, courseSwitchFor, createCourseSwitch, courseSwitchCopy } = offer;
  const params = href => new URL(href).searchParams;

  // ---------- 1) addresses ----------
  await runTest('the long course is the same address with the flag and the level', () => {
    const long = courseUrl('https://snowglider.ai/', 'blue', true);
    assert.equal(long, `https://snowglider.ai/?play=blue&${D.DESCENT_PARAM}=long`);
    assert.equal(D.parseDescentParam(new URL(long).search), 'long');
    assert.equal(courseUrl(long, 'blue', true), long, 'asking twice changes nothing');
  });

  await runTest('the classic course drops the flag and nothing else of the player\'s', () => {
    const classic = courseUrl('https://snowglider.ai/game/?descent=long&play=blue&eztrees=1&quality=low#top', 'expert', false);
    const q = params(classic);
    assert.equal(q.has('descent'), false);
    assert.equal(q.get('play'), 'expert');
    assert.equal(q.get('eztrees'), '1');
    assert.equal(q.get('quality'), 'low');
    assert.equal(new URL(classic).pathname, '/game/');
    assert.equal(D.parseDescentParam(new URL(classic).search), null);
  });

  await runTest('neither address names another run', () => {
    const busy = 'https://snowglider.ai/?daily=2026-12-25&level=black&cv=6&pv=6&beat=26000&seed=77&via=share&target=31000&runv=6&debug=1';
    for (const long of [true, false]) {
      const q = params(courseUrl(busy, 'black', long));
      for (const key of ['daily', 'level', 'cv', 'pv', 'beat', 'seed', 'via', 'target', 'runv']) {
        assert.equal(q.has(key), false, `${key} is dropped (${long ? 'long' : 'classic'})`);
      }
      assert.equal(q.get('debug'), '1');
      assert.equal(q.get('play'), 'black');
      assert.equal(q.has('descent'), long);
    }
  });

  // ---------- 2) who is offered what ----------
  const finish = { finished: true, validFinish: true, daily: false, practice: false, long: false, testMode: false };

  await runTest('a finished regular run is offered the long run', () => {
    assert.equal(courseSwitchFor(finish), 'offer');
  });

  await runTest('a crash, a Daily, a practice seed and an unrecordable time are offered nothing', () => {
    assert.equal(courseSwitchFor({ ...finish, finished: false, validFinish: false }), null, 'a crash');
    assert.equal(courseSwitchFor({ ...finish, validFinish: false }), null, 'an implausible finish time');
    assert.equal(courseSwitchFor({ ...finish, daily: true, practice: true }), null, 'a Daily Mountain');
    assert.equal(courseSwitchFor({ ...finish, practice: true }), null, 'a ?seed= practice world');
  });

  await runTest('every long run shows the way back, finished or not', () => {
    assert.equal(courseSwitchFor({ ...finish, practice: true, long: true }), 'back');
    assert.equal(courseSwitchFor({ ...finish, finished: false, validFinish: false, practice: true, long: true }), 'back');
    assert.equal(courseSwitchFor({ ...finish, validFinish: false, practice: true, long: true }), 'back');
  });

  await runTest('an in-page test suite keeps the classic course and sees no link', () => {
    assert.equal(courseSwitchFor({ ...finish, testMode: true }), null);
    assert.equal(courseSwitchFor({ ...finish, practice: true, long: true, testMode: true }), null);
  });

  // ---------- 3) the link ----------
  await runTest('the offer is a real link to the long run on the level played', () => {
    const made = createCourseSwitch('offer', 'blue');
    document.body.append(made.element);
    const link = document.getElementById('courseSwitch');
    assert.ok(link instanceof env.window.HTMLAnchorElement);
    assert.equal(link.href, 'https://snowglider.ai/?eztrees=1&play=blue&descent=long');
    assert.equal(link.querySelector('strong')?.textContent, 'Ski on to the lake');
    assert.match(link.querySelector('span')?.textContent ?? '', /^Bonus run · 340 m · harder · not ranked$/);
    assert.match(link.getAttribute('aria-label') ?? '', /Ski on to the lake\. Bonus run/);
    made.dispose();
    assert.equal(document.getElementById('courseSwitch'), null, 'dispose removes it');
  });

  await runTest('the way back is a real link to the classic run', () => {
    env.window.history.replaceState(null, '', '/?eztrees=1&play=black&descent=long');
    const made = createCourseSwitch('back', 'black');
    document.body.append(made.element);
    assert.equal(made.element.href, 'https://snowglider.ai/?eztrees=1&play=black');
    assert.equal(made.element.querySelector('strong')?.textContent, 'Back to the classic run');
    assert.equal(made.element.querySelector('span')?.textContent, '180 m · ranked');
    made.dispose();
    env.window.history.replaceState(null, '', '/?eztrees=1');
  });

  await runTest('a plain click switches in place with the level picked on the sheet', () => {
    /** @type {{ url: string, tier: string }[]} */
    const switches = [];
    const made = createCourseSwitch('offer', 'blue', (url, tier) => switches.push({ url, tier }));
    document.body.append(made.element);
    made.setTier('expert');
    assert.equal(params(made.element.href).get('play'), 'expert', 'the address follows the picker');
    const click = new env.window.MouseEvent('click', { bubbles: true, cancelable: true });
    made.element.dispatchEvent(click);
    assert.equal(click.defaultPrevented, true, 'the page does not navigate');
    assert.deepEqual(switches, [{ url: 'https://snowglider.ai/?eztrees=1&play=expert&descent=long', tier: 'expert' }]);
    made.dispose();
  });

  await runTest('a modified or middle click is left to the browser', () => {
    const switches = [];
    const made = createCourseSwitch('offer', 'blue', url => switches.push(url));
    document.body.append(made.element);
    for (const options of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { shiftKey: true }, { button: 1 }]) {
      made.element.addEventListener('click', event => {
        assert.equal(event.defaultPrevented, false);
        event.preventDefault(); // keep jsdom from navigating
      }, { once: true });
      made.element.dispatchEvent(new env.window.MouseEvent('click', { cancelable: true, ...options }));
    }
    assert.deepEqual(switches, []);
    made.dispose();
  });

  await runTest('without a handler it stays an ordinary link', () => {
    const made = createCourseSwitch('back', 'blue');
    document.body.append(made.element);
    made.element.addEventListener('click', event => {
      assert.equal(event.defaultPrevented, false);
      event.preventDefault();
    }, { once: true });
    made.element.dispatchEvent(new env.window.MouseEvent('click', { cancelable: true }));
    made.dispose();
  });

  await runTest('the address is taken from the page at the moment of the click', () => {
    const switches = [];
    const made = createCourseSwitch('offer', 'blue', url => switches.push(url));
    document.body.append(made.element);
    // A level change on the sheet may rewrite the address before the click.
    env.window.history.replaceState(null, '', '/?eztrees=1&quality=low');
    made.element.dispatchEvent(new env.window.MouseEvent('click', { cancelable: true }));
    assert.deepEqual(switches, ['https://snowglider.ai/?eztrees=1&quality=low&play=blue&descent=long']);
    made.dispose();
    env.window.history.replaceState(null, '', '/?eztrees=1');
  });

  await runTest('a disposed link no longer switches', () => {
    const switches = [];
    const made = createCourseSwitch('offer', 'blue', url => switches.push(url));
    document.body.append(made.element);
    made.dispose();
    const click = new env.window.MouseEvent('click', { cancelable: true });
    made.element.dispatchEvent(click);
    assert.deepEqual(switches, []);
    assert.equal(click.defaultPrevented, false);
  });

  // ---------- 4) copy and the start note ----------
  await runTest('the lengths in the copy are the plan\'s', () => {
    assert.equal(offer.LONG_COURSE_LENGTH, D.createLongDescent().courseLength);
    assert.equal(offer.LONG_COURSE_LENGTH, 340);
    assert.equal(offer.CLASSIC_COURSE_LENGTH, 180);
    assert.equal(offer.LONG_RUN_START_NOTE, 'Long run · 340 m to the lake · not ranked');
    assert.equal(offer.LONG_RUN_START_NOTE_COMPACT, 'Long run · 340 m · not ranked');
    assert.match(courseSwitchCopy('offer').caption, /not ranked/);
    assert.match(courseSwitchCopy('back').caption, /ranked/);
    for (const kind of /** @type {const} */ (['offer', 'back'])) {
      const { title, caption } = courseSwitchCopy(kind);
      assert.ok(title.length <= 24 && caption.length <= 40, `${kind} fits one phone row`);
    }
  });

  await runTest('the start note is off under automation unless a test asks for it', () => {
    /** @type {any} */ const w = env.window;
    assert.equal(offer.longRunNoteWanted(), true, 'a player sees it');
    w.isTestMode = true;
    assert.equal(offer.longRunNoteWanted(), false, 'automation does not');
    w.testHooks = { longRunNoteEnabled: true };
    assert.equal(offer.longRunNoteWanted(), true, 'a test opts in');
    delete w.testHooks;
    delete w.isTestMode;
  });

  env.teardown();
  console.log(`\nTests completed: ${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch(error => { console.error(error); process.exit(1); });
