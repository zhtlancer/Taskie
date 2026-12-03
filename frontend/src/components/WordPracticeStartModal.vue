<template>
  <UiDialog title="开始今日加练" :busy="saving || removing" @close="$emit('close')">
    <FormDraftNotice :draft="draft" :busy="saving || removing" @retry="save" />
    <p v-if="error" role="alert" class="my-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
    <p v-if="notice" role="status" class="my-3 text-sm text-emerald-700 dark:text-emerald-300">{{ notice }}</p>
    <form @submit.prevent="save">
      <fieldset :disabled="saving || removing || draft.available || draft.pending" class="space-y-4 min-w-0">
        <p class="text-sm">集中练习{{ language === 'en' ? '英语单词' : '语文字词' }} · {{ skillName }}。每组最多 200 项、关联最多 200 本词本，其余有效项暂留待练。</p>
        <template v-if="language === 'en' && skill === 'write'">
          <label class="block text-sm font-bold">练习方式<select v-model="form.mode" aria-label="练习方式" class="ui-input mt-2 w-full"><option value="self">孩子自测</option><option value="parent_dictation">家长听写</option></select></label>
          <label class="block text-sm font-bold">发音<select v-model="form.audio_accent" aria-label="发音" class="ui-input mt-2 w-full"><option value="uk">英音</option><option value="us">美音</option></select></label>
        </template>
        <div class="space-y-3" data-practice-preflight>
          <p v-if="loading" role="status" class="text-sm">正在检查待练内容…</p>
          <p v-if="readError" role="alert" class="text-sm text-rose-600 dark:text-rose-300">{{ readError }} 请重新检查后开始。</p>
          <button type="button" :disabled="loading" class="ui-button-secondary" @click="load">重新检查待练内容</button>
          <template v-if="preview && !loading && !readError">
            <p v-if="preview.active_id" class="text-sm">本技能已有进行中的加练，将继续已有练习，不创建新组。</p>
            <template v-else>
              <p class="text-sm">待练 {{ preview.pending_count }} 项 · 本组可练 {{ preview.ready_count }} 项 · 内容异常 {{ preview.invalid_count }} 项 · 容量限制暂留 {{ preview.later_count }} 项</p>
              <p v-if="!preview.ready_count" class="text-sm text-amber-700 dark:text-amber-300">没有可开始的有效项目。请先补充内容或移除异常待练项。</p>
              <label v-if="preview.invalid_count && preview.ready_count" class="flex min-h-11 items-center gap-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 p-3 text-sm">
                <input v-model="form.allow_partial" type="checkbox" class="h-5 w-5 shrink-0" />先练有效项，异常项留在待练清单
              </label>
              <ul class="max-h-72 overflow-y-auto space-y-3" aria-label="待练异常与暂留项目">
                <li v-for="item in preview.items.filter(row => row.status !== 'ready')" :key="item.id" class="rounded-xl border border-slate-200 dark:border-slate-700 p-3 text-sm space-y-2" :data-preflight-item="item.id">
                  <p class="break-words"><strong>{{ item.text }}</strong> · {{ item.status === 'invalid' ? '内容异常' : '暂留待练' }}</p>
                  <p class="break-words text-xs text-slate-600 dark:text-slate-300">{{ item.reason }}</p>
                  <div class="flex flex-wrap gap-2">
                    <button type="button" class="ui-button-secondary" :aria-label="`查看并补充${item.text}`" @click="$emit('entry', item.entry_id)">查看并补充</button>
                    <button type="button" class="ui-button-secondary" :aria-label="`移除${item.text}的待练项`" @click="removal = [{ ...item, skill }]">移除待练项</button>
                  </div>
                </li>
              </ul>
              <details v-if="preview.ready_count"><summary class="min-h-11 py-3 text-sm cursor-pointer">查看本组有效项目（{{ preview.ready_count }}）</summary><ul class="text-sm max-h-48 overflow-y-auto space-y-2"><li v-for="item in preview.items.filter(row => row.status === 'ready')" :key="item.id" class="break-words">{{ item.text }}</li></ul></details>
            </template>
          </template>
        </div>
        <p class="text-xs text-slate-500 dark:text-slate-400">检查和开始都不删除异常项，也不改变字词要求、复习进度或今日必做；题目在开始时保存快照。提交前清单或内容变化时需重新检查。</p>
        <p class="text-xs text-slate-500 dark:text-slate-400">实际答题才更新复习；完成整组后按当天基础目标、加练奖励和剩余额度结算。未开启计划、没有当天清单或额度用完时为 0 分；重复练习及错题复测不重复发奖。</p>
        <button type="submit" :disabled="!canStart" class="ui-button-primary w-full">{{ saving ? '正在保存…' : preview?.active_id ? '继续已有练习' : '开始集中练习' }}</button>
      </fieldset>
    </form>
    <WordPracticeRemoveModal v-if="removal" :child-id="childId" :language="language" :generation="generation" :items="removal" @close="removal = null" @busy="removing = $event" @saved="removed" />
  </UiDialog>
</template>
<script setup>
import { computed,reactive,ref,watch,onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import WordPracticeRemoveModal from './WordPracticeRemoveModal.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { getDataGeneration } from '../utils/session';
import api from '../api/client';
const props=defineProps({childId:String,language:String,skill:String,generation:String});
const emit=defineEmits(['close','saved','entry','busy']);
const skillName=props.skill==='recognize' ? '认读' : props.language==='en' ? '默写' : '书写';
const generation=props.generation || getDataGeneration();
const form=reactive({mode:'self',audio_accent:'uk',allow_partial:false}),preview=ref(null),loading=ref(false),saving=ref(false),removing=ref(false),removal=ref(null),readError=ref(''),error=ref(''),notice=ref('');
let controller,serial=0;
const {capture}=useAsyncScope(()=>[props.childId,props.language,props.skill],()=>emit('close'));
const draft=useFormDraft({kind:`word-practice-start-${props.language}`,child_id:props.childId,record_id:props.skill},{
  read:()=>({form:{...form}}),hasContent:()=>true,
  apply:data=>{
    if(!['self','parent_dictation'].includes(data.form?.mode) || !['uk','us'].includes(data.form?.audio_accent) ||
      (data.form.mode==='parent_dictation' && (props.language!=='en' || props.skill!=='write')) ||
      (data.form.allow_partial!==undefined && typeof data.form.allow_partial!=='boolean'))throw new Error('加练草稿无效，请重新选择');
    Object.assign(form,{mode:data.form.mode,audio_accent:data.form.audio_accent,allow_partial:data.form.allow_partial || false});
  },invalidated:()=>emit('close')
});
const canStart=computed(()=>!loading.value && !readError.value && preview.value &&
  (preview.value.active_id || (preview.value.ready_count>0 && (!preview.value.invalid_count || form.allow_partial))));
async function load(){
  const current=capture(),request=++serial;controller?.abort();controller=new AbortController();
  loading.value=true;readError.value='';preview.value=null;
  // A newly checked queue always needs fresh consent to skip invalid entries.
  if(!draft.pending && !draft.available)form.allow_partial=false;
  try{
    const result=await api.getWordPracticeStartPreview(props.childId,props.language,{skill:props.skill,mode:form.mode,audio_accent:form.audio_accent},controller.signal,{silentError:true,preserveError:true});
    if(!current() || request!==serial)return;
    if(generation!==getDataGeneration())throw new Error('数据已变化，请关闭后重新打开');
    preview.value=result;
  }catch(err){if(current() && request===serial && err?.code!=='ERR_CANCELED')readError.value=err?.message || String(err);}
  finally{if(current() && request===serial)loading.value=false;}
}
async function save(){
  if(saving.value || removing.value || draft.available || (!draft.pending && !canStart.value))return;
  const current=capture();saving.value=true;error.value='';notice.value='';
  try{
    const attempt=draft.prepare({skill:props.skill,mode:form.mode,audio_accent:form.audio_accent,allow_partial:form.allow_partial,expected_revision:preview.value?.revision});
    const result=await api.startWordPractice(props.childId,props.language,{...attempt.body,request_id:attempt.request_id},generation);
    if(!current())return;
    draft.complete();emit('saved',result);
    window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId:props.childId,language:props.language}}));
  }catch(err){if(current()){draft.failed(err);error.value=err?.message || String(err);if(err.status===409 && !draft.pending)preview.value=null;}}
  finally{if(current())saving.value=false;}
}
async function removed(){removal.value=null;notice.value='待练项已移除，词条及学习记录保留。';await load();window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId:props.childId,language:props.language}}));}
watch(()=>[form.mode,form.audio_accent],load);
watch(()=>draft.restored,value=>{if(value && !draft.pending)load();});
watch(()=>saving.value || removing.value,value=>emit('busy',value),{flush:'sync'});
load();
onBeforeUnmount(()=>{serial++;controller?.abort();emit('busy',false);});
</script>
