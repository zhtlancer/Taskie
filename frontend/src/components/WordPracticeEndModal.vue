<template>
  <UiDialog title="提前结束本组加练" :busy="saving" @close="$emit('close')">
    <p v-if="loading" role="status" class="text-sm">正在读取本组最新状态…</p>
    <p v-if="error" role="alert" class="my-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
    <button v-if="!preview && !loading" type="button" class="ui-button-secondary" @click="load">重新读取本组</button>
    <template v-if="preview">
      <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
      <p class="text-sm">已确认 {{ preview.answered_count }} / {{ preview.total_count }} 项，剩余 {{ preview.items.length }} 项未答。已答内容和复习记录会保留，提前结束不发本组完成奖励。</p>
      <fieldset :disabled="saving || draft.available || draft.pending || preview.status !== 'in_progress'" class="mt-4 space-y-3 min-w-0">
        <legend class="text-sm font-bold mb-2">未答项目如何处理</legend>
        <label class="flex min-h-11 items-center gap-3 text-sm"><input v-model="form.remaining_action" type="radio" value="return" class="h-5 w-5" />放回待练清单，之后另开一组</label>
        <label class="flex min-h-11 items-center gap-3 text-sm"><input v-model="form.remaining_action" type="radio" value="discard" class="h-5 w-5" />不再安排这些未答项目</label>
        <p class="text-xs text-slate-500 dark:text-slate-400">原词条、要求点和复习进度保持不变；以后仍可主动重新收集。重复内容合并到已有待练项，错题复测的返回项目继续遵循不重复发奖规则。</p>
        <ul class="max-h-64 overflow-y-auto text-sm space-y-2">
          <li v-for="item in preview.items" :key="item.id" class="break-words">
            <strong>{{ item.text }}</strong> · {{ form.remaining_action === 'discard' ? '不再安排' : item.can_return ? '放回待练' : `无法放回：${item.reason}` }}
          </li>
        </ul>
        <p v-if="form.remaining_action === 'return' && preview.items.some(item => !item.can_return)" class="text-xs text-amber-700 dark:text-amber-300">无法放回的项目会保留在本组记录中，并列出原因。</p>
        <button type="button" class="ui-button-primary w-full" @click="save">{{ saving ? '正在结束…' : '确认提前结束本组' }}</button>
      </fieldset>
      <p v-if="preview.status !== 'in_progress'" class="mt-3 text-sm">本组已结束或完成，请关闭窗口重新读取清单。</p>
    </template>
  </UiDialog>
</template>
<script setup>
import { ref, reactive, onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { getDataGeneration } from '../utils/session';
import api from '../api/client';
const props=defineProps({testId:{type:String,required:true},childId:{type:String,required:true},language:String,generation:String});
const emit=defineEmits(['close','saved','busy']);
const preview=ref(null),loading=ref(false),saving=ref(false),error=ref(''),form=reactive({remaining_action:'return'});
const generation=props.generation || getDataGeneration();
let controller;
const {capture}=useAsyncScope(()=>[props.testId,props.childId,props.language],()=>emit('close'));
const draft=useFormDraft({kind:'word-practice-end',child_id:props.childId,record_id:props.testId},{
  read:()=>({form:{...form}}),hasContent:()=>true,
  apply:data=>{if(!['return','discard'].includes(data.form?.remaining_action))throw new Error('结束加练草稿无效，请重新选择');form.remaining_action=data.form.remaining_action;},
  invalidated:()=>emit('close')
});
async function load(){
  const current=capture();controller?.abort();controller=new AbortController();loading.value=true;error.value='';
  try{
    const result=await api.getWordPracticeEndPreview(props.testId,controller.signal,{silentError:true,preserveError:true});
    if(!current())return;
    if(result.child_id!==props.childId || result.language!==props.language || generation!==getDataGeneration())throw new Error('本组或数据已变化，请关闭后重新打开');
    preview.value=result;
  }catch(err){if(current() && err.code!=='ERR_CANCELED')error.value=err?.message||String(err);}
  finally{if(current())loading.value=false;}
}
async function save(){
  if(saving.value || loading.value || !preview.value)return;
  const current=capture();saving.value=true;emit('busy',true);error.value='';
  try{
    const attempt=draft.prepare({remaining_action:form.remaining_action,expected_answered_count:preview.value.answered_count,expected_revision:preview.value.revision});
    const result=await api.endWordPractice(props.testId,{...attempt.body,request_id:attempt.request_id},generation);
    if(!current())return;
    draft.complete();emit('saved',result);
    window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId:props.childId,language:props.language}}));
  }catch(err){if(current()){draft.failed(err);error.value=err?.message||String(err);}}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
load();
onBeforeUnmount(()=>{controller?.abort();emit('busy',false);});
</script>
