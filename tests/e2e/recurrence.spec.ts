import { expect, test } from '@playwright/test';
import { Capability } from '../../shared/authorizationCapabilities';
import { TodoStatus, type ActiveTodo } from '../../shared/todoContract';
import {
  routineFixture,
  routine,
  missedGeneratedTodo,
  skippedGeneratedTodo,
  activeGeneratedTodo,
} from '../helpers/recurrenceFixtures';
import { historyFixture, choose, link } from '../helpers/todoHistoryFixtures';
import { syntheticAccounts } from '../helpers/browserSession';

test('a parent creates, edits and retires a daily routine with keyboard-accessible feedback', async ({
  page,
}) => {
  const state = await routineFixture(page, { templates: [] });
  await page.getByRole('link', { name: 'Routines', exact: true }).click();
  await expect(page).toHaveURL(/\/routines$/);
  await expect(page.getByRole('heading', { name: 'Daily routines', exact: true })).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'No daily routines yet.', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Create a daily routine' })).toBeVisible();
  const title = page.getByLabel('Title', { exact: true });
  await title.fill('  Brush teeth  ');
  await page.getByRole('radio', { name: syntheticAccounts.childtwo.displayName }).check();
  await page.getByRole('button', { name: 'Create routine', exact: true }).click();
  await expect(page.getByText('Daily routine created.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Brush teeth', exact: true })).toBeVisible();
  expect(state.writes).toEqual(['POST']);

  await page.getByRole('button', { name: 'Edit Brush teeth', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Edit daily routine' })).toBeVisible();
  await page.getByLabel('Title', { exact: true }).fill('Brush and floss');
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Daily routine updated.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Brush and floss', exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Retire Brush and floss', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Future rounds stop generating');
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
  await expect(page.getByRole('alert')).toContainText('We couldn’t load the daily routines');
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
  await expect(page.getByText('No daily routines yet.')).toHaveCount(0);
});
