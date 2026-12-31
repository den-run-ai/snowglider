import { buildDailyChallengeUrl, createDailyChallenge, utcDayString } from '../daily-challenge.js';
import type { DailyBestResult } from '../daily-records.js';
import { getDailyChallenge } from '../daily-session.js';
import { dailyStreak } from '../daily-streak.js';
import { getDifficultyConfig, type Difficulty } from '../difficulty.js';

const DAY_MS = 86_400_000;

function countdown(now: number): string {
  const seconds = Math.ceil((DAY_MS - now % DAY_MS) / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map(part => String(part).padStart(2, '0')).join(':');
}

function streakCopy(day: number, finishedToday: boolean): string {
  const streak = dailyStreak(day, finishedToday);
  if (!streak) return 'Streak unavailable on this device';
  if (!streak.days) return 'Finish today to start a streak';
  return `${streak.days}-day streak · ${streak.done ? 'Come back tomorrow' : 'Finish today to keep it'}`;
}

/** Show today's challenge without changing the world or target locked to Replay. */
export function createDailyReturn(
  tier: Difficulty,
  result: DailyBestResult | null,
  onPlay?: (url: string, tier: Difficulty) => void,
) {
  const played = getDailyChallenge();
  const element = document.createElement('section');
  element.id = 'dailyReturn';
  const title = document.createElement('strong');
  title.textContent = 'Daily Mountain';
  const streak = document.createElement('span');
  streak.className = 'daily-streak';
  const timer = document.createElement('span');
  timer.className = 'daily-countdown';
  timer.setAttribute('role', 'timer');
  const link = document.createElement('a');
  link.id = 'playDailyMountain';
  element.append(title, streak, timer, link);

  let shownDay: number | undefined;
  let selected = tier;

  function refresh() {
    const now = Date.now();
    const day = Math.floor(now / DAY_MS);
    timer.textContent = `New in ${countdown(now)}`;
    if (day === shownDay) return;

    // Only the original result can count, never a timer tick, a new picker
    // selection, a friend's target or a finish on a previous day's invitation.
    const finishedToday = shownDay === undefined && played?.day === day && played.difficulty === tier
      && result !== null && result.status !== 'ineligible';
    streak.textContent = streakCopy(day, finishedToday);
    shownDay = day;
    updateLink(now);
  }

  function updateLink(now: number) {
    if (!['http:', 'https:'].includes(window.location.protocol)) {
      link.hidden = true;
      return;
    }
    const challenge = createDailyChallenge(utcDayString(now), selected);
    // The ordinary replay button already offers today's course in this case.
    link.hidden = played?.day === challenge.day;
    link.dataset.difficulty = selected;
    link.textContent = `Play ${getDifficultyConfig(selected).label}`;
    link.setAttribute('aria-label', `${link.textContent} on today's Daily Mountain, ${challenge.name}`);
    link.href = buildDailyChallengeUrl(challenge, window.location.href);
  }

  function play(event: MouseEvent) {
    refresh();
    if (!onPlay || link.hidden || event.defaultPrevented || event.button !== 0
      || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    onPlay(link.href, selected);
  }

  refresh();
  // Recompute from the clock after background throttling, including a click
  // before the first post-midnight timer callback.
  const interval = window.setInterval(refresh, 1000);
  link.addEventListener('click', play);
  document.addEventListener('visibilitychange', refresh);
  return {
    element,
    setTier(next: Difficulty) {
      selected = next;
      updateLink(Date.now());
    },
    dispose() {
      window.clearInterval(interval);
      link.removeEventListener('click', play);
      document.removeEventListener('visibilitychange', refresh);
      element.remove();
    },
  };
}
