import * as THREE from 'three';

// Keep the menu independent of scene code. Loading the orchestrator after
// the menu paints brings in its gameplay dependencies, and the menu itself
// already imports audio and sound effects for the first user gesture.
import { watchNewYear } from './new-year.js';
import { initServiceWorker } from './pwa/register-sw.js';
import { showUpdatePrompt } from './pwa/update-ui.js';

/** Revision of the three.js build pulled from npm and bundled by Vite. */
export const BUNDLED_THREE_REVISION = THREE.REVISION;

if (typeof window !== 'undefined') {
  const stopWatching = watchNewYear(active => document.documentElement.classList.toggle('new-year', active));
  if (import.meta.hot) import.meta.hot.dispose(stopWatching);

  window.__SNOWGLIDER_BUNDLE__ = {
    threeRevision: THREE.REVISION
  };

  // The loader invokes this after the menu paints. A queued Play preserves
  // the gesture even if the game module or its detailed forest is still loading.
  window.__loadSnowGliderOrchestrator = () => import('./snowglider.js');

  // Rock review gallery (issue #385 PR 1): `?gallery=rocks` swaps the deferred
  // orchestrator import for the gallery module, so the page boots the real scene
  // pipeline (same setupScene, lights, terrain, sky) laid out with the fixed rock
  // samples instead of starting the game. A review harness only — the
  // script-loader awaits whichever module this hook returns, so the game never
  // double-boots on a gallery page. Lazy: the gallery chunk loads only here.
  if (/[?&]gallery=rocks\b/.test(window.location.search)) {
    window.__loadSnowGliderOrchestrator = () =>
      import('./visual/rock-gallery.js').then(async (m) => {
        await m.initRockGallery();
        return m;
      });
  }

  // Register the offline service worker (issue #358, PR 3). Self-gating: it no-ops
  // under ?test= / auth.html / insecure origins and runs the ?sw=reset hatch instead
  // of registering when asked. A waiting update surfaces the "New version available"
  // banner only on a safe (start) screen; sw.ts never activates a new bundle mid-run.
  initServiceWorker({ onUpdateReady: (apply) => showUpdatePrompt(apply) });
}

console.log(`[snowglider] bundled three.js r${THREE.REVISION}`);
