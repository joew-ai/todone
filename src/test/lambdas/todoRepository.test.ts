import {
  GetItemCommand,
  QueryCommand,
  TransactWriteItemsCommand,
  TransactionCanceledException,
  type DynamoDBClient,
} from '@aws-sdk/client-dynamodb';
import { describe, expect, it, vi } from 'vitest';
import {
  DynamoHouseholdRepository,
  InMemoryHouseholdRepository,
} from '../../../lambdas/households/repository';
import {
  activeKey,
  type ActiveTodoRecord,
  type TodoCreateRequest,
} from '../../../lambdas/todos/repository';
import { childRemovalSteps } from '../../../lambdas/households/childRemoval';
import { DynamoConditionalRecordStore } from '../../../lambdas/households/pendingParents';

const input: TodoCreateRequest = {
  callerSub: 'parent-sub',
  callerMemberId: 'id-2',
  householdId: 'id-1',
  assigneeMemberId: 'id-3',
  title: 'Water the plants',
  dueDate: '2028-02-29',
  idempotencyKey: 'create-once',
};
const assignee = { callerSub: 'child-sub', callerMemberId: 'id-3' };
const instant = '2026-11-01T01:30:00.000Z';

async function fixture(now = () => new Date(instant)) {
  let n = 0;
  const repository = new InMemoryHouseholdRepository(() => `id-${++n}`, now);
  await repository.bootstrap({
    sub: input.callerSub,
    username: 'parent',
    name: 'Home',
    timezone: 'America/Chicago',
    idempotencyKey: 'home',
  });
  await repository.provisionChild({
    callerSub: input.callerSub,
    householdId: input.householdId,
    childSub: assignee.callerSub,
    username: 'child',
    displayName: 'Child',
    color: 'PINE',
    idempotencyKey: 'child',
  });
  return repository;
}

describe('Todo persistence', () => {
  it('uses the injected clock for creation, projection order and completion', async () => {
    let now = instant;
    const { todos } = await fixture(() => new Date(now));
    const created = await todos.create(input);
    if (created.kind !== 'created') throw new Error('fixture');
    expect(created.todo.createdAt).toBe(instant);
    expect(activeKey(created.todo).sk).toContain(`#${instant}#`);
    now = '2026-11-01T02:30:00.000Z';
    expect(await todos.complete({ todo: created.todo, ...assignee })).toMatchObject({
      createdAt: instant,
      completedAt: now,
    });
  });
  it('orders by raw projection key and resumes after a completed cursor row without repeating work', async () => {
    const { todos } = await fixture();
    await todos.create(input);
    await todos.create({ ...input, assigneeMemberId: 'id-2', idempotencyKey: 'parent' });
    await todos.create({ ...input, idempotencyKey: 'next' });
    const all = await todos.listActive('id-1');
    expect(all.map((t) => t.assigneeMemberId)).toEqual(['id-2', 'id-3', 'id-3']);
    const first = await todos.listActive('id-1', undefined, { limit: 2 });
    expect(first).toEqual(all.slice(0, 2));
    const after = activeKey(first[1]!).sk;
    await todos.complete({ todo: first[1]!, ...assignee });
    expect(await todos.listActive('id-1', undefined, { after, limit: 2 })).toEqual(all.slice(2));
    expect(await todos.listActive('id-1', 'id-3', { after, limit: 1 })).toEqual(all.slice(2));
    await expect(todos.listActive('id-1', 'id-2', { after, limit: 1 })).rejects.toThrow();
  });
  it('converges concurrent retries, scopes active queries and never copies profile identity', async () => {
    const repository = await fixture();
    const { todos } = repository;
    const attempts = await Promise.all([todos.create(input), todos.create(input)]);
    expect(attempts.map((a) => a.kind).sort()).toEqual(['created', 'replayed']);
    const [todo] = await todos.listActive('id-1', 'id-3');
    expect(todo).toEqual({
      todoId: expect.any(String),
      householdId: 'id-1',
      title: input.title,
      dueDate: input.dueDate,
      status: 'ACTIVE',
      assigneeMemberId: 'id-3',
      version: 1,
      createdBy: input.callerSub,
      createdAt: expect.any(String),
    });
    expect(attempts).toEqual([
      expect.objectContaining({ todo }),
      expect.objectContaining({ todo }),
    ]);
    await repository.saveProfile({
      householdId: 'id-1',
      memberId: 'id-3',
      displayName: 'Renamed',
      color: 'PINE',
      version: 1,
    });
    expect(await todos.get('id-1', todo!.todoId)).toEqual(todo);
    expect(await todos.get('other', todo!.todoId)).toBeNull();
    expect(await todos.listActive('other')).toEqual([]);
    expect(await todos.listActive('id-1', 'id-2')).toEqual([]);
    expect(await todos.listActive('id-1')).toEqual([todo]);
    expect(await todos.findCreateReplay({ ...input, callerSub: 'someone-else' })).toBeNull();
    for (const change of [
      { title: 'Different' },
      { assigneeMemberId: 'id-2' },
      { dueDate: undefined },
    ]) {
      expect(await todos.create({ ...input, ...change })).toEqual({ kind: 'idempotency-conflict' });
    }
    expect(await todos.listActive('id-1')).toEqual([todo]);
  });

  it('rejects stale versions and preserves the completion winner and receipt after a race', async () => {
    const { todos } = await fixture();
    await todos.create(input);
    const [todo] = await todos.listActive('id-1');
    expect(await todos.complete({ todo: { ...todo!, version: 99 }, ...assignee })).toBeNull();
    expect(await todos.listActive('id-1')).toEqual([todo]);
    const results = await Promise.all([
      todos.complete({ todo: todo!, ...assignee }),
      todos.complete({
        todo: todo!,
        callerSub: input.callerSub,
        callerMemberId: input.callerMemberId,
      }),
    ]);
    expect(results.filter(Boolean)).toHaveLength(1);
    const completed = await todos.get('id-1', todo!.todoId);
    expect(completed).toEqual(results.find(Boolean));
    expect(completed).toMatchObject({
      status: 'COMPLETE',
      version: 2,
      completedAt: expect.stringMatching(/Z$/),
      completedBy: results[0] ? 'child-sub' : 'parent-sub',
    });
    expect(await todos.findCreateReplay(input)).toEqual({ kind: 'replayed', todo: completed });
    expect(await todos.listActive('id-1', 'id-3')).toEqual([]);
    expect(await todos.listActive('id-1')).toEqual([]);
  });

  it('rejects missing assignees, mismatched actors and late writes after deactivation', async () => {
    const repository = await fixture();
    const { todos } = repository;
    expect(await todos.create({ ...input, assigneeMemberId: 'missing' })).toEqual({
      kind: 'conflict',
    });
    expect(await todos.create({ ...input, callerSub: 'other' })).toEqual({ kind: 'conflict' });
    await todos.create(input);
    const [todo] = await todos.listActive('id-1');
    const target = await repository.getHouseholdMemberTarget('id-1', 'id-3');
    await repository.childRemoval.begin({
      householdId: 'id-1',
      target: target!,
      owner: 'owner',
      parentSubs: ['parent-sub'],
    });
    expect(await todos.create({ ...input, idempotencyKey: 'late' })).toEqual({ kind: 'conflict' });
    expect(await todos.complete({ todo: todo!, ...assignee })).toBeNull();
    expect(
      await todos.complete({
        todo: todo!,
        callerSub: input.callerSub,
        callerMemberId: input.callerMemberId,
      }),
    ).toBeNull();
    expect(await todos.get('id-1', todo!.todoId)).toEqual(todo);
  });
});

function dynamoFixture() {
  const send = vi.fn().mockResolvedValue({});
  const repository = new DynamoHouseholdRepository(
    'table',
    { send } as unknown as DynamoDBClient,
    () => new Date(instant),
    () => 'todo-1',
  );
  return { send, todos: repository.todos };
}
function transaction(send: ReturnType<typeof vi.fn>) {
  const command = send.mock.calls.at(-1)![0] as TransactWriteItemsCommand;
  expect(command).toBeInstanceOf(TransactWriteItemsCommand);
  return command.input.TransactItems!;
}

describe('Todo DynamoDB adapter', () => {
  it('rechecks unchanged transaction guards on transient contention, never on an unknown outcome', async () => {
    const { send, todos } = dynamoFixture();
    send.mockRejectedValueOnce(
      new TransactionCanceledException({
        $metadata: {},
        message: 'concurrent write',
        CancellationReasons: [{ Code: 'None' }, { Code: 'TransactionConflict' }],
      }),
    );
    expect((await todos.create(input)).kind).toBe('created');
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1]![0].input).toEqual(send.mock.calls[0]![0].input);
    send.mockClear().mockRejectedValueOnce(new Error('unknown outcome'));
    await expect(todos.create(input)).rejects.toThrow('unknown outcome');
    expect(send).toHaveBeenCalledTimes(1);
    const mixed = new TransactionCanceledException({
      $metadata: {},
      message: 'mixed cancellation',
      CancellationReasons: [{ Code: 'TransactionConflict' }, { Code: 'ValidationError' }],
    });
    send.mockClear().mockRejectedValueOnce(mixed);
    await expect(todos.create(input)).rejects.toBe(mixed);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('bounds contention retries and reads the winning receipt and canonical record', async () => {
    const { send, todos } = dynamoFixture();
    const first = await todos.create(input);
    const puts = transaction(send).flatMap((w) => w.Put?.Item ?? []);
    const receipt = puts.find((row) => row.sk?.S?.startsWith('IDEMPOTENCY#'));
    const todo = puts.find((row) => row.sk?.S === 'TODO#todo-1');
    const contention = new TransactionCanceledException({
      $metadata: {},
      message: 'contention',
      CancellationReasons: [{ Code: 'TransactionConflict' }],
    });
    send
      .mockClear()
      .mockRejectedValueOnce(contention)
      .mockRejectedValueOnce(contention)
      .mockRejectedValueOnce(contention)
      .mockResolvedValueOnce({ Item: receipt })
      .mockResolvedValueOnce({ Item: todo });
    expect(await todos.create(input)).toEqual({ ...first, kind: 'replayed' });
    expect(send.mock.calls.map(([command]) => command.constructor)).toEqual([
      TransactWriteItemsCommand,
      TransactWriteItemsCommand,
      TransactWriteItemsCommand,
      GetItemCommand,
      GetItemCommand,
    ]);
  });
  async function purgeFixture() {
    const { send, todos } = dynamoFixture();
    await todos.create(input);
    const puts = transaction(send).flatMap((w) => w.Put?.Item ?? []);
    const assignment = puts.find((row) => row.sk?.S?.startsWith('TODO_ASSIGNMENT#'));
    const todo = puts.find((row) => row.sk?.S === 'TODO#todo-1');
    send
      .mockClear()
      .mockResolvedValueOnce({ Items: [assignment] })
      .mockResolvedValueOnce({ Item: todo });
    const store = new DynamoConditionalRecordStore('table', { send } as unknown as DynamoDBClient);
    const step = childRemovalSteps.find((s) => s.kind === 'todos')!;
    const remove = () =>
      step.remove(store, {
        householdId: 'id-1',
        owner: 'owner',
        parentSubs: [input.callerSub],
        target: {
          memberId: 'id-3',
          sub: 'child-sub',
          username: 'child',
          role: 'child',
          activationState: 'ACTIVE',
        },
      });
    return { send, remove, puts, todo };
  }

  function canceled(code: string) {
    return new TransactionCanceledException({
      $metadata: {},
      message: 'condition',
      CancellationReasons: [{ Code: code }],
    });
  }
  it('conditions cascade deletion of every stored key on the inactive child and current removal owner', async () => {
    const { send, remove, puts } = await purgeFixture();
    await remove();
    const [query, read] = send.mock.calls.map(([call]) => call);
    expect(query).toBeInstanceOf(QueryCommand);
    expect(query.input.ExpressionAttributeValues[':prefix']).toEqual({
      S: 'TODO_ASSIGNMENT#id-3#',
    });
    expect(read).toBeInstanceOf(GetItemCommand);
    expect(read.input.ConsistentRead).toBe(true);
    const writes = transaction(send);
    const guard = writes.find((row) => row.ConditionCheck)!.ConditionCheck!;
    expect(guard.Key!.pk).toEqual({ S: 'USER#child-sub' });
    expect(Object.values(guard.ExpressionAttributeValues!)).toEqual(
      expect.arrayContaining([{ S: 'INACTIVE' }, { S: 'owner' }, { S: 'id-3' }, { S: 'id-1' }]),
    );
    expect(writes.flatMap((w) => w.Delete?.Key?.sk?.S ?? []).sort()).toEqual(
      puts.map((row) => row.sk?.S).sort(),
    );
  });
  it('retries explicit purge contention using unchanged ownership and deletion conditions', async () => {
    const { send, remove } = await purgeFixture();
    send.mockRejectedValueOnce(canceled('TransactionConflict'));
    await remove();
    expect(send).toHaveBeenCalledTimes(4);
    expect(send.mock.calls[2]![0].input).toEqual(send.mock.calls[3]![0].input);
  });
  it('bounds repeated purge contention and fails closed without a winning transition', async () => {
    const { send, remove, todo } = await purgeFixture();
    const contention = canceled('TransactionConflict');
    send
      .mockRejectedValueOnce(contention)
      .mockRejectedValueOnce(contention)
      .mockRejectedValueOnce(contention)
      .mockResolvedValueOnce({ Item: todo });
    await expect(remove()).rejects.toThrow();
    expect(
      send.mock.calls.filter(([cmd]) => cmd instanceof TransactWriteItemsCommand),
    ).toHaveLength(3);
  });
  it('does not retry an unknown purge outcome', async () => {
    const { send, remove } = await purgeFixture();
    const error = new Error('unknown outcome');
    send.mockRejectedValueOnce(error);
    await expect(remove()).rejects.toBe(error);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('rebuilds a purge for the same assignment after a confirmed completion won the race', async () => {
    const { send, remove, todo } = await purgeFixture();
    const completed = {
      ...todo,
      version: { N: '2' },
      status: { S: 'COMPLETE' },
      completedAt: { S: instant },
      completedBy: { S: assignee.callerSub },
    };
    send
      .mockRejectedValueOnce(canceled('ConditionalCheckFailed'))
      .mockResolvedValueOnce({ Item: completed });
    await remove();
    expect(send).toHaveBeenCalledTimes(5);
    expect(send.mock.calls[3]![0]).toBeInstanceOf(GetItemCommand);
    expect(send.mock.calls[3]![0].input.ConsistentRead).toBe(true);
    const first = send.mock.calls[2]![0].input.TransactItems;
    const retry = transaction(send);
    expect(retry[0]!.ConditionCheck).toEqual(first[0].ConditionCheck);
    expect(retry).toHaveLength(4);
    const deletion = retry.find((item) => item.Delete?.Key?.sk?.S === 'TODO#todo-1')!.Delete!;
    expect(Object.values(deletion.ExpressionAttributeValues!)).toEqual(
      expect.arrayContaining([{ S: 'id-3' }, { N: '2' }, { S: 'COMPLETE' }]),
    );
    expect(retry.some((item) => item.Delete?.Key?.sk?.S?.startsWith('ACTIVE#'))).toBe(false);
  });
  it.each(['unchanged', 'missing', 'reassigned'] as const)(
    'rejects %s work after a failed conditional purge',
    async (state) => {
      const { send, remove, todo } = await purgeFixture();
      const reassigned = {
        ...todo,
        version: { N: '2' },
        status: { S: 'COMPLETE' },
        completedAt: { S: instant },
        completedBy: { S: input.callerSub },
        assigneeMemberId: { S: 'id-2' },
      };
      const current = { unchanged: todo, missing: undefined, reassigned }[state];
      send
        .mockRejectedValueOnce(canceled('ConditionalCheckFailed'))
        .mockResolvedValueOnce({ Item: current });
      await expect(remove()).rejects.toThrow();
      expect(
        send.mock.calls.filter(([cmd]) => cmd instanceof TransactWriteItemsCommand),
      ).toHaveLength(1);
    },
  );
  it('commits a unique receipt, canonical item and both projections under active membership checks', async () => {
    const { send, todos } = dynamoFixture();
    await todos.create(input);
    const writes = transaction(send);
    expect(writes).toHaveLength(6);
    const conditions = writes.flatMap((w) => w.ConditionCheck ?? []);
    expect(conditions.map((c) => c.Key!.sk!.S).sort()).toEqual(['MEMBER#id-2', 'MEMBER#id-3']);
    for (const condition of conditions) {
      expect(Object.values(condition.ExpressionAttributeNames!)).toContain('activationState');
      expect(Object.values(condition.ExpressionAttributeValues!)).toContainEqual({ S: 'ACTIVE' });
    }
    const puts = writes.flatMap((w) => w.Put ?? []);
    for (const put of puts) {
      expect(put.ConditionExpression).toContain('attribute_not_exists');
      expect(put.Item!.pk).toEqual({ S: 'HOUSEHOLD#id-1' });
    }
    expect(puts.map((put) => put.Item!.sk!.S)).toEqual(
      expect.arrayContaining([
        'TODO#todo-1',
        `ACTIVE#TODO#id-3#${instant}#todo-1`,
        'TODO_ASSIGNMENT#id-3#todo-1',
        expect.stringMatching(/^IDEMPOTENCY#TODO#[a-f0-9]{64}$/),
      ]),
    );
    expect(JSON.stringify(writes)).not.toContain(input.idempotencyKey);
    const self = { ...input, assigneeMemberId: input.callerMemberId, dueDate: undefined };
    await todos.create(self);
    const selfWrites = transaction(send);
    expect(selfWrites.filter((w) => w.ConditionCheck)).toHaveLength(1);
    expect(JSON.stringify(selfWrites)).not.toContain('dueDate');
  });

  it('uses strong paginated scoped queries and rejects inconsistent projected ownership', async () => {
    const { send, todos } = dynamoFixture();
    await todos.create(input);
    const item = transaction(send).find((w) => w.Put?.Item?.sk?.S?.startsWith('ACTIVE#'))!.Put!
      .Item!;
    const cursor = { pk: item.pk, sk: item.sk };
    const later = {
      ...item,
      todoId: { S: 'todo-2' },
      sk: { S: `ACTIVE#TODO#id-3#${instant}#todo-2` },
    };
    const after = 'ACTIVE#TODO#id-3#2026-01-01T00:00:00.000Z#earlier';
    send
      .mockClear()
      .mockResolvedValueOnce({ Items: [item], LastEvaluatedKey: cursor })
      .mockResolvedValueOnce({ Items: [later], LastEvaluatedKey: { pk: later.pk, sk: later.sk } });
    const active = await todos.listActive('id-1', 'id-3', { after, limit: 2 });
    expect(active.map((t) => t.todoId)).toEqual(['todo-1', 'todo-2']);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].input.ExclusiveStartKey).toEqual({
      pk: { S: 'HOUSEHOLD#id-1' },
      sk: { S: after },
    });
    expect(send.mock.calls.map(([command]) => command.input.Limit)).toEqual([2, 1]);
    for (const [query] of send.mock.calls) {
      expect(query).toBeInstanceOf(QueryCommand);
      expect(query.input).toMatchObject({
        ConsistentRead: true,
        ExpressionAttributeValues: {
          ':pk': { S: 'HOUSEHOLD#id-1' },
          ':prefix': { S: 'ACTIVE#TODO#id-3#' },
        },
      });
    }
    expect(send.mock.calls[1]![0].input.ExclusiveStartKey).toEqual(cursor);
    send.mockResolvedValueOnce({ Items: [{ ...item, assigneeMemberId: { S: 'id-9' } }] });
    await expect(todos.listActive('id-1', 'id-3')).rejects.toThrow();
    send.mockResolvedValueOnce({ Item: { ...item, householdId: { S: 'id-999' } } });
    await expect(todos.get('id-1', 'todo-1')).rejects.toThrow();
  });

  it('conditions the versioned state transition and active projection removal in one transaction', async () => {
    const { send, todos } = dynamoFixture();
    const created = await todos.create(input);
    if (created.kind !== 'created') throw new Error('fixture');
    const todo: ActiveTodoRecord = created.todo;
    const completed = await todos.complete({ todo, ...assignee });
    expect(completed).toMatchObject({ completedAt: instant, completedBy: 'child-sub', version: 2 });
    const writes = transaction(send);
    expect(writes).toHaveLength(3);
    const update = writes.find((w) => w.Update)!.Update!;
    expect(update.Key!.sk).toEqual({ S: 'TODO#todo-1' });
    expect(Object.values(update.ExpressionAttributeNames!)).toEqual(
      expect.arrayContaining([
        'status',
        'version',
        'assigneeMemberId',
        'completedAt',
        'completedBy',
      ]),
    );
    expect(Object.values(update.ExpressionAttributeValues!)).toEqual(
      expect.arrayContaining([{ S: 'ACTIVE' }, { N: '1' }, { S: 'COMPLETE' }, { N: '2' }]),
    );
    expect(writes.find((w) => w.Delete)!.Delete!.Key!.sk!.S).toBe(
      `ACTIVE#TODO#id-3#${instant}#todo-1`,
    );
    send.mockRejectedValueOnce(
      new TransactionCanceledException({
        $metadata: {},
        message: 'conditional',
        CancellationReasons: [{ Code: 'ConditionalCheckFailed' }],
      }),
    );
    expect(await todos.complete({ todo, ...assignee })).toBeNull();
  });
});
