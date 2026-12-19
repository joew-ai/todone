<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import {
  isValidTodoLabelName,
  todoLabelComparisonKey,
  type TodoLabel,
} from '../../shared/todoContract';
import { messages } from '../i18n/messages';
import { createTodoLabel, listTodoLabels } from '../services/todoClient';
import { useSessionController } from '../session/injection';

const props = defineProps<{
  modelValue: string;
  inputId: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{
  'update:modelValue': [value: string];
  unavailable: [message: string];
}>();
const session = useSessionController();
const copy = messages.todos;
const labels = ref<TodoLabel[]>([]);
const suggestions = ref<TodoLabel[]>([]);
const query = ref('');
const loading = ref(false);
const loaded = ref(false);
const loadError = ref(false);
const creating = ref(false);
const createError = ref('');
const fieldError = ref('');
const announcement = ref('');
let sequence = 0;
let current = true;
let debounceTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
let controller: { abort: () => void } | null = null;
const SEARCH_DEBOUNCE_MS = 200;

const trimmed = computed(() => query.value.trim());
const validName = computed(() => isValidTodoLabelName(trimmed.value));
const overLimit = computed(() => trimmed.value.length > 0 && !validName.value);
const exactMatch = computed(() =>
  trimmed.value
    ? suggestions.value.find(
        (label) =>
          todoLabelComparisonKey(label.displayName) === todoLabelComparisonKey(trimmed.value),
      )
    : undefined,
);
const selected = computed(() =>
  props.modelValue ? labels.value.find((label) => label.labelId === props.modelValue) : undefined,
);
const selectedName = computed(() => selected.value?.displayName ?? '');
const panel = computed(() => trimmed.value.length > 0);

function rememberLabels(found: TodoLabel[]) {
  const known = new Map(labels.value.map((label) => [label.labelId, label]));
  for (const label of found) known.set(label.labelId, label);
  labels.value = [...known.values()];
}

function cancelPendingSearch() {
  if (debounceTimer !== null) {
    globalThis.clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  controller?.abort();
  controller = null;
}

async function search(prefix: string) {
  cancelPendingSearch();
  const requestId = ++sequence;
  const nextController = new globalThis.AbortController();
  controller = nextController;
  loading.value = true;
  loadError.value = false;
  const request = session.requestContext();
  const result = await listTodoLabels(request, {
    prefix,
    signal: nextController.signal,
  });
  if (!current || !request.isCurrent() || requestId !== sequence || nextController.signal.aborted)
    return;
  controller = null;
  loading.value = false;
  loaded.value = true;
  if (result.kind === 'success') {
    suggestions.value = result.data.labels;
    rememberLabels(result.data.labels);
    return;
  }
  suggestions.value = [];
  if (result.denied) {
    emit('unavailable', copy.unavailable);
    return;
  }
  loadError.value = true;
}

function loadInitial() {
  void search('');
}

function onInput() {
  fieldError.value = '';
  createError.value = '';
  announcement.value = '';
  cancelPendingSearch();
  sequence++;
  loadError.value = false;
  const prefix = trimmed.value;
  if (!prefix) {
    loading.value = false;
    suggestions.value = [];
    return;
  }
  if ([...prefix].length > 40) {
    loading.value = false;
    suggestions.value = [];
    return;
  }
  loading.value = true;
  debounceTimer = globalThis.setTimeout(() => {
    debounceTimer = null;
    void search(prefix);
  }, SEARCH_DEBOUNCE_MS);
}

function select(label: TodoLabel) {
  cancelPendingSearch();
  sequence++;
  loading.value = false;
  emit('update:modelValue', label.labelId);
  query.value = '';
  fieldError.value = '';
  createError.value = '';
  announcement.value = copy.labelSelected.replace('{name}', () => label.displayName);
}

function clear() {
  cancelPendingSearch();
  sequence++;
  loading.value = false;
  emit('update:modelValue', '');
  query.value = '';
  fieldError.value = '';
  createError.value = '';
  announcement.value = copy.labelCleared;
}

async function create() {
  if (props.disabled || creating.value || !validName.value || exactMatch.value) return;
  cancelPendingSearch();
  loading.value = false;
  creating.value = true;
  createError.value = '';
  fieldError.value = '';
  const name = trimmed.value;
  const request = session.requestContext();
  const result = await createTodoLabel(request, name);
  if (!current || !request.isCurrent()) return;
  creating.value = false;
  if (result.kind === 'success') {
    rememberLabels([result.data]);
    suggestions.value = [...suggestions.value, result.data];
    emit('update:modelValue', result.data.labelId);
    query.value = '';
    announcement.value = copy.labelCreated;
    return;
  }
  if (result.denied) {
    emit('unavailable', copy.unavailable);
    return;
  }
  if (result.fieldErrors?.length) {
    fieldError.value = result.fieldErrors[0]!.message;
    return;
  }
  createError.value = copy.labelCreateFailed;
}

onMounted(loadInitial);
onBeforeUnmount(() => {
  current = false;
  cancelPendingSearch();
});
</script>

<template>
  <div class="todo-label-field">
    <p v-if="modelValue" class="todo-selected-label">
      <span v-if="selectedName">{{
        copy.labelSelected.replace('{name}', () => selectedName)
      }}</span>
      <span v-else-if="loadError" role="alert" class="error">
        {{ copy.labelLoadFailed }}
        <button
          type="button"
          class="secondary"
          :disabled="disabled || creating"
          @click="search('')"
        >
          {{ messages.session.retry }}
        </button>
      </span>
      <span v-else role="status">{{ copy.labelLoading }}</span>
      <button type="button" class="secondary" :disabled="disabled || creating" @click="clear">
        {{ copy.labelClear }}
      </button>
    </p>
    <label :for="inputId" class="font-semibold">{{ copy.labelOptional }}</label>
    <input
      :id="inputId"
      v-model="query"
      type="text"
      class="field"
      autocomplete="off"
      :disabled="disabled || creating"
      :aria-invalid="!!fieldError || overLimit"
      :aria-describedby="`${inputId}-help`"
      @input="onInput"
    />
    <p :id="`${inputId}-help`" class="body-secondary mt-1 text-sm">{{ copy.labelHelp }}</p>
    <p role="status" aria-live="polite" class="status-region text-sm">{{ announcement }}</p>
    <div v-if="panel" class="todo-label-suggestions">
      <p v-if="overLimit" role="alert" class="error">{{ messages.todoApi.labelName }}</p>
      <p v-else-if="loading" role="status" class="body-secondary">{{ copy.labelLoading }}</p>
      <div v-else-if="loadError" role="alert">
        <p class="error">{{ copy.labelLoadFailed }}</p>
        <button type="button" class="secondary" @click="search(trimmed)">
          {{ messages.session.retry }}
        </button>
      </div>
      <template v-else-if="loaded">
        <p v-if="fieldError" role="alert" class="error">{{ fieldError }}</p>
        <p v-if="exactMatch" class="body-secondary">
          {{ copy.labelExists.replace('{name}', () => exactMatch!.displayName) }}
        </p>
        <ul v-if="suggestions.length" class="todo-label-list">
          <li v-for="label in suggestions" :key="label.labelId">
            <button
              type="button"
              class="secondary"
              :disabled="disabled || creating"
              @click="select(label)"
            >
              {{ copy.labelSelect.replace('{name}', () => label.displayName) }}
            </button>
          </li>
        </ul>
        <p v-if="!suggestions.length && validName" class="body-secondary">
          {{ copy.labelNoMatches.replace('{query}', () => trimmed) }}
        </p>
        <div v-if="validName && !exactMatch" class="form-actions mt-2">
          <button type="button" class="secondary" :disabled="disabled || creating" @click="create">
            {{ creating ? copy.labelCreating : copy.labelCreate.replace('{name}', () => trimmed) }}
          </button>
        </div>
        <div v-if="createError" role="alert" class="mt-2">
          <p class="error">{{ createError }}</p>
          <button type="button" class="secondary" :disabled="disabled || creating" @click="create">
            {{ messages.session.retry }}
          </button>
        </div>
      </template>
    </div>
  </div>
</template>
