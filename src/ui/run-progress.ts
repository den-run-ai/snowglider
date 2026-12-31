import { CourseModule } from '../course.js';
import { readDailyBest } from '../daily-records.js';
import { getDailyChallenge } from '../daily-session.js';
import type { Difficulty } from '../difficulty.js';
import { readLocalBest } from '../offline/offline-store.js';
import { CANONICAL_WORLD_SEED, getRunStamp } from '../run-context.js';

function coachingTip(reason: string): string {
  if (/avalanche/i.test(reason)) return 'Tuck on clear stretches to stay ahead of the avalanche.';
  if (/landing|wipeout/i.test(reason)) return 'Slow down before the jump for a softer landing.';
  if (/tree/i.test(reason)) return 'Turn early to clear the trees.';
  if (/cabin/i.test(reason)) return 'Keep to the open lane between the cabins.';
  if (/rock/i.test(reason)) return 'Brake early to steer around rocks.';
  if (/off the mountain|terrain/i.test(reason)) return 'Turn back toward the gates before you reach the edge.';
  return 'Tap left or right for a quick turn toward the next gate.';
}

/** Device-only distance milestones. A saved time already proves a finish,
 * including for people who completed the mountain before progress was tracked. */
function updateBest(tier: Difficulty, percent: number): string {
  const stamp = getRunStamp();
  const daily = getDailyChallenge();
  if (daily) {
    if (!stamp.practice || daily.difficulty !== tier || daily.seed !== stamp.seed ||
        daily.physicsVersion !== stamp.physicsVersion || daily.nonce !== stamp.nonce) return '';
  } else if (stamp.practice || stamp.seed !== CANONICAL_WORLD_SEED) {
    return '';
  }
  const key = `snowgliderProgress_${daily?.id ?? `v${stamp.physicsVersion}_${tier}`}`;
  try {
    if ((daily ? readDailyBest(daily) : readLocalBest(tier)) !== null) return 'Best 100%';
    // An unreadable value must not be overwritten with a potentially lower mark.
    const raw = localStorage.getItem(key);
    const best = raw !== null && /^(?:[1-9]\d?|100)$/.test(raw) ? Number(raw) : 0;
    if (percent <= best) return best ? `Best ${best}%` : '';
    localStorage.setItem(key, String(percent));
    return 'New best!';
  } catch {
    return '';
  }
}

/** Record every eligible result. Successful finishes have their own panel. */
export function buildRunProgress(
  tier: Difficulty, reason: string, finished: boolean, timingCompromised: boolean, z?: number,
): HTMLElement | null {
  const { fraction, checkpoints, total } = CourseModule.getProgress(z);
  // An obstacle can win the outcome on the step that crossed the finish line.
  const percent = finished ? 100 : Math.min(99, Math.floor(fraction * 100));
  const best = timingCompromised ? '' : updateBest(tier, percent);
  if (finished) return null;

  const root = document.createElement('section');
  root.id = 'runProgress';
  root.setAttribute('aria-label', 'Run progress');
  const summary = document.createElement('div');
  summary.className = 'run-progress-summary';
  const distance = document.createElement('strong');
  distance.textContent = `${percent}% down`;
  const gates = document.createElement('span');
  if (CourseModule.dailyStars) {
    gates.className = 'daily-stars';
    gates.textContent = `Daily ${CourseModule.dailyStars}`;
  } else {
    gates.textContent = `${checkpoints}/${total} checkpoints`;
  }
  summary.append(distance, gates);
  if (best) {
    const record = document.createElement('span');
    record.className = 'run-progress-best';
    record.textContent = best;
    summary.append(record);
  }

  const meter = document.createElement('progress');
  meter.max = 100;
  meter.value = percent;
  meter.setAttribute('aria-label', 'Course completed');
  const tip = document.createElement('p');
  tip.className = 'run-progress-tip';
  tip.textContent = tier === 'bunny' && checkpoints === 0 && /tree/i.test(reason)
    ? 'Try a short tap, then release before the next turn.'
    : coachingTip(reason);
  root.append(summary, meter, tip);
  return root;
}
