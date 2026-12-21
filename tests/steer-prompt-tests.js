// @ts-check
// The keyboard prompt of a first desktop run (src/ui/steer-prompt.ts): who sees it,
// what puts it away, and what the device remembers.
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

(async () => {
  const { setupDom } = await import('./mocks/dom.mjs');
  const HTML = `<!doctype html><body class="game-active">
    <div id="cameraControls" class="panel-pinned"><button class="panel-disclosure" aria-expanded="true"></button></div>
    <div id="steerPrompt" role="status" hidden><span>Steer</span><span id="steerPromptJump">Jump</span></div></body>`;
  const savedNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const setNavigator = (value) => Object.defineProperty(globalThis, 'navigator', { value, configurable: true });
  const keyboard = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', webdriver: false, maxTouchPoints: 0 };
  let instance = 0;
  // Each page load starts with empty page memory.
  const load = () => import(`../src/ui/steer-prompt.ts?page=${++instance}`);
  const parts = () => ({
    prompt: /** @type {HTMLElement} */ (document.getElementById('steerPrompt')),
    jump: /** @type {HTMLElement} */ (document.getElementById('steerPromptJump')),
  });

  try {
    // A keyboard player who has never steered sees the keys on every run.
    let env = setupDom({ html: HTML });
    setNavigator(keyboard);
    let ui = await load();
    let { prompt, jump } = parts();
    assert.equal(ui.showSteerPrompt(false), true);
    assert.equal(prompt.hidden, false);
    const camera = document.getElementById('cameraControls');
    assert.ok(camera.classList.contains('collapsed'), 'expanded camera must not obscure the prompt');
    assert.ok(camera.classList.contains('panel-pinned'), 'folding preserves the pin');
    assert.equal(jump.hidden, true, 'a level without a jump does not advertise the key');
    assert.equal(ui.showSteerPrompt(true), true);
    assert.equal(jump.hidden, false);
    ui.hideSteerPrompt();
    assert.equal(prompt.hidden, true);
    assert.equal(env.localStorage.getItem('snowgliderSteerLearned'), null, 'ending a run without steering teaches nothing');
    assert.equal(ui.showSteerPrompt(true), true, 'the next run shows the keys again');

    // Steering puts them away for good, across page loads.
    ui.steerPromptSteered();
    assert.equal(prompt.hidden, true);
    assert.equal(env.localStorage.getItem('snowgliderSteerLearned'), '1');
    assert.equal(ui.showSteerPrompt(true), false);
    assert.equal(prompt.hidden, true);
    ui = await load();
    camera.classList.remove('collapsed');
    assert.equal(ui.showSteerPrompt(true), false, 'a later visit on this device stays quiet');
    assert.ok(!camera.classList.contains('collapsed'), 'returning players keep the standard layout');
    assert.equal(prompt.hidden, true);
    env.localStorage.setItem('snowgliderSteerLearned', 'yes');
    assert.equal(ui.showSteerPrompt(true), true, 'only the value this module writes counts');
    env.teardown();

    // Phones already show labelled steer, speed and brake buttons.
    env = setupDom({ html: HTML });
    setNavigator({ ...keyboard, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)' });
    ui = await load();
    assert.equal(ui.showSteerPrompt(true), false);
    assert.equal(parts().prompt.hidden, true);
    setNavigator({ ...keyboard, maxTouchPoints: 5 });
    /** @type {any} */ (env.window).matchMedia = () => ({ matches: true });
    assert.equal(ui.showSteerPrompt(true), false, 'a touch tablet with a desktop user agent');
    /** @type {any} */ (env.window).matchMedia = () => ({ matches: false });
    assert.equal(ui.showSteerPrompt(true), true, 'a touchscreen laptop still plays with keys');
    env.teardown();

    // Automation keeps its existing HUD unless a test opts in. It stores nothing.
    env = setupDom({ html: HTML });
    setNavigator({ ...keyboard, webdriver: true });
    ui = await load();
    assert.equal(ui.showSteerPrompt(true), false);
    assert.equal(parts().prompt.hidden, true);
    /** @type {any} */ (env.window).testHooks = { steerPromptEnabled: true };
    assert.equal(ui.showSteerPrompt(true), true);
    env.teardown();
    env = setupDom({ html: HTML, url: 'https://snowglider.ai/?test=unified' });
    setNavigator(keyboard);
    ui = await load();
    assert.equal(ui.showSteerPrompt(true), false, 'the in-page test modes count as automation');
    env.teardown();

    // Blocked storage falls back to page memory and never throws.
    env = setupDom({ html: HTML });
    setNavigator(keyboard);
    Object.defineProperty(env.window, 'localStorage', { configurable: true, get() { throw new Error('blocked'); } });
    ui = await load();
    assert.equal(ui.showSteerPrompt(false), true);
    assert.doesNotThrow(() => ui.steerPromptSteered());
    assert.equal(parts().prompt.hidden, true);
    assert.equal(ui.showSteerPrompt(false), false, 'this visit remembers without storage');
    env.teardown();

    // A page without the markup is left alone.
    env = setupDom();
    setNavigator(keyboard);
    ui = await load();
    assert.equal(ui.showSteerPrompt(true), false);
    assert.doesNotThrow(() => { ui.hideSteerPrompt(); ui.steerPromptSteered(); });
    env.teardown();
  } finally {
    if (savedNavigator) Object.defineProperty(globalThis, 'navigator', savedNavigator);
  }

  // The page ships the prompt hidden, and the styles show it only during a run.
  const root = join(__dirname, '..');
  const page = readFileSync(join(root, 'index.html'), 'utf8');
  assert.match(page, /<div id="steerPrompt" role="status" hidden>/);
  assert.match(page, /<span id="steerPromptJump">/);
  const styles = readFileSync(join(root, 'styles', 'hud.css'), 'utf8');
  assert.match(styles, /#steerPrompt \{ display: none; \}/);
  assert.match(styles, /body\.game-active #steerPrompt:not\(\[hidden\]\) \{/);
  assert.match(styles, /pointer-events: none;/, 'the prompt must never take a click from the play surface');

  console.log('Steer prompt: first keyboard runs, steering, device memory, touch, automation and blocked storage passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
