<template>
  <div class="contents">
    <div v-if="notice" role="status" class="fixed top-3 left-3 right-3 sm:left-auto sm:max-w-md z-50 rounded-2xl bg-amber-50 dark:bg-amber-950 border border-amber-300 dark:border-amber-700 p-4 text-sm text-amber-900 dark:text-amber-100 shadow-lg">
      <p>{{ notice }}</p><button type="button" class="ui-button-secondary mt-2" @click="dismiss">知道了</button>
    </div>
    <TimerReminderSettings v-if="open" :child-id="childId" @close="$emit('close')" @busy="busy=$event" />
  </div>
</template>
<script setup>
import {ref,onMounted,onBeforeUnmount,watch} from 'vue';
import {onBeforeRouteLeave,onBeforeRouteUpdate} from 'vue-router';
import TimerReminderSettings from './TimerReminderSettings.vue';
import {useRunningTimerStore} from '../stores/runningTimer';
import {getDataGeneration,getToken} from '../utils/session';
import {useAsyncScope} from '../composables/useAsyncScope';
import {playRestEnd} from '../utils/sound';
import api from '../api/client';
const props=defineProps({childId:String,open:Boolean});
const emit=defineEmits(['close']);
const store=useRunningTimerStore(),notice=ref(''),busy=ref(false);
let poll,activityTimeout,lastSent=0,controller,readSerial=0,lastStop=0,lastReminder=0,pendingStop=0;
const stopKey=id=>`taskie_timer_stop_seen_${id}`;
const seenStop=id=>{try{return Number(localStorage.getItem(stopKey(id))) || 0;}catch{return 0;}};
function dismiss(){
  if(pendingStop){try{localStorage.setItem(stopKey(props.childId),String(pendingStop));}catch{} pendingStop=0;}
  notice.value='';
}
async function remind(current){
  const played=await playRestEnd({soft:true,current});
  if(current() && !played)notice.value+=' 声音未能启动，可在计时提醒设置中试听并解锁声音。';
}
const {capture}=useAsyncScope(()=>[props.childId],()=>{notice.value='';lastStop=0;lastReminder=0;pendingStop=0;emit('close');});
function applyStatus(result,current){
  if(!result || !current())return;
  if(result.stopped_at && result.stopped_at!==lastStop && result.stopped_at!==seenStop(props.childId)){
    lastStop=result.stopped_at;pendingStop=result.stopped_at;
    notice.value='连续两小时无操作，本次作业计时已自动结束，用时已保存；任务仍待完成。';store.refresh(props.childId);
  }
  if(result.last_reminder_at && result.last_reminder_at!==lastReminder && result.server_now-result.last_reminder_at<120000){
    lastReminder=result.last_reminder_at;notice.value='已计时 30 分钟，请确认仍在学习，或暂停休息一下。';remind(current);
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
  if(data.event==='timer-reminder' && data.at!==lastReminder){lastReminder=data.at;notice.value='已计时 30 分钟，请确认仍在学习，或暂停休息一下。';remind(capture());}
  else if(data.event==='idle-stop')load();
};
watch(()=>props.childId,()=>{clearTimeout(activityTimeout);activityTimeout=null;load();});
onMounted(()=>{
  load();poll=setInterval(load,30000);
  for(const type of ['pointerdown','keydown','wheel'])window.addEventListener(type,active,{passive:true});
  document.addEventListener('visibilitychange',load);window.addEventListener('pageshow',load);
  navigator.serviceWorker?.addEventListener('message',push);
});
onBeforeRouteLeave(()=>!busy.value);onBeforeRouteUpdate(()=>!busy.value);
onBeforeUnmount(()=>{
  readSerial++;controller?.abort();clearInterval(poll);clearTimeout(activityTimeout);
  for(const type of ['pointerdown','keydown','wheel'])window.removeEventListener(type,active);
  document.removeEventListener('visibilitychange',load);window.removeEventListener('pageshow',load);navigator.serviceWorker?.removeEventListener('message',push);
});
</script>
