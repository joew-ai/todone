import { expect, test } from '@playwright/test';
import { Capability } from '../../shared/authorizationCapabilities';
import { TodoStatus, TodoApi, type ActiveTodo } from '../../shared/todoContract';
import { RecurrenceApi } from '../../shared/recurrenceContract';
import {
  routineFixture,
  routine,
  missedGeneratedTodo,
  skippedGeneratedTodo,
  activeGeneratedTodo,
} from '../helpers/recurrenceFixtures';
import { historyFixture, choose, link } from '../helpers/todoHistoryFixtures';
import {
  installSessionHttpFixture,
  signInSynthetic,
  syntheticAccounts,
} from '../helpers/browserSession';

test('a parent creates, edits and retires a daily routine with keyboard-accessible feedback', async ({
  page,
}) => {
  const state = await routineFixture(page, { templates: [] });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await expect(page).toHaveURL(/\/routines$/);
  await expect(page.getByRole('heading', { name: 'Routines', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'No routines yet.', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create a routine' })).toBeVisible();
  const title = page.getByLabel('Title', { exact: true });
  await title.fill('  Brush teeth  ');
  await page
    .getByLabel('Assign to', { exact: true })
    .selectOption(syntheticAccounts.childtwo.memberId);
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await expect(page.getByText('Routine created.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Brush teeth', exact: true })).toBeVisible();
  expect(state.writes).toEqual(['POST']);

  await page.getByRole('button', { name: 'Edit Brush teeth', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edit routine' })).toBeVisible();
  await page.getByLabel('Title', { exact: true }).fill('Brush and floss');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Routine updated.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Brush and floss', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Retire Brush and floss', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Future Todos stop being created');
  await dialog.getByRole('button', { name: 'Retire routine', exact: true }).click();
  await expect(page.getByText('Routine retired.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Retired routines', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Brush and floss', exact: true })).toBeVisible();
  expect(state.writes).toEqual(['POST', 'PUT', 'DELETE']);
});

test('routine loading failure offers an accessible retry without claiming success', async ({
  page,
}) => {
  const state = await routineFixture(page, { templates: [routine], failTemplates: true });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('We couldn’t load the routines');
  await expect(page.getByRole('heading', { name: 'Brush teeth', exact: true })).toHaveCount(0);
  state.failTemplates = false;
  await page.getByRole('alert').getByRole('button', { name: 'Try again', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Brush teeth', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Edit Brush teeth', exact: true })).toBeVisible();
});

test('child history shows explicit missed and skipped labels without parent correction controls', async ({
  page,
}) => {
  const childRows = [
    { ...missedGeneratedTodo, allowedActions: [] },
    { ...skippedGeneratedTodo, allowedActions: [] },
  ];
  await historyFixture(page, childRows, [], true);
  await link(page, 'History').click();
  await expect(page.locator('.history-missed')).toBeVisible();
  await expect(page.locator('.history-status').filter({ hasText: 'Skipped' })).toBeVisible();
  await expect(page.locator('.history-missed')).toHaveClass(/text-danger/);
  await expect(page.getByRole('button', { name: 'Actions for Brush teeth' })).toHaveCount(0);
});

test('a parent corrects a historical missed round and sees explicit completed metadata', async ({
  page,
}) => {
  const parent = {
    memberId: 'parent-member',
    displayName: 'Alex',
    color: 'PINE' as const,
  };
  const corrected = {
    ...missedGeneratedTodo,
    status: TodoStatus.complete,
    version: 3,
    completedBy: parent,
    completedAt: '2026-12-19T15:00:00.000Z',
    missedAt: undefined,
    allowedActions: [
      Capability.todoArchive,
      Capability.todoDelete,
      Capability.todoLabelAssign,
      Capability.todoReopen,
    ],
  };
  const state = await historyFixture(
    page,
    [missedGeneratedTodo, skippedGeneratedTodo],
    [{ action: 'missedCorrect', before: missedGeneratedTodo, after: corrected }],
  );
  await link(page, 'History').click();
  await expect(page.locator('.history-missed')).toBeVisible();
  await expect(page.locator('.history-status').filter({ hasText: 'Skipped' })).toBeVisible();
  const missedRow = page.locator('li').filter({ hasText: 'Daily routine · Dec 17, 2026' });
  await missedRow
    .getByRole('button', { name: 'Actions for Brush teeth', exact: true })
    .press('Enter');
  await page.getByRole('button', { name: 'Mark completed', exact: true }).press('Enter');
  await expect(page.getByText('Marked completed.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Completed by Alex/)).toBeVisible();
  await expect(page.locator('.history-missed')).toHaveCount(0);
  expect(state.steps).toEqual([]);
});

test('active generated work shows recurrence context and archive requires irreversible skip confirmation', async ({
  page,
}) => {
  const active: ActiveTodo = {
    ...activeGeneratedTodo,
    assigneeMemberId: 'parent-house-child',
    allowedActions: [
      Capability.todoArchive,
      Capability.todoComplete,
      Capability.todoDelete,
      Capability.todoEdit,
      Capability.todoLabelAssign,
    ],
  };
  const skipped = {
    ...missedGeneratedTodo,
    todoId: active.todoId,
    roundDate: active.roundDate,
    dueDate: active.dueDate,
    title: active.title,
    assigneeMemberId: active.assigneeMemberId,
    assignee: {
      memberId: 'parent-house-child',
      displayName: 'Amelia-Rose Thompson Nguyen',
      color: 'LAKE' as const,
    },
    status: TodoStatus.skipped,
    version: 2,
    skippedAt: '2026-12-18T12:00:00.000Z',
    skippedBy: {
      memberId: 'parent-member',
      displayName: 'Alex',
      color: 'PINE' as const,
    },
    missedAt: undefined,
  };
  const state = await historyFixture(
    page,
    [active],
    [{ action: 'archive', before: active, after: skipped }],
  );
  await expect(page.getByText(/Daily routine · Dec 18, 2026/)).toBeVisible();
  await choose(page, active, 'Archive');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('cannot be undone');
  await dialog.getByRole('button', { name: 'Skip round', exact: true }).click();
  await expect(page.getByText('Round skipped.', { exact: true })).toBeVisible();
  await link(page, 'History').click();
  await expect(page.locator('.history-status').filter({ hasText: 'Skipped' })).toBeVisible();
  expect(state.steps).toEqual([]);
});
test('a denied retirement closes the confirmation dialog and focuses the recoverable alert', async ({
  page,
}) => {
  await routineFixture(page, {
    templates: [routine],
    onTemplateWrite: async (route, method) => {
      expect(method).toBe('DELETE');
      await route.fulfill({
        status: 403,
        headers: { 'cache-control': 'no-store' },
        json: { error: { code: 'MEMBER_ACCESS_UNAVAILABLE' } },
      });
    },
  });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await page.getByRole('button', { name: 'Retire Brush teeth', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Retire routine', exact: true })
    .click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.getByRole('alert')).toBeFocused();
  await expect(page.getByText('No routines yet.')).toHaveCount(0);
});

test('a parent configures weekly and monthly cadence with plain-language boundaries and clamping', async ({
  page,
}) => {
  const state = await routineFixture(page, { templates: [] });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Weekly reading');
  await page
    .getByLabel('Assign to', { exact: true })
    .selectOption(syntheticAccounts.childtwo.memberId);
  await page.getByLabel('Repeat', { exact: true }).selectOption('WEEKLY');
  const weekday = page.getByLabel('Due weekday', { exact: true });
  await expect(weekday).toBeVisible();
  await weekday.selectOption({ label: 'Wednesday' });
  await expect(page.getByText(/Weekly routines start on Sundays\./)).toBeVisible();
  await expect(page.getByText('The first Todo will appear on Dec 20, 2026.')).toBeVisible();
  await page.getByRole('button', { name: 'Create routine', exact: true }).press('Enter');
  await expect(page.getByText('Routine created.', { exact: false })).toBeVisible();
  await expect(page.getByText('Weekly · due Wednesday · starts Dec 20, 2026')).toBeVisible();
  expect(state.requests[0]!.body).toMatchObject({
    title: 'Weekly reading',
    assigneeMemberId: syntheticAccounts.childtwo.memberId,
    frequency: 'WEEKLY',
    weekday: 3,
  });
  expect(state.requests[0]!.body).not.toHaveProperty('dayOfMonth');

  await page.getByRole('button', { name: 'Edit Weekly reading', exact: true }).click();
  await expect(
    page.getByText('Weekly · due Wednesday · starts Dec 20, 2026', { exact: true }),
  ).toBeVisible();
  await page.getByLabel('Repeat', { exact: true }).selectOption('MONTHLY');
  await expect(page.getByLabel('Due day of month', { exact: true })).toBeVisible();
  await expect(page.getByText(/In shorter months, it’s due on the last day/i)).toBeVisible();
  await page.getByLabel('Due day of month', { exact: true }).fill('31');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Routine updated.', { exact: false })).toBeVisible();
  await expect(
    page.getByText('Monthly · due day 31 (short months use their last day) · starts Jan 1, 2027'),
  ).toBeVisible();
  expect(state.requests[1]!.body).toMatchObject({
    title: 'Weekly reading',
    frequency: 'MONTHLY',
    dayOfMonth: 31,
  });
  expect(state.requests[1]!.body).not.toHaveProperty('weekday');

  await page.getByRole('button', { name: 'Edit Weekly reading', exact: true }).click();
  await page.getByLabel('Due day of month', { exact: true }).fill('32');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('Check the highlighted fields.');
  expect(state.writes).toEqual(['POST', 'PUT']);
});

test('weekly and monthly generated work keeps cadence context in active lists and child history', async ({
  page,
}) => {
  const weekly: ActiveTodo = {
    ...activeGeneratedTodo,
    todoId: 'weekly-round',
    title: 'Weekly reading',
    roundDate: '2026-12-13',
    dueDate: '2026-12-16',
    frequency: 'WEEKLY',
    assigneeMemberId: syntheticAccounts.childtwo.memberId,
  };
  const monthly = {
    ...missedGeneratedTodo,
    todoId: 'monthly-round',
    title: 'Monthly filters',
    roundDate: '2026-11',
    dueDate: '2026-11-30',
    frequency: 'MONTHLY' as const,
    allowedActions: [],
  };
  await historyFixture(page, [weekly, monthly], [], true);
  await expect(page.getByText('Weekly routine · week of Dec 13, 2026')).toBeVisible();
  await link(page, 'History').click();
  await expect(page.getByText('Monthly routine · Nov 2026')).toBeVisible();
  await expect(page.locator('.history-missed')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Actions for Monthly filters' })).toHaveCount(0);
});

test('a parent chooses a later routine start date and sees it in the summary', async ({ page }) => {
  const state = await routineFixture(page, { templates: [] });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await page.getByLabel('Title', { exact: true }).fill('Water plants');
  await page
    .getByLabel('Assign to', { exact: true })
    .selectOption(syntheticAccounts.childtwo.memberId);
  await page.getByLabel('Start date', { exact: true }).fill('2027-01-15');
  await expect(page.getByText('The first Todo will appear on Jan 15, 2027.')).toBeVisible();
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await expect(page.getByText('Every day · starts Jan 15, 2027')).toBeVisible();
  expect(state.requests[0]!.body).toMatchObject({ startsOn: '2027-01-15' });
});

test('a child sees their own routines read-only from the My Todos tab', async ({
  page,
  context,
}) => {
  const own = { ...routine, allowedActions: [] };
  const child = syntheticAccounts.childtwo;
  await installSessionHttpFixture(
    context,
    async (route, caller) => {
      expect(caller).toBe('childtwo');
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' && path === TodoApi.list)
        return route.fulfill({
          json: {
            members: [
              {
                memberId: child.memberId,
                displayName: child.displayName,
                color: child.color,
                allowedActions: [],
              },
            ],
            todos: [],
            labels: [],
          },
        });
      throw new Error(`Unexpected child Todo request ${request.method()} ${path}`);
    },
    async (route, caller) => {
      expect(caller).toBe('childtwo');
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === 'GET' && path === RecurrenceApi.templates)
        return route.fulfill({ json: { templates: [own], labels: [] } });
      throw new Error(`Unexpected child routine request ${request.method()} ${path}`);
    },
  );
  await signInSynthetic(page, 'childtwo');
  await expect(page.getByRole('heading', { name: 'My Todos', exact: true })).toBeVisible();
  await expect(
    page
      .getByRole('navigation', { name: 'Application' })
      .getByRole('link', { name: 'Routines', exact: true }),
  ).toHaveCount(0);
  await page
    .getByRole('navigation', { name: 'Todo views' })
    .getByRole('link', { name: 'Routines', exact: true })
    .click();
  await expect(page).toHaveURL(/\/routines$/);
  await expect(page.getByRole('heading', { name: 'Routines', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Brush teeth', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /create routine|edit|retire/i })).toHaveCount(0);
  await expect(page.locator('main').getByRole('button', { name: 'Sign out' })).toHaveCount(0);
});
