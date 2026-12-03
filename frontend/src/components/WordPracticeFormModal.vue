<template>
  <UiDialog :title="entry ? '加入今日加练' : '开始今日加练'" :busy="saving" @close="$emit('close')">
    <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
    <p v-if="error" role="alert" class="mb-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
    <form @submit.prevent="save">
      <fieldset :disabled="saving || draft.available || draft.pending" class="space-y-4 min-w-0">
        <template v-if="entry">
          <p class="text-xl font-black break-words">{{ entry.char || entry.word }}</p>
          <p class="text-sm">选择要收集的练习技能，可以继续查询其它字词，最后集中练习。</p>
          <label v-for="skill in skills" :key="skill.key" class="flex min-h-11 items-center gap-3 rounded-xl border border-slate-200 dark:border-slate-700 px-3 text-sm">
            <input v-model="form.skills" type="checkbox" :value="skill.key" class="h-5 w-5" />{{ skill.label }}
          </label>
          <p class="text-xs text-slate-500 dark:text-slate-400">重复加入会合并技能。只收集，不改变词条要求和复习进度；今天已练完的技能不会重复加入。</p>
        </template>
        <template v-else>
          <p class="text-sm">集中练习已收集的{{ language === 'en' ? '英语单词' : '语文字词' }} · {{ skillName }}，每组最多 200 项。未完成可在之后继续。</p>
          <template v-if="language === 'en' && skill === 'write'">
            <label class="block text-sm font-bold">练习方式
              <select v-model="form.mode" aria-label="练习方式" class="mt-2 w-full min-h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3">
                <option value="self">孩子自测</option><option value="parent_dictation">家长听写</option>
              </select>
            </label>
            <label class="block text-sm font-bold">发音
              <select v-model="form.audio_accent" aria-label="发音" class="mt-2 w-full min-h-11 rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 px-3">
                <option value="uk">英音</option><option value="us">美音</option>
              </select>
            </label>
          </template>
          <p class="text-xs text-slate-500 dark:text-slate-400">答题后记录实际学习日期和复习安排；提前答对不跳级。同一天的额外答对不重复推进复习阶段。</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">加练不抵扣今日必做。完成整组时，基础目标已完成才按当天加练奖励和剩余额度结算；未开启计划、没有当天清单或额度已用完时为 0 分。</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">奖励只针对当天固定范围内、尚未练过且未安排在其它清单的内容。重复练习、范围外内容和错题复测仍可学习，但不重复发奖。</p>
        </template>
        <button type="submit" :disabled="entry && !form.skills.length" class="ui-button-primary w-full">{{ saving ? '正在保存…' : entry ? '确认加入今日加练' : '开始集中练习' }}</button>
      </fieldset>
    </form>
  </UiDialog>
</template>
<script setup>
import { reactive, ref, onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import api from '../api/client';
import { useAsyncScope } from '../composables/useAsyncScope';
import { useFormDraft } from '../composables/useFormDraft';
import { getDataGeneration } from '../utils/session';
const props = defineProps({ childId: String, language: String, entry: Object, skill: String });
const emit = defineEmits(['close', 'saved', 'busy']);
const skills = [{ key:'recognize', label:'认读' }, { key:'write', label:props.language === 'en' ? '默写' : '书写' }];
const skillName = skills.find(item => item.key === props.skill)?.label;
const defaults = props.entry?.categories || [];
const selected = skills.filter(item => defaults.some(key => (item.key === 'write' ? ['needs_write','fix_strokes','write'] : ['needs_recognize','fix_pinyin','recognize']).includes(key))).map(item => item.key);
const form = reactive({ skills: selected.length ? selected : ['recognize','write'], mode:'self', audio_accent:'uk' });
const saving = ref(false), error = ref(''), generation = getDataGeneration();
const { capture } = useAsyncScope(() => [props.childId, props.language, props.entry?.id, props.skill], () => emit('close'));
const draft = useFormDraft({ kind:`word-practice-${props.entry ? 'collect' : 'start'}-${props.language}`, child_id:props.childId, record_id:props.entry?.id || props.skill }, {
  read: () => ({ form:{ ...form, skills:[...form.skills] } }), hasContent: () => true,
  apply: data => {
    const value = data.form;
    if (!value || !Array.isArray(value.skills) || value.skills.some(key => !['recognize','write'].includes(key)) || !['self','parent_dictation'].includes(value.mode) || !['uk','us'].includes(value.audio_accent)) throw new Error('加练草稿无效，请重新选择');
    Object.assign(form, value);
  }, invalidated: () => emit('close')
});
async function save() {
  if (saving.value) return;
  const current = capture(); saving.value = true; emit('busy', true); error.value = '';
  try {
    const attempt = draft.prepare(props.entry ? { skills:[...form.skills], expected_text:props.entry.char || props.entry.word } : { skill:props.skill, mode:form.mode, audio_accent:form.audio_accent });
    const body = { ...attempt.body, request_id:attempt.request_id };
    const result = props.entry ? await api.addWordPractice(props.childId, props.language, props.entry.id, body, generation)
      : await api.startWordPractice(props.childId, props.language, body, { silentError:true, preserveError:true, preserveNetworkError:true });
    if (!current()) return;
    draft.complete();
    window.dispatchEvent(new CustomEvent('taskie:word-practice-changed', { detail:{ childId:props.childId, language:props.language } }));
    emit('saved', result);
  } catch (err) { if (current()) { draft.failed(err); error.value = err?.message || String(err); } }
  finally { if (current()) { saving.value = false; emit('busy', false); } }
}
onBeforeUnmount(() => emit('busy', false));
</script>
