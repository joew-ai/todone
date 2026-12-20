import {
  TodoStatus,
  type ActiveTodo,
  type HistoricalTodo,
  type TodoMember,
} from '../../shared/todoContract';
import { messages } from '../i18n/messages';

const dateFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
/** A reassigned member may be new to this page. Never substitute the former assignee. */
export function todoConflictDetails(todo: ActiveTodo | HistoricalTodo, members?: TodoMember[]) {
  const copy = messages.todos;
  const status = {
    [TodoStatus.active]: copy.active,
    [TodoStatus.complete]: copy.completed,
    [TodoStatus.archived]: copy.archivedStatus,
    [TodoStatus.missed]: copy.missedStatus,
    [TodoStatus.skipped]: copy.skippedStatus,
  }[todo.status];
  const assignee =
    todo.status === TodoStatus.active
      ? members?.find((member) => member.memberId === todo.assigneeMemberId)
      : todo.assignee;
  const date = todo.dueDate
    ? copy.due.replace('{date}', dateFormat.format(new Date(todo.dueDate + 'T00:00:00Z')))
    : copy.undated;
  const assignment = assignee
    ? copy.assignedTo.replace('{name}', () => assignee.displayName)
    : copy.unknownAssignee;
  return [copy.current.replace('{title}', () => todo.title), status, assignment, date].join(' · ');
}
