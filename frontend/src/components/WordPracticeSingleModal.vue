<template>
  <UiDialog title="单项加练" wide :busy="saving" @close="emit('close')">
    <div class="space-y-3 [overflow-wrap:anywhere]">
      <FormDraftNotice v-if="!saving" :draft="draft" :busy="saving" @retry="answer()" />
      <p v-if="error" role="alert" class="text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
      <p v-if="saving" role="status" class="text-sm text-brand-700 dark:text-brand-300">正在保存本次结果…</p>
      <p v-if="loading" role="status">正在读取题目…</p>
      <button v-else-if="!question && !saved && !draft.pending && !draft.available && !saving" class="ui-button-secondary" @click="load">重新读取题目</button>
      <template v-if="!draft.available && (saved || question)">
        <p class="text-sm font-bold">{{ row.language === 'zh' ? '语文' : '英语' }} · {{ row.skill === 'recognize' ? '认读' : row.language === 'zh' ? '书写' : '默写' }}</p>
        <template v-if="!saved && !draft.pending && !retrying">
          <p class="text-sm text-slate-600 dark:text-slate-300">{{ question.status === 'in_progress'
            ? '本题属于进行中的加练，确认后计入原组，整组完成时按原规则结算。'
            : '只练这一项。确认后记录本次结果并更新复习，不抵扣必做，不发整组积分。' }}</p>
          <div v-if="row.language === 'en' && row.skill === 'write' && question.status !== 'in_progress'" class="grid sm:grid-cols-2 gap-2">
            <label>练习方式<select v-model="mode" :disabled="saving || draft.pending" class="ui-input mt-1 w-full" @change="typed = ''">
              <option value="self">孩子自测</option><option value="parent_dictation">家长听写</option>
            </select></label>
            <label>发音<select v-model="accent" :disabled="saving || draft.pending" class="ui-input mt-1 w-full">
              <option value="uk">英音</option><option value="us">美音</option>
            </select></label>
          </div>
        </template>
        <WordTestQuestion v-if="saved || !draft.pending || (saving && !retrying)" :key="saved?.id || question.revision"
          :language="row.language" :skill="row.skill" :total="1" :item="saved ? { ...saved.item, position:0 } : question.item"
          :mode="saved?.test.mode || mode" :audio-accent="saved?.test.audio_accent || accent"
          :busy="saving" :revealed="revealed || Boolean(saved)" :typed="saved?.item.typed_answer ?? typed"
          @update:typed="typed = $event" @reveal="revealed = true" @answer="answer" />
      </template>
    </div>
    <template v-if="saved" #footer>
      <p role="status" class="w-full text-sm text-brand-700 dark:text-brand-300">本次结果已记录。{{ saved.test.practice.points ? `本组完成，获得 ${saved.test.practice.points} 分。` : '' }}</p>
      <button class="ui-button-secondary" @click="load">再练一次</button>
      <button class="ui-button-primary" @click="emit('close')">返回加练清单</button>
    </template>
  </UiDialog>
</template>
<script setup>
import { ref, onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import WordTestQuestion from './WordTestQuestion.vue';
import { useAsyncScope } from '../composables/useAsyncScope';
import { useFormDraft } from '../composables/useFormDraft';
import { getDataGeneration } from '../utils/session';
import api from '../api/client';

const props = defineProps({ childId:String, row:Object, generation:String });
const emit = defineEmits(['close','busy','refresh']);
const question = ref(null), saved = ref(null), loading = ref(false), saving = ref(false), retrying = ref(false), error = ref('');
const mode = ref('self'), accent = ref('uk'), revealed = ref(false), typed = ref('');
let controller;
const { capture } = useAsyncScope(() => [props.childId, props.row.id], () => emit('close'));
// Only submitted answers need recovery. A retry must use its original revision even
// if a lost success has already moved this row from pending to completed.
const draft = useFormDraft({ kind:'word-practice-single', child_id:props.childId, record_id:props.row.id }, {
  read:() => ({ queueId:props.row.id }), hasContent:() => true,
  apply:data => { if (data.queueId !== props.row.id) throw new Error('加练项已变化，请重新打开'); },
  invalidated:() => emit('close')
});
async function load() {
  if (saving.value) return;
  const current = capture();
  controller?.abort();
  const request = controller = new AbortController();
  saved.value = question.value = null;
  loading.value = true;
  error.value = typed.value = '';
  revealed.value = false;
  try {
    const result = await api.getSinglePractice(props.childId, props.row.id, request.signal);
    if (!current() || controller !== request) return;
    if (result.language !== props.row.language || result.skill !== props.row.skill || result.item.text !== props.row.text ||
        props.generation !== getDataGeneration()) throw new Error('题目已变化，请返回清单重新选择');
    mode.value = result.mode;
    accent.value = result.audio_accent;
    question.value = result;
  } catch (err) {
    if (current() && controller === request) error.value = err.message || String(err);
  } finally {
    if (current() && controller === request) loading.value = false;
  }
}
async function answer(value) {
  if (saving.value || saved.value || draft.available || (!draft.pending && !question.value)) return;
  const current = capture();
  controller?.abort();
  controller = null;
  loading.value = false;
  retrying.value = draft.pending;
  saving.value = true;
  emit('busy', true);
  error.value = '';
  try {
    const attempt = draft.prepare({ expected_revision:question.value?.revision, mode:mode.value, audio_accent:accent.value,
      ...(mode.value === 'parent_dictation' ? { grade:value } : value === null ? { typed_answer:typed.value } : { result:value }) });
    const response = await api.answerSinglePractice(props.childId, props.row.id, { ...attempt.body, request_id:attempt.request_id }, props.generation);
    if (!current()) return;
    draft.complete();
    saved.value = response;
    emit('refresh');
  } catch (err) {
    if (!current()) return;
    draft.failed(err);
    error.value = err.message || String(err);
    if (!draft.pending && err.status) {
      draft.complete();
      question.value = null;
      emit('refresh');
    }
  } finally {
    if (current()) { saving.value = false; retrying.value = false; emit('busy', false); }
  }
}
load();
onBeforeUnmount(() => { controller?.abort(); emit('busy', false); });
</script>
