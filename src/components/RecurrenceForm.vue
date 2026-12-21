<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { Capability, hasCapability } from '../../shared/authorizationCapabilities';
import {
  isValidTodoTitle,
  MAX_TODO_TITLE_LENGTH,
  type TodoMember,
} from '../../shared/todoContract';
import type {
  CreateRecurrenceTemplateInput,
  EditRecurrenceTemplateInput,
  RecurrenceTemplate,
} from '../../shared/recurrenceContract';
import { messages } from '../i18n/messages';
import { createRecurrenceTemplate, editRecurrenceTemplate } from '../services/recurrenceClient';
import { useSessionController } from '../session/injection';
import TodoIdentity from './TodoIdentity.vue';
import TodoLabelField from './TodoLabelField.vue';

const props = defineProps<{
  members: TodoMember[];
  template?: RecurrenceTemplate;
}>();
const emit = defineEmits<{
  saved: [template: RecurrenceTemplate];
  cancel: [];
  writing: [busy: boolean];
  unavailable: [message: string];
}>();
const session = useSessionController();
const copy = messages.routines;
const assignable = computed(() =>
  props.members.filter((member) => hasCapability(member.allowedActions, Capability.todoAssign)),
);
const title = ref(props.template?.title ?? '');
const member = ref(props.template?.assigneeMemberId ?? '');
const labelId = ref(props.template?.labelId ?? '');
const busy = ref(false);
const error = ref('');
const fields = ref<Record<string, string>>({});
const alert = ref<globalThis.HTMLElement | null>(null);
const heading = ref<globalThis.HTMLElement | null>(null);
const fieldIds: Record<string, string> = {
  title: 'routine-title',
  assigneeMemberId: 'routine-member-0',
  labelId: 'routine-label',
};
const input = computed<CreateRecurrenceTemplateInput>(() => ({
  title: title.value.trim(),
  assigneeMemberId: member.value,
  ...(labelId.value ? { labelId: labelId.value } : {}),
}));
const editInput = computed<EditRecurrenceTemplateInput>(() => {
  const draft: EditRecurrenceTemplateInput = {
    title: title.value.trim(),
    assigneeMemberId: member.value,
  };
  if (props.template && labelId.value !== (props.template.labelId ?? '')) {
    draft.labelId = labelId.value || null;
  }
  return draft;
});
let previous: { input: CreateRecurrenceTemplateInput; key: string } | null = null;
const retry = computed(
  () => error.value && previous && !Object.keys(fields.value).length && unchanged(input.value),
);
function unchanged(draft: CreateRecurrenceTemplateInput) {
  return (
    previous?.input.title === draft.title &&
    previous.input.assigneeMemberId === draft.assigneeMemberId &&
    previous.input.labelId === draft.labelId
  );
}
function creationKey(draft: CreateRecurrenceTemplateInput) {
  if (!previous || !unchanged(draft))
    previous = { input: draft, key: globalThis.crypto.randomUUID() };
  return previous.key;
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
  if (!assignable.value.some((candidate) => candidate.memberId === draft.assigneeMemberId))
    fields.value.assigneeMemberId = messages.todoApi.assignee;
  if (Object.keys(fields.value).length) return showError(copy.validation);

  busy.value = true;
  emit('writing', true);
  const request = session.requestContext();
  const result = props.template
    ? await editRecurrenceTemplate(request, props.template, editInput.value)
    : await createRecurrenceTemplate(request, draft, creationKey(draft));
  if (!current || !request.isCurrent()) return;
  if (result.kind === 'success') {
    emit('saved', result.data);
    return;
  }
  busy.value = false;
  emit('writing', false);
  if (result.denied) return emit('unavailable', copy.unavailable);
  if (result.conflict) return showError(messages.recurrenceApi.conflict);
  for (const field of result.fieldErrors ?? []) {
    if (Object.hasOwn(fieldIds, field.field)) fields.value[field.field] = field.message;
  }
  if (Object.keys(fields.value).length) return showError(copy.validation);
  await showError(copy.failed);
}
</script>

<template>
  <section class="routine-form" aria-labelledby="routine-form-heading">
    <h3 id="routine-form-heading" ref="heading" tabindex="-1" class="page-heading text-xl">
      {{ template ? copy.editHeading : copy.createHeading }}
    </h3>
    <p class="body-secondary mt-2">{{ copy.scheduleHelp }}</p>
    <p v-if="!template" class="body-secondary mt-1">{{ copy.startsNextDay }}</p>
    <form novalidate autocomplete="off" class="mt-5" @submit.prevent="save">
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
          <label for="routine-title" class="font-semibold">{{ copy.titleLabel }}</label>
          <input
            id="routine-title"
            v-model="title"
            type="text"
            required
            class="field"
            :disabled="busy"
            :aria-invalid="!!fields.title"
            :aria-describedby="fields.title ? 'routine-title-error' : 'routine-title-help'"
          />
          <p v-if="fields.title" id="routine-title-error" class="error">{{ fields.title }}</p>
          <p v-else id="routine-title-help" class="body-secondary mt-1 text-sm">
            {{ copy.titleHelp.replace('{limit}', String(MAX_TODO_TITLE_LENGTH)) }}
          </p>
        </div>
        <fieldset :disabled="busy" class="min-w-0">
          <legend class="font-semibold">{{ copy.assign }}</legend>
          <div class="todo-options">
            <label v-for="(person, index) in assignable" :key="person.memberId" class="todo-option">
              <input
                :id="'routine-member-' + index"
                v-model="member"
                type="radio"
                name="routine-assignee"
                :value="person.memberId"
                required
                :aria-invalid="!!fields.assigneeMemberId"
                :aria-describedby="fields.assigneeMemberId ? 'routine-assignee-error' : undefined"
              />
              <TodoIdentity :member="person" />
            </label>
          </div>
          <p v-if="fields.assigneeMemberId" id="routine-assignee-error" class="error">
            {{ fields.assigneeMemberId }}
          </p>
        </fieldset>
        <TodoLabelField
          v-model="labelId"
          input-id="routine-label"
          :disabled="busy"
          @unavailable="emit('unavailable', $event)"
        />
      </div>
      <div class="form-actions mt-6">
        <button
          v-if="assignable.length"
          type="submit"
          class="primary"
          :disabled="busy || session.capabilitiesStale.value"
        >
          {{
            busy ? copy.saving : retry ? messages.session.retry : template ? copy.save : copy.create
          }}
        </button>
        <button type="button" class="secondary" :disabled="busy" @click="emit('cancel')">
          {{ messages.familyManagement.cancel }}
        </button>
        <span v-if="busy" role="status" class="sr-only">{{ copy.saving }}</span>
      </div>
    </form>
  </section>
</template>
