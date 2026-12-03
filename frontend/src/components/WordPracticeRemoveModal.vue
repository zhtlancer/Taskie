<template>
  <UiDialog title="移除所选待练项" :busy="saving" @close="$emit('close')">
    <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
    <p v-if="error" role="alert" class="mb-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
    <p class="text-sm">确认移除 {{ items.length }} 项待练技能？只移除尚未开始的项目，不删除词条、历史结果或复习进度。</p>
    <ul class="my-3 max-h-48 overflow-y-auto text-sm space-y-2">
      <li v-for="item in items" :key="item.id">{{ item.text }} · {{ item.skill === 'recognize' ? '认读' : language === 'en' ? '默写' : '书写' }}</li>
    </ul>
    <p class="text-xs text-slate-500 dark:text-slate-400">若其他设备已经开始其中一项，本次整批都不会移除，请关闭窗口重新读取清单。网络中断时可按原选择安全重试。</p>
    <button type="button" :disabled="saving || draft.available || draft.pending" class="ui-button-primary mt-4 w-full" @click="save">{{ saving ? '正在移除…' : '确认移除所选待练项' }}</button>
  </UiDialog>
</template>
<script setup>
import { ref,onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { practiceRemovalKey } from '../utils/wordPracticeList';
import api from '../api/client';
const props=defineProps({childId:String,language:String,generation:String,items:{type:Array,required:true}});
const emit=defineEmits(['close','saved','busy']);
const saving=ref(false),error=ref(''),ids=props.items.map(item=>item.id).sort();
const {capture}=useAsyncScope(()=>[props.childId,props.language],()=>emit('close'));
const draft=useFormDraft({kind:`word-practice-remove-${props.language}`,child_id:props.childId,record_id:practiceRemovalKey(ids)}, {
  read:()=>({form:{ids}}),hasContent:()=>true,
  apply:data=>{if(JSON.stringify(data.form?.ids)!==JSON.stringify(ids))throw new Error('移除草稿与所选项目不一致，请重新选择');},invalidated:()=>emit('close')
});
async function save(){
  if(saving.value)return;
  const current=capture();saving.value=true;emit('busy',true);error.value='';
  try{
    const attempt=draft.prepare({ids});
    const result=await api.removeWordPracticeItems(props.childId,props.language,attempt.body,props.generation);
    if(!current())return;
    draft.complete();emit('saved',result);
  }catch(err){if(current()){draft.failed(err);error.value=err?.message||String(err);}}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
onBeforeUnmount(()=>emit('busy',false));
</script>
