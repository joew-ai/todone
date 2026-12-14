import type { CapabilityKey } from './authorizationCapabilities';
import type { ProfileColorId } from './profilePalette';

const collection = '/api/v1/todos';
export const TodoApi = {
  list: collection,
  create: collection,
  completionRoute: `${collection}/{todoId}/completions`,
  complete: (todoId: string) => `${collection}/${encodeURIComponent(todoId)}/completions`,
  cursorHeader: 'x-todo-cursor',
} as const;

export const TodoStatus = { active: 'ACTIVE', complete: 'COMPLETE' } as const;
export const TodoError = {
  title: 'INVALID_TODO_TITLE',
  assignee: 'INVALID_TODO_ASSIGNEE',
  dueDate: 'INVALID_TODO_DUE_DATE',
  version: 'INVALID_TODO_VERSION',
  conflict: 'TODO_CONFLICT',
} as const;
export const MAX_TODO_TITLE_LENGTH = 200;
export const TodoMessage = {
  title: `Enter a title of 1 to ${MAX_TODO_TITLE_LENGTH} characters.`,
  assignee: 'Choose one household member.',
  dueDate: 'Enter a valid date.',
  version: 'Refresh the list and try again.',
  invalidRequest: 'We could not read this Todo request.',
  invalidKey: 'This request needs a valid idempotency key.',
  keyConflict: 'This request has already been used with different details.',
  conflict: 'This Todo changed. Refresh the list and try again.',
  unavailable: 'This item is unavailable.',
  failure: 'We could not confirm the result. Please try again.',
} as const;
export interface CreateTodoInput {
  title: string;
  assigneeMemberId: string;
  dueDate?: string;
}
export interface ActiveTodo extends CreateTodoInput {
  todoId: string;
  status: typeof TodoStatus.active;
  version: number;
  allowedActions: CapabilityKey[];
}
export interface TodoMember {
  /** Only returned to parents when more than one member uses the same visible name. */
  username?: string;
  memberId: string;
  displayName: string;
  color?: ProfileColorId;
  allowedActions: CapabilityKey[];
}
export interface TodoList {
  todos: ActiveTodo[];
  members: TodoMember[];
}
export interface TodoPage extends TodoList {
  nextCursor?: string;
}
export interface CompletedTodo {
  todoId: string;
  status: typeof TodoStatus.complete;
  version: number;
}
export function isTodoIdentifier(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
}
export function isValidTodoTitle(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const title = value.trim();
  return title.length > 0 && [...title].length <= MAX_TODO_TITLE_LENGTH;
}
export function isValidDueDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000'))
    return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function isOverdue(
  dueDate: string | undefined,
  timezone: string,
  now = new Date(),
): boolean {
  if (!dueDate) return false;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return dueDate < `${part('year')}-${part('month')}-${part('day')}`;
}
