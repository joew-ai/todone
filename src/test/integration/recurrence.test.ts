import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { InMemoryHouseholdRepository } from '../../../lambdas/households/repository';
import {
  createRecurrenceTemplateHandler,
  editRecurrenceTemplateHandler,
  retireRecurrenceTemplateHandler,
  listRecurrenceTemplatesHandler,
  archiveHandler,
  historyHandler,
  listHandler,
  missedCorrectionHandler,
  editHandler,
  labelHandler,
  restoreHandler,
  reopenHandler,
} from '../../../lambdas/todos/handlers';
import { Capability } from '../../../shared/authorizationCapabilities';
import { RecurrenceError } from '../../../shared/recurrenceContract';
import { TodoStatus } from '../../../shared/todoContract';

const instant = '2026-03-08T04:30:30.000Z';
const draft = {
  title: '  Read together  ',
  assigneeMemberId: 'id-3',
};

function request(
  sub: string,
  options: {
    method?: string;
    body?: unknown;
    templateId?: string;
    todoId?: string;
    key?: string;
    headers?: Record<string, string>;
  } = {},
) {
  return {
    headers: {
      ...(options.key === undefined
        ? { 'idempotency-key': 'routine-key' }
        : { 'idempotency-key': options.key }),
      ...options.headers,
    },
    pathParameters:
      options.templateId || options.todoId
        ? {
            ...(options.templateId ? { templateId: options.templateId } : {}),
            ...(options.todoId ? { todoId: options.todoId } : {}),
          }
        : undefined,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    requestContext: {
      requestId: 'request-1',
      http: { method: options.method ?? 'GET' },
      authorizer: { jwt: { claims: { sub, 'cognito:username': sub, token_use: 'id', iat: 100 } } },
    },
  } as unknown as APIGatewayProxyEventV2;
}

async function fixture() {
  let now = instant;
  let n = 0;
  const repository = new InMemoryHouseholdRepository(
    () => `id-${++n}`,
    () => new Date(now),
  );
  await repository.bootstrap({
    sub: 'parent',
    username: 'parent',
    idempotencyKey: 'one',
    name: 'Family',
    timezone: 'America/Chicago',
  });
  await repository.saveProfile({
    householdId: 'id-1',
    memberId: 'id-2',
    displayName: 'Robin',
    color: 'DUSK',
    version: 0,
  });
  for (const childSub of ['child', 'sibling']) {
    await repository.provisionChild({
      callerSub: 'parent',
      childSub,
      householdId: 'id-1',
      username: childSub,
      displayName: childSub + ' name',
      color: 'LAKE',
      idempotencyKey: childSub,
    });
  }
  await repository.bootstrap({
    sub: 'outsider',
    username: 'outsider',
    idempotencyKey: 'two',
    name: 'Other',
    timezone: 'UTC',
  });
  const setNow = (value: string) => {
    now = value;
  };
  return { repository, setNow };
}
async function createTemplate(d: Awaited<ReturnType<typeof fixture>>, key = 'routine-key') {
  const response = await createRecurrenceTemplateHandler(
    request('parent', { method: 'POST', body: draft, key }),
    d,
  );
  expect(response.statusCode).toBe(201);
  return JSON.parse(response.body!).template;
}
async function generate(d: Awaited<ReturnType<typeof fixture>>) {
  const result = await d.repository.todos.reconcileDailyRecurrence();
  expect(result.failures).toBe(0);
  return result;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('recurrence template HTTP contracts and authorization', () => {
  it('allows only active parents to manage templates, replays creation safely and hides other tenants', async () => {
    const d = await fixture();
    const target = vi.spyOn(d.repository, 'getHouseholdMemberTarget');
    const create = vi.spyOn(d.repository.todos, 'createTemplate');
    expect(
      (await createRecurrenceTemplateHandler(request('child', { method: 'POST', body: draft }), d))
        .statusCode,
    ).toBe(403);
    expect(target).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();

    const childListBefore = await listRecurrenceTemplatesHandler(request('child'), d);
    expect(childListBefore.statusCode).toBe(200);
    expect(JSON.parse(childListBefore.body!)).toEqual({ templates: [], labels: [] });
    const outsiderList = await listRecurrenceTemplatesHandler(request('outsider'), d);
    expect(outsiderList.statusCode).toBe(200);
    expect(JSON.parse(outsiderList.body!)).toEqual({ templates: [], labels: [] });

    for (const body of [
      { ...draft, title: ' ' },
      { ...draft, title: 'a'.repeat(201) },
      { ...draft, assigneeMemberId: ['id-3'] },
      { ...draft, labelId: 'bad#id' },
    ])
      expect(
        (await createRecurrenceTemplateHandler(request('parent', { method: 'POST', body }), d))
          .statusCode,
      ).toBe(422);
    for (const body of [
      { ...draft, capabilities: ['recurrence.template.create'] },
      { ...draft, status: 'ACTIVE' },
    ])
      expect(
        (await createRecurrenceTemplateHandler(request('parent', { method: 'POST', body }), d))
          .statusCode,
      ).toBe(400);
    expect(
      (
        await createRecurrenceTemplateHandler(
          request('parent', { method: 'POST', body: draft, key: '' }),
          d,
        )
      ).statusCode,
    ).toBe(400);
    expect(
      (
        await createRecurrenceTemplateHandler(
          request('parent', { method: 'POST', body: { ...draft, assigneeMemberId: 'id-6' } }),
          d,
        )
      ).statusCode,
    ).toBe(404);
    expect(create).not.toHaveBeenCalled();

    const created = await createTemplate(d);
    expect(created).toMatchObject({
      title: 'Read together',
      assigneeMemberId: 'id-3',
      frequency: 'DAILY',
      status: 'ACTIVE',
      version: 1,
      startsOn: '2026-03-08',
      allowedActions: [Capability.recurrenceTemplateEdit, Capability.recurrenceTemplateRetire],
    });
    expect(created).not.toHaveProperty('createdBy');
    const replay = await createRecurrenceTemplateHandler(
      request('parent', { method: 'POST', body: { ...draft, title: draft.title.trim() } }),
      d,
    );
    expect(replay.statusCode).toBe(200);
    expect(JSON.parse(replay.body!).template).toEqual(created);
    const keyConflict = await createRecurrenceTemplateHandler(
      request('parent', { method: 'POST', body: { ...draft, title: 'Changed' } }),
      d,
    );
    expect(keyConflict.statusCode).toBe(409);
    expect(JSON.parse(keyConflict.body!).error.code).toBe(RecurrenceError.keyConflict);

    const list = await listRecurrenceTemplatesHandler(request('parent'), d);
    expect(list.statusCode).toBe(200);
    expect(JSON.parse(list.body!)).toMatchObject({ templates: [created], labels: [] });
    const childList = await listRecurrenceTemplatesHandler(request('child'), d);
    expect(childList.statusCode).toBe(200);
    expect(JSON.parse(childList.body!).templates).toEqual([{ ...created, allowedActions: [] }]);
    expect(create).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toMatch(
      /Read together|id-3|Robin/,
    );
  });

  it('limits children to their own active routines and keeps management actions empty', async () => {
    const d = await fixture();
    const own = await createTemplate(d, 'own-routine');
    const sibling = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Sibling routine', assigneeMemberId: 'id-4' },
        key: 'sibling-routine',
      }),
      d,
    );
    expect(sibling.statusCode).toBe(201);
    const retired = await retireRecurrenceTemplateHandler(
      request('parent', {
        method: 'DELETE',
        templateId: own.templateId,
        body: { version: 1 },
      }),
      d,
    );
    expect(retired.statusCode).toBe(200);
    const childList = await listRecurrenceTemplatesHandler(request('child'), d);
    expect(childList.statusCode).toBe(200);
    expect(JSON.parse(childList.body!).templates).toEqual([]);
    const siblingCreate = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Child routine', assigneeMemberId: 'id-3' },
        key: 'child-routine',
      }),
      d,
    );
    expect(siblingCreate.statusCode).toBe(201);
    const visible = await listRecurrenceTemplatesHandler(request('child'), d);
    const visibleTemplates = JSON.parse(visible.body!).templates;
    expect(visibleTemplates).toHaveLength(1);
    expect(visibleTemplates[0]).toMatchObject({
      title: 'Child routine',
      assigneeMemberId: 'id-3',
      allowedActions: [],
    });
    expect(JSON.stringify(visibleTemplates)).not.toContain('Sibling routine');
  });

  it('validates cadence fields before side effects and returns weekly/monthly schedules', async () => {
    const d = await fixture();
    const target = vi.spyOn(d.repository, 'getHouseholdMemberTarget');
    const create = vi.spyOn(d.repository.todos, 'createTemplate');
    for (const [body, field] of [
      [{ ...draft, frequency: 'YEARLY' }, 'frequency'],
      [{ ...draft, frequency: 'DAILY', weekday: 1 }, 'weekday'],
      [{ ...draft, frequency: 'DAILY', dayOfMonth: 1 }, 'dayOfMonth'],
      [{ ...draft, frequency: 'WEEKLY' }, 'weekday'],
      [{ ...draft, frequency: 'WEEKLY', weekday: 7 }, 'weekday'],
      [{ ...draft, frequency: 'WEEKLY', weekday: 1, dayOfMonth: 5 }, 'dayOfMonth'],
      [{ ...draft, frequency: 'MONTHLY' }, 'dayOfMonth'],
      [{ ...draft, frequency: 'MONTHLY', dayOfMonth: 0 }, 'dayOfMonth'],
      [{ ...draft, frequency: 'MONTHLY', dayOfMonth: 32 }, 'dayOfMonth'],
      [{ ...draft, frequency: 'MONTHLY', dayOfMonth: 5, weekday: 1 }, 'weekday'],
      [{ ...draft, startsOn: '2026-02-30' }, 'startsOn'],
      [{ ...draft, startsOn: null }, 'startsOn'],
    ] as const) {
      const response = await createRecurrenceTemplateHandler(
        request('parent', { method: 'POST', body, key: 'invalid-cadence' }),
        d,
      );
      expect(response.statusCode).toBe(422);
      expect(JSON.parse(response.body!).error.fieldErrors).toEqual([
        expect.objectContaining({ field }),
      ]);
    }
    expect(target).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    expect(
      (
        await createRecurrenceTemplateHandler(
          request('parent', {
            method: 'POST',
            body: { ...draft, frequency: 'WEEKLY', weekday: 1, householdId: 'id-1' },
            key: 'forged-schedule',
          }),
          d,
        )
      ).statusCode,
    ).toBe(400);

    const weeklyResponse = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Weekly reading', frequency: 'WEEKLY', weekday: 3 },
        key: 'weekly',
      }),
      d,
    );
    expect(weeklyResponse.statusCode).toBe(201);
    const weekly = JSON.parse(weeklyResponse.body!).template;
    expect(weekly).toMatchObject({
      title: 'Weekly reading',
      frequency: 'WEEKLY',
      weekday: 3,
      startsOn: '2026-03-08',
    });
    expect(weekly).not.toHaveProperty('dayOfMonth');
    const monthlyResponse = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Monthly clean', frequency: 'MONTHLY', dayOfMonth: 31 },
        key: 'monthly',
      }),
      d,
    );
    expect(monthlyResponse.statusCode).toBe(201);
    const monthly = JSON.parse(monthlyResponse.body!).template;
    expect(monthly).toMatchObject({
      title: 'Monthly clean',
      frequency: 'MONTHLY',
      dayOfMonth: 31,
    });
    expect(monthly).not.toHaveProperty('weekday');

    const changed = await editRecurrenceTemplateHandler(
      request('parent', {
        method: 'PUT',
        templateId: weekly.templateId,
        body: {
          title: 'Weekly reading',
          assigneeMemberId: 'id-3',
          frequency: 'MONTHLY',
          dayOfMonth: 15,
          version: 1,
        },
      }),
      d,
    );
    expect(changed.statusCode).toBe(200);
    expect(JSON.parse(changed.body!).template).toMatchObject({
      frequency: 'MONTHLY',
      dayOfMonth: 15,
      version: 2,
    });
    expect(JSON.parse(changed.body!).template).not.toHaveProperty('weekday');
    const cleared = await editRecurrenceTemplateHandler(
      request('parent', {
        method: 'PUT',
        templateId: monthly.templateId,
        body: {
          title: 'Monthly clean',
          assigneeMemberId: 'id-3',
          frequency: 'DAILY',
          weekday: null,
          dayOfMonth: null,
          version: 1,
        },
      }),
      d,
    );
    expect(cleared.statusCode).toBe(200);
    expect(JSON.parse(cleared.body!).template).toMatchObject({ frequency: 'DAILY', version: 2 });
    expect(JSON.parse(cleared.body!).template).not.toHaveProperty('weekday');
    expect(JSON.parse(cleared.body!).template).not.toHaveProperty('dayOfMonth');
  });

  it('accepts a future start date and rejects malformed dates before side effects', async () => {
    const d = await fixture();
    const target = vi.spyOn(d.repository, 'getHouseholdMemberTarget');
    const create = vi.spyOn(d.repository.todos, 'createTemplate');
    const invalid = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, startsOn: '2026-02-30' },
        key: 'invalid-start',
      }),
      d,
    );
    expect(invalid.statusCode).toBe(422);
    expect(JSON.parse(invalid.body!).error.fieldErrors).toEqual([
      expect.objectContaining({ field: 'startsOn', code: RecurrenceError.startDate }),
    ]);
    expect(target).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    const future = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Future routine', startsOn: '2026-04-15' },
        key: 'future-start',
      }),
      d,
    );
    expect(future.statusCode).toBe(201);
    expect(JSON.parse(future.body!).template.startsOn).toBe('2026-04-15');
  });

  it('treats explicit null schedule fields consistently and reports every inapplicable field', async () => {
    const d = await fixture();
    const target = vi.spyOn(d.repository, 'getHouseholdMemberTarget');
    const create = vi.spyOn(d.repository.todos, 'createTemplate');
    const dailyNulls = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: {
          ...draft,
          title: 'Daily nulls',
          frequency: 'DAILY',
          weekday: null,
          dayOfMonth: null,
        },
        key: 'daily-nulls',
      }),
      d,
    );
    expect(dailyNulls.statusCode).toBe(201);
    expect(JSON.parse(dailyNulls.body!).template).toMatchObject({
      frequency: 'DAILY',
      title: 'Daily nulls',
    });
    expect(JSON.parse(dailyNulls.body!).template).not.toHaveProperty('weekday');
    expect(JSON.parse(dailyNulls.body!).template).not.toHaveProperty('dayOfMonth');
    target.mockClear();
    create.mockClear();
    const weeklyNull = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Weekly null', frequency: 'WEEKLY', weekday: null },
        key: 'weekly-null',
      }),
      d,
    );
    expect(weeklyNull.statusCode).toBe(422);
    expect(JSON.parse(weeklyNull.body!).error.fieldErrors).toEqual([
      expect.objectContaining({ field: 'weekday', code: RecurrenceError.weekday }),
    ]);
    const both = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Both fields', frequency: 'DAILY', weekday: 1, dayOfMonth: 5 },
        key: 'both-fields',
      }),
      d,
    );
    expect(both.statusCode).toBe(422);
    expect(
      JSON.parse(both.body!)
        .error.fieldErrors.map((error: { field: string }) => error.field)
        .sort(),
    ).toEqual(['dayOfMonth', 'weekday']);
    expect(target).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
  });

  it('edits and retires templates with version, lifecycle and cross-household checks', async () => {
    const d = await fixture();
    const template = await createTemplate(d);
    const readTemplate = vi.spyOn(d.repository.todos, 'getTemplate');
    expect(
      (
        await editRecurrenceTemplateHandler(
          request('child', {
            method: 'PUT',
            templateId: template.templateId,
            body: { ...draft, version: 1 },
          }),
          d,
        )
      ).statusCode,
    ).toBe(403);
    expect(readTemplate).not.toHaveBeenCalled();
    const foreign = await editRecurrenceTemplateHandler(
      request('outsider', {
        method: 'PUT',
        templateId: template.templateId,
        body: { ...draft, version: 1 },
      }),
      d,
    );
    expect(foreign.statusCode).toBe(404);
    expect(
      (
        await retireRecurrenceTemplateHandler(
          request('outsider', {
            method: 'DELETE',
            templateId: template.templateId,
            body: { version: 1 },
          }),
          d,
        )
      ).statusCode,
    ).toBe(404);
    for (const version of [0, '1', undefined])
      expect(
        (
          await editRecurrenceTemplateHandler(
            request('parent', {
              method: 'PUT',
              templateId: template.templateId,
              body: { ...draft, version },
            }),
            d,
          )
        ).statusCode,
      ).toBe(422);
    const stale = await editRecurrenceTemplateHandler(
      request('parent', {
        method: 'PUT',
        templateId: template.templateId,
        body: { ...draft, title: 'Changed', version: 2 },
      }),
      d,
    );
    expect(stale.statusCode).toBe(409);
    expect(JSON.parse(stale.body!).current.version).toBe(1);
    const edited = await editRecurrenceTemplateHandler(
      request('parent', {
        method: 'PUT',
        templateId: template.templateId,
        body: { ...draft, title: 'Changed', version: 1, assigneeMemberId: 'id-4' },
      }),
      d,
    );
    expect(edited.statusCode).toBe(200);
    expect(JSON.parse(edited.body!).template).toMatchObject({
      title: 'Changed',
      assigneeMemberId: 'id-4',
      version: 2,
    });
    const retired = await retireRecurrenceTemplateHandler(
      request('parent', {
        method: 'DELETE',
        templateId: template.templateId,
        body: { version: 2 },
      }),
      d,
    );
    expect(retired.statusCode).toBe(200);
    expect(JSON.parse(retired.body!).template).toMatchObject({
      status: 'RETIRED',
      version: 3,
      allowedActions: [],
    });
    for (const [handler, method, body] of [
      [editRecurrenceTemplateHandler, 'PUT', { ...draft, version: 3 }],
      [retireRecurrenceTemplateHandler, 'DELETE', { version: 3 }],
    ] as const) {
      const conflict = await handler(
        request('parent', { method, templateId: template.templateId, body }),
        d,
      );
      expect(conflict.statusCode).toBe(409);
      expect(JSON.parse(conflict.body!).error.code).toBe(RecurrenceError.conflict);
    }
  });
});

describe('generated Todo lifecycle and missed correction HTTP contracts', () => {
  async function generatedMissed(d: Awaited<ReturnType<typeof fixture>>) {
    const template = await createTemplate(d);
    d.setNow('2026-03-08T18:00:00.000Z');
    await generate(d);
    d.setNow('2026-03-09T18:00:00.000Z');
    await generate(d);
    const page = JSON.parse((await historyHandler(request('parent'), d)).body!);
    const missed = page.todos.find((todo: { status: string }) => todo.status === 'MISSED');
    return { template, missed };
  }

  it('presents missed/skipped states chronologically and limits children to own history and no corrections', async () => {
    const d = await fixture();
    const { template, missed } = await generatedMissed(d);
    expect(missed).toMatchObject({
      status: TodoStatus.missed,
      templateId: template.templateId,
      roundDate: '2026-03-08',
      missedAt: '2026-03-09T18:00:00.000Z',
      assignee: { memberId: 'id-3' },
      allowedActions: [Capability.recurrenceMissedCorrect, Capability.todoDelete],
    });
    const childHistory = JSON.parse((await historyHandler(request('child'), d)).body!);
    expect(childHistory.todos).toHaveLength(1);
    expect(childHistory.todos[0]).toMatchObject({
      todoId: missed.todoId,
      status: TodoStatus.missed,
      allowedActions: [],
    });
    expect(JSON.parse((await historyHandler(request('sibling'), d)).body!).todos).toEqual([]);
    expect(JSON.parse((await historyHandler(request('outsider'), d)).body!).todos).toEqual([]);

    const active = JSON.parse((await listHandler(request('child'), d)).body!);
    expect(active.todos).toHaveLength(1);
    expect(active.todos[0]).toMatchObject({
      status: TodoStatus.active,
      templateId: template.templateId,
      roundDate: '2026-03-09',
      allowedActions: [Capability.todoComplete],
    });

    const correct = vi.spyOn(d.repository.todos, 'missedCorrect');
    expect(
      (
        await missedCorrectionHandler(
          request('child', {
            method: 'POST',
            body: { version: missed.version },
            todoId: missed.todoId,
          }),
          d,
        )
      ).statusCode,
    ).toBe(403);
    expect(correct).not.toHaveBeenCalled();
    expect(
      (
        await missedCorrectionHandler(
          request('parent', {
            method: 'POST',
            body: { version: missed.version },
            todoId: missed.todoId,
          }),
          d,
        )
      ).statusCode,
    ).toBe(200);
    const corrected = JSON.parse((await historyHandler(request('parent'), d)).body!).todos.find(
      (todo: { todoId: string }) => todo.todoId === missed.todoId,
    );
    expect(corrected).toMatchObject({
      status: TodoStatus.complete,
      completedBy: { memberId: 'id-2', displayName: 'Robin' },
      completedAt: '2026-03-09T18:00:00.000Z',
      allowedActions: [
        Capability.todoArchive,
        Capability.todoDelete,
        Capability.todoLabelAssign,
        Capability.todoReopen,
      ],
    });
    expect(corrected).not.toHaveProperty('missedAt');
    expect(
      (
        await missedCorrectionHandler(
          request('parent', {
            method: 'POST',
            body: { version: corrected.version },
            todoId: missed.todoId,
          }),
          d,
        )
      ).statusCode,
    ).toBe(409);
    expect(correct).toHaveBeenCalledTimes(1);

    const outsider = await missedCorrectionHandler(
      request('outsider', { method: 'POST', body: { version: 1 }, todoId: missed.todoId }),
      d,
    );
    expect(outsider.statusCode).toBe(404);
    expect(outsider.body).toBe(
      (
        await missedCorrectionHandler(
          request('outsider', { method: 'POST', body: { version: 1 }, todoId: 'absent' }),
          d,
        )
      ).body,
    );
  });

  it('turns Archive into irreversible skip and rejects metadata edits or restoration of skipped and missed rounds', async () => {
    const d = await fixture();
    const template = await createTemplate(d);
    d.setNow('2026-03-08T18:00:00.000Z');
    await generate(d);
    const [active] = JSON.parse((await listHandler(request('parent'), d)).body!).todos;
    expect(active.allowedActions).toEqual(
      [
        Capability.todoArchive,
        Capability.todoComplete,
        Capability.todoDelete,
        Capability.todoEdit,
        Capability.todoLabelAssign,
      ].sort(),
    );
    expect(
      (
        await archiveHandler(
          request('child', { method: 'POST', body: { version: 1 }, todoId: active.todoId }),
          d,
        )
      ).statusCode,
    ).toBe(403);
    const skippedResponse = await archiveHandler(
      request('parent', { method: 'POST', body: { version: 1 }, todoId: active.todoId }),
      d,
    );
    expect(skippedResponse.statusCode).toBe(200);
    const skipped = JSON.parse(skippedResponse.body!).todo;
    expect(skipped).toMatchObject({
      status: TodoStatus.skipped,
      version: 2,
      skippedBy: { displayName: 'Robin' },
      templateId: template.templateId,
    });
    expect(skipped).not.toHaveProperty('preArchiveStatus');
    expect(skipped).not.toHaveProperty('reason');
    expect(JSON.parse((await listHandler(request('parent'), d)).body!).todos).toEqual([]);

    const edit = vi.spyOn(d.repository.todos, 'edit');
    for (const [handler, method, body] of [
      [editHandler, 'PUT', { title: 'Edited', assigneeMemberId: 'id-3', version: 2 }],
      [labelHandler, 'PUT', { labelId: null, version: 2 }],
      [restoreHandler, 'POST', { version: 2 }],
      [missedCorrectionHandler, 'POST', { version: 2 }],
    ] as const) {
      const response = await handler(request('parent', { method, body, todoId: active.todoId }), d);
      expect(response.statusCode).toBe(409);
      expect(JSON.parse(response.body!).current.status).toBe(TodoStatus.skipped);
    }
    expect(edit).not.toHaveBeenCalled();

    const childHistory = JSON.parse((await historyHandler(request('child'), d)).body!);
    expect(childHistory.todos).toHaveLength(1);
    expect(childHistory.todos[0]).toMatchObject({
      status: TodoStatus.skipped,
      allowedActions: [],
      skippedBy: { displayName: 'Robin' },
    });
    const parentHistory = JSON.parse((await historyHandler(request('parent'), d)).body!);
    expect(parentHistory.todos[0].allowedActions).toEqual([Capability.todoDelete]);
  });

  it('allows reopening a completed generated round into detached ordinary active work', async () => {
    const d = await fixture();
    const template = await createTemplate(d);
    d.setNow('2026-03-08T18:00:00.000Z');
    await generate(d);
    const [active] = JSON.parse((await listHandler(request('child'), d)).body!).todos;
    const completed = await (
      await import('../../../lambdas/todos/handlers')
    ).completeHandler(
      request('child', { method: 'POST', body: { version: 1 }, todoId: active.todoId }),
      d,
    );
    expect(completed.statusCode).toBe(200);
    const history = JSON.parse((await historyHandler(request('child'), d)).body!).todos[0];
    const reopened = await reopenHandler(
      request('child', { method: 'POST', body: { version: 2 }, todoId: active.todoId }),
      d,
    );
    expect(reopened.statusCode).toBe(200);
    expect(JSON.parse(reopened.body!).todo).toMatchObject({
      status: TodoStatus.active,
      version: 3,
      templateId: template.templateId,
      roundDate: '2026-03-08',
      detachedFromRollover: true,
      dueDate: '2026-03-08',
    });
    d.setNow('2026-03-09T18:00:00.000Z');
    await generate(d);
    const activeAfter = JSON.parse((await listHandler(request('child'), d)).body!).todos;
    expect(activeAfter.some((todo: { todoId: string }) => todo.todoId === active.todoId)).toBe(
      true,
    );
    expect(history.status).toBe(TodoStatus.complete);
  });
  it('returns cadence metadata for generated weekly and monthly Todos and read-only child history', async () => {
    const d = await fixture();
    const monthly = await createRecurrenceTemplateHandler(
      request('parent', {
        method: 'POST',
        body: { ...draft, title: 'Monthly filters', frequency: 'MONTHLY', dayOfMonth: 31 },
        key: 'monthly-api',
      }),
      d,
    );
    expect(monthly.statusCode).toBe(201);
    d.setNow('2026-04-01T05:00:00.000Z');
    await generate(d);
    const active = JSON.parse((await listHandler(request('child'), d)).body!).todos;
    expect(active).toEqual([
      expect.objectContaining({
        title: 'Monthly filters',
        frequency: 'MONTHLY',
        roundDate: '2026-04',
        dueDate: '2026-04-30',
        allowedActions: [Capability.todoComplete],
      }),
    ]);
    d.setNow('2026-05-01T05:00:00.000Z');
    await generate(d);
    const history = JSON.parse((await historyHandler(request('child'), d)).body!).todos;
    expect(history).toEqual([
      expect.objectContaining({
        title: 'Monthly filters',
        status: TodoStatus.missed,
        frequency: 'MONTHLY',
        roundDate: '2026-04',
        allowedActions: [],
      }),
    ]);
    const parentHistory = JSON.parse((await historyHandler(request('parent'), d)).body!).todos;
    expect(parentHistory).toContainEqual(
      expect.objectContaining({
        status: TodoStatus.missed,
        allowedActions: [Capability.recurrenceMissedCorrect, Capability.todoDelete],
      }),
    );
  });

  it('returns a field error when the household template ceiling is reached', async () => {
    const d = await fixture();
    for (let index = 0; index < 100; index++)
      expect(
        (
          await createRecurrenceTemplateHandler(
            request('parent', {
              method: 'POST',
              body: { ...draft, title: `Routine ${index}` },
              key: `ceiling-${index}`,
            }),
            d,
          )
        ).statusCode,
      ).toBe(201);
    const limited = await createRecurrenceTemplateHandler(
      request('parent', { method: 'POST', body: draft, key: 'ceiling-overflow' }),
      d,
    );
    expect(limited.statusCode).toBe(422);
    expect(JSON.parse(limited.body!).error.fieldErrors).toEqual([
      {
        field: 'title',
        code: RecurrenceError.templateLimit,
        message: 'This household already has the maximum of 100 routines.',
      },
    ]);
  });
});
