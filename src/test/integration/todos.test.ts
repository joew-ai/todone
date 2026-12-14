import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIGatewayProxyEventV2 } from 'aws-lambda';
import { InMemoryHouseholdRepository } from '../../../lambdas/households/repository';
import { createHandler, listHandler, completeHandler } from '../../../lambdas/todos/handlers';
import { digestInput } from '../../../lambdas/households/pendingParents';
import { Capability } from '../../../shared/authorizationCapabilities';
import { TodoApi } from '../../../shared/todoContract';
import { MembershipRecordRepository } from '../helpers/membershipRecordRepository';

const draft = { title: '  Tidy the porch  ', assigneeMemberId: 'id-3', dueDate: '2028-02-29' };
function request(sub: string, body?: unknown, todoId?: string, key = 'create') {
  return {
    headers: { 'idempotency-key': key },
    pathParameters: todoId ? { todoId } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
    requestContext: {
      requestId: 'request-1',
      http: { method: body === undefined ? 'GET' : 'POST' },
      authorizer: { jwt: { claims: { sub, 'cognito:username': sub, token_use: 'id', iat: 100 } } },
    },
  } as unknown as APIGatewayProxyEventV2;
}
async function fixture() {
  let n = 0;
  const repository = new InMemoryHouseholdRepository(() => `id-${++n}`);
  await repository.bootstrap({
    sub: 'parent',
    username: 'parent',
    idempotencyKey: 'one',
    name: 'Family',
    timezone: 'America/Chicago',
  });
  await repository.saveProfile({
    householdId: 'id-1',
    memberId: 'id-2',
    displayName: 'Robin',
    color: 'DUSK',
    version: 0,
  });
  for (const childSub of ['child', 'sibling'])
    await repository.provisionChild({
      callerSub: 'parent',
      childSub,
      householdId: 'id-1',
      username: childSub,
      displayName: childSub + ' name',
      color: 'LAKE',
      idempotencyKey: childSub,
    });
  await repository.bootstrap({
    sub: 'outsider',
    username: 'outsider',
    idempotencyKey: 'two',
    name: 'Other',
    timezone: 'UTC',
  });
  return { repository };
}
async function assigned(d: Awaited<ReturnType<typeof fixture>>) {
  const created = await createHandler(request('parent', draft), d);
  expect(created.statusCode).toBe(201);
  return JSON.parse(created.body!).todo;
}

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());
describe('Todo HTTP contracts and authorization', () => {
  it('uses live profiles, active assignments only, and never places actor IDs or receipts in responses or logs', async () => {
    const d = await fixture();
    const todo = await assigned(d);
    expect(todo).toEqual({
      ...draft,
      title: 'Tidy the porch',
      todoId: expect.any(String),
      status: 'ACTIVE',
      version: 1,
      allowedActions: [Capability.todoComplete],
    });
    const query = vi.spyOn(d.repository.todos, 'listActive');
    const own = await listHandler(request('child'), d);
    expect(own.headers?.['cache-control']).toBe('no-store');
    expect(JSON.parse(own.body!)).toEqual({
      members: [{ memberId: 'id-3', displayName: 'child name', color: 'LAKE', allowedActions: [] }],
      todos: [todo],
    });
    expect(query).toHaveBeenCalledWith('id-1', 'id-3', { limit: 51 });
    expect(JSON.parse((await listHandler(request('sibling'), d)).body!).todos).toEqual([]);
    const before = await d.repository.todos.get('id-1', todo.todoId);
    await d.repository.saveProfile({
      householdId: 'id-1',
      memberId: 'id-3',
      displayName: 'Ash',
      color: 'FERN',
      version: 1,
    });
    const family = JSON.parse((await listHandler(request('parent'), d)).body!);
    expect(family.todos).toEqual([todo]);
    expect(family.members).toHaveLength(3);
    expect(family.members).toContainEqual({
      memberId: 'id-3',
      displayName: 'Ash',
      color: 'FERN',
      allowedActions: [Capability.todoAssign],
    });
    expect(await d.repository.todos.get('id-1', todo.todoId)).toEqual(before);
    const log = JSON.stringify(vi.mocked(console.log).mock.calls);
    expect(log).toContain('request-1');
    expect(log).not.toMatch(/id-3|Tidy the porch|Ash/);
  });
  it('disambiguates duplicate display names for parents only', async () => {
    const d = await fixture();
    for (const memberId of ['id-3', 'id-4'])
      await d.repository.saveProfile({
        householdId: 'id-1',
        memberId,
        displayName: 'Jamie',
        color: 'LAKE',
        version: 1,
      });
    const list = async (sub: string) => JSON.parse((await listHandler(request(sub), d)).body!);
    const members = (await list('parent')).members;
    expect(
      members
        .map((member: { username?: string }) => member.username)
        .filter(Boolean)
        .sort(),
    ).toEqual(['child', 'sibling']);
    expect((await list('child')).members).toEqual([
      { memberId: 'id-3', displayName: 'Jamie', color: 'LAKE', allowedActions: [] },
    ]);
  });
  it('rejects forged grants, non-scalar IDs, invalid dates, long titles, unknown fields and malformed requests before persistence', async () => {
    const d = await fixture();
    const write = vi.spyOn(d.repository.todos, 'create');
    for (const change of [
      { title: '  ' },
      { title: 'a'.repeat(201) },
      { dueDate: null },
      { dueDate: '2026-02-29' },
      { dueDate: '' },
      { assigneeMemberId: undefined },
      { assigneeMemberId: ['id-3'] },
      { assigneeMemberId: 'bad#id' },
    ])
      expect((await createHandler(request('parent', { ...draft, ...change }), d)).statusCode).toBe(
        422,
      );
    for (const change of [
      { capabilities: ['todo.create'] },
      { householdId: 'id-1' },
      { allowedActions: [] },
      { status: 'ACTIVE' },
    ])
      expect((await createHandler(request('parent', { ...draft, ...change }), d)).statusCode).toBe(
        400,
      );
    expect((await createHandler(request('parent', draft, undefined, ''), d)).statusCode).toBe(400);
    expect((await createHandler({ ...request('parent'), body: '{' }, d)).statusCode).toBe(400);
    for (const assigneeMemberId of ['id-6', 'absent'])
      expect(
        (await createHandler(request('parent', { ...draft, assigneeMemberId }), d)).statusCode,
      ).toBe(404);
    expect(write).not.toHaveBeenCalled();
  });
  it('rejects child creation, sibling filters and hidden completions before any unauthorized side effect', async () => {
    const d = await fixture();
    const todo = await assigned(d);
    const receipt = vi.spyOn(d.repository.todos, 'findCreateReplay');
    const target = vi.spyOn(d.repository, 'getHouseholdMemberTarget');
    const list = vi.spyOn(d.repository.todos, 'listActive');
    const complete = vi.spyOn(d.repository.todos, 'complete');
    expect((await createHandler(request('child', draft), d)).statusCode).toBe(403);
    expect(receipt).not.toHaveBeenCalled();
    expect(target).not.toHaveBeenCalled();
    const tampered = { ...request('sibling'), queryStringParameters: { assigneeMemberId: 'id-3' } };
    expect((await listHandler(tampered, d)).statusCode).toBe(400);
    expect(list).not.toHaveBeenCalled();
    for (const sub of ['sibling', 'outsider']) {
      const denied = await completeHandler(request(sub, { version: 1 }, todo.todoId), d);
      expect(denied.statusCode).toBe(404);
      expect(denied.body).toBe(
        (await completeHandler(request(sub, { version: 1 }, 'absent'), d)).body,
      );
    }
    for (const invalid of [
      { version: 1, allowedActions: ['todo.complete'] },
      { version: 1, completedBy: 'sibling' },
      { version: 1, assigneeMemberId: 'id-3' },
    ])
      expect((await completeHandler(request('parent', invalid, todo.todoId), d)).statusCode).toBe(
        400,
      );
    expect(
      (await completeHandler(request('child', { version: 0 }, todo.todoId), d)).statusCode,
    ).toBe(422);
    expect(
      (await completeHandler(request('child', { version: 2 }, todo.todoId), d)).statusCode,
    ).toBe(409);
    expect(complete).not.toHaveBeenCalled();
  });
  it('returns exactly one completion, with separate already-completed feedback and no repeated writes', async () => {
    const d = await fixture();
    const todo = await assigned(d);
    const perform = (sub: string) => completeHandler(request(sub, { version: 1 }, todo.todoId), d);
    const results = await Promise.all([perform('child'), perform('parent')]);
    const responses = results.map((r) => JSON.parse(r.body!));
    expect(responses.map((r) => r.alreadyCompleted).sort()).toEqual([false, true]);
    const winner = responses[0].alreadyCompleted ? 'parent' : 'child';
    const saved = await d.repository.todos.get('id-1', todo.todoId);
    expect(saved).toMatchObject({
      completedBy: winner,
      completedAt: expect.stringMatching(/Z$/),
      version: 2,
      status: 'COMPLETE',
    });
    const complete = vi.spyOn(d.repository.todos, 'complete');
    for (const sub of ['parent', 'child']) {
      expect(JSON.parse((await perform(sub)).body!)).toEqual({
        alreadyCompleted: true,
        todo: { todoId: todo.todoId, status: 'COMPLETE', version: 2 },
      });
      expect(JSON.parse((await listHandler(request(sub), d)).body!).todos).toEqual([]);
    }
    expect((await perform('sibling')).statusCode).toBe(404);
    expect(complete).not.toHaveBeenCalled();
    expect(await d.repository.todos.get('id-1', todo.todoId)).toEqual(saved);
  });
  it('permits a parent to assign themselves and to complete for a child without impersonation', async () => {
    const d = await fixture();
    const todo = await assigned(d);
    const own = await createHandler(
      request('parent', { assigneeMemberId: 'id-2', title: 'Call school' }, undefined, 'self'),
      d,
    );
    expect(own.statusCode).toBe(201);
    expect(
      (await completeHandler(request('parent', { version: 1 }, todo.todoId), d)).statusCode,
    ).toBe(200);
    expect(await d.repository.todos.get('id-1', todo.todoId)).toMatchObject({
      completedBy: 'parent',
    });
    expect(JSON.parse((await listHandler(request('parent'), d)).body!).todos).toEqual([
      JSON.parse(own.body!).todo,
    ]);
  });
  it('binds creation replay to normalized input and caller after a lost response', async () => {
    const d = await fixture();
    const todo = await assigned(d);
    const write = vi.spyOn(d.repository.todos, 'create');
    const replay = await createHandler(
      request('parent', { ...draft, title: draft.title.trim() }),
      d,
    );
    expect(replay.statusCode).toBe(200);
    expect(JSON.parse(replay.body!).todo).toEqual(todo);
    expect(
      (await createHandler(request('parent', { ...draft, title: 'Different' }), d)).statusCode,
    ).toBe(409);
    expect((await createHandler(request('outsider', draft), d)).statusCode).toBe(404);
    expect(write).not.toHaveBeenCalled();
  });
  it('rejects a recomputed sibling cursor before reading any list or profile', async () => {
    const d = await fixture();
    const query = vi.spyOn(d.repository.todos, 'listActive');
    const profile = vi.spyOn(d.repository, 'getProfile');
    const sk = 'ACTIVE#TODO#id-4#2026-11-01T00:00:00.000Z#sibling-todo';
    const digest = digestInput(TodoApi.list, 'child', 'id-1', 'id-3', sk);
    const cursor = Buffer.from(sk).toString('base64url') + '.' + digest;
    const result = await listHandler(
      { ...request('child'), headers: { [TodoApi.cursorHeader]: cursor } },
      d,
    );
    expect(result.statusCode).toBe(400);
    expect(query).not.toHaveBeenCalled();
    expect(profile).not.toHaveBeenCalled();
  });
  it('uses the configured title limit in API validation', async () => {
    const d = await fixture();
    const result = await createHandler(request('parent', { ...draft, title: ' '.repeat(5) }), d);
    expect(JSON.parse(result.body!).error.fieldErrors[0].message).toBe(
      'Enter a title of 1 to 200 characters.',
    );
  });
  it('loads only eligible assignees for parents and denies invalid modes before data reads', async () => {
    const d = await fixture();
    const directory = vi.spyOn(d.repository, 'listFamilyMembers');
    const todos = vi.spyOn(d.repository.todos, 'listActive').mockRejectedValue(new Error());
    const read = (sub: string, headers: Record<string, string>) =>
      listHandler({ ...request(sub), headers }, d);
    const view = { [TodoApi.viewHeader]: TodoApi.assigneesView };
    expect((await read('child', view)).statusCode).toBe(403);
    expect((await read('parent', { ...view, [TodoApi.cursorHeader]: 'page' })).statusCode).toBe(
      400,
    );
    expect((await read('parent', { [TodoApi.viewHeader]: 'unknown' })).statusCode).toBe(400);
    expect(directory).not.toHaveBeenCalled();
    const result = await read('parent', view);
    expect(result.statusCode).toBe(200);
    expect(JSON.parse(result.body!)).toEqual({
      members: expect.arrayContaining([
        expect.objectContaining({ memberId: 'id-3', allowedActions: [Capability.todoAssign] }),
      ]),
    });
    expect(directory).toHaveBeenCalledExactlyOnceWith('id-1');
    expect(todos).not.toHaveBeenCalled();
  });
  it('bounds pages and validates the caller and household before accepting continuation', async () => {
    const d = await fixture();
    for (let i = 0; i < 51; i++)
      expect(
        (await createHandler(request('parent', draft, undefined, 'key' + i), d)).statusCode,
      ).toBe(201);
    const directory = vi.spyOn(d.repository, 'listFamilyMembers');
    const page = JSON.parse((await listHandler(request('parent'), d)).body!);
    expect(page.todos).toHaveLength(50);
    expect(page.members).toHaveLength(3);
    const next = (sub: string, cursor: string) =>
      listHandler({ ...request(sub), headers: { [TodoApi.cursorHeader]: cursor } }, d);
    const anchor = page.todos[49];
    expect(
      (await completeHandler(request('parent', { version: anchor.version }, anchor.todoId), d))
        .statusCode,
    ).toBe(200);
    const continuation = JSON.parse((await next('parent', page.nextCursor)).body!);
    expect(continuation.todos).toHaveLength(1);
    expect(continuation.members).toBeUndefined();
    const target = await d.repository.getHouseholdMemberTarget('id-1', 'id-3');
    vi.spyOn(d.repository, 'getHouseholdMemberTarget').mockResolvedValue({
      ...target!,
      activationState: 'INACTIVE',
    });
    expect(JSON.parse((await next('parent', page.nextCursor)).body!)).toEqual({ todos: [] });
    expect((await next('parent', page.nextCursor + '1')).statusCode).toBe(400);
    for (const sub of ['child', 'outsider'])
      expect((await next(sub, page.nextCursor)).statusCode).toBe(400);
    expect((await next('parent', 'garbage')).statusCode).toBe(400);
    expect(directory).toHaveBeenCalledExactlyOnceWith('id-1');
  });
  it('returns a safe correlated failure if persistence is unavailable', async () => {
    const d = await fixture();
    vi.spyOn(d.repository.todos, 'create').mockRejectedValue(new Error('private-diagnostic'));
    const failure = await createHandler(request('parent', draft), d);
    expect(failure.statusCode).toBe(500);
    expect(failure.body).toContain('request-1');
    expect(failure.body).not.toContain('private-diagnostic');
    expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain('private-diagnostic');
  });
  it.each(['pending', 'inactive', 'unattached', 'anonymous', 'inconsistent', 'stale'] as const)(
    'denies %s before target or receipt reads',
    async (state) => {
      const activationState =
        state === 'pending' ? 'PENDING_ACTIVATION' : state === 'inactive' ? 'INACTIVE' : 'ACTIVE';
      const shared = {
        memberId: 'member',
        householdId: 'home',
        username: 'caller',
        role: 'parent' as const,
        activationState,
        createdAt: '2026-01-01',
      } as const;
      const repository = new MembershipRecordRepository('caller', {
        household: {
          householdId: 'home',
          name: 'Family',
          timezone: 'UTC',
          version: 1,
          createdAt: shared.createdAt,
        },
        lookup: {
          ...shared,
          ...(state === 'stale' ? { credentialsValidAfter: '2030-01-01T00:00:00Z' } : {}),
        },
        membership: { ...shared, sub: state === 'inconsistent' ? 'other' : 'caller' },
      });
      const reads = [
        vi.spyOn(repository, 'getHouseholdMemberTarget'),
        vi.spyOn(repository, 'listFamilyMembers'),
        vi.spyOn(repository.todos, 'listActive'),
        vi.spyOn(repository.todos, 'findCreateReplay'),
        vi.spyOn(repository.todos, 'get'),
      ];
      const sub = state === 'unattached' ? 'other' : 'caller';
      const events = [request(sub, draft), request(sub), request(sub, { version: 1 }, 'todo')];
      for (const [index, handler] of [createHandler, listHandler, completeHandler].entries()) {
        const event = events[index]!;
        if (state === 'anonymous')
          delete (event.requestContext as { authorizer?: unknown }).authorizer;
        const response = await handler(event, { repository });
        expect(response.statusCode).toBe(
          state === 'anonymous' || state === 'stale' ? 401 : state === 'inconsistent' ? 500 : 403,
        );
      }
      for (const spy of reads) expect(spy).not.toHaveBeenCalled();
    },
  );
});
