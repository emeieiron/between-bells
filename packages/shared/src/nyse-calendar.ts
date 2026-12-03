import type { ClosureWindow, MarketClockState, MarketRegime, SessionType } from './types.js';

// Official 2026 NYSE / Nasdaq Full-Day Market Holidays (YYYY-MM-DD in America/New_York)
export const NYSE_HOLIDAYS_2026 = new Set<string>([
  '2026-01-01', // New Year's Day
  '2026-01-19', // MLK Jr. Day
  '2026-02-16', // Washington's Birthday
  '2026-04-03', // Good Friday
  '2026-05-25', // Memorial Day
  '2026-06-19', // Juneteenth
  '2026-07-03', // Independence Day (Observed)
  '2026-09-07', // Labor Day
  '2026-11-26', // Thanksgiving Day
  '2026-12-25', // Christmas Day
]);

// Official 2026 NYSE / Nasdaq Early-Close Days (13:00 ET)
export const NYSE_EARLY_CLOSES_2026 = new Set<string>([
  '2026-11-27', // Day After Thanksgiving (Black Friday)
  '2026-12-24', // Christmas Eve
]);

const NY_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  weekday: 'short',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export interface NyParts {
  year: number;
  month: number;
  day: number;
  dateStr: string;
  dayOfWeek: number; // 0 = Sun, 6 = Sat
  hour: number;
  minute: number;
  second: number;
}

export function getNyParts(unixSec: number): NyParts {
  const parts = NY_FORMATTER.formatToParts(new Date(unixSec * 1000));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '0';
  const year = Number(get('year'));
  const month = Number(get('month'));
  const day = Number(get('day'));
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;
  const minute = Number(get('minute'));
  const second = Number(get('second'));
  const dayOfWeek = WEEKDAY_MAP[get('weekday')] ?? 0;
  const dateStr = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, dateStr, dayOfWeek, hour, minute, second };
}

/**
 * Converts a wall-clock date + time in America/New_York into exact Unix seconds.
 * DST-safe via iterative Intl verification (handles EST UTC-5 and EDT UTC-4 without hardcoding).
 */
export function nyDateTimeToUnix(
  dateStr: string,
  hour: number,
  minute = 0,
  second = 0
): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  // Start with UTC guess shifted by +5h (EST)
  let guess = Math.floor(Date.UTC(y, m - 1, d, hour + 5, minute, second) / 1000);
  for (let i = 0; i < 4; i++) {
    const p = getNyParts(guess);
    const actualMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    const targetMs = Date.UTC(y, m - 1, d, hour, minute, second);
    const diffSec = Math.round((targetMs - actualMs) / 1000);
    if (diffSec === 0) break;
    guess += diffSec;
  }
  return guess;
}

export function addCalendarDays(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays, 12, 0, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

export function dayOfWeekForDateStr(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 12, 0, 0)).getUTCDay();
}

export function isTradingDay(dateStr: string): boolean {
  const dow = dayOfWeekForDateStr(dateStr);
  if (dow === 0 || dow === 6) return false;
  if (NYSE_HOLIDAYS_2026.has(dateStr)) return false;
  return true;
}

export function getMarketCloseHour(dateStr: string): number {
  return NYSE_EARLY_CLOSES_2026.has(dateStr) ? 13 : 16;
}

export function getPreviousTradingDay(dateStr: string): string {
  let cursor = addCalendarDays(dateStr, -1);
  while (!isTradingDay(cursor)) {
    cursor = addCalendarDays(cursor, -1);
  }
  return cursor;
}

export function getNextTradingDay(dateStr: string): string {
  let cursor = addCalendarDays(dateStr, 1);
  while (!isTradingDay(cursor)) {
    cursor = addCalendarDays(cursor, 1);
  }
  return cursor;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function formatShortDate(dateStr: string): string {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${SHORT_MONTHS[m - 1]} ${d}`;
}

/**
 * Given a trading day's close date (YYYY-MM-DD in ET), returns the exact closure window
 * from that day's official close until the next trading day's 09:30 ET open.
 */
export function getClosureWindowForCloseDate(closeDate: string): ClosureWindow {
  const openDate = getNextTradingDay(closeDate);
  const closeHour = getMarketCloseHour(closeDate);
  const closeTs = nyDateTimeToUnix(closeDate, closeHour, 0, 0);
  const openTs = nyDateTimeToUnix(openDate, 9, 30, 0);
  const durationHours = Number(((openTs - closeTs) / 3600).toFixed(2));

  let sessionType: SessionType = 'overnight';
  if (durationHours >= 68) {
    sessionType = 'holiday_weekend';
  } else if (durationHours >= 48) {
    sessionType = 'weekend';
  } else if (durationHours >= 36) {
    sessionType = 'holiday';
  }

  // Dark window: after-hours ends at 20:00 ET (17:00 ET on early close days)
  // Futures reopen Sunday 18:00 ET (for weekends) or overnight pre-market starts 04:00 ET
  const afterHoursEndHour = closeHour === 13 ? 17 : 20;
  const darkStartTs = nyDateTimeToUnix(closeDate, afterHoursEndHour, 0, 0);
  let darkEndTs: number;
  if (sessionType === 'overnight') {
    darkEndTs = nyDateTimeToUnix(openDate, 4, 0, 0);
  } else {
    // Sunday 18:00 ET right before CME equity index futures reopen (or openDate 04:00 ET for mid-week holiday)
    const dayBeforeOpen = addCalendarDays(openDate, -1);
    const prevDow = dayOfWeekForDateStr(dayBeforeOpen);
    if (prevDow === 0) {
      darkEndTs = nyDateTimeToUnix(dayBeforeOpen, 18, 0, 0);
    } else {
      darkEndTs = nyDateTimeToUnix(openDate, 4, 0, 0);
    }
  }

  const openLabel = formatShortDate(openDate);
  let label: string;
  if (closeDate === '2026-11-27') {
    label = `${openLabel} Open · Black Friday Wknd`;
  } else if (closeDate === '2026-11-25') {
    label = `${openLabel} Open · Thanksgiving`;
  } else if (sessionType === 'holiday_weekend') {
    label = `${openLabel} Open · Holiday Closure`;
  } else if (sessionType === 'weekend') {
    label = `${openLabel} Open · Weekend`;
  } else {
    label = `${openLabel} Open · Overnight`;
  }

  return {
    sessionId: closeDate,
    sessionType,
    label,
    closeDate,
    openDate,
    closeTs,
    openTs,
    darkStartTs,
    darkEndTs,
    durationHours,
  };
}

export function getMarketRegimeAt(unixSec: number): MarketRegime {
  const ny = getNyParts(unixSec);
  const mins = ny.hour * 60 + ny.minute;

  if (isTradingDay(ny.dateStr)) {
    const closeHour = getMarketCloseHour(ny.dateStr);
    const closeMins = closeHour * 60;
    const afterHoursEndMins = (closeHour === 13 ? 17 : 20) * 60;

    if (mins >= 9 * 60 + 30 && mins < closeMins) return 'REGULAR_HOURS';
    if (mins >= 4 * 60 && mins < 9 * 60 + 30) return 'PRE_MARKET';
    if (mins >= closeMins && mins < afterHoursEndMins) return 'AFTER_HOURS';
    // Late evening / early morning before 04:00 ET on a trading day: CME futures are open Sun 18:00 -> Fri 17:00
    if (ny.dayOfWeek === 5 && mins >= afterHoursEndMins) return 'TRUE_DARK';
    return 'FUTURES_OPEN';
  }

  // Non-trading day (Saturday, Sunday, or NYSE Holiday)
  // CME equity index futures open Sunday 18:00 ET
  if (ny.dayOfWeek === 0 && mins >= 18 * 60) {
    return 'FUTURES_OPEN';
  }
  return 'TRUE_DARK';
}

export function getMarketClockState(nowUnixSec = Math.floor(Date.now() / 1000)): MarketClockState {
  const ny = getNyParts(nowUnixSec);
  const regime = getMarketRegimeAt(nowUnixSec);
  const isClosed = regime !== 'REGULAR_HOURS';
  const mins = ny.hour * 60 + ny.minute;

  let activeClosure: ClosureWindow | null = null;
  let lastCompletedClosure: ClosureWindow;
  let nextBellTs: number;
  let nextBellLabel: 'NYSE OPEN' | 'NYSE CLOSE';

  if (isTradingDay(ny.dateStr)) {
    const closeHour = getMarketCloseHour(ny.dateStr);
    const todayOpenTs = nyDateTimeToUnix(ny.dateStr, 9, 30, 0);
    const todayCloseTs = nyDateTimeToUnix(ny.dateStr, closeHour, 0, 0);

    if (nowUnixSec < todayOpenTs) {
      // Currently in the closure that started on the previous trading day
      const prevCloseDate = getPreviousTradingDay(ny.dateStr);
      activeClosure = getClosureWindowForCloseDate(prevCloseDate);
      lastCompletedClosure = getClosureWindowForCloseDate(getPreviousTradingDay(prevCloseDate));
      nextBellTs = todayOpenTs;
      nextBellLabel = 'NYSE OPEN';
    } else if (nowUnixSec < todayCloseTs) {
      // Regular trading hours
      activeClosure = null;
      lastCompletedClosure = getClosureWindowForCloseDate(getPreviousTradingDay(ny.dateStr));
      nextBellTs = todayCloseTs;
      nextBellLabel = 'NYSE CLOSE';
    } else {
      // After today's close
      activeClosure = getClosureWindowForCloseDate(ny.dateStr);
      lastCompletedClosure = getClosureWindowForCloseDate(getPreviousTradingDay(ny.dateStr));
      nextBellTs = activeClosure.openTs;
      nextBellLabel = 'NYSE OPEN';
    }
  } else {
    // Weekend or Holiday
    const prevCloseDate = getPreviousTradingDay(ny.dateStr);
    activeClosure = getClosureWindowForCloseDate(prevCloseDate);
    lastCompletedClosure = getClosureWindowForCloseDate(getPreviousTradingDay(prevCloseDate));
    nextBellTs = activeClosure.openTs;
    nextBellLabel = 'NYSE OPEN';
  }

  const isWeekend =
    activeClosure !== null &&
    (activeClosure.sessionType === 'weekend' ||
      activeClosure.sessionType === 'holiday_weekend' ||
      activeClosure.sessionType === 'holiday');

  const nyTimeLabel = `${String(ny.hour).padStart(2, '0')}:${String(ny.minute).padStart(2, '0')}:${String(ny.second).padStart(2, '0')} ET`;

  return {
    nowTs: nowUnixSec,
    nyDate: ny.dateStr,
    nyTimeLabel,
    regime,
    isClosed,
    isWeekend,
    nextBellTs,
    nextBellLabel,
    secondsToNextBell: Math.max(0, nextBellTs - nowUnixSec),
    activeClosure,
    lastCompletedClosure,
  };
}

/**
 * Returns regional circadian market activity windows (inspired by Borjigin & He Fig. 1).
 * Uses UTC hour bands corresponding to Tokyo/HK/SG (Asia), London/Frankfurt (Europe), and NY (US)
 * active daylight/trading hours so circadian liquidity waves are legible even across weekends.
 */
export function getGlobalSessionWindows(unixSec: number): {
  asiaOpen: boolean;
  europeOpen: boolean;
  usOpen: boolean;
} {
  const dt = new Date(unixSec * 1000);
  const utcHour = dt.getUTCHours() + dt.getUTCMinutes() / 60;
  return {
    // Tokyo/SG/HK core daylight trading window: 00:00 - 08:00 UTC
    asiaOpen: utcHour >= 0 && utcHour < 8,
    // London/Frankfurt core window: 07:00 - 16:30 UTC
    europeOpen: utcHour >= 7 && utcHour < 16.5,
    // New York core window: 13:30 - 21:00 UTC
    usOpen: utcHour >= 13.5 && utcHour < 21,
  };
}
