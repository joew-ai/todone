import { app } from '../../../app.config';
import { Capability } from '../../../shared/authorizationCapabilities';
import { childCapabilities, parentCapabilities } from '../../../tests/helpers/capabilityFixtures';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryHistory } from 'vue-router';
import { createAppRouter, todoCancelDestination } from '../../router';
import { AppRouteName } from '../../router/routes';
import {
  createSessionController,
  type SessionContextResult,
} from '../../session/sessionController';
const membership = {
  memberId: 'child-member',
  username: 'child-one',
  role: 'child' as const,
  capabilities: childCapabilities,
  household: { householdId: 'house-one', name: 'River House', timezone: 'America/Chicago' },
};
const profile = {
  memberId: 'child-member',
  displayName: 'Moss',
  color: 'MOSS' as const,
  version: 1,
};
const credentials = { idToken: 'token', accessToken: 'access', expiresAt: new Date('2030-01-01') };
function fixture(signedIn = true) {
  const restore = vi.fn(async () =>
    signedIn ? { kind: 'usable' as const, credentials } : { kind: 'signed-out' as const },
  );
  const readContext = vi.fn(async (): Promise<SessionContextResult> => ({
    kind: 'success',
    context: { kind: 'active', membership, profile },
  }));
  const session = createSessionController({
    provider: { restore, signIn: vi.fn(), signOut: vi.fn() },
    readContext,
  });
  const router = createAppRouter(session, createMemoryHistory());
  return { restore, readContext, session, router };
}

describe('Todo creation cancellation', () => {
  const parent = { ...membership, role: 'parent' as const, capabilities: parentCapabilities };
  function parentFixture() {
    const { router, session, readContext } = fixture();
    readContext.mockResolvedValue({
      kind: 'success',
      context: { kind: 'active', membership: parent, profile },
    });
    const cancel = () => todoCancelDestination(router.currentRoute.value.meta, session);
    return { router, session, readContext, cancel };
  }

  it('uses just the authorized name on this navigation and leaves the route record clean', async () => {
    const { router, cancel } = parentFixture();
    await router.push('/family?tab=example#section');
    await router.push('/todos/new');
    expect(cancel()).toEqual({ name: AppRouteName.family });
    expect(router.resolve(cancel()).fullPath).toBe('/family');
    expect(router.resolve('/todos/new').meta).toEqual({});
    expect(router.currentRoute.value.matched[0]?.meta).toEqual({});
    expect(router.options.history.state).not.toHaveProperty('todoCancel');
    await router.push('/profile');
    await router.push('/todos/new');
    expect(cancel()).toEqual({ name: AppRouteName.profile });
  });

  it('uses Todos on direct entry and after a parameterized page', async () => {
    const { router, cancel } = parentFixture();
    await router.push('/todos/new?cancelTo=/family');
    expect(cancel()).toEqual({ name: AppRouteName.childHome });
    await router.push('/family/children/peer/password');
    await router.push('/todos/new');
    expect(cancel()).toEqual({ name: AppRouteName.childHome });
  });

  it('rechecks access and identity while the form is open', async () => {
    const { router, session, readContext, cancel } = parentFixture();
    await router.push('/family');
    await router.push('/todos/new');
    expect(cancel()).toEqual({ name: AppRouteName.family });
    const limited = {
      ...parent,
      capabilities: parentCapabilities.filter((key) => key !== Capability.childManage),
    };
    readContext.mockResolvedValueOnce({
      kind: 'success',
      context: { kind: 'active', membership: limited, profile },
    });
    await session.refreshContext(true);
    expect(cancel()).toEqual({ name: AppRouteName.childHome });

    const replacement = { ...parent, memberId: 'another-parent' };
    readContext.mockResolvedValueOnce({
      kind: 'success',
      context: {
        kind: 'active',
        membership: replacement,
        profile: { ...profile, memberId: replacement.memberId },
      },
    });
    await session.refreshContext(true);
    expect(cancel()).toEqual({ name: AppRouteName.childHome });
  });
});

describe('controller-owned route access', () => {
  beforeEach(() => vi.clearAllMocks());
  it('replaces signed-out protected deep links with sign in', async () => {
    const { router } = fixture(false);
    await router.push('/family');
    expect(router.currentRoute.value.fullPath).toBe('/sign-in');
  });
  it('routes active children home and keeps parent-only pages unavailable', async () => {
    const { router } = fixture();
    for (const destination of [
      '/',
      '/todos/new',
      '/family/children/new',
      '/family/children/peer/password',
    ]) {
      await router.push(destination);
      expect(router.currentRoute.value.fullPath).toBe(app.child.path);
    }
    await router.push('/routines');
    expect(router.currentRoute.value.fullPath).toBe('/routines');
  });
  it('reuses ready context across links, Back/Forward, and deep-link initialization', async () => {
    const { router, restore, readContext } = fixture();
    await router.push('/profile');
    await router.push(app.child.path);
    await router.push('/profile');
    const back = new Promise<void>((resolve) => {
      const remove = router.afterEach(() => {
        remove();
        resolve();
      });
    });
    router.back();
    await back;
    expect(router.currentRoute.value.fullPath).toBe(app.child.path);
    const forward = new Promise<void>((resolve) => {
      const remove = router.afterEach(() => {
        remove();
        resolve();
      });
    });
    router.forward();
    await forward;
    expect(router.currentRoute.value.fullPath).toBe('/profile');
    expect(restore).toHaveBeenCalledOnce();
    expect(readContext).toHaveBeenCalledOnce();
  });
  it('discards an old membership result after sign-out during a guarded startup', async () => {
    const { router, session, readContext } = fixture();
    let finish!: (value: SessionContextResult) => void;
    readContext.mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const navigation = router.push('/profile');
    await vi.waitFor(() => expect(readContext).toHaveBeenCalledOnce());
    session.signOut();
    finish({ kind: 'success', context: { kind: 'active', membership, profile } });
    await navigation;
    expect(router.currentRoute.value.fullPath).toBe('/sign-in');
    expect(session.state.value.kind).toBe('signed-out');
  });
  it('preserves the canonical public route without secret history state', async () => {
    const { router } = fixture(false);
    await router.push({ name: AppRouteName.verifyEmail });
    expect(router.currentRoute.value.fullPath).toBe('/verify-email');
    expect(router.currentRoute.value.query).toEqual({});
    expect(router.currentRoute.value.hash).toBe('');
  });
});
