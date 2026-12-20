import { expect, type Page, type Route } from '@playwright/test';
import { Capability } from '../../shared/authorizationCapabilities';
import {
  RecurrenceApi,
  RecurrenceTemplateStatus,
  type RecurrenceTemplate,
} from '../../shared/recurrenceContract';
import { TodoApi, TodoStatus } from '../../shared/todoContract';
import { IDEMPOTENCY_HEADER } from '../../shared/familyAccountContract';
import { installSessionHttpFixture, signInSynthetic, syntheticAccounts } from './browserSession';

export const routine: RecurrenceTemplate = {
  templateId: 'brush-teeth',
  title: 'Brush teeth',
  assigneeMemberId: syntheticAccounts.childtwo.memberId,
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
      if (options.onTemplateWrite) {
        state.writes.push(request.method());
        return options.onTemplateWrite(route, request.method());
      }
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
      state.writes.push(request.method());
      if (request.method() === 'POST' && path === RecurrenceApi.templates) {
        expect(request.headers()[IDEMPOTENCY_HEADER]).toBeTruthy();
        const body = request.postDataJSON();
        const created: RecurrenceTemplate = {
          ...routine,
          templateId: 'created-routine',
          title: body.title,
          assigneeMemberId: body.assigneeMemberId,
          ...(body.labelId ? { labelId: body.labelId } : {}),
          version: 1,
        };
        state.templates = [...state.templates, created];
        return route.fulfill({ status: 201, json: { template: created } });
      }
      const template = state.templates[0]!;
      if (request.method() === 'PUT' && path === RecurrenceApi.editTemplate(template.templateId)) {
        const body = request.postDataJSON();
        expect(body.version).toBe(template.version);
        const updated = {
          ...template,
          title: body.title,
          assigneeMemberId: body.assigneeMemberId,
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
        const body = request.postDataJSON();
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
  status: TodoStatus.active,
  version: 1,
  allowedActions: [Capability.todoComplete],
};
