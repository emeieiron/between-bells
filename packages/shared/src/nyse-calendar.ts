import type { ClosureWindow, MarketClockState, MarketRegime, SessionType } from './types.js';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function fmtDate(y: number, m: number, d: number): string {
  return `${String(y).padStart(4, '0')}-${pad2(m)}-${pad2(d)}`;
}

/** Anonymous Gregorian Easter Computus -> returns [month (1-12), day]. */
function computeEasterMonthDay(year: number): [number, number] {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return [month, day];
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): string {
  const firstDow = new Date(Date.UTC(year, month - 1, 1, 12)).getUTCDay();
  const offset = (weekday - firstDow + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  return fmtDate(year, month, day);
}

function lastWeekdayOfMonth(year: number, month: number, weekday: number): string {
  const lastDay = new Date(Date.UTC(year, month, 0, 12));
  const diff = (lastDay.getUTCDay() - weekday + 7) % 7;
  return fmtDate(year, month, lastDay.getUTCDate() - diff);
}

/** NYSE Rule 7.2 observed holiday adjustment (Sat -> Fri, Sun -> Mon; Jan 1 Sat not observed Fri Dec 31). */
function observedFixedHoliday(year: number, month: number, day: number, skipPrevYearFriday = false): string | null {
  const dt = new Date(Date.UTC(year, month - 1, day, 12));
  const dow = dt.getUTCDay();
  if (dow === 6) {
    if (skipPrevYearFriday) return null;
    const prev = new Date(Date.UTC(year, month - 1, day - 1, 12));
    return fmtDate(prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate());
  }
  if (dow === 0) {
    const next = new Date(Date.UTC(year, month - 1, day + 1, 12));
    return fmtDate(next.getUTCFullYear(), next.getUTCMonth() + 1, next.getUTCDate());
  }
  return fmtDate(year, month, day);
}

const holidayCache = new Map<number, Set<string>>();
const earlyCloseCache = new Map<number, Set<string>>();

/**
 * Algorithmic NYSE / Nasdaq Full-Day Market Holidays for any year (Rule 7.2).
 * Includes Good Friday, observed Sat/Sun dates, and Juneteenth (since 2022).
 */
export function getNyseHolidaysForYear(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;

  const set = new Set<string>();
  const add = (d: string | null) => {
    if (d) set.add(d);
  };

  add(observedFixedHoliday(year, 1, 1, true)); // New Year's Day
  set.add(nthWeekdayOfMonth(year, 1, 1, 3)); // MLK Jr. Day (3rd Mon Jan)
  set.add(nthWeekdayOfMonth(year, 2, 1, 3)); // Washington's Birthday (3rd Mon Feb)

  const [em, ed] = computeEasterMonthDay(year);
  const gf = new Date(Date.UTC(year, em - 1, ed - 2, 12));
  set.add(fmtDate(gf.getUTCFullYear(), gf.getUTCMonth() + 1, gf.getUTCDate())); // Good Friday

  set.add(lastWeekdayOfMonth(year, 5, 1)); // Memorial Day (last Mon May)
  if (year >= 2022) add(observedFixedHoliday(year, 6, 19)); // Juneteenth
  add(observedFixedHoliday(year, 7, 4)); // Independence Day
  set.add(nthWeekdayOfMonth(year, 9, 1, 1)); // Labor Day (1st Mon Sep)
  set.add(nthWeekdayOfMonth(year, 11, 4, 4)); // Thanksgiving (4th Thu Nov)
  add(observedFixedHoliday(year, 12, 25)); // Christmas Day

  holidayCache.set(year, set);
  return set;
}

/**
 * Algorithmic NYSE / Nasdaq 13:00 ET Early-Close Days for any year:
 * - Day after Thanksgiving (Black Friday)
 * - July 3 (when weekday & not a full holiday)
 * - Christmas Eve Dec 24 (when weekday & not a full holiday)
 */
export function getNyseEarlyClosesForYear(year: number): Set<string> {
  const cached = earlyCloseCache.get(year);
  if (cached) return cached;

  const holidays = getNyseHolidaysForYear(year);
  const set = new Set<string>();

  // Black Friday: day after 4th Thursday of November
  const tg = nthWeekdayOfMonth(year, 11, 4, 4);
  const [, , tgDay] = tg.split('-').map(Number);
  set.add(fmtDate(year, 11, tgDay + 1));

  // July 3 early close if Mon–Fri and not already observed July 4 holiday
  const jul3 = fmtDate(year, 7, 3);
  const jul3Dow = new Date(Date.UTC(year, 6, 3, 12)).getUTCDay();
  if (jul3Dow >= 1 && jul3Dow <= 5 && !holidays.has(jul3)) {
    set.add(jul3);
  }

  // Christmas Eve Dec 24 early close if Mon–Fri and not already observed Christmas holiday
  const dec24 = fmtDate(year, 12, 24);
  const dec24Dow = new Date(Date.UTC(year, 11, 24, 12)).getUTCDay();
  if (dec24Dow >= 1 && dec24Dow <= 5 && !holidays.has(dec24)) {
    set.add(dec24);
  }

  earlyCloseCache.set(year, set);
  return set;
}

// Preserved exports for backwards compatibility
export const NYSE_HOLIDAYS_2026 = getNyseHolidaysForYear(2026);
export const NYSE_EARLY_CLOSES_2026 = getNyseEarlyClosesForYear(2026);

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
  const year = Number(dateStr.slice(0, 4));
  if (getNyseHolidaysForYear(year).has(dateStr)) return false;
  return true;
}

export function getMarketCloseHour(dateStr: string): number {
  const year = Number(dateStr.slice(0, 4));
  return getNyseEarlyClosesForYear(year).has(dateStr) ? 13 : 16;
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

  // True Dark Window (BOTH Wall St extended-hours AND CME ES/NQ equity futures closed):
  // - Regular weeknight overnight (Mon–Thu): CME futures are open all night -> NO true dark window (0-width).
  // - Mid-week single-day holiday (e.g. Thanksgiving Wed -> Fri): CME equity futures halt 13:00–18:00 ET on holiday.
  // - Weekend / Holiday Weekend (Fri or Thu-before-Good-Friday -> Mon/Tue): after-hours close through upcoming Sunday 18:00 ET!
  let darkStartTs = closeTs;
  let darkEndTs = closeTs;

  if (sessionType === 'overnight') {
    darkStartTs = closeTs;
    darkEndTs = closeTs;
  } else if (sessionType === 'holiday') {
    const holidayDate = addCalendarDays(closeDate, 1);
    darkStartTs = nyDateTimeToUnix(holidayDate, 13, 0, 0);
    darkEndTs = nyDateTimeToUnix(holidayDate, 18, 0, 0);
  } else {
    const afterHoursEndHour = closeHour === 13 ? 17 : 20;
    darkStartTs = nyDateTimeToUnix(closeDate, afterHoursEndHour, 0, 0);
    // Walk forward from closeDate to the upcoming Sunday strictly before openDate
    let cursor = addCalendarDays(closeDate, 1);
    let sundayDate: string | null = null;
    while (cursor < openDate) {
      if (dayOfWeekForDateStr(cursor) === 0) {
        sundayDate = cursor;
        break;
      }
      cursor = addCalendarDays(cursor, 1);
    }
    darkEndTs = sundayDate
      ? nyDateTimeToUnix(sundayDate, 18, 0, 0)
      : nyDateTimeToUnix(openDate, 4, 0, 0);
  }

  const openLabel = formatShortDate(openDate);
  let label: string;
  if (closeDate.endsWith('-11-27') || (closeHour === 13 && closeDate.slice(5, 7) === '11')) {
    label = `${openLabel} Open · Black Friday Wknd`;
  } else if (sessionType === 'holiday' && closeDate.slice(5, 7) === '11') {
    label = `${openLabel} Open · Thanksgiving`;
  } else if (sessionType === 'holiday') {
    label = `${openLabel} Open · Mid-Week Holiday`;
  } else if (sessionType === 'holiday_weekend') {
    label = `${openLabel} Open · Holiday Weekend`;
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

  // Non-trading day (Saturday, Sunday, or Weekday NYSE Holiday)
  // Saturday: CME equity futures closed all day
  if (ny.dayOfWeek === 6) return 'TRUE_DARK';
  // Sunday: CME equity index futures reopen 18:00 ET
  if (ny.dayOfWeek === 0) {
    return mins >= 18 * 60 ? 'FUTURES_OPEN' : 'TRUE_DARK';
  }
  // Weekday NYSE holiday (e.g. MLK Mon, Thanksgiving Thu): CME futures trade until 13:00 ET halt, reopen 18:00 ET
  if (mins >= 13 * 60 && mins < 18 * 60) return 'TRUE_DARK';
  return 'FUTURES_OPEN';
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
