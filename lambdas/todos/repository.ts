import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { TransactionCanceledException } from '@aws-sdk/client-dynamodb';
import {
  MAX_HOUSEHOLD_LABELS,
  MAX_TODO_LABEL_SUGGESTIONS,
  RECURRENCE_SYSTEM_ACTOR,
  RecurrenceFrequency,
  TodoApi,
  TodoStatus,
  isTodoIdentifier,
  isValidDueDate,
  isValidTodoLabelName,
  isValidTodoTitle,
  normalizeTodoLabelName,
  todoLabelComparisonKey,
  type CreateTodoInput,
  type EditTodoInput,
  type TodoLabel,
} from '../../shared/todoContract';
import {
  MAX_HOUSEHOLD_RECURRENCE_TEMPLATES,
  RecurrenceApi,
  RecurrenceTemplateStatus,
  isValidRecurrenceFrequency,
  isValidRecurrenceRoundKey,
  normalizeRecurrenceSchedule,
  resolveRecurrenceStartDate,
  type CreateRecurrenceTemplateInput,
  type EditRecurrenceTemplateInput,
  type ExistingRecurrenceSchedule,
  type RecurrenceTemplateRecordLike,
  type ResolvedRecurrenceSchedule,
} from '../../shared/recurrenceContract';
import {
  householdLocalDate,
  recurrenceDueDate,
  recurrencePeriodEnded,
  recurrenceRoundKey,
} from '../shared/timezone';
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
  templateId?: string;
  roundDate?: string;
  frequency?: RecurrenceFrequency;
  detachedFromRollover?: 1;
}
export interface ActiveTodoRecord extends TodoFields {
  status: typeof TodoStatus.active;
}
export interface CompletedTodoRecord extends TodoFields {
  status: typeof TodoStatus.complete;
  completedAt: string;
  completedBy: string;
}
export interface ArchivedTodoRecord extends TodoFields {
  status: typeof TodoStatus.archived;
  preArchiveStatus: typeof TodoStatus.active | typeof TodoStatus.complete;
  archivedAt: string;
  archivedBy: string;
  completedAt?: string;
  completedBy?: string;
}
export interface MissedTodoRecord extends TodoFields {
  status: typeof TodoStatus.missed;
  missedAt: string;
}
export interface SkippedTodoRecord extends TodoFields {
  status: typeof TodoStatus.skipped;
  skippedAt: string;
  skippedBy: string;
}
export type HistoryTodoRecord =
  CompletedTodoRecord | ArchivedTodoRecord | MissedTodoRecord | SkippedTodoRecord;
export type TodoRecord = ActiveTodoRecord | HistoryTodoRecord;
export interface RecurrenceTemplateRecord extends RecurrenceTemplateRecordLike {
  householdId: string;
  createdBy: string;
  createdAt: string;
  createdOn: string;
  creationReceiptId: string;
  updatedBy?: string;
  updatedAt?: string;
  retiredBy?: string;
}
export type EditRecurrenceTemplateResult =
  | { kind: 'updated'; template: RecurrenceTemplateRecord }
  | { kind: 'conflict'; template: RecurrenceTemplateRecord | null };
export type RetireRecurrenceTemplateResult = EditRecurrenceTemplateResult;
export interface RecurrenceTemplateCreateRequest extends CreateRecurrenceTemplateInput, Actor {
  householdId: string;
  idempotencyKey: string;
}
type RecurrenceTemplateReplay =
  { kind: 'replayed'; template: RecurrenceTemplateRecord } | { kind: 'idempotency-conflict' };
type RecurrenceTemplateCreateResult =
  | RecurrenceTemplateReplay
  | { kind: 'created'; template: RecurrenceTemplateRecord }
  | { kind: 'limit' }
  | { kind: 'conflict' };
export interface RecurrenceReconcileSummary {
  generated: number;
  missed: number;
  failures: number;
}
export interface LabelRecord extends TodoLabel {
  householdId: string;
  comparisonKey: string;
}
export type CreateLabelResult =
  | { kind: 'created'; label: LabelRecord }
  | { kind: 'duplicate' }
  | { kind: 'limit' }
  | { kind: 'conflict' };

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
function validStoredSchedule(frequency: unknown, weekday: unknown, dayOfMonth: unknown): boolean {
  return normalizeRecurrenceSchedule({ frequency, weekday, dayOfMonth }).ok;
}

function recordKey(householdId: string, sk: string): HouseholdStorageKey {
  return { pk: householdKey(householdId).pk, sk };
}
const TODO_PREFIX = 'TODO#';
const LABEL_PREFIX = 'LABEL#';
const TEMPLATE_PREFIX = 'RECURRENCE_TEMPLATE#';
const TEMPLATE_ASSIGNEE_PREFIX = 'RECURRENCE_TEMPLATE_ASSIGNEE#';
const TEMPLATE_ROUND_PREFIX = 'RECURRENCE_ROUND#';
const GLOBAL_ACTIVE_TEMPLATES_PK = 'RECURRENCE#ACTIVE_TEMPLATES';
const GLOBAL_ACTIVE_TEMPLATES_PREFIX = 'TEMPLATE#';
const GLOBAL_ROLLOVER_PK = 'RECURRENCE#ROLLOVER';
const GLOBAL_ROLLOVER_PREFIX = 'TODO#';
function templateKey(householdId: string, templateId: string) {
  requireInvariant(isTodoIdentifier(templateId));
  return recordKey(householdId, TEMPLATE_PREFIX + templateId);
}
function templateAssigneePrefix(memberId: string) {
  requireInvariant(isTodoIdentifier(memberId));
  return `${TEMPLATE_ASSIGNEE_PREFIX}${memberId}#`;
}
function templateAssigneeKey(householdId: string, memberId: string, templateId: string) {
  requireInvariant(isTodoIdentifier(templateId));
  return recordKey(householdId, `${templateAssigneePrefix(memberId)}${templateId}`);
}
function roundMarkerKey(
  householdId: string,
  templateId: string,
  frequency: RecurrenceFrequency,
  roundKey: string,
) {
  requireInvariant(
    isTodoIdentifier(templateId) &&
      isValidRecurrenceFrequency(frequency) &&
      isValidRecurrenceRoundKey(frequency, roundKey),
  );
  return recordKey(householdId, `${TEMPLATE_ROUND_PREFIX}${templateId}#${roundKey}`);
}
function roundPrefix(templateId: string) {
  requireInvariant(isTodoIdentifier(templateId));
  return `${TEMPLATE_ROUND_PREFIX}${templateId}#`;
}
function templateScheduleKey(householdId: string, templateId: string): HouseholdStorageKey {
  requireInvariant(isTodoIdentifier(householdId) && isTodoIdentifier(templateId));
  return {
    pk: GLOBAL_ACTIVE_TEMPLATES_PK,
    sk: `${GLOBAL_ACTIVE_TEMPLATES_PREFIX}${householdId}#${templateId}`,
  };
}
function rolloverIndexKey(householdId: string, todoId: string): HouseholdStorageKey {
  requireInvariant(isTodoIdentifier(householdId) && isTodoIdentifier(todoId));
  return { pk: GLOBAL_ROLLOVER_PK, sk: `${GLOBAL_ROLLOVER_PREFIX}${householdId}#${todoId}` };
}
function templateReceiptKey(householdId: string, receiptId: string) {
  requireInvariant(/^[a-f0-9]{64}$/.test(receiptId));
  return recordKey(householdId, `IDEMPOTENCY#RECURRENCE_TEMPLATE#${receiptId}`);
}
function resolveSchedule(
  input: Pick<CreateRecurrenceTemplateInput, 'frequency' | 'weekday' | 'dayOfMonth'>,
  existing?: ExistingRecurrenceSchedule,
): ResolvedRecurrenceSchedule {
  const normalized = normalizeRecurrenceSchedule(input, existing);
  requireInvariant(normalized.ok);
  return normalized.schedule;
}
function templateCreateReceipt(input: RecurrenceTemplateCreateRequest) {
  const schedule = resolveSchedule(input);
  const receiptId = digestInput(
    input.callerSub,
    RecurrenceApi.createTemplate,
    input.idempotencyKey,
  );
  const digest = digestInput(
    input.householdId,
    input.callerMemberId,
    input.title.trim(),
    input.assigneeMemberId,
    input.labelId ?? '',
    schedule.frequency,
    schedule.weekday === undefined ? '' : String(schedule.weekday),
    schedule.dayOfMonth === undefined ? '' : String(schedule.dayOfMonth),
    input.startsOn ?? '',
  );
  return { receiptId, digest, key: templateReceiptKey(input.householdId, receiptId) };
}
function auditKey(householdId: string, todoId: string) {
  requireInvariant(isTodoIdentifier(todoId));
  return recordKey(householdId, `AUDIT#TODO#${todoId}`);
}
function labelKey(householdId: string, labelId: string) {
  requireInvariant(isTodoIdentifier(labelId));
  return recordKey(householdId, LABEL_PREFIX + labelId);
}
function labelUniqueKey(householdId: string, comparisonKey: string) {
  requireInvariant(comparisonKey.length > 0);
  return recordKey(householdId, `LABEL_UNIQUE#${comparisonKey}`);
}
function labelSuggestionKey(householdId: string, comparisonKey: string, labelId: string) {
  requireInvariant(comparisonKey.length > 0 && isTodoIdentifier(labelId));
  return recordKey(householdId, `LABEL_SUGGEST#${comparisonKey}#${labelId}`);
}
function labelSuggestionPrefix(prefix: string) {
  return `LABEL_SUGGEST#${prefix}`;
}
function labelCountKey(householdId: string) {
  return recordKey(householdId, 'LABEL_COUNT');
}
function readLabelCount(row: HouseholdRecordValue | null): number {
  if (!row) return 0;
  const { count } = row;
  requireInvariant(
    typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      count <= MAX_HOUSEHOLD_LABELS,
  );
  return count;
}
function templateCountKey(householdId: string) {
  return recordKey(householdId, 'RECURRENCE_TEMPLATE_COUNT');
}
function readTemplateCount(row: HouseholdRecordValue | null): number {
  if (!row) return 0;
  const { count } = row;
  requireInvariant(
    typeof count === 'number' &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      count <= MAX_HOUSEHOLD_RECURRENCE_TEMPLATES,
  );
  return count;
}
export function historyPrefix(memberId?: string) {
  if (memberId === undefined) return 'HISTORY#TODO#ALL#';
  requireInvariant(isTodoIdentifier(memberId));
  return `HISTORY#TODO#MEMBER#${memberId}#`;
}
function outcomeInstant(todo: HistoryTodoRecord): string {
  switch (todo.status) {
    case TodoStatus.archived:
      return todo.archivedAt;
    case TodoStatus.complete:
      return todo.completedAt;
    case TodoStatus.missed:
      return todo.missedAt;
    case TodoStatus.skipped:
      return todo.skippedAt;
  }
}
function historyPosition(todo: HistoryTodoRecord) {
  const time = outcomeInstant(todo);
  // Invert milliseconds so ascending sort-key queries page newest first.
  return (Number.MAX_SAFE_INTEGER - Date.parse(time)).toString().padStart(16, '0');
}
export function historyKey(todo: HistoryTodoRecord, memberId?: string) {
  const descending = historyPosition(todo);
  return recordKey(todo.householdId, `${historyPrefix(memberId)}${descending}#${todo.todoId}`);
}
export function historyLabelPrefix(labelId: string, memberId?: string) {
  requireInvariant(isTodoIdentifier(labelId));
  if (memberId === undefined) return `HISTORY_LABEL#TODO#ALL#${labelId}#`;
  requireInvariant(isTodoIdentifier(memberId));
  return `HISTORY_LABEL#TODO#MEMBER#${labelId}#${memberId}#`;
}
export function historyLabelKey(todo: HistoryTodoRecord, memberId?: string) {
  requireInvariant(todo.labelId !== undefined);
  const descending = historyPosition(todo);
  return recordKey(
    todo.householdId,
    `${historyLabelPrefix(todo.labelId, memberId)}${descending}#${todo.todoId}`,
  );
}
function todoKey(householdId: string, todoId: string) {
  requireInvariant(isTodoIdentifier(todoId));
  return recordKey(householdId, TODO_PREFIX + todoId);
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
export function activeLabelPrefix(labelId: string, memberId?: string) {
  requireInvariant(isTodoIdentifier(labelId));
  const base = `ACTIVE_LABEL#TODO#${labelId}#`;
  if (memberId === undefined) return base;
  requireInvariant(isTodoIdentifier(memberId));
  return `${base}${memberId}#`;
}
export function activeLabelKey(todo: TodoFields) {
  requireInvariant(todo.labelId !== undefined);
  return recordKey(
    todo.householdId,
    `${activeLabelPrefix(todo.labelId, todo.assigneeMemberId)}${todo.createdAt}#${todo.todoId}`,
  );
}
const MOVED_ASSIGNMENT = 1;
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
    ...(input.labelId === undefined ? [] : [input.labelId]),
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
    archivedBy,
    archivedAt,
    preArchiveStatus,
    labelId,
    templateId,
    roundDate,
    frequency: storedFrequency,
    detachedFromRollover,
    missedAt,
    skippedAt,
    skippedBy,
  } = row;
  const generated = templateId !== undefined || roundDate !== undefined;
  const frequency = storedFrequency ?? RecurrenceFrequency.daily;
  requireInvariant(
    row.householdId === householdId &&
      row.pk === householdKey(householdId).pk &&
      isTodoIdentifier(todoId) &&
      isTodoIdentifier(assigneeMemberId) &&
      isValidTodoTitle(title) &&
      title.trim() === title &&
      (dueDate === undefined || isValidDueDate(dueDate)) &&
      (labelId === undefined || isTodoIdentifier(labelId)) &&
      (!generated
        ? storedFrequency === undefined
        : isTodoIdentifier(templateId) &&
          isValidRecurrenceFrequency(frequency) &&
          isValidRecurrenceRoundKey(frequency, roundDate) &&
          (detachedFromRollover === undefined || detachedFromRollover === 1)) &&
      typeof version === 'number' &&
      Number.isSafeInteger(version) &&
      version > 0 &&
      typeof createdBy === 'string' &&
      createdBy &&
      validInstant(createdAt),
  );
  const fields: TodoFields = {
    householdId,
    todoId,
    assigneeMemberId,
    title,
    version,
    createdBy,
    createdAt,
    ...(dueDate === undefined ? {} : { dueDate }),
    ...(labelId === undefined ? {} : { labelId }),
    ...(generated
      ? {
          templateId: templateId as string,
          roundDate: roundDate as string,
          frequency: frequency as RecurrenceFrequency,
        }
      : {}),
    ...(detachedFromRollover === 1 ? { detachedFromRollover: 1 as const } : {}),
  };
  if (status === TodoStatus.archived) {
    requireInvariant(
      typeof archivedBy === 'string' &&
        archivedBy &&
        validInstant(archivedAt) &&
        missedAt === undefined &&
        skippedAt === undefined &&
        skippedBy === undefined,
    );
    if (preArchiveStatus === TodoStatus.active) {
      requireInvariant(completedAt === undefined && completedBy === undefined);
      return { ...fields, status, archivedBy, archivedAt, preArchiveStatus };
    }
    requireInvariant(
      preArchiveStatus === TodoStatus.complete &&
        typeof completedBy === 'string' &&
        completedBy &&
        validInstant(completedAt),
    );
    return {
      ...fields,
      status,
      archivedBy,
      archivedAt,
      preArchiveStatus,
      completedBy,
      completedAt,
    };
  }
  requireInvariant(
    archivedAt === undefined && archivedBy === undefined && preArchiveStatus === undefined,
  );
  if (status === TodoStatus.active) {
    requireInvariant(
      completedAt === undefined &&
        completedBy === undefined &&
        missedAt === undefined &&
        skippedAt === undefined &&
        skippedBy === undefined,
    );
    return { ...fields, status };
  }
  if (status === TodoStatus.missed) {
    requireInvariant(
      generated &&
        detachedFromRollover !== 1 &&
        typeof missedAt === 'string' &&
        validInstant(missedAt) &&
        completedAt === undefined &&
        completedBy === undefined &&
        skippedAt === undefined &&
        skippedBy === undefined,
    );
    return { ...fields, status, missedAt };
  }
  if (status === TodoStatus.skipped) {
    requireInvariant(
      generated &&
        typeof skippedAt === 'string' &&
        validInstant(skippedAt) &&
        typeof skippedBy === 'string' &&
        skippedBy &&
        completedAt === undefined &&
        completedBy === undefined &&
        missedAt === undefined,
    );
    return { ...fields, status, skippedAt, skippedBy };
  }
  requireInvariant(
    status === TodoStatus.complete &&
      typeof completedBy === 'string' &&
      completedBy &&
      validInstant(completedAt) &&
      missedAt === undefined &&
      skippedAt === undefined &&
      skippedBy === undefined,
  );
  return { ...fields, status, completedAt, completedBy };
}

function readLabel(householdId: string, row: HouseholdRecordValue): LabelRecord {
  const { labelId, displayName, comparisonKey } = row;
  requireInvariant(
    row.householdId === householdId &&
      row.pk === householdKey(householdId).pk &&
      isTodoIdentifier(labelId) &&
      isValidTodoLabelName(displayName) &&
      displayName === normalizeTodoLabelName(displayName) &&
      typeof comparisonKey === 'string' &&
      comparisonKey === todoLabelComparisonKey(displayName),
  );
  return { householdId, labelId, displayName, comparisonKey };
}

function readTemplate(householdId: string, row: HouseholdRecordValue): RecurrenceTemplateRecord {
  const {
    templateId,
    title,
    assigneeMemberId,
    labelId,
    status,
    version,
    createdBy,
    createdAt,
    createdOn,
    startsOn,
    creationReceiptId,
    updatedBy,
    updatedAt,
    retiredBy,
    retiredAt,
    frequency: storedFrequency,
    weekday,
    dayOfMonth,
  } = row;
  const frequency = storedFrequency ?? RecurrenceFrequency.daily;
  requireInvariant(
    row.householdId === householdId &&
      row.pk === householdKey(householdId).pk &&
      isTodoIdentifier(templateId) &&
      isValidTodoTitle(title) &&
      title.trim() === title &&
      isTodoIdentifier(assigneeMemberId) &&
      (labelId === undefined || isTodoIdentifier(labelId)) &&
      validStoredSchedule(frequency, weekday, dayOfMonth) &&
      (status === RecurrenceTemplateStatus.active || status === RecurrenceTemplateStatus.retired) &&
      typeof version === 'number' &&
      Number.isSafeInteger(version) &&
      version > 0 &&
      typeof createdBy === 'string' &&
      createdBy &&
      validInstant(createdAt) &&
      isValidDueDate(createdOn) &&
      isValidDueDate(startsOn) &&
      typeof creationReceiptId === 'string' &&
      /^[a-f0-9]{64}$/.test(creationReceiptId),
  );
  if (status === RecurrenceTemplateStatus.retired) {
    requireInvariant(typeof retiredBy === 'string' && retiredBy && validInstant(retiredAt));
  } else {
    requireInvariant(retiredBy === undefined && retiredAt === undefined);
  }
  if (updatedBy !== undefined || updatedAt !== undefined)
    requireInvariant(typeof updatedBy === 'string' && updatedBy && validInstant(updatedAt));
  return {
    householdId,
    templateId,
    title,
    assigneeMemberId,
    ...(labelId === undefined ? {} : { labelId }),
    frequency: frequency as RecurrenceFrequency,
    ...(weekday === undefined ? {} : { weekday: weekday as number }),
    ...(dayOfMonth === undefined ? {} : { dayOfMonth: dayOfMonth as number }),
    status,
    version,
    createdBy,
    createdAt,
    createdOn,
    startsOn,
    creationReceiptId,
    ...(updatedBy === undefined ? {} : { updatedBy, updatedAt }),
    ...(retiredBy === undefined ? {} : { retiredBy, retiredAt }),
  };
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

function versionGuard({ status, version, assigneeMemberId }: TodoRecord) {
  return { status, version, assigneeMemberId };
}
function projectionKeys(todo: TodoRecord) {
  if (todo.status === TodoStatus.active) {
    return todo.labelId === undefined ? [activeKey(todo)] : [activeKey(todo), activeLabelKey(todo)];
  }
  const keys = [historyKey(todo), historyKey(todo, todo.assigneeMemberId)];
  if (todo.labelId !== undefined)
    keys.push(historyLabelKey(todo), historyLabelKey(todo, todo.assigneeMemberId));
  return keys;
}
// Replace overlapping keys in place (e.g. archive in the same millisecond as completion).
function projections(before: TodoRecord, after?: TodoRecord): ConditionalRecordWrite[] {
  const changes = new Map<string, ConditionalRecordWrite>();
  for (const key of projectionKeys(before)) {
    changes.set(key.sk, {
      key,
      expected: { todoId: before.todoId, version: before.version },
      delete: true,
    });
  }
  if (after)
    for (const key of projectionKeys(after)) {
      changes.set(key.sk, {
        key,
        expected: changes.get(key.sk)?.expected ?? { pk: undefined },
        put: { ...after },
      });
    }
  return [...changes.values()];
}
function applyLabel(next: TodoFields, labelId: string | null | undefined) {
  if (labelId === null) delete next.labelId;
  else if (labelId !== undefined) next.labelId = labelId;
}
function labelGuard(
  householdId: string,
  labelId: string | null | undefined,
): ConditionalRecordWrite[] {
  if (labelId === undefined || labelId === null) return [];
  return [{ key: labelKey(householdId, labelId), expected: { labelId } }];
}
function nextFields(todo: TodoRecord): TodoFields {
  const {
    todoId,
    householdId,
    createdAt,
    createdBy,
    title,
    dueDate,
    assigneeMemberId,
    labelId,
    version,
    templateId,
    roundDate,
    frequency,
    detachedFromRollover,
  } = todo;
  return {
    todoId,
    householdId,
    createdAt,
    createdBy,
    title,
    assigneeMemberId,
    version: version + 1,
    ...(dueDate === undefined ? {} : { dueDate }),
    ...(labelId === undefined ? {} : { labelId }),
    ...(templateId === undefined
      ? {}
      : {
          templateId,
          roundDate: roundDate as string,
          frequency: (frequency ?? RecurrenceFrequency.daily) as RecurrenceFrequency,
        }),
    ...(detachedFromRollover === 1 ? { detachedFromRollover: 1 as const } : {}),
  };
}
function isRolloverBound(todo: TodoRecord): todo is ActiveTodoRecord {
  return (
    todo.status === TodoStatus.active &&
    todo.templateId !== undefined &&
    todo.detachedFromRollover !== 1
  );
}
function rolloverRemovalGuard(todo: TodoRecord): ConditionalRecordWrite[] {
  if (!isRolloverBound(todo)) return [];
  return [
    {
      key: rolloverIndexKey(todo.householdId, todo.todoId),
      expected: {
        todoId: todo.todoId,
        templateId: todo.templateId as string,
        roundDate: todo.roundDate as string,
      },
      delete: true,
    },
  ];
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

  async getLabel(householdId: string, labelId: string): Promise<LabelRecord | null> {
    if (!isTodoIdentifier(labelId)) return null;
    const key = labelKey(householdId, labelId);
    const row = await this.store.read(key);
    if (!row) return null;
    requireInvariant(row.sk === key.sk && row.labelId === labelId);
    return readLabel(householdId, row);
  }

  private async findLabelByComparisonKey(
    householdId: string,
    comparisonKey: string,
  ): Promise<LabelRecord | null> {
    const unique = await this.store.read(labelUniqueKey(householdId, comparisonKey));
    if (!unique) return null;
    requireInvariant(
      unique.householdId === householdId &&
        unique.comparisonKey === comparisonKey &&
        isTodoIdentifier(unique.labelId),
    );
    return this.getLabel(householdId, unique.labelId);
  }

  async listLabels(householdId: string): Promise<LabelRecord[]> {
    requireInvariant(this.store.query);
    const rows = await this.store.query(householdKey(householdId).pk, LABEL_PREFIX, {
      limit: MAX_HOUSEHOLD_LABELS,
    });
    const labels = rows.map((row) => readLabel(householdId, row));
    return labels.sort(
      (a, b) =>
        a.comparisonKey.localeCompare(b.comparisonKey) || a.labelId.localeCompare(b.labelId),
    );
  }

  async suggestLabels(householdId: string, prefix: string): Promise<LabelRecord[]> {
    requireInvariant(this.store.query);
    const normalizedPrefix = normalizeTodoLabelName(prefix).toLowerCase();
    requireInvariant([...normalizedPrefix].length <= 40);
    const rows = await this.store.query(
      householdKey(householdId).pk,
      labelSuggestionPrefix(normalizedPrefix),
      { limit: MAX_TODO_LABEL_SUGGESTIONS },
    );
    const labels = rows.map((row) => {
      const label = readLabel(householdId, row);
      requireInvariant(label.comparisonKey.startsWith(normalizedPrefix));
      return label;
    });
    return labels.sort(
      (a, b) =>
        a.comparisonKey.localeCompare(b.comparisonKey) || a.labelId.localeCompare(b.labelId),
    );
  }

  async createLabel(householdId: string, displayName: string): Promise<CreateLabelResult> {
    requireInvariant(
      isValidTodoLabelName(displayName) && displayName === normalizeTodoLabelName(displayName),
    );
    const comparisonKey = todoLabelComparisonKey(displayName);
    const countKey = labelCountKey(householdId);
    const absent = { pk: undefined };
    for (let attempt = 0; attempt < 3; attempt++) {
      const [existing, countRow] = await Promise.all([
        this.findLabelByComparisonKey(householdId, comparisonKey),
        this.store.read(countKey),
      ]);
      if (existing) return { kind: 'duplicate' };
      const count = readLabelCount(countRow);
      if (count >= MAX_HOUSEHOLD_LABELS) return { kind: 'limit' };
      const label: LabelRecord = {
        householdId,
        labelId: this.id(),
        displayName,
        comparisonKey,
      };
      const value = {
        householdId,
        labelId: label.labelId,
        displayName: label.displayName,
        comparisonKey: label.comparisonKey,
      };
      const countWrite: ConditionalRecordWrite = countRow
        ? { key: countKey, expected: { count }, set: { count: count + 1 } }
        : { key: countKey, expected: absent, put: { count: 1 } };
      const created = await writeTodo(this.store, [
        { key: labelKey(householdId, label.labelId), expected: absent, put: value },
        { key: labelUniqueKey(householdId, comparisonKey), expected: absent, put: value },
        {
          key: labelSuggestionKey(householdId, comparisonKey, label.labelId),
          expected: absent,
          put: value,
        },
        countWrite,
      ]);
      if (created) return { kind: 'created', label };
    }
    if (await this.findLabelByComparisonKey(householdId, comparisonKey))
      return { kind: 'duplicate' };
    if (readLabelCount(await this.store.read(countKey)) >= MAX_HOUSEHOLD_LABELS)
      return { kind: 'limit' };
    return { kind: 'conflict' };
  }

  async labelUsedByMember(
    householdId: string,
    memberId: string,
    labelId: string,
  ): Promise<boolean> {
    requireInvariant(this.store.query);
    requireInvariant(isTodoIdentifier(memberId) && isTodoIdentifier(labelId));
    const pk = householdKey(householdId).pk;
    const [active, history] = await Promise.all([
      this.store.query(pk, activeLabelPrefix(labelId, memberId), { limit: 1 }),
      this.store.query(pk, historyLabelPrefix(labelId, memberId), { limit: 1 }),
    ]);
    return active.length > 0 || history.length > 0;
  }

  async listActive(
    householdId: string,
    assigneeMemberId?: string,
    page?: QueryPage,
    labelId?: string,
  ): Promise<ActiveTodoRecord[]> {
    requireInvariant(this.store.query);
    if (labelId !== undefined) requireInvariant(isTodoIdentifier(labelId));
    const prefix =
      labelId === undefined
        ? activePrefix(assigneeMemberId)
        : activeLabelPrefix(labelId, assigneeMemberId);
    if (page)
      requireInvariant(
        Number.isSafeInteger(page.limit) &&
          page.limit > 0 &&
          (page.after === undefined || page.after.startsWith(prefix)),
      );
    const rows = await this.store.query(householdKey(householdId).pk, prefix, page);
    return rows.map((row) => {
      const todo = readTodo(householdId, row);
      const expected = labelId === undefined ? activeKey(todo).sk : activeLabelKey(todo).sk;
      requireInvariant(
        todo.status === TodoStatus.active &&
          row.sk === expected &&
          (labelId === undefined || todo.labelId === labelId) &&
          (assigneeMemberId === undefined || todo.assigneeMemberId === assigneeMemberId),
      );
      return todo;
    });
  }

  async listHistory(
    householdId: string,
    assigneeMemberId?: string,
    page?: QueryPage,
    labelId?: string,
  ): Promise<HistoryTodoRecord[]> {
    requireInvariant(this.store.query);
    if (labelId !== undefined) requireInvariant(isTodoIdentifier(labelId));
    const prefix =
      labelId === undefined
        ? historyPrefix(assigneeMemberId)
        : historyLabelPrefix(labelId, assigneeMemberId);
    if (page)
      requireInvariant(
        Number.isSafeInteger(page.limit) &&
          page.limit > 0 &&
          (page.after === undefined || page.after.startsWith(prefix)),
      );
    const rows = await this.store.query(householdKey(householdId).pk, prefix, page);
    return rows.map((row) => {
      const todo = readTodo(householdId, row);
      requireInvariant(todo.status !== TodoStatus.active);
      const expected =
        labelId === undefined
          ? historyKey(todo, assigneeMemberId).sk
          : historyLabelKey(todo, assigneeMemberId).sk;
      requireInvariant(
        row.sk === expected &&
          (labelId === undefined || todo.labelId === labelId) &&
          (assigneeMemberId === undefined || todo.assigneeMemberId === assigneeMemberId),
      );
      return todo;
    });
  }
  async getTemplate(
    householdId: string,
    templateId: string,
  ): Promise<RecurrenceTemplateRecord | null> {
    if (!isTodoIdentifier(templateId)) return null;
    const key = templateKey(householdId, templateId);
    const row = await this.store.read(key);
    if (!row) return null;
    requireInvariant(row.sk === key.sk && row.templateId === templateId);
    return readTemplate(householdId, row);
  }

  async listTemplates(householdId: string): Promise<RecurrenceTemplateRecord[]> {
    requireInvariant(this.store.query);
    const rows = await this.store.query(householdKey(householdId).pk, TEMPLATE_PREFIX);
    const templates = rows.map((row) => readTemplate(householdId, row));
    return templates.sort((left, right) => {
      if (left.status !== right.status)
        return left.status === RecurrenceTemplateStatus.active ? -1 : 1;
      return (
        left.title.localeCompare(right.title) || left.templateId.localeCompare(right.templateId)
      );
    });
  }

  private async householdTimezone(householdId: string): Promise<string | null> {
    const household = await this.store.read(householdKey(householdId));
    if (
      !household ||
      household.householdId !== householdId ||
      typeof household.timezone !== 'string' ||
      !household.timezone
    )
      return null;
    return household.timezone;
  }

  async findTemplateCreateReplay(
    input: RecurrenceTemplateCreateRequest,
  ): Promise<RecurrenceTemplateReplay | null> {
    const { key, digest } = templateCreateReceipt(input);
    const receipt = await this.store.read(key);
    if (!receipt) return null;
    requireInvariant(receipt.pk === key.pk && receipt.sk === key.sk);
    if (receipt.templateId === undefined && receipt.digest === undefined)
      return { kind: 'idempotency-conflict' };
    requireInvariant(isTodoIdentifier(receipt.templateId));
    if (receipt.digest !== digest) return { kind: 'idempotency-conflict' };
    const template = await this.getTemplate(input.householdId, receipt.templateId);
    if (!template) return { kind: 'idempotency-conflict' };
    requireInvariant(template.createdBy === input.callerSub);
    return { kind: 'replayed', template };
  }

  async createTemplate(
    input: RecurrenceTemplateCreateRequest,
  ): Promise<RecurrenceTemplateCreateResult> {
    const { householdId, assigneeMemberId } = input;
    requireInvariant(
      isTodoIdentifier(assigneeMemberId) &&
        isValidTodoTitle(input.title) &&
        (input.labelId === undefined || isTodoIdentifier(input.labelId)) &&
        (input.startsOn === undefined || isValidDueDate(input.startsOn)),
    );
    const schedule = resolveSchedule(input);
    const timezone = await this.householdTimezone(householdId);
    if (!timezone) return { kind: 'conflict' };
    const createdAt = this.now();
    const createdOn = householdLocalDate(createdAt, timezone);
    const startsOn = resolveRecurrenceStartDate(schedule.frequency, input.startsOn, createdOn);
    const { receiptId, key, digest } = templateCreateReceipt(input);
    const template: RecurrenceTemplateRecord = {
      householdId,
      templateId: this.id(),
      title: input.title.trim(),
      assigneeMemberId,
      ...(input.labelId === undefined ? {} : { labelId: input.labelId }),
      ...schedule,
      status: RecurrenceTemplateStatus.active,
      version: 1,
      createdBy: input.callerSub,
      createdAt: createdAt.toISOString(),
      createdOn,
      startsOn,
      creationReceiptId: receiptId,
    };
    const absent = { pk: undefined };
    const countKey = templateCountKey(householdId);
    for (let attempt = 0; attempt < 3; attempt++) {
      const countRow = await this.store.read(countKey);
      const count = readTemplateCount(countRow);
      if (count >= MAX_HOUSEHOLD_RECURRENCE_TEMPLATES) return { kind: 'limit' };
      const countWrite: ConditionalRecordWrite = countRow
        ? { key: countKey, expected: { count }, set: { count: count + 1 } }
        : { key: countKey, expected: absent, put: { count: 1 } };
      const writes: ConditionalRecordWrite[] = [
        ...activeMemberGuards(householdId, assigneeMemberId, input),
        {
          key: templateKey(householdId, template.templateId),
          expected: absent,
          put: { ...template },
        },
        {
          key: templateAssigneeKey(householdId, assigneeMemberId, template.templateId),
          expected: absent,
          put: { templateId: template.templateId, householdId, assigneeMemberId },
        },
        {
          key: templateScheduleKey(householdId, template.templateId),
          expected: absent,
          put: { householdId, templateId: template.templateId },
        },
        { key, expected: absent, put: { templateId: template.templateId, digest } },
        ...labelGuard(householdId, template.labelId),
        countWrite,
      ];
      if (await writeTodo(this.store, writes)) return { kind: 'created', template };
      const replay = await this.findTemplateCreateReplay(input);
      if (replay) return replay;
    }
    if (readTemplateCount(await this.store.read(countKey)) >= MAX_HOUSEHOLD_RECURRENCE_TEMPLATES)
      return { kind: 'limit' };
    return { kind: 'conflict' };
  }

  async editTemplate(
    actor: Actor & {
      template: RecurrenceTemplateRecord;
      input: EditRecurrenceTemplateInput;
    },
  ): Promise<EditRecurrenceTemplateResult> {
    const { template, input } = actor;
    const { title, assigneeMemberId, labelId } = input;
    requireInvariant(
      template.status === RecurrenceTemplateStatus.active &&
        isValidTodoTitle(title) &&
        isTodoIdentifier(assigneeMemberId) &&
        (labelId === undefined || labelId === null || isTodoIdentifier(labelId)) &&
        (input.startsOn === undefined || isValidDueDate(input.startsOn)),
    );
    const schedule = resolveSchedule(input, template);
    const now = this.now();
    let nextStartsOn: string | undefined;
    const requestedStart = input.startsOn;
    const startChanged = requestedStart !== undefined && requestedStart !== template.startsOn;
    if (startChanged || schedule.frequency !== template.frequency) {
      const timezone = await this.householdTimezone(template.householdId);
      if (!timezone)
        return {
          kind: 'conflict',
          template: await this.getTemplate(template.householdId, template.templateId),
        };
      nextStartsOn = resolveRecurrenceStartDate(
        schedule.frequency,
        startChanged ? requestedStart : undefined,
        householdLocalDate(now, timezone),
      );
    }
    const next: RecurrenceTemplateRecord = {
      ...template,
      title: title.trim(),
      assigneeMemberId,
      ...schedule,
      ...(nextStartsOn === undefined ? {} : { startsOn: nextStartsOn }),
      status: RecurrenceTemplateStatus.active,
      version: template.version + 1,
      updatedBy: actor.callerSub,
      updatedAt: now.toISOString(),
    };
    delete next.weekday;
    delete next.dayOfMonth;
    if (schedule.weekday !== undefined) next.weekday = schedule.weekday;
    if (schedule.dayOfMonth !== undefined) next.dayOfMonth = schedule.dayOfMonth;
    if (labelId === null) delete next.labelId;
    else if (labelId !== undefined) next.labelId = labelId;
    const writes: ConditionalRecordWrite[] = [
      ...activeMemberGuards(template.householdId, template.assigneeMemberId, actor),
    ];
    if (assigneeMemberId !== template.assigneeMemberId) {
      const oldIndex = templateAssigneeKey(
        template.householdId,
        template.assigneeMemberId,
        template.templateId,
      );
      const old = await this.store.read(oldIndex);
      if (!old || old.templateId !== template.templateId)
        return {
          kind: 'conflict',
          template: await this.getTemplate(template.householdId, template.templateId),
        };
      if (assigneeMemberId !== actor.callerMemberId) {
        writes.push({
          key: householdMemberKey(template.householdId, assigneeMemberId),
          expected: {
            activationState: MembershipActivationState.active,
            memberId: assigneeMemberId,
          },
        });
      }
      writes.push(
        {
          key: oldIndex,
          expected: {
            templateId: template.templateId,
            assigneeMemberId: template.assigneeMemberId,
          },
          delete: true,
        },
        {
          key: templateAssigneeKey(template.householdId, assigneeMemberId, template.templateId),
          expected: { pk: undefined },
          put: {
            templateId: template.templateId,
            householdId: template.householdId,
            assigneeMemberId,
          },
        },
      );
    }
    writes.push(...labelGuard(template.householdId, labelId), {
      key: templateKey(template.householdId, template.templateId),
      expected: {
        version: template.version,
        status: template.status,
        assigneeMemberId: template.assigneeMemberId,
      },
      put: { ...next },
    });
    if (!(await writeTodo(this.store, writes)))
      return {
        kind: 'conflict',
        template: await this.getTemplate(template.householdId, template.templateId),
      };
    return { kind: 'updated', template: next };
  }

  async retireTemplate(
    actor: Actor & { template: RecurrenceTemplateRecord },
  ): Promise<RetireRecurrenceTemplateResult> {
    const { template } = actor;
    requireInvariant(template.status === RecurrenceTemplateStatus.active);
    const next: RecurrenceTemplateRecord = {
      ...template,
      status: RecurrenceTemplateStatus.retired,
      version: template.version + 1,
      retiredBy: actor.callerSub,
      retiredAt: this.now().toISOString(),
    };
    const writes: ConditionalRecordWrite[] = [
      ...activeMemberGuards(template.householdId, template.assigneeMemberId, actor),
      {
        key: templateKey(template.householdId, template.templateId),
        expected: {
          version: template.version,
          status: template.status,
          assigneeMemberId: template.assigneeMemberId,
        },
        put: { ...next },
      },
      {
        key: templateScheduleKey(template.householdId, template.templateId),
        expected: { templateId: template.templateId },
        delete: true,
      },
    ];
    if (!(await writeTodo(this.store, writes)))
      return {
        kind: 'conflict',
        template: await this.getTemplate(template.householdId, template.templateId),
      };
    return { kind: 'updated', template: next };
  }

  private parseGlobalRow(row: HouseholdRecordValue): {
    householdId: string;
    templateId: string;
    todoId: string;
    roundDate: string;
    frequency?: RecurrenceFrequency;
  } {
    const { householdId, templateId, todoId, roundDate, frequency: storedFrequency } = row;
    requireInvariant(isTodoIdentifier(householdId) && isTodoIdentifier(templateId));
    if (roundDate === undefined) {
      requireInvariant(todoId === undefined && storedFrequency === undefined);
      return { householdId, templateId, todoId: '', roundDate: '' };
    }
    const frequency = storedFrequency ?? RecurrenceFrequency.daily;
    requireInvariant(
      todoId !== undefined &&
        isTodoIdentifier(todoId) &&
        isValidRecurrenceFrequency(frequency) &&
        isValidRecurrenceRoundKey(frequency, roundDate),
    );
    return {
      householdId,
      templateId,
      todoId,
      roundDate,
      frequency: frequency as RecurrenceFrequency,
    };
  }

  private async cleanupStaleRollover(
    householdId: string,
    todoId: string,
    templateId: string,
    roundDate: string,
  ): Promise<void> {
    try {
      await writeTodo(this.store, [
        {
          key: rolloverIndexKey(householdId, todoId),
          expected: { todoId, templateId, roundDate },
          delete: true,
        },
      ]);
    } catch {
      /* A later reconciliation or child removal retries cleanup. */
    }
  }

  /** Creates only the current household-local round; elapsed periods are never backfilled. */
  async reconcileRecurrence(at = this.now()): Promise<RecurrenceReconcileSummary> {
    requireInvariant(this.store.query);
    const [templateRows, rolloverRows] = await Promise.all([
      this.store.query(GLOBAL_ACTIVE_TEMPLATES_PK, GLOBAL_ACTIVE_TEMPLATES_PREFIX),
      this.store.query(GLOBAL_ROLLOVER_PK, GLOBAL_ROLLOVER_PREFIX),
    ]);
    const timezoneCache = new Map<string, string | null>();
    const timezoneFor = async (householdId: string) => {
      if (!timezoneCache.has(householdId))
        timezoneCache.set(householdId, await this.householdTimezone(householdId));
      return timezoneCache.get(householdId) ?? null;
    };
    let generated = 0;
    let missed = 0;
    let failures = 0;
    for (const row of rolloverRows) {
      try {
        const entry = this.parseGlobalRow(row);
        requireInvariant(entry.todoId && entry.roundDate);
        const timezone = await timezoneFor(entry.householdId);
        if (!timezone) {
          failures++;
          continue;
        }
        const today = householdLocalDate(at, timezone);
        const todo = await this.get(entry.householdId, entry.todoId);
        if (
          !todo ||
          !isRolloverBound(todo) ||
          todo.templateId !== entry.templateId ||
          todo.roundDate !== entry.roundDate
        ) {
          await this.cleanupStaleRollover(
            entry.householdId,
            entry.todoId,
            entry.templateId,
            entry.roundDate,
          );
          continue;
        }
        requireInvariant(todo.frequency === entry.frequency);
        if (
          !recurrencePeriodEnded(
            todo.frequency ?? RecurrenceFrequency.daily,
            todo.roundDate as string,
            today,
          )
        )
          continue;
        const missedRecord: MissedTodoRecord = {
          ...nextFields(todo),
          status: TodoStatus.missed,
          missedAt: at.toISOString(),
        };
        const outcome = await writeTodo(this.store, [
          {
            key: todoKey(entry.householdId, todo.todoId),
            expected: {
              status: TodoStatus.active,
              version: todo.version,
              assigneeMemberId: todo.assigneeMemberId,
              templateId: todo.templateId,
              roundDate: todo.roundDate,
            },
            put: { ...missedRecord },
          },
          ...projections(todo, missedRecord),
          ...rolloverRemovalGuard(todo),
        ]);
        if (outcome) {
          missed++;
          continue;
        }
        const current = await this.get(entry.householdId, todo.todoId);
        if (!current || !isRolloverBound(current))
          await this.cleanupStaleRollover(
            entry.householdId,
            entry.todoId,
            entry.templateId,
            entry.roundDate,
          );
        else failures++;
      } catch {
        failures++;
      }
    }
    for (const row of templateRows) {
      try {
        const entry = this.parseGlobalRow(row);
        const timezone = await timezoneFor(entry.householdId);
        if (!timezone) {
          failures++;
          continue;
        }
        const today = householdLocalDate(at, timezone);
        const template = await this.getTemplate(entry.householdId, entry.templateId);
        if (!template || template.status !== RecurrenceTemplateStatus.active) continue;
        if (today < template.startsOn) continue;
        const roundKeyValue = recurrenceRoundKey(template.frequency, today);
        const markerKey = roundMarkerKey(
          entry.householdId,
          template.templateId,
          template.frequency,
          roundKeyValue,
        );
        const existing = await this.store.read(markerKey);
        if (existing) {
          requireInvariant(
            isTodoIdentifier(existing.todoId) &&
              existing.templateId === template.templateId &&
              existing.roundDate === roundKeyValue &&
              (existing.frequency ?? RecurrenceFrequency.daily) === template.frequency,
          );
          continue;
        }
        const createdAt = at.toISOString();
        const todo: ActiveTodoRecord = {
          householdId: entry.householdId,
          assigneeMemberId: template.assigneeMemberId,
          todoId: this.id(),
          title: template.title,
          ...(template.labelId === undefined ? {} : { labelId: template.labelId }),
          dueDate: recurrenceDueDate(template.frequency, roundKeyValue, template),
          status: TodoStatus.active,
          version: 1,
          createdBy: RECURRENCE_SYSTEM_ACTOR,
          createdAt,
          templateId: template.templateId,
          roundDate: roundKeyValue,
          frequency: template.frequency,
        };
        const absent = { pk: undefined };
        const writes: ConditionalRecordWrite[] = [
          {
            key: householdMemberKey(entry.householdId, template.assigneeMemberId),
            expected: {
              activationState: MembershipActivationState.active,
              memberId: template.assigneeMemberId,
            },
          },
          {
            key: markerKey,
            expected: absent,
            put: {
              householdId: entry.householdId,
              templateId: template.templateId,
              frequency: template.frequency,
              roundDate: roundKeyValue,
              todoId: todo.todoId,
            },
          },
          { key: todoKey(entry.householdId, todo.todoId), expected: absent, put: { ...todo } },
          { key: activeKey(todo), expected: absent, put: { ...todo } },
          { key: assignmentKey(todo), expected: absent, put: { todoId: todo.todoId } },
          {
            key: rolloverIndexKey(entry.householdId, todo.todoId),
            expected: absent,
            put: {
              householdId: entry.householdId,
              todoId: todo.todoId,
              templateId: template.templateId,
              frequency: template.frequency,
              roundDate: roundKeyValue,
            },
          },
        ];
        if (todo.labelId !== undefined) {
          writes.push(...labelGuard(entry.householdId, todo.labelId), {
            key: activeLabelKey(todo),
            expected: absent,
            put: { ...todo },
          });
        }
        if (await writeTodo(this.store, writes)) {
          generated++;
          continue;
        }
        const winningMarker = await this.store.read(markerKey);
        if (winningMarker && isTodoIdentifier(winningMarker.todoId)) continue;
        const assignee = await this.store.read(
          householdMemberKey(entry.householdId, template.assigneeMemberId),
        );
        const labelPresent =
          template.labelId === undefined ||
          (await this.store.read(labelKey(entry.householdId, template.labelId))) !== null;
        if (
          !assignee ||
          assignee.activationState !== MembershipActivationState.active ||
          !labelPresent
        )
          continue;
        failures++;
      } catch {
        failures++;
      }
    }
    return { generated, missed, failures };
  }

  /** Backward-compatible daily alias; reconciliation covers every cadence. */
  async reconcileDailyRecurrence(at = this.now()): Promise<RecurrenceReconcileSummary> {
    return this.reconcileRecurrence(at);
  }

  async findCreateReplay(input: TodoCreateRequest): Promise<CreateReplay | null> {
    const { key, digest } = createReceipt(input);
    const receipt = await this.store.read(key);
    if (!receipt) return null;
    requireInvariant(receipt.pk === key.pk && receipt.sk === key.sk);
    if (receipt.todoId === undefined && receipt.digest === undefined)
      return { kind: 'idempotency-conflict' };
    requireInvariant(isTodoIdentifier(receipt.todoId));
    if (receipt.digest !== digest) return { kind: 'idempotency-conflict' };
    const todo = await this.get(input.householdId, receipt.todoId);
    // Bind retries to the original digest. Edits may have changed all three input fields.
    if (!todo) return { kind: 'idempotency-conflict' };
    requireInvariant(todo.createdBy === input.callerSub);
    return { kind: 'replayed', todo };
  }

  async create(input: TodoCreateRequest): Promise<CreateResult> {
    const { householdId, assigneeMemberId, dueDate } = input;
    requireInvariant(
      isTodoIdentifier(assigneeMemberId) &&
        isValidTodoTitle(input.title) &&
        (dueDate === undefined || isValidDueDate(dueDate)) &&
        (input.labelId === undefined || isTodoIdentifier(input.labelId)),
    );
    const { receiptId, key, digest } = createReceipt(input);
    const todo: ActiveTodoRecord = {
      householdId,
      assigneeMemberId,
      todoId: this.id(),
      title: input.title.trim(),
      ...(dueDate === undefined ? {} : { dueDate }),
      ...(input.labelId === undefined ? {} : { labelId: input.labelId }),
      status: TodoStatus.active,
      version: 1,
      createdBy: input.callerSub,
      createdAt: this.now().toISOString(),
    };
    const { todoId } = todo;
    const absent = { pk: undefined };
    const writes: ConditionalRecordWrite[] = [
      ...activeMemberGuards(householdId, assigneeMemberId, input),
      { key: todoKey(householdId, todoId), expected: absent, put: { ...todo } },
      { key: activeKey(todo), expected: absent, put: { ...todo } },
      { key: assignmentKey(todo), expected: absent, put: { todoId, receiptId } },
      { key, expected: absent, put: { todoId, digest } },
    ];
    if (todo.labelId !== undefined) {
      writes.push(...labelGuard(householdId, todo.labelId), {
        key: activeLabelKey(todo),
        expected: absent,
        put: { ...todo },
      });
    }
    const created = await writeTodo(this.store, writes);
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
      ...projections(todo, { ...todo, ...transition }),
      ...rolloverRemovalGuard(todo),
    ]);
    if (!completed) return null;
    return { ...todo, ...transition };
  }
  private async replace<T extends TodoRecord>(
    actor: Actor,
    before: TodoRecord,
    after: T,
    extraGuards: ConditionalRecordWrite[] = [],
  ): Promise<T | null> {
    const { householdId, todoId, assigneeMemberId } = before;
    const writes = [...activeMemberGuards(householdId, assigneeMemberId, actor), ...extraGuards];
    if (after.assigneeMemberId !== assigneeMemberId) {
      const assignment = await this.store.read(assignmentKey(before));
      if (
        !assignment ||
        assignment.todoId !== todoId ||
        (assignment.receiptId !== undefined && typeof assignment.receiptId !== 'string')
      )
        return null;
      const receiptId = typeof assignment.receiptId === 'string' ? assignment.receiptId : undefined;
      if (after.assigneeMemberId !== actor.callerMemberId) {
        writes.push({
          key: householdMemberKey(householdId, after.assigneeMemberId),
          expected: {
            activationState: MembershipActivationState.active,
            memberId: after.assigneeMemberId,
          },
        });
      }
      const expected = { todoId, ...(receiptId === undefined ? {} : { receiptId }) };
      writes.push(
        { key: assignmentKey(before), expected, delete: true },
        {
          key: assignmentKey(after),
          expected: { pk: undefined },
          put: {
            todoId,
            ...(receiptId === undefined ? {} : { receiptId }),
            moved: MOVED_ASSIGNMENT,
          },
        },
      );
    }
    if (isRolloverBound(before) && !isRolloverBound(after))
      writes.push(...rolloverRemovalGuard(before));
    writes.push(
      { key: todoKey(householdId, todoId), expected: versionGuard(before), put: { ...after } },
      ...projections(before, after),
    );
    if (!(await writeTodo(this.store, writes))) return null;
    return after;
  }
  async edit(
    actor: Actor & { todo: ActiveTodoRecord; input: EditTodoInput },
  ): Promise<ActiveTodoRecord | null> {
    const {
      todo,
      input: { title, dueDate, assigneeMemberId, labelId },
    } = actor;
    requireInvariant(
      todo.status === TodoStatus.active &&
        isValidTodoTitle(title) &&
        isTodoIdentifier(assigneeMemberId) &&
        (dueDate === undefined || isValidDueDate(dueDate)) &&
        (labelId === undefined || labelId === null || isTodoIdentifier(labelId)),
    );
    const next = nextFields(todo);
    if (dueDate === undefined) delete next.dueDate;
    else next.dueDate = dueDate;
    applyLabel(next, labelId);
    const dueDateChanged = (dueDate ?? undefined) !== todo.dueDate;
    if (todo.templateId !== undefined && dueDateChanged) next.detachedFromRollover = 1;
    const guards = labelGuard(todo.householdId, labelId);
    return this.replace(
      actor,
      todo,
      {
        ...next,
        status: TodoStatus.active,
        title: title.trim(),
        assigneeMemberId,
      },
      guards,
    );
  }

  async setLabel(
    actor: Actor & { todo: TodoRecord; labelId: string | null },
  ): Promise<ActiveTodoRecord | CompletedTodoRecord | null> {
    const { todo, labelId } = actor;
    requireInvariant(
      (todo.status === TodoStatus.active || todo.status === TodoStatus.complete) &&
        (labelId === null || isTodoIdentifier(labelId)),
    );
    const next = nextFields(todo);
    applyLabel(next, labelId);
    const guards = labelGuard(todo.householdId, labelId);
    if (todo.status === TodoStatus.active)
      return this.replace(actor, todo, { ...next, status: TodoStatus.active }, guards);
    return this.replace(
      actor,
      todo,
      {
        ...next,
        status: TodoStatus.complete,
        completedAt: todo.completedAt,
        completedBy: todo.completedBy,
      },
      guards,
    );
  }
  async archive(
    actor: Actor & { todo: TodoRecord },
  ): Promise<ArchivedTodoRecord | SkippedTodoRecord | null> {
    const { todo } = actor;
    requireInvariant(todo.status === TodoStatus.active || todo.status === TodoStatus.complete);
    if (todo.templateId !== undefined && todo.status === TodoStatus.active) {
      const next = nextFields(todo);
      const skipped: SkippedTodoRecord = {
        ...next,
        status: TodoStatus.skipped,
        skippedAt: this.now().toISOString(),
        skippedBy: actor.callerSub,
      };
      return this.replace(actor, todo, skipped);
    }
    if (todo.status === TodoStatus.complete)
      return this.replace(actor, todo, {
        ...nextFields(todo),
        status: TodoStatus.archived,
        preArchiveStatus: todo.status,
        archivedAt: this.now().toISOString(),
        archivedBy: actor.callerSub,
        completedAt: todo.completedAt,
        completedBy: todo.completedBy,
      });
    return this.replace(actor, todo, {
      ...todo,
      version: todo.version + 1,
      status: TodoStatus.archived,
      preArchiveStatus: todo.status,
      archivedAt: this.now().toISOString(),
      archivedBy: actor.callerSub,
    });
  }
  async restore(
    actor: Actor & { todo: TodoRecord },
  ): Promise<ActiveTodoRecord | CompletedTodoRecord | null> {
    const { todo } = actor;
    requireInvariant(todo.status === TodoStatus.archived);
    if (todo.preArchiveStatus === TodoStatus.complete) {
      requireInvariant(todo.completedAt && todo.completedBy);
      return this.replace(actor, todo, {
        ...nextFields(todo),
        status: TodoStatus.complete,
        completedAt: todo.completedAt,
        completedBy: todo.completedBy,
      });
    }
    return this.replace(actor, todo, { ...nextFields(todo), status: TodoStatus.active });
  }
  async reopen(actor: Actor & { todo: TodoRecord }): Promise<ActiveTodoRecord | null> {
    const { todo } = actor;
    requireInvariant(todo.status === TodoStatus.complete);
    const next = nextFields(todo);
    if (todo.templateId !== undefined) next.detachedFromRollover = 1;
    return this.replace(actor, todo, { ...next, status: TodoStatus.active });
  }
  async missedCorrect(
    actor: Actor & { todo: MissedTodoRecord },
  ): Promise<CompletedTodoRecord | null> {
    const { todo } = actor;
    requireInvariant(todo.status === TodoStatus.missed);
    const completed: CompletedTodoRecord = {
      ...nextFields(todo),
      status: TodoStatus.complete,
      completedAt: this.now().toISOString(),
      completedBy: actor.callerSub,
    };
    return this.replace(actor, todo, completed);
  }
  async delete(actor: Actor & { todo: TodoRecord }): Promise<boolean> {
    const { todo } = actor;
    const { householdId, todoId, assigneeMemberId } = todo;
    const deletedAt = this.now().toISOString();
    return writeTodo(this.store, [
      ...activeMemberGuards(householdId, assigneeMemberId, actor),
      { key: todoKey(householdId, todoId), expected: versionGuard(todo), delete: true },
      ...projections(todo),
      ...rolloverRemovalGuard(todo),
      {
        key: auditKey(householdId, todoId),
        expected: { pk: undefined },
        put: { ...todo, deletedBy: actor.callerSub, deletedAt },
      },
      { key: assignmentKey(todo), expected: { todoId, deletedAt: undefined }, set: { deletedAt } },
    ]);
  }
}

function removalGuard({
  householdId,
  target: { memberId, sub },
  owner,
}: ChildRemovalContext): ConditionalRecordWrite {
  return {
    key: membershipLookupKey(sub),
    expected: {
      householdId,
      memberId,
      activationState: MembershipActivationState.inactive,
      removalOwner: owner,
    },
  };
}
// After reassignment, the original assignee may still be active. A key-only Put spends
// the original request without retaining any Todo, payload digest or child fields.
function purgeReceipt(
  householdId: string,
  receiptId: string | undefined,
  todoId: string,
  moved: number | undefined,
): ConditionalRecordWrite[] {
  if (receiptId === undefined) return [];
  const key = receiptKey(householdId, receiptId);
  if (moved === MOVED_ASSIGNMENT) return [{ key, expected: { todoId }, put: {} }];
  return [{ key, expected: { todoId }, delete: true }];
}
function removalWrites(
  context: ChildRemovalContext,
  todo: TodoRecord,
  receiptId: string | undefined,
  moved: number | undefined,
): ConditionalRecordWrite[] {
  const { householdId, target } = context;
  const { memberId } = target;
  const { todoId, status, version } = todo;
  const writes: ConditionalRecordWrite[] = [
    removalGuard(context),
    {
      key: todoKey(householdId, todoId),
      expected: { assigneeMemberId: memberId, version, status },
      delete: true,
    },
    {
      key: assignmentKey(todo),
      expected: { todoId, ...(receiptId === undefined ? {} : { receiptId }), moved },
      delete: true,
    },
    ...purgeReceipt(householdId, receiptId, todoId, moved),
  ];
  writes.push(...projections(todo), ...rolloverRemovalGuard(todo));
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
    const { todoId, receiptId, moved } = row;
    requireInvariant(moved === undefined || moved === MOVED_ASSIGNMENT);
    requireInvariant(receiptId === undefined || typeof receiptId === 'string');
    requireInvariant(row.pk === pk && isTodoIdentifier(todoId));
    if (row.deletedAt !== undefined) {
      requireInvariant(
        validInstant(row.deletedAt) && row.sk === assignmentPrefix(memberId) + todoId,
      );
      if (
        !(await writeTodo(store, [
          removalGuard(context),
          {
            key: auditKey(householdId, todoId),
            expected: { todoId, assigneeMemberId: memberId, deletedAt: row.deletedAt },
            delete: true,
          },
          {
            key: recordKey(householdId, row.sk),
            expected: {
              todoId,
              ...(receiptId === undefined ? {} : { receiptId }),
              moved,
              deletedAt: row.deletedAt,
            },
            delete: true,
          },
          ...purgeReceipt(
            householdId,
            typeof receiptId === 'string' ? receiptId : undefined,
            todoId,
            moved,
          ),
        ]))
      )
        throw new PendingParentFailure('conflict');
      continue;
    }
    const todo = await todos.get(householdId, todoId);
    requireInvariant(
      todo && todo.assigneeMemberId === memberId && row.sk === assignmentKey(todo).sk,
    );
    const writes = removalWrites(
      context,
      todo,
      typeof receiptId === 'string' ? receiptId : undefined,
      typeof moved === 'number' ? moved : undefined,
    );
    // Older completions have no projections. A concurrent migration cannot add them once
    // the child is inactive. Prove absence in the same transaction as the canonical delete.
    if (todo.status === TodoStatus.complete) {
      for (const key of projectionKeys(todo)) {
        if (await store.read(key)) continue;
        const index = writes.findIndex((write) => write.key.sk === key.sk);
        requireInvariant(index >= 0);
        writes[index] = { key, expected: { pk: undefined } };
      }
    }
    if (await writeTodo(store, writes)) continue;

    // A winning completion has already deleted the active projection. Rebuild once
    // only for that transition, with the original owner, assignment and receipt guards.
    if (todo.status !== TodoStatus.active) throw new PendingParentFailure('conflict');
    const current = await todos.get(householdId, todoId);
    if (
      !current ||
      !(
        current.status === TodoStatus.complete ||
        current.status === TodoStatus.missed ||
        current.status === TodoStatus.skipped
      ) ||
      current.version !== todo.version + 1 ||
      current.assigneeMemberId !== memberId ||
      current.createdAt !== todo.createdAt ||
      current.createdBy !== todo.createdBy ||
      current.title !== todo.title ||
      current.dueDate !== todo.dueDate ||
      current.labelId !== todo.labelId ||
      current.templateId !== todo.templateId ||
      current.roundDate !== todo.roundDate ||
      current.frequency !== todo.frequency
    )
      throw new PendingParentFailure('conflict');
    if (
      !(await writeTodo(
        store,
        removalWrites(
          context,
          current,
          typeof receiptId === 'string' ? receiptId : undefined,
          typeof moved === 'number' ? moved : undefined,
        ),
      ))
    )
      throw new PendingParentFailure('conflict');
  }
}
const ROUND_DELETE_BATCH_SIZE = 99;

async function detachPreservedRolloverTodos(
  store: ConditionalRecordStore,
  context: ChildRemovalContext,
  templateId: string,
): Promise<void> {
  const { householdId, target } = context;
  const { memberId } = target;
  requireInvariant(store.query);
  const rolloverRows = await store.query(
    GLOBAL_ROLLOVER_PK,
    `${GLOBAL_ROLLOVER_PREFIX}${householdId}#`,
  );
  const todos = new TodoRepository(store);
  for (const row of rolloverRows) {
    if (row.templateId !== templateId) continue;
    const { todoId, roundDate, frequency: storedFrequency } = row;
    const frequency = storedFrequency ?? RecurrenceFrequency.daily;
    requireInvariant(
      isTodoIdentifier(todoId) &&
        isValidRecurrenceFrequency(frequency) &&
        isValidRecurrenceRoundKey(frequency, roundDate),
    );
    const todo = await todos.get(householdId, todoId);
    if (
      !todo ||
      !isRolloverBound(todo) ||
      todo.templateId !== templateId ||
      todo.roundDate !== roundDate
    )
      continue;
    if (todo.frequency !== frequency) throw new PendingParentFailure('conflict');
    if (todo.assigneeMemberId === memberId) throw new PendingParentFailure('conflict');
    const next: ActiveTodoRecord = {
      ...nextFields(todo),
      status: TodoStatus.active,
      detachedFromRollover: 1,
    };
    if (
      !(await writeTodo(store, [
        removalGuard(context),
        {
          key: todoKey(householdId, todoId),
          expected: {
            status: TodoStatus.active,
            version: todo.version,
            assigneeMemberId: todo.assigneeMemberId,
            templateId,
            roundDate,
          },
          put: { ...next },
        },
        ...projections(todo, next),
        ...rolloverRemovalGuard(todo),
      ]))
    )
      throw new PendingParentFailure('conflict');
  }
}

async function deleteTemplateRoundMarkers(
  store: ConditionalRecordStore,
  context: ChildRemovalContext,
  templateId: string,
): Promise<void> {
  requireInvariant(store.query);
  const { householdId } = context;
  const pk = householdKey(householdId).pk;
  const markers = await store.query(pk, roundPrefix(templateId));
  for (let index = 0; index < markers.length; index += ROUND_DELETE_BATCH_SIZE) {
    const writes: ConditionalRecordWrite[] = [removalGuard(context)];
    for (const marker of markers.slice(index, index + ROUND_DELETE_BATCH_SIZE)) {
      const { todoId, roundDate, frequency: storedFrequency } = marker;
      const frequency = storedFrequency ?? RecurrenceFrequency.daily;
      requireInvariant(
        marker.templateId === templateId &&
          isTodoIdentifier(todoId) &&
          isValidRecurrenceFrequency(frequency) &&
          isValidRecurrenceRoundKey(frequency, roundDate),
      );
      writes.push({
        key: roundMarkerKey(householdId, templateId, frequency, roundDate),
        expected: { templateId, todoId, roundDate },
        delete: true,
      });
    }
    if (!(await writeTodo(store, writes))) throw new PendingParentFailure('conflict');
  }
}

/**
 * Purges templates assigned to a removed child plus their round markers. Generated Todos
 * reassigned to another active member survive as detached ordinary work.
 */
export async function removeAssignedRecurrenceTemplates(
  store: ConditionalRecordStore,
  context: ChildRemovalContext,
): Promise<void> {
  requireInvariant(store.query);
  const { householdId, target } = context;
  const { memberId } = target;
  const pk = householdKey(householdId).pk;
  const rows = await store.query(pk, templateAssigneePrefix(memberId));
  const todos = new TodoRepository(store);
  for (const row of rows) {
    const templateId = row.templateId;
    requireInvariant(
      row.pk === pk &&
        row.sk === templateAssigneePrefix(memberId) + String(templateId) &&
        isTodoIdentifier(templateId),
    );
    await detachPreservedRolloverTodos(store, context, templateId);
    await deleteTemplateRoundMarkers(store, context, templateId);
    const template = await todos.getTemplate(householdId, templateId);
    const writes: ConditionalRecordWrite[] = [removalGuard(context)];
    const templateKeyObj = templateKey(householdId, templateId);
    if (template) {
      writes.push({
        key: templateKeyObj,
        expected: {
          templateId,
          version: template.version,
          status: template.status,
          assigneeMemberId: template.assigneeMemberId,
        },
        delete: true,
      });
      const countKey = templateCountKey(householdId);
      const countRow = await store.read(countKey);
      if (countRow) {
        const count = readTemplateCount(countRow);
        writes.push(
          count === 1
            ? { key: countKey, expected: { count }, delete: true }
            : { key: countKey, expected: { count }, set: { count: count - 1 } },
        );
      }
    } else {
      const current = await store.read(templateKeyObj);
      if (current)
        writes.push({
          key: templateKeyObj,
          expected: { templateId, version: current.version, status: current.status },
          delete: true,
        });
    }
    const assigneeKey = templateAssigneeKey(householdId, memberId, templateId);
    const assigneeRow = await store.read(assigneeKey);
    if (assigneeRow)
      writes.push({
        key: assigneeKey,
        expected: { templateId, assigneeMemberId: memberId },
        delete: true,
      });
    const scheduleKey = templateScheduleKey(householdId, templateId);
    const scheduleRow = await store.read(scheduleKey);
    if (scheduleRow)
      writes.push({
        key: scheduleKey,
        expected: { templateId },
        delete: true,
      });
    if (template) {
      const receipt = templateReceiptKey(householdId, template.creationReceiptId);
      const receiptRow = await store.read(receipt);
      if (receiptRow)
        writes.push({
          key: receipt,
          expected: { templateId },
          delete: true,
        });
    }
    if (!(await writeTodo(store, writes))) throw new PendingParentFailure('conflict');
  }
}

/** Operator migration only. Rerun for this household if a conditional write loses a race. */
export async function backfillCompletionHistory(
  store: ConditionalRecordStore,
  householdId: string,
): Promise<void> {
  requireInvariant(store.query);
  const pk = householdKey(householdId).pk;
  const rows = await store.query(pk, TODO_PREFIX);
  for (const row of rows) {
    const todo = readTodo(householdId, row);
    if (todo.status !== TodoStatus.complete) continue;
    const key = todoKey(householdId, todo.todoId);
    requireInvariant(row.sk === key.sk);
    const writes: ConditionalRecordWrite[] = [
      { key, expected: versionGuard(todo) },
      {
        key: householdMemberKey(householdId, todo.assigneeMemberId),
        expected: {
          memberId: todo.assigneeMemberId,
          activationState: MembershipActivationState.active,
        },
      },
    ];
    for (const projection of projectionKeys(todo)) {
      const current = await store.read(projection);
      if (current) {
        requireInvariant(
          current.todoId === todo.todoId &&
            current.version === todo.version &&
            current.status === todo.status,
        );
        continue;
      }
      writes.push({
        key: projection,
        expected: { pk: undefined },
        put: { ...todo },
      });
    }
    if (writes.length > 2 && !(await writeTodo(store, writes)))
      throw new PendingParentFailure('conflict');
  }
}
