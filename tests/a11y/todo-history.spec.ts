import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';
import {
  active,
  archived,
  completed,
  childCompletion,
  byParent,
  historyFixture,
  actions,
  button,
  link,
  choose,
} from '../helpers/todoHistoryFixtures';

async function inspect(page: Page, info: TestInfo, state: string) {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'])
    .analyze();
  expect(result.violations, JSON.stringify(result.violations, null, 2)).toEqual([]);
  const original = page.viewportSize()!;
  async function capture(suffix: string) {
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
      .toBe(true);
    const dialog = page.getByRole('dialog');
    if (await dialog.isVisible()) {
      await expect
        .poll(() =>
          dialog.evaluate((node) => {
            const box = node.getBoundingClientRect();
            return (
              box.top >= 0 &&
              box.bottom <= window.innerHeight + 1 &&
              node.scrollWidth <= node.clientWidth
            );
          }),
        )
        .toBe(true);
      const heading = dialog.getByRole('heading');
      await heading.scrollIntoViewIfNeeded();
      await expect(heading).toBeInViewport();
      const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
      await cancel.scrollIntoViewIfNeeded();
      await expect(cancel).toBeInViewport();
    }
    await page.screenshot({
      path: info.outputPath(state + suffix + '.png'),
      fullPage: !(await dialog.isVisible()),
      animations: 'disabled',
    });
  }
  await capture('');
  if (info.project.name === 'chromium-compact') {
    await page.setViewportSize({ width: 320, height: 844 });
    await capture('-320');
    await page.setViewportSize({ width: 640, height: 900 });
    await page.evaluate(() => {
      document.documentElement.style.zoom = '2';
    });
    await capture('-zoom');
    await page.evaluate(() => {
      document.documentElement.style.zoom = '';
    });
    await page.setViewportSize(original);
  }
}

test('parent actions, chronology and deletion keep their labels and reflow', async ({
  page,
}, info) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const long = { ...completed, title: 'A'.repeat(200) };
  const state = await historyFixture(page, [active, archived, long]);
  await actions(page, active).press('Enter');
  await inspect(page, info, 'active');
  await link(page, 'History').click();
  await actions(page, long).press('Enter');
  await expect(page.locator('.history-row').first()).toContainText(archived.title);
  await expect(page.locator('.history-row').last()).toContainText(long.title);
  await inspect(page, info, 'history');
  await button(page, 'Delete…').press('Enter');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toHaveAccessibleName(/Delete Todo/);
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await inspect(page, info, 'delete');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  expect(state.writes).toBe(0);
  state.rows = [];
  await page.reload();
  await expect(page.getByText(/No history yet/)).toBeVisible();
  await inspect(page, info, 'empty');
});

test('competing edits keep the current value and recovery accessible', async ({ page }, info) => {
  await historyFixture(
    page,
    [active],
    [
      {
        action: 'edit',
        before: active,
        after: { ...active, title: 'Sort the recycling', version: 2 },
        conflict: true,
      },
    ],
  );
  await choose(page, active, 'Edit');
  await page.getByLabel('Title', { exact: true }).fill('Put the bins away');
  await button(page, 'Save changes').press('Enter');
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Sort the recycling');
  await inspect(page, info, 'conflict');
});
test('child history exposes only the permitted keyboard correction', async ({ page }, info) => {
  await historyFixture(page, [childCompletion, byParent], [], true);
  await link(page, 'History').press('Enter');
  await actions(page, childCompletion).press('Enter');
  await expect(button(page, 'Undo')).toBeEnabled();
  await expect(actions(page, byParent)).toHaveCount(0);
  await inspect(page, info, 'child');
});
