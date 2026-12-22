<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';
import { Capability, hasCapability } from '../../shared/authorizationCapabilities';
import {
  RecurrenceFrequency,
  isValidTodoTitle,
  isValidDueDate,
  MAX_TODO_TITLE_LENGTH,
  type TodoMember,
} from '../../shared/todoContract';
import {
  isValidDayOfMonth,
  isValidRecurrenceFrequency,
  isValidWeekday,
  resolveRecurrenceStartDate,
  type CreateRecurrenceTemplateInput,
  type EditRecurrenceTemplateInput,
  type RecurrenceTemplate,
} from '../../shared/recurrenceContract';
import { messages } from '../i18n/messages';
import {
  formatCalendarDate,
  frequencyHelp,
  frequencyLabel,
  householdLocalDate,
  templateScheduleText,
} from '../presentation/recurrencePresentation';
import { createRecurrenceTemplate, editRecurrenceTemplate } from '../services/recurrenceClient';
import { useSessionController } from '../session/injection';
import MemberSelect from './MemberSelect.vue';
import TodoLabelField from './TodoLabelField.vue';

const props = defineProps<{
  members: TodoMember[];
  timezone: string;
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
const today = householdLocalDate(new Date(), props.timezone);
const title = ref(props.template?.title ?? '');
const member = ref(props.template?.assigneeMemberId ?? '');
const labelId = ref(props.template?.labelId ?? '');
const frequency = ref<RecurrenceFrequency>(props.template?.frequency ?? RecurrenceFrequency.daily);
const weekday = ref(props.template?.weekday ?? 1);
const dayOfMonth = ref(String(props.template?.dayOfMonth ?? 1));
const defaultStartDate = (value: RecurrenceFrequency) =>
  resolveRecurrenceStartDate(value, undefined, today);
const startDate = ref(
  props.template?.startsOn ??
    (frequency.value === RecurrenceFrequency.daily
      ? defaultStartDate(RecurrenceFrequency.daily)
      : defaultStartDate(frequency.value)),
);
const startDateEdited = ref(false);
const busy = ref(false);
const error = ref('');
const fields = ref<Record<string, string>>({});
const alert = ref<globalThis.HTMLElement | null>(null);
const heading = ref<globalThis.HTMLElement | null>(null);
const fieldIds: Record<string, string> = {
  title: 'routine-title',
  assigneeMemberId: 'routine-member',
  startsOn: 'routine-start-date',
  frequency: 'routine-frequency',
  weekday: 'routine-weekday',
  dayOfMonth: 'routine-day-of-month',
  labelId: 'routine-label',
};
const frequencyOptions = computed(() =>
  [RecurrenceFrequency.daily, RecurrenceFrequency.weekly, RecurrenceFrequency.monthly].map(
    (value) => ({ value, label: frequencyLabel(value) }),
  ),
);
watch(frequency, (next, previous) => {
  if (next === previous) return;
  if (!startDateEdited.value) {
    startDate.value =
      props.template && props.template.frequency === next
        ? props.template.startsOn
        : defaultStartDate(next);
  }
});
const scheduleHelp = computed(() => frequencyHelp(frequency.value));
const dayOfMonthNumber = computed(() => Number(dayOfMonth.value));
const resolvedStartDate = computed(() => {
  if (!isValidDueDate(startDate.value)) return '';
  try {
    return resolveRecurrenceStartDate(frequency.value, startDate.value, today);
  } catch {
    return '';
  }
});
const startDateHelp = computed(() => {
  if (!resolvedStartDate.value) return '';
  const base = copy.startDateHelp.replace('{date}', () =>
    formatCalendarDate(resolvedStartDate.value),
  );
  if (frequency.value === RecurrenceFrequency.weekly) return `${copy.startDateWeeklyHint} ${base}`;
  if (frequency.value === RecurrenceFrequency.monthly)
    return `${copy.startDateMonthlyHint} ${base}`;
  return base;
});
const schedule = computed<
  Pick<CreateRecurrenceTemplateInput, 'frequency' | 'weekday' | 'dayOfMonth'>
>(() => ({
  frequency: frequency.value,
  ...(frequency.value === RecurrenceFrequency.weekly ? { weekday: weekday.value } : {}),
  ...(frequency.value === RecurrenceFrequency.monthly
    ? { dayOfMonth: dayOfMonthNumber.value }
    : {}),
}));
const input = computed<CreateRecurrenceTemplateInput>(() => ({
  title: title.value.trim(),
  assigneeMemberId: member.value,
  ...(labelId.value ? { labelId: labelId.value } : {}),
  ...(isValidDueDate(startDate.value) ? { startsOn: startDate.value } : {}),
  ...schedule.value,
}));
const editInput = computed<EditRecurrenceTemplateInput>(() => {
  const draft: EditRecurrenceTemplateInput = {
    title: title.value.trim(),
    assigneeMemberId: member.value,
    ...(isValidDueDate(startDate.value) ? { startsOn: startDate.value } : {}),
    ...schedule.value,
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
    previous.input.labelId === draft.labelId &&
    previous.input.frequency === draft.frequency &&
    previous.input.weekday === draft.weekday &&
    previous.input.dayOfMonth === draft.dayOfMonth &&
    previous.input.startsOn === draft.startsOn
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
  if (!isValidDueDate(startDate.value)) fields.value.startsOn = messages.todoApi.startDate;
  if (!isValidRecurrenceFrequency(frequency.value))
    fields.value.frequency = messages.todoApi.frequency;
  if (frequency.value === RecurrenceFrequency.weekly && !isValidWeekday(weekday.value))
    fields.value.weekday = messages.todoApi.weekday;
  if (frequency.value === RecurrenceFrequency.monthly && !isValidDayOfMonth(dayOfMonthNumber.value))
    fields.value.dayOfMonth = messages.todoApi.dayOfMonth;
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
    <p class="body-secondary mt-2">{{ scheduleHelp }}</p>
    <p v-if="template" class="body-secondary mt-1">{{ copy.editFutureOnly }}</p>
    <p v-if="template && frequency === template.frequency" class="body-secondary mt-1">
      {{ templateScheduleText(template) }}
    </p>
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
        <MemberSelect
          v-model="member"
          :members="assignable"
          input-id="routine-member"
          :label="copy.assign"
          required
          :disabled="busy"
          :error="fields.assigneeMemberId"
          error-id="routine-assignee-error"
        />
        <div>
          <label for="routine-frequency" class="font-semibold">{{ copy.frequencyLabel }}</label>
          <select
            id="routine-frequency"
            v-model="frequency"
            class="field"
            :disabled="busy"
            :aria-invalid="!!fields.frequency"
            :aria-describedby="fields.frequency ? 'routine-frequency-error' : undefined"
          >
            <option v-for="option in frequencyOptions" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
          <p v-if="fields.frequency" id="routine-frequency-error" class="error">
            {{ fields.frequency }}
          </p>
        </div>
        <div>
          <label for="routine-start-date" class="font-semibold">{{ copy.startDateLabel }}</label>
          <input
            id="routine-start-date"
            v-model="startDate"
            type="date"
            class="field"
            :disabled="busy"
            :aria-invalid="!!fields.startsOn"
            :aria-describedby="
              fields.startsOn ? 'routine-start-date-error' : 'routine-start-date-help'
            "
            @input="startDateEdited = true"
          />
          <p v-if="fields.startsOn" id="routine-start-date-error" class="error">
            {{ fields.startsOn }}
          </p>
          <p v-else id="routine-start-date-help" class="body-secondary mt-1 text-sm">
            {{ startDateHelp }}
          </p>
        </div>
        <div v-if="frequency === RecurrenceFrequency.weekly">
          <label for="routine-weekday" class="font-semibold">{{ copy.weekdayLabel }}</label>
          <select
            id="routine-weekday"
            v-model.number="weekday"
            class="field"
            :disabled="busy"
            :aria-invalid="!!fields.weekday"
            :aria-describedby="fields.weekday ? 'routine-weekday-error' : 'routine-weekday-help'"
          >
            <option v-for="(name, index) in copy.weekdays" :key="name" :value="index">
              {{ name }}
            </option>
          </select>
          <p v-if="fields.weekday" id="routine-weekday-error" class="error">
            {{ fields.weekday }}
          </p>
          <p v-else id="routine-weekday-help" class="body-secondary mt-1 text-sm">
            {{ copy.weekdayHelp }}
          </p>
        </div>
        <div v-if="frequency === RecurrenceFrequency.monthly">
          <label for="routine-day-of-month" class="font-semibold">{{ copy.dayOfMonthLabel }}</label>
          <input
            id="routine-day-of-month"
            v-model="dayOfMonth"
            type="number"
            min="1"
            max="31"
            step="1"
            inputmode="numeric"
            class="field"
            :disabled="busy"
            :aria-invalid="!!fields.dayOfMonth"
            :aria-describedby="
              fields.dayOfMonth ? 'routine-day-of-month-error' : 'routine-day-of-month-help'
            "
          />
          <p v-if="fields.dayOfMonth" id="routine-day-of-month-error" class="error">
            {{ fields.dayOfMonth }}
          </p>
          <p v-else id="routine-day-of-month-help" class="body-secondary mt-1 text-sm">
            {{ copy.dayOfMonthHelp }}
          </p>
        </div>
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
