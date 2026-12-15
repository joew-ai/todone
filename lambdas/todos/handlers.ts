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
  type HistoricalTodo,
  type TodoIdentity,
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
import {
  MembershipResolutionKind,
  HouseholdErrorCode,
  MAX_IDEMPOTENCY_KEY_LENGTH,
} from '../households/constants';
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
  noContentResponse,
  invalidJsonResponse,
  json,
  unauthorizedResponse,
  validationFailedResponse,
  type ApiFieldError,
} from '../shared/responses';
import {
  historyKey,
  historyPrefix,
  type HistoryTodoRecord,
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
function todoContext(record: TodoRecord): PolicyContext {
  const { householdId, assigneeMemberId, status, version } = record;
  return {
    kind: 'todo',
    householdId,
    assigneeMemberId,
    status,
    version,
    completedBy: 'completedBy' in record ? record.completedBy : undefined,
  };
}
function todoFields(principal: ActivePrincipal, record: TodoRecord) {
  const { todoId, title, assigneeMemberId, dueDate, version } = record;
  return {
    todoId,
    title,
    assigneeMemberId,
    ...(dueDate ? { dueDate } : {}),
    version,
    allowedActions: allowedActions(principal, todoContext(record)),
  };
}
function activeView(principal: ActivePrincipal, record: ActiveTodoRecord): ActiveTodo {
  return { ...todoFields(principal, record), status: record.status };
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
function readCursor(
  cursor: string | undefined,
  principal: ActivePrincipal,
  route: string,
  scope: string | undefined,
  prefix: string,
) {
  // A cursor only selects the starting sort key. Every page rebuilds the authorized key range.
  const cursorFor = (sk: string) => {
    const digest = digestInput(route, principal.sub, principal.householdId, scope ?? '', sk);
    return Buffer.from(sk).toString('base64url') + '.' + digest;
  };
  let after: string | undefined;
  if (cursor !== undefined) {
    after = Buffer.from(cursor.split('.')[0] ?? '', 'base64url').toString();
    // The digest binds context for accidental reuse. It is not an authorization check.
    if (!after.startsWith(prefix) || Buffer.byteLength(after) > 1024 || cursorFor(after) !== cursor)
      return null;
  }

  return { after, cursorFor };
}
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
    const pagination = readCursor(cursor, principal, TodoApi.list, scope, activePrefix(scope));
    if (!pagination) return invalid(requestId);
    const { after, cursorFor } = pagination;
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
const metadataFields = ['title', 'assigneeMemberId', 'dueDate'];
function validateMetadata(
  { title, assigneeMemberId, dueDate }: Record<string, unknown>,
  requestId: string,
): { input: CreateTodoInput } | { error: Response } {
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
  async (event, context) => {
    const { principal, repository, requestId } = context;
    const idempotencyKey = header(event, IDEMPOTENCY_HEADER)?.trim();
    if (!idempotencyKey || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH)
      return errorResponse(
        HttpStatus.badRequest,
        HouseholdErrorCode.invalidIdempotencyKey,
        messages.todoApi.invalidKey,
        requestId,
      );
    const parsed = readBody(event, requestId, metadataFields);
    if ('error' in parsed) return parsed.error;
    const validated = validateMetadata(parsed.body, requestId);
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
    if (
      result.kind === 'replayed' &&
      result.todo.assigneeMemberId !== request.assigneeMemberId &&
      !(await visibleMember(context, result.todo.assigneeMemberId))
    )
      return unavailable(requestId);
    if (result.todo.status === TodoStatus.archived) return currentConflict(context, result.todo);
    const todo =
      result.todo.status === TodoStatus.active
        ? activeView(principal, result.todo)
        : completedView(result.todo);
    return json(result.kind === 'created' ? HttpStatus.created : HttpStatus.ok, { todo });
  },
);

async function visibleMember({ repository, principal }: Context, memberId: string) {
  const { householdId } = principal;
  const target = await repository.getHouseholdMemberTarget(householdId, memberId);
  if (
    !target ||
    target.memberId !== memberId ||
    !decide(principal, Capability.todoIdentityRead, assigneeContext(householdId, target)).allowed
  )
    return null;
  return target;
}
const INCONSISTENT_ACTOR = 'TODO_ACTOR_INCONSISTENT';
// Scope caches to one response so profile changes are visible on the next request.
function historyPresenter(context: Context) {
  const { repository, principal } = context;
  const { householdId } = principal;
  const members = new Map<string, Promise<TodoIdentity | null>>();
  const actors = new Map<string, Promise<TodoIdentity | null>>();
  async function readMember(memberId: string) {
    const target = await visibleMember(context, memberId);
    if (!target) return null;
    const profile = await repository.getProfile(householdId, memberId);
    const identity = {
      memberId,
      displayName: profile?.displayName ?? messages.todoApi.parent,
      color: profile?.color,
    };
    // The scoped target already verifies this identity. A password reset invalidates
    // the actor's sessions without changing authorship of a past completion.
    actors.set(target.sub, Promise.resolve(identity));
    return identity;
  }
  function member(memberId: string) {
    if (!members.has(memberId)) members.set(memberId, readMember(memberId));
    return members.get(memberId)!;
  }
  async function readActor(sub: string) {
    const resolution = await repository.resolveMembership(sub);
    if (resolution.kind === MembershipResolutionKind.inconsistent)
      throw new Error(INCONSISTENT_ACTOR);
    if (
      resolution.kind !== MembershipResolutionKind.active ||
      resolution.membership.household.householdId !== householdId
    )
      return null;
    return member(resolution.membership.memberId);
  }
  function actor(sub: string) {
    if (!actors.has(sub)) actors.set(sub, readActor(sub));
    return actors.get(sub)!;
  }
  return async (record: HistoryTodoRecord): Promise<HistoricalTodo | null> => {
    if (!decide(principal, Capability.todoRead, todoContext(record)).allowed) return null;
    const assignee = await member(record.assigneeMemberId);
    if (!assignee) return null;
    const result: HistoricalTodo = {
      ...todoFields(principal, record),
      status: record.status,
      assignee,
    };
    if (record.completedBy) {
      const completedBy = await actor(record.completedBy);
      if (!completedBy) return null;
      result.completedBy = completedBy;
      result.completedAt = record.completedAt;
    }
    if (record.status === TodoStatus.archived) {
      const archivedBy = await actor(record.archivedBy);
      if (!archivedBy) return null;
      result.archivedBy = archivedBy;
      result.archivedAt = record.archivedAt;
      result.preArchiveStatus = record.preArchiveStatus;
    }
    return result;
  };
}
export const historyHandler = todoHandler(
  TodoApi.history,
  Capability.todoHistory,
  async (event, context) => {
    const { principal, repository, requestId } = context;
    if (header(event, TodoApi.viewHeader) !== undefined) return invalid(requestId);
    const household = decide(principal, Capability.todoHistoryHousehold).allowed;
    const scope = household ? undefined : principal.memberId;
    const pagination = readCursor(
      header(event, TodoApi.cursorHeader),
      principal,
      TodoApi.history,
      scope,
      historyPrefix(scope),
    );
    if (!pagination) return invalid(requestId);
    const { after, cursorFor } = pagination;
    const records = await repository.todos.listHistory(principal.householdId, scope, {
      after,
      limit: PAGE_SIZE + 1,
    });
    const page = records.slice(0, PAGE_SIZE);
    const todos = (await Promise.all(page.map(historyPresenter(context)))).filter(
      (todo) => todo !== null,
    );
    const nextCursor =
      records.length > PAGE_SIZE
        ? cursorFor(historyKey(page[PAGE_SIZE - 1]!, scope).sk)
        : undefined;
    return json(HttpStatus.ok, { todos, nextCursor });
  },
);

async function currentConflict(context: Context, todo: TodoRecord | null) {
  const { principal, requestId } = context;
  if (!todo || !enforceCapability(principal, Capability.todoRead, todoContext(todo)))
    return unavailable(requestId);
  if (todo.status === TodoStatus.active && !(await visibleMember(context, todo.assigneeMemberId)))
    return unavailable(requestId);
  const current =
    todo.status === TodoStatus.active
      ? activeView(principal, todo)
      : await historyPresenter(context)(todo);
  if (!current) return unavailable(requestId);
  return json(HttpStatus.conflict, {
    error: { code: TodoError.conflict, message: messages.todoApi.conflict, requestId },
    current,
  });
}
async function readCompletion(context: Context, todo: TodoRecord | null) {
  const { principal, requestId } = context;
  if (!todo || todo.status !== TodoStatus.complete) return currentConflict(context, todo);
  if (!enforceCapability(principal, Capability.todoCompletionRead, todoContext(todo)))
    return unavailable(requestId);
  if (!(await visibleMember(context, todo.assigneeMemberId))) return unavailable(requestId);
  return json(HttpStatus.ok, { todo: completedView(todo), alreadyCompleted: true });
}

const operations = {
  complete: Capability.todoComplete,
  edit: Capability.todoEdit,
  archive: Capability.todoArchive,
  restore: Capability.todoRestore,
  reopen: Capability.todoReopen,
  delete: Capability.todoDelete,
} as const;
function mutationHandler(route: string, operation: keyof typeof operations, gate: CapabilityKey) {
  const fields = ['version'];
  if (operation === 'edit') fields.push(...metadataFields);
  if (operation === 'delete') fields.push('confirmation');
  return todoHandler(route, gate, async (event, context) => {
    const { principal, repository, requestId } = context;
    const { householdId, sub, memberId } = principal;
    const todoId = event.pathParameters?.todoId;
    if (!isTodoIdentifier(todoId)) return unavailable(requestId);
    const parsed = readBody(event, requestId, fields);
    if ('error' in parsed) return parsed.error;
    const { version } = parsed.body;
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
      return validationFailedResponse(requestId, [
        { field: 'version', code: TodoError.version, message: messages.todoApi.version },
      ]);
    if (operation === 'delete' && parsed.body.confirmation !== true)
      return validationFailedResponse(requestId, [
        {
          field: 'confirmation',
          code: TodoError.confirmation,
          message: messages.todoApi.confirmation,
        },
      ]);
    const todo = await repository.todos.get(householdId, todoId);
    if (!todo || !enforceCapability(principal, Capability.todoRead, todoContext(todo)))
      return unavailable(requestId);
    if (operation === 'complete' && todo.status !== TodoStatus.active)
      return readCompletion(context, todo);
    if (todo.version !== version) return currentConflict(context, todo);
    if (!enforceCapability(principal, operations[operation], todoContext(todo))) {
      if (operation === 'reopen' && todo.status === TodoStatus.complete)
        return capabilityFailureResponse(principal, requestId);
      return currentConflict(context, todo);
    }
    const caller = { callerMemberId: memberId, callerSub: sub };
    const latest = () => repository.todos.get(householdId, todoId);
    let updated: TodoRecord | null;
    switch (operation) {
      case 'edit': {
        if (todo.status !== TodoStatus.active) return currentConflict(context, todo);
        const validated = validateMetadata(parsed.body, requestId);
        if ('error' in validated) return validated.error;
        const target = await repository.getHouseholdMemberTarget(
          householdId,
          validated.input.assigneeMemberId,
        );
        if (
          !target ||
          !enforceCapability(principal, Capability.todoAssign, assigneeContext(householdId, target))
        )
          return unavailable(requestId);
        updated = await repository.todos.edit({ ...caller, todo, input: validated.input });
        break;
      }
      case 'complete': {
        if (todo.status !== TodoStatus.active) return readCompletion(context, todo);
        const result = await repository.todos.complete({ ...caller, todo });
        if (!result) return readCompletion(context, await latest());
        return json(HttpStatus.ok, { todo: completedView(result), alreadyCompleted: false });
      }
      case 'delete':
        if (await repository.todos.delete({ ...caller, todo })) return noContentResponse();
        return currentConflict(context, await latest());
      default:
        updated = await repository.todos[operation]({ ...caller, todo });
    }
    if (!updated) return currentConflict(context, await latest());
    const view =
      updated.status === TodoStatus.active
        ? activeView(principal, updated)
        : await historyPresenter(context)(updated);
    if (!view) return unavailable(requestId);
    return json(HttpStatus.ok, { todo: view });
  });
}
export const editHandler = mutationHandler(TodoApi.editRoute, 'edit', Capability.todoManage);
export const archiveHandler = mutationHandler(
  TodoApi.archiveRoute,
  'archive',
  Capability.todoManage,
);
export const restoreHandler = mutationHandler(
  TodoApi.restoreRoute,
  'restore',
  Capability.todoManage,
);
export const reopenHandler = mutationHandler(TodoApi.reopenRoute, 'reopen', Capability.todoHistory);
export const deleteHandler = mutationHandler(TodoApi.deleteRoute, 'delete', Capability.todoManage);
export const completeHandler = mutationHandler(
  TodoApi.completionRoute,
  'complete',
  Capability.todoList,
);
