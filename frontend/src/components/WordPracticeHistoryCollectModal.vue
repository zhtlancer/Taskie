<template>
  <UiDialog title="核对历史字词加练" :busy="saving" @close="$emit('close')">
    <template v-if="result">
      <div role="status" class="space-y-3 text-sm" data-history-collected>
        <p v-if="result.replayed">此前这次收集已保存，请核对今日加练清单；不会重新加入后来手动移除的内容。</p>
        <template v-else>
          <p>已新增 {{ result.results.length }} 项加练技能。原历史结果、复习进度和积分保持不变。</p>
          <ul class="space-y-2"><li v-for="row in result.results" :key="row.id" class="break-words">{{ row.text }} · {{ skillName(row) }} · 已加入待练</li></ul>
        </template>
      </div>
      <div class="mt-4 flex flex-wrap gap-2">
        <button type="button" class="ui-button-secondary" @click="$emit('close')">返回历史</button>
        <button v-for="language in languages" :key="language" type="button" class="ui-button-primary" @click="$emit('practice',language)">去{{ language === 'en' ? '英语' : '语文' }}今日加练</button>
      </div>
    </template>
    <template v-else>
      <FormDraftNotice :draft="draft" :busy="saving" @retry="save" />
      <p v-if="error" role="alert" class="my-3 text-sm text-rose-600 dark:text-rose-300">{{ error }}</p>
      <p v-if="loading" role="status" class="my-3 text-sm">正在核对当前词条、后续练习及已有清单…</p>
      <button type="button" :disabled="saving || loading || draft.available || draft.pending" class="ui-button-secondary my-3" @click="load">重新检查所选字词</button>
      <div v-if="preview" class="space-y-3 text-sm">
        <p>本次选中 {{ preview.items.length }} 项技能，可新增 {{ preview.add_count }} 项；异常 {{ preview.invalid_count }} 项，其余已在清单或今日已练。</p>
        <p class="text-xs text-slate-500 dark:text-slate-400">沿用历史对应的认读或书写技能，只收集，不自动开始练习。后续结果仅供判断是否仍需加练，不改写历史区间统计。</p>
        <ul class="space-y-3"><li v-for="item in preview.items" :key="item.item_id" :data-history-collection-item="item.item_id" class="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 break-words">
          <p><strong>{{ item.text }}</strong>{{ item.pinyin ? ` · ${item.pinyin}` : '' }} · {{ item.language === 'en' ? '英语' : '语文' }} · {{ skillName(item) }}</p>
          <p>{{ statusName(item.status) }}<span v-if="item.reason">：{{ item.reason }}</span></p>
          <p v-if="item.current_text && item.current_text !== item.text">当前词条：{{ item.current_text }}</p>
          <p v-if="item.later" class="text-xs text-amber-700 dark:text-amber-300">此后{{ sourceName(item.later.source) }}：{{ resultName(item.later.result) }} · {{ formatTime(item.later.answered_at) }}。{{ item.later.reading_unknown ? '该记录未保存读音，仅供参考。' : '' }}请判断是否仍需加练。</p>
          <p v-else class="text-xs text-slate-500 dark:text-slate-400">没有找到此后匹配词条、读音与技能的已确认练习结果。</p>
        </li></ul>
        <p v-if="!preview.capacity" role="alert" class="text-rose-600 dark:text-rose-300">待练清单容量不足，请先整理清单再重新检查。</p>
        <label v-if="preview.invalid_count" class="flex min-h-11 items-center gap-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 p-3">
          <input v-model="skipInvalid" type="checkbox" :disabled="saving || draft.available || draft.pending" class="h-5 w-5 shrink-0" />跳过上述异常词条，仅加入可新增项；异常词条稍后重新查询确认
        </label>
      </div>
      <button type="button" :disabled="saving || loading || draft.available || draft.pending || !canSave" class="ui-button-primary w-full mt-4" @click="save">{{ saving ? '正在收集…' : `确认新增 ${preview?.add_count || 0} 项加练技能` }}</button>
    </template>
  </UiDialog>
</template>
<script setup>
import { computed,ref,watch,onBeforeUnmount } from 'vue';
import UiDialog from './UiDialog.vue';
import FormDraftNotice from './FormDraftNotice.vue';
import { useFormDraft } from '../composables/useFormDraft';
import { useAsyncScope } from '../composables/useAsyncScope';
import { getDataGeneration } from '../utils/session';
import { practiceRemovalKey } from '../utils/wordPracticeList';
import api from '../api/client';
const props=defineProps({childId:String,items:{type:Array,required:true},generation:String});
const emit=defineEmits(['close','busy','practice']);
const ids=props.items.map(item=>item.item_id).sort(),generation=props.generation || getDataGeneration();
const languages=[...new Set(props.items.map(item=>item.language))];
const loading=ref(false),saving=ref(false),error=ref(''),preview=ref(null),result=ref(null),skipInvalid=ref(false);
let controller,serial=0;
const {capture}=useAsyncScope(()=>[props.childId],()=>emit('close'));
const draft=useFormDraft({kind:'word-practice-history-collect',child_id:props.childId,record_id:practiceRemovalKey(ids)},{
  read:()=>({form:{ids,skip_invalid:skipInvalid.value}}),hasContent:()=>true,
  apply:data=>{
    if(JSON.stringify(data.form?.ids)!==JSON.stringify(ids) || typeof data.form?.skip_invalid!=='boolean')throw new Error('历史收集草稿与当前选择不一致，请重新选择');
    skipInvalid.value=data.form.skip_invalid;
  },invalidated:()=>emit('close')
});
const canSave=computed(()=>preview.value?.capacity && preview.value.add_count>0 && (!preview.value.invalid_count || skipInvalid.value));
const skillName=item=>item.skill==='recognize'?'认读':item.language==='en'?'默写':'书写';
const statusName=status=>({ready:'将加入今日待练',invalid:'暂不能加入',duplicate:'本批同一技能已合并',pending:'已在待练清单',in_progress:'已在练习中',completed:'今日已练，不重复加入'})[status];
const sourceName=source=>({study:'日常学习',test:'独立自测',practice:'加练'})[source];
const resultName=value=>({good:'独立完成',hinted:'需提示 / 犹豫',again:'还不熟'})[value];
const formatTime=value=>new Date(value).toLocaleString('zh-CN',{timeZone:preview.value?.time_zone || 'UTC',hour12:false});
async function load(){
  const current=capture(),request=++serial;controller?.abort();controller=new AbortController();
  loading.value=true;preview.value=null;error.value='';
  if(!draft.available && !draft.pending)skipInvalid.value=false;
  try{
    const response=await api.previewWordPracticeHistoryCollection(props.childId,{item_ids:ids},controller.signal);
    if(!current() || request!==serial)return;
    if(generation!==getDataGeneration())throw new Error('数据已变化，请关闭后重新打开');
    preview.value=response;
  }catch(err){if(current() && request===serial && err?.code!=='ERR_CANCELED')error.value=err?.message || String(err);}
  finally{if(current() && request===serial)loading.value=false;}
}
async function save(){
  if(saving.value || draft.available || (!draft.pending && (loading.value || !canSave.value)))return;
  const current=capture();saving.value=true;emit('busy',true);error.value='';
  try{
    const attempt=draft.prepare({item_ids:ids,expected_revision:preview.value?.revision,skip_invalid:skipInvalid.value});
    const response=await api.collectWordPracticeHistory(props.childId,{...attempt.body,request_id:attempt.request_id},generation);
    if(!current())return;
    draft.complete();result.value=response;
    for(const language of languages)window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId:props.childId,language}}));
  }catch(err){if(current()){draft.failed(err);error.value=err?.message || String(err);if(err.status===409 && !draft.pending)preview.value=null;}}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
watch(()=>draft.restored,value=>{if(value && !draft.pending)load();});
load();
onBeforeUnmount(()=>{serial++;controller?.abort();emit('busy',false);});
</script>
