// Shared, lightweight startup state. The menu can subscribe before Three.js is
// ready, and background failures stay inline until the player asks to start.
import { graphicsUnavailable, showFatalErrorOverlay } from '../ui/fatal-error-overlay.js';

export type StartupStage = 'loading' | 'building' | 'warming' | 'ready' | 'error';
export interface StartupStatus {
  readonly stage: StartupStage;
  readonly error?: unknown;
  readonly reason?: 'context-lost';
}

let status: StartupStatus = { stage: 'loading' };
const listeners = new Set<(status: StartupStatus) => void>();

export function getStartupStatus(): StartupStatus { return status; }

/** Immediately publishes the current state, then each real milestone. */
export function subscribeStartupStatus(listener: (status: StartupStatus) => void): () => void {
  listeners.add(listener);
  listener(status);
  return () => { listeners.delete(listener); };
}

export function setStartupStatus(stage: StartupStage, error?: unknown, reason?: 'context-lost'): void {
  status = stage === 'error' ? { stage, error, ...(reason ? { reason } : {}) } : { stage };
  for (const listener of listeners) listener(status);
}

export type StartupFailureCause = 'startup_no_graphics' | 'startup_load_failed' | 'startup_error';

// Chrome, Firefox and Safari each word a failed module import differently. The
// last three come from Vite's preloader and this page's own script loader.
const LOAD_FAILED = /dynamically imported module|Importing a module script failed|Unable to preload|Failed to load script|loader unavailable/i;

/** Name why startup failed. The three causes need different responses: a browser
 * without WebGL, a file that did not load, or an error in the game's own code.
 * A lost context has its own `graphics_lost` marker, so it gets no name here. */
export function startupFailureCause(failure: StartupStatus): StartupFailureCause | null {
  if (failure.stage !== 'error' || failure.reason === 'context-lost') return null;
  const error = failure.error;
  if (graphicsUnavailable(error)) return 'startup_no_graphics';
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return LOAD_FAILED.test(message) ? 'startup_load_failed' : 'startup_error';
}

/** Use from the Start action; speculative background loading never opens a modal. */
export function showStartupError(): boolean {
  if (status.stage !== 'error') return false;
  showFatalErrorOverlay(status.error, status.reason ? { reason: status.reason } : {});
  return true;
}
