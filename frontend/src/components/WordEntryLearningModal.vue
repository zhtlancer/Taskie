<template>
  <UiDialog :title="action === 'relearn' ? '需要重新学习' : '修改学习要求'" :busy="saving" @close="$emit('close')">
    <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
    <p v-if="error" role="alert" class="mb-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
    <form @submit.prevent="save">
      <fieldset :disabled="saving || draft.available || draft.pending" class="space-y-4 min-w-0">
        <p class="text-xl font-black break-words">{{ entry.char || entry.word }}</p>
        <div class="space-y-2">
          <p class="text-sm font-bold">要求与问题标记（可多选）</p>
          <label v-for="category in categories" :key="category.key" class="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 px-3 text-sm">
            <input v-model="form.categories" :disabled="role !== 'parent' && entry.categories.includes(category.key)" type="checkbox" :value="category.key" class="h-5 w-5" />{{ category.label }}
          </label>
          <p class="text-xs text-slate-500 dark:text-slate-400">这些是词条的分类和学习要求，不代表实际复习进度。孩子可增加标记，移除已有标记需要家长操作。</p>
        </div>
        <div v-if="action === 'relearn'" class="space-y-2">
          <p class="text-sm font-bold">需要重新学习哪些技能？</p>
          <label v-for="skill in skills" :key="skill.key" class="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 px-3 text-sm">
            <input v-model="form.skills" type="checkbox" :value="skill.key" class="h-5 w-5" />{{ skill.label }}
          </label>
          <p class="text-xs text-slate-500 dark:text-slate-400">词条会改为未掌握。所选技能的已有复习从起点继续，复习日期提前到明天或更早的原定日期；未学过的按新学安排。</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">沿用家长设置的学习日、数量和范围，不保证明天一定出现。保留历史记录、其他技能进度、今天已有清单、积分和用时。</p>
        </div>
        <p v-else class="text-xs text-slate-500 dark:text-slate-400">本次只保存要求标记，不改变掌握状态或复习周期。</p>
        <button type="submit" :disabled="action === 'relearn' && !form.skills.length" class="ui-button-primary w-full">{{ saving ? '正在保存…' : action === 'relearn' ? '确认加入后续学习' : '保存要求' }}</button>
      </fieldset>
    </form>
  </UiDialog>
</template>

<script setup>
import { reactive, ref, onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { CATEGORIES } from '../utils/wordBook';
import { ENGLISH_CATEGORIES } from '../utils/englishWord';
import { currentRole, getDataGeneration } from '../utils/session';
import { useAsyncScope } from '../composables/useAsyncScope';
import { useFormDraft } from '../composables/useFormDraft';
import api from '../api/client';
const props = defineProps({ entry: { type: Object, required: true }, action: String });
const emit = defineEmits(['close', 'saved', 'busy']);
const role = currentRole(), generation = getDataGeneration();
const categories = props.entry.language === 'zh' ? CATEGORIES : ENGLISH_CATEGORIES;
const skills = [{ key: 'recognize', label: '认读' }, { key: 'write', label: props.entry.language === 'zh' ? '书写' : '默写' }];
const defaults = props.entry.categories;
const defaultSkills = skills.filter(skill => defaults.some(key => (skill.key === 'write' ? ['needs_write', 'fix_strokes', 'write'] : ['fix_pinyin', 'needs_recognize', 'recognize']).includes(key))).map(skill => skill.key);
const form = reactive({ categories: [...defaults], skills: defaultSkills.length ? defaultSkills : ['recognize', 'write'],
  expected_categories: [...defaults], expected_version: props.entry.version ?? null, expected_text: props.entry.char || props.entry.word });
const saving = ref(false), error = ref('');
const { capture } = useAsyncScope(() => [props.entry.id, props.entry.child_id, props.action], () => emit('close'));
const draft = useFormDraft({ kind: `word-entry-${props.entry.language}-${props.action}`, child_id: props.entry.child_id, record_id: props.entry.id }, {
  read: () => ({ form: { ...form, categories: [...form.categories], skills: [...form.skills], expected_categories: [...form.expected_categories] } }),
  hasContent: data => props.action === 'relearn' || JSON.stringify(data.form.categories) !== JSON.stringify(defaults),
  apply: data => {
    const next = data.form;
    if (!next || !Array.isArray(next.categories) || !Array.isArray(next.expected_categories) ||
      [...next.categories, ...next.expected_categories].some(key => !categories.some(category => category.key === key)) ||
      !Array.isArray(next.skills) || next.skills.some(key => !skills.some(skill => skill.key === key)) ||
      typeof next.expected_text !== 'string' || (props.entry.language === 'en' && !Number.isSafeInteger(next.expected_version))) throw new Error('学习要求草稿无效，请重新选择');
    Object.assign(form, {
      categories: role === 'parent'
        ? [...next.categories]
        : categories.map(c => c.key).filter(key => next.categories.includes(key) || props.entry.categories.includes(key)),
      skills: [...next.skills]
    });
  }, invalidated: () => emit('close')
});
async function save() {
  if (saving.value) return;
  const current = capture(); saving.value = true; emit('busy', true); error.value = '';
  try {
    const attempt = draft.prepare({ ...form, action: props.action, ...(props.action === 'categories' ? { skills: [] } : {}) });
    const result = await api.saveWordEntryLearning(props.entry.child_id, props.entry.language, props.entry.id,
      { ...attempt.body, request_id: attempt.request_id }, generation);
    if (!current()) return;
    draft.complete(); emit('saved', result);
  } catch (err) {
    if (current()) { draft.failed(err); error.value = err?.message || String(err); }
  } finally { if (current()) { saving.value = false; emit('busy', false); } }
}
onBeforeUnmount(() => emit('busy', false));
</script>
