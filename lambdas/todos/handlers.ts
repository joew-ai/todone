import { messages } from '../shared/messages';
import type {
  APIGatewayProxyEventV2 as Event,
  APIGatewayProxyStructuredResultV2 as Response,
} from 'aws-lambda';
import { Capability, type CapabilityKey } from '../../shared/authorizationCapabilities';
import { IDEMPOTENCY_HEADER } from '../../shared/familyAccountContract';
import {
  TodoApi,
  TodoStatus,
  TodoError,
  isTodoIdentifier,
  isValidDueDate,
  isValidTodoTitle,
  type ActiveTodo,
  type CompletedTodo,
  type TodoMember,
  type CreateTodoInput,
} from '../../shared/todoContract';
import {
  allowedActions,
  decide,
  isActivePrincipal,
  resolvePrincipal,
  type ActivePrincipal,
  type PolicyContext,
} from '../authorization/policy';
import {
  capabilityFailureResponse,
  completedReplayAllowed,
  enforceCapability,
} from '../authorization/enforcement';
import { HouseholdErrorCode, MAX_IDEMPOTENCY_KEY_LENGTH } from '../households/constants';
import type {
  HouseholdRepository,
  FamilyDirectoryMember,
  HouseholdMemberTarget,
} from '../households/model';
import { digestInput } from '../households/pendingParents';
import { getHouseholdRepository } from '../households/runtime';
import type { TokenVerifier } from '../session/verifier';
import { authenticateRequest } from '../shared/auth';
import { handleObservedRequest } from '../shared/request';
import {
  errorResponse,
  HttpStatus,
  invalidJsonResponse,
  json,
  unauthorizedResponse,
  validationFailedResponse,
  type ApiFieldError,
} from '../shared/responses';
import {
  activeKey,
  activePrefix,
  type TodoRecord,
  type ActiveTodoRecord,
  type CompletedTodoRecord,
} from './repository';

interface Dependencies {
  repository?: HouseholdRepository;
  verifier?: TokenVerifier;
}
interface Context {
  repository: HouseholdRepository;
  principal: ActivePrincipal;
  requestId: string;
}
function invalid(requestId: string) {
  return errorResponse(
    HttpStatus.badRequest,
    HouseholdErrorCode.invalidRequest,
    messages.todoApi.invalidRequest,
    requestId,
  );
}
function unavailable(requestId: string) {
  return errorResponse(
    HttpStatus.notFound,
    HouseholdErrorCode.targetNotFound,
    messages.todoApi.unavailable,
    requestId,
  );
}
function conflict(requestId: string) {
  return errorResponse(
    HttpStatus.conflict,
    TodoError.conflict,
    messages.todoApi.conflict,
    requestId,
  );
}

/** API Gateway verifies the caller. Only resolved active membership can select a partition. */
function todoHandler(
  route: string,
  permission: CapabilityKey,
  operation: (event: Event, context: Context) => Promise<Response>,
) {
  return (event: Event, deps: Dependencies = {}) =>
    handleObservedRequest(event, route, async (requestId) => {
      try {
        const identity = await authenticateRequest(event, deps.verifier);
        if (!identity) return unauthorizedResponse(requestId);
        const repository = deps.repository ?? getHouseholdRepository();
        const principal = await resolvePrincipal(repository, identity);
        if (!enforceCapability(principal, permission) || !isActivePrincipal(principal))
          return capabilityFailureResponse(principal, requestId);
        if (event.rawQueryString || Object.keys(event.queryStringParameters ?? {}).length)
          return invalid(requestId);
        return await operation(event, { repository, principal, requestId });
      } catch {
        return errorResponse(
          HttpStatus.internalServerError,
          HouseholdErrorCode.internalError,
          messages.todoApi.failure,
          requestId,
        );
      }
    });
}

function header(event: Event, name: string) {
  return Object.entries(event.headers ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
}
function assigneeContext(
  householdId: string,
  member: FamilyDirectoryMember | HouseholdMemberTarget,
): PolicyContext {
  return {
    kind: 'todo-assignee',
    householdId,
    memberId: member.memberId,
    activationState: member.activationState,
  };
}
function todoContext({
  householdId,
  assigneeMemberId,
  status,
  version,
}: TodoRecord): PolicyContext {
  return { kind: 'todo', householdId, assigneeMemberId, status, version };
}
function activeView(principal: ActivePrincipal, record: ActiveTodoRecord): ActiveTodo {
  const { todoId, title, assigneeMemberId, dueDate, status, version } = record;
  return {
    todoId,
    title,
    assigneeMemberId,
    ...(dueDate ? { dueDate } : {}),
    status,
    version,
    allowedActions: allowedActions(principal, todoContext(record)),
  };
}
function completedView({ todoId, version, status }: CompletedTodoRecord): CompletedTodo {
  return { todoId, version, status };
}

async function listMembers(
  { repository, principal }: Context,
  household: boolean,
): Promise<TodoMember[]> {
  const { householdId, memberId } = principal;
  if (!household) {
    const profile = await repository.getProfile(householdId, memberId);
    if (!profile) throw new Error(MISSING_PROFILE);
    return [
      { memberId, displayName: profile.displayName, color: profile.color, allowedActions: [] },
    ];
  }
  const directory = await repository.listFamilyMembers(householdId);
  const eligible = directory.flatMap((member) => {
    const actions = allowedActions(principal, assigneeContext(householdId, member));
    if (!actions.includes(Capability.todoAssign)) return [];
    return [
      {
        memberId: member.memberId,
        displayName: member.displayName ?? member.username,
        username: member.username,
        color: member.color,
        allowedActions: actions,
      },
    ];
  });
  const counts = new Map<string, number>();
  for (const member of eligible) {
    const name = member.displayName.normalize().toLowerCase();
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return eligible.map(({ username, ...member }) => {
    if (counts.get(member.displayName.normalize().toLowerCase())! > 1)
      return { ...member, username };
    return member;
  });
}

const MISSING_PROFILE = 'TODO_PROFILE_MISSING';
const PAGE_SIZE = 50;
export const listHandler = todoHandler(
  TodoApi.list,
  Capability.todoList,
  async (event, context) => {
    const { principal, repository, requestId } = context;
    const household = decide(principal, Capability.todoListHousehold).allowed;
    const scope = household ? undefined : principal.memberId;
    const cursor = header(event, TodoApi.cursorHeader);
    const view = header(event, TodoApi.viewHeader);
    if (view !== undefined) {
      if (view !== TodoApi.assigneesView || cursor !== undefined) return invalid(requestId);
      if (!household) return capabilityFailureResponse(principal, requestId);
      return json(HttpStatus.ok, { members: await listMembers(context, true) });
    }
    // A cursor only selects the starting sort key. Every page rebuilds the authorized key range.
    const cursorFor = (sk: string) => {
      const digest = digestInput(
        TodoApi.list,
        principal.sub,
        principal.householdId,
        scope ?? '',
        sk,
      );
      return Buffer.from(sk).toString('base64url') + '.' + digest;
    };
    let after: string | undefined;
    if (cursor !== undefined) {
      after = Buffer.from(cursor.split('.')[0] ?? '', 'base64url').toString();
      // The digest binds context for accidental reuse. It is not an authorization check.
      if (
        !after.startsWith(activePrefix(scope)) ||
        Buffer.byteLength(after) > 1024 ||
        cursorFor(after) !== cursor
      )
        return invalid(requestId);
    }
    const [members, records] = await Promise.all([
      after === undefined ? listMembers(context, household) : undefined,
      repository.todos.listActive(principal.householdId, scope, { after, limit: PAGE_SIZE + 1 }),
    ]);
    const page = records.slice(0, PAGE_SIZE);
    const memberIds = new Set(members?.map((member) => member.memberId));
    if (members === undefined) {
      if (scope !== undefined) {
        memberIds.add(scope);
      } else {
        // A child may have been deactivated since the first page, before the Todo purge finishes.
        const assignees = new Set(page.map((record) => record.assigneeMemberId));
        await Promise.all(
          [...assignees].map(async (memberId) => {
            const target = await repository.getHouseholdMemberTarget(
              principal.householdId,
              memberId,
            );
            if (
              target &&
              decide(
                principal,
                Capability.todoAssign,
                assigneeContext(principal.householdId, target),
              ).allowed
            )
              memberIds.add(memberId);
          }),
        );
      }
    }
    const todos = page
      .filter((record) => memberIds.has(record.assigneeMemberId))
      .map((record) => activeView(principal, record));
    const nextCursor =
      records.length > PAGE_SIZE ? cursorFor(activeKey(page[PAGE_SIZE - 1]!).sk) : undefined;
    return json(HttpStatus.ok, { members, todos, nextCursor });
  },
);

function readBody(
  event: Event,
  requestId: string,
  fields: string[],
): { body: Record<string, unknown> } | { error: Response } {
  let value: unknown;
  try {
    value = JSON.parse(event.body ?? '');
  } catch {
    return { error: invalidJsonResponse(requestId) };
  }
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !fields.includes(key))
  )
    return { error: invalid(requestId) };
  return { body: value as Record<string, unknown> };
}
function validateCreation(
  event: Event,
  requestId: string,
): { input: CreateTodoInput } | { error: Response } {
  const parsed = readBody(event, requestId, ['title', 'assigneeMemberId', 'dueDate']);
  if ('error' in parsed) return parsed;
  const { title, assigneeMemberId, dueDate } = parsed.body;
  const errors: ApiFieldError[] = [];
  if (!isValidTodoTitle(title))
    errors.push({ field: 'title', code: TodoError.title, message: messages.todoApi.title });
  if (!isTodoIdentifier(assigneeMemberId))
    errors.push({
      field: 'assigneeMemberId',
      code: TodoError.assignee,
      message: messages.todoApi.assignee,
    });
  if (dueDate !== undefined && !isValidDueDate(dueDate))
    errors.push({ field: 'dueDate', code: TodoError.dueDate, message: messages.todoApi.dueDate });
  if (errors.length) return { error: validationFailedResponse(requestId, errors) };
  return {
    input: {
      title: (title as string).trim(),
      assigneeMemberId: assigneeMemberId as string,
      ...(dueDate ? { dueDate: dueDate as string } : {}),
    },
  };
}
export const createHandler = todoHandler(
  TodoApi.create,
  Capability.todoCreate,
  async (event, { principal, repository, requestId }) => {
    const idempotencyKey = header(event, IDEMPOTENCY_HEADER)?.trim();
    if (!idempotencyKey || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH)
      return errorResponse(
        HttpStatus.badRequest,
        HouseholdErrorCode.invalidIdempotencyKey,
        messages.todoApi.invalidKey,
        requestId,
      );
    const validated = validateCreation(event, requestId);
    if ('error' in validated) return validated.error;
    const { householdId, memberId, sub } = principal;
    const request = {
      ...validated.input,
      householdId,
      callerMemberId: memberId,
      callerSub: sub,
      idempotencyKey,
    };
    const target = await repository.getHouseholdMemberTarget(householdId, request.assigneeMemberId);
    if (!target) return unavailable(requestId);
    if (!enforceCapability(principal, Capability.todoAssign, assigneeContext(householdId, target)))
      return capabilityFailureResponse(principal, requestId);
    const result =
      (await repository.todos.findCreateReplay(request)) ??
      (await repository.todos.create(request));
    if (result.kind === 'idempotency-conflict')
      return errorResponse(
        HttpStatus.conflict,
        HouseholdErrorCode.idempotencyConflict,
        messages.todoApi.keyConflict,
        requestId,
      );
    if (result.kind === 'conflict') return conflict(requestId);
    if (result.kind === 'replayed' && !completedReplayAllowed(principal, Capability.todoCreate))
      return capabilityFailureResponse(principal, requestId);
    const todo =
      result.todo.status === TodoStatus.active
        ? activeView(principal, result.todo)
        : completedView(result.todo);
    return json(result.kind === 'created' ? HttpStatus.created : HttpStatus.ok, { todo });
  },
);

function readCompletion(context: Context, todo: TodoRecord | null): Response {
  const { principal, requestId } = context;
  if (!todo) return unavailable(requestId);
  if (todo.status === TodoStatus.active) {
    if (!enforceCapability(principal, Capability.todoComplete, todoContext(todo)))
      return unavailable(requestId);
    return conflict(requestId);
  }
  if (!enforceCapability(principal, Capability.todoCompletionRead, todoContext(todo)))
    return unavailable(requestId);
  return json(HttpStatus.ok, { todo: completedView(todo), alreadyCompleted: true });
}
export const completeHandler = todoHandler(
  TodoApi.completionRoute,
  Capability.todoList,
  async (event, context) => {
    const { principal, repository, requestId } = context;
    const todoId = event.pathParameters?.todoId;
    if (!isTodoIdentifier(todoId)) return unavailable(requestId);
    const parsed = readBody(event, requestId, ['version']);
    if ('error' in parsed) return parsed.error;
    const { version } = parsed.body;
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
      return validationFailedResponse(requestId, [
        { field: 'version', code: TodoError.version, message: messages.todoApi.version },
      ]);
    const todo = await repository.todos.get(principal.householdId, todoId);
    if (!todo || todo.status !== TodoStatus.active) return readCompletion(context, todo);
    if (!enforceCapability(principal, Capability.todoComplete, todoContext(todo)))
      return unavailable(requestId);
    if (version !== todo.version) return conflict(requestId);
    const result = await repository.todos.complete({
      todo,
      callerMemberId: principal.memberId,
      callerSub: principal.sub,
    });
    if (!result)
      return readCompletion(context, await repository.todos.get(principal.householdId, todoId));
    return json(HttpStatus.ok, { todo: completedView(result), alreadyCompleted: false });
  },
);
