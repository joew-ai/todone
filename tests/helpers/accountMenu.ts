import { expect, type Page } from '@playwright/test';

export const accountMenuButton = (page: Page) =>
  page.getByRole('button', { name: /^Account menu for / });

export async function openAccountMenu(page: Page) {
  const trigger = accountMenuButton(page);
  await expect(trigger).toBeVisible();
  if ((await trigger.getAttribute('aria-expanded')) !== 'true') await trigger.click();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
}

export async function clickAccountLink(page: Page, name: string) {
  await openAccountMenu(page);
  await page.getByRole('link', { name, exact: true }).click();
}

export async function signOutFromHeader(page: Page) {
  await openAccountMenu(page);
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
}
