import { RecurrenceFrequency, type TodoRecurrenceFields } from '../../shared/todoContract';
import type { RecurrenceTemplate } from '../../shared/recurrenceContract';
import { messages } from '../i18n/messages';

const copy = messages.routines;
const todoCopy = messages.todos;
const dateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const monthFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  year: 'numeric',
});

/** Formats a date-only value without shifting it to the device timezone. */
export function formatCalendarDate(date: string): string {
  return dateFormat.format(new Date(date + 'T00:00:00Z'));
}

/** Returns the household-local calendar date for an instant, falling back to UTC. */
export function householdLocalDate(now: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const part = (type: Intl.DateTimeFormatPartTypes) =>
      parts.find((candidate) => candidate.type === type)!.value;
    return `${part('year')}-${part('month')}-${part('day')}`;
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function weekdayName(weekday: number): string {
  return copy.weekdays[weekday] ?? copy.weekdays[0]!;
}

export function frequencyLabel(frequency: RecurrenceFrequency): string {
  if (frequency === RecurrenceFrequency.weekly) return copy.frequencyWeekly;
  if (frequency === RecurrenceFrequency.monthly) return copy.frequencyMonthly;
  return copy.frequencyDaily;
}

export function frequencyHelp(frequency: RecurrenceFrequency): string {
  if (frequency === RecurrenceFrequency.weekly) return copy.scheduleHelpWeekly;
  if (frequency === RecurrenceFrequency.monthly) return copy.scheduleHelpMonthly;
  return copy.scheduleHelpDaily;
}

export function nextBoundaryText(frequency: RecurrenceFrequency): string {
  if (frequency === RecurrenceFrequency.weekly) return copy.startsNextBoundaryWeekly;
  if (frequency === RecurrenceFrequency.monthly) return copy.startsNextBoundaryMonthly;
  return copy.startsNextBoundaryDaily;
}

export function templateScheduleText(template: RecurrenceTemplate): string {
  const starts = formatCalendarDate(template.startsOn);
  const frequency = template.frequency ?? RecurrenceFrequency.daily;
  if (frequency === RecurrenceFrequency.weekly) {
    return copy.scheduleWeekly
      .replace('{weekday}', () => weekdayName(template.weekday ?? 0))
      .replace('{date}', () => starts);
  }
  if (frequency === RecurrenceFrequency.monthly) {
    const day = template.dayOfMonth ?? 1;
    const templateCopy = day > 28 ? copy.scheduleMonthlyClamped : copy.scheduleMonthly;
    return templateCopy.replace('{day}', () => String(day)).replace('{date}', () => starts);
  }
  return copy.scheduleDaily.replace('{date}', () => starts);
}

export function generatedRecurrenceText(
  todo: Pick<
    TodoRecurrenceFields,
    'templateId' | 'roundDate' | 'frequency' | 'detachedFromRollover'
  >,
): string {
  if (!todo.templateId || !todo.roundDate) return '';
  const frequency = todo.frequency ?? RecurrenceFrequency.daily;
  if (todo.detachedFromRollover) {
    if (frequency === RecurrenceFrequency.weekly) return todoCopy.recurrenceDetachedWeekly;
    if (frequency === RecurrenceFrequency.monthly) return todoCopy.recurrenceDetachedMonthly;
    return todoCopy.recurrenceDetachedDaily;
  }
  if (frequency === RecurrenceFrequency.monthly) {
    const month = monthFormat.format(new Date(todo.roundDate + '-01T00:00:00Z'));
    return todoCopy.recurrenceMonthly.replace('{month}', () => month);
  }
  const date = dateFormat.format(new Date(todo.roundDate + 'T00:00:00Z'));
  if (frequency === RecurrenceFrequency.weekly)
    return todoCopy.recurrenceWeekly.replace('{date}', () => date);
  return todoCopy.recurrenceDaily.replace('{date}', () => date);
}
