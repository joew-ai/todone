import type { CapabilityKey } from './authorizationCapabilities';
import { RecurrenceFrequency, TodoApi, isValidDueDate, type TodoLabelOption } from './todoContract';

export { RecurrenceFrequency } from './todoContract';
export type { RecurrenceFrequency as RecurrenceFrequencyValue } from './todoContract';

const templates = '/api/v1/recurrence-templates';
const templateRoute = `${templates}/{templateId}`;
const template = (templateId: string) => `${templates}/${encodeURIComponent(templateId)}`;

export const RecurrenceApi = {
  templates,
  templateRoute,
  template,
  createTemplate: templates,
  editTemplate: template,
  retireTemplate: template,
  missedCorrectionRoute: TodoApi.missedCorrectionRoute,
  missedCorrection: TodoApi.missedCorrect,
} as const;

export const RecurrenceTemplateStatus = {
  active: 'ACTIVE',
  retired: 'RETIRED',
} as const;

export const RecurrenceError = {
  title: 'INVALID_RECURRENCE_TITLE',
  assignee: 'INVALID_RECURRENCE_ASSIGNEE',
  startDate: 'INVALID_RECURRENCE_START_DATE',
  frequency: 'INVALID_RECURRENCE_FREQUENCY',
  weekday: 'INVALID_RECURRENCE_WEEKDAY',
  dayOfMonth: 'INVALID_RECURRENCE_DAY_OF_MONTH',
  label: 'INVALID_RECURRENCE_LABEL',
  version: 'INVALID_RECURRENCE_VERSION',
  conflict: 'RECURRENCE_TEMPLATE_CONFLICT',
  invalidRequest: 'INVALID_RECURRENCE_REQUEST',
  invalidKey: 'INVALID_RECURRENCE_IDEMPOTENCY_KEY',
  keyConflict: 'RECURRENCE_IDEMPOTENCY_CONFLICT',
  unavailable: 'RECURRENCE_TEMPLATE_UNAVAILABLE',
  templateLimit: 'RECURRENCE_TEMPLATE_LIMIT_REACHED',
  failure: 'RECURRENCE_FAILURE',
} as const;

export interface RecurrenceMessages {
  conflict: string;
  invalidRequest: string;
  invalidKey: string;
  keyConflict: string;
  unavailable: string;
  templateLimit: string;
  failure: string;
}

export const MAX_HOUSEHOLD_RECURRENCE_TEMPLATES = 100;

export function isValidRecurrenceFrequency(value: unknown): value is RecurrenceFrequency {
  return (
    value === RecurrenceFrequency.daily ||
    value === RecurrenceFrequency.weekly ||
    value === RecurrenceFrequency.monthly
  );
}

/** Weekly due weekdays use 0 (Sunday) through 6 (Saturday), matching calendar weekday arithmetic. */
export function isValidWeekday(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 6;
}

export function isValidDayOfMonth(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 31;
}

const MONTH_KEY = /^[0-9]{4}-(0[1-9]|1[0-2])$/;
function isValidMonthKey(value: string): boolean {
  return MONTH_KEY.test(value) && !value.startsWith('0000');
}

export function isValidRecurrenceRoundKey(frequency: unknown, value: unknown): value is string {
  if (!isValidRecurrenceFrequency(frequency) || typeof value !== 'string') return false;
  if (frequency === RecurrenceFrequency.monthly) return isValidMonthKey(value);
  return isValidDueDate(value);
}

export interface RecurrenceScheduleInput {
  frequency?: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
}

export type RecurrenceScheduleField = 'frequency' | 'weekday' | 'dayOfMonth';
export interface RecurrenceScheduleIssue {
  field: RecurrenceScheduleField;
  code:
    | typeof RecurrenceError.frequency
    | typeof RecurrenceError.weekday
    | typeof RecurrenceError.dayOfMonth;
  /** True when the supplied value is invalid for the selected frequency; false when the field does not belong to it. */
  invalid: boolean;
}
export interface ResolvedRecurrenceSchedule {
  frequency: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
}
export interface ExistingRecurrenceSchedule {
  frequency?: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
}
export type RecurrenceScheduleResult =
  | { ok: true; schedule: ResolvedRecurrenceSchedule }
  | { ok: false; errors: RecurrenceScheduleIssue[] };

/**
 * Shared schedule rule for handlers, repository/corrupt-record reads and client responses.
 * Explicit null means the field is absent, consistently on create and edit. Omitted
 * fields inherit the existing value only when the cadence is unchanged.
 */
export function normalizeRecurrenceSchedule(
  input: { frequency?: unknown; weekday?: unknown; dayOfMonth?: unknown },
  existing?: ExistingRecurrenceSchedule,
): RecurrenceScheduleResult {
  const frequency =
    input.frequency === undefined
      ? (existing?.frequency ?? RecurrenceFrequency.daily)
      : input.frequency;
  if (!isValidRecurrenceFrequency(frequency)) {
    return {
      ok: false,
      errors: [{ field: 'frequency', code: RecurrenceError.frequency, invalid: true }],
    };
  }
  const weekdayValue = Object.hasOwn(input, 'weekday') ? input.weekday : undefined;
  const dayOfMonthValue = Object.hasOwn(input, 'dayOfMonth') ? input.dayOfMonth : undefined;
  const weekdayAbsent = weekdayValue === undefined || weekdayValue === null;
  const dayOfMonthAbsent = dayOfMonthValue === undefined || dayOfMonthValue === null;
  const weekdayCandidate = weekdayAbsent
    ? weekdayValue === null
      ? undefined
      : existing?.frequency === frequency
        ? existing.weekday
        : undefined
    : weekdayValue;
  const dayOfMonthCandidate = dayOfMonthAbsent
    ? dayOfMonthValue === null
      ? undefined
      : existing?.frequency === frequency
        ? existing.dayOfMonth
        : undefined
    : dayOfMonthValue;
  const errors: RecurrenceScheduleIssue[] = [];
  if (frequency === RecurrenceFrequency.daily) {
    if (weekdayCandidate !== undefined)
      errors.push({
        field: 'weekday',
        code: RecurrenceError.weekday,
        invalid: false,
      });
    if (dayOfMonthCandidate !== undefined)
      errors.push({
        field: 'dayOfMonth',
        code: RecurrenceError.dayOfMonth,
        invalid: false,
      });
  } else if (frequency === RecurrenceFrequency.weekly) {
    if (dayOfMonthCandidate !== undefined)
      errors.push({
        field: 'dayOfMonth',
        code: RecurrenceError.dayOfMonth,
        invalid: false,
      });
    if (!isValidWeekday(weekdayCandidate))
      errors.push({ field: 'weekday', code: RecurrenceError.weekday, invalid: true });
  } else {
    if (weekdayCandidate !== undefined)
      errors.push({
        field: 'weekday',
        code: RecurrenceError.weekday,
        invalid: false,
      });
    if (!isValidDayOfMonth(dayOfMonthCandidate))
      errors.push({ field: 'dayOfMonth', code: RecurrenceError.dayOfMonth, invalid: true });
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    schedule: {
      frequency,
      ...(frequency === RecurrenceFrequency.weekly ? { weekday: weekdayCandidate as number } : {}),
      ...(frequency === RecurrenceFrequency.monthly
        ? { dayOfMonth: dayOfMonthCandidate as number }
        : {}),
    },
  };
}

export interface CreateRecurrenceTemplateInput extends RecurrenceScheduleInput {
  title: string;
  assigneeMemberId: string;
  labelId?: string;
  /** Optional earliest household-local start date chosen by the parent. */
  startsOn?: string;
}

function calendarParts(date: string): [year: number, monthIndex: number, day: number] {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  return [year, month - 1, day];
}

function formatCalendarDate(date: Date): string {
  return `${String(date.getUTCFullYear()).padStart(4, '0')}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function utcCalendarDate(year: number, monthIndex: number, day: number): Date {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

export function addCalendarDays(date: string, days: number): string {
  if (!isValidDueDate(date) || !Number.isInteger(days)) throw new Error('INVALID_CALENDAR_DATE');
  const [year, monthIndex, day] = calendarParts(date);
  return formatCalendarDate(utcCalendarDate(year, monthIndex, day + days));
}

function calendarWeekday(date: string): number {
  if (!isValidDueDate(date)) throw new Error('INVALID_CALENDAR_DATE');
  const [year, monthIndex, day] = calendarParts(date);
  return utcCalendarDate(year, monthIndex, day).getUTCDay();
}

/** Returns the next legal boundary for a newly created template of this cadence. */
export function nextRecurrenceStartDate(frequency: RecurrenceFrequency, localDate: string): string {
  if (!isValidDueDate(localDate)) throw new Error('INVALID_CALENDAR_DATE');
  if (frequency === RecurrenceFrequency.daily) return addCalendarDays(localDate, 1);
  if (frequency === RecurrenceFrequency.weekly) {
    const weekday = calendarWeekday(localDate);
    return addCalendarDays(localDate, weekday === 0 ? 7 : 7 - weekday);
  }
  const [year, monthIndex] = calendarParts(localDate);
  return formatCalendarDate(utcCalendarDate(year, monthIndex + 1, 1));
}

/** Returns the first legal cadence boundary on or after a date-only value. */
export function recurrenceBoundaryOnOrAfter(
  frequency: RecurrenceFrequency,
  localDate: string,
): string {
  if (!isValidDueDate(localDate)) throw new Error('INVALID_CALENDAR_DATE');
  if (frequency === RecurrenceFrequency.daily) return localDate;
  if (frequency === RecurrenceFrequency.weekly) {
    const weekday = calendarWeekday(localDate);
    return addCalendarDays(localDate, weekday === 0 ? 0 : 7 - weekday);
  }
  const [year, monthIndex, day] = calendarParts(localDate);
  if (day === 1) return localDate;
  return formatCalendarDate(utcCalendarDate(year, monthIndex + 1, 1));
}

/**
 * Resolves a requested start date to a future-only legal cadence boundary.
 * Creation/edits never start during an already-started period; a chosen date
 * later than that boundary is honored on its next legal cadence boundary.
 */
export function resolveRecurrenceStartDate(
  frequency: RecurrenceFrequency,
  requestedStart: string | undefined,
  localToday: string,
): string {
  const earliest = nextRecurrenceStartDate(frequency, localToday);
  if (requestedStart !== undefined && !isValidDueDate(requestedStart))
    throw new Error('INVALID_CALENDAR_DATE');
  const candidate =
    requestedStart !== undefined && requestedStart > earliest ? requestedStart : earliest;
  return recurrenceBoundaryOnOrAfter(frequency, candidate);
}

export type EditRecurrenceTemplateInput = Omit<CreateRecurrenceTemplateInput, 'labelId'> & {
  labelId?: string | null;
};

export interface RecurrenceTemplate {
  templateId: string;
  title: string;
  assigneeMemberId: string;
  labelId?: string;
  frequency: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
  status: (typeof RecurrenceTemplateStatus)[keyof typeof RecurrenceTemplateStatus];
  version: number;
  /** Household-local first date on which this template may generate. */
  startsOn: string;
  retiredAt?: string;
  allowedActions: CapabilityKey[];
}

export interface RecurrenceTemplateList {
  templates: RecurrenceTemplate[];
  labels?: TodoLabelOption[];
}

export interface RecurrenceTemplateRecordLike {
  templateId: string;
  title: string;
  assigneeMemberId: string;
  labelId?: string;
  frequency: RecurrenceFrequency;
  weekday?: number;
  dayOfMonth?: number;
  status: (typeof RecurrenceTemplateStatus)[keyof typeof RecurrenceTemplateStatus];
  version: number;
  startsOn: string;
  retiredAt?: string;
}
