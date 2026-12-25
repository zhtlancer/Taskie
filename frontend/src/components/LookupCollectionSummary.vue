<template>
  <section v-if="entries.length" aria-label="本次收录" class="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs dark:border-emerald-800 dark:bg-emerald-950/30">
    <p role="status" class="font-bold text-emerald-800 dark:text-emerald-200">本次收录（{{ entries.length }}）<span v-if="zhCount && enCount" class="ml-2 font-normal">汉字词 {{ zhCount }} · 英语 {{ enCount }}</span></p>
    <ul class="flex flex-wrap gap-1.5 text-slate-700 dark:text-slate-200">
      <li v-for="item in shown" :key="`${item.language}:${item.id}`" class="max-w-full rounded-lg bg-white/80 px-2 py-1 [overflow-wrap:anywhere] dark:bg-slate-900/60">{{ item.text }}</li>
    </ul>
    <button v-if="entries.length > 6" type="button" :disabled="disabled" class="min-h-[44px] px-2 font-bold text-emerald-700 disabled:opacity-40 dark:text-emerald-300" @click="expanded = !expanded">{{ expanded ? '收起本次收录' : `展开其余 ${entries.length - 6} 个收录词条` }}</button>
    <p class="text-slate-500 dark:text-slate-400">仅统计本次新增，关闭查询窗口后清空小结，词条仍保留在词本中。</p>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue';
const props = defineProps({ entries: { type: Array, default: () => [] }, disabled: Boolean });
const expanded = ref(false);
const zhCount = computed(() => props.entries.filter(item => item.language === 'zh').length);
const enCount = computed(() => props.entries.length - zhCount.value);
const shown = computed(() => expanded.value ? props.entries : props.entries.slice(0, 6));
</script>
