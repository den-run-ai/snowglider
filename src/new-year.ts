import { isTestModeSearch } from './test-mode.js';

// One two-day event, using the same Pacific midnights for visitors everywhere.
// Both dates are in PST. It must never repeat in subsequent years.
const START = Date.parse('2026-12-31T00:00:00-08:00');
const END = Date.parse('2027-01-02T00:00:00-08:00');

/** Whether the New Year scenery is in season, independent of the daily-run date. */
export function isNewYear(now: number): boolean {
  return now >= START && now < END;
}

/** Keep an open tab in sync at midnight without polling the wall clock per frame. */
export function watchNewYear(change: (active: boolean) => void): () => void {
  // Standard automation keeps the ordinary scenery, as it does for the intro.
  if (typeof window === 'undefined' || window.navigator.webdriver ||
      isTestModeSearch(window.location.search)) return () => {};

  let timer: number | undefined;
  let previous: boolean | undefined;
  function stop() {
    if (timer !== undefined) window.clearTimeout(timer);
    window.removeEventListener('pageshow', sync);
    window.document.removeEventListener('visibilitychange', sync);
  }
  function sync() {
    if (timer !== undefined) window.clearTimeout(timer);
    const now = Date.now();
    const active = isNewYear(now);
    if (previous !== active) change(active);
    previous = active;
    if (now >= END) {
      stop();
      return;
    }
    const delay = (now < START ? START : END) - now;
    timer = window.setTimeout(sync, Math.min(delay, 0x7fffffff));
  }
  // iOS can suspend the timeout while the page sits in the back-forward cache.
  window.addEventListener('pageshow', sync);
  window.document.addEventListener('visibilitychange', sync);
  sync();
  return stop;
}
