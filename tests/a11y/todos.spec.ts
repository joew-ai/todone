import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { assignee, failWrite, firstTodo, nextTodo, openTodos } from '../helpers/todoFixtures';

async function checkAccessibility(page: Page) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
  const viewport = page.viewportSize()!;
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.setViewportSize(viewport);
}

test('parents can navigate a long assignment and correct form errors from the focused summary', async ({
  page,
}) => {
  await openTodos(page, 'parentone', [
    { ...firstTodo, title: 'A'.repeat(200), assigneeMemberId: assignee.memberId },
  ]);
  await page.getByRole('link', { name: 'Todos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Family Todos' })).toBeFocused();
  await expect(page.getByRole('button', { name: /^Complete A/ })).toHaveAccessibleName(/overdue/i);
  await checkAccessibility(page);
  await page
    .getByRole('navigation', { name: 'Application' })
    .getByRole('link', { name: 'Create Todo' })
    .click();
  await expect(page.getByRole('radio', { name: assignee.displayName })).toBeEnabled();
  await checkAccessibility(page);
  await page.getByRole('button', { name: 'Create Todo', exact: true }).press('Enter');
  const summary = page.getByRole('alert');
  await expect(summary).toBeFocused();
  await checkAccessibility(page);
  await summary.getByRole('link').first().press('Enter');
  await expect(page.getByLabel('Title', { exact: true })).toBeFocused();
});

test('children receive accessible overdue, active, and failed completion states', async ({
  page,
}) => {
  await openTodos(page, 'childtwo', [firstTodo, nextTodo], failWrite);
  const action = page.getByRole('button', { name: /^Complete Bring in the recycling bins/ });
  await expect(action).toHaveAccessibleName(/overdue/i);
  const target = await action.boundingBox();
  expect(target?.width).toBeGreaterThanOrEqual(44);
  expect(target?.height).toBeGreaterThanOrEqual(44);
  await checkAccessibility(page);
  await action.press('Enter');
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(action).toBeFocused();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  await checkAccessibility(page);
});
