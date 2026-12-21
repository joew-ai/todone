<script setup lang="ts">
import { computed } from 'vue';
import { TodoStatus, type HistoricalTodo, type TodoLabelOption } from '../../shared/todoContract';
import { messages } from '../i18n/messages';
import TodoActions from './TodoActions.vue';
import TodoIdentity from './TodoIdentity.vue';

const props = defineProps<{
  todos: HistoricalTodo[];
  labels: TodoLabelOption[];
  filtered: boolean;
  family: boolean;
  timezone: string;
  disabled: boolean;
  refreshing: boolean;
}>();
const emit = defineEmits<{
  writing: [busy: boolean];
  reload: [message?: string];
  unavailable: [message: string];
}>();
const copy = messages.todos;
const labelNames = computed(
  () => new Map(props.labels.map((label) => [label.labelId, label.displayName])),
);
function labelName(todo: HistoricalTodo) {
  return todo.labelId ? (labelNames.value.get(todo.labelId) ?? '') : '';
}
const roundFormat = new Intl.DateTimeFormat('en-US', {
  timeZone: 'UTC',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
function recurrenceText(todo: HistoricalTodo) {
  if (!todo.templateId || !todo.roundDate) return '';
  return copy.recurrenceDaily.replace(
    '{date}',
    roundFormat.format(new Date(todo.roundDate + 'T00:00:00Z')),
  );
}
const formatter = computed(() => {
  const options: Intl.DateTimeFormatOptions = {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  };
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: props.timezone });
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    // Unlike due dates, these are exact instants. Always label the displayed zone.
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' });
  }
});
</script>
<template>
  <p v-if="refreshing" role="status" class="status-region">{{ copy.refreshing }}</p>
  <div v-if="!todos.length" class="min-h-40">
    <h3 class="page-heading text-xl">
      {{ filtered ? copy.filteredHistoryEmpty : copy.historyEmpty }}
    </h3>
    <p v-if="!filtered" class="body-secondary mt-2">{{ copy.historyHelp }}</p>
  </div>
  <ol v-else class="todo-rows">
    <li v-for="todo in todos" :key="todo.todoId" class="history-row">
      <div class="min-w-0">
        <h3 class="todo-title">{{ todo.title }}</h3>
        <p v-if="labelName(todo)" class="todo-label">{{ labelName(todo) }}</p>
        <p v-if="recurrenceText(todo)" class="todo-recurrence body-secondary">
          {{ recurrenceText(todo) }}
        </p>
        <p
          v-if="todo.status === TodoStatus.missed"
          class="history-status history-missed text-danger"
        >
          <span class="history-missed-mark" aria-hidden="true"></span>{{ copy.missedStatus }}
          <time v-if="todo.missedAt" :datetime="todo.missedAt">{{
            formatter.format(new Date(todo.missedAt))
          }}</time>
        </p>
        <p v-if="todo.status === TodoStatus.skipped" class="history-status">
          {{ copy.skippedStatus }}
        </p>
        <div class="history-meta body-secondary">
          <TodoIdentity v-if="family" :member="todo.assignee" />
          <p v-if="todo.skippedBy && todo.skippedAt">
            {{ copy.skippedBy.replace('{name}', () => todo.skippedBy!.displayName) }}
            <time :datetime="todo.skippedAt">{{ formatter.format(new Date(todo.skippedAt)) }}</time>
          </p>
          <p v-if="todo.archivedBy && todo.archivedAt">
            {{ copy.archivedBy.replace('{name}', () => todo.archivedBy!.displayName) }}
            <time :datetime="todo.archivedAt">{{
              formatter.format(new Date(todo.archivedAt))
            }}</time>
          </p>
          <p v-if="todo.completedBy && todo.completedAt">
            {{ copy.completedBy.replace('{name}', () => todo.completedBy!.displayName) }}
            <time :datetime="todo.completedAt">{{
              formatter.format(new Date(todo.completedAt))
            }}</time>
          </p>
        </div>
      </div>
      <TodoActions
        :key="todo.version"
        :todo="todo"
        :family="family"
        :disabled="disabled"
        @writing="emit('writing', $event)"
        @unavailable="emit('unavailable', $event)"
        @reload="emit('reload', $event)"
      />
    </li>
  </ol>
</template>
