<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 22 });
</script>

<template>
  <svg
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="2.3"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
    focusable="false"
  >
    <path d="M2.5 20 11 7.2l8.5 12.8" />
    <path d="M11 7.6V2.2" stroke-width="2.4" />
    <path d="M11 2.2h8.2l-1.9 2.5 1.9 2.5H11z" fill="currentColor" stroke="none" />
  </svg>
</template>
