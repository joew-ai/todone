<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import { ChevronDown, LogOut, ShieldCheck, UserRound } from '@lucide/vue';
import { Capability, hasCapability } from '../../shared/authorizationCapabilities';
import { ProfileColorHex } from '../../shared/profilePalette';
import { messages } from '../i18n/messages';
import { activeCapabilities, activeMembership, activeProfile } from '../presentation/appContext';
import { AppRouteName } from '../router/routes';
import { useSessionController } from '../session/injection';

const session = useSessionController();
const route = useRoute();
const router = useRouter();
const root = ref<globalThis.HTMLElement | null>(null);
const trigger = ref<globalThis.HTMLButtonElement | null>(null);
const panel = ref<globalThis.HTMLElement | null>(null);
const open = ref(false);
const copy = messages.navigation;
const displayName = computed(
  () => activeProfile.value?.displayName ?? activeMembership.value?.username ?? '',
);
const username = computed(() => activeMembership.value?.username ?? '');
const householdName = computed(() => activeMembership.value?.household.name ?? '');
const initials = computed(() => {
  const words = displayName.value.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return '?';
  const letters = words.length > 1 ? words[0]![0]! + words.at(-1)![0]! : words[0]!.slice(0, 2);
  return letters.toUpperCase();
});
const avatarColor = computed(() =>
  activeProfile.value?.color ? ProfileColorHex[activeProfile.value.color] : undefined,
);
function close(returnFocus = false) {
  if (!open.value) return;
  open.value = false;
  if (returnFocus) void nextTick(() => trigger.value?.focus());
}
async function toggle() {
  open.value = !open.value;
  if (open.value) await nextTick();
}
async function openAndFocusFirst() {
  open.value = true;
  await nextTick();
  panel.value?.querySelector<globalThis.HTMLElement>('a, button')?.focus();
}
function onDocumentPointerDown(event: globalThis.PointerEvent) {
  if (!open.value) return;
  if (root.value && event.target instanceof globalThis.Node && !root.value.contains(event.target))
    close();
}
function onKeydown(event: globalThis.KeyboardEvent) {
  if (event.key === 'Escape' && open.value) {
    event.preventDefault();
    close(true);
  }
}
async function signOut() {
  open.value = false;
  session.signOut();
  await router.replace({ name: AppRouteName.signIn });
}
watch(
  () => route.fullPath,
  () => close(),
);
onMounted(() => {
  globalThis.document.addEventListener('pointerdown', onDocumentPointerDown);
  globalThis.document.addEventListener('keydown', onKeydown);
});
onBeforeUnmount(() => {
  globalThis.document.removeEventListener('pointerdown', onDocumentPointerDown);
  globalThis.document.removeEventListener('keydown', onKeydown);
});
</script>

<template>
  <div ref="root" class="account-menu">
    <button
      ref="trigger"
      type="button"
      class="account-menu__trigger"
      aria-haspopup="true"
      :aria-expanded="open"
      aria-controls="account-menu-panel"
      :aria-label="copy.accountMenuFor.replace('{name}', () => displayName)"
      @click="toggle"
      @keydown.down.prevent="openAndFocusFirst"
    >
      <span
        class="account-menu__avatar"
        :style="avatarColor ? { backgroundColor: avatarColor } : undefined"
        aria-hidden="true"
      >
        {{ initials }}
      </span>
      <span class="account-menu__name">{{ displayName }}</span>
      <span class="account-menu__chevron" aria-hidden="true">
        <ChevronDown :size="16" />
      </span>
    </button>
    <div v-if="open" id="account-menu-panel" ref="panel" class="account-menu__panel">
      <div class="account-menu__identity">
        <p class="body-strong font-semibold">{{ displayName }}</p>
        <p class="body-secondary text-sm">@{{ username }}</p>
        <p v-if="householdName" class="body-muted text-sm">{{ householdName }}</p>
      </div>
      <RouterLink
        v-if="hasCapability(activeCapabilities, Capability.profileSelfRead)"
        :to="{ name: AppRouteName.profile }"
        class="account-menu__item"
      >
        <UserRound :size="18" aria-hidden="true" />
        {{ copy.myProfile }}
      </RouterLink>
      <RouterLink
        v-if="hasCapability(activeCapabilities, Capability.recoveryEmailSelfManage)"
        :to="{ name: AppRouteName.security }"
        class="account-menu__item"
      >
        <ShieldCheck :size="18" aria-hidden="true" />
        {{ copy.securityTitle }}
      </RouterLink>
      <button type="button" class="account-menu__item account-menu__sign-out" @click="signOut">
        <LogOut :size="18" aria-hidden="true" />
        {{ messages.bootstrap.signOut }}
      </button>
    </div>
  </div>
</template>
