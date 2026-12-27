<template>
  <section class="w-full space-y-3 text-left [overflow-wrap:anywhere]" :aria-busy="loading" data-word-entry-learning>
    <p v-if="loading" role="status" class="text-xs text-slate-500 dark:text-slate-400">{{ entry ? '正在刷新学习状态，当前显示上次读取的数据，暂时不能编辑。' : '正在读取词条学习状态…' }}</p>
    <div v-if="error" class="space-y-2">
      <p role="alert" class="text-sm text-rose-600 dark:text-rose-300">{{ entry ? '更新未成功，当前显示上次读取的数据。' : '' }}{{ error }}</p>
      <button type="button" :disabled="loading" class="ui-button-secondary" @click="load">重试读取学习状态</button>
    </div>
    <div v-if="entry" class="rounded-2xl border border-emerald-200 dark:border-emerald-800 p-4 space-y-3 bg-emerald-50/40 dark:bg-emerald-950/20">
      <p class="font-bold text-emerald-700 dark:text-emerald-300">{{ language === 'zh' ? '已在生字生词本' : '✅ 已在单词本中' }}</p>
      <p class="text-sm font-bold">「{{ entry.char || entry.word }}」· 手工标记：{{ entry.is_mastered ? '已掌握' : '未掌握' }}</p>
      <div v-if="language === 'en'" data-saved-learning-content class="rounded-xl bg-white dark:bg-slate-900 p-3 space-y-1 text-sm">
        <p class="text-xs font-bold text-slate-500 dark:text-slate-400">已保存的学习释义</p>
        <p v-if="entry.phonetic_uk" class="text-xs text-cyan-700 dark:text-cyan-300">英 /{{ entry.phonetic_uk }}/</p>
        <p v-if="entry.phonetic_us" class="text-xs text-cyan-700 dark:text-cyan-300">美 /{{ entry.phonetic_us }}/</p>
        <p v-if="!entry.phonetic_uk && !entry.phonetic_us && entry.phonetic" class="text-xs text-cyan-700 dark:text-cyan-300">/{{ entry.phonetic }}/</p>
        <p v-if="entry.definition_zh">{{ entry.definition_zh }}</p>
        <p v-if="entry.definition_en">{{ entry.definition_en }}</p>
        <p v-if="!entry.definition_zh && !entry.definition_en" class="text-slate-500 dark:text-slate-400">尚未填写学习释义</p>
      </div>
      <p v-else class="text-sm">词条读音：{{ entry.pinyin || '尚未设置' }}</p>
      <p v-if="language === 'zh' && entry.categories.includes('explain')" class="text-sm font-bold">
        口头解释 · {{ entry.explain_mastered ? '已掌握' : '待掌握' }}{{ role === 'parent' ? '（打开词条详情可确认）' : '（由家长确认）' }}
      </p>
      <WordBookTags :books="entry.books" />
      <p v-if="!entry.books?.length" class="text-xs text-slate-500 dark:text-slate-400">当前未归入词本</p>
      <div class="flex flex-wrap gap-2 text-xs">
        <span v-for="key in entry.categories" :key="key" class="rounded-lg border px-2 py-1" :class="category(key)?.chip">{{ category(key)?.label || key }}</span>
        <span v-if="!entry.categories.length" class="text-slate-500 dark:text-slate-400">未设置要求标记</span>
      </div>
      <p v-if="language === 'en'" class="text-xs text-slate-600 dark:text-slate-300">默写大小写：{{ entry.strict_case ? '严格区分' : '不区分' }}（可在单词本详情中修改）</p>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <div v-for="skill in entry.skills" :key="skill.skill" class="rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 p-3 space-y-1 text-xs" :data-entry-skill="skill.skill">
          <p class="font-bold">{{ skillLabel(skill.skill) }} · {{ { unlearned: '尚未学习', learning: '复习中', due: '待复习' }[skill.status] }}</p>
          <p>最近学习：{{ skill.last_review_date || '—' }}</p><p>下次复习：{{ skill.next_due_date || '—' }}</p>
          <p class="text-slate-500 dark:text-slate-400">{{ planMessage(skill) }}</p>
          <button v-if="role === 'parent' && ['disabled', 'outside_scope', 'no_new_target', 'no_review_target'].includes(skill.plan_status)" type="button" :disabled="!canEdit" class="ui-button-secondary mt-2" :aria-label="`配置${skillLabel(skill.skill)}计划`"
            @click="$emit('navigate', { path: '/parent/word-plans', query: { child: childId, language, skill: skill.skill } })">配置{{ skillLabel(skill.skill) }}计划 →</button>
        </div>
      </div>
      <p v-if="notice" role="status" class="text-sm font-bold text-emerald-700 dark:text-emerald-300">{{ notice }}</p>
      <div class="flex flex-wrap gap-2">
        <button type="button" :disabled="!canEdit" class="ui-button-primary" @click="action = 'practice'">加入今日加练</button>
        <button type="button" :disabled="!canEdit" class="ui-button-secondary" @click="action = 'categories'">修改要求</button>
        <button type="button" :disabled="!canEdit" class="ui-button-primary" @click="action = 'relearn'">需要重新学习</button>
        <button type="button" :disabled="!canEdit" class="ui-button-secondary" @click="$emit('navigate', { path: `/child/${childId}/characters`, query: { lang: language, entry: entry.id } })">打开词条详情</button>
        <button type="button" :disabled="loading" class="ui-button-secondary" @click="load">重新读取学习状态</button>
      </div>
    </div>
    <button v-if="practiceAdded" type="button" :disabled="!canEdit" class="ui-button-secondary" @click="$emit('navigate', { path:`/child/${childId}/word-study`, query:{ language }, hash:'#today-practice' })">查看今日加练 →</button>
    <WordPracticeFormModal v-if="action === 'practice' && entry" :child-id="childId" :language="language" :entry="entry" @close="action = ''" @busy="$emit('busy', $event)" @saved="practiceSaved" />
    <WordEntryLearningModal v-else-if="action && entry" :key="`${entry.id}:${action}`" :entry="entry" :action="action" @close="action = ''" @busy="$emit('busy', $event)" @saved="saved" />
  </section>
</template>

<script setup>
import { ref, computed, watch } from 'vue';
import api from '../api/client';
import WordBookTags from './WordBookTags.vue';
import WordEntryLearningModal from './WordEntryLearningModal.vue';
import WordPracticeFormModal from './WordPracticeFormModal.vue';
import { CATEGORIES } from '../utils/wordBook';
import { ENGLISH_CATEGORIES } from '../utils/englishWord';
import { useAsyncScope } from '../composables/useAsyncScope';
import { notifyWordBooks } from '../composables/useWordBooks';
import { currentRole } from '../utils/session';
const props = defineProps({ childId: String, language: String, text: String, refresh: Number });
const emit = defineEmits(['resolved', 'busy', 'saved', 'navigate']);
const entry = ref(null), loading = ref(false), error = ref(''), action = ref(''), notice = ref('');
const practiceAdded = ref(false);
const role = ref(currentRole());
const canEdit = computed(() => Boolean(entry.value) && !loading.value && !error.value);
let controller, serial = 0;
const { capture } = useAsyncScope(() => [props.childId, props.language, props.text], () => {
  controller?.abort(); serial++; action.value = ''; entry.value = null; notice.value = ''; error.value = ''; loading.value = false;
  role.value = currentRole(); emit('resolved', null, false);
  practiceAdded.value = false;
});
const category = key => (props.language === 'zh' ? CATEGORIES : ENGLISH_CATEGORIES).find(row => row.key === key);
const skillLabel = skill => skill === 'recognize' ? '认读' : props.language === 'zh' ? '书写' : '默写';
function planMessage(skill) {
  return { eligible: '符合当前计划范围，按学习日和数量安排', disabled: '未启用此技能的学习计划', outside_scope: '不在当前计划范围内，或词本读音需核对',
    no_definition: '缺少学习释义，请打开词条详情补充后再安排', no_new_target: '当前计划每日新学数量为 0', no_review_target: '当前计划每日复习数量为 0' }[skill.plan_status];
}
async function load() {
  const current = capture(), request = ++serial;
  controller?.abort(); controller = new AbortController();
  notice.value = ''; error.value = ''; emit('resolved', entry.value, false);
  if (!props.text?.trim()) { loading.value = false; emit('resolved', null, true); return; }
  loading.value = true;
  try {
    const result = await api.lookupWordEntryLearning(props.childId, props.language, props.text, controller.signal);
    if (!current() || request !== serial) return;
    entry.value = result; emit('resolved', result, true);
  } catch (err) {
    if (current() && request === serial) error.value = err?.message || '学习状态读取失败，请重试';
  } finally { if (current() && request === serial) loading.value = false; }
}
function saved(result) {
  const wasRelearn = action.value === 'relearn';
  entry.value = result; action.value = '';
  notice.value = wasRelearn ? '已标记需要重新学习，请查看各技能的计划安排说明。' : '学习要求已保存，复习周期不变。';
  emit('resolved', result, true); emit('saved', result); notifyWordBooks(props.childId, props.language);
}
function practiceSaved() {
  action.value = ''; practiceAdded.value = true;
  notice.value = '已收集到加练清单；重复技能会合并，可继续查词后集中练习。';
}
watch(() => [props.childId, props.language, props.text, props.refresh], load, { immediate: true });
</script>
