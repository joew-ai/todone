import { expect, type Page, type Route } from '@playwright/test';
import { Capability } from '../../shared/authorizationCapabilities';
import {
  RecurrenceApi,
  RecurrenceTemplateStatus,
  type RecurrenceTemplate,
} from '../../shared/recurrenceContract';
import { RecurrenceFrequency, TodoApi, TodoStatus } from '../../shared/todoContract';
import { IDEMPOTENCY_HEADER } from '../../shared/familyAccountContract';
import { installSessionHttpFixture, signInSynthetic, syntheticAccounts } from './browserSession';

export const routine: RecurrenceTemplate = {
  templateId: 'brush-teeth',
  title: 'Brush teeth',
  assigneeMemberId: syntheticAccounts.childtwo.memberId,
  frequency: RecurrenceFrequency.daily,
  status: RecurrenceTemplateStatus.active,
  version: 1,
  startsOn: '2026-12-18',
  allowedActions: [Capability.recurrenceTemplateEdit, Capability.recurrenceTemplateRetire],
};

export async function routineFixture(
  page: Page,
  options: {
    templates?: RecurrenceTemplate[];
    failTemplates?: boolean;
    onTemplateWrite?: (route: Route, method: string) => Promise<void>;
  } = {},
) {
  const state = {
    templates: options.templates ?? [],
    failTemplates: options.failTemplates ?? false,
    writes: [] as string[],
    requests: [] as Array<{
      method: string;
      path: string;
      body: Record<string, unknown>;
    }>,
  };
  const parentMember = {
    memberId: syntheticAccounts.parentone.memberId,
    username: syntheticAccounts.parentone.username,
    displayName: syntheticAccounts.parentone.displayName,
    color: syntheticAccounts.parentone.color,
    allowedActions: [Capability.todoAssign],
  };
  const childMember = {
    memberId: syntheticAccounts.childtwo.memberId,
    username: syntheticAccounts.childtwo.username,
    displayName: syntheticAccounts.childtwo.displayName,
    color: syntheticAccounts.childtwo.color,
    allowedActions: [Capability.todoAssign],
  };
  await page.clock.setFixedTime(new Date('2026-12-18T12:00:00.000Z'));
  await installSessionHttpFixture(
    page.context(),
    async (route, caller) => {
      expect(caller).toBe('parentone');
      const request = route.request();
      if (
        request.method() === 'GET' &&
        request.headers()[TodoApi.viewHeader] === TodoApi.assigneesView
      ) {
        await route.fulfill({
          headers: { 'cache-control': 'no-store' },
          json: { members: [parentMember, childMember] },
        });
        return;
      }
      await route.fulfill({
        headers: { 'cache-control': 'no-store' },
        json: { members: [parentMember, childMember], todos: [], labels: [] },
      });
    },
    async (route, caller) => {
      expect(caller).toBe('parentone');
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' && path === RecurrenceApi.templates) {
        if (state.failTemplates)
          return route.fulfill({
            status: 503,
            headers: { 'cache-control': 'no-store' },
            json: { error: { code: 'UNAVAILABLE' } },
          });
        return route.fulfill({
          headers: { 'cache-control': 'no-store' },
          json: { templates: state.templates, labels: [] },
        });
      }
      if (options.onTemplateWrite) return options.onTemplateWrite(route, request.method());
      state.writes.push(request.method());
      const body = request.postDataJSON() as Record<string, unknown>;
      state.requests.push({ method: request.method(), path, body });
      if (request.method() === 'POST' && path === RecurrenceApi.templates) {
        expect(request.headers()[IDEMPOTENCY_HEADER]).toBeTruthy();
        const created: RecurrenceTemplate = {
          ...routine,
          templateId: `created-routine-${state.templates.length + 1}`,
          title: body.title as string,
          assigneeMemberId: body.assigneeMemberId as string,
          frequency: (body.frequency as RecurrenceTemplate['frequency']) ?? routine.frequency,
          startsOn:
            (body.startsOn as string | undefined) ??
            (body.frequency === 'WEEKLY'
              ? '2026-12-20'
              : body.frequency === 'MONTHLY'
                ? '2027-01-01'
                : routine.startsOn),
          ...(typeof body.weekday === 'number' ? { weekday: body.weekday } : {}),
          ...(typeof body.dayOfMonth === 'number' ? { dayOfMonth: body.dayOfMonth } : {}),
          ...(body.labelId ? { labelId: body.labelId as string } : {}),
          version: 1,
        };
        state.templates = [...state.templates, created];
        return route.fulfill({ status: 201, json: { template: created } });
      }
      const template = state.templates[0]!;
      if (request.method() === 'PUT' && path === RecurrenceApi.editTemplate(template.templateId)) {
        expect(body.version).toBe(template.version);
        const { weekday: _weekday, dayOfMonth: _dayOfMonth, ...base } = template;
        const updated: RecurrenceTemplate = {
          ...base,
          title: body.title as string,
          assigneeMemberId: body.assigneeMemberId as string,
          frequency: (body.frequency as RecurrenceTemplate['frequency']) ?? template.frequency,
          startsOn:
            (body.startsOn as string | undefined) ??
            (body.frequency === 'WEEKLY'
              ? '2026-12-20'
              : body.frequency === 'MONTHLY'
                ? '2027-01-01'
                : body.frequency === 'DAILY'
                  ? '2026-12-18'
                  : template.startsOn),
          ...(typeof body.weekday === 'number' ? { weekday: body.weekday } : {}),
          ...(typeof body.dayOfMonth === 'number' ? { dayOfMonth: body.dayOfMonth } : {}),
          version: template.version + 1,
        };
        state.templates = state.templates.map((row) =>
          row.templateId === updated.templateId ? updated : row,
        );
        return route.fulfill({ json: { template: updated } });
      }
      if (
        request.method() === 'DELETE' &&
        path === RecurrenceApi.retireTemplate(template.templateId)
      ) {
        expect(body.version).toBe(template.version);
        const retired = {
          ...template,
          status: RecurrenceTemplateStatus.retired,
          version: template.version + 1,
          allowedActions: [],
        };
        state.templates = state.templates.map((row) =>
          row.templateId === retired.templateId ? retired : row,
        );
        return route.fulfill({ json: { template: retired } });
      }
      throw new Error(`Unexpected recurrence request ${request.method()} ${path}`);
    },
  );
  await signInSynthetic(page, 'parentone');
  return state;
}

export const missedGeneratedTodo = {
  todoId: 'missed-round',
  title: 'Brush teeth',
  assigneeMemberId: syntheticAccounts.childtwo.memberId,
  dueDate: '2026-12-17',
  templateId: 'routine-template',
  roundDate: '2026-12-17',
  frequency: RecurrenceFrequency.daily,
  status: TodoStatus.missed,
  version: 2,
  missedAt: '2026-12-18T06:00:00.000Z',
  assignee: {
    memberId: syntheticAccounts.childtwo.memberId,
    displayName: syntheticAccounts.childtwo.displayName,
    color: syntheticAccounts.childtwo.color,
  },
  allowedActions: [Capability.recurrenceMissedCorrect, Capability.todoDelete],
};
const { missedAt: _missedAt, ...skippedBase } = missedGeneratedTodo;
export const skippedGeneratedTodo = {
  ...skippedBase,
  todoId: 'skipped-round',
  roundDate: '2026-12-16',
  dueDate: '2026-12-16',
  status: TodoStatus.skipped,
  version: 2,
  skippedAt: '2026-12-17T12:00:00.000Z',
  skippedBy: {
    memberId: syntheticAccounts.parentone.memberId,
    displayName: syntheticAccounts.parentone.displayName,
    color: syntheticAccounts.parentone.color,
  },
  allowedActions: [Capability.todoDelete],
};
export const activeGeneratedTodo = {
  todoId: 'active-round',
  title: 'Brush teeth',
  assigneeMemberId: syntheticAccounts.childtwo.memberId,
  dueDate: '2026-12-18',
  templateId: 'routine-template',
  roundDate: '2026-12-18',
  frequency: RecurrenceFrequency.daily,
  status: TodoStatus.active,
  version: 1,
  allowedActions: [Capability.todoComplete],
};
