import { messages } from '../i18n/messages';
import { serializeCapabilities } from '../../shared/authorizationCapabilities';
import {
  TodoApi,
  TodoStatus,
  isTodoIdentifier,
  isValidDueDate,
  isValidTodoTitle,
  type ActiveTodo,
  type CompletedTodo,
  type CreateTodoInput,
  type TodoAssignees,
  type TodoList,
  type TodoMember,
  type TodoPage,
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
  fieldErrors?: Array<{ field: string; code: string; message: string }>;
};
export type TodoResult<T> = { kind: 'success'; data: T } | Failure;
type ApiFailure = { error?: { fieldErrors?: Failure['fieldErrors'] } };

function failure(status?: number, body?: ApiFailure | null): Failure {
  const denied = status === 401 || status === 403 || status === 404;
  return {
    kind: 'error',
    message: denied ? messages.todoApi.unavailable : messages.todoApi.failure,
    recoverable: !denied,
    denied,
    conflict: status === 409,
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

export async function listTodos(
  session: CredentialSource,
  send: typeof fetch = fetch,
): Promise<TodoResult<TodoList>> {
  const todos: ActiveTodo[] = [];
  const seen = new Set<string>();
  let members: TodoMember[] | undefined;
  let cursor: string | undefined;
  try {
    do {
      const { response, body } = await fetchAuthenticatedJson<TodoPage & ApiFailure>(
        TodoApi.list,
        session,
        {
          method: HttpMethod.get,
          headers: cursor ? { [TodoApi.cursorHeader]: cursor } : {},
        },
        send,
      );
      if (!response.ok || !Array.isArray(body?.todos)) return failure(response.status, body);
      if (members === undefined) {
        if (!Array.isArray(body.members)) return failure();
        members = normalizeMembers(body.members);
      }
      for (const todo of body.todos) {
        if (
          todo.status !== TodoStatus.active ||
          !isTodoIdentifier(todo.todoId) ||
          !isTodoIdentifier(todo.assigneeMemberId) ||
          !isValidTodoTitle(todo.title) ||
          (todo.dueDate !== undefined && !isValidDueDate(todo.dueDate)) ||
          todo.version < 1 ||
          !Number.isSafeInteger(todo.version)
        )
          return failure();
        todos.push({ ...todo, allowedActions: serializeCapabilities(todo.allowedActions ?? []) });
      }
      cursor = body.nextCursor;
      if (cursor === undefined) return { kind: 'success', data: { todos, members } };
      if (typeof cursor !== 'string' || !cursor || seen.has(cursor)) return failure();
      seen.add(cursor);
    } while (cursor);
  } catch {
    return failure();
  }
  return failure();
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
