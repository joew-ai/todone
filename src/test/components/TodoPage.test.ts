import { messages } from '../../i18n/messages';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory } from 'vue-router';
import App from '../../App.vue';
import { createAppRouter } from '../../router';
import { applyMembershipContext } from '../../presentation/appContext';
import { completionEffect } from '../../presentation/todoEffects';
import { createSessionController } from '../../session/sessionController';
import { sessionControllerKey } from '../../session/injection';
import { completeTodo, createTodo, listTodoAssignees, listTodos } from '../../services/todoClient';
import { Capability } from '../../../shared/authorizationCapabilities';
import { TodoStatus, type TodoList } from '../../../shared/todoContract';
import { parentCapabilities, childCapabilities } from '../../../tests/helpers/capabilityFixtures';

vi.mock('../../services/todoClient', () => ({
  listTodoAssignees: vi.fn(),
  listTodos: vi.fn(),
  createTodo: vi.fn(),
  completeTodo: vi.fn(),
}));

const profile = { memberId: 'child', displayName: 'Jamie', color: 'DUSK' as const, version: 2 };
const todo = {
  title: 'Read a book',
  assigneeMemberId: profile.memberId,
  todoId: 'first',
  version: 3,
  status: TodoStatus.active,
  allowedActions: [Capability.todoComplete],
};
const failure = {
  kind: 'error' as const,
  message: 'Please try again.',
  recoverable: true,
  denied: false,
  conflict: false,
};
function data(): TodoList {
  return {
    members: [{ ...profile, allowedActions: [Capability.todoAssign] }],
    todos: [todo, { ...todo, todoId: 'second', title: 'Water plants' }],
  };
}
const cleanups: Array<() => void> = [];
afterEach(() => {
  cleanups.splice(0).forEach((f) => f());
  applyMembershipContext(null);
  vi.useRealTimers();
  vi.resetAllMocks();
});

async function fixture(path = '/todos', parent = false, list = data()) {
  const membership = {
    memberId: parent ? 'parent' : 'child',
    username: 'member',
    role: parent ? ('parent' as const) : ('child' as const),
    capabilities: parent ? parentCapabilities : childCapabilities,
    household: { householdId: 'one', name: 'River', timezone: 'America/Chicago' },
  };
  const session = createSessionController({
    provider: {
      restore: async () => ({
        kind: 'usable',
        credentials: {
          idToken: 'synthetic',
          accessToken: 'synthetic',
          expiresAt: new Date(Date.now() + 3600000),
        },
      }),
      signOut: vi.fn(),
      signIn: vi.fn(),
    },
    readContext: async () => ({
      kind: 'success',
      context: {
        kind: 'active',
        membership,
        profile: { ...profile, memberId: membership.memberId },
      },
    }),
  });
  const router = createAppRouter(session, createMemoryHistory());
  await router.push(path);
  applyMembershipContext(membership);
  vi.mocked(listTodos).mockResolvedValue({ kind: 'success', data: list });
  vi.mocked(listTodoAssignees).mockResolvedValue({
    kind: 'success',
    data: { members: list.members },
  });
  const wrapper = mount(App, {
    attachTo: document.body,
    global: { plugins: [router], provide: { [sessionControllerKey as symbol]: session } },
  });
  cleanups.push(() => {
    wrapper.unmount();
    session.dispose();
  });
  await flushPromises();
  return { wrapper, router, session };
}

describe('Todo assignment', () => {
  it.each([false, true])(
    'restores heading focus after assignee retry unless the user moved focus (moved=%s)',
    async (moved) => {
      let resolve!: (result: Awaited<ReturnType<typeof listTodoAssignees>>) => void;
      vi.mocked(listTodoAssignees)
        .mockResolvedValueOnce(failure)
        .mockImplementationOnce(
          () =>
            new Promise((finish) => {
              resolve = finish;
            }),
        );
      const { wrapper } = await fixture('/todos/new', true);
      const retry = wrapper.get<HTMLButtonElement>('[role=alert] button');
      retry.element.focus();
      expect(document.activeElement).toBe(retry.element);
      retry.element.click();
      await flushPromises();
      expect(wrapper.find('[role=alert] button').exists()).toBe(false);
      const link = wrapper.get<HTMLAnchorElement>('nav a[href="/todos"]');
      if (moved) link.element.focus();
      resolve({ kind: 'success', data: data() });
      await flushPromises();
      expect(wrapper.find('form').exists()).toBe(true);
      expect(listTodoAssignees).toHaveBeenCalledTimes(2);
      expect(listTodos).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(moved ? link.element : wrapper.get('h2').element);
    },
  );

  it('preserves all fields and the request key on a creation conflict until explicit retry', async () => {
    const { wrapper, router } = await fixture('/todos/new', true);
    vi.mocked(createTodo)
      .mockResolvedValueOnce({ ...failure, conflict: true })
      .mockResolvedValueOnce({ kind: 'success', data: { todoId: 'created' } });
    await wrapper.get('#todo-title').setValue(' Bring in groceries ');
    await wrapper.get('input[type=radio]').setValue(true);
    await wrapper.get('#todo-date').setValue('2028-02-29');
    await wrapper.get('form').trigger('submit');
    await flushPromises();
    expect(createTodo).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(wrapper.get('form [role=alert]').element);
    expect((wrapper.get('#todo-title').element as HTMLInputElement).value).toBe(
      ' Bring in groceries ',
    );
    expect((wrapper.get('input[type=radio]').element as HTMLInputElement).checked).toBe(true);
    expect((wrapper.get('#todo-date').element as HTMLInputElement).value).toBe('2028-02-29');
    const retry = wrapper.get('form button[type=submit]');
    expect(retry.text()).toBe('Retry');
    await retry.trigger('click');
    await flushPromises();
    expect(createTodo).toHaveBeenCalledTimes(2);
    const [first, second] = vi.mocked(createTodo).mock.calls;
    expect(first[2]).toBeTruthy();
    expect(second.slice(1)).toEqual(first.slice(1));
    expect(router.currentRoute.value.path).toBe('/todos');
  });

  it('validates the trimmed Unicode title and scalar member and preserves the draft for retry', async () => {
    const { wrapper } = await fixture('/todos/new', true);
    const form = wrapper.get('form');
    const title = form.get('#todo-title');
    await title.setValue('🌳'.repeat(201));
    await form.trigger('submit');
    await flushPromises();
    expect(createTodo).not.toHaveBeenCalled();
    expect(form.text()).toContain(messages.todoApi.title);
    expect(form.text()).toContain(messages.todoApi.assignee);
    expect(document.activeElement).toBe(form.get('[role="alert"]').element);
    const accepted = '🌳'.repeat(200);
    await title.setValue('  ' + accepted + '  ');
    await form.get('input[type=radio]').setValue(true);
    await form.get('input[type=date]').setValue('2028-02-29');
    vi.mocked(createTodo).mockResolvedValue(failure);
    await form.trigger('submit');
    await flushPromises();
    expect(form.get('button[type=submit]').text()).toBe('Retry');
    const request = vi.mocked(createTodo).mock.calls[0];
    expect(request?.[1]).toEqual({
      title: accepted,
      assigneeMemberId: 'child',
      dueDate: '2028-02-29',
    });
    expect(request?.[0]).toMatchObject({
      credentials: expect.any(Function),
      isCurrent: expect.any(Function),
    });
    expect((title.element as HTMLInputElement).value.trim()).toBe(accepted);
    await form.trigger('submit');
    await flushPromises();
    expect(vi.mocked(createTodo).mock.calls[1]?.[2]).toBe(request?.[2]);
    await title.setValue('Changed');
    expect(form.get('button[type=submit]').text()).toBe('Create Todo');
    await form.trigger('submit');
    await flushPromises();
    expect(vi.mocked(createTodo).mock.calls[2]?.[2]).not.toBe(request?.[2]);
  });
  it('offers only eligible members and clears drafts on cancellation', async () => {
    const list = data();
    list.members.push({
      memberId: 'hidden',
      displayName: 'Unavailable member',
      allowedActions: [],
    });
    const { wrapper, router } = await fixture('/todos', true, list);
    await router.push('/todos/new');
    await flushPromises();
    expect(wrapper.get('form').text()).not.toContain('Unavailable member');
    await wrapper.get('#todo-title').setValue('Draft');
    await wrapper.get('form a').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/todos');
    expect(createTodo).not.toHaveBeenCalled();
    await router.push('/todos/new');
    await flushPromises();
    expect((wrapper.get('#todo-title').element as HTMLInputElement).value).toBe('');
  });
});

describe('Todo lists', () => {
  it('keeps the list on completion conflict and lets an explicit refresh reconcile the row', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { wrapper } = await fixture();
    vi.mocked(completeTodo).mockResolvedValue({ ...failure, conflict: true });
    const button = wrapper.get('button[aria-label^="Complete Read"]');
    await button.trigger('click');
    await flushPromises();
    expect(wrapper.get('li [role=alert]').text()).toMatch(/changed.*refresh/i);
    expect(wrapper.find('[data-effect]').exists()).toBe(false);
    expect(document.activeElement).toBe(button.element);
    expect(button.attributes('disabled')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.findAll('li')).toHaveLength(2);
    expect(completeTodo).toHaveBeenCalledOnce();
    expect(listTodos).toHaveBeenCalledOnce();
    const current = data();
    current.todos.shift();
    vi.mocked(listTodos).mockResolvedValueOnce({ kind: 'success', data: current });
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(wrapper.find('li [role=alert]').exists()).toBe(false);
    expect(wrapper.text()).not.toContain('Read a book');
    expect(wrapper.text()).toContain('Water plants');
    expect(completeTodo).toHaveBeenCalledOnce();
  });

  it('disambiguates duplicate display names on headings, completion buttons, and assignment controls', async () => {
    const list = data();
    list.members = [
      { ...profile, username: 'jamie-one', allowedActions: [Capability.todoAssign] },
      {
        ...profile,
        username: 'jamie-two',
        memberId: 'second-child',
        allowedActions: [Capability.todoAssign],
      },
    ];
    const { wrapper, router } = await fixture('/todos', true, list);
    expect(wrapper.get('h3').text()).toContain('@jamie-one');
    expect(wrapper.get('button[aria-label^="Complete Read"]').attributes('aria-label')).toContain(
      '@jamie-one',
    );
    await router.push('/todos/new');
    await flushPromises();
    expect(wrapper.findAll('fieldset label').map((label) => label.text())).toEqual([
      expect.stringContaining('@jamie-one'),
      expect.stringContaining('@jamie-two'),
    ]);
  });

  it('chooses stable effects and allows immediate completion of the next Todo', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { wrapper } = await fixture();
    vi.mocked(completeTodo).mockImplementation(async (_request, todoId) => ({
      kind: 'success',
      data: { todoId, alreadyCompleted: false },
    }));
    const [first, second] = wrapper.findAll('button[aria-label^="Complete "]');
    await first.trigger('click');
    await flushPromises();
    expect(wrapper.get('[data-effect]').attributes('data-effect')).toBe(completionEffect('first'));
    expect(document.activeElement).toBe(second.element);
    await second.trigger('click');
    await flushPromises();
    expect(completeTodo).toHaveBeenCalledTimes(2);
    expect(wrapper.findAll('[data-effect]')).toHaveLength(2);
    expect(document.activeElement).toBe(wrapper.get('h2').element);
    await vi.advanceTimersByTimeAsync(2000);
    expect(wrapper.find('li').exists()).toBe(false);
    expect(wrapper.text()).toContain('All caught up!');
    expect(wrapper.find('[data-effect]').exists()).toBe(false);
    expect(new Set(['a', 'b'].map(completionEffect))).toEqual(new Set(['rays', 'leaves']));
  });

  it('rechecks overdue on household day rollover without changing a Todo', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(new Date('2026-11-02T05:59:30Z'));
    const list = data();
    list.todos = [{ ...todo, dueDate: '2026-11-01' }];
    const { wrapper } = await fixture('/todos', false, list);
    expect(wrapper.text()).toContain('Due Nov 1, 2026');
    await vi.advanceTimersByTimeAsync(60000);
    expect(wrapper.text()).toContain('Overdue');
    expect(completeTodo).not.toHaveBeenCalled();
  });

  it('refreshes member identity and excludes controls without row actions', async () => {
    const list = data();
    list.todos[0] = { ...todo, allowedActions: [] };
    const { wrapper } = await fixture('/todos', true, list);
    expect(wrapper.get('h3').text()).toContain('Jamie');
    expect(wrapper.findAll('button[aria-label^="Complete "]')).toHaveLength(1);
    vi.mocked(listTodos).mockResolvedValue({
      kind: 'success',
      data: {
        ...list,
        members: [{ ...profile, displayName: 'River', color: 'PINE', allowedActions: [] }],
      },
    });
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(wrapper.get('h3').text()).toContain('River');
    expect(wrapper.get('h3 .profile-color-swatch').attributes('style')).toContain('47, 107, 79');
  });
  it('makes no optimistic claim and discards completion after session loss', async () => {
    const { wrapper, session } = await fixture();
    let finish!: (value: Awaited<ReturnType<typeof completeTodo>>) => void;
    vi.mocked(completeTodo).mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const button = wrapper.get('button[aria-label^="Complete Read"]');
    await button.trigger('click');
    await button.trigger('click');
    expect(completeTodo).toHaveBeenCalledOnce();
    expect(completeTodo).toHaveBeenCalledWith(
      expect.objectContaining({ isCurrent: expect.any(Function) }),
      'first',
      3,
    );
    expect(wrapper.find('[data-effect]').exists()).toBe(false);
    expect(wrapper.text()).toContain('Saving…');
    await session.signOut();
    finish({ kind: 'success', data: { todoId: 'first', alreadyCompleted: false } });
    await flushPromises();
    expect(wrapper.find('[data-effect]').exists()).toBe(false);
  });
  it('keeps confirmed rows on a transient read failure but removes them on denial', async () => {
    const { wrapper } = await fixture();
    const refresh = wrapper.get('button');
    vi.mocked(listTodos)
      .mockResolvedValueOnce(failure)
      .mockResolvedValueOnce({ ...failure, denied: true });
    await refresh.trigger('click');
    await flushPromises();
    expect(wrapper.text()).toContain('Read a book');
    await wrapper.get('button').trigger('click');
    await flushPromises();
    expect(wrapper.text()).not.toContain('Read a book');
    expect(wrapper.text()).not.toContain('All caught up!');
  });
});
