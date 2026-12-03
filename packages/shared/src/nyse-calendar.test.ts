import { describe, expect, it } from 'vitest';
import {
  getClosureWindowForCloseDate,
  getMarketClockState,
  getMarketRegimeAt,
  isTradingDay,
  nyDateTimeToUnix,
} from './nyse-calendar.js';

describe('NYSE Calendar (2026)', () => {
  it('recognizes Thanksgiving mid-week holiday and Black Friday early-close weekend separately', () => {
    expect(isTradingDay('2026-11-26')).toBe(false);
    expect(isTradingDay('2026-11-27')).toBe(true);

    // Wed 16:00 ET -> Fri 09:30 ET = 41.5 hours (mid-week holiday, NOT lumped with 68.5h weekend)
    const tg = getClosureWindowForCloseDate('2026-11-25');
    expect(tg.openDate).toBe('2026-11-27');
    expect(tg.sessionType).toBe('holiday');
    expect(tg.durationHours).toBe(41.5);

    const bf = getClosureWindowForCloseDate('2026-11-27');
    expect(bf.openDate).toBe('2026-11-30');
    expect(bf.sessionType).toBe('holiday_weekend');
    // Fri 13:00 ET -> Mon 09:30 ET = 68.5 hours
    expect(bf.durationHours).toBe(68.5);
  });

  it('computes exact 65.5h weekend window for Dec 4 -> Dec 7 2026', () => {
    const wknd = getClosureWindowForCloseDate('2026-12-04');
    expect(wknd.openDate).toBe('2026-12-07');
    expect(wknd.sessionType).toBe('weekend');
    expect(wknd.durationHours).toBe(65.5);
  });

  it('computes exact 17.5h overnight window for Dec 2 -> Dec 3 2026 with zero True Dark span', () => {
    const ovn = getClosureWindowForCloseDate('2026-12-02');
    expect(ovn.openDate).toBe('2026-12-03');
    expect(ovn.sessionType).toBe('overnight');
    expect(ovn.durationHours).toBe(17.5);
    // CME futures remain open Mon-Thu nights -> no True Dark window where futures are closed
    expect(ovn.darkEndTs).toBe(ovn.darkStartTs);
  });

  it('handles 2027+ holidays algorithmically (New Year 2027, MLK 3-day weekend, Good Friday)', () => {
    // 2027-01-01 is Friday New Year's Day -> 2026-12-31 -> 2027-01-04 (89.5h holiday weekend)
    expect(isTradingDay('2027-01-01')).toBe(false);
    const ny27 = getClosureWindowForCloseDate('2026-12-31');
    expect(ny27.openDate).toBe('2027-01-04');
    expect(ny27.sessionType).toBe('holiday_weekend');
    expect(ny27.durationHours).toBe(89.5);
    // True Dark ends Sunday 2027-01-03 18:00 ET (when CME futures open)
    expect(ny27.darkEndTs).toBe(nyDateTimeToUnix('2027-01-03', 18, 0, 0));

    // MLK 3-day weekend: Fri 2027-01-15 -> Tue 2027-01-19 (Mon Jan 18 closed)
    // True Dark MUST still end Sunday 2027-01-17 18:00 ET (NOT Tue 04:00 ET!)
    expect(isTradingDay('2027-01-18')).toBe(false);
    const mlk = getClosureWindowForCloseDate('2027-01-15');
    expect(mlk.openDate).toBe('2027-01-19');
    expect(mlk.sessionType).toBe('holiday_weekend');
    expect(mlk.darkEndTs).toBe(nyDateTimeToUnix('2027-01-17', 18, 0, 0));

    // Good Friday 2027 = 2027-03-26
    expect(isTradingDay('2027-03-26')).toBe(false);
    // Weekday holiday morning has CME futures open, afternoon halt is True Dark
    expect(getMarketRegimeAt(nyDateTimeToUnix('2027-01-18', 10, 0))).toBe('FUTURES_OPEN');
    expect(getMarketRegimeAt(nyDateTimeToUnix('2027-01-18', 15, 0))).toBe('TRUE_DARK');
  });

  it('distinguishes REGULAR_HOURS, AFTER_HOURS, TRUE_DARK, FUTURES_OPEN, PRE_MARKET', () => {
    expect(getMarketRegimeAt(nyDateTimeToUnix('2026-12-04', 14, 0))).toBe('REGULAR_HOURS');
    expect(getMarketRegimeAt(nyDateTimeToUnix('2026-12-04', 17, 30))).toBe('AFTER_HOURS');
    expect(getMarketRegimeAt(nyDateTimeToUnix('2026-12-05', 15, 0))).toBe('TRUE_DARK');
    expect(getMarketRegimeAt(nyDateTimeToUnix('2026-12-06', 19, 0))).toBe('FUTURES_OPEN');
    expect(getMarketRegimeAt(nyDateTimeToUnix('2026-12-07', 6, 30))).toBe('PRE_MARKET');
    expect(getMarketRegimeAt(nyDateTimeToUnix('2026-12-07', 9, 30))).toBe('REGULAR_HOURS');
  });

  it('reports activeClosure during Sunday night and null during regular hours', () => {
    const sunState = getMarketClockState(nyDateTimeToUnix('2026-12-06', 20, 0));
    expect(sunState.isClosed).toBe(true);
    expect(sunState.isWeekend).toBe(true);
    expect(sunState.activeClosure?.sessionId).toBe('2026-12-04');
    expect(sunState.nextBellLabel).toBe('NYSE OPEN');

    const monState = getMarketClockState(nyDateTimeToUnix('2026-12-07', 11, 0));
    expect(monState.isClosed).toBe(false);
    expect(monState.activeClosure).toBeNull();
    expect(monState.lastCompletedClosure.sessionId).toBe('2026-12-04');
    expect(monState.nextBellLabel).toBe('NYSE CLOSE');
  });
});
