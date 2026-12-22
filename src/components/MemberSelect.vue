<script setup lang="ts">
import { computed } from 'vue';
import { ProfileColorHex } from '../../shared/profilePalette';
import type { TodoMember } from '../../shared/todoContract';
import { messages } from '../i18n/messages';

const props = defineProps<{
  modelValue: string;
  members: TodoMember[];
  inputId: string;
  label: string;
  disabled?: boolean;
  required?: boolean;
  error?: string;
  errorId?: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string] }>();
const copy = messages.todos;
const selected = computed(() =>
  props.members.find((member) => member.memberId === props.modelValue),
);
const selectedColor = computed(() =>
  selected.value?.color ? ProfileColorHex[selected.value.color] : undefined,
);
function memberLabel(member: TodoMember) {
  return member.username ? `${member.displayName} @${member.username}` : member.displayName;
}
</script>

<template>
  <div class="member-select">
    <label :for="inputId" class="font-semibold">{{ label }}</label>
    <div
      class="member-select__control"
      :class="{ 'member-select__control--swatched': !!selectedColor }"
    >
      <span
        v-if="selectedColor"
        class="profile-color-swatch member-select__swatch"
        :style="{ backgroundColor: selectedColor }"
        aria-hidden="true"
      />
      <select
        :id="inputId"
        class="field member-select__field"
        :value="modelValue"
        :disabled="disabled"
        :required="required"
        :aria-invalid="!!error"
        :aria-describedby="error ? errorId : undefined"
        @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)"
      >
        <option value="" disabled>{{ copy.chooseMember }}</option>
        <option v-for="member in members" :key="member.memberId" :value="member.memberId">
          {{ memberLabel(member) }}
        </option>
      </select>
    </div>
    <p v-if="error" :id="errorId" class="error">{{ error }}</p>
  </div>
</template>
