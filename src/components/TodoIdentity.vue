<script setup lang="ts">
import { ProfileColorHex } from '../../shared/profilePalette';
import type { TodoMember } from '../../shared/todoContract';
import { messages } from '../i18n/messages';

defineProps<{ member: Pick<TodoMember, 'displayName' | 'color' | 'username'> }>();
</script>

<template>
  <span class="inline-flex min-w-0 items-center gap-2">
    <span
      v-if="member.color"
      class="profile-color-swatch"
      aria-hidden="true"
      :style="{ backgroundColor: ProfileColorHex[member.color] }"
    />
    <span>
      {{ member.displayName }}
      <span v-if="member.username" class="body-secondary text-sm">@{{ member.username }}</span>
      <span v-if="!member.color" class="body-secondary block text-sm">
        {{ messages.parentAccounts.profilePending }}
      </span>
    </span>
  </span>
</template>
