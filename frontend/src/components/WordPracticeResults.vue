<template>
  <section data-practice-results aria-label="今日加练结果" class="rounded-xl bg-violet-50 dark:bg-violet-950/30 p-3 space-y-3">
    <h3 class="font-bold">今日加练结果</h3>
    <div class="grid grid-cols-2 sm:grid-cols-4 gap-2 text-sm">
      <p>已练 <strong>{{ summary.practiced }}</strong> 项</p><p>实际作答 <strong>{{ summary.attempts }}</strong> 次</p>
      <p>仍需练习 <strong>{{ summary.needs_practice }}</strong> 项</p><p>本日练后独立完成 <strong>{{ summary.improved }}</strong> 项</p>
    </div>
    <p class="text-xs text-slate-600 dark:text-slate-300">{{ date }} · 按实际答题日期统计，同一字词的不同技能分开计项，重复作答计次数。以下比较今日首次与最新加练结果；不含日常学习和独立自测。</p>
    <p v-if="!summary.practiced" class="text-sm text-slate-500 dark:text-slate-400">今天还没有已确认的加练答案，跨日继续也会按实际答题日期统计。</p>
    <details v-else>
      <summary class="min-h-11 py-3 cursor-pointer text-sm font-bold">查看薄弱项与复习安排</summary>
      <ul class="space-y-2">
        <li v-for="row in sorted.slice(0, limit)" :key="row.key" class="rounded-xl bg-white dark:bg-slate-900 p-3 text-sm space-y-1">
          <p class="break-words"><strong>{{ row.text }}</strong> · {{ row.skill === 'recognize' ? '认读' : language === 'en' ? '默写' : '书写' }} · {{ row.latest_result === 'good' ? '最新已独立完成' : '仍需练习' }}</p>
          <p class="text-xs">今日首次：{{ resultName(row.first_result) }} → 最新：{{ resultName(row.latest_result) }} · {{ row.attempts }} 次</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">{{ !row.source_available ? '原词条已删除或改名，仅保留练习记录。' : row.next_due_date ? `当前下次复习：${row.next_due_date}` : '当前暂无复习日期。' }}</p>
          <router-link :to="{ path:`/child/${childId}/word-test`, query:{ language, test:row.test_id } }" class="inline-flex min-h-11 items-center text-brand-600 dark:text-brand-300">查看最新加练 →</router-link>
        </li>
      </ul>
      <button v-if="sorted.length > limit" type="button" class="ui-button-secondary mt-2" @click="limit += 20">再显示 20 项</button>
      <p class="mt-2 text-xs text-slate-500 dark:text-slate-400">复习日期反映当前学习状态，也可能由日常学习更新；原始答案与加练奖励保持不变。</p>
    </details>
  </section>
</template>
<script setup>
import { computed, ref, watch } from 'vue';
const props=defineProps({summary:{type:Object,required:true},date:String,language:String,childId:String});
const limit=ref(20);
const sorted=computed(()=>[...props.summary.items].sort((a,b)=>Number(a.latest_result === 'good')-Number(b.latest_result === 'good')));
const resultName=value=>({good:'独立完成',hinted:'需提示 / 犹豫',again:'还不熟'})[value];
watch(()=>[props.childId,props.language,props.date],()=>limit.value=20);
</script>
