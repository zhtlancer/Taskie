<template>
  <div class="contents">
    <UiDialog v-if="notice" :title="noticeKind==='idle-stop' ? '计时已自动结束' : '学习休息提醒'" centered attention :busy="restBusy" @close="dismiss">
      <div v-if="reminderDetail && noticeKind==='timer-reminder'" class="mb-4 space-y-2 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-800 dark:text-slate-100 p-4">
        <p data-reminder-task class="font-bold break-words [overflow-wrap:anywhere]">{{ reminderDetail.subject }} · {{ reminderDetail.title }}</p>
        <p data-reminder-duration class="text-sm">任务累计用时 <strong>{{ formatDuration(reminderDetail.total_seconds) }}</strong><span class="ml-2 tabular-nums">（{{ formatClock(reminderDetail.total_seconds) }}）</span></p>
      </div>
      <p role="status" class="text-sm leading-relaxed">{{ notice }}</p>
      <p v-if="restError" role="alert" class="mt-3 text-sm text-rose-600 dark:text-rose-300">{{ restError }}</p>
      <div class="mt-5 flex flex-wrap justify-end gap-3">
        <button type="button" class="ui-button-secondary" :disabled="restBusy" @click="dismiss">{{ noticeKind==='idle-stop' ? '知道了' : '继续学习' }}</button>
        <button v-if="noticeKind==='timer-reminder' && reminderTarget" type="button" class="ui-button-primary" :disabled="restBusy || store.busy" @click="takeRest">休息一下</button>
      </div>
    </UiDialog>
    <TimerReminderSettings v-if="open" :child-id="childId" @close="$emit('close')" @busy="busy=$event" />
  </div>
</template>
<script setup>
import {ref,onMounted,onBeforeUnmount,watch} from 'vue';
import {onBeforeRouteLeave,onBeforeRouteUpdate} from 'vue-router';
import TimerReminderSettings from './TimerReminderSettings.vue';
import UiDialog from './UiDialog.vue';
import {useRestStore} from '../stores/rest';
import {restTarget,sameRestTarget} from '../utils/rest';
import {useRunningTimerStore} from '../stores/runningTimer';
import {getDataGeneration,getToken} from '../utils/session';
import {useAsyncScope} from '../composables/useAsyncScope';
import {playRestEnd} from '../utils/sound';
import api from '../api/client';
import {formatDuration,formatClock} from '../utils/taskTimer';
const props=defineProps({childId:String,open:Boolean});
const emit=defineEmits(['close']);
const store=useRunningTimerStore(),rest=useRestStore(),notice=ref(''),noticeKind=ref(''),busy=ref(false),restBusy=ref(false),restError=ref(''),reminderTarget=ref(null);
const reminderDetail=ref(null);
let poll,activityTimeout,lastSent=0,controller,readSerial=0,lastStop=0,lastReminder=0,pendingReminder=0,pendingStop=0,noticeVersion=0;
const reminderKey=()=>`taskie_timer_reminder_seen_${props.childId}_${getDataGeneration() || 'initial'}`;
const seenReminder=()=>{try{return Number(sessionStorage.getItem(reminderKey())) || 0;}catch{return 0;}};
const stopKey=id=>`taskie_timer_stop_seen_${id}`;
const seenStop=id=>{try{return Number(localStorage.getItem(stopKey(id))) || 0;}catch{return 0;}};
function dismiss(){
  if(pendingStop){try{localStorage.setItem(stopKey(props.childId),String(pendingStop));}catch{} pendingStop=0;}
  notice.value='';
  noticeKind.value='';reminderTarget.value=null;reminderDetail.value=null;restError.value='';noticeVersion++;
}
async function remind(current){
  const version=noticeVersion;
  const played=await playRestEnd({soft:true,current:()=>current() && version===noticeVersion && Boolean(notice.value)});
  if(current() && version===noticeVersion && notice.value && !played)notice.value+=' 声音未能启动，可在计时提醒设置中试听并解锁声音。';
}
const {capture}=useAsyncScope(()=>[props.childId],()=>{notice.value='';noticeKind.value='';noticeVersion++;lastStop=0;lastReminder=0;pendingReminder=0;pendingStop=0;reminderTarget.value=null;reminderDetail.value=null;restError.value='';emit('close');});
async function showReminder(at,current,taskId=null){
  if(!at || at<=Math.max(lastReminder,seenReminder(),pendingReminder) || noticeKind.value==='idle-stop')return;
  pendingReminder=at;
  try{
    let timer=null;
    // Always read a fresh server clock: the local timer can be a minute old.
    if(taskId){
      try{timer=(await api.getCurrentTimer(props.childId,undefined,{silentError:true})).timer;}catch{return;}
    }
    if(!current() || noticeKind.value==='idle-stop' || at<=Math.max(lastReminder,seenReminder()))return;
    if(taskId && (!timer?.timer_running || timer.id!==taskId))return;
    lastReminder=at;try{sessionStorage.setItem(reminderKey(),String(at));}catch{}
    reminderTarget.value=taskId ? restTarget(timer) : null;
    reminderDetail.value=taskId ? {title:timer.title,subject:timer.subject,total_seconds:timer.total_seconds ?? timer.timer_seconds} : null;
    noticeVersion++;noticeKind.value='timer-reminder';restError.value='';
    notice.value='学习已持续一段时间，请确认仍在学习，或暂停休息一下。';remind(current);
  }finally{if(pendingReminder===at)pendingReminder=0;}
}
async function takeRest(){
  if(restBusy.value || store.busy || !reminderTarget.value)return;
  const current=capture(),target=reminderTarget.value;restBusy.value=true;restError.value='';
  try{
    let fresh;
    try{fresh=(await api.getCurrentTimer(props.childId,undefined,{silentError:true})).timer;}
    catch{if(current())restError.value='无法核对当前计时，请检查网络后重试。';return;}
    if(!current())return;
    if(!sameRestTarget(target,restTarget(fresh))){restError.value='计时任务已变化，请关闭提醒后核对当前任务。';return;}
    if(store.childId!==props.childId || !sameRestTarget(target,restTarget(store.timer)))await store.refresh(props.childId);
    if(!current())return;
    if(!sameRestTarget(target,restTarget(store.timer))){restError.value='计时任务已变化，请关闭提醒后核对当前任务。';return;}
    if(store.timer.timer_running)await store.pause();
    if(!current())return;
    if(store.error || store.timer?.timer_running || !sameRestTarget(target,restTarget(store.timer))){restError.value=store.error || '计时状态已变化，请核对后重试。';return;}
    dismiss();
    if(rest.childId!==props.childId)rest.load(props.childId);
    if(rest.rest)rest.minimized=false;else rest.picking=true;
  }finally{restBusy.value=false;}
}
function applyStatus(result,current){
  if(!result || !current())return;
  if(result.stopped_at && result.stopped_at!==lastStop && result.stopped_at!==seenStop(props.childId)){
    lastStop=result.stopped_at;pendingStop=result.stopped_at;
    noticeVersion++;noticeKind.value='idle-stop';restError.value='';
    notice.value='连续两小时无操作，本次作业计时已自动结束，用时已保存；任务仍待完成。';store.refresh(props.childId);
  }
  if(result.last_reminder_at && result.last_reminder_at!==lastReminder && result.server_now-result.last_reminder_at<120000){
    showReminder(result.last_reminder_at,current,result.reminder_task_id || null);
  }
}
async function load(){
  if(document.hidden || !getToken())return;
  const current=capture(),request=++readSerial;controller?.abort();controller=new AbortController();
  try{
    const result=await api.getTimerAttention(props.childId,controller.signal);
    if(request===readSerial)applyStatus(result,current);
  }catch{}
}
const active=event=>{
  if(!event.isTrusted || document.hidden || !getToken())return;
  if(activityTimeout)return;
  const child=props.childId,current=capture(),generation=getDataGeneration();
  activityTimeout=setTimeout(async()=>{
    activityTimeout=null;lastSent=Date.now();
    if(!current())return;
    try{applyStatus(await api.touchTimerActivity(child,generation || getDataGeneration()),current);}catch{}
  },Math.max(0,5000-(Date.now()-lastSent)));
};
const push=event=>{
  const data=event.data;
  if(data?.type!=='taskie-timer-event' || data.child_id!==props.childId || !getToken())return;
  if(data.event==='timer-reminder')showReminder(data.at,capture(),data.task_id || null);
  else if(data.event==='idle-stop')load();
};
watch(()=>props.childId,()=>{clearTimeout(activityTimeout);activityTimeout=null;load();});
onMounted(()=>{
  load();poll=setInterval(load,30000);
  for(const type of ['pointerdown','keydown','wheel'])window.addEventListener(type,active,{passive:true});
  document.addEventListener('visibilitychange',load);window.addEventListener('pageshow',load);
  navigator.serviceWorker?.addEventListener('message',push);
});
onBeforeRouteLeave(()=>!busy.value && !restBusy.value);onBeforeRouteUpdate(()=>!busy.value && !restBusy.value);
onBeforeUnmount(()=>{
  readSerial++;controller?.abort();clearInterval(poll);clearTimeout(activityTimeout);
  for(const type of ['pointerdown','keydown','wheel'])window.removeEventListener(type,active);
  document.removeEventListener('visibilitychange',load);window.removeEventListener('pageshow',load);navigator.serviceWorker?.removeEventListener('message',push);
});
</script>
