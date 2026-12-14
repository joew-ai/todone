<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import type { RouteLocationRaw } from 'vue-router';
import { Capability, hasCapability } from '../../shared/authorizationCapabilities';
import {
  isValidTodoTitle,
  isValidDueDate,
  MAX_TODO_TITLE_LENGTH,
  type CreateTodoInput,
  type TodoMember,
} from '../../shared/todoContract';
import { messages } from '../i18n/messages';
import { createTodo } from '../services/todoClient';
import { useSessionController } from '../session/injection';
import TodoIdentity from './TodoIdentity.vue';

const props = defineProps<{ members: TodoMember[]; cancelTo: RouteLocationRaw }>();
const emit = defineEmits<{ created: []; unavailable: [message: string] }>();
const session = useSessionController();
const copy = messages.todos;
const assignable = computed(() =>
  props.members.filter((m) => hasCapability(m.allowedActions, Capability.todoAssign)),
);
const title = ref('');
const member = ref('');
const date = ref('');
const dateInput = ref<globalThis.HTMLInputElement | null>(null);
const alert = ref<globalThis.HTMLElement | null>(null);
const busy = ref(false);
const error = ref('');
const fields = ref<Record<string, string>>({});
const fieldIds: Record<string, string> = {
  title: 'todo-title',
  assigneeMemberId: 'todo-member-0',
  dueDate: 'todo-date',
};
const input = computed<CreateTodoInput>(() => ({
  title: title.value.trim(),
  assigneeMemberId: member.value,
  ...(date.value ? { dueDate: date.value } : {}),
}));
// Reuse a key only for the same normalized draft, including after a lost response.
let previous: { input: CreateTodoInput; key: string } | null = null;
const retry = computed(
  () => error.value && previous && !Object.keys(fields.value).length && unchanged(input.value),
);
function unchanged(draft: CreateTodoInput) {
  return (
    previous?.input.title === draft.title &&
    previous.input.assigneeMemberId === draft.assigneeMemberId &&
    previous.input.dueDate === draft.dueDate
  );
}
let current = true;
onBeforeUnmount(() => {
  current = false;
});

async function showError(message: string) {
  error.value = message;
  await nextTick();
  alert.value?.focus();
}

async function save() {
  if (busy.value || session.capabilitiesStale.value) return;
  fields.value = {};
  error.value = '';
  const draft = input.value;
  if (!isValidTodoTitle(draft.title)) fields.value.title = messages.todoApi.title;
  if (!assignable.value.some((m) => m.memberId === draft.assigneeMemberId))
    fields.value.assigneeMemberId = messages.todoApi.assignee;
  if (dateInput.value?.validity.badInput || (draft.dueDate && !isValidDueDate(draft.dueDate)))
    fields.value.dueDate = messages.todoApi.dueDate;
  if (Object.keys(fields.value).length) return showError(copy.validation);

  if (!previous || !unchanged(draft))
    previous = { input: draft, key: globalThis.crypto.randomUUID() };
  busy.value = true;
  const request = session.requestContext();
  const result = await createTodo(request, draft, previous.key);
  if (!current || !request.isCurrent()) return;
  if (result.kind === 'success') {
    emit('created');
    return;
  }
  busy.value = false;
  if (result.denied) return emit('unavailable', copy.unavailable);
  for (const field of result.fieldErrors ?? []) {
    if (Object.hasOwn(fieldIds, field.field)) fields.value[field.field] = field.message;
  }
  if (Object.keys(fields.value).length) return showError(copy.validation);
  await showError(copy.failed);
}
</script>

<template>
  <form novalidate autocomplete="off" @submit.prevent="save">
    <div v-if="error" ref="alert" role="alert" tabindex="-1" class="mb-5 text-danger">
      <p>{{ error }}</p>
      <a
        v-for="(message, key) in fields"
        :key="key"
        class="link flex items-center"
        :href="'#' + fieldIds[key]"
        @click.prevent="$el.querySelector('#' + fieldIds[key])?.focus()"
        >{{ message }}</a
      >
    </div>
    <p v-if="!assignable.length">{{ copy.noMembers }}</p>
    <div v-else class="grid min-w-0 gap-5">
      <div>
        <label for="todo-title" class="font-semibold">{{ copy.title }}</label>
        <input
          id="todo-title"
          v-model="title"
          type="text"
          required
          class="field"
          :disabled="busy"
          :aria-invalid="!!fields.title"
          :aria-describedby="fields.title ? 'todo-title-error' : 'todo-title-help'"
        />
        <p v-if="fields.title" id="todo-title-error" class="error">{{ fields.title }}</p>
        <p v-else id="todo-title-help" class="body-secondary mt-1 text-sm">
          {{ copy.titleHelp.replace('{limit}', String(MAX_TODO_TITLE_LENGTH)) }}
        </p>
      </div>
      <fieldset :disabled="busy" class="min-w-0">
        <legend class="font-semibold">{{ copy.assign }}</legend>
        <div class="todo-options">
          <label v-for="(person, index) in assignable" :key="person.memberId" class="todo-option">
            <input
              :id="'todo-member-' + index"
              v-model="member"
              type="radio"
              name="assignee"
              :value="person.memberId"
              required
              :aria-invalid="!!fields.assigneeMemberId"
              :aria-describedby="fields.assigneeMemberId ? 'todo-assignee-error' : undefined"
            />
            <TodoIdentity :member="person" />
          </label>
        </div>
        <p v-if="fields.assigneeMemberId" id="todo-assignee-error" class="error">
          {{ fields.assigneeMemberId }}
        </p>
      </fieldset>
      <div>
        <label for="todo-date" class="font-semibold">{{ copy.dueDate }}</label>
        <input
          id="todo-date"
          ref="dateInput"
          v-model="date"
          type="date"
          class="field"
          :disabled="busy"
          :aria-invalid="!!fields.dueDate"
          :aria-describedby="fields.dueDate ? 'todo-date-error' : undefined"
        />
        <p v-if="fields.dueDate" id="todo-date-error" class="error">{{ fields.dueDate }}</p>
      </div>
    </div>
    <div class="form-actions mt-6">
      <button
        v-if="assignable.length"
        type="submit"
        class="primary"
        :disabled="busy || session.capabilitiesStale.value"
      >
        {{ busy ? copy.saving : retry ? messages.session.retry : copy.create }}
      </button>
      <RouterLink v-if="!busy" :to="cancelTo" replace class="link inline-flex items-center">{{
        messages.familyManagement.cancel
      }}</RouterLink>
      <span v-else role="status" class="sr-only">{{ copy.saving }}</span>
    </div>
  </form>
</template>
