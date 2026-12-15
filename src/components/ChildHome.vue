<script setup lang="ts">
import { app } from '../../app.config';
import { computed, nextTick, onActivated, onDeactivated, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Capability, hasCapability } from '../../shared/authorizationCapabilities';
import { messages } from '../i18n/messages';
import { useSessionController } from '../session/injection';
import { AppRouteName } from '../router/routes';
import TodoPage from './TodoPage.vue';

const route = useRoute();
const router = useRouter();
const session = useSessionController();
const active = ref(true);
const heading = ref<globalThis.HTMLElement | null>(null);
const created = ref(false);
const context = computed(() => {
  const state = session.state.value;
  if (state.kind === 'ready' && state.context.kind === 'active') return state.context;
  return null;
});
const canRead = computed(() =>
  hasCapability(
    context.value?.membership.capabilities,
    route.name === AppRouteName.todoHistory ? Capability.todoHistory : Capability.todoList,
  ),
);

async function signOut(): Promise<void> {
  session.signOut();
  await router.replace({ name: AppRouteName.signIn });
}
async function showAssignment() {
  created.value = true;
  await router.replace({ name: AppRouteName.childHome });
}

// The framework keeps route components alive. Unmount private rows, pending effects
// and the draft on exit so neither stale content nor delayed results survive a visit.
watch(
  () => route.name,
  (name) => {
    if (name !== AppRouteName.childHome) created.value = false;
  },
);
onDeactivated(() => {
  active.value = false;
});
onActivated(async () => {
  active.value = true;
  await nextTick();
  heading.value?.focus();
});
</script>

<template>
  <TodoPage
    v-if="
      active &&
      context &&
      canRead &&
      (route.name === AppRouteName.childHome ||
        route.name === AppRouteName.newTodo ||
        route.name === AppRouteName.todoHistory)
    "
    :key="route.name"
    :membership="context.membership"
    :profile="context.profile"
    :creating="route.name === AppRouteName.newTodo"
    :created="created"
    :history="route.name === AppRouteName.todoHistory"
    @created="showAssignment"
    @sign-out="signOut"
  />
  <section
    v-else-if="active && context"
    class="surface-card mx-auto max-w-xl border-profile-mid bg-profile-light p-5 sm:p-8"
  >
    <h2 ref="heading" tabindex="-1" class="page-heading text-xl">{{ app.child.title }}</h2>
    <p class="body-secondary mt-2">{{ messages.navigation.workInProgress }}</p>
    <div class="form-actions mt-4">
      <button type="button" class="secondary" @click="signOut">
        {{ messages.bootstrap.signOut }}
      </button>
    </div>
  </section>
</template>
