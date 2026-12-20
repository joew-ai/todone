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

/** Adds one calendar day to a date-only value without assuming a 24-hour local interval. */
export function nextCalendarDate(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('Invalid local date.');
  const [year, month, day] = date.split('-').map(Number);
  const next = new Date(Date.UTC(year!, month! - 1, day! + 1));
  if (!Number.isFinite(next.getTime())) throw new Error('Invalid local date.');
  return next.toISOString().slice(0, 10);
}
