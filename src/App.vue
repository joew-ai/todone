<script setup lang="ts">
import { app } from '../app.config';
import { Capability, hasCapability } from '../shared/authorizationCapabilities';
import { ListTodo, Plus, Repeat2, UsersRound } from '@lucide/vue';
import { computed } from 'vue';
import { RouterLink, RouterView, useRoute } from 'vue-router';
import { activeCapabilities, activeMembership } from './presentation/appContext';
import { messages } from './i18n/messages';
import { AppRouteName } from './router/routes';
import AccountMenu from './components/AccountMenu.vue';
import SummitTrailFlag from './components/SummitTrailFlag.vue';

const route = useRoute();
const inTodoSection = computed(
  () =>
    route?.name === AppRouteName.childHome ||
    route?.name === AppRouteName.todoHistory ||
    route?.name === AppRouteName.newTodo,
);
const inRoutineSection = computed(() => route?.name === AppRouteName.routines);
const inFamilySection = computed(() =>
  [
    AppRouteName.family,
    AppRouteName.newChild,
    AppRouteName.resetChildPassword,
    AppRouteName.newParent,
  ].some((name) => name === route?.name),
);
const hasApplicationNavigation = computed(() =>
  hasCapability(activeCapabilities.value, Capability.householdRead),
);
const showAccountMenu = computed(() => activeMembership.value !== null);
</script>

<template>
  <a href="#main-content" class="skip-link">Skip to main content</a>
  <header class="app-header border-b border-action-deep/15 bg-action-deep text-profile-on">
    <div class="app-header__inner">
      <h1 class="flex shrink-0 items-center gap-2 text-xl font-semibold tracking-tight">
        <SummitTrailFlag :size="22" />
        {{ app.name }}
      </h1>
      <nav v-if="hasApplicationNavigation" class="app-header__nav" aria-label="Application">
        <RouterLink
          v-if="hasCapability(activeCapabilities, Capability.childManage)"
          :to="{ name: AppRouteName.family }"
          class="app-navigation-link"
          :class="{ 'router-link-exact-active': inFamilySection }"
          :aria-current="inFamilySection ? 'page' : undefined"
        >
          <UsersRound :size="18" aria-hidden="true" />
          Family
        </RouterLink>
        <RouterLink
          v-if="
            hasCapability(activeCapabilities, Capability.todoList) ||
            !hasCapability(activeCapabilities, Capability.childManage)
          "
          :to="{ name: AppRouteName.childHome }"
          :class="{ 'router-link-exact-active': inTodoSection }"
          :aria-current="inTodoSection ? 'page' : undefined"
          class="app-navigation-link"
        >
          <ListTodo :size="18" aria-hidden="true" />
          {{
            hasCapability(activeCapabilities, Capability.todoListHousehold)
              ? messages.todos.nav
              : app.child.link
          }}
        </RouterLink>
        <RouterLink
          v-if="
            hasCapability(activeCapabilities, Capability.recurrenceTemplateRead) &&
            hasCapability(activeCapabilities, Capability.recurrenceTemplateCreate)
          "
          :to="{ name: AppRouteName.routines }"
          class="app-navigation-link"
          :class="{ 'router-link-exact-active': inRoutineSection }"
          :aria-current="inRoutineSection ? 'page' : undefined"
        >
          <Repeat2 :size="18" aria-hidden="true" />
          {{ messages.routines.nav }}
        </RouterLink>
      </nav>
      <div
        v-if="hasCapability(activeCapabilities, Capability.todoCreate) || showAccountMenu"
        class="app-header__actions"
      >
        <RouterLink
          v-if="hasCapability(activeCapabilities, Capability.todoCreate)"
          :to="{ name: AppRouteName.newTodo }"
          class="app-navigation-link todo-create-link"
        >
          <Plus :size="18" aria-hidden="true" />
          {{ messages.todos.create }}
        </RouterLink>
        <AccountMenu v-if="showAccountMenu" />
      </div>
    </div>
  </header>

  <main id="main-content" class="mx-auto max-w-5xl px-4 py-6 sm:px-6 lg:px-8">
    <RouterView v-slot="{ Component }">
      <KeepAlive>
        <component :is="Component" />
      </KeepAlive>
    </RouterView>
  </main>
</template>
