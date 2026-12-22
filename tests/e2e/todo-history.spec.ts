import { expect, test } from '@playwright/test';
import {
  active,
  archived,
  completed,
  byParent,
  childCompletion,
  historyFixture,
  actions,
  button,
  link,
  choose,
} from '../helpers/todoHistoryFixtures';
import { TodoStatus } from '../../shared/todoContract';

test('a parent archives overdue work, restores it and deliberately confirms deletion', async ({
  page,
}) => {
  const restored = { ...active, version: 3 };
  const state = await historyFixture(
    page,
    [active],
    [
      { action: 'archive', before: active, after: archived },
      { action: 'restore', before: archived, after: restored },
      { action: 'delete', before: restored },
    ],
  );
  await choose(page, active, 'Archive');
  await expect(page.getByText('Todo archived.', { exact: true })).toBeVisible();
  const currentSection = page
    .getByRole('navigation', { name: 'Application' })
    .locator('[aria-current="page"]');
  await expect(currentSection).toHaveText('Todos');
  await link(page, 'History').press('Enter');
  await expect(page).toHaveURL(/\/todos\/history$/);
  await expect(currentSection).toHaveText('Todos');
  await expect(link(page, 'History')).toHaveAttribute('aria-current', 'page');
  await expect(link(page, 'Active')).not.toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/Archived by Alex/)).toBeVisible();
  await page.reload();
  await choose(page, archived, 'Restore');
  await expect(page.getByText(/No history yet/)).toBeVisible();
  await link(page, 'Active').click();
  await expect(page.getByText(/Overdue/)).toBeVisible();
  await choose(page, restored, 'Delete…');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText(/history/);
  await dialog.getByRole('button', { name: 'Cancel' }).press('Enter');
  await expect(dialog).not.toBeVisible();
  expect(state.writes).toBe(2);
  await expect(actions(page, restored)).toBeVisible();
  await choose(page, restored, 'Delete…');
  await button(page, 'Delete Todo').press('Enter');
  await expect(page.getByText('Todo deleted.', { exact: true })).toBeVisible();
  await expect(actions(page, restored)).toHaveCount(0);
  expect(state.steps).toEqual([]);
});
test('archive and restore preserve completion before a parent reopens it', async ({ page }) => {
  const saved = {
    ...completed,
    status: TodoStatus.archived,
    preArchiveStatus: TodoStatus.complete,
    archivedBy: archived.archivedBy,
    archivedAt: archived.archivedAt,
    version: 3,
    allowedActions: archived.allowedActions,
  };
  const restored = { ...completed, version: 4 };
  const reopened = { ...active, todoId: completed.todoId, title: completed.title, version: 5 };
  await historyFixture(
    page,
    [completed],
    [
      { action: 'archive', before: completed, after: saved },
      { action: 'restore', before: saved, after: restored },
      { action: 'reopen', before: restored, after: reopened },
    ],
  );
  await link(page, 'History').click();
  await expect(page.getByText(/Completed by Amelia/)).toBeVisible();
  await choose(page, completed, 'Archive');
  await expect(page.getByText(/Archived by Alex/)).toBeVisible();
  await expect(page.getByText(/Completed by Amelia/)).toBeVisible();
  await choose(page, saved, 'Restore');
  await expect(page.getByText('Todo restored.', { exact: true })).toBeVisible();
  await expect(page.getByText(/Archived by Alex/)).toHaveCount(0);
  await choose(page, restored, 'Reopen');
  await expect(page.getByText(/No history yet/)).toBeVisible();
  await page.goBack();
  await expect(actions(page, reopened)).toBeVisible();
  await page.goForward();
  await expect(page.getByText(/No history yet/)).toBeVisible();
});
test('child history recovers from failure and only offers undo on their own completion', async ({
  page,
}) => {
  const undone = {
    ...active,
    todoId: childCompletion.todoId,
    title: childCompletion.title,
    assigneeMemberId: childCompletion.assigneeMemberId,
    version: 3,
    allowedActions: [],
  };
  const state = await historyFixture(
    page,
    [childCompletion, byParent],
    [{ action: 'reopen', before: childCompletion, after: undone }],
    true,
  );
  state.failHistory = true;
  await link(page, 'History').click();
  await expect(page.getByRole('alert')).toBeVisible();
  state.failHistory = false;
  await button(page, 'Try again').press('Enter');
  await expect(page.getByRole('heading', { name: 'My history' })).toBeVisible();
  await expect(page.getByText(byParent.title, { exact: true })).toBeVisible();
  await expect(actions(page, byParent)).toHaveCount(0);
  await actions(page, childCompletion).press('Enter');
  await expect(button(page, 'Delete…')).toHaveCount(0);
  await button(page, 'Undo').press('Space');
  await expect(page.getByText('Completion undone.', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'My history' })).toBeFocused();
  await link(page, 'Active').click();
  await expect(page.getByText(undone.title, { exact: true })).toBeVisible();
});
test('edit clears the date, then a competing edit preserves the draft and shows the current title', async ({
  page,
}) => {
  const edited = { ...active, title: 'Sort paper', version: 2, dueDate: undefined };
  const current = { ...edited, title: 'Sort the boxes', version: 3 };
  const state = await historyFixture(
    page,
    [active],
    [
      { action: 'edit', before: active, after: edited },
      { action: 'edit', before: edited, after: current, conflict: true },
    ],
  );
  await choose(page, active, 'Edit');
  const title = page.getByLabel('Title', { exact: true });
  await title.fill('  Sort paper  ');
  await page.getByLabel('Due date (optional)').fill('');
  await button(page, 'Save changes').press('Enter');
  await expect(actions(page, edited)).toBeVisible();
  await choose(page, edited, 'Edit');
  await title.fill('Collect cardboard');
  await button(page, 'Save changes').press('Enter');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText(current.title);
  await expect(title).toHaveValue('Collect cardboard');
  expect(state.writes).toBe(2);
  expect(
    await page.evaluate(() =>
      JSON.stringify([history.state, location.href, localStorage, sessionStorage]),
    ),
  ).not.toContain('Collect cardboard');
});

test('history orders by completion date and flags completed-past-due Todos with their original due date', async ({
  page,
}) => {
  const completedBase = {
    ...completed,
    allowedActions: [],
  };
  const late = {
    ...completedBase,
    todoId: 'late-done',
    title: 'Late done',
    dueDate: '2026-12-10',
    completedAt: '2026-12-12T18:00:00.000Z',
  };
  const archivedEarly = {
    ...completedBase,
    todoId: 'archived-early',
    title: 'Archived early',
    status: TodoStatus.archived,
    preArchiveStatus: TodoStatus.complete,
    dueDate: '2026-12-01',
    completedAt: '2026-12-03T18:00:00.000Z',
    archivedAt: '2026-12-28T18:00:00.000Z',
    archivedBy: archived.archivedBy,
    allowedActions: [],
  };
  const onTime = {
    ...completedBase,
    todoId: 'on-time',
    title: 'On time',
    dueDate: '2026-12-05',
    completedAt: '2026-12-02T18:00:00.000Z',
  };
  await historyFixture(page, [onTime, archivedEarly, late]);
  await link(page, 'History').click();
  await expect(page.locator('.history-row .todo-title')).toHaveText([
    'Late done',
    'Archived early',
    'On time',
  ]);
  const lateRow = page.locator('.history-row').filter({ hasText: 'Late done' });
  await expect(lateRow.locator('.history-due')).toHaveClass(/todo-due--late/);
  await expect(lateRow.locator('.history-due')).toHaveText('Completed overdue · Due Dec 10, 2026');
  const archivedRow = page.locator('.history-row').filter({ hasText: 'Archived early' });
  await expect(archivedRow.locator('.history-due')).toHaveClass(/todo-due--late/);
  const onTimeRow = page.locator('.history-row').filter({ hasText: 'On time' });
  await expect(onTimeRow.locator('.history-due')).not.toHaveClass(/todo-due--late/);
  await expect(onTimeRow.locator('.history-due')).toHaveText('Due Dec 5, 2026');
});
