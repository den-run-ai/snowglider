// @ts-check
// sfx-tests.js — headless unit tests for the procedural sound-effects engine (#158).
//
// Sfx (src/sfx.ts) synthesises everything from Web Audio at runtime, so it has no
// asset dependency and — crucially — is fully inert without an AudioContext. That
// lets us unit-test the gain-mapping math (exported pure functions) and the engine's
// defensive no-op / mute behaviour in plain Node, with no browser. Run via:
//   node --import ./tests/loaders/register-ts-resolve.mjs tests/sfx-tests.js
//
// What we guard:
//  - the pure gain maps are clamped, monotonic where they should be, and NaN-safe;
//  - the engine no-ops (never throws) without Web Audio, even under automation;
//  - getStatus() reports an inert engine in Node;
//  - setMuted()/isMuted() track state without a context (so the shared mute button
//    can drive SFX before the context is ever unlocked).

let pass = 0, fail = 0;
function check(name, cond) { console.log(`  ${cond ? 'PASS ✅' : 'FAIL ❌'}: ${name}`); cond ? pass++ : fail++; }
const approx = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

async function main() {
  const Sfx = await import('../src/sfx.js');
  const { windGainForSpeed, windGainForField, carveGainForTechnique, edgeAudioForTechnique, avalancheGainForDistance,
    landGainForForce, howlGainForWind, howlFreqForGust,
    rustleGainForForest, rustleFreqForGust, shedGainForDistance } = Sfx;

  // --- wind bed gain -----------------------------------------------------------
  check('wind: idle floor at speed 0 (slope never silent)', windGainForSpeed(0) > 0 && windGainForSpeed(0) < 0.1);
  check('wind: rises with speed', windGainForSpeed(20) > windGainForSpeed(5));
  check('wind: saturates (clamped) past the reference speed', approx(windGainForSpeed(100), windGainForSpeed(20)));
  check('wind: NaN-safe', Number.isFinite(windGainForSpeed(NaN)) && windGainForSpeed(NaN) === windGainForSpeed(0));
  check('wind: negative speed treated as 0', windGainForSpeed(-50) === windGainForSpeed(0));

  // --- wind bed coupled to the shared Wind field (#253 PR5) --------------------
  // The KEY invariant: a dead-calm field (strength 0) reduces EXACTLY to the pre-#253
  // speed-only sound, so an unwindy run (and the ?test= suites) are byte-identical.
  check('windField: dead-calm (strength 0) == pure speed gain, at rest', windGainForField(0, 0) === windGainForSpeed(0));
  check('windField: dead-calm (strength 0) == pure speed gain, moving', windGainForField(14, 0) === windGainForSpeed(14));
  check('windField: a gusty standstill is louder than a calm standstill', windGainForField(0, 1) > windGainForField(0, 0));
  check('windField: rises with field strength at a fixed speed', windGainForField(6, 1) > windGainForField(6, 0.3));
  check('windField: strength clamped at 1 (a storm cannot overdrive the bed)', approx(windGainForField(6, 5), windGainForField(6, 1)));
  check('windField: negative strength treated as calm', windGainForField(10, -3) === windGainForField(10, 0));
  check('windField: NaN strength treated as calm', windGainForField(10, NaN) === windGainForField(10, 0));
  check('windField: still moves with speed at full wind', windGainForField(20, 1) > windGainForField(5, 1));
  check('windField: stays within the mixer headroom (<= ~0.62)', windGainForField(100, 1) <= 0.62);

  // --- ski-edge swish gain -----------------------------------------------------
  check('carve: glide is silent', carveGainForTechnique('glide', 18) === 0);
  check('carve: air is silent', carveGainForTechnique('air', 18) === 0);
  check('carve: a skidded parallel scrapes louder than a committed carve', carveGainForTechnique('parallel', 18) > carveGainForTechnique('carve', 18));
  check('carve: tapers to silence when nearly stopped', carveGainForTechnique('skid', 0) === 0);
  check('carve: louder fast than slow (same technique)', carveGainForTechnique('carve', 12) > carveGainForTechnique('carve', 3));
  check('carve: speed taper saturates (clamped)', approx(carveGainForTechnique('skid', 50), carveGainForTechnique('skid', 12)));

  // Hold speed fixed so the change in texture comes from grip alone.
  const turn = (grip, technique = 'parallel') => edgeAudioForTechnique(technique, 16, { carveCharge: grip });
  const brake = depth => edgeAudioForTechnique('snowplow', 16, { plowCharge: depth });
  const start = turn(0), setting = turn(0.4), locked = turn(0.4, 'carve'), full = turn(1, 'carve');
  check('edge: a sustained turn progressively thins the scrape before and after lock',
    start.gain > setting.gain && locked.gain > full.gain &&
    start.frequency < setting.frequency && locked.frequency < full.frequency);
  check('edge: the reported lock still has a distinct cue at equal charge',
    locked.gain < setting.gain && locked.frequency > setting.frequency);
  check('edge: light, medium and full braking grow deeper and louder',
    brake(0).frequency > brake(0.5).frequency && brake(0.5).frequency > brake(1).frequency &&
    brake(0).gain < brake(0.5).gain && brake(0.5).gain < brake(1).gain);
  check('edge: malformed charge and extreme inputs respect the original gain and bandwidth limits',
    [NaN, Infinity, -Infinity, -1, 0, 0.5, 1, 2].every(value =>
      ['snowplow', 'parallel', 'carve'].every(technique => {
        const edge = edgeAudioForTechnique(technique, 16, { carveCharge: value, plowCharge: value });
        return Object.values(edge).every(Number.isFinite) && edge.gain >= 0 &&
          edge.gain <= carveGainForTechnique(technique, 16) && edge.frequency > 0 && edge.q > 0 &&
          edge.frequency / edge.q <= start.frequency / start.q + 1e-6;
      })));

  // --- avalanche rumble gain ---------------------------------------------------
  check('avalanche: silent when inactive', avalancheGainForDistance(false, 5) === 0);
  check('avalanche: louder when closer', avalancheGainForDistance(true, 10) > avalancheGainForDistance(true, 60));
  check('avalanche: full when very close, clamped', avalancheGainForDistance(true, 0) === avalancheGainForDistance(true, 8) && avalancheGainForDistance(true, 8) > 0);
  check('avalanche: zero once far enough away', avalancheGainForDistance(true, 200) === 0);
  check('avalanche: NaN distance does not explode', Number.isFinite(avalancheGainForDistance(true, NaN)));

  // --- landing thump gain ------------------------------------------------------
  check('land: trivial touchdown is silent', landGainForForce(0.05) === 0);
  check('land: a real landing makes noise', landGainForForce(0.5) > 0);
  check('land: harder landing is louder', landGainForForce(1.0) > landGainForForce(0.3));
  check('land: clamped at the top end', approx(landGainForForce(5), landGainForForce(1.2)));
  check('land: NaN-safe', landGainForForce(NaN) === 0);

  // --- wind "howl" whistle: gain (from field strength) + pitch (from gust) (#253) ----
  // The KEY invariant, matching the rest of the wind stack: a dead-calm / light-breeze
  // field makes NO whistle, so an unwindy run is byte-identical to the pre-#253 sound.
  check('howl: silent on a calm slope (strength 0)', howlGainForWind(0) === 0);
  check('howl: silent for a light breeze below the knee', howlGainForWind(0.4) === 0);
  check('howl: whistles once the wind blows past the knee', howlGainForWind(0.75) > 0);
  check('howl: louder in a stronger wind', howlGainForWind(1) > howlGainForWind(0.7));
  check('howl: clamped at full strength (a storm cannot overdrive it)', approx(howlGainForWind(5), howlGainForWind(1)));
  check('howl: stays under its own headroom (<= ~0.11)', howlGainForWind(1) <= 0.111);
  check('howl: negative strength treated as calm', howlGainForWind(-3) === 0);
  check('howl: NaN strength treated as calm', howlGainForWind(NaN) === 0);
  // Pitch sweeps up with the gust so the tone wavers (a "howl", not a static whistle).
  check('howl: pitch rises on a gust', howlFreqForGust(1) > howlFreqForGust(0));
  check('howl: lull pitch is the low end', approx(howlFreqForGust(0), 240));
  check('howl: full-gust pitch is the high end', approx(howlFreqForGust(1), 560));
  check('howl: gust clamped past 1', approx(howlFreqForGust(9), howlFreqForGust(1)));
  check('howl: NaN gust treated as a lull', howlFreqForGust(NaN) === howlFreqForGust(0));

  // --- forest rustle bed (#253 Phase B) -----------------------------------------
  // KEY invariant: the rustle is gated on BOTH the wind and the forest around the
  // player — strength 0 OR proximity 0 is exactly silent, so an open bowl (or a calm
  // glade, or any pre-existing scene with no proximity feed) keeps the old soundscape.
  check('rustle: silent in a dead calm even deep in trees', rustleGainForForest(0, 1) === 0);
  check('rustle: silent below the wind knee', rustleGainForForest(0.15, 1) === 0);
  check('rustle: silent in the open at any wind', rustleGainForForest(1, 0) === 0);
  check('rustle: audible with wind + forest', rustleGainForForest(0.8, 0.8) > 0);
  check('rustle: rises with wind strength', rustleGainForForest(1, 0.5) > rustleGainForForest(0.5, 0.5));
  check('rustle: rises with forest proximity', rustleGainForForest(0.8, 1) > rustleGainForForest(0.8, 0.3));
  check('rustle: clamped inputs (a storm in a mega-forest cannot overdrive it)',
    approx(rustleGainForForest(7, 9), rustleGainForForest(1, 1)));
  check('rustle: stays under its own headroom (<= ~0.13)', rustleGainForForest(1, 1) <= 0.131);
  check('rustle: NaN-safe (treated as calm/open)',
    rustleGainForForest(NaN, 1) === 0 && rustleGainForForest(1, NaN) === 0);
  // Brightness sweeps with the gust so the hiss breathes with the wind.
  check('rustle: brighter on a gust', rustleFreqForGust(1) > rustleFreqForGust(0));
  check('rustle: gust clamped past 1', approx(rustleFreqForGust(9), rustleFreqForGust(1)));
  check('rustle: NaN gust treated as a lull', rustleFreqForGust(NaN) === rustleFreqForGust(0));

  // --- snow-shed whump (#253 Phase B) ---------------------------------------------
  check('shed: full whump when the tree is close', approx(shedGainForDistance(0), shedGainForDistance(6)));
  check('shed: fades with distance', shedGainForDistance(10) > shedGainForDistance(30));
  check('shed: silent beyond the audible band', shedGainForDistance(55) === 0 && shedGainForDistance(200) === 0);
  check('shed: stays under its own headroom (<= ~0.42)', shedGainForDistance(0) <= 0.421);
  check('shed: NaN distance treated as far (silent)', shedGainForDistance(NaN) === 0);
  check('shed: negative distance treated as on top of the player (full)',
    approx(shedGainForDistance(-5), shedGainForDistance(0)));

  // --- engine: inert + defensive in Node (no AudioContext) ---------------------
  const engine = Sfx.Sfx;
  check('engine: isEnabled() true', engine.isEnabled() === true);
  let threw = false;
  try {
    engine.unlock();                         // gated off (no window) — must not throw
    engine.updateSkiing(18, 'carve', false); // no-op without a context (legacy 3-arg)
    engine.updateSkiing(18, 'carve', false, 0.7); // 4-arg wind-field form (#253 PR5)
    engine.updateWindHowl(0.8, 0.6);         // no-op without a context (wind howl)
    engine.setAvalanche(true, 10);
    engine.jump();
    engine.land(0.8);
    engine.endRun('finish');
    engine.endRun('crash');
    engine.teardown();                       // dispose-audit teardown — inert without a context
    engine.teardown();                       // idempotent
  } catch { threw = true; }
  check('engine: every method is a safe no-op without Web Audio', !threw);
  check('engine: teardown() leaves the engine inert (no context, not running)',
    engine.getStatus().active === false && engine.getStatus().running === false);

  const status = engine.getStatus();
  check('engine: reports inert (no context active) in Node', status.active === false && status.running === false);
  check('engine: contextState is "none" in Node', status.contextState === 'none');

  // --- mute tracking works before any context exists ---------------------------
  engine.setMuted(true);
  check('engine: setMuted(true) reflected by isMuted()', engine.isMuted() === true);
  engine.setMuted(false);
  check('engine: setMuted(false) reflected by isMuted()', engine.isMuted() === false);

  // --- JP-5 landing grade cues: drive the real engine with a tiny fake AudioContext ---
  {
    const g = /** @type {any} */ (globalThis);
    const originalWindow = g.window;
    const originalLocalStorage = g.localStorage;
    /** @type {{ oscillators: string[], filters: string[] }} */
    const calls = { oscillators: [], filters: [] };

    class FakeParam {
      constructor() { this.value = 0; }
      setTargetAtTime(value, _time, tau) { this.value = value; this.tau = tau; }
      setValueAtTime(value) { this.value = value; }
      linearRampToValueAtTime(value) { this.value = value; }
      exponentialRampToValueAtTime(value) { this.value = value; }
    }
    class FakeNode {
      connect() { return this; }
    }
    class FakeGain extends FakeNode {
      constructor() { super(); this.gain = new FakeParam(); }
    }
    class FakeFilter extends FakeNode {
      constructor() { super(); this.frequency = new FakeParam(); this.Q = new FakeParam(); this._type = 'lowpass'; }
      get type() { return this._type; }
      set type(value) { this._type = value; calls.filters.push(value); }
    }
    class FakeOscillator extends FakeNode {
      constructor() { super(); this.frequency = new FakeParam(); this.type = 'sine'; }
      start() { calls.oscillators.push(this.type); }
      stop() {}
    }
    class FakeBufferSource extends FakeNode {
      constructor() { super(); this.buffer = null; this.loop = false; }
      start() {}
      stop() {}
    }
    const gains = [], filters = [];
    class FakeAudioContext {
      constructor() { this.currentTime = 0; this.sampleRate = 32; this.state = 'running'; this.destination = new FakeNode(); }
      createBuffer(_channels, len) { return { getChannelData: () => new Float32Array(len) }; }
      createBufferSource() { return new FakeBufferSource(); }
      createBiquadFilter() { const n = new FakeFilter(); filters.push(n); return n; }
      createGain() { const n = new FakeGain(); gains.push(n); return n; }
      createOscillator() { return new FakeOscillator(); }
      resume() { return Promise.resolve(); }
      close() { return Promise.resolve(); }
    }

    g.window = { testHooks: { sfxEnabled: true }, AudioContext: FakeAudioContext };
    g.localStorage = { getItem: () => null, setItem() {} };

    engine.unlock();
    const edgeGain = gains[2].gain, filter = filters[1]; // master, wind, edge
    const tracks = target => edgeGain.value === target.gain &&
      filter.frequency.value === target.frequency && filter.Q.value === target.q;
    const both = { carveCharge: 1, plowCharge: 1 };
    engine.updateSkiing(16, 'carve', false, 0, undefined, both);
    check('engine: carve drives the existing bandpass, ignoring stale brake pressure', tracks(full));
    engine.updateSkiing(16, 'carve', true, 0, undefined, both);
    check('engine: takeoff quickly clears even a fully loaded edge',
      tracks(edgeAudioForTechnique('air', 16)) && edgeGain.tau <= 0.02);
    engine.updateSkiing(16, 'snowplow', false, 0, undefined, both);
    check('engine: a held brake is audible on landing', tracks(brake(1)));
    engine.updateSkiing(16, 'glide', false, 0, undefined, both);
    check('engine: release clears the scrape despite residual charge', tracks(edgeAudioForTechnique('glide', 16)));
    engine.updateSkiing(16, 'snowplow', false, 0, undefined, both);
    engine.setMuted(true);
    engine.endRun('crash');
    engine.unlock();
    engine.setMuted(false);
    check('engine: restart clears brake coloration and reuses the five beds',
      tracks(edgeAudioForTechnique('glide', 16)) && filters.length === 5);
    engine.land(0.8, 'clean');
    engine.land(0.8, 'sketchy');
    check('engine: clean landing layers the triangle stomp cue',
      calls.oscillators.includes('triangle'));
    check('engine: sketchy landing layers the bandpass skid wash',
      calls.filters.includes('bandpass'));

    // Forest layer (#253 Phase B): the rustle bed ramps with wind × proximity and a
    // nearby shed whumps (a sine thud + lowpass wash); a far shed stays silent.
    const oscBefore = calls.oscillators.length;
    engine.updateForest(1, 0.5, 1);   // storm, deep in trees — bed audible
    engine.treeShed(300);             // far shed: gain 0 → no nodes fired
    check('engine: a far-away shed plays nothing', calls.oscillators.length === oscBefore);
    engine.treeShed(3);               // close shed: whump fires
    check('engine: a close shed layers the sine whump', calls.oscillators.length > oscBefore);
    engine.updateWindHowl(0.9, 0.5);  // howl bed ramps without throwing on the fake ctx
    engine.teardown();

    if (originalWindow === undefined) delete g.window;
    else g.window = originalWindow;
    if (originalLocalStorage === undefined) delete g.localStorage;
    else g.localStorage = originalLocalStorage;
  }

  console.log(`\nSFX TESTS: ${pass} passed, ${fail} failed`);
  if (fail > 0) process.exit(1);
}

main().catch(err => { console.error(err); process.exit(1); });
