import { app } from '../../app.config';
import { expect, test, type Page } from '@playwright/test';

async function createLocalChild(
  page: Page,
  username: string,
  displayName: string,
  password: string,
) {
  await page.getByRole('link', { name: 'Create child account' }).click();
  await page.getByLabel('Username', { exact: true }).fill(username);
  await page.getByLabel('Child display name', { exact: true }).fill(displayName);
  await page.getByLabel('Lake', { exact: true }).check();
  await page.getByLabel('Child password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create child account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Family management' })).toBeVisible();
}

/** Run after setup:local-cognito and dev:full. No mocked auth or API responses. */
test('creates a usable child and refuses an unsupported local reset before changing its password', async ({
  page,
  context,
}) => {
  const childUsername = `child-${Date.now().toString(36)}`;
  const childPassword = `LocalChild${Date.now()}!`;
  await signInLocalParent(page);
  await createLocalChild(page, childUsername, 'Local Child', childPassword);
  const row = page.getByRole('listitem').filter({ hasText: `@${childUsername}` });
  await row.getByRole('link', { name: 'Reset child password' }).click();
  await page.getByLabel('New password', { exact: true }).fill(`Changed${Date.now()}!`);
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('No password was changed.');
  await expect(page.getByLabel('New password', { exact: true })).toHaveValue('');
  await page.getByRole('link', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill(childUsername);
  await page.getByLabel('Password', { exact: true }).fill(childPassword);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(
    (url) => url.pathname === app.child.path && !url.search && !url.hash,
  );
  await expect(page.getByRole('heading', { name: app.child.link, exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: app.child.link, exact: true })).toBeVisible();
  const peer = await context.newPage();
  await peer.goto('/profile');
  await expect(peer.getByLabel('Display name', { exact: true })).toHaveValue('Local Child');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(peer.getByRole('heading', { name: 'Sign in', exact: true })).toBeFocused();
});

test('a parent assigns a Todo and an independently signed-in child completes it for both browsers', async ({
  page,
  browser,
}) => {
  const suffix = Date.now().toString(36);
  const username = `todo-${suffix}`;
  const displayName = `Reader ${suffix}`;
  const password = `LocalChild${Date.now()}!`;
  const title = `Pack the library books ${suffix}`;
  await signInLocalParent(page);
  await createLocalChild(page, username, displayName, password);
  await page
    .getByRole('navigation', { name: 'Application' })
    .getByRole('link', { name: 'Create Todo' })
    .click();
  await page.getByLabel('Title', { exact: true }).fill(title);
  await page.getByRole('radio', { name: displayName }).check();
  await page.getByLabel('Due date (optional)').fill('2000-02-29');
  await page.getByRole('button', { name: 'Create Todo', exact: true }).click();
  await expect(page).toHaveURL(/\/todos$/);
  const parentAction = page.getByRole('button', { name: new RegExp(`^Complete ${title}`) });
  await expect(parentAction).toHaveAccessibleName(new RegExp(displayName));
  const childContext = await browser.newContext();
  try {
    const child = await childContext.newPage();
    await child.goto('/sign-in');
    await child.getByLabel('Username', { exact: true }).fill(username);
    await child.getByLabel('Password', { exact: true }).fill(password);
    await child.getByRole('button', { name: 'Sign in', exact: true }).click();
    const action = child.getByRole('button', { name: new RegExp(`^Complete ${title}`) });
    await expect(action).toHaveAccessibleName(/overdue/i);
    await action.press('Enter');
    await expect(child.getByText('All caught up!')).toBeVisible();
    await child.reload();
    await expect(child.getByText('All caught up!')).toBeVisible();
    await expect(action).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole('heading', { name: displayName })).toBeVisible();
    await expect(parentAction).toHaveCount(0);
    const history = (view: Page) => view.getByRole('link', { name: 'History', exact: true });
    const actions = (view: Page) =>
      view.getByRole('button', { name: 'Actions for ' + title, exact: true });
    await history(page).click();
    await expect(page.getByText('Completed by ' + displayName, { exact: false })).toBeVisible();
    await history(child).click();
    await actions(child).press('Enter');
    await child.getByRole('button', { name: 'Undo', exact: true }).click();
    await expect(child.getByText('Completion undone.', { exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Active', exact: true }).click();
    await expect(parentAction).toBeVisible();
    await actions(page).click();
    await page.getByRole('button', { name: 'Archive', exact: true }).click();
    await expect(page.getByText('Todo archived.', { exact: true })).toBeVisible();
    await child.reload();
    await expect(child.getByText(title, { exact: true })).toBeVisible();
    await expect(actions(child)).toHaveCount(0);
    await history(page).click();
    await actions(page).click();
    await page.getByRole('button', { name: 'Delete…', exact: true }).click();
    await page.getByRole('button', { name: 'Delete Todo', exact: true }).click();
    await expect(page.getByText('Todo deleted.', { exact: true })).toBeVisible();
    await child.reload();
    await expect(child.getByText(/No history yet/)).toBeVisible();
  } finally {
    await childContext.close();
  }
});

async function signInLocalParent(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Username', { exact: true }).fill('localdev');
  await page.getByLabel('Password', { exact: true }).fill('LocalDevPass123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(
    /Create your household|Set up your profile|Family management/,
  );
  if (await page.getByRole('heading', { name: 'Create your household' }).isVisible()) {
    await page.getByLabel('Household name', { exact: true }).fill('Local Test Household');
    await page.getByLabel('Household timezone').selectOption('America/Chicago');
    await page.getByRole('button', { name: 'Create household', exact: true }).click();
  }
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(
    /Set up your profile|Family management/,
  );
  if (await page.getByRole('heading', { name: 'Set up your profile' }).isVisible()) {
    await page.getByLabel('Display name', { exact: true }).fill('Local Parent');
    await page.getByLabel('Pine', { exact: true }).check();
    await page.getByRole('button', { name: 'Continue to family management', exact: true }).click();
  }
  await expect(page.getByRole('heading', { name: 'Family management' })).toBeVisible();
}

test('renews through the real emulator and shares the return visit and sign-out across tabs', async ({
  page,
  context,
}) => {
  await signInLocalParent(page);
  let renewals = 0;
  page.on('request', (request) => {
    if (
      request.headers()['x-amz-target']?.endsWith('.InitiateAuth') &&
      request.postDataJSON()?.AuthFlow === 'REFRESH_TOKEN_AUTH'
    )
      renewals++;
  });
  // Expire only the cached SDK expiry metadata, never a token claim or server
  // authorization gate, so restoration must call the actual refresh API.
  await page.evaluate((id) => {
    const key = Object.keys(localStorage).find(
      (key) =>
        key.startsWith(`${id}.auth.v1.`) &&
        key.includes('.credentials.') &&
        key.endsWith('.localSession'),
    );
    if (!key) throw new Error('Local SDK credential scope missing');
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.expiresAt = new Date(Date.now() - 1000).toISOString();
    localStorage.setItem(key, JSON.stringify(saved));
  }, app.id);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Family management', exact: true })).toBeVisible();
  expect(renewals).toBe(1);
  const peer = await context.newPage();
  await peer.goto('/profile');
  await expect(peer.getByRole('heading', { name: 'Edit my profile' })).toBeFocused();
  await expect(peer.getByLabel('Display name', { exact: true })).toHaveValue('Local Parent');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(peer.getByRole('heading', { name: 'Sign in', exact: true })).toBeFocused();
  await expect(peer.getByLabel('Display name')).toHaveCount(0);
});

test('creates and cancels a real pending parent, then completely removes a disposable child', async ({
  page,
}) => {
  await signInLocalParent(page);
  const suffix = Date.now().toString(36),
    parentUsername = `parent-${suffix}`;
  await page.getByRole('link', { name: 'Add a parent', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill(parentUsername);
  await expect(page.getByLabel('Display name', { exact: true })).toHaveCount(0);
  await page.getByLabel('Recovery email', { exact: true }).fill(`${parentUsername}@example.test`);
  await expect(page.getByLabel('Profile color', { exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Send welcome email', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Family management', exact: true })).toBeVisible();
  const pending = page.getByRole('listitem').filter({ hasText: `@${parentUsername}` });
  await expect(pending).toContainText('Pending activation');
  await expect(pending).not.toContainText('example.test');
  await pending.getByRole('button', { name: 'Cancel pending account', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(pending).toBeVisible();
  await pending.getByRole('button', { name: 'Cancel pending account', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(pending).toHaveCount(0);
  const childUsername = `remove-${suffix}`;
  await page.getByRole('link', { name: 'Create child account', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill(childUsername);
  await page.getByLabel('Child display name', { exact: true }).fill('Disposable Local Child');
  await page.getByLabel('Lake', { exact: true }).check();
  await page.getByLabel('Child password', { exact: true }).fill(`DisposableChild${Date.now()}!`);
  await page.getByRole('button', { name: 'Create child account', exact: true }).click();
  const child = page.getByRole('listitem').filter({ hasText: `@${childUsername}` });
  await expect(child).toBeVisible();
  await child.getByRole('button', { name: 'Remove child account', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(child).toHaveCount(0);
});
