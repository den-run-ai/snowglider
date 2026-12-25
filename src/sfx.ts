// sfx.ts — procedural Web Audio sound effects for SnowGlider (issue #158).
//
// Separate from audio.ts (which owns the single background-music track on a native
// HTML5 <audio> element). This module synthesises every effect at runtime from
// oscillators + filtered noise, so it ships ZERO binary assets and stays tiny:
//   - skiing dynamics .... a speed-scaled wind/whoosh bed + an edge swish on turns
//   - snowman actions .... jump whoosh, landing thump
//   - avalanche .......... a low rumble that crescendos as the slide closes in
//   - snowing / wind / nature  the always-on ambient wind bed (loud = fast or gusty, soft
//                              = idle on a calm slope; coupled to the shared Wind field),
//                              plus a broad, low gust wash; both arrive from the wind's
//                              source relative to the current camera view
//   - forest ............. a needle-rustle bed that rises when the wind blows through
//                          trees NEAR the player (issue #253 Phase B), and a soft
//                          "whump" when a gust dumps a laden tree's snow close by
//   - crashes / finish ... a wipeout whoomph and a success chime
//
// Why procedural (and not THREE.Audio / Howler / recorded clips)? The project's
// audio history (docs/CHANGELOG.md "Audio") is a graveyard of mobile failures with
// THREE.Audio and Howler on old engines. Effects need low-latency, overlapping,
// one-shot playback — exactly what raw Web Audio does well and HTML5 <audio> does
// badly. The modern AudioContext is well-behaved on current mobile *as long as it
// is created/resumed inside a user gesture*, which is why the public entry point is
// `unlock()`, called from the start-button handler (see snowglider.ts). iOS still
// routes Web Audio through the hardware silent switch — that caveat is documented
// in CLAUDE.md and shared with the background music.
//
// Design constraints, mirroring intro.ts / debris:
//   - **Automation-safe.** `unlock()` no-ops under ?test= browser suites
//     (window.isTestMode) and webdriver runs (Playwright/Puppeteer) unless the
//     dedicated test opts in via window.testHooks.sfxEnabled — so every existing
//     test keeps its current (music-only) audio path and stays byte-identical.
//   - **Headless-testable.** The gain-mapping math lives in exported pure functions
//     (windGainForSpeed, windGainForField, carveGainForTechnique, avalancheGainForDistance,
//     landGainForForce, howlGainForWind, howlFreqForGust, rustleGainForForest,
//     rustleFreqForGust, shedGainForDistance) that need no AudioContext, so they
//     unit-test in Node.
//   - **Defensive.** Without a Web Audio implementation (jsdom/Node) every method is
//     an inert no-op; node creation is wrapped so a hostile environment can't throw
//     into the game loop.
//
// To disable entirely: set SFX_ENABLED = false (all methods early-exit).

const SFX_ENABLED = true;

// --- Tunable mapping constants -------------------------------------------------
// Speeds here are the planar speed the physics kernel reports (currentSpeed); ~18
// is "fast" (matches SPEED_REF in snowman-flex.ts), low double digits are cruising.
const SPEED_REF = 20;            // speed at which the wind term saturates
const WIND_BASE = 0.05;          // ambient wind floor while barely moving (nature bed)
const WIND_SPEED_GAIN = 0.40;    // extra wind at full speed
const WIND_FIELD_GAIN = 0.16;    // extra ambient bed at full Wind-field strength (#253 PR5)
const CARVE_SPEED_REF = 12;      // edge swish fades out below this speed
const AVAL_NEAR = 8;             // distance (world units) at which rumble is full
const AVAL_FAR = 80;             // distance beyond which the slide is inaudible
const AVAL_MAX_GAIN = 0.6;       // loudest the avalanche bed gets
const MASTER_GAIN = 0.85;        // overall SFX headroom (leaves room for the music)
const RAMP_TAU = 0.08;           // s; smoothing time-constant for continuous beds
const WIND_RAMP_TAU = 0.22;      // gentler gust/pan changes through camera switches

// Wind gust wash (#253): a broad low band layered under the rushing air. A narrow
// high-Q whistle sounded like a sustained synthesizer rather than wind in open snow.
// Keyed on Wind.strength() with a knee, so a light breeze / dead-calm field stays silent
// (the pre-#253 sound).
const HOWL_KNEE = 0.5;           // a light breeze does not produce a strong gust wash
const HOWL_MAX_GAIN = 0.10;      // gust wash stays below the rushing air + music
const HOWL_Q = 0.65;             // broad turbulence, without a musical resonance
const HOWL_FREQ_LO = 240;        // low turbulent wash in a lull (Hz)
const HOWL_FREQ_HI = 560;        // a gust opens the spectrum (Hz)

// Forest (#253 Phase B): the broadband needle rustle you hear when wind moves through
// conifers — distinct from the low wind bed and gust wash (this sits high, ~3 kHz). Gated on BOTH the wind and how much forest actually surrounds the player
// (forestProximityAt in tree-shed.ts), so an open bowl stays quiet at any wind.
const RUSTLE_KNEE = 0.2;         // Wind.strength() at/below this = needles stay quiet
const RUSTLE_MAX_GAIN = 0.13;    // loudest the rustle gets (full wind, deep in trees)
const RUSTLE_FREQ_LO = 2600;     // rustle brightness in a lull (Hz)
const RUSTLE_FREQ_HI = 3600;     // rustle brightness at a full gust (Hz)
const SHED_NEAR = 6;             // distance (world units) at which a snow-shed whump is full
const SHED_FAR = 55;             // distance beyond which a shed is inaudible
const SHED_MAX_GAIN = 0.42;      // loudest whump (a soft snow flump, not an impact)

/** Per-technique base loudness of the ski-edge swish (before the speed taper).
 *  A skidded parallel turn scrubs hardest; a committed carve hisses quieter; gliding
 *  straight is silent. (#191: the low-charge skidded turn now reports 'parallel', and
 *  the committed turn reports 'carve' — 'skid' is no longer emitted but kept as an
 *  alias for the scrub so any caller passing it still sounds right.) */
function techniqueEdge(technique: string): number {
  switch (technique) {
    case 'parallel': return 0.30; // skidded parallel scrubs hardest
    case 'skid': return 0.30;     // legacy alias for the scrub (no longer emitted)
    case 'snowplow': return 0.26;
    case 'carve': return 0.18;    // a committed carve hisses, quieter than a scrub
    default: return 0; // glide / tuck / air / hop — no sustained edge noise
  }
}

const clamp01 = (n: number): number => (n > 0 ? Math.min(n, 1) : 0);
const finite = (n: number): number => Number.isFinite(n) ? n : 0;
const safePan = (n: number): number => Math.max(-1, Math.min(1, finite(n)));

/** Read-only world motion and the camera's horizontal right basis. Wind flows
 *  toward (windX, windZ); sound arrives from the opposite, upwind direction. */
export interface WindAudioMotion {
  windX: number;
  windZ: number;
  velocityX: number;
  velocityZ: number;
  cameraRightX: number;
  cameraRightZ: number;
}

/** The sound of air relative to the skier, with gentle camera-relative stereo.
 *  A following wind reduces the rush; a headwind raises it. Environment and skier
 *  motion have separate pans so orbiting the camera never relocates the forest
 *  breeze to the player's yaw. Inputs are bounded before subtraction/dot products
 *  to keep malformed debug values out of AudioParams. */
export function windAudioForMotion(motion: WindAudioMotion, strength: number): {
  apparentSpeed: number; gain: number; frequency: number; pan: number; environmentalPan: number;
} {
  const bounded = (n: number) => Math.max(-1000, Math.min(1000, finite(n)));
  const wx = bounded(motion.windX), wz = bounded(motion.windZ);
  const ax = wx - bounded(motion.velocityX), az = wz - bounded(motion.velocityZ);
  const rightX = bounded(motion.cameraRightX), rightZ = bounded(motion.cameraRightZ);
  const rightLength = Math.hypot(rightX, rightZ);
  const apparentSpeed = Math.hypot(ax, az);
  const magnitude = Math.hypot(wx, wz);
  const panFrom = (x: number, z: number, length: number, width: number): number =>
    length > 1e-6 && rightLength > 1e-6
      ? safePan(-(x * rightX + z * rightZ) / (length * rightLength)) * width : 0;
  const st = clamp01(finite(strength));
  return {
    apparentSpeed,
    gain: windGainForField(apparentSpeed, st),
    frequency: 300 + clamp01(apparentSpeed / SPEED_REF) * 700 + st * 180,
    pan: panFrom(ax, az, apparentSpeed, 0.16),
    environmentalPan: panFrom(wx, wz, magnitude, 0.45),
  };
}

/** Motion-whoosh wind gain from the skier's own speed (0..~0.45): the air rushing past.
 *  This is the calm-field baseline — {@link windGainForField} reduces to exactly this when
 *  the wind is dead. Always at least WIND_BASE while a run is active so the slope never
 *  sounds dead; rises toward the top speed. */
export function windGainForSpeed(speed: number): number {
  const s = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  return WIND_BASE + clamp01(s / SPEED_REF) * WIND_SPEED_GAIN;
}

/** Full wind-bed gain (0..~0.61): the motion whoosh PLUS the ambient environmental wind
 *  from the shared Wind field (issue #253, PR5). `windStrength` is Wind.strength() (0..1,
 *  the normalized field magnitude, which already swings with gusts). A windy slope lifts
 *  the bed's floor so it hisses even at a standstill and swells as gusts pass through.
 *  Deliberately keyed on strength and NOT the raw gust factor: gust keeps oscillating in a
 *  dead-calm field (baseStrength = gustRange = 0) whereas strength collapses to 0, so this
 *  reduces EXACTLY to windGainForSpeed(speed) when there is no wind (the pre-#253 sound). */
export function windGainForField(speed: number, windStrength: number): number {
  const st = clamp01(Number.isFinite(windStrength) ? windStrength : 0);
  return windGainForSpeed(speed) + st * WIND_FIELD_GAIN;
}

/** Ski-edge swish gain (0..~0.3). Gated by technique and tapered to silence as the
 *  snowman slows, so a parked snowman makes no scraping noise. */
export function carveGainForTechnique(technique: string, speed: number): number {
  const s = Number.isFinite(speed) ? Math.max(0, speed) : 0;
  return techniqueEdge(technique) * clamp01(s / CARVE_SPEED_REF);
}

/** Avalanche rumble gain (0..AVAL_MAX_GAIN). Silent when inactive; otherwise grows
 *  as the closest boulder closes the distance behind the player. */
export function avalancheGainForDistance(active: boolean, distance: number): number {
  if (!active) return 0;
  const d = Number.isFinite(distance) ? distance : AVAL_FAR;
  const t = clamp01((AVAL_FAR - d) / (AVAL_FAR - AVAL_NEAR));
  return t * AVAL_MAX_GAIN;
}

/** Landing-thump peak gain (0..~0.7) from normalized impact speed. Returns 0 for
 *  trivial touchdowns so micro-bumps stay silent. */
export function landGainForForce(force: number): number {
  const f = Number.isFinite(force) ? force : 0;
  if (f < 0.12) return 0;
  return 0.18 + clamp01(f / 1.2) * 0.52;
}

/** Broad gust-wash gain (0..HOWL_MAX_GAIN) from the shared field's normalized strength
 *  (Wind.strength(), 0..1). Silent at/below HOWL_KNEE so a light breeze stays gentle,
 *  then ramps up as the wind builds. Because strength already pulses with the gust cycle,
 *  the wash naturally swells and eases with the gusts. Keyed on strength (NOT the raw gust,
 *  which keeps oscillating in a dead-calm field) so strength 0 → exactly 0: an unwindy run
 *  has no gust wash, matching the pre-#253 sound. NaN/negative-safe (treated as calm). */
export function howlGainForWind(windStrength: number): number {
  const st = clamp01(Number.isFinite(windStrength) ? windStrength : 0);
  if (st <= HOWL_KNEE) return 0;
  return ((st - HOWL_KNEE) / (1 - HOWL_KNEE)) * HOWL_MAX_GAIN;
}

/** Gust-wash centre frequency (Hz) from Wind.gust(): stronger gusts open the
 *  broad low band. The historical howl API name remains for compatibility. */
export function howlFreqForGust(gust: number): number {
  const g = clamp01(Number.isFinite(gust) ? gust : 0);
  return HOWL_FREQ_LO + g * (HOWL_FREQ_HI - HOWL_FREQ_LO);
}

/** Needle-rustle gain (0..RUSTLE_MAX_GAIN) from the shared field's normalized strength
 *  (Wind.strength(), 0..1) AND the forest proximity around the player (0..1, see
 *  forestProximityAt). The product gating means BOTH must be present: a windless glade
 *  and a windy open bowl are equally silent, so strength 0 or proximity 0 reduces
 *  exactly to the pre-existing soundscape. Keyed on strength (not the raw gust) for
 *  the same dead-calm-field reason as the howl. NaN/negative-safe. */
export function rustleGainForForest(windStrength: number, proximity: number): number {
  const st = clamp01(Number.isFinite(windStrength) ? windStrength : 0);
  const prox = clamp01(Number.isFinite(proximity) ? proximity : 0);
  if (st <= RUSTLE_KNEE || prox <= 0) return 0;
  return ((st - RUSTLE_KNEE) / (1 - RUSTLE_KNEE)) * prox * RUSTLE_MAX_GAIN;
}

/** Rustle brightness (bandpass centre, Hz) from the instantaneous gust factor: a gust
 *  pushing through the needles hisses brighter, easing back in the lull. NaN-safe. */
export function rustleFreqForGust(gust: number): number {
  const g = clamp01(Number.isFinite(gust) ? gust : 0);
  return RUSTLE_FREQ_LO + g * (RUSTLE_FREQ_HI - RUSTLE_FREQ_LO);
}

/** Snow-shed "whump" peak gain (0..SHED_MAX_GAIN) from the shedding tree's distance:
 *  full within SHED_NEAR, silent beyond SHED_FAR. NaN is treated as far (silent). */
export function shedGainForDistance(distance: number): number {
  const d = Number.isFinite(distance) ? Math.max(0, distance) : SHED_FAR;
  return clamp01((SHED_FAR - d) / (SHED_FAR - SHED_NEAR)) * SHED_MAX_GAIN;
}

/** One layer of the avalanche release cue: a filtered-noise burst or a swept tone. */
export interface ReleaseCrackLayer {
  kind: 'noise' | 'tone';
  /** Biquad type for a noise layer, oscillator type for a tone layer. */
  shape: BiquadFilterType | OscillatorType;
  /** Start / end frequency in Hz (filter cutoff or oscillator pitch). */
  from: number;
  to: number;
  /** Peak gain, 0..1 before the master. */
  peak: number;
  attack: number;
  decay: number;
  /** Filter Q (noise layers only). */
  q: number;
}

/**
 * The slab breaking: a sharp, bright CRACK (the fracture line racing across the
 * slope), the hard snap under it, the deep "whumpf" of the slab settling, and the
 * rumble that swells into the continuous avalanche bed. Pure data so the shape is
 * unit-tested headlessly; `Sfx.avalancheRelease()` plays it.
 */
export function releaseCrackLayers(): ReleaseCrackLayer[] {
  return [
    { kind: 'noise', shape: 'highpass', from: 2800, to: 900, peak: 0.5, attack: 0.002, decay: 0.09, q: 0.7 },
    { kind: 'noise', shape: 'bandpass', from: 1500, to: 480, peak: 0.42, attack: 0.003, decay: 0.17, q: 1.4 },
    { kind: 'tone', shape: 'sine', from: 78, to: 34, peak: 0.55, attack: 0.008, decay: 0.7, q: 0 },
    { kind: 'noise', shape: 'lowpass', from: 420, to: 120, peak: 0.4, attack: 0.06, decay: 1.1, q: 0.5 },
  ];
}

// --- Web Audio engine ----------------------------------------------------------
// Everything below is the live engine; it is entirely inert without an AudioContext.

interface NoiseBed {
  source: AudioBufferSourceNode;
  filter: BiquadFilterNode;
  gain: GainNode;
  panner: StereoPannerNode | null;
}

type WebAudioCtor = typeof AudioContext;

export const Sfx = (function() {
  let ctx: AudioContext | null = null;
  let master: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;
  let wind: NoiseBed | null = null;
  let carve: NoiseBed | null = null;
  let avalanche: NoiseBed | null = null;
  let howl: NoiseBed | null = null;
  let rustle: NoiseBed | null = null;
  let running = false;     // true between startRun/unlock and endRun (continuous bed live)
  let muted = false;
  let prefsLoaded = false;

  function getAudioCtor(): WebAudioCtor | null {
    if (typeof window === 'undefined') return null;
    const w = window as unknown as { AudioContext?: WebAudioCtor; webkitAudioContext?: WebAudioCtor };
    return w.AudioContext || w.webkitAudioContext || null;
  }

  function loadPreferences() {
    if (prefsLoaded) return;
    prefsLoaded = true;
    try {
      // Share the single mute preference with the background music (audio.ts).
      const stored = localStorage.getItem('snowgliderMuted');
      if (stored !== null) muted = stored === 'true';
    } catch { /* localStorage unavailable — keep default */ }
  }

  function automated(): boolean {
    if (typeof window === 'undefined') return true;
    return !!window.isTestMode ||
      (typeof navigator !== 'undefined' && !!navigator.webdriver);
  }

  function allowed(): boolean {
    if (!SFX_ENABLED) return false;
    if (typeof window === 'undefined') return false; // no DOM (Node) — stay inert
    // Mirror the debris / intro gate: off under automation unless explicitly opted in.
    if (automated() && !(window.testHooks && window.testHooks.sfxEnabled)) return false;
    return true;
  }

  function makeNoiseBuffer(context: AudioContext, seconds = 6): AudioBuffer {
    const len = Math.floor(context.sampleRate * seconds);
    const buf = context.createBuffer(1, len, context.sampleRate);
    const data = buf.getChannelData(0);
    // Audio initialization must not advance a seeded world/physics RNG. Each bed
    // starts at its own offset in this private six-second loop, avoiding correlated
    // filtering of one identical noise phase and an obvious two-second repeat.
    let state = 0x61756469;
    for (let i = 0; i < len; i++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      data[i] = (state >>> 0) / 0x80000000 - 1;
    }
    return buf;
  }

  // A looping filtered-noise bed whose gain we modulate per frame. Started once at
  // unlock and left running (gain at 0 = silent), so there is no start/stop latency.
  function makeBed(context: AudioContext, buf: AudioBuffer, dest: AudioNode,
                   type: BiquadFilterType, freq: number, q: number,
                   offset = 0, stereo = false): NoiseBed {
    const src = context.createBufferSource();
    src.buffer = buf;
    src.loop = true;
    const filter = context.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const gain = context.createGain();
    gain.gain.value = 0;
    src.connect(filter);
    filter.connect(gain);
    // StereoPannerNode is optional: older/Web Audio shims still get the full mono
    // mix. No positional-distance attenuation: this is air surrounding the rider.
    let panner: StereoPannerNode | null = null;
    if (stereo && typeof context.createStereoPanner === 'function') {
      panner = context.createStereoPanner();
      panner.pan.value = 0;
      gain.connect(panner);
      panner.connect(dest);
    } else {
      gain.connect(dest);
    }
    src.start(0, offset);
    return { source: src, filter, gain, panner };
  }

  function buildGraph(context: AudioContext) {
    master = context.createGain();
    master.gain.value = muted ? 0 : MASTER_GAIN;
    master.connect(context.destination);

    noiseBuffer = makeNoiseBuffer(context);
    wind = makeBed(context, noiseBuffer, master, 'lowpass', 500, 0.7, 0, true);
    carve = makeBed(context, noiseBuffer, master, 'bandpass', 2500, 0.8, 0.79);
    avalanche = makeBed(context, noiseBuffer, master, 'lowpass', 110, 0.6, 1.67);
    howl = makeBed(context, noiseBuffer, master, 'bandpass', HOWL_FREQ_LO, HOWL_Q, 2.91, true);
    // The forest rustle: a broad, bright bandpass → the needle hiss of wind through
    // conifers, gained by wind × forest proximity per frame (see updateForest).
    rustle = makeBed(context, noiseBuffer, master, 'bandpass', RUSTLE_FREQ_LO, 0.9, 4.37, true);
  }

  function rampTo(param: AudioParam, value: number, tau = RAMP_TAU) {
    if (!ctx) return;
    param.setTargetAtTime(finite(value), ctx.currentTime, tau);
  }

  function clearGraph() {
    for (const bed of [wind, carve, avalanche, howl, rustle]) {
      if (!bed) continue;
      try { bed.source.stop(); } catch { /* already stopped */ }
      // Close still releases the graph if an older test shim lacks disconnect().
      for (const node of [bed.source, bed.filter, bed.gain, bed.panner]) {
        try { node?.disconnect(); } catch { /* unsupported shim */ }
      }
    }
    try { master?.disconnect(); } catch { /* unsupported shim */ }
    if (ctx) {
      try { ctx.close().catch(() => {}); } catch { /* already closed / unsupported */ }
    }
    ctx = null;
    master = null;
    noiseBuffer = null;
    wind = carve = avalanche = howl = rustle = null;
    running = false;
  }

  // --- one-shot helpers --------------------------------------------------------
  function envelopedGain(peak: number, attack: number, decay: number): GainNode {
    const g = ctx!.createGain();
    const t = ctx!.currentTime;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    return g;
  }

  function noiseBurst(type: BiquadFilterType, f0: number, f1: number,
                      peak: number, attack: number, decay: number, q: number) {
    if (!ctx || !master || !noiseBuffer) return;
    const t = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    const filter = ctx.createBiquadFilter();
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f0, t);
    filter.frequency.linearRampToValueAtTime(f1, t + attack + decay);
    const g = envelopedGain(peak, attack, decay);
    src.connect(filter);
    filter.connect(g);
    g.connect(master);
    src.start(t);
    src.stop(t + attack + decay + 0.05);
  }

  function tone(type: OscillatorType, f0: number, f1: number,
                peak: number, attack: number, decay: number, when = 0) {
    if (!ctx || !master) return;
    const t = ctx.currentTime + when;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t);
    if (f1 !== f0) osc.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t + attack + decay);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.linearRampToValueAtTime(peak, t + attack);
    g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
    osc.connect(g);
    g.connect(master);
    osc.start(t);
    osc.stop(t + attack + decay + 0.05);
  }

  return {
    isEnabled: () => SFX_ENABLED,

    // Create + resume the AudioContext and start the ambient bed. MUST be called from
    // a user-gesture handler (start/restart button) so mobile autoplay policy lets the
    // context run. Idempotent: builds the node graph once, then just resumes + ramps up.
    unlock: function() {
      if (!allowed()) return;
      loadPreferences();
      try {
        if (!ctx) {
          const Ctor = getAudioCtor();
          if (!Ctor) return;            // no Web Audio (Node/jsdom) — stay inert
          ctx = new Ctor();
          buildGraph(ctx);
        }
        if (ctx.state === 'suspended') ctx.resume().catch(() => {});
        if (!running) {
          // A replay starts centered even when the previous view was orbiting.
          for (const bed of [wind, howl, rustle]) {
            if (bed?.panner) rampTo(bed.panner.pan, 0, WIND_RAMP_TAU);
          }
        }
        running = true;
        // Bring the ambient wind bed up to its idle floor.
        if (wind) rampTo(wind.gain.gain, windGainForSpeed(0));
      } catch (e) {
        console.warn('[Sfx] unlock failed:', (e as Error).message);
        clearGraph();
      }
    },

    // Continuous skiing bed: apparent airflow when motion is provided, otherwise
    // the legacy speed/field mapping. `isInAir` silences the ground edge. Updating
    // muted beds is intentional: the master is silent, and unmute gets fresh wind.
    // Wind strength defaults to zero for existing callers.
    updateSkiing: function(speed: number, technique: string, isInAir: boolean,
                          windStrength = 0, motion?: WindAudioMotion) {
      if (!running || !ctx) return;
      if (wind) {
        const sound = motion ? windAudioForMotion(motion, windStrength) : null;
        rampTo(wind.gain.gain, sound?.gain ?? windGainForField(speed, windStrength), WIND_RAMP_TAU);
        rampTo(wind.filter.frequency, sound?.frequency ??
          (300 + clamp01(finite(speed) / SPEED_REF) * 700 + clamp01(finite(windStrength)) * 180), WIND_RAMP_TAU);
        if (wind.panner) rampTo(wind.panner.pan, sound?.pan ?? 0, WIND_RAMP_TAU);
      }
      if (carve) {
        const g = isInAir ? 0 : carveGainForTechnique(technique, speed);
        rampTo(carve.gain.gain, g);
      }
    },

    // Per-frame avalanche rumble. Pass the same (active, closestDistance) the effects
    // banner uses. No-op until unlocked.
    setAvalanche: function(active: boolean, distance: number) {
      if (!running || !ctx) return;
      if (avalanche) rampTo(avalanche.gain.gain, avalancheGainForDistance(active, distance));
    },

    // Broad gust turbulence: shared-field strength sets its gain and gust opens
    // the low band. Stereo follows the upwind source in the current camera frame.
    updateWindHowl: function(strength: number, gust: number, pan = 0) {
      if (!running || !ctx || !howl) return;
      rampTo(howl.gain.gain, howlGainForWind(strength), WIND_RAMP_TAU);
      rampTo(howl.filter.frequency, howlFreqForGust(gust), WIND_RAMP_TAU);
      if (howl.panner) rampTo(howl.panner.pan, safePan(pan), WIND_RAMP_TAU);
    },

    // Per-frame forest rustle (#253 Phase B): the needle hiss of wind moving through
    // the trees AROUND the player. `strength`/`gust` are the shared Wind field's
    // normalized samples; `proximity` is forestProximityAt(treePositions, x, z) — the
    // product gating keeps an open bowl silent at any wind and a glade silent in a
    // calm. Reads the field + positions only (never pos/velocity); no-op until
    // unlocked, like every bed.
    updateForest: function(strength: number, gust: number, proximity: number, pan = 0) {
      if (!running || !ctx || !rustle) return;
      rampTo(rustle.gain.gain, rustleGainForForest(strength, proximity), WIND_RAMP_TAU);
      rampTo(rustle.filter.frequency, rustleFreqForGust(gust), WIND_RAMP_TAU);
      if (rustle.panner) rampTo(rustle.panner.pan, safePan(pan), WIND_RAMP_TAU);
    },

    // One-shot: a gust just dumped a laden tree's snow nearby (tree-shed.ts). A soft
    // low "whump" — snow flumping onto snow — scaled by distance, with a small powdery
    // wash on top. Out-of-range sheds are silent (gain 0 skips the nodes entirely).
    treeShed: function(distance: number) {
      if (!running || !ctx || muted) return;
      const peak = shedGainForDistance(distance);
      if (peak <= 0) return;
      tone('sine', 95, 42, peak * 0.6, 0.01, 0.28);
      noiseBurst('lowpass', 650, 220, peak, 0.02, 0.4, 0.6);
    },

    // One-shot: the avalanche slab just broke (main-loop, on the release edge). The
    // crack + whumpf from releaseCrackLayers(); the continuous rumble (setAvalanche)
    // takes over from its tail.
    avalancheRelease: function() {
      if (!running || !ctx || muted) return;
      for (const layer of releaseCrackLayers()) {
        if (layer.kind === 'tone') {
          tone(layer.shape as OscillatorType, layer.from, layer.to, layer.peak, layer.attack, layer.decay);
        } else {
          noiseBurst(layer.shape as BiquadFilterType, layer.from, layer.to, layer.peak, layer.attack, layer.decay, layer.q);
        }
      }
    },

    // One-shot: snowman leaves the ground. A short upward-sweeping whoosh.
    jump: function() {
      if (!running || !ctx || muted) return;
      noiseBurst('bandpass', 600, 1900, 0.35, 0.02, 0.22, 1.2);
    },

    // One-shot: snowman touches down. A low thump + snow-compression puff scaled by
    // normalized impact speed (force). Trivial touchdowns are silent.
    // `quality` (JP-5, optional — absent/null keeps the legacy thump byte-identical,
    // which is what auto-jump/hop landings pass): a graded manual-jump landing layers
    // a grade cue on top — CLEAN gets a crisp rising stomp ping, SKETCHY a longer
    // skidding wash. 'wipeout' plays nothing extra here (endRun('crash') owns it).
    land: function(force: number, quality?: 'clean' | 'ok' | 'sketchy' | 'wipeout' | null) {
      if (!running || !ctx || muted) return;
      const peak = landGainForForce(force);
      if (peak <= 0) return;
      tone('sine', 120, 55, peak, 0.005, 0.18);
      noiseBurst('lowpass', 900, 400, peak * 0.6, 0.005, 0.14, 0.7);
      if (quality === 'clean') {
        tone('triangle', 880, 1318, peak * 0.22, 0.005, 0.12);
      } else if (quality === 'sketchy') {
        noiseBurst('bandpass', 520, 240, peak * 0.5, 0.01, 0.32, 0.9);
      }
    },

    // End of a run: silence the continuous beds and play the outcome cue. 'finish' is
    // a rising 3-note chime; 'crash' is a heavier wipeout whoomph (trees/rocks/fall/
    // avalanche burial all share it — the avalanche rumble already set the scene).
    endRun: function(outcome: 'finish' | 'crash') {
      if (!ctx) { running = false; return; }
      running = false;
      if (wind) rampTo(wind.gain.gain, 0);
      if (carve) rampTo(carve.gain.gain, 0);
      if (avalanche) rampTo(avalanche.gain.gain, 0);
      if (howl) rampTo(howl.gain.gain, 0);
      if (rustle) rampTo(rustle.gain.gain, 0);
      if (muted) return;
      if (outcome === 'finish') {
        // C5 – E5 – G5 arpeggio.
        tone('triangle', 523.25, 523.25, 0.3, 0.01, 0.30, 0.00);
        tone('triangle', 659.25, 659.25, 0.3, 0.01, 0.30, 0.12);
        tone('triangle', 783.99, 783.99, 0.3, 0.01, 0.40, 0.24);
      } else {
        tone('sine', 90, 40, 0.5, 0.005, 0.45);
        noiseBurst('lowpass', 1200, 200, 0.5, 0.005, 0.40, 0.5);
      }
    },

    // Mute/unmute (driven by the shared mute button via audio.ts). Silences the whole
    // SFX bus; continuous beds keep running underneath so unmute is instant.
    setMuted: function(value: boolean) {
      // An explicit live choice wins even when persisting it failed. Do not let
      // the first unlock reload an older saved preference over the welcome UI.
      prefsLoaded = true;
      muted = value;
      if (master && ctx) master.gain.setTargetAtTime(value ? 0 : MASTER_GAIN, ctx.currentTime, 0.02);
    },

    isMuted: () => muted,

    // Stop every bed and CLOSE the AudioContext (dispose-audit teardown / dev-HMR). The
    // context + node graph are module-level and the wind/edge beds loop forever, so
    // without this they keep playing after disposeGame. close() releases the hardware
    // context; dropping the node handles lets a later unlock() rebuild the graph on a
    // fresh context. Idempotent and inert if never unlocked.
    teardown: function() {
      clearGraph();
    },

    // For tests / diagnostics. `active` reflects whether the context is live.
    getStatus: function() {
      return {
        enabled: SFX_ENABLED,
        active: !!ctx,
        running,
        muted,
        contextState: ctx ? ctx.state : 'none'
      };
    }
  };
})();
