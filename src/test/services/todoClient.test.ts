import { expect, it, vi } from 'vitest';
import { createTodo, listTodoAssignees, listTodos, completeTodo } from '../../services/todoClient';
import { TodoApi } from '../../../shared/todoContract';
import { Capability } from '../../../shared/authorizationCapabilities';

const draft = { title: 'Feed the rabbit', assigneeMemberId: 'm1' };
const todo = {
  ...draft,
  todoId: 'a',
  status: 'ACTIVE',
  version: 1,
  allowedActions: [Capability.todoComplete],
};
const members = [{ memberId: 'm1', displayName: 'Taylor', color: 'PINE', allowedActions: [] }];
function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}
function session() {
  return {
    credentials: vi.fn(async (force?: boolean) => (force ? 'renewed' : 'original')),
    isCurrent: () => true,
    signal: new AbortController().signal,
  };
}
it('renews safe reads, follows a continuation only in headers, and strips unknown grants', async () => {
  const scope = session();
  const send = vi
    .fn()
    .mockResolvedValueOnce(response({}, 401))
    .mockResolvedValueOnce(
      response({
        todos: [{ ...todo, allowedActions: ['unknown', Capability.todoComplete] }],
        members,
        nextCursor: 'next',
      }),
    )
    .mockResolvedValueOnce(response({ todos: [{ ...todo, todoId: 'b' }] }));
  await expect(listTodos(scope, send)).resolves.toEqual({
    kind: 'success',
    data: { todos: [todo, { ...todo, todoId: 'b' }], members },
  });
  expect(scope.credentials.mock.calls).toEqual([[false], [true], [false]]);
  expect(send.mock.calls[2][0]).toBe('/api/v1/todos');
  expect(send.mock.calls[2][1]).toMatchObject({
    cache: 'no-store',
    signal: scope.signal,
    headers: { [TodoApi.cursorHeader]: 'next' },
  });
});
it('loads assignment choices in a single members-only request', async () => {
  const send = vi.fn().mockResolvedValue(response({ members, nextCursor: 'unused' }));
  await expect(listTodoAssignees(session(), send)).resolves.toEqual({
    kind: 'success',
    data: { members },
  });
  expect(send).toHaveBeenCalledExactlyOnceWith(
    TodoApi.list,
    expect.objectContaining({
      headers: expect.objectContaining({ [TodoApi.viewHeader]: TodoApi.assigneesView }),
    }),
  );
});
it('rejects missing or malformed response data without inventing an empty list or a success', async () => {
  const send = vi
    .fn()
    .mockResolvedValueOnce(response({ members, todos: [{ ...todo, dueDate: 'bad-date' }] }))
    .mockResolvedValueOnce(response({ members }))
    .mockResolvedValueOnce(response({ todo }))
    .mockResolvedValueOnce(
      response({ todo: { todoId: 'b', status: 'COMPLETE', version: 2 }, alreadyCompleted: false }),
    );
  expect((await listTodos(session(), send)).kind).toBe('error');
  expect((await listTodos(session(), send)).kind).toBe('error');
  expect((await completeTodo(session(), 'a', 1, send)).kind).toBe('error');
  expect((await completeTodo(session(), 'a', 1, send)).kind).toBe('error');
});
it('posts only create fields and preserves the idempotency key without automatically resending', async () => {
  const send = vi
    .fn()
    .mockRejectedValueOnce(new Error('unknown'))
    .mockResolvedValueOnce(response({ todo }, 201));
  const input = { ...draft, allowedActions: [Capability.todoCreate] };
  expect((await createTodo(session(), input, 'save', send)).kind).toBe('error');
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][1]).toMatchObject({
    method: 'POST',
    cache: 'no-store',
    headers: { 'idempotency-key': 'save' },
    body: JSON.stringify(draft),
  });
  await expect(createTodo(session(), input, 'save', send)).resolves.toEqual({
    kind: 'success',
    data: { todoId: 'a' },
  });
});
it.each([false, true])(
  'only accepts confirmed completions (already changed %s)',
  async (alreadyCompleted) => {
    const send = vi
      .fn()
      .mockResolvedValue(
        response({ todo: { todoId: 'a', status: 'COMPLETE', version: 2 }, alreadyCompleted }),
      );
    await expect(completeTodo(session(), 'a', 1, send)).resolves.toEqual({
      kind: 'success',
      data: { todoId: 'a', alreadyCompleted },
    });
    expect(send).toHaveBeenCalledWith(
      '/api/v1/todos/a/completions',
      expect.objectContaining({ method: 'POST', body: '{"version":1}' }),
    );
  },
);
it.each([401, 403, 404, 409, 500])('handles mutation failure %s without replay', async (status) => {
  const send = vi.fn().mockResolvedValue(response({}, status));
  expect(await completeTodo(session(), 'a', 1, send)).toMatchObject({
    kind: 'error',
    denied: status === 401 || status === 403 || status === 404,
    conflict: status === 409,
  });
  expect(send).toHaveBeenCalledOnce();
});
