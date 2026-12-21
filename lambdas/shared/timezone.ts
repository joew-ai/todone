import { RecurrenceFrequency } from '../../shared/todoContract';

/** Returns whether a value is a runtime-supported IANA timezone identifier. */
export function isSupportedIanaTimezone(timezone: string): boolean {
  if (!timezone || !timezone.includes('/')) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format();
    return true;
  } catch {
    return false;
  }
}

const localDateFormatters = new Map<string, Intl.DateTimeFormat>();

/** Returns the household-local calendar date (YYYY-MM-DD) for an instant. */
export function householdLocalDate(now: Date, timezone: string): string {
  let formatter = localDateFormatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    localDateFormatters.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((candidate) => candidate.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function parseCalendarDate(date: string): [number, number, number] {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid local date.');
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const check = utcDate(year, month - 1, day);
  if (
    !Number.isFinite(check.getTime()) ||
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day
  )
    throw new Error('Invalid local date.');
  return [year, month, day];
}

function utcDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

function formatCalendarDate(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/** Adds a calendar-day offset to a date-only value without assuming a 24-hour local interval. */
export function addCalendarDays(date: string, days: number): string {
  if (!Number.isInteger(days)) throw new Error('Invalid calendar-day offset.');
  const [year, month, day] = parseCalendarDate(date);
  return formatCalendarDate(utcDate(year, month - 1, day + days));
}

/** Adds one calendar day to a date-only value without assuming a 24-hour local interval. */
export function nextCalendarDate(date: string): string {
  return addCalendarDays(date, 1);
}

/** Returns 0 (Sunday) through 6 (Saturday) for a date-only value. */
export function calendarWeekday(date: string): number {
  const [year, month, day] = parseCalendarDate(date);
  return utcDate(year, month - 1, day).getUTCDay();
}

/** Returns the household-local Sunday start date for the week containing a local date. */
export function weeklyPeriodStart(date: string): string {
  return addCalendarDays(date, -calendarWeekday(date));
}

/** Returns the household-local YYYY-MM month key for a local date. */
export function monthlyPeriodKey(date: string): string {
  parseCalendarDate(date);
  return date.slice(0, 7);
}

/** Returns the last calendar day number for a YYYY-MM month key. */
export function daysInMonth(monthKey: string): number {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(monthKey) || monthKey.startsWith('0000'))
    throw new Error('Invalid month key.');
  const [year, month] = monthKey.split('-').map(Number) as [number, number];
  return utcDate(year, month, 0).getUTCDate();
}

/** Returns the configured monthly due day clamped independently to that month's last day. */
export function monthlyDueDate(monthKey: string, dayOfMonth: number): string {
  if (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31)
    throw new Error('Invalid day of month.');
  const day = Math.min(dayOfMonth, daysInMonth(monthKey));
  return `${monthKey}-${String(day).padStart(2, '0')}`;
}

/** Returns a weekly round's selected due weekday date within its Sunday-start week. */
export function weeklyDueDate(sundayStart: string, weekday: number): string {
  if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) throw new Error('Invalid weekday.');
  if (calendarWeekday(sundayStart) !== 0) throw new Error('Weekly round key must start on Sunday.');
  return addCalendarDays(sundayStart, weekday);
}

export interface RecurrenceSchedule {
  frequency?: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
}

/** Returns the cadence-specific round key for a household-local date. */
export function recurrenceRoundKey(frequency: RecurrenceFrequency, localDate: string): string {
  if (frequency === RecurrenceFrequency.daily) {
    parseCalendarDate(localDate);
    return localDate;
  }
  if (frequency === RecurrenceFrequency.weekly) return weeklyPeriodStart(localDate);
  return monthlyPeriodKey(localDate);
}

/** Resolves the due date for a cadence round from its template schedule. */
export function recurrenceDueDate(
  frequency: RecurrenceFrequency,
  roundKey: string,
  schedule: RecurrenceSchedule,
): string {
  if (frequency === RecurrenceFrequency.daily) {
    parseCalendarDate(roundKey);
    return roundKey;
  }
  if (frequency === RecurrenceFrequency.weekly) {
    if (schedule.weekday === undefined) throw new Error('Weekly schedule requires weekday.');
    return weeklyDueDate(roundKey, schedule.weekday);
  }
  if (schedule.dayOfMonth === undefined) throw new Error('Monthly schedule requires dayOfMonth.');
  return monthlyDueDate(roundKey, schedule.dayOfMonth);
}

/** Returns the next legal boundary at which a newly created or cadence-changed template starts. */
export function nextRecurrenceBoundary(frequency: RecurrenceFrequency, localDate: string): string {
  if (frequency === RecurrenceFrequency.daily) return nextCalendarDate(localDate);
  if (frequency === RecurrenceFrequency.weekly) {
    const weekday = calendarWeekday(localDate);
    // Creation during an already-started week waits for the next Sunday, even on Sunday.
    return addCalendarDays(localDate, weekday === 0 ? 7 : 7 - weekday);
  }
  const monthKey = monthlyPeriodKey(localDate);
  const [year, month] = monthKey.split('-').map(Number) as [number, number];
  const next = utcDate(year, month, 1);
  return `${String(next.getUTCFullYear()).padStart(4, '0')}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** Returns the first new-cadence boundary on or after a date-only value. */
export function recurrenceBoundaryOnOrAfter(frequency: RecurrenceFrequency, date: string): string {
  parseCalendarDate(date);
  if (frequency === RecurrenceFrequency.daily) return date;
  if (frequency === RecurrenceFrequency.weekly) {
    const weekday = calendarWeekday(date);
    return addCalendarDays(date, weekday === 0 ? 0 : 7 - weekday);
  }
  const [year, month, day] = parseCalendarDate(date);
  if (day === 1) return date;
  const next = utcDate(year, month, 1);
  return `${String(next.getUTCFullYear()).padStart(4, '0')}-${String(next.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

/** Returns whether a generated round's entire cadence period has ended before localToday. */
export function recurrencePeriodEnded(
  frequency: RecurrenceFrequency,
  roundKey: string,
  localToday: string,
): boolean {
  parseCalendarDate(localToday);
  if (frequency === RecurrenceFrequency.daily) return localToday > roundKey;
  if (frequency === RecurrenceFrequency.weekly) {
    if (calendarWeekday(roundKey) !== 0) throw new Error('Weekly round key must start on Sunday.');
    return localToday > addCalendarDays(roundKey, 6);
  }
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(roundKey) || roundKey.startsWith('0000'))
    throw new Error('Invalid month key.');
  return localToday.slice(0, 7) > roundKey;
}
