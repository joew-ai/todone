import { messages } from '../i18n/messages';
import { serializeCapabilities } from '../../shared/authorizationCapabilities';
import {
  TodoApi,
  TodoStatus,
  isTodoIdentifier,
  isValidDueDate,
  isValidTodoTitle,
  type ActiveTodo,
  type HistoricalTodo,
  type TodoIdentity,
  type TodoMutation,
  type CompletedTodo,
  type CreateTodoInput,
  type TodoAssignees,
  type TodoList,
  type TodoMember,
  type TodoPage,
  type TodoHistoryPage,
} from '../../shared/todoContract';
import {
  APPLICATION_JSON,
  fetchAuthenticatedJson,
  HttpHeader,
  HttpMethod,
  type CredentialSource,
} from './apiClient';

type Failure = {
  kind: 'error';
  message: string;
  recoverable: boolean;
  denied: boolean;
  conflict: boolean;
  current?: ActiveTodo | HistoricalTodo;
  fieldErrors?: Array<{ field: string; code: string; message: string }>;
};
export type TodoResult<T> = { kind: 'success'; data: T } | Failure;
type ApiFailure = {
  current?: ActiveTodo | HistoricalTodo;
  error?: { fieldErrors?: Failure['fieldErrors'] };
};

function failure(status?: number, body?: ApiFailure | null): Failure {
  const denied = status === 401 || status === 403 || status === 404;
  return {
    kind: 'error',
    message: denied ? messages.todoApi.unavailable : messages.todoApi.failure,
    recoverable: !denied,
    denied,
    conflict: status === 409,
    ...(status === 409 && body?.current && validRow(body.current) ? { current: body.current } : {}),
    fieldErrors: body?.error?.fieldErrors,
  };
}

function normalizeMembers(members: TodoMember[]): TodoMember[] {
  return members.map((member) => ({
    ...member,
    allowedActions: serializeCapabilities(member.allowedActions ?? []),
  }));
}

export async function listTodoAssignees(
  session: CredentialSource,
  send: typeof fetch = fetch,
): Promise<TodoResult<TodoAssignees>> {
  try {
    const { response, body } = await fetchAuthenticatedJson<TodoAssignees & ApiFailure>(
      TodoApi.list,
      session,
      { method: HttpMethod.get, headers: { [TodoApi.viewHeader]: TodoApi.assigneesView } },
      send,
    );
    if (!response.ok || !Array.isArray(body?.members)) return failure(response.status, body);
    return { kind: 'success', data: { members: normalizeMembers(body.members) } };
  } catch {
    return failure();
  }
}

function validIdentity(value?: TodoIdentity) {
  return (
    isTodoIdentifier(value?.memberId) &&
    typeof value?.displayName === 'string' &&
    !!value.displayName.trim()
  );
}
function validEvent(actor?: TodoIdentity, at?: string) {
  return validIdentity(actor) && typeof at === 'string' && Number.isFinite(Date.parse(at));
}
function validRow(todo: ActiveTodo | HistoricalTodo) {
  if (
    !isTodoIdentifier(todo.todoId) ||
    !isTodoIdentifier(todo.assigneeMemberId) ||
    !isValidTodoTitle(todo.title) ||
    (todo.dueDate !== undefined && !isValidDueDate(todo.dueDate)) ||
    !Number.isSafeInteger(todo.version) ||
    todo.version < 1
  )
    return false;
  if (todo.status === TodoStatus.active) return true;
  if (!validIdentity(todo.assignee) || todo.assignee.memberId !== todo.assigneeMemberId)
    return false;
  if (todo.status === TodoStatus.archived) {
    if (!validEvent(todo.archivedBy, todo.archivedAt)) return false;
    if (todo.preArchiveStatus === TodoStatus.active) return !todo.completedAt && !todo.completedBy;
    if (todo.preArchiveStatus !== TodoStatus.complete) return false;
  } else if (todo.status !== TodoStatus.complete) return false;
  return validEvent(todo.completedBy, todo.completedAt);
}

async function readPages<T extends ActiveTodo | HistoricalTodo>(
  session: CredentialSource,
  send: typeof fetch,
  url: string,
  accepts: (row: ActiveTodo | HistoricalTodo) => row is T,
): Promise<TodoResult<{ todos: T[]; members: TodoMember[] }>> {
  const rows = new Map<string, T>();
  const seen = new Set<string>();
  let members: TodoMember[] | undefined;
  let cursor: string | undefined;
  try {
    do {
      const { response, body } = await fetchAuthenticatedJson<
        (TodoPage | TodoHistoryPage) & ApiFailure
      >(
        url,
        session,
        { method: HttpMethod.get, headers: cursor ? { [TodoApi.cursorHeader]: cursor } : {} },
        send,
      );
      if (!response.ok || !Array.isArray(body?.todos)) return failure(response.status, body);
      if (url === TodoApi.list && members === undefined) {
        if (!('members' in body) || !Array.isArray(body.members)) return failure();
        members = normalizeMembers(body.members);
      }
      for (const todo of body.todos) {
        if (!accepts(todo) || !validRow(todo)) return failure();
        // A restore or reassignment can move a row beyond an earlier page boundary.
        const earlier = rows.get(todo.todoId);
        if (earlier && earlier.version >= todo.version) continue;
        rows.delete(todo.todoId);
        rows.set(todo.todoId, {
          ...todo,
          allowedActions: serializeCapabilities(todo.allowedActions ?? []),
        });
      }
      cursor = body.nextCursor;
      if (cursor === undefined)
        return { kind: 'success', data: { todos: [...rows.values()], members: members ?? [] } };
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) return failure();
      seen.add(cursor);
    } while (cursor);
  } catch {
    return failure();
  }
  return failure();
}
export function listTodos(
  session: CredentialSource,
  send: typeof fetch = fetch,
): Promise<TodoResult<TodoList>> {
  return readPages(
    session,
    send,
    TodoApi.list,
    (row): row is ActiveTodo => row.status === TodoStatus.active,
  );
}
export async function listTodoHistory(
  session: CredentialSource,
  send: typeof fetch = fetch,
): Promise<TodoResult<{ todos: HistoricalTodo[] }>> {
  const result = await readPages(
    session,
    send,
    TodoApi.history,
    (row): row is HistoricalTodo =>
      row.status === TodoStatus.complete || row.status === TodoStatus.archived,
  );
  if (result.kind === 'error') return result;
  return { kind: 'success', data: { todos: result.data.todos } };
}
export async function mutateTodo(
  session: CredentialSource,
  todo: ActiveTodo | HistoricalTodo,
  action: TodoMutation,
  input?: CreateTodoInput,
  send: typeof fetch = fetch,
): Promise<TodoResult<void>> {
  const { todoId, version } = todo;
  let method: string = HttpMethod.post;
  let payload: object = { version };
  if (action === 'delete') {
    method = HttpMethod.delete;
    payload = { version, confirmation: true };
  } else if (action === 'edit') {
    if (!input) return failure();
    method = HttpMethod.put;
    payload = {
      version,
      title: input.title.trim(),
      assigneeMemberId: input.assigneeMemberId,
      dueDate: input.dueDate,
    };
  }
  try {
    const { response, body } = await fetchAuthenticatedJson<
      ApiFailure & { todo?: ActiveTodo | HistoricalTodo }
    >(
      TodoApi[action](todoId),
      session,
      {
        method,
        headers: { [HttpHeader.contentType]: APPLICATION_JSON },
        body: JSON.stringify(payload),
      },
      send,
    );
    if (!response.ok) return failure(response.status, body);
    if (action === 'delete') {
      if (response.status !== 204) return failure();
    } else if (
      body?.todo?.todoId !== todoId ||
      body.todo.version !== version + 1 ||
      !validRow(body.todo)
    )
      return failure();
    return { kind: 'success', data: undefined };
  } catch {
    return failure();
  }
}

export async function createTodo(
  session: CredentialSource,
  input: CreateTodoInput,
  idempotencyKey: string,
  send: typeof fetch = fetch,
): Promise<TodoResult<{ todoId: string }>> {
  try {
    const { title, assigneeMemberId, dueDate } = input;
    const { response, body } = await fetchAuthenticatedJson<
      ApiFailure & { todo?: ActiveTodo | CompletedTodo }
    >(
      TodoApi.create,
      session,
      {
        method: HttpMethod.post,
        headers: {
          [HttpHeader.contentType]: APPLICATION_JSON,
          [HttpHeader.idempotencyKey]: idempotencyKey,
        },
        body: JSON.stringify({ title: title.trim(), assigneeMemberId, dueDate }),
      },
      send,
    );
    if (!response.ok || !isTodoIdentifier(body?.todo?.todoId))
      return failure(response.status, body);
    return { kind: 'success', data: { todoId: body.todo.todoId } };
  } catch {
    return failure();
  }
}

export async function completeTodo(
  session: CredentialSource,
  todoId: string,
  version: number,
  send: typeof fetch = fetch,
): Promise<TodoResult<{ todoId: string; alreadyCompleted: boolean }>> {
  try {
    const { response, body } = await fetchAuthenticatedJson<
      ApiFailure & { todo?: CompletedTodo; alreadyCompleted?: boolean }
    >(
      TodoApi.complete(todoId),
      session,
      {
        method: HttpMethod.post,
        headers: { [HttpHeader.contentType]: APPLICATION_JSON },
        body: JSON.stringify({ version }),
      },
      send,
    );
    if (
      !response.ok ||
      body?.todo?.todoId !== todoId ||
      body.todo.status !== TodoStatus.complete ||
      typeof body.alreadyCompleted !== 'boolean'
    )
      return failure(response.status, body);
    return { kind: 'success', data: { todoId, alreadyCompleted: body.alreadyCompleted } };
  } catch {
    return failure();
  }
}
