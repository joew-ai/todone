import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  TodoApi,
  TodoStatus,
  isTodoIdentifier,
  isValidDueDate,
  isValidTodoTitle,
  type CreateTodoInput,
} from '../../shared/todoContract';
import type { ChildRemovalContext } from '../households/childRemoval';
import { MembershipActivationState } from '../households/constants';
import {
  householdKey,
  householdMemberKey,
  membershipLookupKey,
  type HouseholdStorageKey,
} from '../households/keys';
import {
  digestInput,
  PendingParentFailure,
  type ConditionalRecordStore,
  type ConditionalRecordWrite,
  type HouseholdRecordValue,
  type QueryPage,
} from '../households/pendingParents';

interface TodoFields extends CreateTodoInput {
  householdId: string;
  todoId: string;
  version: number;
  createdAt: string;
  createdBy: string;
}
export interface ActiveTodoRecord extends TodoFields {
  status: typeof TodoStatus.active;
}
export interface CompletedTodoRecord extends TodoFields {
  status: typeof TodoStatus.complete;
  completedAt: string;
  completedBy: string;
}
export type TodoRecord = ActiveTodoRecord | CompletedTodoRecord;
interface Actor {
  callerSub: string;
  callerMemberId: string;
}
export interface TodoCreateRequest extends CreateTodoInput, Actor {
  householdId: string;
  idempotencyKey: string;
}
type CreateReplay = { kind: 'replayed'; todo: TodoRecord } | { kind: 'idempotency-conflict' };
type CreateResult =
  CreateReplay | { kind: 'created'; todo: ActiveTodoRecord } | { kind: 'conflict' };

const INVALID_RECORD = 'TODO_RECORD_INCONSISTENT';
function requireInvariant(condition: unknown): asserts condition {
  if (!condition) throw new Error(INVALID_RECORD);
}

function recordKey(householdId: string, sk: string): HouseholdStorageKey {
  return { pk: householdKey(householdId).pk, sk };
}
function todoKey(householdId: string, todoId: string) {
  requireInvariant(isTodoIdentifier(todoId));
  return recordKey(householdId, `TODO#${todoId}`);
}
export function activePrefix(memberId?: string) {
  const prefix = 'ACTIVE#TODO#';
  if (memberId === undefined) return prefix;
  requireInvariant(isTodoIdentifier(memberId));
  return `${prefix}${memberId}#`;
}
export function activeKey(todo: TodoFields) {
  return recordKey(
    todo.householdId,
    `${activePrefix(todo.assigneeMemberId)}${todo.createdAt}#${todo.todoId}`,
  );
}
function assignmentPrefix(memberId: string) {
  requireInvariant(isTodoIdentifier(memberId));
  return `TODO_ASSIGNMENT#${memberId}#`;
}
function assignmentKey(todo: TodoFields) {
  return recordKey(todo.householdId, `${assignmentPrefix(todo.assigneeMemberId)}${todo.todoId}`);
}
function receiptKey(householdId: string, receiptId: string) {
  requireInvariant(/^[a-f0-9]{64}$/.test(receiptId));
  return recordKey(householdId, `IDEMPOTENCY#TODO#${receiptId}`);
}
function createReceipt(input: TodoCreateRequest) {
  const receiptId = digestInput(input.callerSub, TodoApi.create, input.idempotencyKey);
  const digest = digestInput(
    input.householdId,
    input.callerMemberId,
    input.assigneeMemberId,
    input.title.trim(),
    input.dueDate ?? '',
  );
  return { receiptId, digest, key: receiptKey(input.householdId, receiptId) };
}

function validInstant(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString() === value
  );
}
function readTodo(householdId: string, row: HouseholdRecordValue): TodoRecord {
  const {
    todoId,
    assigneeMemberId,
    title,
    dueDate,
    version,
    createdBy,
    createdAt,
    status,
    completedBy,
    completedAt,
  } = row;
  requireInvariant(
    row.householdId === householdId &&
      row.pk === householdKey(householdId).pk &&
      isTodoIdentifier(todoId) &&
      isTodoIdentifier(assigneeMemberId) &&
      isValidTodoTitle(title) &&
      title.trim() === title &&
      (dueDate === undefined || isValidDueDate(dueDate)) &&
      typeof version === 'number' &&
      Number.isSafeInteger(version) &&
      version > 0 &&
      typeof createdBy === 'string' &&
      createdBy &&
      validInstant(createdAt),
  );
  const fields = {
    householdId,
    todoId,
    assigneeMemberId,
    title,
    version,
    createdBy,
    createdAt,
    ...(dueDate === undefined ? {} : { dueDate }),
  };
  if (status === TodoStatus.active) {
    requireInvariant(completedAt === undefined && completedBy === undefined);
    return { ...fields, status };
  }
  requireInvariant(
    status === TodoStatus.complete &&
      typeof completedBy === 'string' &&
      completedBy &&
      validInstant(completedAt),
  );
  return { ...fields, status, completedAt, completedBy };
}

// DynamoDB disallows two operations on the same item. The caller may also be the assignee.
function activeMemberGuards(
  householdId: string,
  assigneeMemberId: string,
  actor: Actor,
): ConditionalRecordWrite[] {
  const guards: ConditionalRecordWrite[] = [
    {
      key: householdMemberKey(householdId, actor.callerMemberId),
      expected: {
        activationState: MembershipActivationState.active,
        memberId: actor.callerMemberId,
        sub: actor.callerSub,
      },
    },
  ];
  if (assigneeMemberId !== actor.callerMemberId) {
    guards.push({
      key: householdMemberKey(householdId, assigneeMemberId),
      expected: { activationState: MembershipActivationState.active, memberId: assigneeMemberId },
    });
  }
  return guards;
}
function deleteActive(todo: ActiveTodoRecord): ConditionalRecordWrite {
  return {
    key: activeKey(todo),
    expected: { todoId: todo.todoId, version: todo.version },
    delete: true,
  };
}

/** DynamoDB may cancel a competing transaction before its winner is readable.
 * Retry only explicit contention with the same conditions, then use the normal conflict readback. */
async function writeTodo(
  store: ConditionalRecordStore,
  writes: ConditionalRecordWrite[],
): Promise<boolean> {
  for (const waitMs of [0, 25, 75]) {
    if (waitMs) await delay(waitMs);
    try {
      return await store.transact(writes);
    } catch (error) {
      if (!(error instanceof TransactionCanceledException)) throw error;
      const reasons = error.CancellationReasons;
      if (
        !reasons?.some(({ Code }) => Code === 'TransactionConflict') ||
        reasons.some(({ Code }) => Code !== 'TransactionConflict' && Code !== 'None')
      )
        throw error;
    }
  }
  return false;
}

export class TodoRepository {
  constructor(
    private readonly store: ConditionalRecordStore,
    private readonly id: () => string = randomUUID,
    private readonly now = () => new Date(),
  ) {}

  async get(householdId: string, todoId: string): Promise<TodoRecord | null> {
    const key = todoKey(householdId, todoId);
    const row = await this.store.read(key);
    if (!row) return null;
    requireInvariant(row.sk === key.sk && row.todoId === todoId);
    return readTodo(householdId, row);
  }

  async listActive(
    householdId: string,
    assigneeMemberId?: string,
    page?: QueryPage,
  ): Promise<ActiveTodoRecord[]> {
    requireInvariant(this.store.query);
    const prefix = activePrefix(assigneeMemberId);
    if (page)
      requireInvariant(
        Number.isSafeInteger(page.limit) &&
          page.limit > 0 &&
          (page.after === undefined || page.after.startsWith(prefix)),
      );
    const rows = await this.store.query(householdKey(householdId).pk, prefix, page);
    return rows.map((row) => {
      const todo = readTodo(householdId, row);
      requireInvariant(
        todo.status === TodoStatus.active &&
          row.sk === activeKey(todo).sk &&
          (assigneeMemberId === undefined || todo.assigneeMemberId === assigneeMemberId),
      );
      return todo;
    });
  }

  async findCreateReplay(input: TodoCreateRequest): Promise<CreateReplay | null> {
    const { key, digest } = createReceipt(input);
    const receipt = await this.store.read(key);
    if (!receipt) return null;
    requireInvariant(
      receipt.pk === key.pk && receipt.sk === key.sk && isTodoIdentifier(receipt.todoId),
    );
    if (receipt.digest !== digest) return { kind: 'idempotency-conflict' };
    const todo = await this.get(input.householdId, receipt.todoId);
    requireInvariant(
      todo &&
        todo.createdBy === input.callerSub &&
        todo.assigneeMemberId === input.assigneeMemberId &&
        todo.title === input.title.trim() &&
        todo.dueDate === input.dueDate,
    );
    return { kind: 'replayed', todo };
  }

  async create(input: TodoCreateRequest): Promise<CreateResult> {
    const { householdId, assigneeMemberId, dueDate } = input;
    requireInvariant(
      isTodoIdentifier(assigneeMemberId) &&
        isValidTodoTitle(input.title) &&
        (dueDate === undefined || isValidDueDate(dueDate)),
    );
    const { receiptId, key, digest } = createReceipt(input);
    const todo: ActiveTodoRecord = {
      householdId,
      assigneeMemberId,
      todoId: this.id(),
      title: input.title.trim(),
      ...(dueDate === undefined ? {} : { dueDate }),
      status: TodoStatus.active,
      version: 1,
      createdBy: input.callerSub,
      createdAt: this.now().toISOString(),
    };
    const { todoId } = todo;
    const absent = { pk: undefined };
    const created = await writeTodo(this.store, [
      ...activeMemberGuards(householdId, assigneeMemberId, input),
      { key: todoKey(householdId, todoId), expected: absent, put: { ...todo } },
      { key: activeKey(todo), expected: absent, put: { ...todo } },
      { key: assignmentKey(todo), expected: absent, put: { todoId, receiptId } },
      { key, expected: absent, put: { todoId, digest } },
    ]);
    if (created) return { kind: 'created', todo };
    return (await this.findCreateReplay(input)) ?? { kind: 'conflict' };
  }

  async complete(input: Actor & { todo: ActiveTodoRecord }): Promise<CompletedTodoRecord | null> {
    const { todo } = input;
    const { householdId, todoId, assigneeMemberId, version } = todo;
    const transition = {
      status: TodoStatus.complete,
      version: version + 1,
      completedBy: input.callerSub,
      completedAt: this.now().toISOString(),
    };
    const completed = await writeTodo(this.store, [
      ...activeMemberGuards(householdId, assigneeMemberId, input),
      {
        key: todoKey(householdId, todoId),
        expected: { status: TodoStatus.active, version, assigneeMemberId },
        set: transition,
      },
      deleteActive(todo),
    ]);
    if (!completed) return null;
    return { ...todo, ...transition };
  }
}

function removalWrites(
  context: ChildRemovalContext,
  todo: TodoRecord,
  receiptId: string,
): ConditionalRecordWrite[] {
  const { householdId, target, owner } = context;
  const { memberId, sub } = target;
  const { todoId, status, version } = todo;
  const writes: ConditionalRecordWrite[] = [
    {
      key: membershipLookupKey(sub),
      expected: {
        householdId,
        memberId,
        activationState: MembershipActivationState.inactive,
        removalOwner: owner,
      },
    },
    {
      key: todoKey(householdId, todoId),
      expected: { assigneeMemberId: memberId, version, status },
      delete: true,
    },
    { key: assignmentKey(todo), expected: { todoId, receiptId }, delete: true },
    { key: receiptKey(householdId, receiptId), expected: { todoId }, delete: true },
  ];
  if (todo.status === TodoStatus.active) writes.push(deleteActive(todo));
  return writes;
}

/** Removal freezes assignments first. Each atomic deletion also drops its own purge index entry. */
export async function removeAssignedTodos(
  store: ConditionalRecordStore,
  context: ChildRemovalContext,
): Promise<void> {
  const { householdId, target } = context;
  const { memberId } = target;
  requireInvariant(store.query);
  const pk = householdKey(householdId).pk;
  const assignments = await store.query(pk, assignmentPrefix(memberId));
  const todos = new TodoRepository(store);
  for (const row of assignments) {
    const { todoId, receiptId } = row;
    requireInvariant(row.pk === pk && isTodoIdentifier(todoId) && typeof receiptId === 'string');
    const todo = await todos.get(householdId, todoId);
    requireInvariant(
      todo && todo.assigneeMemberId === memberId && row.sk === assignmentKey(todo).sk,
    );
    if (await writeTodo(store, removalWrites(context, todo, receiptId))) continue;

    // A winning completion has already deleted the active projection. Rebuild once
    // only for that transition, with the original owner, assignment and receipt guards.
    if (todo.status !== TodoStatus.active) throw new PendingParentFailure('conflict');
    const current = await todos.get(householdId, todoId);
    if (
      current?.status !== TodoStatus.complete ||
      current.version !== todo.version + 1 ||
      current.assigneeMemberId !== memberId ||
      current.createdAt !== todo.createdAt ||
      current.createdBy !== todo.createdBy ||
      current.title !== todo.title ||
      current.dueDate !== todo.dueDate
    )
      throw new PendingParentFailure('conflict');
    if (!(await writeTodo(store, removalWrites(context, current, receiptId))))
      throw new PendingParentFailure('conflict');
  }
}
