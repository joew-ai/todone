import { describe, expect, it, vi } from 'vitest';
import { RecurrenceFrequency } from '../../../shared/todoContract';
import {
  createRecurrenceTemplate,
  editRecurrenceTemplate,
  listRecurrenceTemplates,
  retireRecurrenceTemplate,
} from '../../services/recurrenceClient';
import {
  RecurrenceApi,
  RecurrenceTemplateStatus,
  normalizeRecurrenceSchedule,
} from '../../../shared/recurrenceContract';

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}
function session() {
  return {
    credentials: vi.fn(async () => 'token'),
    isCurrent: () => true,
    signal: new AbortController().signal,
  };
}
const weekly = {
  templateId: 'weekly',
  title: 'Weekly reading',
  assigneeMemberId: 'm1',
  frequency: RecurrenceFrequency.weekly,
  weekday: 3,
  status: RecurrenceTemplateStatus.active,
  version: 1,
  startsOn: '2026-12-20',
  allowedActions: [],
};
describe('recurrence client cadence contracts', () => {
  it('sends only cadence fields for the selected frequency and validates responses', async () => {
    const send = vi
      .fn()
      .mockResolvedValueOnce(response({ template: weekly }, 201))
      .mockResolvedValueOnce(response({ template: { ...weekly, dayOfMonth: 15 } }));
    const scope = session();
    expect(
      await createRecurrenceTemplate(
        scope,
        {
          title: ' Weekly reading ',
          assigneeMemberId: 'm1',
          frequency: RecurrenceFrequency.weekly,
          weekday: 3,
        },
        'key',
        send,
      ),
    ).toEqual({
      kind: 'success',
      data: { ...weekly, allowedActions: [] },
    });
    expect(send.mock.calls[0]![1]).toMatchObject({
      method: 'POST',
      headers: expect.objectContaining({ 'idempotency-key': 'key' }),
      body: JSON.stringify({
        title: 'Weekly reading',
        assigneeMemberId: 'm1',
        frequency: 'WEEKLY',
        weekday: 3,
      }),
    });
    expect(
      (
        await createRecurrenceTemplate(
          scope,
          {
            title: 'Monthly',
            assigneeMemberId: 'm1',
            frequency: RecurrenceFrequency.monthly,
            dayOfMonth: 31,
          },
          'monthly',
          send,
        )
      ).kind,
    ).toBe('error');
  });
  it('normalizes legacy daily responses and edits full schedules', async () => {
    const legacy = { ...weekly, frequency: undefined, weekday: undefined };
    const send = vi
      .fn()
      .mockResolvedValueOnce(response({ templates: [legacy], labels: [] }))
      .mockResolvedValueOnce(
        response({
          template: {
            ...weekly,
            title: 'Monthly',
            frequency: 'MONTHLY',
            dayOfMonth: 15,
            weekday: undefined,
            version: 2,
          },
        }),
      )
      .mockResolvedValueOnce(
        response({
          template: {
            ...weekly,
            status: RecurrenceTemplateStatus.retired,
            version: 3,
            allowedActions: [],
          },
        }),
      );
    expect(await listRecurrenceTemplates(session(), send)).toMatchObject({
      kind: 'success',
      data: {
        templates: [
          expect.objectContaining({
            templateId: 'weekly',
            frequency: RecurrenceFrequency.daily,
          }),
        ],
      },
    });
    expect(
      await editRecurrenceTemplate(
        session(),
        { ...weekly, allowedActions: [] },
        {
          title: 'Monthly',
          assigneeMemberId: 'm1',
          frequency: RecurrenceFrequency.monthly,
          dayOfMonth: 15,
        },
        send,
      ),
    ).toMatchObject({
      kind: 'success',
      data: { frequency: RecurrenceFrequency.monthly, dayOfMonth: 15, version: 2 },
    });
    expect(JSON.parse(send.mock.calls[1]![1].body)).toEqual({
      version: 1,
      title: 'Monthly',
      assigneeMemberId: 'm1',
      frequency: 'MONTHLY',
      dayOfMonth: 15,
    });
    expect(
      await retireRecurrenceTemplate(
        session(),
        { ...weekly, version: 2, allowedActions: [] },
        send,
      ),
    ).toMatchObject({
      kind: 'success',
      data: { status: RecurrenceTemplateStatus.retired, version: 3 },
    });
    expect(send.mock.calls[2]![0]).toBe(RecurrenceApi.retireTemplate('weekly'));
  });
});

describe('shared recurrence schedule normalization', () => {
  it('treats explicit null consistently and reports every inapplicable field', () => {
    expect(
      normalizeRecurrenceSchedule({ frequency: 'DAILY', weekday: null, dayOfMonth: null }),
    ).toEqual({ ok: true, schedule: { frequency: 'DAILY' } });
    expect(normalizeRecurrenceSchedule({ frequency: 'WEEKLY', weekday: null }).ok).toBe(false);
    const both = normalizeRecurrenceSchedule({
      frequency: 'DAILY',
      weekday: 1,
      dayOfMonth: 5,
    });
    expect(both.ok).toBe(false);
    if (both.ok) throw new Error('invalid');
    expect(both.errors.map((error) => error.field)).toEqual(['weekday', 'dayOfMonth']);
    expect(
      normalizeRecurrenceSchedule({ weekday: 4 }, { frequency: 'WEEKLY', weekday: 2 }),
    ).toEqual({ ok: true, schedule: { frequency: 'WEEKLY', weekday: 4 } });
    expect(
      normalizeRecurrenceSchedule({ dayOfMonth: null }, { frequency: 'MONTHLY', dayOfMonth: 15 })
        .ok,
    ).toBe(false);
  });
});
