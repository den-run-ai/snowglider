// effects.ts - Drama and "juice" effects for SnowGlider
//
// Two responsibilities:
//   1. Avalanche telegraphing: one compact warning strip (alert label, a "distance
//      behind you" danger meter and the distance) plus camera shake tied to
//      proximity, so a threat from behind is felt and not just discovered. There is
//      no screen tint: the slide itself is in frame (camera-avalanche.ts), and a red
//      wash over white snow read as a pink colour fault and discoloured the HUD.
//   2. General game feel: speed-based field-of-view (widens at speed) and a shared
//      camera-shake channel that other systems (e.g. hard landings) can poke.
//
// The camera is never modified directly inside camera.js. Instead the animation loop
// asks this module for a per-frame shake offset, applies it for the render, and reverts
// it, so the camera manager's own smoothing is never fed its own shake.
//
// Phase 2.6 (issue #84): converted off the classic global model. `EffectsModule`
// is now `export`ed instead of being a bare script global. This module uses no
// three.js (it only pokes a camera object handed to it), so there is no
// `import * as THREE`. It is loaded into the page through the bundle entry
// (src/main.js) and imported directly by snowglider.js.
//
// Phase 3.1 (issue #84): renamed `.js` -> `.ts`. The `@ts-check` pragma is gone
// (implied for a real `.ts` file) and the previously inferred shapes are now real
// `interface` declarations (the lazily-built UI handles, the per-frame shake
// offset, and the minimal camera surface `tickCamera` pokes). Behaviour is
// unchanged — every edit is type-only/erasable, so esbuild (Vite) and Node's
// native type-stripping both run it exactly as before.

/** Per-frame camera shake offset returned by {@link EffectsModule.tickCamera}. */
import { cosmeticRandom } from './run-context.js';
import { announceGameStatus } from './ui/accessibility.js';

export interface ShakeOffset {
  x: number;
  y: number;
  z: number;
}

/**
 * Minimal camera surface `tickCamera` reads/writes. Satisfied by a real
 * `THREE.PerspectiveCamera` (the live game) and by the plain object the headless
 * DOM smoke test hands in.
 */
export interface ShakeCamera {
  fov: number;
  updateProjectionMatrix(): void;
  position: { x: number; y: number; z: number };
}

/** Lazily-built avalanche-warning DOM overlay (one strip). */
interface EffectsUI {
  banner: HTMLDivElement;
  bannerLabel: HTMLSpanElement;
  meterWrap: HTMLDivElement;
  meterFill: HTMLDivElement;
  meterLabelR: HTMLSpanElement;
}

/** Alert copy for the warning strip: short, so the strip stays narrow. */
export function avalancheWarningLabel(distance: number, nearDistance: number): string {
  return distance < nearDistance ? '⚠ RIGHT BEHIND YOU' : '⚠ AVALANCHE';
}

export const EffectsModule = (function () {
  'use strict';

  const BASE_FOV = 75;
  const MAX_FOV = 88;            // at high speed
  const FOV_SPEED_REF = 28;      // speed (units/s) that maps to MAX_FOV
  const WARN_NEAR = 9;           // distance (units) considered "very close"
  const WARN_FAR = 70;           // distance at/above which the meter reads empty

  const reduceMotion = typeof window !== 'undefined' &&
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let ui: EffectsUI | null = null;
  let shake = 0;        // current shake intensity (decays over time)
  let proximityShake = 0; // sustained shake from avalanche proximity
  let avalancheAnnounced = false;
  let currentFov = BASE_FOV;

  function buildUI() {
    if (ui) return;

    // One compact warning strip: [alert label][danger meter][distance]. It replaces a
    // tall red banner with a separate meter under it. With the camera looking along
    // travel the lane ahead runs up the middle of the screen, so whatever sits at the
    // top centre covers part of it: the strip is a third of the old height, and it is
    // a dark HUD panel rather than a solid red block over the next gate.
    const banner = document.createElement('div');
    banner.id = 'avalancheBanner';
    banner.hidden = true;
    Object.assign(banner.style, {
      zIndex: '902', alignItems: 'center', gap: '6px',
      padding: '4px 10px 4px 4px', borderRadius: '9px', boxSizing: 'border-box',
      width: '100%', pointerEvents: 'none',
      background: 'rgba(16,24,36,0.78)', color: '#fff', fontFamily: 'Arial, sans-serif',
      boxShadow: '0 2px 10px rgba(0,0,0,0.35)'
    });
    const bannerLabel = document.createElement('span');
    Object.assign(bannerLabel.style, {
      padding: '3px 5px', borderRadius: '6px', background: 'rgba(200,30,30,0.92)',
      fontWeight: '800'
    });
    bannerLabel.textContent = avalancheWarningLabel(Infinity, 0);
    banner.appendChild(bannerLabel);

    // Danger meter: how close the slide is behind you.
    const meterWrap = document.createElement('div');
    meterWrap.id = 'avalancheMeter';
    Object.assign(meterWrap.style, {
      width: '96px', minWidth: '24px', height: '8px', borderRadius: '5px',
      background: 'rgba(255,255,255,0.2)', overflow: 'hidden'
    });
    const meterFill = document.createElement('div');
    Object.assign(meterFill.style, {
      width: '0%', height: '100%', borderRadius: '5px',
      background: 'linear-gradient(90deg,#fdcb6e,#e17055,#d63031)',
      transition: reduceMotion ? 'none' : 'width 0.12s linear'
    });
    meterWrap.appendChild(meterFill);
    banner.appendChild(meterWrap);

    const meterLabelR = document.createElement('span');
    Object.assign(meterLabelR.style, {
      fontSize: '12px', fontWeight: '700', minWidth: '68px', textAlign: 'right'
    });
    meterLabelR.textContent = '';
    banner.appendChild(meterLabelR);
    // Flow below the controls in the left HUD so the strip clears Stats
    // on phones and leaves the next gate visible in the centre of the run.
    (document.getElementById?.('hudLeft') ?? document.body).appendChild(banner);

    ui = { banner, bannerLabel, meterWrap, meterFill, meterLabelR };
  }

  function init() {
    buildUI();
    reset();
  }

  // Called each frame with the live avalanche state.
  //   active:   whether the avalanche is currently bearing down
  //   distance: closest boulder distance to the player (units); Infinity if none
  function updateAvalanche(active: boolean, distance: number) {
    if (!ui) return;

    if (!active || !isFinite(distance)) {
      if (!ui.banner.hidden) ui.banner.hidden = true;
      proximityShake = 0;
      return;
    }

    if (ui.banner.hidden) ui.banner.hidden = false;
    if (!avalancheAnnounced) {
      avalancheAnnounced = true;
      announceGameStatus('Avalanche behind you. Keep skiing!');
    }

    // Map distance -> danger in [0,1] (closer == higher).
    const danger = Math.max(0, Math.min(1, (WARN_FAR - distance) / (WARN_FAR - WARN_NEAR)));
    ui.meterFill.style.width = `${(danger * 100).toFixed(0)}%`;
    ui.meterLabelR.textContent = `${Math.max(0, distance).toFixed(0)} m behind`;

    // Shake scales with danger; it only really bites when close. Keep it subtle:
    // enough to feel the threat from behind, but low enough that it doesn't fight
    // the player's steering. The slide in frame, the strip and the rumble carry the
    // telegraphing; nothing tints the scene or the HUD.
    proximityShake = reduceMotion ? 0 : danger * danger * 0.25;

    // Change the alert copy when it's almost on top of you.
    ui.bannerLabel.textContent = avalancheWarningLabel(distance, WARN_NEAR + 6);
  }

  // Other systems can request a one-off shake impulse (e.g. a hard landing).
  function addShake(amount: number) {
    if (reduceMotion) return;
    shake = Math.min(2.5, shake + amount);
  }

  // Per-frame camera treatment. Returns the shake offset that was applied so the
  // caller can revert it after rendering.
  function tickCamera(camera: ShakeCamera, dt: number, speed: number): ShakeOffset {
    // Speed-based FOV (smoothed). A zooming FOV is itself camera motion, so honor
    // prefers-reduced-motion by pinning to the base FOV and skipping the zoom.
    if (reduceMotion) {
      currentFov = BASE_FOV;
    } else {
      const targetFov = BASE_FOV + (MAX_FOV - BASE_FOV) * Math.min(1, Math.max(0, speed / FOV_SPEED_REF));
      currentFov += (targetFov - currentFov) * Math.min(1, dt * 3);
    }
    if (Math.abs(camera.fov - currentFov) > 0.05) {
      camera.fov = currentFov;
      camera.updateProjectionMatrix();
    }

    // Decay transient shake
    shake = Math.max(0, shake - dt * 4);
    const intensity = Math.max(shake, proximityShake);
    if (intensity <= 0.0001) return { x: 0, y: 0, z: 0 };

    const offset = {
      x: (cosmeticRandom('cameraEffects') - 0.5) * intensity,
      y: (cosmeticRandom('cameraEffects') - 0.5) * intensity,
      z: (cosmeticRandom('cameraEffects') - 0.5) * intensity * 0.5
    };
    camera.position.x += offset.x;
    camera.position.y += offset.y;
    camera.position.z += offset.z;
    return offset;
  }

  function reset() {
    avalancheAnnounced = false;
    shake = 0;
    proximityShake = 0;
    currentFov = BASE_FOV;
    if (ui) ui.banner.hidden = true;
  }

  // Remove the avalanche-warning DOM and reset transient state (dispose-audit teardown
  // / dev-HMR). buildUI appends a strip to the HUD. Without
  // this it lingers over the host page after disposeGame. Idempotent; init() rebuilds.
  function teardown() {
    avalancheAnnounced = false;
    if (ui) {
      ui.banner.remove(); // the meter and labels are its children
      ui = null;
    }
    shake = 0;
    proximityShake = 0;
    currentFov = BASE_FOV;
  }

  return { init, updateAvalanche, addShake, tickCamera, reset, teardown };
})();

// EffectsModule is imported directly by snowglider.js (issue #84).
