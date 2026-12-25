<template>
  <section aria-label="最近查询" class="space-y-2 text-xs">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <span class="font-bold text-slate-500 dark:text-slate-400">最近查询 · 仅本设备（{{ items.length }}）</span>
      <button v-if="items.length" type="button" :disabled="disabled" class="min-h-[44px] px-2 text-slate-500 dark:text-slate-400 disabled:opacity-40" @click="$emit('clear')">清空查询记录</button>
    </div>
    <p v-if="!items.length" class="text-slate-400 dark:text-slate-500">暂无查询记录</p>
    <div v-else class="flex flex-wrap gap-1.5">
      <button v-for="item in shown" :key="`${item.language}:${item.text}`" type="button" :disabled="disabled"
        :aria-label="`重新查询 ${item.text}`" class="min-h-[44px] min-w-[44px] max-w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-left text-slate-700 dark:text-slate-200 [overflow-wrap:anywhere] disabled:opacity-40"
        @click="$emit('pick', item)">{{ item.text }}</button>
    </div>
    <button v-if="items.length > 6" type="button" :disabled="disabled" class="min-h-[44px] px-2 text-indigo-600 dark:text-indigo-300 disabled:opacity-40" @click="expanded = !expanded">{{ expanded ? '收起查询记录' : `展开其余 ${items.length - 6} 条` }}</button>
    <p v-if="notice" role="status" class="text-amber-700 dark:text-amber-300">{{ notice }}</p>
  </section>
</template>
<script setup>
import { computed, ref } from 'vue';
const props = defineProps({ entries: { type: Array, default: () => [] }, language: String, disabled: Boolean, notice: String });
defineEmits(['pick', 'clear']);
const expanded = ref(false);
const items = computed(() => props.language ? props.entries.filter(item => item.language === props.language) : props.entries);
const shown = computed(() => expanded.value ? items.value : items.value.slice(0, 6));
</script>
