<template>
  <UiDialog title="加练历史" wide :busy="collectBusy" @close="$emit('close')">
    <form class="space-y-3" @submit.prevent="apply">
      <fieldset :disabled="loading" class="space-y-3 min-w-0">
        <div class="practice-history-range gap-3">
          <label class="min-w-0 text-sm font-bold">开始日期<input v-model="form.from" type="date" required :max="data?.date || date || undefined" class="history-date-input ui-input block w-full mt-1" /></label>
          <label class="min-w-0 text-sm font-bold">结束日期<input v-model="form.to" type="date" required :max="data?.date || date || undefined" class="history-date-input ui-input block w-full mt-1" /></label>
        </div>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label class="min-w-0 text-sm">语言<select v-model="form.language" aria-label="历史语言筛选" class="ui-input block w-full mt-1"><option value="all">全部语言</option><option value="zh">语文字词</option><option value="en">英语单词</option></select></label>
          <label class="min-w-0 text-sm">技能<select v-model="form.skill" aria-label="历史技能筛选" class="ui-input block w-full mt-1"><option value="all">全部技能</option><option value="recognize">认读</option><option value="write">书写 / 默写</option></select></label>
        </div>
        <div class="flex flex-wrap gap-2">
          <button type="button" :disabled="!today" class="ui-button-secondary" @click="preset(7)">近 7 天</button>
          <button type="button" :disabled="!today" class="ui-button-secondary" @click="preset(30)">近 30 天</button>
          <button type="submit" class="ui-button-primary">查询加练历史</button>
        </div>
      </fieldset>
    </form>
    <p v-if="rangeError" role="alert" class="mt-3 text-sm text-rose-600 dark:text-rose-300">{{ rangeError }}</p>
    <p v-if="loading" role="status" class="mt-3 text-sm">正在读取加练历史…{{ data ? ' 以下暂保留上次结果。' : '' }}</p>
    <div v-if="error" class="mt-3 space-y-2"><p role="alert" class="text-sm text-rose-600 dark:text-rose-300">{{ error }}{{ data ? ' 以下仍为上次成功读取的结果。' : ' 尚未读取到结果。' }}</p><button type="button" :disabled="loading" class="ui-button-secondary" @click="reload">重新读取当前查询</button></div>
    <template v-if="data">
      <p v-if="dirty" role="status" class="mt-3 text-sm text-amber-700 dark:text-amber-300">筛选条件已修改，点击“查询加练历史”后应用；下方仍显示原查询结果。</p>
      <section data-practice-history-report class="mt-4 space-y-4 [overflow-wrap:anywhere]" aria-label="加练历史结果">
        <p class="text-sm font-bold">{{ data.from }} 至 {{ data.to }} · {{ languageName(data.language) }} · {{ data.skill === 'all' ? '全部技能' : skillName(data.language, data.skill) }} · {{ data.time_zone }}</p>
        <div class="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm" aria-label="区间作答统计">
          <p>练习项目 <strong>{{ data.summary.practiced }}</strong> 项</p><p>实际作答 <strong>{{ data.summary.attempts }}</strong> 次</p>
          <p>末次仍薄弱 <strong>{{ data.summary.needs_practice }}</strong> 项</p><p>练后独立完成 <strong>{{ data.summary.improved }}</strong> 项</p>
        </div>
        <p class="text-xs text-slate-500 dark:text-slate-400">作答按服务器家庭日期统计，含加练及其错题复测，不含日常学习和独立自测。相同来源字词的不同语言、读音和技能分开计项；重复答题计次数，首次与末次仅比较本区间结果。未答不计错，不估算学习用时。</p>
        <section class="space-y-3" aria-label="区间末次薄弱字词">
          <h3 class="font-bold">区间末次仍需练习（{{ data.weak.total }} 项）</h3>
          <div v-if="data.weak.items.length" class="flex flex-wrap items-center gap-2">
            <button type="button" :disabled="loading || dirty" class="ui-button-secondary" @click="selected=data.weak.items.map(item=>item.item_id)">全选本页薄弱项</button>
            <button type="button" :disabled="loading || !selected.length" class="ui-button-secondary" @click="selected=[]">清空选择</button>
            <button type="button" :disabled="loading || dirty || !selected.length" class="ui-button-primary" @click="collectSelected">核对并加入今日加练（{{ selected.length }} 项）</button>
          </div>
          <p v-if="data.weak.items.length" class="text-xs text-slate-500 dark:text-slate-400">勾选仅限本页；翻页或重新查询成功后清空选择。加入前核对当前词条及后续练习结果。</p>
          <p v-if="!data.weak.total" class="text-sm text-slate-500 dark:text-slate-400">所选区间没有末次仍薄弱的字词。</p>
          <ul class="space-y-2"><li v-for="item in data.weak.items" :key="item.key" class="rounded-xl bg-slate-50 dark:bg-slate-800 p-3 text-sm space-y-1" data-history-weak>
            <label class="flex min-h-11 items-center gap-3"><input v-model="selected" :value="item.item_id" type="checkbox" :disabled="loading || dirty" :aria-label="`选择${item.text}的${skillName(item.language,item.skill)}加练`" class="h-5 w-5 shrink-0" />选择此项</label>
            <p><strong>{{ item.text }}</strong>{{ item.pinyin ? ` · ${item.pinyin}` : '' }} · {{ languageName(item.language) }} · {{ skillName(item.language,item.skill) }}</p>
            <p class="text-xs">区间首次：{{ resultName(item.first_result) }} → 末次：{{ resultName(item.latest_result) }} · 作答 {{ item.attempts }} 次</p>
            <p class="text-xs text-slate-500 dark:text-slate-400">区间末次答题 {{ formatTime(item.answered_at) }}，此后练习可能已改变当前掌握情况。</p>
            <p v-if="item.later" class="text-xs text-amber-700 dark:text-amber-300">此后{{ sourceName(item.later.source) }}：{{ resultName(item.later.result) }} · {{ formatTime(item.later.answered_at) }}。{{ item.later.reading_unknown ? '该记录未保存读音，仅供参考。' : '' }}历史区间结果保留，加入前请核对。</p>
            <button type="button" :disabled="loading || dirty" class="ui-button-secondary" :aria-label="`将${item.text}的${skillName(item.language,item.skill)}加入今日加练`" @click="collection=[item]">加入今日加练</button>
            <router-link :to="testLocation(item.test_id,item.language)" class="inline-flex min-h-11 items-center text-brand-600 dark:text-brand-300">查看该次加练 →</router-link>
          </li></ul>
          <div v-if="data.weak.total > data.weak.limit" class="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" :disabled="loading || dirty || data.weak.page <= 1" class="ui-button-secondary" @click="page('weak',-1)">上一页薄弱项</button><span>薄弱项第 {{ data.weak.page }} / {{ Math.ceil(data.weak.total/data.weak.limit) }} 页</span>
            <button type="button" :disabled="loading || dirty || data.weak.page*data.weak.limit >= data.weak.total" class="ui-button-secondary" @click="page('weak',1)">下一页薄弱项</button>
          </div>
        </section>
        <section class="space-y-3" aria-label="历史加练分组">
          <h3 class="font-bold">分组记录（{{ data.summary.groups }} 组）</h3>
          <p class="text-sm">当前已完成 {{ data.summary.completed }} 组 · 提前结束 {{ data.summary.ended }} 组 · 仍在进行 {{ data.summary.in_progress }} 组</p>
          <p class="text-xs text-slate-500 dark:text-slate-400">列出在区间内开始、作答、完成或提前结束过的组，状态和累计已答数量反映当前记录，不是区间末日的历史快照。没有区间内活动的旧组不列入，仍可在今日加练清单继续。</p>
          <p v-if="!data.groups.total" class="text-sm text-slate-500 dark:text-slate-400">所选区间没有加练分组活动。</p>
          <ul class="space-y-2"><li v-for="group in data.groups.items" :key="group.id" class="rounded-xl border border-slate-200 dark:border-slate-700 p-3 space-y-2 text-sm" :data-history-group="group.id">
            <p class="font-bold">{{ group.title }} · {{ statusName(group.status) }}</p>
            <p>{{ languageName(group.language) }} · {{ skillName(group.language,group.skill) }}{{ group.parent_test_id ? ' · 错题复测' : '' }}</p>
            <p>区间内作答 {{ group.range_attempts }} 次 · 当前累计已答 {{ group.answered_count }}/{{ group.total_count }} 项</p>
            <p class="text-xs text-slate-500 dark:text-slate-400">开始 {{ formatTime(group.created_at) }}<span v-if="group.ended_at"> · 提前结束 {{ formatTime(group.ended_at) }}</span><span v-else-if="group.completed_at"> · 完成 {{ formatTime(group.completed_at) }}</span></p>
            <p v-if="group.status === 'completed'" class="text-xs">本组奖励 +{{ group.points }} 分 · 奖励归属 {{ group.earned_date }}</p><p v-else-if="group.status === 'ended'" class="text-xs">提前结束，无整组完成奖励。</p>
            <router-link :to="testLocation(group.id,group.language)" class="inline-flex min-h-11 items-center text-brand-600 dark:text-brand-300">查看本组题目与处理结果 →</router-link>
          </li></ul>
          <div v-if="data.groups.total > data.groups.limit" class="flex flex-wrap items-center gap-2 text-sm">
            <button type="button" :disabled="loading || dirty || data.groups.page <= 1" class="ui-button-secondary" @click="page('groups',-1)">上一页分组</button><span>分组第 {{ data.groups.page }} / {{ Math.ceil(data.groups.total/data.groups.limit) }} 页</span>
            <button type="button" :disabled="loading || dirty || data.groups.page*data.groups.limit >= data.groups.total" class="ui-button-secondary" @click="page('groups',1)">下一页分组</button>
          </div>
        </section>
      </section>
    </template>
    <WordPracticeHistoryCollectModal v-if="collection" :child-id="childId" :items="collection" :generation="generation" @close="collection=null" @busy="collectBusy=$event" @practice="goPractice" />
  </UiDialog>
</template>
<script setup>
import {computed,reactive,ref,watch,onBeforeUnmount} from 'vue';
import UiDialog from './UiDialog.vue';
import WordPracticeHistoryCollectModal from './WordPracticeHistoryCollectModal.vue';
import {getDataGeneration} from '../utils/session';
import {useAsyncScope} from '../composables/useAsyncScope';
import {addDays} from '../utils/schedule';
import {validateStatsRange} from '../utils/timeStatsReport';
import api from '../api/client';
const props=defineProps({childId:String,language:String,date:String});
const emit=defineEmits(['close','busy','practice']);
const generation=getDataGeneration(),selected=ref([]),collection=ref(null),collectBusy=ref(false);
watch(collectBusy,value=>emit('busy',value),{flush:'sync'});
function collectSelected(){collection.value=data.value.weak.items.filter(item=>selected.value.includes(item.item_id));}
function goPractice(language){collection.value=null;emit('practice',language);}
const form=reactive({from:props.date ? addDays(props.date,-6) : '',to:props.date || '',language:props.language || 'all',skill:'all'});
const data=ref(null),loading=ref(false),error=ref(''),rangeError=ref('');
const criteria=()=>({from:form.from || undefined,to:form.to || undefined,language:form.language,skill:form.skill});
let applied=criteria(),controller,serial=0;
const {capture}=useAsyncScope(()=>[props.childId,props.language],()=>emit('close'));
const today=computed(()=>data.value?.date || props.date);
const dirty=computed(()=>data.value && ['from','to','language','skill'].some(key=>form[key]!==data.value[key]));
const languageName=value=>({all:'全部语言',zh:'语文字词',en:'英语单词'})[value];
const skillName=(language,skill)=>skill==='recognize'?'认读':language==='en'?'默写':language==='zh'?'书写':'书写 / 默写';
const statusName=value=>({completed:'已完成',ended:'提前结束',in_progress:'仍在进行'})[value];
const resultName=value=>({good:'独立完成',hinted:'需提示 / 犹豫',again:'还不熟'})[value];
const sourceName=value=>({study:'日常学习',test:'独立自测',practice:'加练'})[value];
const testLocation=(id,language)=>({path:`/child/${props.childId}/word-test`,query:{language,test:id}});
const formatTime=value=>new Date(value).toLocaleString('zh-CN',{timeZone:data.value?.time_zone || 'UTC',hour12:false});
async function load(query){
  const current=capture(),request=++serial;controller?.abort();controller=new AbortController();loading.value=true;error.value='';
  applied={...query};
  try{
    const result=await api.getWordPracticeHistory(props.childId,query,controller.signal,{silentError:true,preserveError:true});
    if(!current() || request!==serial)return;
    data.value=result;selected.value=[];applied={from:result.from,to:result.to,language:result.language,skill:result.skill,page:result.groups.page,weak_page:result.weak.page};
    if(!form.from || !form.to){form.from=result.from;form.to=result.to;}
  }catch(err){if(current() && request===serial && err?.code!=='ERR_CANCELED')error.value=err?.message || String(err);}
  finally{if(current() && request===serial)loading.value=false;}
}
function apply(){
  rangeError.value=validateStatsRange(form.from,form.to) || (today.value && form.to>today.value ? '结束日期不能晚于今天' : '');
  if(!rangeError.value)load({...criteria(),page:1,weak_page:1});
}
function preset(days){if(!today.value)return;form.from=addDays(today.value,1-days);form.to=today.value;apply();}
function reload(){if(!loading.value)load({...applied});}
function page(kind,step){
  if(loading.value || dirty.value || !data.value)return;
  load({from:data.value.from,to:data.value.to,language:data.value.language,skill:data.value.skill,
    page:data.value.groups.page,weak_page:data.value.weak.page,
    [kind==='weak'?'weak_page':'page']:(kind==='weak'?data.value.weak.page:data.value.groups.page)+step});
}
load(applied);
onBeforeUnmount(()=>{serial++;controller?.abort();emit('busy',false);});
</script>
<style scoped>
.practice-history-range{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,14rem),1fr));}
.history-date-input{min-width:0;max-width:100%;appearance:none;}
.history-date-input::-webkit-date-and-time-value{text-align:left;}
.history-date-input::-webkit-datetime-edit{min-width:0;padding:0;}
</style>
