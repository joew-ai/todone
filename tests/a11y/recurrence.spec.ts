import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { TodoStatus, type ActiveTodo } from '../../shared/todoContract';
import { Capability } from '../../shared/authorizationCapabilities';
import { RecurrenceTemplateStatus } from '../../shared/recurrenceContract';
import { historyFixture, link } from '../helpers/todoHistoryFixtures';
import {
  missedGeneratedTodo,
  skippedGeneratedTodo,
  routine,
  routineFixture,
} from '../helpers/recurrenceFixtures';

async function checkAccessibility(page: Page, info: TestInfo, state: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
  const viewport = page.viewportSize()!;
  await page.screenshot({ path: info.outputPath(`${state}.png`), fullPage: true });
  await page.setViewportSize({ width: 320, height: 844 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  await page.screenshot({ path: info.outputPath(`${state}-320.png`), fullPage: true });
  await page.setViewportSize({ width: 640, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  await page.screenshot({ path: info.outputPath(`${state}-zoom-200.png`), fullPage: true });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '';
  });
  await page.setViewportSize(viewport);
}

test('parent routine list, form and retire dialog remain accessible at compact and reflow widths', async ({
  page,
}, info) => {
  const retired = {
    ...routine,
    templateId: 'fold-laundry',
    title: 'Fold laundry',
    status: RecurrenceTemplateStatus.retired,
    version: 2,
    allowedActions: [],
  };
  await routineFixture(page, { templates: [routine, retired] });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Brush teeth', exact: true })).toBeVisible();
  await checkAccessibility(page, info, 'routine-list');
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await checkAccessibility(page, info, 'routine-create');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Retire Brush teeth', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await checkAccessibility(page, info, 'routine-retire');
});

test('routine empty and failure states keep recoverable accessible feedback', async ({
  page,
}, info) => {
  const state = await routineFixture(page, { templates: [], failTemplates: true });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('We couldn’t load the routines');
  await checkAccessibility(page, info, 'routine-failure');
  state.failTemplates = false;
  await page.getByRole('alert').getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'No routines yet.' })).toBeVisible();
  await checkAccessibility(page, info, 'routine-empty');
});

test('missed, skipped and completed generated history status text is accessible without relying on color', async ({
  page,
}, info) => {
  const completed = {
    ...missedGeneratedTodo,
    todoId: 'completed-round',
    roundDate: '2026-12-15',
    dueDate: '2026-12-15',
    status: TodoStatus.complete,
    missedAt: undefined,
    completedAt: '2026-12-15T20:00:00.000Z',
    completedBy: missedGeneratedTodo.assignee,
    allowedActions: [],
  };
  const rows = [
    { ...missedGeneratedTodo, allowedActions: [] },
    { ...skippedGeneratedTodo, allowedActions: [] },
    completed,
  ];
  await historyFixture(page, rows, [], true);
  await link(page, 'History').click();
  await expect(page.locator('.history-missed')).toBeVisible();
  await expect(page.locator('.history-status').filter({ hasText: 'Skipped' })).toBeVisible();
  await expect(page.getByText(/Completed by/)).toBeVisible();
  await checkAccessibility(page, info, 'routine-history');
});

test('current and detached generated Todos keep ordinary Todo hierarchy and recurrence context', async ({
  page,
}, info) => {
  const detached: ActiveTodo = {
    todoId: 'detached-round',
    title: 'Brush teeth',
    assigneeMemberId: 'parent-house-child',
    dueDate: '2026-12-20',
    templateId: 'routine-template',
    roundDate: '2026-12-18',
    detachedFromRollover: true,
    status: TodoStatus.active,
    version: 2,
    allowedActions: [Capability.todoComplete],
  };
  const current: ActiveTodo = {
    todoId: 'current-round',
    title: 'Make bed',
    assigneeMemberId: 'parent-house-child',
    dueDate: '2026-12-21',
    templateId: 'bed-template',
    roundDate: '2026-12-21',
    status: TodoStatus.active,
    version: 1,
    allowedActions: [Capability.todoComplete],
  };
  await historyFixture(page, [detached, current], []);
  await expect(page.getByText('Daily routine · ordinary work', { exact: true })).toBeVisible();
  await expect(page.getByText('Daily routine · Dec 21, 2026', { exact: true })).toBeVisible();
  await expect(page.getByText('Daily routine · Dec 18, 2026')).toHaveCount(0);
  await checkAccessibility(page, info, 'routine-current-detached');
});

test('weekly and monthly routine controls and generated history context remain accessible', async ({
  page,
}, info) => {
  const weekly = {
    ...routine,
    templateId: 'weekly-reading',
    title: 'Weekly reading',
    frequency: 'WEEKLY' as const,
    weekday: 3,
    startsOn: '2026-12-20',
  };
  const monthly = {
    ...routine,
    templateId: 'monthly-clean',
    title: 'Monthly deep clean',
    frequency: 'MONTHLY' as const,
    dayOfMonth: 31,
    startsOn: '2027-01-01',
  };
  await routineFixture(page, { templates: [weekly, monthly] });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await expect(page.getByText('Weekly · due Wednesday · starts Dec 20, 2026')).toBeVisible();
  await checkAccessibility(page, info, 'routine-weekly-monthly-list');
  await page.getByRole('button', { name: 'Edit Weekly reading', exact: true }).click();
  await checkAccessibility(page, info, 'routine-weekly-edit');
  await page.getByLabel('Repeat', { exact: true }).selectOption('MONTHLY');
  await checkAccessibility(page, info, 'routine-monthly-edit');
});
