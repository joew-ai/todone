<script setup lang="ts">
import { computed, nextTick, onActivated, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { Capability, hasCapability } from '../../shared/authorizationCapabilities';
import { RecurrenceTemplateStatus, type RecurrenceTemplate } from '../../shared/recurrenceContract';
import type { TodoLabelOption, TodoMember } from '../../shared/todoContract';
import { messages } from '../i18n/messages';
import { templateScheduleText } from '../presentation/recurrencePresentation';
import { listRecurrenceTemplates, retireRecurrenceTemplate } from '../services/recurrenceClient';
import { listTodoAssignees } from '../services/todoClient';
import { useSessionController } from '../session/injection';
import PageSurface from './PageSurface.vue';
import RecurrenceForm from './RecurrenceForm.vue';
import TodoIdentity from './TodoIdentity.vue';

const session = useSessionController();
const copy = messages.routines;
const heading = ref<globalThis.HTMLElement | null>(null);
const alert = ref<globalThis.HTMLElement | null>(null);
const dialog = ref<globalThis.HTMLDialogElement | null>(null);
const templates = ref<RecurrenceTemplate[] | null>(null);
const labels = ref<TodoLabelOption[]>([]);
const members = ref<TodoMember[] | null>(null);
const loading = ref(false);
const writing = ref(false);
const error = ref('');
const announcement = ref('');
const formMode = ref<'create' | 'edit' | null>(null);
const editing = ref<RecurrenceTemplate | undefined>(undefined);
const retireTarget = ref<RecurrenceTemplate | null>(null);
const retireError = ref('');
const context = computed(() => {
  const state = session.state.value;
  if (state.kind === 'ready' && state.context.kind === 'active') return state.context;
  return null;
});
const membership = computed(() => context.value?.membership ?? null);
const canCreate = computed(() =>
  hasCapability(membership.value?.capabilities, Capability.recurrenceTemplateCreate),
);
const activeTemplates = computed(
  () =>
    templates.value?.filter((template) => template.status === RecurrenceTemplateStatus.active) ??
    [],
);
const retiredTemplates = computed(
  () =>
    templates.value?.filter((template) => template.status === RecurrenceTemplateStatus.retired) ??
    [],
);
const labelNames = computed(
  () => new Map(labels.value.map((label) => [label.labelId, label.displayName])),
);
const profile = computed(() => (context.value?.kind === 'active' ? context.value.profile : null));
const memberMap = computed(() => {
  const entries = new Map<
    string,
    Pick<TodoMember, 'memberId' | 'displayName' | 'color'> & { username?: string }
  >((members.value ?? []).map((member) => [member.memberId, member]));
  if (profile.value)
    entries.set(profile.value.memberId, {
      memberId: profile.value.memberId,
      displayName: profile.value.displayName,
      color: profile.value.color,
    });
  return entries;
});
function templateAssignee(template: RecurrenceTemplate) {
  return (
    memberMap.value.get(template.assigneeMemberId) ?? {
      memberId: template.assigneeMemberId,
      displayName: messages.todoApi.member,
    }
  );
}
function templateLabel(template: RecurrenceTemplate) {
  return template.labelId ? (labelNames.value.get(template.labelId) ?? '') : '';
}
function scheduleText(template: RecurrenceTemplate) {
  return templateScheduleText(template);
}
let current = true;
onBeforeUnmount(() => {
  current = false;
  dialog.value?.close();
});
async function unavailable(message: string) {
  templates.value = null;
  members.value = null;
  writing.value = false;
  error.value = message;
  await nextTick();
  alert.value?.focus();
}
function reload(message = '') {
  writing.value = false;
  templates.value = null;
  announcement.value = message;
  heading.value?.focus();
  void load();
}
async function load() {
  if (loading.value || writing.value) return;
  error.value = '';
  loading.value = true;
  const request = session.requestContext();
  const [templateResult, memberResult] = await Promise.all([
    listRecurrenceTemplates(request),
    canCreate.value
      ? listTodoAssignees(request)
      : Promise.resolve({ kind: 'success' as const, data: { members: [] } }),
  ]);
  if (!current || !request.isCurrent()) return;
  loading.value = false;
  if (templateResult.kind === 'error' || memberResult.kind === 'error') {
    if (templateResult.kind === 'error' && templateResult.denied)
      return unavailable(copy.unavailable);
    if (memberResult.kind === 'error' && memberResult.denied) return unavailable(copy.unavailable);
    if (!templates.value && !members.value)
      return unavailable(templateResult.kind === 'error' ? copy.readFailed : copy.membersFailed);
    error.value = copy.stale;
    return;
  }
  templates.value = templateResult.data.templates;
  labels.value = templateResult.data.labels;
  members.value = memberResult.data.members;
}
function openCreate() {
  editing.value = undefined;
  formMode.value = 'create';
  retireError.value = '';
  void nextTick(() => heading.value?.focus());
}
function openEdit(template: RecurrenceTemplate) {
  editing.value = template;
  formMode.value = 'edit';
  retireError.value = '';
  void nextTick(() => heading.value?.focus());
}
function cancelForm() {
  formMode.value = null;
  editing.value = undefined;
  void nextTick(() => heading.value?.focus());
}
function saved(template: RecurrenceTemplate, wasEdit: boolean) {
  formMode.value = null;
  editing.value = undefined;
  reload(wasEdit ? copy.updated : copy.created);
}
async function openRetire(template: RecurrenceTemplate) {
  retireError.value = '';
  retireTarget.value = template;
  await nextTick();
  dialog.value?.showModal();
}
function cancelRetire() {
  if (writing.value) return;
  dialog.value?.close();
  retireTarget.value = null;
  retireError.value = '';
}
async function confirmRetire() {
  const target = retireTarget.value;
  if (!target || writing.value || session.capabilitiesStale.value) return;
  if (!hasCapability(target.allowedActions, Capability.recurrenceTemplateRetire)) return;
  writing.value = true;
  retireError.value = '';
  const request = session.requestContext();
  const result = await retireRecurrenceTemplate(request, target);
  if (!current || !request.isCurrent()) return;
  if (result.kind === 'success') {
    dialog.value?.close();
    retireTarget.value = null;
    reload(copy.retired);
    return;
  }
  writing.value = false;
  if (result.denied) {
    dialog.value?.close();
    retireTarget.value = null;
    retireError.value = '';
    return unavailable(copy.unavailable);
  }
  retireError.value = result.conflict ? messages.recurrenceApi.conflict : result.message;
  await nextTick();
  alert.value?.focus();
}
watch(
  () => session.identityVersion.value,
  () => {
    templates.value = null;
    members.value = null;
    labels.value = [];
    formMode.value = null;
    editing.value = undefined;
    retireTarget.value = null;
    announcement.value = '';
  },
);
onMounted(() => {
  heading.value?.focus();
  void load();
});
onActivated(() => {
  heading.value?.focus();
  if (!templates.value && !loading.value) void load();
});
</script>

<template>
  <PageSurface class="todo-page">
    <div class="todo-heading">
      <h2 ref="heading" tabindex="-1" class="page-heading">{{ copy.title }}</h2>
    </div>
    <p role="status" class="status-region font-semibold" :class="{ 'sr-only': !announcement }">
      {{ announcement }}
    </p>
    <div v-if="error" ref="alert" role="alert" tabindex="-1" class="mb-4">
      <p class="text-danger">{{ error }}</p>
      <button type="button" class="secondary mt-3" :disabled="loading || writing" @click="load">
        {{ copy.retry }}
      </button>
    </div>
    <template v-if="!templates && !members && !error">
      <p role="status" class="min-h-40">{{ copy.loading }}</p>
    </template>
    <template v-else-if="templates && members">
      <div v-if="formMode" class="mb-6">
        <RecurrenceForm
          :key="editing?.templateId ?? 'new'"
          :members="members"
          :timezone="membership?.household.timezone ?? 'UTC'"
          :template="editing"
          @saved="saved($event, !!editing)"
          @cancel="cancelForm"
          @writing="writing = $event"
          @unavailable="unavailable"
        />
      </div>
      <template v-else>
        <div
          v-if="canCreate && (activeTemplates.length || retiredTemplates.length)"
          class="mb-5 flex justify-end"
        >
          <button
            type="button"
            class="primary"
            :disabled="loading || writing || session.capabilitiesStale.value"
            @click="openCreate"
          >
            {{ copy.create }}
          </button>
        </div>
        <section v-if="!activeTemplates.length && !retiredTemplates.length" class="min-h-40">
          <h3 class="page-heading text-xl">{{ copy.empty }}</h3>
          <p class="body-secondary mt-2">
            {{ canCreate ? copy.emptyHelp : copy.emptyHelpChild }}
          </p>
          <button
            v-if="canCreate"
            type="button"
            class="primary mt-4"
            :disabled="loading || writing || session.capabilitiesStale.value"
            @click="openCreate"
          >
            {{ copy.create }}
          </button>
        </section>
        <section v-else class="routine-sections">
          <section v-if="activeTemplates.length" aria-labelledby="active-routines-heading">
            <h3 id="active-routines-heading" class="text-lg font-bold">{{ copy.activeHeading }}</h3>
            <ul class="todo-rows">
              <li
                v-for="template in activeTemplates"
                :key="template.templateId"
                class="routine-row"
              >
                <div class="min-w-0">
                  <div class="routine-title-line">
                    <h4 class="todo-title">{{ template.title }}</h4>
                    <span v-if="templateLabel(template)" class="todo-label">{{
                      templateLabel(template)
                    }}</span>
                  </div>
                  <p class="body-secondary text-sm">{{ scheduleText(template) }}</p>
                  <TodoIdentity :member="templateAssignee(template)" />
                  <div class="form-actions mt-3">
                    <button
                      v-if="
                        hasCapability(template.allowedActions, Capability.recurrenceTemplateEdit)
                      "
                      type="button"
                      class="secondary"
                      :aria-label="copy.edit + ' ' + template.title"
                      :disabled="loading || writing"
                      @click="openEdit(template)"
                    >
                      {{ copy.edit }}
                    </button>
                    <button
                      v-if="
                        hasCapability(template.allowedActions, Capability.recurrenceTemplateRetire)
                      "
                      type="button"
                      class="link"
                      :aria-label="copy.retire + ' ' + template.title"
                      :disabled="loading || writing"
                      @click="openRetire(template)"
                    >
                      {{ copy.retire }}
                    </button>
                  </div>
                </div>
              </li>
            </ul>
          </section>
          <section v-if="retiredTemplates.length" aria-labelledby="retired-routines-heading">
            <h3 id="retired-routines-heading" class="text-lg font-bold">
              {{ copy.retiredHeading }}
            </h3>
            <ul class="todo-rows">
              <li
                v-for="template in retiredTemplates"
                :key="template.templateId"
                class="routine-row"
              >
                <div class="min-w-0">
                  <div class="routine-title-line">
                    <h4 class="todo-title">{{ template.title }}</h4>
                    <span class="todo-label">{{ copy.retiredStatus }}</span>
                  </div>
                  <p class="body-secondary text-sm">{{ scheduleText(template) }}</p>
                  <TodoIdentity :member="templateAssignee(template)" />
                </div>
              </li>
            </ul>
          </section>
        </section>
      </template>
    </template>
    <dialog
      v-if="retireTarget"
      ref="dialog"
      class="todo-dialog surface-card"
      :aria-label="copy.retireHeading"
      @cancel.prevent="cancelRetire"
    >
      <form @submit.prevent="confirmRetire">
        <h3 class="page-heading text-xl">{{ copy.retireHeading }}</h3>
        <p class="my-3 font-semibold">{{ retireTarget.title }}</p>
        <p>{{ copy.retireHelp }}</p>
        <p v-if="retireError" ref="alert" role="alert" tabindex="-1" class="mt-3 text-danger">
          {{ retireError }}
        </p>
        <div class="form-actions mt-6">
          <button
            type="button"
            class="secondary"
            :disabled="writing"
            autofocus
            @click="cancelRetire"
          >
            {{ messages.familyManagement.cancel }}
          </button>
          <button
            type="submit"
            class="primary"
            :disabled="writing || session.capabilitiesStale.value"
          >
            {{ writing ? copy.saving : copy.retireConfirm }}
          </button>
        </div>
      </form>
    </dialog>
  </PageSurface>
</template>
