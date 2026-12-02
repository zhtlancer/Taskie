<template>
  <UiDialog title="标记问题，加入后续学习" :busy="saving" @close="$emit('close')">
    <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
    <p v-if="error" role="alert" class="mb-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
    <form @submit.prevent="save">
      <fieldset :disabled="saving || draft.available || draft.pending" class="space-y-4 min-w-0">
        <div v-if="chars.length > 1" role="group" aria-label="选择要标记的字词" class="flex flex-wrap gap-2">
          <button type="button" :class="form.index === -1 ? 'ui-button-primary' : 'ui-button-secondary'" :aria-pressed="form.index === -1" @click="form.index = -1">整个词：{{ item.text }}</button>
          <button v-for="(char, index) in chars" :key="index" type="button" :class="form.index === index ? 'ui-button-primary' : 'ui-button-secondary'" :aria-pressed="form.index === index" @click="form.index = index">只标「{{ char }}」<span v-if="chars.indexOf(char) !== chars.lastIndexOf(char)">（第 {{ index + 1 }} 字）</span></button>
        </div>
        <p v-else class="text-center text-3xl font-black">{{ item.text }}</p>
        <div class="space-y-2">
          <p class="text-sm font-bold">{{ target }}有什么问题？（可多选）</p>
          <label v-for="reason in reasons" :key="reason.key" class="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 px-3 text-sm">
            <input v-model="form.reasons" type="checkbox" :value="reason.key" class="h-5 w-5" />{{ reason.label }}
          </label>
        </div>
        <p class="text-xs text-slate-500 dark:text-slate-400">标记会保留在字词本，并改为学习中。不会写、笔画不对安排书写；不会认读、拼音不对安排认读。拼音不对指本次答错，不修改标准拼音。已有复习会提前到明天或更早的原定日期，未学过的按新学安排。</p>
        <p class="text-xs text-slate-500 dark:text-slate-400">沿用家长设置的学习日、数量和范围；当天已有清单、本次答案、积分和用时不变。单字尚未收录时，会用本题读音收录到原词所在的有效词本。</p>
        <button type="submit" :disabled="!form.reasons.length" class="ui-button-primary w-full">{{ saving ? '正在保存…' : '加入后续学习' }}</button>
      </fieldset>
    </form>
  </UiDialog>
</template>
<script setup>
import { computed, reactive, ref, onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { getDataGeneration } from '../utils/session';
import api from '../api/client';
const props = defineProps({ testId: String, childId: String, item: { type: Object, required: true } });
const emit = defineEmits(['close', 'saved', 'busy']);
const chars = computed(() => Array.from(props.item.text));
const reasons = [
  { key: 'needs_write', label: '不会写' }, { key: 'fix_strokes', label: '笔画不对' },
  { key: 'fix_pinyin', label: '拼音不对' }, { key: 'needs_recognize', label: '不会认读' }
];
const form = reactive({ index: -1, reasons: [] });
const target = computed(() => form.index < 0 ? props.item.text : chars.value[form.index]);
const saving = ref(false), error = ref('');
const generation = getDataGeneration();
const { capture } = useAsyncScope(() => [props.testId, props.item.id, props.childId], () => emit('close'));
const draft = useFormDraft({ kind: 'word-test-learning', child_id: props.childId, record_id: `${props.testId}:${props.item.id}` }, {
  read: () => ({ form: { index: form.index, reasons: [...form.reasons] } }),
  hasContent: data => Boolean(data.form.reasons.length),
  apply: data => {
    const next = data.form;
    if (!Number.isSafeInteger(next?.index) || next.index < -1 || next.index >= chars.value.length ||
      !Array.isArray(next.reasons) || next.reasons.some(key => !reasons.some(reason => reason.key === key))) throw new Error('问题标记草稿无效，请重新选择');
    form.index = next.index; form.reasons = [...next.reasons];
  }, invalidated: () => emit('close')
});
async function save() {
  if (saving.value) return;
  const current = capture();
  saving.value = true; emit('busy', true); error.value = '';
  try {
    const attempt = draft.prepare({ character_index: form.index < 0 ? null : form.index, reasons: [...form.reasons] });
    const result = await api.markWordTestLearning(props.testId, props.item.id, { ...attempt.body, request_id: attempt.request_id }, generation);
    if (!current()) return;
    draft.complete(); emit('saved', result);
  } catch (err) {
    if (current()) { draft.failed(err); error.value = err?.message || String(err); }
  } finally { if (current()) { saving.value = false; emit('busy', false); } }
}
onBeforeUnmount(() => emit('busy', false));
</script>
