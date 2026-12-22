import { expect, test, type Page } from '@playwright/test';
import { app } from '../../app.config';
import { accountMenuButton } from '../helpers/accountMenu';
import { IDEMPOTENCY_HEADER } from '../../shared/familyAccountContract';
import { TodoApi, type ActiveTodo } from '../../shared/todoContract';
import {
  assignee,
  confirmCompletion,
  failWrite,
  firstTodo,
  nextTodo,
  openTodos,
} from '../helpers/todoFixtures';

const submit = (page: Page) => page.getByRole('button', { name: 'Create Todo', exact: true });
const complete = (page: Page, todo: ActiveTodo) =>
  page.getByRole('button', { name: new RegExp(`^Complete ${todo.title}`) });
const createLink = (page: Page) => page.getByRole('link', { name: 'Create Todo', exact: true });
const childHeading = (page: Page) =>
  page.getByRole('heading', { name: app.child.link, exact: true });
const announcement = (page: Page, text: string) =>
  page.locator('main [role="status"], main [aria-live="polite"]').filter({ hasText: text }).first();

test('assigning one Todo preserves the draft and key across failure, then shows current member details', async ({
  page,
}) => {
  const todos: ActiveTodo[] = [];
  const created = { ...firstTodo, assigneeMemberId: assignee.memberId };
  const keys: string[] = [];
  const members = await openTodos(page, 'parentone', todos, async (route) => {
    if (new URL(route.request().url()).pathname === TodoApi.create) {
      expect(route.request().postDataJSON()).toEqual({
        title: created.title,
        assigneeMemberId: created.assigneeMemberId,
        dueDate: created.dueDate,
      });
      const key = route.request().headers()[IDEMPOTENCY_HEADER];
      expect(key).toBeTruthy();
      keys.push(key!);
      if (keys.length === 1) return failWrite(route);
      todos.push(created);
      await route.fulfill({ status: 201, json: { todo: created } });
      return;
    }
    await confirmCompletion(route, created);
  });
  await createLink(page).click();
  await expect(page).toHaveURL(/\/todos\/new$/);
  await expect(page.getByRole('heading', { name: 'Create Todo' })).toBeFocused();
  const title = page.getByLabel('Title', { exact: true });
  const child = page.getByLabel('Assign to', { exact: true });
  const due = page.getByLabel('Due date (optional)');
  await title.fill(created.title);
  await child.selectOption(assignee.memberId);
  await due.fill(created.dueDate!);
  await submit(page).press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(title).toHaveValue(created.title);
  await expect(child).toHaveValue(assignee.memberId);
  await expect(due).toHaveValue(created.dueDate!);
  await page.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(page).toHaveURL(/\/todos$/);
  expect(keys).toEqual([keys[0], keys[0]]);
  await expect(page.getByRole('heading', { name: 'Family Todos' })).toBeVisible();
  await expect(page.getByRole('heading', { name: assignee.displayName })).toBeVisible();
  await expect(complete(page, created)).toHaveAccessibleName(/overdue/i);
  await expect(complete(page, created)).toHaveAccessibleName(new RegExp(assignee.displayName));
  await expect(page.getByText(/Overdue/)).toBeVisible();
  const member = members.find((m) => m.memberId === assignee.memberId)!;
  member.displayName = 'Amelia';
  member.color = 'DUSK';
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Amelia', exact: true })).toBeVisible();
  await expect(complete(page, created)).toHaveAccessibleName(/Amelia/);
  await complete(page, created).press('Space');
  await expect(page.getByText(created.title, { exact: true })).toHaveCount(0, { timeout: 3000 });
});

test('the creation form rejects invalid input, cancels to the caller and keeps drafts out of history', async ({
  page,
}) => {
  const privateDraft = 'Collect the spare keys';
  await openTodos(page, 'parentone', []);
  await createLink(page).click();
  const title = page.getByLabel('Title', { exact: true });
  await title.fill(' '.repeat(3));
  await submit(page).click();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await page.getByLabel('Assign to', { exact: true }).selectOption(assignee.memberId);
  const overLimit = '𐐀'.repeat(201);
  await title.fill(overLimit);
  await submit(page).click();
  await expect(title).toHaveAttribute('aria-invalid', 'true');
  await expect(title).toHaveValue(overLimit);
  await title.fill(privateDraft);
  await page.getByRole('link', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/\/family$/);
  await page.getByRole('link', { name: 'Todos', exact: true }).click();
  await expect(page).toHaveURL(/\/todos$/);
  await createLink(page).click();
  await expect(title).toHaveValue('');
  await title.fill(privateDraft);
  await page.goBack();
  await expect(page).toHaveURL(/\/todos$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/todos\/new$/);
  await expect(title).toHaveValue('');
  expect(
    await page.evaluate(
      (draft) =>
        [history.state, localStorage, sessionStorage].some((source) =>
          JSON.stringify(source).includes(draft),
        ),
      privateDraft,
    ),
  ).toBe(false);
  await page.reload();
  await expect(title).toHaveValue('');
  await page.getByRole('link', { name: 'Cancel', exact: true }).click();
  await expect(page).toHaveURL(/\/todos$/);
});

test('Cancel falls back to Todos on reload and direct entry', async ({ page }) => {
  await openTodos(page, 'parentone', []);
  await createLink(page).click();
  const cancel = page.locator('form').getByRole('link', { name: 'Cancel', exact: true });
  await expect(cancel).toHaveAttribute('href', '/family');
  await page.reload();
  await expect(cancel).toHaveAttribute('href', '/todos');
  await cancel.press('Enter');
  await expect(page).toHaveURL(/\/todos$/);

  await page.goto('/todos/new');
  await expect(cancel).toHaveAttribute('href', '/todos');
  await cancel.press('Enter');
  await expect(page).toHaveURL(/\/todos$/);
});

test('child keyboard completion waits for confirmation, retries in place and moves to the next action', async ({
  page,
}) => {
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  let writes = 0;
  await openTodos(page, 'childtwo', [firstTodo, nextTodo], async (route) => {
    writes++;
    if (writes === 1) {
      await pending;
      return failWrite(route);
    }
    return confirmCompletion(route, firstTodo);
  });
  await expect(childHeading(page)).toBeFocused();
  await expect(createLink(page)).toHaveCount(0);
  await expect(page.getByText(/Overdue/)).toBeVisible();
  const action = complete(page, firstTodo);
  await expect(action).toHaveAccessibleName(/overdue/i);
  await action.press('Enter');
  await expect(page.getByText('Saving…')).toBeVisible();
  await expect(page.locator('[data-effect]')).toHaveCount(0);
  await expect(page.getByText('Completed', { exact: true })).toHaveCount(0);
  await expect(page.getByText(firstTodo.title, { exact: true })).toBeVisible();
  release();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(action).toBeFocused();
  await expect(action).toBeEnabled();
  await expect(page.locator('[data-effect]')).toHaveCount(0);
  await expect(page.getByText('Completed', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(announcement(page, `Completed ${firstTodo.title}.`)).toBeAttached();
  await expect(page.locator('[data-effect]')).toHaveAttribute('data-effect', /^(leaves|rays)$/);
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  await expect(complete(page, nextTodo)).toBeFocused();
  await expect(page.getByText(firstTodo.title, { exact: true })).toHaveCount(0, { timeout: 3000 });
  await expect(complete(page, nextTodo)).toBeFocused();
  expect(writes).toBe(2);
});

for (const alreadyCompleted of [true, false]) {
  test(
    alreadyCompleted
      ? 'a stale child completion reports the current state without celebrating'
      : 'reduced motion preserves announcement, empty list and heading focus without a burst',
    async ({ page }) => {
      if (!alreadyCompleted) await page.emulateMedia({ reducedMotion: 'reduce' });
      let writes = 0;
      const todos = [nextTodo];
      await openTodos(page, 'childtwo', todos, async (route) => {
        writes++;
        todos.pop();
        await confirmCompletion(route, nextTodo, alreadyCompleted);
      });
      await complete(page, nextTodo).press('Space');
      const message = alreadyCompleted
        ? `${nextTodo.title} was already completed.`
        : `Completed ${nextTodo.title}.`;
      await expect(announcement(page, message)).toBeAttached();
      await expect(page.locator('[data-effect]:visible')).toHaveCount(0);
      await expect(childHeading(page)).toBeFocused();
      await expect(page.getByText('All caught up!')).toBeVisible({ timeout: 3000 });
      await expect(complete(page, nextTodo)).toHaveCount(0);
      expect(writes).toBe(1);
      await page.goto('/todos/new');
      await expect(page).toHaveURL(/\/todos$/);
      await expect(page.getByText('All caught up!')).toBeVisible();
      await expect(createLink(page)).toHaveCount(0);
    },
  );
}

test('active Todo lists sort by due date descending with undated Todos last', async ({ page }) => {
  await openTodos(page, 'parentone', [
    {
      ...nextTodo,
      todoId: 'undated',
      title: 'No due date',
      dueDate: undefined,
      assigneeMemberId: assignee.memberId,
    },
    {
      ...firstTodo,
      todoId: 'early',
      title: 'Early due',
      dueDate: '2000-02-29',
      assigneeMemberId: assignee.memberId,
    },
    {
      ...nextTodo,
      todoId: 'late',
      title: 'Late due',
      dueDate: '2030-01-15',
      assigneeMemberId: assignee.memberId,
    },
  ]);
  await page.getByRole('link', { name: 'Todos', exact: true }).click();
  await expect(page.locator('.todo-title')).toHaveText(['Late due', 'Early due', 'No due date']);
});

test('header shows a Routine icon and places Create Todo beside the account menu', async ({
  page,
}) => {
  await openTodos(page, 'parentone', []);
  const nav = page.getByRole('navigation', { name: 'Application' });
  const routines = nav.getByRole('link', { name: 'Routines', exact: true });
  await expect(routines.locator('svg')).toHaveCount(1);
  const create = page.getByRole('link', { name: 'Create Todo', exact: true });
  const account = accountMenuButton(page);
  const createBox = await create.boundingBox();
  const accountBox = await account.boundingBox();
  expect(createBox).not.toBeNull();
  expect(accountBox).not.toBeNull();
  expect(createBox!.x + createBox!.width).toBeLessThanOrEqual(accountBox!.x);
  expect(createBox!.y).toBeLessThan(accountBox!.y + accountBox!.height);
  expect(accountBox!.y).toBeLessThan(createBox!.y + createBox!.height);
  await page.setViewportSize({ width: 320, height: 800 });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  await expect(routines).toBeVisible();
});
