<template>
  <section id="today-practice" ref="panel" tabindex="-1" data-practice-queue class="rounded-2xl border border-violet-200 dark:border-violet-800 bg-white dark:bg-slate-900 p-4 space-y-4 [overflow-wrap:anywhere]">
    <header class="flex flex-wrap items-center justify-between gap-3">
      <div><h2 class="font-black">今日加练 · {{ language === 'en' ? '英语单词' : '语文字词' }}</h2>
        <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">先收集，后集中练习；不改变今日必做和连续打卡。</p></div>
      <button type="button" :disabled="disabled || writing" class="ui-button-primary" @click="lookupOpen = true">查字 / 查词并收集</button>
      <button type="button" :disabled="disabled || writing || modalBusy" class="ui-button-secondary" @click="historyOpen = true">查看加练历史</button>
    </header>
    <p v-if="loading" role="status" class="text-xs text-slate-500 dark:text-slate-400">{{ data ? '正在更新加练清单，暂时不能操作。' : '正在读取加练清单…' }}</p>
    <div v-if="readError" class="space-y-2"><p role="alert" class="text-sm text-rose-600 dark:text-rose-300">{{ readError }}{{ data ? ' 当前保留上次读取的数据。' : '' }}</p>
      <button type="button" :disabled="loading || writing" class="ui-button-secondary" @click="load">重新读取加练</button></div>
    <p v-if="actionError" role="alert" class="text-sm text-rose-600 dark:text-rose-300">{{ actionError }}</p>
    <p v-if="actionNotice" role="status" class="text-sm text-emerald-700 dark:text-emerald-300">{{ actionNotice }}</p>
    <template v-if="data">
      <p class="text-sm">{{ data.date }} · 待练 {{ data.items.filter(item => item.status === 'pending').length }} 项 · 练习中 {{ data.items.filter(item => item.status === 'in_progress').length }} 项 · 已确认 {{ data.items.filter(item => item.status === 'completed').length }} 项</p>
      <p v-if="carryCount" class="text-xs text-amber-700 dark:text-amber-300">包含此前收集但未练完的 {{ carryCount }} 项，仍可继续，不计为昨日必做未完成。</p>
      <WordPracticeResults v-if="data.summary" :summary="data.summary" :date="data.date" :language="language" :child-id="childId" />
      <div v-if="data.items.length" class="space-y-3" data-practice-filters>
        <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <label class="text-sm">技能<select v-model="filters.skill" aria-label="加练技能筛选" class="ui-input mt-1 w-full"><option value="all">全部技能</option><option value="recognize">认读</option><option value="write">{{ language === 'en' ? '默写' : '书写' }}</option></select></label>
          <label class="text-sm">收集时间<select v-model="filters.age" aria-label="加练收集时间筛选" class="ui-input mt-1 w-full"><option value="all">全部时间</option><option value="today">今天收集</option><option value="carry">跨日积压（未完成）</option></select></label>
          <label class="text-sm">状态<select v-model="filters.status" aria-label="加练状态筛选" class="ui-input mt-1 w-full"><option value="all">全部状态</option><option value="pending">待练</option><option value="in_progress">练习中</option><option value="completed">已确认</option></select></label>
        </div>
        <div class="flex flex-wrap gap-2 items-center">
          <button type="button" :disabled="blocked" class="ui-button-secondary" @click="editing = !editing; selected = []">{{ editing ? '结束整理' : '批量整理待练项' }}</button>
          <template v-if="editing">
            <button type="button" :disabled="blocked || !eligibleIds.length" class="ui-button-secondary" @click="selected = [...eligibleIds]">选择筛选内全部待练项（{{ eligibleIds.length }}）</button>
            <button type="button" :disabled="blocked || !selected.length" class="ui-button-secondary" @click="selected = []">清空选择</button>
            <button type="button" :disabled="blocked || !selected.length" class="ui-button-primary" @click="confirmRemoval">移除所选（{{ selected.length }}）</button>
          </template>
        </div>
        <p v-if="editing" class="text-xs text-slate-500 dark:text-slate-400">只选择当前筛选内尚未开始的项目；更改筛选会清空选择。开始练习仍按该技能的完整待练清单安排。</p>
        <p v-if="!filteredItems.length" class="text-sm text-slate-500 dark:text-slate-400">当前筛选下没有加练项目，可调整筛选；已开始和已完成记录不能移除。</p>
      </div>
      <p v-if="!data.items.length && !data.sessions.length" class="text-sm text-slate-500 dark:text-slate-400">还没有收集字词。查询已收录词条后，点“加入今日加练”，可以一次收集多个字词。</p>
      <div v-for="skill in visibleSkills" :key="skill" class="space-y-3 rounded-xl border border-slate-200 dark:border-slate-700 p-3" :data-practice-skill="skill">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <h3 class="font-bold">{{ skillName(skill) }}</h3>
          <button v-if="pending(skill).length || ongoing(skill)" type="button" :disabled="blocked" class="ui-button-primary" @click="begin(skill)">
            {{ ongoing(skill) ? `继续${skillName(skill)}加练` : `开始${skillName(skill)}加练（${pending(skill).length}）` }}
          </button>
          <button v-if="ongoing(skill)" type="button" :disabled="blocked" class="ui-button-secondary" :aria-label="`提前结束${skillName(skill)}加练`" @click="ending = {id:ongoing(skill).id,generation:loadedGeneration}">提前结束本组</button>
        </div>
        <ul class="space-y-2">
          <li v-for="item in filteredItems.filter(item => item.skill === skill)" :key="item.id" class="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-50 dark:bg-slate-800 p-2 text-sm" :data-practice-item="item.id">
            <label v-if="editing && item.status === 'pending' && !item.test_id" class="flex min-h-11 items-center gap-2">
              <input v-model="selected" type="checkbox" :disabled="blocked" :value="item.id" :aria-label="`选择${item.text}的${skillName(skill)}待练项`" class="h-5 w-5" /><span class="sr-only">选择待练项</span>
            </label>
            <div class="min-w-0">
              <span>{{ item.text }} · {{ { pending:'待练', in_progress:'练习中', completed:'已确认' }[item.status] }}{{ item.result ? item.result === 'correct' ? ' · 写对 / 认对' : ' · 还需练习' : '' }}{{ item.current_text && item.current_text !== item.text ? `（原词条已改为「${item.current_text}」）` : '' }}</span>
              <p v-if="latest(item) && latest(item).test_id !== item.test_id" class="mt-1 text-xs text-brand-700 dark:text-brand-300">
                今日 {{ latest(item).attempts }} 次 · 最新{{ {good:'独立完成',hinted:'需提示 / 犹豫',again:'还不熟'}[latest(item).latest_result] }}
              </p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button type="button" class="ui-button-primary" :disabled="blocked"
                :aria-label="`${item.result ? '再练一次' : '单独加练'} · ${item.text} · ${skillName(skill)}`"
                @click="actionNotice = ''; single = { item, generation:loadedGeneration }">{{ item.result ? '再练一次' : '单独加练' }}</button>
              <router-link :to="{ path:`/child/${childId}/characters`, query:{ lang:language, entry:item.character_id || item.english_word_id } }" class="ui-button-secondary" :aria-label="`查看${item.text}详情`">详情</router-link>
              <button type="button" :disabled="blocked" class="ui-button-secondary" :aria-label="`增加${item.text}的加练技能`" @click="addSkills(item)">增加技能</button>
              <button v-if="item.status === 'pending'" type="button" :disabled="blocked" class="ui-button-secondary" :aria-label="`移除${item.text}的${skillName(skill)}加练`" @click="removeItem(item)">移除</button>
            </div>
          </li>
        </ul>
        <p v-if="!data.items.some(item => item.skill === skill)" class="text-xs text-slate-500 dark:text-slate-400">尚未收集{{ skillName(skill) }}内容。</p>
        <details v-if="data.sessions.some(session => session.skill === skill && session.status === 'completed')">
          <summary class="min-h-11 py-3 text-xs cursor-pointer text-slate-500 dark:text-slate-400">今日已完成记录与积分</summary>
          <router-link v-for="session in data.sessions.filter(session => session.skill === skill && session.status === 'completed')" :key="session.id"
            :to="testLocation(session.id)" class="flex min-h-11 items-center text-sm text-brand-600 dark:text-brand-300">{{ session.title }} · {{ session.answered_count }} 项 · +{{ session.points }} 分 →</router-link>
        </details>
        <details v-if="data.sessions.some(session => session.skill === skill && session.status === 'ended')">
          <summary class="min-h-11 py-3 text-xs cursor-pointer text-slate-500 dark:text-slate-400">今日提前结束记录</summary>
          <router-link v-for="session in data.sessions.filter(session => session.skill === skill && session.status === 'ended')" :key="session.id" :to="testLocation(session.id)" class="flex min-h-11 items-center text-sm text-brand-600 dark:text-brand-300">{{ session.title }} · 提前结束 · 已答 {{ session.answered_count }}/{{ session.total_count }} · 无完成奖励 →</router-link>
        </details>
      </div>
      <p class="text-xs text-slate-500 dark:text-slate-400">已开始的题目保留快照和结果。调整待练技能可先移除该项，再在查询中选择技能加入；完成一组后，新收集的字词可另开一组。</p>
    </template>
    <WordLookupModal v-model="lookupOpen" :child-id="childId" />
    <WordPracticeSingleModal v-if="single" :child-id="childId" :row="single.item" :generation="single.generation"
      @close="single = null" @refresh="load" @busy="modalBusy = $event" />
    <WordPracticeHistoryModal v-if="historyOpen" :child-id="childId" :language="language" :date="data?.date || date" @close="historyOpen = false" @busy="modalBusy = $event" @practice="historyPractice" />
    <WordPracticeFormModal v-if="collectEntry" :key="collectEntry.id" :child-id="childId" :language="language" :entry="collectEntry" @close="closeForm" @busy="modalBusy = $event" @saved="formSaved" />
    <WordPracticeStartModal v-if="startSkill" :key="startSkill" :child-id="childId" :language="language" :skill="startSkill" :generation="loadedGeneration" @close="startSkill = ''" @busy="modalBusy = $event" @saved="started" @entry="openEntry" />
    <WordPracticeRemoveModal v-if="removal" :child-id="childId" :language="language" :generation="removal.generation" :items="removal.items" @close="removal = null" @busy="modalBusy = $event" @saved="removedMany" />
    <WordPracticeEndModal v-if="ending" :test-id="ending.id" :child-id="childId" :language="language" :generation="ending.generation" @close="ending = null" @busy="modalBusy = $event" @saved="ended" />
  </section>
</template>
<script setup>
import { ref, reactive, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue';
import { useRouter, useRoute, onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router';
import { useAsyncScope } from '../composables/useAsyncScope';
import WordLookupModal from './WordLookupModal.vue';
import WordPracticeFormModal from './WordPracticeFormModal.vue';
import WordPracticeStartModal from './WordPracticeStartModal.vue';
import WordPracticeSingleModal from './WordPracticeSingleModal.vue';
import WordPracticeHistoryModal from './WordPracticeHistoryModal.vue';
import WordPracticeRemoveModal from './WordPracticeRemoveModal.vue';
import WordPracticeResults from './WordPracticeResults.vue';
import WordPracticeEndModal from './WordPracticeEndModal.vue';
import { filterPracticeItems, selectablePracticeIds } from '../utils/wordPracticeList';
import api from '../api/client';
import { getDataGeneration, getToken } from '../utils/session';
const props = defineProps({ childId:String, language:String, date:String, disabled:Boolean });
const emit = defineEmits(['busy']);
const router = useRouter();
const route = useRoute(), panel = ref(null);
let focusedPath = '';
const data = ref(null), loading = ref(false), readError = ref(''), actionError = ref('');
const actionNotice=ref('');
const writing = ref(false), modalBusy = ref(false), lookupOpen = ref(false), startSkill = ref('');
const collectEntry = ref(null);
const historyOpen=ref(false);
const ending=ref(null);
const single=ref(null);
const latestByKey=computed(()=>new Map((data.value?.summary?.items || []).map(item=>[item.key,item])));
const latest=item=>latestByKey.value.get(JSON.stringify([item.character_id || item.english_word_id,item.text,item.skill]));
const filters=reactive({skill:'all',age:'all',status:'all'}),editing=ref(false),selected=ref([]),removal=ref(null);
const filteredItems=computed(()=>filterPracticeItems(data.value?.items || [],data.value?.date || '',filters));
const eligibleIds=computed(()=>selectablePracticeIds(filteredItems.value));
const blocked = computed(() => props.disabled || writing.value || modalBusy.value || loading.value || Boolean(readError.value));
const carryCount = computed(() => data.value?.items.filter(item => item.status !== 'completed' && item.queued_date < data.value.date).length || 0);
const visibleSkills = computed(() => ['recognize','write'].filter(skill => (filters.skill === 'all' || filters.skill === skill) && (filteredItems.value.some(item => item.skill === skill) || (filters.age === 'all' && filters.status === 'all' && data.value?.sessions.some(session => session.skill === skill)))));
const skillName = skill => skill === 'recognize' ? '认读' : props.language === 'en' ? '默写' : '书写';
const pending = skill => data.value?.items.filter(item => item.skill === skill && item.status === 'pending') || [];
const ongoing = skill => data.value?.sessions.find(session => session.skill === skill && session.status === 'in_progress');
const testLocation = id => ({ path:`/child/${props.childId}/word-test`, query:{ language:props.language, test:id } });
let serial = 0, controller, loadedGeneration = null, internalNavigation=false;
const { capture } = useAsyncScope(() => [props.childId, props.language], () => {
  serial++; controller?.abort(); loadedGeneration = null; data.value = null; readError.value = ''; actionError.value = '';
  loading.value = false; writing.value = false; modalBusy.value = false; lookupOpen.value = false; startSkill.value = '';
  collectEntry.value = null;
  historyOpen.value=false;
  ending.value=null;
  single.value=null;
  actionNotice.value='';
  Object.assign(filters,{skill:'all',age:'all',status:'all'});editing.value=false;selected.value=[];removal.value=null;
});
async function load() {
  const current = capture(), request = ++serial;
  controller?.abort();
  if (!props.childId || !getToken()) { data.value = null; loading.value = false; readError.value = '请先登录后读取加练清单'; return; }
  controller = new AbortController(); loading.value = true; readError.value = '';
  try {
    const result = await api.getWordPractice(props.childId, props.language, controller.signal, { silentError:true, preserveError:true });
    if (current() && request === serial) {
      loadedGeneration = getDataGeneration(); data.value = result;
      selected.value=selected.value.filter(id=>eligibleIds.value.includes(id));
    }
  } catch (err) { if (current() && request === serial) readError.value = err?.message || String(err); }
  finally { if (current() && request === serial) loading.value = false; }
}
async function removeItem(item) {
  if (blocked.value) return;
  const current = capture(); writing.value = true; actionError.value = ''; actionNotice.value = '';
  try {
    await api.removeWordPractice(props.childId, item.id, loadedGeneration, { silentError:true, preserveError:true });
    if (current()) await load();
  } catch (err) { if (current()) actionError.value = err?.message || String(err); }
  finally { if (current()) writing.value = false; }
}
async function started(test) {
  startSkill.value = ''; const current = capture(); writing.value = true; actionNotice.value = '';
  internalNavigation=true;
  try { await router.push(testLocation(test.id)); }
  catch { if (current()) actionError.value = '练习已创建，请重新读取清单后继续'; }
  finally { internalNavigation=false; if (current()) writing.value = false; }
}
function confirmRemoval(){
  if(blocked.value)return;
  actionNotice.value='';
  const items=filteredItems.value.filter(item=>eligibleIds.value.includes(item.id) && selected.value.includes(item.id));
  if(items.length)removal.value={generation:loadedGeneration,items:JSON.parse(JSON.stringify(items))};
}
async function removedMany(){removal.value=null;selected.value=[];actionError.value='';actionNotice.value='所选待练项已移除。';await load();}
async function ended(){ending.value=null;actionError.value='';actionNotice.value='本组已提前结束，已答记录已保留。可打开提前结束记录查看未答项目的处理结果。';await load();}
watch(()=>[filters.skill,filters.age,filters.status],()=>selected.value=[]);
onBeforeRouteLeave(()=>internalNavigation || (!writing.value && !modalBusy.value));
onBeforeRouteUpdate(()=>internalNavigation || (!writing.value && !modalBusy.value));
function closeForm() { startSkill.value = ''; collectEntry.value = null; }
async function historyPractice(language){
  historyOpen.value=false;
  await router.push({path:`/child/${props.childId}/word-study`,query:{language},hash:'#today-practice'});
  await nextTick();panel.value?.focus();
}
function openEntry(entryId){startSkill.value='';router.push({path:`/child/${props.childId}/characters`,query:{lang:props.language,entry:entryId}});}
function formSaved(result) { if (collectEntry.value) { closeForm(); load(); } else started(result); }
function addSkills(item) {
  if (blocked.value) return;
  collectEntry.value = { id:item.character_id || item.english_word_id, categories:item.categories,
    [props.language === 'zh' ? 'char' : 'word']:item.current_text || item.text };
}
function begin(skill) {
  if (blocked.value) return;
  const active = ongoing(skill);
  if (active) started(active); else startSkill.value = skill;
}
const changed = event => { if (!event.detail || (event.detail.childId === props.childId && event.detail.language === props.language)) load(); };
const resume = () => { if (!document.hidden) load(); };
watch(() => [props.childId, props.language, props.date], load, { immediate:true });
watch(() => [route.fullPath, data.value, loading.value, panel.value], async () => {
  if (!route.hash) focusedPath = '';
  if (route.hash !== '#today-practice' || focusedPath === route.fullPath || !data.value || loading.value || lookupOpen.value || startSkill.value || collectEntry.value) return;
  const current = capture(), path = route.fullPath;
  await nextTick();
  if (current() && route.fullPath === path && !document.querySelector('[role="dialog"]')) {
    focusedPath = path; panel.value?.focus();
  }
}, { flush:'post' });
watch(() => writing.value || modalBusy.value, value => emit('busy', value));
onMounted(() => {
  window.addEventListener('taskie:word-practice-changed', changed); window.addEventListener('taskie:session-changed', load);
  window.addEventListener('taskie:data-restored', load); window.addEventListener('pageshow', resume); document.addEventListener('visibilitychange', resume);
});
onBeforeUnmount(() => {
  serial++; controller?.abort(); emit('busy', false);
  window.removeEventListener('taskie:word-practice-changed', changed); window.removeEventListener('taskie:session-changed', load);
  window.removeEventListener('taskie:data-restored', load); window.removeEventListener('pageshow', resume); document.removeEventListener('visibilitychange', resume);
});
</script>
