import { describe, expect, it } from 'vitest';
import { RecurrenceFrequency } from '../../../shared/todoContract';
import type { RecurrenceTemplate } from '../../../shared/recurrenceContract';
import {
  generatedRecurrenceText,
  templateScheduleText,
} from '../../presentation/recurrencePresentation';

function template(overrides: Partial<RecurrenceTemplate> = {}): RecurrenceTemplate {
  return {
    templateId: 'routine',
    title: 'Routine',
    assigneeMemberId: 'member',
    frequency: RecurrenceFrequency.daily,
    status: 'ACTIVE',
    version: 1,
    startsOn: '2026-12-20',
    allowedActions: [],
    ...overrides,
  };
}

describe('recurrence presentation', () => {
  it('describes daily, weekly and clamped monthly schedules in plain language', () => {
    expect(templateScheduleText(template())).toBe('Every day · starts Dec 20, 2026');
    expect(
      templateScheduleText(template({ frequency: RecurrenceFrequency.weekly, weekday: 3 })),
    ).toBe('Weekly · due Wednesday · starts Dec 20, 2026');
    expect(
      templateScheduleText(template({ frequency: RecurrenceFrequency.monthly, dayOfMonth: 15 })),
    ).toBe('Monthly · due day 15 · starts Dec 20, 2026');
    expect(
      templateScheduleText(template({ frequency: RecurrenceFrequency.monthly, dayOfMonth: 31 })),
    ).toBe('Monthly · due day 31 (short months use their last day) · starts Dec 20, 2026');
  });

  it('presents cadence-specific round keys and detachment context', () => {
    expect(
      generatedRecurrenceText({
        templateId: 'routine',
        roundDate: '2026-12-18',
        frequency: RecurrenceFrequency.daily,
      }),
    ).toBe('Daily routine · Dec 18, 2026');
    expect(
      generatedRecurrenceText({
        templateId: 'routine',
        roundDate: '2026-12-20',
        frequency: RecurrenceFrequency.weekly,
      }),
    ).toBe('Weekly routine · week of Dec 20, 2026');
    expect(
      generatedRecurrenceText({
        templateId: 'routine',
        roundDate: '2026-12',
        frequency: RecurrenceFrequency.monthly,
      }),
    ).toBe('Monthly routine · Dec 2026');
    expect(
      generatedRecurrenceText({
        templateId: 'routine',
        roundDate: '2026-12',
        frequency: RecurrenceFrequency.monthly,
        detachedFromRollover: true,
      }),
    ).toBe('Monthly routine · ordinary work');
    expect(generatedRecurrenceText({})).toBe('');
  });
});
