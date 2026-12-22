<script setup lang="ts">
withDefaults(defineProps<{ width?: 'wide' | 'narrow' }>(), { width: 'wide' });
</script>

<template>
  <section class="page-surface" :class="{ 'page-surface--narrow': width === 'narrow' }">
    <slot />
  </section>
</template>
