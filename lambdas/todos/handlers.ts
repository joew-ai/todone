import { messages } from '../shared/messages';
import type {
  APIGatewayProxyEventV2 as Event,
  APIGatewayProxyStructuredResultV2 as Response,
} from 'aws-lambda';
import { Capability, type CapabilityKey } from '../../shared/authorizationCapabilities';
import { IDEMPOTENCY_HEADER } from '../../shared/familyAccountContract';
import {
  RecurrenceFrequency,
  TodoApi,
  TodoStatus,
  TodoError,
  isTodoIdentifier,
  isValidDueDate,
  isValidTodoLabelName,
  isValidTodoTitle,
  normalizeTodoLabelName,
  type ActiveTodo,
  type HistoricalTodo,
  type TodoIdentity,
  type TodoLabel,
  type TodoLabelOption,
  type CompletedTodo,
  type TodoMember,
  type EditTodoInput,
} from '../../shared/todoContract';
import {
  RecurrenceApi,
  RecurrenceError,
  isValidDayOfMonth,
  isValidRecurrenceFrequency,
  isValidWeekday,
  type RecurrenceTemplate,
  type EditRecurrenceTemplateInput,
} from '../../shared/recurrenceContract';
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
  HouseholdRole,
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
  activeKey,
  activeLabelKey,
  activeLabelPrefix,
  activePrefix,
  historyKey,
  historyLabelKey,
  historyLabelPrefix,
  historyPrefix,
  type HistoryTodoRecord,
  type TodoRecord,
  type ActiveTodoRecord,
  type CompletedTodoRecord,
  type MissedTodoRecord,
  type TodoCreateRequest,
  type RecurrenceTemplateRecord,
  type RecurrenceTemplateCreateRequest,
} from './repository';

interface Dependencies {
  repository?: HouseholdRepository;
  verifier?: TokenVerifier;
}
interface Context {
  repository: HouseholdRepository;
  principal: ActivePrincipal;
  requestId: string;
  query: Record<string, string>;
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

function readQuery(event: Event, allowed: readonly string[]): Record<string, string> | null {
  const values: Record<string, string> = {};
  const add = (key: string, value: string) => {
    if (!allowed.includes(key)) return false;
    if (values[key] !== undefined) return values[key] === value;
    values[key] = value;
    return true;
  };
  if (event.rawQueryString) {
    for (const [key, value] of new URLSearchParams(event.rawQueryString)) {
      if (!add(key, value)) return null;
    }
  }
  for (const [key, value] of Object.entries(event.queryStringParameters ?? {})) {
    if (typeof value !== 'string' || !add(key, value)) return null;
  }
  return values;
}

/** API Gateway verifies the caller. Only resolved active membership can select a partition. */
function todoHandler(
  route: string,
  permission: CapabilityKey,
  operation: (event: Event, context: Context) => Promise<Response>,
  allowedQuery: readonly string[] = [],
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
        const query = readQuery(event, allowedQuery);
        if (!query) return invalid(requestId);
        return await operation(event, { repository, principal, requestId, query });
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
    templateId: 'templateId' in record ? record.templateId : undefined,
  };
}
function templateContext(record: RecurrenceTemplateRecord): PolicyContext {
  return {
    kind: 'recurrence-template',
    householdId: record.householdId,
    templateId: record.templateId,
    status: record.status,
    version: record.version,
    assigneeMemberId: record.assigneeMemberId,
  };
}
function templateView(
  principal: ActivePrincipal,
  record: RecurrenceTemplateRecord,
): RecurrenceTemplate {
  const {
    templateId,
    title,
    assigneeMemberId,
    labelId,
    frequency,
    weekday,
    dayOfMonth,
    status,
    version,
    startsOn,
    retiredAt,
  } = record;
  return {
    templateId,
    title,
    assigneeMemberId,
    ...(labelId ? { labelId } : {}),
    frequency,
    ...(weekday === undefined ? {} : { weekday }),
    ...(dayOfMonth === undefined ? {} : { dayOfMonth }),
    status,
    version,
    startsOn,
    ...(retiredAt ? { retiredAt } : {}),
    allowedActions: allowedActions(principal, templateContext(record)),
  };
}
function todoFields(principal: ActivePrincipal, record: TodoRecord) {
  const { todoId, title, assigneeMemberId, dueDate, labelId, version, templateId, roundDate } =
    record;
  return {
    todoId,
    title,
    assigneeMemberId,
    ...(dueDate ? { dueDate } : {}),
    ...(labelId ? { labelId } : {}),
    ...(templateId
      ? {
          templateId,
          roundDate,
          frequency: record.frequency ?? RecurrenceFrequency.daily,
          ...(record.detachedFromRollover === 1 ? { detachedFromRollover: true as const } : {}),
        }
      : {}),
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

async function labelOptions({ repository, principal }: Context): Promise<TodoLabelOption[]> {
  const { householdId, memberId } = principal;
  const labels = await repository.todos.listLabels(householdId);
  const used = await Promise.all(
    labels.map((label) => repository.todos.labelUsedByMember(householdId, memberId, label.labelId)),
  );
  return labels.map(({ labelId, displayName }, index) => ({
    labelId,
    displayName,
    usedByCaller: used[index] === true,
  }));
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
    const { principal, repository, requestId, query } = context;
    const labelId = query[TodoApi.labelQuery];
    if (labelId !== undefined && !isTodoIdentifier(labelId)) return invalid(requestId);
    const household = decide(principal, Capability.todoListHousehold).allowed;
    const scope = household ? undefined : principal.memberId;
    const cursor = header(event, TodoApi.cursorHeader);
    const view = header(event, TodoApi.viewHeader);
    if (view !== undefined) {
      if (view !== TodoApi.assigneesView || cursor !== undefined || labelId !== undefined)
        return invalid(requestId);
      if (!household) return capabilityFailureResponse(principal, requestId);
      return json(HttpStatus.ok, { members: await listMembers(context, true) });
    }
    const cursorScope = labelId === undefined ? scope : `${scope ?? ''}\0label:${labelId}`;
    const prefix = labelId === undefined ? activePrefix(scope) : activeLabelPrefix(labelId, scope);
    const pagination = readCursor(cursor, principal, TodoApi.list, cursorScope, prefix);
    if (!pagination) return invalid(requestId);
    const { after, cursorFor } = pagination;
    const [members, records, labels] = await Promise.all([
      after === undefined ? listMembers(context, household) : undefined,
      labelId === undefined
        ? repository.todos.listActive(principal.householdId, scope, {
            after,
            limit: PAGE_SIZE + 1,
          })
        : repository.todos.listActive(
            principal.householdId,
            scope,
            { after, limit: PAGE_SIZE + 1 },
            labelId,
          ),
      after === undefined ? labelOptions(context) : Promise.resolve(undefined),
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
    const last = page[PAGE_SIZE - 1];
    const lastKey =
      last === undefined
        ? undefined
        : (labelId === undefined ? activeKey(last) : activeLabelKey(last)).sk;
    const nextCursor =
      records.length > PAGE_SIZE && lastKey !== undefined ? cursorFor(lastKey) : undefined;
    return json(HttpStatus.ok, {
      members,
      todos,
      ...(labels === undefined ? {} : { labels }),
      nextCursor,
    });
  },
  [TodoApi.labelQuery],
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
const metadataFields = ['title', 'assigneeMemberId', 'dueDate', 'labelId'];
function validateMetadata(
  body: Record<string, unknown>,
  requestId: string,
  allowNullLabel: boolean,
): { input: EditTodoInput } | { error: Response } {
  const { title, assigneeMemberId, dueDate, labelId } = body;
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
  const hasLabelField = Object.hasOwn(body, 'labelId');
  if (
    hasLabelField &&
    labelId !== undefined &&
    !(allowNullLabel && labelId === null) &&
    !isTodoIdentifier(labelId)
  )
    errors.push({ field: 'labelId', code: TodoError.label, message: messages.todoApi.label });
  if (errors.length) return { error: validationFailedResponse(requestId, errors) };
  return {
    input: {
      title: (title as string).trim(),
      assigneeMemberId: assigneeMemberId as string,
      ...(dueDate ? { dueDate: dueDate as string } : {}),
      ...(hasLabelField ? { labelId: labelId as string | null | undefined } : {}),
    },
  };
}
async function readableLabel(context: Context, labelId: string) {
  const label = await context.repository.todos.getLabel(context.principal.householdId, labelId);
  return label;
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
    const validated = validateMetadata(parsed.body, requestId, false);
    if ('error' in validated) return validated.error;
    if (validated.input.labelId === null) return invalid(requestId);
    const { householdId, memberId, sub } = principal;
    const request: TodoCreateRequest = {
      title: validated.input.title,
      assigneeMemberId: validated.input.assigneeMemberId,
      ...(validated.input.dueDate ? { dueDate: validated.input.dueDate } : {}),
      ...(typeof validated.input.labelId === 'string' ? { labelId: validated.input.labelId } : {}),
      householdId,
      callerMemberId: memberId,
      callerSub: sub,
      idempotencyKey,
    };
    const target = await repository.getHouseholdMemberTarget(householdId, request.assigneeMemberId);
    if (!target) return unavailable(requestId);
    if (!enforceCapability(principal, Capability.todoAssign, assigneeContext(householdId, target)))
      return capabilityFailureResponse(principal, requestId);
    if (request.labelId !== undefined) {
      if (!(await readableLabel(context, request.labelId))) return unavailable(requestId);
      if (
        !enforceCapability(principal, Capability.todoLabelAssign, {
          kind: 'todo',
          householdId,
          assigneeMemberId: target.memberId,
          status: TodoStatus.active,
          version: 1,
        })
      )
        return capabilityFailureResponse(principal, requestId);
    }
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
    if (result.todo.status === TodoStatus.active) {
      return json(result.kind === 'created' ? HttpStatus.created : HttpStatus.ok, {
        todo: activeView(principal, result.todo),
      });
    }
    if (result.todo.status === TodoStatus.complete) {
      return json(result.kind === 'created' ? HttpStatus.created : HttpStatus.ok, {
        todo: completedView(result.todo),
      });
    }
    return currentConflict(context, result.todo);
  },
);

async function visibleMember(
  { repository, principal }: Context,
  memberId: string,
  known?: HouseholdMemberTarget,
) {
  const { householdId } = principal;
  const target = known ?? (await repository.getHouseholdMemberTarget(householdId, memberId));
  if (
    !target ||
    target.memberId !== memberId ||
    !decide(principal, Capability.todoIdentityRead, assigneeContext(householdId, target)).allowed
  )
    return null;
  return target;
}

// Scope caches to one response so profile changes are visible on the next request.
function historyPresenter(context: Context) {
  const { repository, principal } = context;
  const { householdId } = principal;
  const members = new Map<string, Promise<TodoIdentity | null>>();
  const actors = new Map<string, Promise<TodoIdentity | null>>();
  async function readMember(memberId: string, known?: HouseholdMemberTarget) {
    const target = await visibleMember(context, memberId, known);
    if (!target) return null;
    const profile = await repository.getProfile(householdId, memberId);
    const identity = {
      memberId,
      displayName:
        profile?.displayName ??
        (target.role === HouseholdRole.parent ? messages.todoApi.parent : messages.todoApi.member),
      color: profile?.color,
    };
    return identity;
  }
  function member(memberId: string, known?: HouseholdMemberTarget) {
    if (!members.has(memberId)) members.set(memberId, readMember(memberId, known));
    return members.get(memberId)!;
  }
  async function readActor(sub: string) {
    const target = await repository.getHistoryActor(householdId, sub);
    if (!target) return null;
    return member(target.memberId, target);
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
    if (record.status === TodoStatus.complete) {
      const completedBy = await actor(record.completedBy);
      if (!completedBy) return null;
      result.completedBy = completedBy;
      result.completedAt = record.completedAt;
    }
    if (record.status === TodoStatus.archived) {
      if (record.completedBy) {
        const completedBy = await actor(record.completedBy);
        if (!completedBy) return null;
        result.completedBy = completedBy;
        result.completedAt = record.completedAt;
      }
      const archivedBy = await actor(record.archivedBy);
      if (!archivedBy) return null;
      result.archivedBy = archivedBy;
      result.archivedAt = record.archivedAt;
      result.preArchiveStatus = record.preArchiveStatus;
    }
    if (record.status === TodoStatus.missed) {
      result.missedAt = record.missedAt;
    }
    if (record.status === TodoStatus.skipped) {
      const skippedBy = await actor(record.skippedBy);
      if (!skippedBy) return null;
      result.skippedBy = skippedBy;
      result.skippedAt = record.skippedAt;
    }
    return result;
  };
}
export const historyHandler = todoHandler(
  TodoApi.history,
  Capability.todoHistory,
  async (event, context) => {
    const { principal, repository, requestId, query } = context;
    const labelId = query[TodoApi.labelQuery];
    if (labelId !== undefined && !isTodoIdentifier(labelId)) return invalid(requestId);
    if (header(event, TodoApi.viewHeader) !== undefined) return invalid(requestId);
    const household = decide(principal, Capability.todoHistoryHousehold).allowed;
    const scope = household ? undefined : principal.memberId;
    const cursorScope = labelId === undefined ? scope : `${scope ?? ''}\0label:${labelId}`;
    const prefix =
      labelId === undefined ? historyPrefix(scope) : historyLabelPrefix(labelId, scope);
    const pagination = readCursor(
      header(event, TodoApi.cursorHeader),
      principal,
      TodoApi.history,
      cursorScope,
      prefix,
    );
    if (!pagination) return invalid(requestId);
    const { after, cursorFor } = pagination;
    const [records, labels] = await Promise.all([
      labelId === undefined
        ? repository.todos.listHistory(principal.householdId, scope, {
            after,
            limit: PAGE_SIZE + 1,
          })
        : repository.todos.listHistory(
            principal.householdId,
            scope,
            { after, limit: PAGE_SIZE + 1 },
            labelId,
          ),
      after === undefined ? labelOptions(context) : Promise.resolve(undefined),
    ]);
    const page = records.slice(0, PAGE_SIZE);
    const todos = (await Promise.all(page.map(historyPresenter(context)))).filter(
      (todo) => todo !== null,
    );
    const last = page[PAGE_SIZE - 1];
    const lastKey =
      last === undefined
        ? undefined
        : (labelId === undefined ? historyKey(last, scope) : historyLabelKey(last, scope)).sk;
    const nextCursor =
      records.length > PAGE_SIZE && lastKey !== undefined ? cursorFor(lastKey) : undefined;
    return json(HttpStatus.ok, {
      todos,
      ...(labels === undefined ? {} : { labels }),
      nextCursor,
    });
  },
  [TodoApi.labelQuery],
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
  label: Capability.todoLabelAssign,
  archive: Capability.todoArchive,
  restore: Capability.todoRestore,
  reopen: Capability.todoReopen,
  delete: Capability.todoDelete,
  missedCorrect: Capability.recurrenceMissedCorrect,
} as const;
function mutationHandler(route: string, operation: keyof typeof operations, gate: CapabilityKey) {
  const fields = ['version'];
  if (operation === 'edit') fields.push(...metadataFields);
  if (operation === 'label') fields.push('labelId');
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
    if (
      operation === 'label' &&
      parsed.body.labelId !== null &&
      !isTodoIdentifier(parsed.body.labelId)
    )
      return validationFailedResponse(requestId, [
        { field: 'labelId', code: TodoError.label, message: messages.todoApi.label },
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
        const validated = validateMetadata(parsed.body, requestId, true);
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
        if (
          validated.input.labelId !== undefined &&
          validated.input.labelId !== null &&
          !(await readableLabel(context, validated.input.labelId))
        )
          return unavailable(requestId);
        if (
          validated.input.labelId !== undefined &&
          !enforceCapability(principal, Capability.todoLabelAssign, todoContext(todo))
        )
          return capabilityFailureResponse(principal, requestId);
        updated = await repository.todos.edit({ ...caller, todo, input: validated.input });
        break;
      }
      case 'label': {
        const labelId = parsed.body.labelId as string | null;
        if (labelId !== null && !(await readableLabel(context, labelId)))
          return unavailable(requestId);
        updated = await repository.todos.setLabel({ ...caller, todo, labelId });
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
      case 'missedCorrect': {
        if (todo.status !== TodoStatus.missed) return currentConflict(context, todo);
        const missed = todo as MissedTodoRecord;
        updated = await repository.todos.missedCorrect({ ...caller, todo: missed });
        break;
      }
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
export const missedCorrectionHandler = mutationHandler(
  TodoApi.missedCorrectionRoute,
  'missedCorrect',
  Capability.todoManage,
);
export const completeHandler = mutationHandler(
  TodoApi.completionRoute,
  'complete',
  Capability.todoList,
);

export const todoLabelsHandler = todoHandler(
  TodoApi.labels,
  Capability.todoLabelsRead,
  async (event, context) => {
    const { repository, principal, requestId, query } = context;
    const prefix = query[TodoApi.prefixQuery] ?? '';
    if ([...normalizeTodoLabelName(prefix)].length > 40)
      return validationFailedResponse(requestId, [
        { field: 'prefix', code: TodoError.labelName, message: messages.todoApi.labelName },
      ]);
    const labels = await repository.todos.suggestLabels(principal.householdId, prefix);
    const value: TodoLabel[] = labels.map(({ labelId, displayName }) => ({
      labelId,
      displayName,
    }));
    return json(HttpStatus.ok, { labels: value });
  },
  [TodoApi.prefixQuery],
);
export const createTodoLabelHandler = todoHandler(
  TodoApi.labels,
  Capability.todoLabelCreate,
  async (event, context) => {
    const { repository, principal, requestId } = context;
    const parsed = readBody(event, requestId, ['name']);
    if ('error' in parsed) return parsed.error;
    const { name } = parsed.body;
    if (!isValidTodoLabelName(name))
      return validationFailedResponse(requestId, [
        { field: 'name', code: TodoError.labelName, message: messages.todoApi.labelName },
      ]);
    const result = await repository.todos.createLabel(
      principal.householdId,
      normalizeTodoLabelName(name),
    );
    if (result.kind === 'duplicate')
      return validationFailedResponse(requestId, [
        {
          field: 'name',
          code: TodoError.labelDuplicate,
          message: messages.todoApi.labelDuplicate,
        },
      ]);
    if (result.kind === 'limit')
      return validationFailedResponse(requestId, [
        { field: 'name', code: TodoError.labelLimit, message: messages.todoApi.labelLimit },
      ]);
    if (result.kind === 'conflict') return conflict(requestId);
    return json(HttpStatus.created, {
      label: {
        labelId: result.label.labelId,
        displayName: result.label.displayName,
      } satisfies TodoLabel,
    });
  },
);
export const labelHandler = mutationHandler(TodoApi.labelRoute, 'label', Capability.todoManage);

const templateFields = [
  'title',
  'assigneeMemberId',
  'labelId',
  'frequency',
  'weekday',
  'dayOfMonth',
];
function validateTemplateMetadata(
  body: Record<string, unknown>,
  requestId: string,
  allowNullLabel: boolean,
  existing?: RecurrenceTemplateRecord,
): { input: EditRecurrenceTemplateInput } | { error: Response } {
  const { title, assigneeMemberId, labelId } = body;
  const errors: ApiFieldError[] = [];
  if (!isValidTodoTitle(title))
    errors.push({ field: 'title', code: RecurrenceError.title, message: messages.todoApi.title });
  if (!isTodoIdentifier(assigneeMemberId))
    errors.push({
      field: 'assigneeMemberId',
      code: RecurrenceError.assignee,
      message: messages.todoApi.assignee,
    });
  const hasLabelField = Object.hasOwn(body, 'labelId');
  if (
    hasLabelField &&
    labelId !== undefined &&
    !(allowNullLabel && labelId === null) &&
    !isTodoIdentifier(labelId)
  )
    errors.push({ field: 'labelId', code: RecurrenceError.label, message: messages.todoApi.label });

  const rawFrequency = Object.hasOwn(body, 'frequency')
    ? body.frequency
    : (existing?.frequency ?? RecurrenceFrequency.daily);
  const frequency = rawFrequency;
  if (!isValidRecurrenceFrequency(frequency)) {
    errors.push({
      field: 'frequency',
      code: RecurrenceError.frequency,
      message: messages.todoApi.frequency,
    });
  }
  const hasWeekday = Object.hasOwn(body, 'weekday');
  const hasDayOfMonth = Object.hasOwn(body, 'dayOfMonth');
  let weekday: number | undefined;
  let dayOfMonth: number | undefined;
  if (isValidRecurrenceFrequency(frequency)) {
    const candidateWeekday = hasWeekday
      ? body.weekday === null
        ? undefined
        : body.weekday
      : existing?.frequency === frequency
        ? existing.weekday
        : undefined;
    const candidateDayOfMonth = hasDayOfMonth
      ? body.dayOfMonth === null
        ? undefined
        : body.dayOfMonth
      : existing?.frequency === frequency
        ? existing.dayOfMonth
        : undefined;
    if (frequency === RecurrenceFrequency.daily) {
      if (candidateWeekday !== undefined || candidateDayOfMonth !== undefined)
        errors.push({
          field: candidateWeekday !== undefined ? 'weekday' : 'dayOfMonth',
          code:
            candidateWeekday !== undefined ? RecurrenceError.weekday : RecurrenceError.dayOfMonth,
          message: messages.todoApi.schedule,
        });
    } else if (frequency === RecurrenceFrequency.weekly) {
      if (candidateDayOfMonth !== undefined)
        errors.push({
          field: 'dayOfMonth',
          code: RecurrenceError.dayOfMonth,
          message: messages.todoApi.schedule,
        });
      if (!isValidWeekday(candidateWeekday))
        errors.push({
          field: 'weekday',
          code: RecurrenceError.weekday,
          message: messages.todoApi.weekday,
        });
      else weekday = candidateWeekday;
    } else {
      if (candidateWeekday !== undefined)
        errors.push({
          field: 'weekday',
          code: RecurrenceError.weekday,
          message: messages.todoApi.schedule,
        });
      if (!isValidDayOfMonth(candidateDayOfMonth))
        errors.push({
          field: 'dayOfMonth',
          code: RecurrenceError.dayOfMonth,
          message: messages.todoApi.dayOfMonth,
        });
      else dayOfMonth = candidateDayOfMonth;
    }
  }
  if (errors.length) return { error: validationFailedResponse(requestId, errors) };
  return {
    input: {
      title: (title as string).trim(),
      assigneeMemberId: assigneeMemberId as string,
      ...(hasLabelField ? { labelId: labelId as string | null | undefined } : {}),
      frequency: frequency as RecurrenceFrequency,
      ...(weekday === undefined ? {} : { weekday }),
      ...(dayOfMonth === undefined ? {} : { dayOfMonth }),
    },
  };
}
function templateUnavailable(requestId: string) {
  return errorResponse(
    HttpStatus.notFound,
    RecurrenceError.unavailable,
    messages.recurrenceApi.unavailable,
    requestId,
  );
}
function templateConflict(requestId: string) {
  return errorResponse(
    HttpStatus.conflict,
    RecurrenceError.conflict,
    messages.recurrenceApi.conflict,
    requestId,
  );
}
async function templateConflictResponse(
  context: Context,
  template: RecurrenceTemplateRecord | null,
) {
  if (!template) return templateUnavailable(context.requestId);
  return json(HttpStatus.conflict, {
    error: {
      code: RecurrenceError.conflict,
      message: messages.recurrenceApi.conflict,
      requestId: context.requestId,
    },
    current: templateView(context.principal, template),
  });
}
export const listRecurrenceTemplatesHandler = todoHandler(
  RecurrenceApi.templates,
  Capability.recurrenceTemplateRead,
  async (_event, context) => {
    const { repository, principal } = context;
    const [templates, labels] = await Promise.all([
      repository.todos.listTemplates(principal.householdId),
      labelOptions(context),
    ]);
    return json(HttpStatus.ok, {
      templates: templates.map((template) => templateView(principal, template)),
      labels,
    });
  },
);
export const createRecurrenceTemplateHandler = todoHandler(
  RecurrenceApi.createTemplate,
  Capability.recurrenceTemplateCreate,
  async (event, context) => {
    const { principal, repository, requestId } = context;
    const idempotencyKey = header(event, IDEMPOTENCY_HEADER)?.trim();
    if (!idempotencyKey || idempotencyKey.length > MAX_IDEMPOTENCY_KEY_LENGTH)
      return errorResponse(
        HttpStatus.badRequest,
        RecurrenceError.invalidKey,
        messages.recurrenceApi.invalidKey,
        requestId,
      );
    const parsed = readBody(event, requestId, templateFields);
    if ('error' in parsed) return parsed.error;
    const validated = validateTemplateMetadata(parsed.body, requestId, false);
    if ('error' in validated) return validated.error;
    const { householdId, memberId, sub } = principal;
    const target = await repository.getHouseholdMemberTarget(
      householdId,
      validated.input.assigneeMemberId,
    );
    if (!target) return templateUnavailable(requestId);
    if (!enforceCapability(principal, Capability.todoAssign, assigneeContext(householdId, target)))
      return capabilityFailureResponse(principal, requestId);
    if (
      typeof validated.input.labelId === 'string' &&
      !(await readableLabel(context, validated.input.labelId))
    )
      return templateUnavailable(requestId);
    const request: RecurrenceTemplateCreateRequest = {
      title: validated.input.title,
      assigneeMemberId: validated.input.assigneeMemberId,
      ...(typeof validated.input.labelId === 'string' ? { labelId: validated.input.labelId } : {}),
      frequency: validated.input.frequency,
      ...(validated.input.weekday === undefined ? {} : { weekday: validated.input.weekday }),
      ...(validated.input.dayOfMonth === undefined
        ? {}
        : { dayOfMonth: validated.input.dayOfMonth }),
      householdId,
      callerMemberId: memberId,
      callerSub: sub,
      idempotencyKey,
    };
    const result =
      (await repository.todos.findTemplateCreateReplay(request)) ??
      (await repository.todos.createTemplate(request));
    if (result.kind === 'idempotency-conflict')
      return errorResponse(
        HttpStatus.conflict,
        RecurrenceError.keyConflict,
        messages.recurrenceApi.keyConflict,
        requestId,
      );
    if (result.kind === 'limit')
      return validationFailedResponse(requestId, [
        {
          field: 'title',
          code: RecurrenceError.templateLimit,
          message: messages.recurrenceApi.templateLimit,
        },
      ]);
    if (result.kind === 'conflict') return templateConflict(requestId);
    if (
      result.kind === 'replayed' &&
      !completedReplayAllowed(principal, Capability.recurrenceTemplateCreate)
    )
      return capabilityFailureResponse(principal, requestId);
    if (
      result.kind === 'replayed' &&
      result.template.assigneeMemberId !== request.assigneeMemberId &&
      !(await visibleMember(context, result.template.assigneeMemberId))
    )
      return templateUnavailable(requestId);
    return json(result.kind === 'created' ? HttpStatus.created : HttpStatus.ok, {
      template: templateView(principal, result.template),
    });
  },
);
export const editRecurrenceTemplateHandler = todoHandler(
  RecurrenceApi.templateRoute,
  Capability.recurrenceTemplateManage,
  async (event, context) => {
    const { principal, repository, requestId } = context;
    const templateId = event.pathParameters?.templateId;
    if (!isTodoIdentifier(templateId)) return templateUnavailable(requestId);
    const parsed = readBody(event, requestId, [...templateFields, 'version']);
    if ('error' in parsed) return parsed.error;
    const { version } = parsed.body;
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
      return validationFailedResponse(requestId, [
        { field: 'version', code: RecurrenceError.version, message: messages.todoApi.version },
      ]);
    const template = await repository.todos.getTemplate(principal.householdId, templateId);
    if (!template) return templateUnavailable(requestId);
    if (!enforceCapability(principal, Capability.recurrenceTemplateEdit, templateContext(template)))
      return templateConflictResponse(context, template);
    if (template.version !== version) return templateConflictResponse(context, template);
    const validated = validateTemplateMetadata(parsed.body, requestId, true, template);
    if ('error' in validated) return validated.error;
    const target = await repository.getHouseholdMemberTarget(
      principal.householdId,
      validated.input.assigneeMemberId,
    );
    if (!target) return templateUnavailable(requestId);
    if (
      !enforceCapability(
        principal,
        Capability.todoAssign,
        assigneeContext(principal.householdId, target),
      )
    )
      return capabilityFailureResponse(principal, requestId);
    if (
      typeof validated.input.labelId === 'string' &&
      !(await readableLabel(context, validated.input.labelId))
    )
      return templateUnavailable(requestId);
    const result = await repository.todos.editTemplate({
      callerSub: principal.sub,
      callerMemberId: principal.memberId,
      template,
      input: validated.input,
    });
    if (result.kind === 'conflict') return templateConflictResponse(context, result.template);
    return json(HttpStatus.ok, { template: templateView(principal, result.template) });
  },
);
export const retireRecurrenceTemplateHandler = todoHandler(
  RecurrenceApi.templateRoute,
  Capability.recurrenceTemplateManage,
  async (event, context) => {
    const { principal, repository, requestId } = context;
    const templateId = event.pathParameters?.templateId;
    if (!isTodoIdentifier(templateId)) return templateUnavailable(requestId);
    const parsed = readBody(event, requestId, ['version']);
    if ('error' in parsed) return parsed.error;
    const { version } = parsed.body;
    if (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)
      return validationFailedResponse(requestId, [
        { field: 'version', code: RecurrenceError.version, message: messages.todoApi.version },
      ]);
    const template = await repository.todos.getTemplate(principal.householdId, templateId);
    if (!template) return templateUnavailable(requestId);
    if (
      !enforceCapability(principal, Capability.recurrenceTemplateRetire, templateContext(template))
    )
      return templateConflictResponse(context, template);
    if (template.version !== version) return templateConflictResponse(context, template);
    const result = await repository.todos.retireTemplate({
      callerSub: principal.sub,
      callerMemberId: principal.memberId,
      template,
    });
    if (result.kind === 'conflict') return templateConflictResponse(context, result.template);
    return json(HttpStatus.ok, { template: templateView(principal, result.template) });
  },
);
