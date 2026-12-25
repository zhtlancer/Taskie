<template>
  <UiDialog title="将本次收录加入今日加练" :busy="saving" @close="$emit('close')">
    <template v-if="result">
      <div role="status" class="space-y-3 text-sm" data-lookup-practice-result>
        <p v-if="result.replayed">此前这次收集已保存，请核对今日加练清单；不会重新加入后来移除的内容。</p>
        <template v-else>
          <p>已新增 {{ result.results.length }} 项技能；已有 {{ existingCount }} 项；未能加入 {{ invalidCount }} 项。</p>
          <ul class="space-y-2"><li v-for="(item,index) in result.items" :key="index" class="rounded-xl bg-slate-50 p-3 [overflow-wrap:anywhere] dark:bg-slate-800">{{ item.text }} · {{ skillName(item) }} · {{ item.status === 'ready' ? '已加入待练' : statusName(item.status) }}<span v-if="item.reason">：{{ item.reason }}</span></li></ul>
        </template>
      </div>
      <div class="mt-4 flex flex-wrap gap-2">
        <button type="button" class="ui-button-secondary" @click="$emit('close')">返回查询，继续收录</button>
        <button v-for="language in languages" :key="language" type="button" class="ui-button-primary" @click="$emit('practice',language)">去{{ language === 'zh' ? '语文' : '英语' }}今日加练</button>
      </div>
    </template>
    <template v-else>
      <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
      <p v-if="error" role="alert" class="my-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
      <fieldset :disabled="saving || draft.available || draft.pending" class="space-y-3 min-w-0">
        <p class="text-sm">选择本次收录中需要加练的字词和技能，中文按整个词条收集。重复技能会合并，今日已确认的技能不会重新加入。</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" class="ui-button-secondary" @click="rows.forEach(row => row.selected = true)">全选</button>
          <button type="button" class="ui-button-secondary" @click="rows.forEach(row => row.selected = false)">全不选</button>
        </div>
        <div v-for="(entry,index) in entries" :key="`${entry.language}:${entry.id}`" class="space-y-2 rounded-xl border border-slate-200 p-3 dark:border-slate-700" :data-lookup-practice-entry="entry.id">
          <label class="flex min-h-11 items-center gap-3 text-sm [overflow-wrap:anywhere]"><input v-model="rows[index].selected" type="checkbox" :aria-label="`收集${entry.text}`" class="h-5 w-5 shrink-0" /><strong class="min-w-0">{{ entry.text }}</strong><span class="shrink-0 text-xs text-slate-500 dark:text-slate-400">{{ entry.language === 'zh' ? '中文' : '英语' }}</span></label>
          <div v-if="rows[index].selected" class="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <label v-for="choice in entry.language === 'zh' ? practiceReasons : englishSkills" :key="choice.key" class="flex min-h-11 items-center gap-3 rounded-xl bg-slate-50 px-3 text-sm dark:bg-slate-800">
              <input v-if="entry.language === 'zh'" v-model="rows[index].reasons" type="checkbox" :value="choice.key" class="h-5 w-5 shrink-0" />
              <input v-else v-model="rows[index].skills" type="checkbox" :value="choice.key" class="h-5 w-5 shrink-0" />{{ choice.label }}
            </label>
          </div>
        </div>
        <p class="text-xs text-slate-500 dark:text-slate-400">不会写、笔画不对安排书写；拼音不对、不会认读安排认读。本次仅收集加练技能，不修改词条问题标记、复习进度、积分或用时。</p>
        <p v-if="!valid" class="text-sm text-amber-700 dark:text-amber-300">请至少选择一个词条，并为选中的词条选择问题点或技能。</p>
        <button type="button" :disabled="loading || !valid" class="ui-button-secondary w-full" @click="load">{{ loading ? '正在核对…' : '核对所选加练' }}</button>
        <div v-if="preview" class="space-y-3 text-sm" data-lookup-practice-preview>
          <p>可新增 {{ preview.add_count }} 项技能；已有 {{ preview.items.length - preview.add_count - preview.invalid_count }} 项；异常 {{ preview.invalid_count }} 项。</p>
          <ul class="space-y-2"><li v-for="(item,index) in preview.items" :key="index" class="rounded-xl bg-slate-50 p-3 [overflow-wrap:anywhere] dark:bg-slate-800">{{ item.text }} · {{ skillName(item) }} · {{ statusName(item.status) }}<span v-if="item.reason">：{{ item.reason }}</span><span v-if="item.current_text && item.current_text !== item.text">（当前词条：{{ item.current_text }}）</span></li></ul>
          <p v-if="!preview.capacity" role="alert" class="text-rose-600 dark:text-rose-300">待练清单容量不足，请先整理清单再核对。</p>
          <label v-if="preview.invalid_count" class="flex min-h-11 items-center gap-3 rounded-xl bg-amber-50 p-3 dark:bg-amber-950/30"><input v-model="skipInvalid" type="checkbox" class="h-5 w-5 shrink-0" />跳过上述异常词条，仅收集有效技能</label>
        </div>
        <button type="button" :disabled="loading || !canSave" class="ui-button-primary w-full" @click="save">{{ saving ? '正在收集…' : '确认加入今日加练' }}</button>
      </fieldset>
    </template>
  </UiDialog>
</template>
<script setup>
import { computed,ref,watch,onBeforeUnmount } from 'vue';
import { onBeforeRouteLeave,onBeforeRouteUpdate } from 'vue-router';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { getDataGeneration } from '../utils/session';
import { practiceRemovalKey } from '../utils/wordPracticeList';
import { practiceReasons } from '../utils/wordPracticeCollection';
import { lookupPracticeRows,lookupPracticeSelections,validLookupPracticeRows } from '../utils/lookupPractice';
import api from '../api/client';
const props=defineProps({ childId:{type:String,required:true}, entries:{type:Array,required:true}, generation:String });
const emit=defineEmits(['close','busy','practice']);
const entries=props.entries.map(entry=>({...entry})), identity=JSON.stringify(entries), generation=props.generation || getDataGeneration();
const rows=ref(lookupPracticeRows(entries)), saving=ref(false),loading=ref(false),error=ref(''),preview=ref(null),result=ref(null),skipInvalid=ref(false);
const englishSkills=[{key:'recognize',label:'认读'},{key:'write',label:'默写'}];
const languages=[...new Set(entries.map(entry=>entry.language))];
const selections=computed(()=>lookupPracticeSelections(rows.value,entries));
const valid=computed(()=>validLookupPracticeRows(rows.value,entries) && selections.value.length>0 && selections.value.length<=200);
const canSave=computed(()=>valid.value && preview.value?.capacity && (!preview.value.invalid_count || skipInvalid.value));
const existingCount=computed(()=>result.value.items.filter(item=>!['ready','invalid'].includes(item.status)).length);
const invalidCount=computed(()=>result.value.items.filter(item=>item.status==='invalid').length);
const skillName=item=>item.skill==='recognize'?'认读':item.language==='zh'?'书写':'默写';
const statusName=status=>({ ready:'将加入待练', pending:'已在待练清单', in_progress:'已在练习中', completed:'今日已确认，不重复加入', duplicate:'本批重复技能已合并', invalid:'未能加入' })[status];
let controller,serial=0;
const {capture}=useAsyncScope(()=>[props.childId,JSON.stringify(props.entries)],()=>emit('close'));
const draft=useFormDraft({kind:'lookup-practice-collect',child_id:props.childId,record_id:practiceRemovalKey([identity])},{
  read:()=>({form:{entries,rows:rows.value,skip_invalid:skipInvalid.value}}),hasContent:()=>true,
  apply:data=>{
    if(JSON.stringify(data.form?.entries)!==identity || !validLookupPracticeRows(data.form?.rows,entries,true) || typeof data.form?.skip_invalid!=='boolean')throw new Error('加练草稿与当前收录不一致，请重新选择');
    rows.value=data.form.rows;skipInvalid.value=data.form.skip_invalid;
  },invalidated:()=>emit('close')
});
function invalidatePreview(){serial++;controller?.abort();preview.value=null;loading.value=false;skipInvalid.value=false;error.value='';}
watch(()=>JSON.stringify(selections.value),invalidatePreview,{flush:'sync'});
async function load(){
  if(saving.value || loading.value || draft.available || draft.pending || !valid.value)return;
  invalidatePreview();const current=capture(),request=++serial;controller=new AbortController();loading.value=true;
  try{
    const response=await api.previewWordPracticeEntries(props.childId,{selections:selections.value},controller.signal);
    if(!current() || request!==serial)return;
    if(generation!==getDataGeneration())throw new Error('数据已变化，请关闭后重新打开');
    preview.value=response;
  }catch(err){if(current() && request===serial && err?.code!=='ERR_CANCELED')error.value=err?.message || String(err);}
  finally{if(current() && request===serial)loading.value=false;}
}
async function save(){
  if(saving.value || result.value || draft.available || (!draft.pending && (loading.value || !canSave.value)))return;
  const current=capture();saving.value=true;emit('busy',true);error.value='';
  try{
    const attempt=draft.prepare({selections:selections.value,expected_revision:preview.value?.revision,skip_invalid:skipInvalid.value});
    const response=await api.collectWordPracticeEntries(props.childId,{...attempt.body,request_id:attempt.request_id},generation);
    if(!current())return;
    draft.complete();result.value=response;
    for(const language of languages)window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId:props.childId,language}}));
  }catch(err){if(current()){draft.failed(err);error.value=err?.message || String(err);if(err.status===409 && !draft.pending)preview.value=null;}}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
onBeforeRouteLeave(()=>!saving.value);onBeforeRouteUpdate(()=>!saving.value);
onBeforeUnmount(()=>{serial++;controller?.abort();emit('busy',false);});
</script>
