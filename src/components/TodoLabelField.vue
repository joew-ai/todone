<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Check, Plus, Tag, X } from '@lucide/vue';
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
const allLabels = ref<TodoLabel[]>([]);
const suggestions = ref<TodoLabel[]>([]);
const query = ref('');
const open = ref(false);
const loading = ref(false);
const loaded = ref(false);
const loadError = ref(false);
const creating = ref(false);
const createError = ref('');
const fieldError = ref('');
const announcement = ref('');
const activeIndex = ref(-1);
const root = ref<globalThis.HTMLElement | null>(null);
const input = ref<globalThis.HTMLInputElement | null>(null);
let sequence = 0;
let current = true;
let debounceTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
let controller: { abort: () => void } | null = null;
const SEARCH_DEBOUNCE_MS = 200;

type Option =
  | { kind: 'label'; key: string; id: string; label: TodoLabel }
  | { kind: 'create'; key: string; id: string };

const trimmed = computed(() => query.value.trim());
const validName = computed(() => isValidTodoLabelName(trimmed.value));
const overLimit = computed(() => trimmed.value.length > 0 && !validName.value);
const exactMatch = computed(() => {
  if (!trimmed.value) return undefined;
  const key = todoLabelComparisonKey(trimmed.value);
  return (
    suggestions.value.find((label) => todoLabelComparisonKey(label.displayName) === key) ??
    labels.value.find((label) => todoLabelComparisonKey(label.displayName) === key)
  );
});
const selected = computed(() =>
  props.modelValue ? labels.value.find((label) => label.labelId === props.modelValue) : undefined,
);
const selectedName = computed(() => selected.value?.displayName ?? '');
const panelOpen = computed(() => open.value && !props.disabled);
const optionList = computed<Option[]>(() => {
  const options: Option[] = suggestions.value.map((label, index) => ({
    kind: 'label',
    key: label.labelId,
    id: `${props.inputId}-option-${index}`,
    label,
  }));
  if (validName.value && !exactMatch.value && !creating.value) {
    options.push({
      kind: 'create',
      key: 'create',
      id: `${props.inputId}-option-create`,
    });
  }
  return options;
});
const activeOptionId = computed(() =>
  panelOpen.value && activeIndex.value >= 0 ? optionList.value[activeIndex.value]?.id : undefined,
);
watch(optionList, (options) => {
  if (!options.length) activeIndex.value = -1;
  else if (activeIndex.value >= options.length) activeIndex.value = options.length - 1;
});
watch(
  () => props.disabled,
  (disabled) => {
    if (disabled) open.value = false;
  },
);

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
    rememberLabels(result.data.labels);
    if (!prefix) {
      allLabels.value = result.data.labels;
      if (!trimmed.value) suggestions.value = result.data.labels;
    } else {
      suggestions.value = result.data.labels;
    }
    activeIndex.value = optionList.value.length ? 0 : -1;
    return;
  }
  suggestions.value = [];
  activeIndex.value = -1;
  if (result.denied) {
    emit('unavailable', copy.unavailable);
    return;
  }
  loadError.value = true;
}

function loadInitial() {
  void search('');
}

function onFocus() {
  if (props.disabled) return;
  open.value = true;
  if (!loaded.value) {
    void search('');
    return;
  }
  if (!trimmed.value) suggestions.value = allLabels.value;
  if (activeIndex.value < 0 && optionList.value.length) activeIndex.value = 0;
}

function onInput() {
  fieldError.value = '';
  createError.value = '';
  announcement.value = '';
  open.value = true;
  cancelPendingSearch();
  sequence++;
  loadError.value = false;
  const prefix = trimmed.value;
  if (!prefix) {
    loading.value = false;
    suggestions.value = allLabels.value;
    activeIndex.value = optionList.value.length ? 0 : -1;
    return;
  }
  if ([...prefix].length > 40) {
    loading.value = false;
    suggestions.value = [];
    activeIndex.value = -1;
    return;
  }
  loading.value = true;
  suggestions.value = [];
  activeIndex.value = -1;
  debounceTimer = globalThis.setTimeout(() => {
    debounceTimer = null;
    void search(prefix);
  }, SEARCH_DEBOUNCE_MS);
}

function close() {
  open.value = false;
  activeIndex.value = -1;
}

function onFocusOut(event: globalThis.FocusEvent) {
  const next = event.relatedTarget;
  if (next instanceof globalThis.Node && root.value?.contains(next)) return;
  close();
}

async function select(label: TodoLabel) {
  cancelPendingSearch();
  sequence++;
  loading.value = false;
  open.value = false;
  emit('update:modelValue', label.labelId);
  query.value = '';
  fieldError.value = '';
  createError.value = '';
  announcement.value = copy.labelSelected.replace('{name}', () => label.displayName);
  await nextTick();
  input.value?.focus();
  open.value = false;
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
    allLabels.value = [...allLabels.value, result.data];
    suggestions.value = [...suggestions.value, result.data];
    emit('update:modelValue', result.data.labelId);
    query.value = '';
    open.value = false;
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

function activateOption(option: Option) {
  if (option.kind === 'create') void create();
  else void select(option.label);
}

function moveActive(delta: number) {
  if (!open.value) open.value = true;
  const options = optionList.value;
  if (!options.length) return;
  const next =
    activeIndex.value < 0
      ? delta > 0
        ? 0
        : options.length - 1
      : (activeIndex.value + delta + options.length) % options.length;
  activeIndex.value = next;
  void nextTick(() => {
    const id = options[next]?.id;
    if (id) globalThis.document.getElementById(id)?.scrollIntoView({ block: 'nearest' });
  });
}

function chooseActive() {
  if (!open.value) {
    open.value = true;
    return;
  }
  const option = optionList.value[activeIndex.value] ?? optionList.value[0];
  if (option) activateOption(option);
}

function onKeydown(event: globalThis.KeyboardEvent) {
  if (event.key === 'ArrowDown') {
    event.preventDefault();
    moveActive(1);
  } else if (event.key === 'ArrowUp') {
    event.preventDefault();
    moveActive(-1);
  } else if (event.key === 'Enter') {
    if (open.value) {
      event.preventDefault();
      chooseActive();
    }
  } else if (event.key === 'Escape' && open.value) {
    event.preventDefault();
    close();
  } else if (event.key === 'Tab') {
    close();
  }
}

onMounted(loadInitial);
onBeforeUnmount(() => {
  current = false;
  cancelPendingSearch();
});
</script>

<template>
  <div ref="root" class="todo-label-field">
    <label :for="inputId" class="font-semibold">{{ copy.labelOptional }}</label>
    <div v-if="modelValue" class="todo-selected-label">
      <span v-if="selectedName" class="label-chip">
        <Tag :size="15" aria-hidden="true" />
        <span class="label-chip__name">{{ selectedName }}</span>
        <button
          type="button"
          class="label-chip__remove"
          :disabled="disabled || creating"
          :aria-label="copy.labelClear"
          @click="clear"
        >
          <X :size="16" aria-hidden="true" />
        </button>
      </span>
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
    </div>
    <div class="label-combobox">
      <input
        :id="inputId"
        ref="input"
        v-model="query"
        type="text"
        class="field"
        autocomplete="off"
        role="combobox"
        aria-autocomplete="list"
        :aria-expanded="panelOpen"
        :aria-controls="`${inputId}-listbox`"
        :aria-activedescendant="activeOptionId"
        :disabled="disabled || creating"
        :aria-invalid="!!fieldError || overLimit"
        :aria-describedby="`${inputId}-help`"
        @input="onInput"
        @focus="onFocus"
        @blur="onFocusOut"
        @keydown="onKeydown"
      />
      <div v-if="panelOpen" class="label-combobox__panel">
        <p v-if="loading" role="status" class="label-combobox__status">
          {{ copy.labelLoading }}
        </p>
        <div v-else-if="overLimit" role="alert" class="label-combobox__status error">
          {{ messages.todoApi.labelName }}
        </div>
        <div v-else-if="loadError" role="alert" class="label-combobox__status">
          <p class="error">{{ copy.labelLoadFailed }}</p>
          <button type="button" class="secondary" @click="search(trimmed)">
            {{ messages.session.retry }}
          </button>
        </div>
        <template v-else>
          <p v-if="!suggestions.length && !trimmed" role="status" class="label-combobox__status">
            {{ copy.labelEmpty }}
          </p>
          <p v-else-if="exactMatch" class="label-combobox__status">
            {{ copy.labelExists.replace('{name}', () => exactMatch!.displayName) }}
          </p>
          <p v-else-if="!suggestions.length && trimmed && validName" class="label-combobox__status">
            {{ copy.labelNoMatches.replace('{query}', () => trimmed) }}
          </p>
          <ul
            v-if="optionList.length"
            :id="`${inputId}-listbox`"
            role="listbox"
            class="label-combobox__list"
            :aria-label="copy.labelOptional"
          >
            <li
              v-for="(option, index) in optionList"
              :id="option.id"
              :key="option.key"
              role="option"
              :aria-selected="index === activeIndex"
              class="label-combobox__option"
              :class="{
                'label-combobox__option--active': index === activeIndex,
                'label-combobox__option--create': option.kind === 'create',
              }"
              @pointerdown.prevent
              @click="activateOption(option)"
              @mouseenter="activeIndex = index"
            >
              <template v-if="option.kind === 'label'">
                <span class="min-w-0 flex-1">{{ option.label.displayName }}</span>
                <Check v-if="option.label.labelId === modelValue" :size="17" aria-hidden="true" />
              </template>
              <template v-else>
                <Plus :size="16" aria-hidden="true" />
                <span>{{ copy.labelCreate.replace('{name}', () => trimmed) }}</span>
              </template>
            </li>
          </ul>
        </template>
        <p v-if="fieldError" role="alert" class="label-combobox__status error">
          {{ fieldError }}
        </p>
        <div v-if="createError" role="alert" class="label-combobox__status">
          <p class="error">{{ createError }}</p>
          <button type="button" class="secondary" :disabled="disabled || creating" @click="create">
            {{ messages.session.retry }}
          </button>
        </div>
      </div>
    </div>
    <p :id="`${inputId}-help`" class="body-secondary mt-1 text-sm">{{ copy.labelHelp }}</p>
    <p role="status" aria-live="polite" class="status-region text-sm">{{ announcement }}</p>
  </div>
</template>
