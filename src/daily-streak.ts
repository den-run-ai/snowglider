// Only store the end and length of this device's streak. A daily best alone
// cannot prove the day it was earned: older invitations are always playable.
const STREAK_KEY = 'snowgliderDailyStreak';

interface DailyStreak {
  day: number;
  days: number;
}

function parseStreak(raw: string | null, today: number): DailyStreak | null {
  if (raw === null) return null;
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return null; }
  if (!value || typeof value !== 'object') return null;
  const { day, days } = value as Partial<DailyStreak>;
  if (typeof day !== 'number' || (day !== today && day !== today - 1)
    || typeof days !== 'number' || !Number.isSafeInteger(days) || days < 1 || days > day + 1) return null;
  return { day, days };
}

/**
 * Today's eligible finish extends yesterday's streak once across all tiers.
 * Return null when storage fails, without overwriting an unread record.
 */
export function dailyStreak(today: number, finishedToday: boolean): { days: number; done: boolean } | null {
  try {
    const previous = parseStreak(localStorage.getItem(STREAK_KEY), today);
    if (previous?.day === today) return { days: previous.days, done: true };
    const days = previous?.days ?? 0;
    if (!finishedToday) return { days, done: false };
    localStorage.setItem(STREAK_KEY, JSON.stringify({ day: today, days: days + 1 }));
    return { days: days + 1, done: true };
  } catch {
    return null;
  }
}

/** The streak as it stands today, without changing it. Zero when it is broken,
 * absent or unreadable. */
export function currentDailyStreak(today: number): number {
  try {
    return parseStreak(localStorage.getItem(STREAK_KEY), today)?.days ?? 0;
  } catch {
    return 0;
  }
}
