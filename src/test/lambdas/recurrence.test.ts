import { describe, expect, it } from 'vitest';
import { InMemoryHouseholdRepository } from '../../../lambdas/households/repository';
import { householdLocalDate, nextCalendarDate } from '../../../lambdas/shared/timezone';
import { TodoStatus } from '../../../shared/todoContract';
import { RecurrenceTemplateStatus } from '../../../shared/recurrenceContract';

const parent = { callerSub: 'parent', callerMemberId: 'id-2' };
const child = { callerSub: 'child', callerMemberId: 'id-3' };
const baseInstant = '2026-03-08T04:30:30.000Z'; // Mar 7, 22:30 America/Chicago (CST)

async function fixture(initial = baseInstant) {
  let now = initial;
  let n = 0;
  const repository = new InMemoryHouseholdRepository(
    () => `id-${++n}`,
    () => new Date(now),
  );
  await repository.bootstrap({
    sub: 'parent',
    username: 'parent',
    idempotencyKey: 'home',
    name: 'Home',
    timezone: 'America/Chicago',
  });
  await repository.saveProfile({
    householdId: 'id-1',
    memberId: 'id-2',
    displayName: 'Parent',
    color: 'PINE',
    version: 0,
  });
  for (const childSub of ['child', 'sibling']) {
    await repository.provisionChild({
      callerSub: 'parent',
      childSub,
      householdId: 'id-1',
      username: childSub,
      displayName: childSub,
      color: 'LAKE',
      idempotencyKey: childSub,
    });
  }
  await repository.bootstrap({
    sub: 'outsider',
    username: 'outsider',
    idempotencyKey: 'other',
    name: 'Other',
    timezone: 'UTC',
  });
  const setNow = (value: string) => {
    now = value;
  };
  const createTemplate = async (
    overrides: Partial<Parameters<typeof repository.todos.createTemplate>[0]> = {},
  ) => {
    const result = await repository.todos.createTemplate({
      householdId: 'id-1',
      callerMemberId: 'id-2',
      callerSub: 'parent',
      idempotencyKey: 'routine',
      title: 'Brush teeth',
      assigneeMemberId: 'id-3',
      ...overrides,
    });
    if (result.kind !== 'created') throw new Error(JSON.stringify(result));
    return result.template;
  };
  return { repository, setNow, createTemplate };
}

describe('daily recurrence domain and repository', () => {
  it('converts instants to household-local dates across DST boundaries', () => {
    expect(householdLocalDate(new Date('2026-03-08T06:30:00.000Z'), 'America/Chicago')).toBe(
      '2026-03-08',
    );
    expect(householdLocalDate(new Date('2026-03-08T04:30:30.000Z'), 'America/Chicago')).toBe(
      '2026-03-07',
    );
    expect(householdLocalDate(new Date('2026-11-01T05:30:00.000Z'), 'America/Chicago')).toBe(
      '2026-11-01',
    );
    expect(nextCalendarDate('2026-03-08')).toBe('2026-03-09');
    expect(nextCalendarDate('2028-02-28')).toBe('2028-02-29');
    expect(nextCalendarDate('2026-12-31')).toBe('2027-01-01');
  });

  it('starts generation at the next local day boundary and enables a new template once', async () => {
    const f = await fixture();
    const template = await f.createTemplate();
    expect(template.startsOn).toBe('2026-03-08');
    expect(template.status).toBe(RecurrenceTemplateStatus.active);
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);

    f.setNow('2026-03-08T06:30:00.000Z'); // Mar 8 00:30 local before spring DST shift
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    const [todo] = await f.repository.todos.listActive('id-1');
    expect(todo).toMatchObject({
      title: 'Brush teeth',
      assigneeMemberId: 'id-3',
      dueDate: '2026-03-08',
      status: TodoStatus.active,
      templateId: template.templateId,
      roundDate: '2026-03-08',
      version: 1,
    });
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toHaveLength(1);
    expect(await f.repository.todos.listActive('id-1')).toEqual([todo]);
  });

  it('honors a later requested start date and clamps weekly and monthly starts to cadence boundaries', async () => {
    const f = await fixture();
    const future = await f.createTemplate({ startsOn: '2026-03-15' });
    expect(future.startsOn).toBe('2026-03-15');
    f.setNow('2026-03-14T18:00:00.000Z');
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    f.setNow('2026-03-15T05:30:00.000Z');
    expect(await f.repository.todos.reconcileDailyRecurrence()).toMatchObject({
      generated: 1,
      failures: 0,
    });
    expect((await f.repository.todos.listActive('id-1'))[0]).toMatchObject({
      dueDate: '2026-03-15',
      roundDate: '2026-03-15',
    });
    const weekly = await f.createTemplate({
      idempotencyKey: 'weekly-future',
      frequency: 'WEEKLY',
      weekday: 1,
      startsOn: '2026-03-10',
    });
    expect(weekly.startsOn).toBe('2026-03-22');
    const monthly = await f.createTemplate({
      idempotencyKey: 'monthly-future',
      frequency: 'MONTHLY',
      dayOfMonth: 15,
      startsOn: '2026-04-10',
    });
    expect(monthly.startsOn).toBe('2026-05-01');
  });

  it('updates a template start date for future rounds without rewriting existing generated work', async () => {
    const f = await fixture();
    const created = await f.createTemplate();
    f.setNow('2026-03-08T06:30:00.000Z');
    expect(await f.repository.todos.reconcileDailyRecurrence()).toMatchObject({ generated: 1 });
    const edited = await f.repository.todos.editTemplate({
      callerSub: 'parent',
      callerMemberId: 'id-2',
      template: created,
      input: {
        title: created.title,
        assigneeMemberId: created.assigneeMemberId,
        frequency: created.frequency,
        startsOn: '2026-03-20',
      },
    });
    expect(edited.kind).toBe('updated');
    if (edited.kind !== 'updated') throw new Error('expected update');
    expect(edited.template.startsOn).toBe('2026-03-20');
    expect((await f.repository.todos.listActive('id-1'))[0]).toMatchObject({
      dueDate: '2026-03-08',
      version: 1,
    });
    const unchanged = await f.repository.todos.editTemplate({
      callerSub: 'parent',
      callerMemberId: 'id-2',
      template: edited.template,
      input: {
        title: 'Updated title',
        assigneeMemberId: edited.template.assigneeMemberId,
        frequency: edited.template.frequency,
        startsOn: edited.template.startsOn,
      },
    });
    expect(unchanged.kind).toBe('updated');
    if (unchanged.kind === 'updated') expect(unchanged.template.startsOn).toBe('2026-03-20');
  });

  it('converges repeated and concurrent generation to one occurrence per local date', async () => {
    const f = await fixture();
    await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    const results = await Promise.all([
      f.repository.todos.reconcileDailyRecurrence(),
      f.repository.todos.reconcileDailyRecurrence(),
    ]);
    expect(results.reduce((sum, result) => sum + result.generated, 0)).toBe(1);
    expect(await f.repository.todos.listActive('id-1')).toHaveLength(1);
  });

  it('reconciles only the current round after a multi-day gap and marks an existing prior round missed', async () => {
    const f = await fixture();
    await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z'); // Mar 8 12:00 local
    await f.repository.todos.reconcileDailyRecurrence();
    expect(await f.repository.todos.listActive('id-1')).toHaveLength(1);
    f.setNow('2026-03-11T18:00:00.000Z'); // Mar 11 12:00 local
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 1,
      missed: 1,
      failures: 0,
    });
    const active = await f.repository.todos.listActive('id-1');
    expect(active).toHaveLength(1);
    expect(active[0]).toMatchObject({ roundDate: '2026-03-11', status: TodoStatus.active });
    const history = await f.repository.todos.listHistory('id-1');
    expect(history).toHaveLength(1);
    expect(history[0]).toMatchObject({
      roundDate: '2026-03-08',
      status: TodoStatus.missed,
      missedAt: '2026-03-11T18:00:00.000Z',
    });
    expect(active[0]!.todoId).not.toBe(history[0]!.todoId);
  });

  it('does not backfill fully elapsed dates when reconciliation starts after an outage', async () => {
    const f = await fixture();
    await f.createTemplate();
    f.setNow('2026-03-11T18:00:00.000Z');
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    expect((await f.repository.todos.listActive('id-1')).map((todo) => todo.roundDate)).toEqual([
      '2026-03-11',
    ]);
    expect(await f.repository.todos.listHistory('id-1')).toEqual([]);
  });

  it('applies template edits and retirement only to future generation and keeps history identity', async () => {
    const f = await fixture();
    const template = await f.createTemplate({ labelId: undefined });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [current] = await f.repository.todos.listActive('id-1');
    const edited = await f.repository.todos.editTemplate({
      ...parent,
      template,
      input: { title: 'Brush and floss', assigneeMemberId: 'id-4' },
    });
    expect(edited.kind).toBe('updated');
    if (edited.kind !== 'updated') throw new Error('edit');
    expect(edited.template.version).toBe(2);
    const unchanged = await f.repository.todos.get('id-1', current!.todoId);
    expect(unchanged).toEqual(current);
    await f.repository.todos.reconcileDailyRecurrence();
    expect(await f.repository.todos.listActive('id-1', 'id-3')).toHaveLength(1);

    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    expect(await f.repository.todos.listActive('id-1', 'id-3')).toEqual([]);
    const siblingActive = await f.repository.todos.listActive('id-1', 'id-4');
    expect(siblingActive).toHaveLength(1);
    expect(siblingActive[0]).toMatchObject({
      title: 'Brush and floss',
      roundDate: '2026-03-09',
      assigneeMemberId: 'id-4',
    });
    const historyAfterEdit = await f.repository.todos.listHistory('id-1');
    expect(
      historyAfterEdit.some(
        (todo) => todo.roundDate === '2026-03-08' && todo.status === TodoStatus.missed,
      ),
    ).toBe(true);

    const retired = await f.repository.todos.retireTemplate({
      ...parent,
      template: edited.template,
    });
    expect(retired.kind).toBe('updated');
    f.setNow('2026-03-10T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    expect(await f.repository.todos.listActive('id-1', 'id-4')).toEqual([]);
    const history = await f.repository.todos.listHistory('id-1');
    expect(
      history.some((todo) => todo.roundDate === '2026-03-09' && todo.status === TodoStatus.missed),
    ).toBe(true);
    f.setNow('2026-03-11T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    expect(await f.repository.todos.listActive('id-1', 'id-4')).toEqual([]);
    expect((await f.repository.todos.listTemplates('id-1'))[0]).toMatchObject({
      templateId: template.templateId,
      status: RecurrenceTemplateStatus.retired,
    });
    expect(await f.repository.todos.listHistory('id-1')).toContainEqual(
      expect.objectContaining({
        templateId: template.templateId,
        status: TodoStatus.missed,
      }),
    );
  });

  it('turns Archive on active generated work into irreversible skipped history without changing later rounds', async () => {
    const f = await fixture();
    const template = await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [todo] = await f.repository.todos.listActive('id-1');
    const skipped = await f.repository.todos.archive({ ...parent, todo: todo! });
    expect(skipped).toMatchObject({
      status: TodoStatus.skipped,
      version: 2,
      skippedBy: 'parent',
      templateId: template.templateId,
      roundDate: '2026-03-08',
    });
    expect(skipped).not.toHaveProperty('preArchiveStatus');
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);
    const [history] = await f.repository.todos.listHistory('id-1');
    expect(history).toMatchObject({ status: TodoStatus.skipped });
    await expect(f.repository.todos.restore({ ...parent, todo: history! })).rejects.toThrow();
    await expect(
      f.repository.todos.edit({
        ...parent,
        todo: { ...todo!, status: TodoStatus.skipped, version: 2 } as never,
        input: { title: 'Changed', assigneeMemberId: 'id-4' },
      }),
    ).rejects.toThrow();
    await expect(
      f.repository.todos.setLabel({
        ...parent,
        todo: history!,
        labelId: null,
      }),
    ).rejects.toThrow();
    await expect(
      f.repository.todos.missedCorrect({
        ...parent,
        todo: history! as never,
      }),
    ).rejects.toThrow();

    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    expect((await f.repository.todos.listActive('id-1')).map((t) => t.roundDate)).toEqual([
      '2026-03-09',
    ]);
  });

  it('detaches on due-date edits and completed reopenings while preserving provenance', async () => {
    const f = await fixture();
    const template = await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [first] = await f.repository.todos.listActive('id-1');
    const edited = await f.repository.todos.edit({
      ...parent,
      todo: first!,
      input: {
        title: first!.title,
        assigneeMemberId: first!.assigneeMemberId,
        dueDate: '2026-03-20',
      },
    });
    expect(edited).toMatchObject({
      status: TodoStatus.active,
      detachedFromRollover: 1,
      templateId: template.templateId,
      roundDate: '2026-03-08',
      dueDate: '2026-03-20',
    });
    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    expect(await f.repository.todos.listHistory('id-1')).toEqual([]);
    expect(
      (await f.repository.todos.listActive('id-1')).some((t) => t.todoId === first!.todoId),
    ).toBe(true);

    const [second] = (await f.repository.todos.listActive('id-1')).filter(
      (todo) => todo.roundDate === '2026-03-09',
    );
    const completed = await f.repository.todos.complete({ ...child, todo: second! });
    expect(completed?.status).toBe(TodoStatus.complete);
    const reopened = await f.repository.todos.reopen({ ...parent, todo: completed! });
    expect(reopened).toMatchObject({
      status: TodoStatus.active,
      detachedFromRollover: 1,
      templateId: template.templateId,
      roundDate: '2026-03-09',
    });
    f.setNow('2026-03-12T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    expect(
      (await f.repository.todos.listActive('id-1')).some((t) => t.todoId === second!.todoId),
    ).toBe(true);
    expect(await f.repository.todos.listHistory('id-1')).toEqual([]);
    const skippedDetached = await f.repository.todos.archive({ ...parent, todo: reopened! });
    expect(skippedDetached?.status).toBe(TodoStatus.skipped);
  });

  it('lets parents correct a missed round to completed with their actor and time', async () => {
    const f = await fixture();
    await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [missed] = (await f.repository.todos.listHistory('id-1')).filter(
      (todo) => todo.status === TodoStatus.missed,
    );
    if (!missed || missed.status !== TodoStatus.missed) throw new Error('missed');
    const corrected = await f.repository.todos.missedCorrect({ ...parent, todo: missed });
    expect(corrected).toMatchObject({
      status: TodoStatus.complete,
      completedBy: 'parent',
      completedAt: '2026-03-09T18:00:00.000Z',
      version: missed.version + 1,
      templateId: missed.templateId,
      roundDate: missed.roundDate,
    });
    expect(corrected).not.toHaveProperty('missedAt');
    const history = await f.repository.todos.listHistory('id-1');
    expect(history.find((todo) => todo.todoId === missed.todoId)).toMatchObject({
      status: TodoStatus.complete,
      completedBy: 'parent',
    });
    expect(history.some((todo) => todo.status === TodoStatus.missed)).toBe(false);
  });

  it('copies labels into generated rounds and supports label history filters', async () => {
    const f = await fixture();
    const label = await f.repository.todos.createLabel('id-1', 'Morning');
    if (label.kind !== 'created') throw new Error('label');
    await f.createTemplate({ labelId: label.label.labelId });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [todo] = await f.repository.todos.listActive(
      'id-1',
      'id-3',
      undefined,
      label.label.labelId,
    );
    expect(todo?.labelId).toBe(label.label.labelId);
    const skipped = await f.repository.todos.archive({ ...parent, todo: todo! });
    expect(skipped?.status).toBe(TodoStatus.skipped);
    const history = await f.repository.todos.listHistory(
      'id-1',
      'id-3',
      undefined,
      label.label.labelId,
    );
    expect(history).toHaveLength(1);
  });

  it('deleting one generated round leaves its template and other rounds untouched', async () => {
    const f = await fixture();
    const template = await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [current] = (await f.repository.todos.listActive('id-1')).filter(
      (todo) => todo.roundDate === '2026-03-09',
    );
    expect(await f.repository.todos.delete({ ...parent, todo: current! })).toBe(true);
    expect(await f.repository.todos.getTemplate('id-1', template.templateId)).toMatchObject({
      status: RecurrenceTemplateStatus.active,
    });
    const history = await f.repository.todos.listHistory('id-1');
    expect(history.some((todo) => todo.roundDate === '2026-03-08')).toBe(true);
    f.setNow('2026-03-10T18:00:00.000Z');
    expect((await f.repository.todos.reconcileDailyRecurrence()).generated).toBe(1);
    expect(
      (await f.repository.todos.listActive('id-1')).some((todo) => todo.roundDate === '2026-03-10'),
    ).toBe(true);
  });

  it('purges assigned templates, generated Todos, recurrence rounds and audit snapshots during child removal', async () => {
    const f = await fixture();
    const template = await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [day8] = await f.repository.todos.listActive('id-1');
    await f.repository.todos.complete({ ...child, todo: day8! });

    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [day9] = (await f.repository.todos.listActive('id-1')).filter(
      (todo) => todo.roundDate === '2026-03-09',
    );
    const reassigned = await f.repository.todos.edit({
      ...parent,
      todo: day9!,
      input: { title: day9!.title, assigneeMemberId: 'id-2' },
    });
    expect(await f.repository.todos.delete({ ...parent, todo: reassigned! })).toBe(true);

    f.setNow('2026-03-10T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const target = await f.repository.getHouseholdMemberTarget('id-1', 'id-3');
    const removal = {
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent'],
    };
    await f.repository.childRemoval.begin(removal);
    await f.repository.childRemoval.purge(removal);
    expect(await f.repository.todos.listTemplates('id-1')).toEqual([]);
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);
    expect(await f.repository.todos.listHistory('id-1')).toEqual([]);
    f.setNow('2026-03-11T18:00:00.000Z');
    expect((await f.repository.todos.reconcileDailyRecurrence()).generated).toBe(0);
    expect(await f.repository.todos.getTemplate('id-1', template.templateId)).toBeNull();
  });

  it('keeps templates tenant-scoped and rejects unknown assignees before persistence', async () => {
    const f = await fixture();
    await f.createTemplate();
    expect(await f.repository.todos.listTemplates('id-6')).toEqual([]);
    expect(
      await f.repository.todos.createTemplate({
        householdId: 'id-1',
        callerMemberId: 'id-2',
        callerSub: 'parent',
        idempotencyKey: 'bad',
        title: 'Bad',
        assigneeMemberId: 'missing',
      }),
    ).toEqual({ kind: 'conflict' });
    const replay = await f.repository.todos.findTemplateCreateReplay({
      householdId: 'id-1',
      callerMemberId: 'id-2',
      callerSub: 'parent',
      idempotencyKey: 'routine',
      title: 'Different',
      assigneeMemberId: 'id-3',
    });
    expect(replay).toEqual({ kind: 'idempotency-conflict' });
  });
  it('preserves reassigned generated Todos for another member and detaches active rollover work during child removal', async () => {
    const f = await fixture();
    const template = await f.createTemplate();
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [day8] = await f.repository.todos.listActive('id-1');
    const moved8 = await f.repository.todos.edit({
      ...parent,
      todo: day8!,
      input: { title: day8!.title, assigneeMemberId: 'id-4' },
    });
    const completed8 = await f.repository.todos.complete({
      callerSub: 'sibling',
      callerMemberId: 'id-4',
      todo: moved8!,
    });
    expect(completed8?.assigneeMemberId).toBe('id-4');

    f.setNow('2026-03-09T18:00:00.000Z');
    await f.repository.todos.reconcileDailyRecurrence();
    const [day9] = (await f.repository.todos.listActive('id-1')).filter(
      (todo) => todo.roundDate === '2026-03-09',
    );
    const moved9 = await f.repository.todos.edit({
      ...parent,
      todo: day9!,
      input: { title: day9!.title, assigneeMemberId: 'id-4' },
    });
    const target = await f.repository.getHouseholdMemberTarget('id-1', 'id-3');
    const removal = {
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent'],
    };
    await f.repository.childRemoval.begin(removal);
    await f.repository.childRemoval.purge(removal);

    expect(await f.repository.todos.getTemplate('id-1', template.templateId)).toBeNull();
    expect(await f.repository.todos.listActive('id-1', 'id-3')).toEqual([]);
    expect(await f.repository.todos.listHistory('id-1', 'id-3')).toEqual([]);
    expect(await f.repository.todos.listHistory('id-1', 'id-4')).toHaveLength(1);
    expect(await f.repository.todos.listHistory('id-1', 'id-4')).toEqual([
      expect.objectContaining({
        todoId: moved8!.todoId,
        status: TodoStatus.complete,
        assigneeMemberId: 'id-4',
      }),
    ]);
    const preserved = await f.repository.todos.listActive('id-1', 'id-4');
    expect(preserved).toEqual([
      expect.objectContaining({
        todoId: moved9!.todoId,
        status: TodoStatus.active,
        assigneeMemberId: 'id-4',
        detachedFromRollover: 1,
        templateId: template.templateId,
        roundDate: '2026-03-09',
      }),
    ]);
    f.setNow('2026-03-12T18:00:00.000Z');
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1', 'id-4')).toEqual(preserved);
  });

  it('skips deterministic generation preconditions without reporting hourly failures', async () => {
    const f = await fixture();
    await f.createTemplate();
    const target = await f.repository.getHouseholdMemberTarget('id-1', 'id-3');
    await f.repository.childRemoval.begin({
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent'],
    });
    f.setNow('2026-03-08T18:00:00.000Z');
    expect(await f.repository.todos.reconcileDailyRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);
  });

  it('caps household templates at 100 and releases capacity when child removal deletes them', async () => {
    const f = await fixture();
    for (let index = 0; index < 100; index++) {
      const result = await f.repository.todos.createTemplate({
        householdId: 'id-1',
        callerMemberId: 'id-2',
        callerSub: 'parent',
        idempotencyKey: `routine-${index}`,
        title: `Routine ${index}`,
        assigneeMemberId: 'id-3',
      });
      expect(result.kind).toBe('created');
    }
    expect(
      await f.repository.todos.createTemplate({
        householdId: 'id-1',
        callerMemberId: 'id-2',
        callerSub: 'parent',
        idempotencyKey: 'overflow',
        title: 'Overflow',
        assigneeMemberId: 'id-3',
      }),
    ).toEqual({ kind: 'limit' });
    const target = await f.repository.getHouseholdMemberTarget('id-1', 'id-3');
    const removal = {
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent'],
    };
    await f.repository.childRemoval.begin(removal);
    await f.repository.childRemoval.purge(removal);
    expect(await f.repository.todos.listTemplates('id-1')).toEqual([]);
    expect(
      await f.repository.todos.createTemplate({
        householdId: 'id-1',
        callerMemberId: 'id-2',
        callerSub: 'parent',
        idempotencyKey: 'after-removal',
        title: 'After removal',
        assigneeMemberId: 'id-2',
      }),
    ).toMatchObject({ kind: 'created' });
  });
});

describe('weekly and monthly recurrence schedules', () => {
  it('calculates Sunday-start week keys, monthly year-month keys, clamp reset and leap years', async () => {
    const timezone = await import('../../../lambdas/shared/timezone');
    expect(timezone.weeklyPeriodStart('2026-03-08')).toBe('2026-03-08');
    expect(timezone.weeklyPeriodStart('2026-03-14')).toBe('2026-03-08');
    expect(timezone.calendarWeekday('2026-03-08')).toBe(0);
    expect(timezone.weeklyDueDate('2026-03-08', 1)).toBe('2026-03-09');
    expect(timezone.monthlyPeriodKey('2026-03-31')).toBe('2026-03');
    expect(timezone.monthlyDueDate('2026-02', 31)).toBe('2026-02-28');
    expect(timezone.monthlyDueDate('2028-02', 31)).toBe('2028-02-29');
    expect(timezone.monthlyDueDate('2026-04', 31)).toBe('2026-04-30');
    expect(timezone.monthlyDueDate('2026-03', 31)).toBe('2026-03-31');
    expect(timezone.daysInMonth('2028-02')).toBe(29);
    expect(timezone.nextRecurrenceBoundary('DAILY', '2026-03-08')).toBe('2026-03-09');
    expect(timezone.nextRecurrenceBoundary('WEEKLY', '2026-03-07')).toBe('2026-03-08');
    expect(timezone.nextRecurrenceBoundary('WEEKLY', '2026-03-08')).toBe('2026-03-15');
    expect(timezone.nextRecurrenceBoundary('MONTHLY', '2026-12-31')).toBe('2027-01-01');
    expect(timezone.recurrenceRoundKey('WEEKLY', '2026-03-11')).toBe('2026-03-08');
    expect(timezone.recurrenceRoundKey('MONTHLY', '2026-03-11')).toBe('2026-03');
    expect(timezone.recurrencePeriodEnded('DAILY', '2026-03-08', '2026-03-08')).toBe(false);
    expect(timezone.recurrencePeriodEnded('DAILY', '2026-03-08', '2026-03-09')).toBe(true);
    expect(timezone.recurrencePeriodEnded('WEEKLY', '2026-03-08', '2026-03-14')).toBe(false);
    expect(timezone.recurrencePeriodEnded('WEEKLY', '2026-03-08', '2026-03-15')).toBe(true);
    expect(timezone.recurrencePeriodEnded('MONTHLY', '2026-03', '2026-03-31')).toBe(false);
    expect(timezone.recurrencePeriodEnded('MONTHLY', '2026-03', '2026-04-01')).toBe(true);
    expect(timezone.recurrenceRoundKey('WEEKLY', '2026-11-01')).toBe('2026-11-01');
    expect(timezone.recurrenceDueDate('WEEKLY', '2026-03-08', { weekday: 6 })).toBe('2026-03-14');
    expect(timezone.recurrenceDueDate('MONTHLY', '2026-02', { dayOfMonth: 31 })).toBe('2026-02-28');
  });

  it('starts weekly generation at the next Sunday and uses the selected due weekday', async () => {
    const f = await fixture();
    const template = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 1,
      title: 'Weekly reading',
    });
    expect(template).toMatchObject({
      frequency: 'WEEKLY',
      weekday: 1,
      startsOn: '2026-03-08',
    });
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    f.setNow('2026-03-08T06:30:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toEqual([
      expect.objectContaining({
        title: 'Weekly reading',
        frequency: 'WEEKLY',
        roundDate: '2026-03-08',
        dueDate: '2026-03-09',
        assigneeMemberId: 'id-3',
        templateId: template.templateId,
      }),
    ]);
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
  });

  it('creates weekly templates mid-week for the following Sunday only', async () => {
    const f = await fixture();
    f.setNow('2026-03-08T18:00:00.000Z'); // Sunday afternoon local
    const template = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 3,
      title: 'Mid-week weekly',
      idempotencyKey: 'weekly-mid',
    });
    expect(template.startsOn).toBe('2026-03-15');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    f.setNow('2026-03-15T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toEqual([
      expect.objectContaining({
        frequency: 'WEEKLY',
        roundDate: '2026-03-15',
        dueDate: '2026-03-18',
      }),
    ]);
  });

  it('does not miss a weekly round until its Saturday ends and reconciles only the current week', async () => {
    const f = await fixture();
    await f.createTemplate({ frequency: 'WEEKLY', weekday: 1, idempotencyKey: 'weekly' });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    f.setNow('2026-03-14T18:00:00.000Z'); // Saturday local
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toHaveLength(1);
    f.setNow('2026-03-22T18:00:00.000Z'); // two weeks later
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 1,
      failures: 0,
    });
    expect((await f.repository.todos.listActive('id-1')).map((todo) => todo.roundDate)).toEqual([
      '2026-03-22',
    ]);
    const history = await f.repository.todos.listHistory('id-1');
    expect(history).toEqual([
      expect.objectContaining({
        status: TodoStatus.missed,
        frequency: 'WEEKLY',
        roundDate: '2026-03-08',
      }),
    ]);
  });

  it('generates monthly templates on the first with clamping and recalculates each month', async () => {
    const f = await fixture();
    f.setNow('2026-03-10T18:00:00.000Z');
    const template = await f.createTemplate({
      frequency: 'MONTHLY',
      dayOfMonth: 31,
      title: 'Monthly deep clean',
      idempotencyKey: 'monthly',
    });
    expect(template.startsOn).toBe('2026-04-01');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    f.setNow('2026-04-01T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    const [april] = await f.repository.todos.listActive('id-1');
    expect(april).toMatchObject({
      frequency: 'MONTHLY',
      roundDate: '2026-04',
      dueDate: '2026-04-30',
      title: 'Monthly deep clean',
    });
    f.setNow('2026-05-01T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 1,
      failures: 0,
    });
    const [may] = await f.repository.todos.listActive('id-1');
    expect(may).toMatchObject({
      frequency: 'MONTHLY',
      roundDate: '2026-05',
      dueDate: '2026-05-31',
    });
    expect(await f.repository.todos.listHistory('id-1')).toEqual([
      expect.objectContaining({
        todoId: april!.todoId,
        status: TodoStatus.missed,
        roundDate: '2026-04',
      }),
    ]);
  });

  it('clamps February in a leap year and resets to the 31st in March', async () => {
    const f = await fixture();
    f.setNow('2028-01-15T18:00:00.000Z');
    await f.createTemplate({
      frequency: 'MONTHLY',
      dayOfMonth: 31,
      title: 'Leap month',
      idempotencyKey: 'leap',
    });
    f.setNow('2028-02-01T06:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    const [february] = await f.repository.todos.listActive('id-1');
    expect(february).toMatchObject({ roundDate: '2028-02', dueDate: '2028-02-29' });
    f.setNow('2028-03-01T06:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 1,
      failures: 0,
    });
    const [march] = await f.repository.todos.listActive('id-1');
    expect(march).toMatchObject({ roundDate: '2028-03', dueDate: '2028-03-31' });
  });

  it('keeps monthly generation idempotent and reconciles only the current month after an outage', async () => {
    const f = await fixture();
    await f.createTemplate({
      frequency: 'MONTHLY',
      dayOfMonth: 15,
      title: 'Monthly check',
      idempotencyKey: 'monthly-idempotent',
    });
    f.setNow('2026-04-01T05:00:00.000Z');
    const results = await Promise.all([
      f.repository.todos.reconcileRecurrence(),
      f.repository.todos.reconcileRecurrence(),
    ]);
    expect(results.reduce((sum, result) => sum + result.generated, 0)).toBe(1);
    expect(await f.repository.todos.listActive('id-1')).toHaveLength(1);
    f.setNow('2026-06-01T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 1,
      failures: 0,
    });
    expect((await f.repository.todos.listActive('id-1')).map((todo) => todo.roundDate)).toEqual([
      '2026-06',
    ]);
    expect((await f.repository.todos.listHistory('id-1')).map((todo) => todo.roundDate)).toEqual([
      '2026-04',
    ]);
  });

  it('applies schedule edits and cadence changes only to future periodic generation', async () => {
    const f = await fixture();
    const template = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 1,
      title: 'Weekly chore',
      idempotencyKey: 'weekly-edit',
    });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const [weeklyTodo] = await f.repository.todos.listActive('id-1');
    const monthly = await f.repository.todos.editTemplate({
      ...parent,
      template,
      input: {
        title: 'Monthly chore',
        assigneeMemberId: 'id-3',
        frequency: 'MONTHLY',
        dayOfMonth: 15,
      },
    });
    expect(monthly.kind).toBe('updated');
    if (monthly.kind !== 'updated') throw new Error('edit');
    expect(monthly.template).toMatchObject({
      frequency: 'MONTHLY',
      dayOfMonth: 15,
      startsOn: '2026-04-01',
      version: 2,
    });
    expect(monthly.template).not.toHaveProperty('weekday');
    expect(await f.repository.todos.get('id-1', weeklyTodo!.todoId)).toEqual(weeklyTodo);
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    f.setNow('2026-04-01T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 1,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toEqual([
      expect.objectContaining({
        title: 'Monthly chore',
        frequency: 'MONTHLY',
        roundDate: '2026-04',
        dueDate: '2026-04-15',
      }),
    ]);
    expect(await f.repository.todos.listHistory('id-1')).toEqual([
      expect.objectContaining({
        todoId: weeklyTodo!.todoId,
        frequency: 'WEEKLY',
        roundDate: '2026-03-08',
        status: TodoStatus.missed,
        title: 'Weekly chore',
      }),
    ]);
  });

  it('edits weekly due weekday without rewriting the current Todo and uses it next week', async () => {
    const f = await fixture();
    const template = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 1,
      title: 'Weekly walk',
      idempotencyKey: 'weekday-edit',
    });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const [current] = await f.repository.todos.listActive('id-1');
    const edited = await f.repository.todos.editTemplate({
      ...parent,
      template,
      input: {
        title: 'Weekly walk',
        assigneeMemberId: 'id-3',
        frequency: 'WEEKLY',
        weekday: 5,
      },
    });
    expect(edited.kind).toBe('updated');
    if (edited.kind !== 'updated') throw new Error('edit');
    expect(edited.template.startsOn).toBe(template.startsOn);
    expect(await f.repository.todos.get('id-1', current!.todoId)).toEqual(current);
    f.setNow('2026-03-15T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    expect(await f.repository.todos.listActive('id-1')).toEqual([
      expect.objectContaining({
        roundDate: '2026-03-15',
        dueDate: '2026-03-20',
      }),
    ]);
    expect(await f.repository.todos.listHistory('id-1')).toContainEqual(
      expect.objectContaining({ todoId: current!.todoId, status: TodoStatus.missed }),
    );
  });

  it('inherits skip, due-date detach, reopen detach, correction, deletion and history for weekly/monthly rounds', async () => {
    const f = await fixture();
    await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 1,
      title: 'Weekly laundry',
      idempotencyKey: 'weekly-lifecycle',
    });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const [weekly] = await f.repository.todos.listActive('id-1');
    const skipped = await f.repository.todos.archive({ ...parent, todo: weekly! });
    expect(skipped).toMatchObject({ status: TodoStatus.skipped, frequency: 'WEEKLY' });
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);
    expect(await f.repository.todos.listHistory('id-1', 'id-3')).toEqual([
      expect.objectContaining({ todoId: weekly!.todoId, status: TodoStatus.skipped }),
    ]);

    f.setNow('2026-03-15T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const [secondWeek] = await f.repository.todos.listActive('id-1');
    const detached = await f.repository.todos.edit({
      ...parent,
      todo: secondWeek!,
      input: {
        title: secondWeek!.title,
        assigneeMemberId: secondWeek!.assigneeMemberId,
        dueDate: '2026-04-10',
      },
    });
    expect(detached).toMatchObject({
      frequency: 'WEEKLY',
      roundDate: '2026-03-15',
      detachedFromRollover: 1,
      dueDate: '2026-04-10',
    });

    f.setNow('2026-03-22T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    expect(
      (await f.repository.todos.listActive('id-1')).some(
        (todo) => todo.todoId === detached!.todoId,
      ),
    ).toBe(true);
    const [thirdWeek] = (await f.repository.todos.listActive('id-1')).filter(
      (todo) => todo.roundDate === '2026-03-22',
    );
    const completed = await f.repository.todos.complete({ ...child, todo: thirdWeek! });
    const reopened = await f.repository.todos.reopen({ ...parent, todo: completed! });
    expect(reopened).toMatchObject({
      status: TodoStatus.active,
      frequency: 'WEEKLY',
      roundDate: '2026-03-22',
      detachedFromRollover: 1,
    });
    expect(
      (await f.repository.todos.listHistory('id-1')).some(
        (todo) => todo.todoId === thirdWeek!.todoId,
      ),
    ).toBe(false);
    f.setNow('2026-03-29T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    expect(
      (await f.repository.todos.listActive('id-1')).some(
        (todo) => todo.todoId === thirdWeek!.todoId,
      ),
    ).toBe(true);

    const monthly = await f.createTemplate({
      frequency: 'MONTHLY',
      dayOfMonth: 10,
      title: 'Monthly repair',
      idempotencyKey: 'monthly-lifecycle',
      assigneeMemberId: 'id-4',
    });
    expect(monthly.startsOn).toBe('2026-04-01');
    f.setNow('2026-04-01T05:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const monthlyTodo = (await f.repository.todos.listActive('id-1', 'id-4')).find(
      (todo) => todo.templateId === monthly.templateId,
    )!;
    f.setNow('2026-05-01T05:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const missedMonthly = (await f.repository.todos.listHistory('id-1', 'id-4')).find(
      (todo) => todo.todoId === monthlyTodo.todoId,
    );
    expect(missedMonthly).toMatchObject({ status: TodoStatus.missed, frequency: 'MONTHLY' });
    if (!missedMonthly || missedMonthly.status !== TodoStatus.missed) throw new Error('missed');
    const corrected = await f.repository.todos.missedCorrect({
      ...parent,
      todo: missedMonthly,
    });
    expect(corrected).toMatchObject({
      status: TodoStatus.complete,
      frequency: 'MONTHLY',
      completedBy: 'parent',
      completedAt: '2026-05-01T05:00:00.000Z',
    });
    const may = (await f.repository.todos.listActive('id-1', 'id-4')).find(
      (todo) => todo.templateId === monthly.templateId,
    )!;
    expect(await f.repository.todos.delete({ ...parent, todo: may })).toBe(true);
    f.setNow('2026-06-01T05:00:00.000Z');
    expect((await f.repository.todos.reconcileRecurrence()).failures).toBe(0);
    expect(
      (await f.repository.todos.listActive('id-1', 'id-4')).some(
        (todo) => todo.templateId === monthly.templateId && todo.roundDate === '2026-06',
      ),
    ).toBe(true);
  });

  it('removes non-daily templates, round markers, generated Todos and history during child removal', async () => {
    const f = await fixture();
    const weekly = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 2,
      title: 'Weekly bins',
      idempotencyKey: 'weekly-removal',
    });
    const monthly = await f.createTemplate({
      frequency: 'MONTHLY',
      dayOfMonth: 31,
      title: 'Monthly filters',
      idempotencyKey: 'monthly-removal',
    });
    expect(weekly.frequency).toBe('WEEKLY');
    expect(monthly.frequency).toBe('MONTHLY');
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const [weeklyTodo] = await f.repository.todos.listActive('id-1');
    await f.repository.todos.complete({ ...child, todo: weeklyTodo! });
    f.setNow('2026-04-01T05:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const target = await f.repository.getHouseholdMemberTarget('id-1', 'id-3');
    const removal = {
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent'],
    };
    await f.repository.childRemoval.begin(removal);
    await f.repository.childRemoval.purge(removal);
    expect(await f.repository.todos.listTemplates('id-1')).toEqual([]);
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);
    expect(await f.repository.todos.listHistory('id-1')).toEqual([]);
    f.setNow('2026-05-01T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
  });

  it('starts a changed cadence at the next boundary of the new cadence', async () => {
    const f = await fixture();
    f.setNow('2026-03-08T18:00:00.000Z'); // Sunday local
    const weekly = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 1,
      title: 'Weekly Sunday edit',
      idempotencyKey: 'weekly-sunday-edit',
    });
    expect(weekly.startsOn).toBe('2026-03-15');
    const daily = await f.repository.todos.editTemplate({
      ...parent,
      template: weekly,
      input: {
        title: 'Weekly Sunday edit',
        assigneeMemberId: 'id-3',
        frequency: 'DAILY',
      },
    });
    expect(daily.kind).toBe('updated');
    if (daily.kind !== 'updated') throw new Error('edit');
    expect(daily.template).toMatchObject({ frequency: 'DAILY', startsOn: '2026-03-09' });
    f.setNow('2026-03-09T18:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    expect(await f.repository.todos.listActive('id-1')).toEqual([
      expect.objectContaining({
        frequency: 'DAILY',
        roundDate: '2026-03-09',
        dueDate: '2026-03-09',
      }),
    ]);

    const midweek = await fixture();
    await midweek.createTemplate({
      frequency: 'DAILY',
      title: 'Daily to weekly',
      idempotencyKey: 'daily-midweek',
    });
    midweek.setNow('2026-03-10T18:00:00.000Z'); // Tuesday local
    const dailyTemplate = (await midweek.repository.todos.listTemplates('id-1'))[0]!;
    const converted = await midweek.repository.todos.editTemplate({
      ...parent,
      template: dailyTemplate,
      input: {
        title: 'Daily to weekly',
        assigneeMemberId: 'id-3',
        frequency: 'WEEKLY',
        weekday: 2,
      },
    });
    expect(converted.kind).toBe('updated');
    if (converted.kind !== 'updated') throw new Error('edit');
    expect(converted.template).toMatchObject({
      frequency: 'WEEKLY',
      weekday: 2,
      startsOn: '2026-03-15',
    });
    expect(await midweek.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
    midweek.setNow('2026-03-15T05:00:00.000Z');
    expect(await midweek.repository.todos.reconcileRecurrence()).toEqual({
      generated: 1,
      missed: 0,
      failures: 0,
    });
    expect(await midweek.repository.todos.listActive('id-1')).toEqual([
      expect.objectContaining({
        frequency: 'WEEKLY',
        roundDate: '2026-03-15',
        dueDate: '2026-03-17',
      }),
    ]);
  });

  it('rejects stored rollover entries whose round key does not match their cadence', async () => {
    const { TodoRepository } = await import('../../../lambdas/todos/repository');
    const row = {
      pk: 'RECURRENCE#ROLLOVER',
      sk: 'TODO#id-1#todo-1',
      householdId: 'id-1',
      todoId: 'todo-1',
      templateId: 'template',
      frequency: 'MONTHLY',
      roundDate: '2026-03-15',
    };
    const store = {
      read: async () => null,
      query: async (pk: string) => (pk === 'RECURRENCE#ROLLOVER' ? [{ ...row }] : []),
      transact: async () => false,
    };
    const repository = new TodoRepository(
      store,
      () => 'new-id',
      () => new Date(baseInstant),
    );
    expect(await repository.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 1,
    });
  });

  it('removes a template after cadence changes while deleting markers from each prior cadence', async () => {
    const f = await fixture();
    const daily = await f.createTemplate({
      frequency: 'DAILY',
      title: 'Cadence changing',
      idempotencyKey: 'cadence-removal',
    });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const edited = await f.repository.todos.editTemplate({
      ...parent,
      template: daily,
      input: {
        title: 'Cadence changing',
        assigneeMemberId: 'id-3',
        frequency: 'WEEKLY',
        weekday: 1,
      },
    });
    expect(edited.kind).toBe('updated');
    if (edited.kind !== 'updated') throw new Error('edit');
    expect(edited.template.startsOn).toBe('2026-03-15');
    f.setNow('2026-03-15T05:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const target = await f.repository.getHouseholdMemberTarget('id-1', 'id-3');
    const removal = {
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent'],
    };
    await f.repository.childRemoval.begin(removal);
    await expect(f.repository.childRemoval.purge(removal)).resolves.toBeUndefined();
    expect(await f.repository.todos.listTemplates('id-1')).toEqual([]);
    expect(await f.repository.todos.listActive('id-1')).toEqual([]);
    expect(await f.repository.todos.listHistory('id-1')).toEqual([]);
    f.setNow('2026-03-22T05:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 0,
      failures: 0,
    });
  });

  it('retires weekly and monthly templates without deleting existing rounds', async () => {
    const f = await fixture();
    const weekly = await f.createTemplate({
      frequency: 'WEEKLY',
      weekday: 1,
      title: 'Weekly retire',
      idempotencyKey: 'weekly-retire',
    });
    f.setNow('2026-03-08T18:00:00.000Z');
    await f.repository.todos.reconcileRecurrence();
    const retired = await f.repository.todos.retireTemplate({ ...parent, template: weekly });
    expect(retired.kind).toBe('updated');
    expect(await f.repository.todos.listActive('id-1')).toHaveLength(1);
    f.setNow('2026-03-15T18:00:00.000Z');
    expect(await f.repository.todos.reconcileRecurrence()).toEqual({
      generated: 0,
      missed: 1,
      failures: 0,
    });
    expect(await f.repository.todos.listHistory('id-1')).toContainEqual(
      expect.objectContaining({
        templateId: weekly.templateId,
        status: TodoStatus.missed,
        roundDate: '2026-03-08',
      }),
    );
    expect(await f.repository.todos.listTemplates('id-1')).toEqual([
      expect.objectContaining({ templateId: weekly.templateId, status: 'RETIRED' }),
    ]);
  });

  it('defaults legacy template and generated Todo records without a frequency to daily', async () => {
    const { TodoRepository } = await import('../../../lambdas/todos/repository');
    const templateRow = {
      pk: 'HOUSEHOLD#id-1',
      sk: 'RECURRENCE_TEMPLATE#legacy',
      householdId: 'id-1',
      templateId: 'legacy',
      title: 'Legacy daily',
      assigneeMemberId: 'id-3',
      status: RecurrenceTemplateStatus.active,
      version: 1,
      createdBy: 'parent',
      createdAt: '2026-03-01T12:00:00.000Z',
      createdOn: '2026-03-01',
      startsOn: '2026-03-02',
      creationReceiptId: 'a'.repeat(64),
    };
    const todoRow = {
      pk: 'HOUSEHOLD#id-1',
      sk: 'TODO#legacy-todo',
      householdId: 'id-1',
      todoId: 'legacy-todo',
      title: 'Legacy generated',
      assigneeMemberId: 'id-3',
      dueDate: '2026-03-02',
      status: TodoStatus.active,
      version: 1,
      createdBy: 'system:recurrence',
      createdAt: '2026-03-02T06:00:00.000Z',
      templateId: 'legacy',
      roundDate: '2026-03-02',
    };
    const rows = new Map([
      [`${templateRow.pk}\0${templateRow.sk}`, templateRow],
      [`${todoRow.pk}\0${todoRow.sk}`, todoRow],
    ]);
    const store = {
      read: async (requested: { pk: string; sk: string }) => {
        const value = rows.get(`${requested.pk}\0${requested.sk}`);
        return value ? { ...value } : null;
      },
      query: async (pk: string, prefix: string) =>
        [...rows.values()]
          .filter((value) => value.pk === pk && value.sk.startsWith(prefix))
          .map((value) => ({ ...value })),
      transact: async () => false,
    };
    const repository = new TodoRepository(
      store,
      () => 'new-id',
      () => new Date(baseInstant),
    );
    expect(await repository.getTemplate('id-1', 'legacy')).toMatchObject({
      templateId: 'legacy',
      frequency: 'DAILY',
    });
    expect(await repository.get('id-1', 'legacy-todo')).toMatchObject({
      todoId: 'legacy-todo',
      frequency: 'DAILY',
      roundDate: '2026-03-02',
    });
  });
});
