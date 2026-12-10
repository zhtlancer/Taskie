<template>
  <UiDialog title="计时提醒设置" :busy="saving" @close="$emit('close')">
    <div class="space-y-4 text-sm">
      <p>正在计时的普通作业和课程作业，每 30 分钟提醒一次。连续两小时没有在 Taskie 操作时，服务器自动停止计时并保存用时，任务仍待完成。其他设备对同一孩子的操作也算活跃。</p>
      <p>系统通知需要 HTTPS、通知授权及网络连接；iPad 请先添加到主屏幕再打开。亮屏和声音由系统通知设置决定，网页不能强制开启。</p>
      <p>此开关仅控制当前设备对这位孩子的系统提醒；暂停、结束作业计时后停止周期提醒。通知不包含作业内容。休息提醒音在“休息一下”中单独设置。</p>
      <section aria-label="本设备通知状态" class="space-y-2 rounded-2xl bg-slate-50 dark:bg-slate-800 p-4" :aria-busy="checking">
        <p data-push-permission>浏览器授权：{{ permissionLabel }}</p>
        <p data-push-state class="font-bold">{{ stateLabel }}</p>
        <p v-if="permission==='denied'" class="text-xs">通知已被浏览器或系统阻止，请先在设备设置中允许通知，再回来刷新状态。</p>
        <p v-else-if="expired" class="text-xs">订阅已失效或未同步，请重新开启本设备系统通知。</p>
        <button type="button" class="ui-button-secondary" :disabled="saving || checking || !supported" @click="prepare">刷新通知状态</button>
      </section>
      <p v-if="notice" role="status" class="break-words">{{ notice }}</p>
      <p v-if="error" role="alert" class="text-rose-600 dark:text-rose-300 break-words">{{ error }}</p>
      <button type="button" :disabled="saving || checking || !ready || permission==='denied' || active" class="ui-button-primary w-full" @click="enable">{{ saving ? '正在处理…' : '开启本设备系统通知' }}</button>
      <button type="button" :disabled="saving || checking || !supported || !endpoint || serverState==='off'" class="ui-button-secondary w-full" @click="disable">关闭本设备对此孩子的通知</button>
      <button type="button" class="ui-button-secondary w-full" @click="testSound">试听轻声提醒</button>
    </div>
  </UiDialog>
</template>
<script setup>
import {ref,computed,onMounted,onBeforeUnmount} from 'vue';
import UiDialog from './UiDialog.vue';
import {getDataGeneration} from '../utils/session';
import {useAsyncScope} from '../composables/useAsyncScope';
import {playRestEnd} from '../utils/sound';
import api from '../api/client';
const props=defineProps({childId:String});
const emit=defineEmits(['close','busy']);
const saving=ref(false),notice=ref(''),error=ref(''),ready=ref(false);
const checking=ref(false),permission=ref('default'),serverState=ref('unknown'),endpoint=ref(''),enabledBefore=ref(false);
let registration,publicKey,generation=getDataGeneration(),serial=0,controller;
const supported=globalThis.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
if(!supported)notice.value='当前环境不支持系统推送，请使用 HTTPS 和支持推送的浏览器；iPad 需从主屏幕打开。';
const {capture}=useAsyncScope(()=>[props.childId],()=>emit('close'));
const intentKey=()=>`taskie_push_enabled_${props.childId}`;
function remember(enabled){enabledBefore.value=enabled;try{localStorage.setItem(intentKey(),String(enabled));}catch{}}
try{enabledBefore.value=localStorage.getItem(intentKey())==='true';}catch{}
const active=computed(()=>permission.value==='granted' && Boolean(endpoint.value) && serverState.value==='active');
const expired=computed(()=>!checking.value && (serverState.value==='expired' || (enabledBefore.value && serverState.value==='off')));
const permissionLabel=computed(()=>!supported?'当前环境不支持':({granted:'已允许',denied:'已阻止',default:'尚未授权'})[permission.value] || '未知');
const stateLabel=computed(()=>!supported?'系统通知不可用':checking.value?'正在检查通知状态…':serverState.value==='unknown'?'通知状态未确认，请刷新重试':permission.value==='denied'?'系统通知被阻止':active.value?'当前设备对此孩子：已开启':expired.value?'当前设备对此孩子：订阅已失效，请重新开启':'当前设备对此孩子：未开启');
const keyBytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),char=>char.charCodeAt(0));
async function readState(current,request){
  const sub=await registration.pushManager.getSubscription();
  const result=sub ? await api.getPushSubscriptionStatus(props.childId,sub.endpoint,controller.signal) : {status:'off'};
  if(!current() || request!==serial)return;
  permission.value=Notification.permission;endpoint.value=sub?.endpoint || '';serverState.value=result.status;
  if(result.status==='active')remember(true);
}
async function prepare(){
  if(!supported || saving.value || checking.value)return;
  const current=capture(),request=++serial;error.value='';notice.value='';ready.value=false;checking.value=true;serverState.value='unknown';
  permission.value=Notification.permission;controller?.abort();controller=new AbortController();
  try{
    await navigator.serviceWorker.register('/sw.js');registration=await navigator.serviceWorker.ready;
    const data=await api.getPushKey(props.childId);
    if(!current() || request!==serial)return;
    generation ||= getDataGeneration();publicKey=keyBytes(data.public_key);ready.value=true;if(data.delivery_error)notice.value=data.delivery_error;
    await readState(current,request);
  }catch(err){if(current() && request===serial && err?.code!=='ERR_CANCELED')error.value=err?.message || String(err);}
  finally{if(current() && request===serial)checking.value=false;}
}
const refreshVisible=()=>{if(!document.hidden)prepare();};
onMounted(()=>{prepare();window.addEventListener('focus',refreshVisible);document.addEventListener('visibilitychange',refreshVisible);});
async function enable(){
  if(saving.value || checking.value || !ready.value || permission.value==='denied' || active.value)return;
  // Safari needs subscribe() directly in the gesture. Prepare the worker/key
  // beforehand; the subscription itself asks for notification permission.
  const current=capture();saving.value=true;emit('busy',true);error.value='';notice.value='';
  try{
    // No await precedes subscribe: permission must be requested inside the tap.
    const subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKey});
    if(!current())return;
    await api.subscribePush(props.childId,subscription.toJSON(),generation || getDataGeneration());
    if(!current())return;
    remember(true);serverState.value='unknown';controller?.abort();controller=new AbortController();await readState(current,serial);
    if(current())notice.value='系统通知已开启。请在 iPad 通知设置中允许锁屏显示和声音；专注模式可能延后提醒。';
  }catch(err){if(current()){permission.value=Notification.permission;error.value=err?.message || String(err);}}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
async function disable(){
  if(saving.value || checking.value || !supported)return;
  const current=capture();saving.value=true;emit('busy',true);error.value='';notice.value='';
  try{
    const subscription=await registration?.pushManager.getSubscription();
    if(!current())return;
    if(subscription)await api.unsubscribePush(props.childId,subscription.endpoint,generation || getDataGeneration());
    if(!current())return;
    remember(false);serverState.value='unknown';controller?.abort();controller=new AbortController();await readState(current,serial);
    if(current())notice.value='当前设备对此孩子的系统通知已关闭。';
  }catch(err){if(current() && err?.code!=='ERR_CANCELED')error.value=err?.message || String(err);}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
async function testSound(){notice.value=await playRestEnd({soft:true,current:capture()})?'轻声提醒已播放，请确认设备音量。':'未能播放，请再次点击并检查设备声音设置。';}
onBeforeUnmount(()=>{serial++;controller?.abort();window.removeEventListener('focus',refreshVisible);document.removeEventListener('visibilitychange',refreshVisible);emit('busy',false);});
</script>
