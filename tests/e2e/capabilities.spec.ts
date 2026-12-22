import { app } from '../../app.config';
import { expect, test, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { Capability } from '../../shared/authorizationCapabilities';
import { installSessionHttpFixture, signInSynthetic } from '../helpers/browserSession';
import {
  accountMenuButton,
  clickAccountLink,
  openAccountMenu,
  signOutFromHeader,
} from '../helpers/accountMenu';
import {
  childAllowedActions,
  parentCapabilities,
  profileAllowedActions,
} from '../helpers/capabilityFixtures';
const child = {
  memberId: 'child-target',
  username: 'child',
  displayName: 'Moss',
  role: 'child',
  activationState: 'ACTIVE',
  color: 'MOSS',
};
async function capture(page: Page, path: string) {
  const viewport = page.viewportSize()!;
  const zoom = await page.evaluate(() => document.documentElement.style.zoom);
  await page.screenshot({ path, fullPage: true });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '';
  });
  await page.setViewportSize({ width: 320, height: 800 });
  await page.screenshot({ path: path.replace('.png', '-reflow-320.png'), fullPage: true });
  await page.setViewportSize({ width: 640, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await page.screenshot({ path: path.replace('.png', '-zoom-200.png'), fullPage: true });
  await page.setViewportSize(viewport);
  await page.evaluate((value) => {
    document.documentElement.style.zoom = value;
  }, zoom);
}

test('navigation follows returned capabilities even when role says parent; unknown additions do not grant actions', async ({
  page,
  context,
}) => {
  await installSessionHttpFixture(context);
  const todoRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/v1/todos'))
      todoRequests.push(request.method());
  });
  await context.route('**/api/v1/memberships/current', (route) =>
    route.fulfill({
      json: {
        membership: {
          memberId: 'parent-member',
          username: 'parentone',
          role: 'parent',
          household: { householdId: 'home', name: 'Home', timezone: 'UTC' },
          capabilities: [Capability.householdRead, Capability.profileSelfRead, 'future.unknown'],
        },
      },
    }),
  );
  await page.goto('/sign-in');
  await page.getByLabel('Username').fill('parentone');
  await page.getByLabel('Password').fill('SyntheticPassword123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('heading', { name: app.child.title, exact: true })).toBeVisible();
  const nav = page.getByRole('navigation', { name: 'Application' });
  await expect(nav.getByRole('link', { name: 'Family', exact: true })).toHaveCount(0);
  await expect(nav.getByRole('link', { name: 'Security', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Create Todo', exact: true })).toHaveCount(0);
  await expect(accountMenuButton(page)).toBeVisible();
  await openAccountMenu(page);
  await expect(page.getByRole('link', { name: 'My profile', exact: true })).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(accountMenuButton(page)).toBeFocused();
  await expect(accountMenuButton(page)).toHaveAttribute('aria-expanded', 'false');
  await page.goto('/family/children/new');
  await expect(page).toHaveURL(
    (url) => url.pathname === app.child.path && !url.search && !url.hash,
  );
  await page.goto('/todos/new');
  await expect(page).toHaveURL(/\/todos$/);
  await expect(page.getByRole('button', { name: /complete|create/i })).toHaveCount(0);
  expect(todoRequests).toEqual([]);
});

test('a stale displayed child action refreshes target actions, announces recovery and focuses the current heading', async ({
  page,
  context,
}, info) => {
  await installSessionHttpFixture(context);
  let denied = false,
    writes = 0;
  await context.route('**/api/v1/family-members', (route) =>
    route.fulfill({
      json: {
        members: [{ ...child, allowedActions: denied ? ['future.unknown'] : childAllowedActions }],
      },
    }),
  );
  await context.route('**/api/v1/family-members/child-target', async (route) => {
    expect(route.request().postDataJSON()).toEqual({ confirmation: true });
    writes++;
    denied = true;
    await route.fulfill({
      status: 403,
      json: { error: { code: 'TARGET_NOT_MANAGEABLE', message: 'That action is unavailable.' } },
    });
  });
  await signInSynthetic(page);
  await capture(page, info.outputPath('capabilities-allowed.png'));
  await page.getByRole('button', { name: 'Remove child account', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Remove child account', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('link', { name: 'Reset child password', exact: true })).toHaveCount(
    0,
  );
  await expect(page.getByRole('status')).toContainText('Available actions have been refreshed');
  await expect(page.getByRole('heading', { name: 'Family management', exact: true })).toBeFocused();
  expect(writes).toBe(1);
  await capture(page, info.outputPath('capabilities-stale-refreshed.png'));
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Remove child account', exact: true })).toHaveCount(
    0,
  );
});

test('profile denial preserves safe draft, removes stale authority and announces recovery', async ({
  page,
  context,
}, info) => {
  await installSessionHttpFixture(context);
  let denied = false,
    writes = 0;
  await context.route('**/api/v1/profiles/me', async (route) => {
    if (route.request().method() === 'PUT') {
      expect(route.request().postDataJSON()).toEqual({
        displayName: 'Safe unsaved name',
        color: 'PINE',
        version: 1,
      });
      writes++;
      denied = true;
      await route.fulfill({
        status: 403,
        json: { error: { code: 'TARGET_NOT_MANAGEABLE', message: 'That action is unavailable.' } },
      });
      return;
    }
    await route.fulfill({
      json: {
        profile: {
          memberId: 'parent-member',
          displayName: 'Parent private profile',
          color: 'PINE',
          version: 1,
        },
        allowedActions: denied ? [] : profileAllowedActions,
      },
    });
  });
  await signInSynthetic(page);
  await clickAccountLink(page, 'My profile');
  await page.getByLabel('Display name', { exact: true }).fill('Safe unsaved name');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(page.getByLabel('Display name', { exact: true })).toHaveValue('Safe unsaved name');
  await expect(page.getByRole('button', { name: 'Save profile', exact: true })).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('Available actions have been refreshed');
  await expect(page.getByRole('heading', { name: 'Edit my profile', exact: true })).toBeFocused();
  expect(writes).toBe(1);
  await capture(page, info.outputPath('profile-denied-safe-draft.png'));
});

test('capability resolving, unavailable, refreshed and session-loss states reflow without overflow', async ({
  page,
  context,
}, info) => {
  const originalViewport = page.viewportSize()!;
  await installSessionHttpFixture(context);
  let resolveMembership!: () => void;
  const resolving = new Promise<void>((resolve) => {
    resolveMembership = resolve;
  });
  await context.route('**/api/v1/memberships/current', async (route) => {
    await resolving;
    await route.fulfill({
      json: {
        membership: {
          memberId: 'parent-member',
          username: 'parentone',
          role: 'parent',
          household: { householdId: 'home', name: 'Home', timezone: 'UTC' },
          capabilities: parentCapabilities,
        },
      },
    });
  });
  await context.route('**/api/v1/family-members', (route) =>
    route.fulfill({ json: { members: [{ ...child, allowedActions: [] }] } }),
  );
  await page.goto('/sign-in');
  await page.getByLabel('Username').fill('parentone');
  await page.getByLabel('Password').fill('SyntheticPassword123!');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('navigation', { name: 'Application' })).toHaveCount(0);
  await capture(page, info.outputPath('capabilities-resolving.png'));
  resolveMembership();
  await expect(page.getByRole('heading', { name: 'Family management', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Remove child account', exact: true })).toHaveCount(
    0,
  );
  await capture(page, info.outputPath('capabilities-unavailable.png'));
  await page.setViewportSize({ width: 320, height: 800 });
  await capture(page, info.outputPath('capabilities-reflow-320.png'));
  // 200% zoom at 640 physical pixels preserves the documented 320 CSS-pixel minimum.
  await page.setViewportSize({ width: 640, height: 900 });
  await page.evaluate(() => {
    document.documentElement.style.zoom = '2';
  });
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
    .toBe(true);
  await capture(page, info.outputPath('capabilities-zoom-200.png'));
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await page.evaluate(() => {
    document.documentElement.style.zoom = '';
  });
  await page.setViewportSize(originalViewport);
  await signOutFromHeader(page);
  await expect(page.getByRole('navigation', { name: 'Application' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();
  await capture(page, info.outputPath('capabilities-session-loss.png'));
});

test('a denial followed by refresh failure disables stale actions until explicit Retry', async ({
  page,
  context,
}) => {
  await installSessionHttpFixture(context);
  let denied = false,
    failedRefresh = false,
    writes = 0;
  await context.route('**/api/v1/memberships/current', async (route) => {
    if (denied && !failedRefresh) {
      failedRefresh = true;
      await route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR' } } });
      return;
    }
    await route.fallback();
  });
  await context.route('**/api/v1/profiles/me', async (route) => {
    if (route.request().method() === 'PUT') {
      denied = true;
      writes++;
      await route.fulfill({ status: 403, json: { error: { code: 'TARGET_NOT_MANAGEABLE' } } });
      return;
    }
    await route.fulfill({
      json: {
        profile: {
          memberId: 'parent-member',
          displayName: 'Parent private profile',
          color: 'PINE',
          version: 1,
        },
        allowedActions: denied ? [] : profileAllowedActions,
      },
    });
  });
  await signInSynthetic(page);
  await clickAccountLink(page, 'My profile');
  await page.getByLabel('Display name', { exact: true }).fill('Preserved through failed refresh');
  await page.getByRole('button', { name: 'Save profile', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Save profile', exact: true })).toBeDisabled();
  await expect(page.getByLabel('Display name', { exact: true })).toHaveValue(
    'Preserved through failed refresh',
  );
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.locator('main [role="status"]')).toContainText(
    'Available actions have been refreshed',
  );
  await expect(page.getByRole('button', { name: 'Save profile', exact: true })).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Edit my profile', exact: true })).toBeFocused();
  expect(writes).toBe(1);
});

test('denied parent creation stays blocked through failed refresh until authoritative Retry succeeds', async ({
  page,
  context,
}, info) => {
  await installSessionHttpFixture(context);
  let denied = false,
    allowRefresh = false,
    writes = 0;
  await context.route('**/api/v1/memberships/current', async (route) => {
    if (denied && !allowRefresh)
      return route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR' } } });
    await route.fallback();
  });
  await context.route('**/api/v1/family-members/parents', async (route) => {
    writes++;
    if (!denied) {
      denied = true;
      return route.fulfill({
        status: 403,
        json: { error: { code: 'CAPABILITY_DENIED', message: 'That action is unavailable.' } },
      });
    }
    return route.fulfill({ status: 201, json: {} });
  });
  await signInSynthetic(page);
  await page.getByRole('link', { name: 'Add a parent', exact: true }).click();
  await page.getByLabel('Username', { exact: true }).fill('new-parent');
  await page.getByLabel('Recovery email', { exact: true }).fill('synthetic@example.test');
  await page.getByRole('button', { name: 'Send welcome email', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Send welcome email', exact: true }),
  ).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('That action is unavailable.');
  // Submit events must be blocked by the handler as well as by the disabled control.
  await page
    .locator('form')
    .evaluate((form) =>
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })),
    );
  expect(writes).toBe(1);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  // Clear the private contact field before recording a representative recovery screenshot.
  await page.getByLabel('Recovery email', { exact: true }).fill('');
  await page.screenshot({
    path: info.outputPath('parent-create-refresh-failed.png'),
    fullPage: true,
  });
  allowRefresh = true;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Send welcome email', exact: true })).toBeEnabled();
  await page.getByLabel('Recovery email', { exact: true }).fill('synthetic@example.test');
  await page.getByRole('button', { name: 'Send welcome email', exact: true }).click();
  await expect(page).toHaveURL(/\/family$/);
  expect(writes).toBe(2);
});

for (const action of ['remove', 'password'] as const) {
  test(`denied child ${action} preserves directory reload failure without a success announcement`, async ({
    page,
    context,
  }, info) => {
    await installSessionHttpFixture(context);
    let denied = false,
      allowRefresh = false,
      writes = 0;
    await context.route('**/api/v1/family-members', (route) => {
      if (denied && !allowRefresh)
        return route.fulfill({ status: 503, json: { error: { code: 'INTERNAL_ERROR' } } });
      return route.fulfill({
        json: { members: [{ ...child, allowedActions: denied ? [] : childAllowedActions }] },
      });
    });
    await context.route(
      `**/api/v1/family-members/child-target${action === 'password' ? '/password' : ''}`,
      (route) => {
        denied = true;
        writes++;
        return route.fulfill({
          status: 403,
          json: {
            error: { code: 'TARGET_NOT_MANAGEABLE', message: 'That action is unavailable.' },
          },
        });
      },
    );
    await signInSynthetic(page);
    if (action === 'remove') {
      await page.getByRole('button', { name: 'Remove child account', exact: true }).click();
      await page.getByRole('dialog').getByRole('button', { name: 'Confirm', exact: true }).click();
    } else {
      await page.getByRole('link', { name: 'Reset child password', exact: true }).click();
      await page.getByLabel('New password', { exact: true }).fill('SyntheticReplacement123!');
      await page.getByRole('button', { name: 'Reset password', exact: true }).click();
    }
    await expect(page.locator('main [role="status"]')).toContainText(
      'We could not load your family',
    );
    await expect(
      page.getByText('Available actions have been refreshed', { exact: false }),
    ).toHaveCount(0);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({
      path: info.outputPath(`child-${action}-directory-refresh-failed.png`),
      fullPage: true,
    });
    allowRefresh = true;
    await page.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(page).toHaveURL(/\/family$/);
    await expect(
      page.getByRole('button', { name: 'Remove child account', exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Reset child password', exact: true })).toHaveCount(
      0,
    );
    expect(writes).toBe(1);
  });
}
