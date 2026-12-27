import type { FirebaseApp } from 'firebase/app';
import { analyticsBuildId, isAutomatedClient, shouldCollectAnalytics } from './analytics-env.js';
import type { Difficulty } from './difficulty.js';

export interface RunPerformance {
  startMs: number;
  activeMs: number;
  droppedMs: number;
  maxFrameMs: number;
  intervals: number;
  difficulty: Difficulty;
  compromised: boolean;
}

let scheduled = false;

// The SDK attaches the page URL to custom traces and strips the query string.
// Allow only the game entry points and decline URLs with fragment data.
function canTrace(): boolean {
  const { hostname, pathname, hash } = window.location;
  return shouldCollectAnalytics(hostname) && !isAutomatedClient() && !hash &&
    (pathname === '/' || pathname === '/index.html');
}

/** Only the public game loads the optional SDK. Never await it during auth or
 * play, and retain at most the last complete sample while the CDN is slow. */
export function scheduleRunPerformance(app: FirebaseApp, bridge: FirebaseModulesApi): void {
  try {
    if (scheduled || !canTrace() || !document.getElementById('startGameButton')) return;
    scheduled = true;
    let pending: RunPerformance | undefined;
    bridge.recordRunPerformance = sample => { pending = sample; };
    const load = async () => {
      try {
        const { initializePerformance, trace } = await import('https://www.gstatic.com/firebasejs/11.5.0/firebase-performance.js');
        if (!canTrace()) {
          delete bridge.recordRunPerformance;
          return;
        }
        // Automatic network traces can contain signed-in players' avatar paths.
        // Opt in only to the explicit run trace, from the first SDK call.
        const perf = initializePerformance(app, {
          instrumentationEnabled: false,
          dataCollectionEnabled: true,
        });
        bridge.recordRunPerformance = sample => {
          try {
            if (!canTrace() || !(sample.activeMs > 0) || !Number.isFinite(sample.startMs)) return;
            trace(perf, 'snowglider_run').record(sample.startMs, sample.activeMs, {
              metrics: {
                dropped_ms: Math.round(sample.droppedMs),
                max_frame_ms: Math.round(sample.maxFrameMs),
                frame_intervals: sample.intervals,
              },
              attributes: {
                app_build: analyticsBuildId(),
                difficulty: sample.difficulty,
                timing_compromised: String(sample.compromised),
              },
            });
          } catch { /* A rejected trace must not affect the result screen. */ }
        };
        if (pending) bridge.recordRunPerformance(pending);
      } catch {
        delete bridge.recordRunPerformance;
      } finally {
        pending = undefined;
      }
    };
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(() => { void load(); }, { timeout: 3000 });
    } else window.setTimeout(() => { void load(); }, 0);
  } catch { /* A restricted browser can still use auth, scores and Analytics. */ }
}
