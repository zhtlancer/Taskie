<template>
  <section v-if="entries.length" aria-label="本次收录" class="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50/60 p-3 text-xs dark:border-emerald-800 dark:bg-emerald-950/30">
    <p role="status" class="font-bold text-emerald-800 dark:text-emerald-200">本次收录（{{ entries.length }}）<span v-if="zhCount && enCount" class="ml-2 font-normal">汉字词 {{ zhCount }} · 英语 {{ enCount }}</span></p>
    <ul class="flex flex-wrap gap-1.5 text-slate-700 dark:text-slate-200">
      <li v-for="item in shown" :key="`${item.language}:${item.id}`" class="max-w-full rounded-lg bg-white/80 px-2 py-1 [overflow-wrap:anywhere] dark:bg-slate-900/60">{{ item.text }}</li>
    </ul>
    <button v-if="entries.length > 6" type="button" :disabled="disabled" class="min-h-[44px] px-2 font-bold text-emerald-700 disabled:opacity-40 dark:text-emerald-300" @click="expanded = !expanded">{{ expanded ? '收起本次收录' : `展开其余 ${entries.length - 6} 个收录词条` }}</button>
    <label v-if="entries.length > lookupPracticeBatchSize" class="block text-slate-600 dark:text-slate-300">每批最多 {{ lookupPracticeBatchSize }} 个词条
      <select v-model.number="batch" aria-label="收录加练批次" :disabled="disabled" class="mt-1 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 dark:border-slate-700 dark:bg-slate-900">
        <option v-for="(_,index) in Math.ceil(entries.length / lookupPracticeBatchSize)" :key="index" :value="index">第 {{ index + 1 }} 批（{{ index * lookupPracticeBatchSize + 1 }}–{{ Math.min((index + 1) * lookupPracticeBatchSize, entries.length) }}）</option>
      </select>
    </label>
    <button type="button" :disabled="disabled" class="ui-button-primary" @click="openPractice">将本次收录加入今日加练</button>
    <p class="text-slate-500 dark:text-slate-400">仅统计本次新增，关闭查询窗口后清空小结，词条仍保留在词本中。</p>
    <LookupPracticeCollectModal v-if="collection" :child-id="childId" :entries="collection" :generation="generation" @close="collection = null" @busy="$emit('busy',$event)" @practice="goPractice" />
  </section>
</template>

<script setup>
import { computed, ref,watch } from 'vue';
import LookupPracticeCollectModal from './LookupPracticeCollectModal.vue';
import { lookupPracticeBatchSize } from '../utils/lookupPractice';
import { getDataGeneration } from '../utils/session';
const props = defineProps({ entries: { type: Array, default: () => [] }, childId:{type:String,required:true}, disabled: Boolean });
const emit=defineEmits(['busy','navigate']);
const expanded = ref(false),batch=ref(0),collection=ref(null),generation=ref(null);
const zhCount = computed(() => props.entries.filter(item => item.language === 'zh').length);
const enCount = computed(() => props.entries.length - zhCount.value);
const shown = computed(() => expanded.value ? props.entries : props.entries.slice(0, 6));
watch(()=>[props.childId,props.entries],()=>{collection.value=null;batch.value=0;},{flush:'sync'});
function openPractice(){
  if(props.disabled)return;
  generation.value=getDataGeneration();
  collection.value=props.entries.slice(batch.value*lookupPracticeBatchSize,(batch.value+1)*lookupPracticeBatchSize).map(entry=>({...entry}));
}
function goPractice(language){
  if(props.disabled)return;
  collection.value=null;
  emit('navigate',{path:`/child/${props.childId}/word-study`,query:{language},hash:'#today-practice'});
}
</script>
