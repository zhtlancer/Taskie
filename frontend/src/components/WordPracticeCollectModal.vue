<template>
  <UiDialog title="批量加入今日加练" :busy="saving" @close="$emit('close')">
    <template v-if="result">
      <div role="status" class="space-y-3 text-sm" data-practice-collected>
        <p v-if="result.replayed">此前这次收集已保存，请在今日加练清单核对；不会重新加入后来手动移除的内容。</p>
        <template v-else>
          <p>新增 {{ result.results.filter(row => row.added).length }} 项技能；其余与已有清单合并。</p>
          <ul class="space-y-2">
            <li v-for="row in result.results" :key="row.id" class="rounded-xl bg-slate-50 dark:bg-slate-800 p-3 break-words">
              {{ row.text }} · {{ skillName(row.skill) }} · {{ row.added ? '已加入待练' : statusName(row.status) }}
            </li>
          </ul>
        </template>
      </div>
      <div class="mt-4 flex flex-wrap gap-2">
        <button type="button" class="ui-button-secondary" @click="$emit('close')">返回结果，继续收集</button>
        <button type="button" class="ui-button-primary" @click="$emit('practice')">去今日加练</button>
      </div>
    </template>
    <template v-else>
      <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
      <p v-if="error" role="alert" class="mb-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
      <form @submit.prevent="save">
        <fieldset :disabled="saving || draft.available || draft.pending" class="space-y-4 min-w-0">
          <p class="text-sm">{{ source === 'study' ? '默认选择提示后完成、还不熟的字词，也可勾选其他已记录结果。' : '默认选择答错、需提示或不会的字词，也可勾选其他题目。' }}重复内容会合并，已在练或今日已确认的技能不会重新加入。</p>
          <div class="flex flex-wrap gap-2">
            <button type="button" class="ui-button-secondary" @click="rows.forEach(row => row.selected = true)">全选</button>
            <button type="button" class="ui-button-secondary" @click="rows.forEach(row => row.selected = false)">全不选</button>
          </div>
          <div v-for="(row, position) in rows" :key="row.item_id" class="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2" :data-practice-choice="row.item_id">
            <label class="flex min-h-11 items-center gap-3 text-sm">
              <input v-model="row.selected" type="checkbox" :aria-label="`收集${record.items[position].text}`" class="h-5 w-5 shrink-0" />
              <span class="min-w-0 break-words"><strong>{{ record.items[position].text }}</strong> · {{ resultName(record.items[position]) }}</span>
            </label>
            <template v-if="row.selected">
              <div v-if="record.language === 'zh' && Array.from(record.items[position].text).length > 1" role="group" :aria-label="`选择${record.items[position].text}的加练范围`" class="flex flex-wrap gap-2">
                <button type="button" :aria-pressed="row.indexes.includes(-1)" :class="row.indexes.includes(-1) ? 'ui-button-primary' : 'ui-button-secondary'" @click="row.indexes = [-1]">整个词</button>
                <button v-for="(char, index) in Array.from(record.items[position].text)" :key="index" type="button" :aria-pressed="row.indexes.includes(index)" :class="row.indexes.includes(index) ? 'ui-button-primary' : 'ui-button-secondary'" @click="toggleIndex(row, index)">只练「{{ char }}」（第 {{ index + 1 }} 字）</button>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label v-for="choice in record.language === 'zh' ? practiceReasons : englishSkills" :key="choice.key" class="flex min-h-11 items-center gap-3 rounded-xl bg-slate-50 dark:bg-slate-800 px-3 text-sm">
                  <input v-if="record.language === 'zh'" v-model="row.reasons" type="checkbox" :value="choice.key" class="h-5 w-5" />
                  <input v-else v-model="row.skills" type="checkbox" :value="choice.key" class="h-5 w-5" />{{ choice.label }}
                </label>
              </div>
            </template>
          </div>
          <p class="text-xs text-slate-500 dark:text-slate-400">不会写、笔画不对安排书写；不会认读、拼音不对安排认读。本次选择仅用于加练分组，不修改字词本的问题标记、标准拼音或复习进度。{{ source === 'study' ? '单字尚未收录时沿用清单读音，归入清单保存且原词仍有效的来源词本；未保存来源时收为散字。' : '单字尚未收录时，沿用本题读音和原词仍有效的词本收录。' }}</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">只收集，不改变已记录结果、今日必做、积分和用时。每次最多选择 200 项字词，认读和书写会分别合并。</p>
          <p v-if="!valid" class="text-sm text-amber-700 dark:text-amber-300">请选择 1 至 200 项，并为每个选中的字词选择至少一个问题点或技能。</p>
          <button type="submit" :disabled="!valid" class="ui-button-primary w-full">{{ saving ? '正在收集…' : `确认收集（${selections.length} 项）` }}</button>
        </fieldset>
      </form>
    </template>
  </UiDialog>
</template>
<script setup>
import { computed, ref, onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { notifyWordBooks } from '../composables/useWordBooks';
import { getDataGeneration } from '../utils/session';
import { dictationGradeName } from '../utils/wordTestDictation';
import { practiceReasons, practiceRows, practiceSelections, validPracticeDraftRows, validPracticeRows } from '../utils/wordPracticeCollection';
import api from '../api/client';
const props = defineProps({ record:{ type:Object, required:true }, source:{ type:String, default:'test' }, draftKey:{ type:String, default:'' } });
const emit = defineEmits(['close','practice','busy']);
const rows = ref(practiceRows(props.record)), saving = ref(false), error = ref(''), result = ref(null);
const generation = getDataGeneration(), englishSkills = [{ key:'recognize', label:'认读' },{ key:'write', label:'默写' }];
const selections = computed(() => practiceSelections(rows.value, props.record.language));
const valid = computed(() => validPracticeRows(rows.value, props.record) && selections.value.length > 0 && selections.value.length <= 200);
const skillName = skill => skill === 'recognize' ? '认读' : props.record.language === 'en' ? '默写' : '书写';
const statusName = status => ({ pending:'已在待练清单', in_progress:'已在练习中', completed:'今日已确认，不重复加入' })[status];
const resultName = item => props.source === 'study' ? ({ good:'独立完成', hinted:'提示后完成', again:'还不熟' })[item.result] : item.grade ? dictationGradeName(item.grade) : item.result === 'wrong' ? '需复习' : '正确';
function toggleIndex(row, index) {
  const next = row.indexes.filter(value => value !== -1 && value !== index);
  if (!row.indexes.includes(index)) next.push(index);
  row.indexes = next.length ? next.sort((a,b) => a-b) : [-1];
}
const { capture } = useAsyncScope(() => [props.record.id, props.record.child_id, props.record.language, props.source, props.draftKey], () => emit('close'));
const draft = useFormDraft({ kind:props.source === 'study' ? 'word-study-practice' : 'word-test-practice', child_id:props.record.child_id, record_id:props.record.id + (props.draftKey ? `:${props.draftKey}` : '') }, {
  read: () => ({ form:{ rows:rows.value } }), hasContent: () => rows.value.some(row => row.selected),
  apply: data => {
    if (!validPracticeDraftRows(data.form?.rows, props.record)) throw new Error('收集草稿与当前学习记录不一致，请重新选择');
    rows.value = data.form.rows;
  }, invalidated: () => emit('close')
});
async function save() {
  if (saving.value || result.value || (!draft.pending && !valid.value)) return;
  const current = capture(); saving.value = true; emit('busy', true); error.value = '';
  try {
    const attempt = draft.prepare({ selections:selections.value });
    const collect = props.source === 'study' ? api.collectWordStudyPractice : api.collectWordTestPractice;
    const response = await collect(props.record.id, { ...attempt.body, request_id:attempt.request_id }, generation);
    if (!current()) return;
    draft.complete(); result.value = response;
    notifyWordBooks(props.record.child_id, props.record.language);
    window.dispatchEvent(new CustomEvent('taskie:word-practice-changed', { detail:{ childId:props.record.child_id, language:props.record.language } }));
  } catch (err) { if (current()) { draft.failed(err); error.value = err?.message || String(err); } }
  finally { if (current()) { saving.value = false; emit('busy', false); } }
}
onBeforeUnmount(() => emit('busy', false));
</script>
