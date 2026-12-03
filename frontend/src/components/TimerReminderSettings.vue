<template>
  <UiDialog title="计时提醒设置" :busy="saving" @close="$emit('close')">
    <div class="space-y-4 text-sm">
      <p>正在计时的普通作业和课程作业，每 30 分钟提醒一次。连续两小时没有在 Taskie 操作时，服务器自动停止计时并保存用时，任务仍待完成。其他设备对同一孩子的操作也算活跃。</p>
      <p>系统通知需要 HTTPS、通知授权及网络连接；iPad 请先添加到主屏幕再打开。亮屏和声音由系统通知设置决定，网页不能强制开启。</p>
      <p>此开关仅控制当前设备对这位孩子的系统提醒；暂停、结束作业计时后停止周期提醒。通知不包含作业内容。休息提醒音在“休息一下”中单独设置。</p>
      <p v-if="notice" role="status" class="break-words">{{ notice }}</p>
      <p v-if="error" role="alert" class="text-rose-600 dark:text-rose-300 break-words">{{ error }}</p>
      <button type="button" :disabled="saving || !ready" class="ui-button-primary w-full" @click="enable">{{ saving ? '正在处理…' : '开启本设备系统通知' }}</button>
      <button v-if="supported && !ready" type="button" :disabled="saving" class="ui-button-secondary w-full" @click="prepare">重新准备通知</button>
      <button type="button" :disabled="saving || !supported" class="ui-button-secondary w-full" @click="disable">关闭本设备对此孩子的通知</button>
      <button type="button" class="ui-button-secondary w-full" @click="testSound">试听轻声提醒</button>
    </div>
  </UiDialog>
</template>
<script setup>
import {ref,onMounted,onBeforeUnmount} from 'vue';
import UiDialog from './UiDialog.vue';
import {getDataGeneration} from '../utils/session';
import {useAsyncScope} from '../composables/useAsyncScope';
import {playRestEnd} from '../utils/sound';
import api from '../api/client';
const props=defineProps({childId:String});
const emit=defineEmits(['close','busy']);
const saving=ref(false),notice=ref(''),error=ref(''),ready=ref(false);
let registration,publicKey,generation=getDataGeneration();
const supported=globalThis.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
if(!supported)notice.value='当前环境不支持系统推送，请使用 HTTPS 和支持推送的浏览器；iPad 需从主屏幕打开。';
const {capture}=useAsyncScope(()=>[props.childId],()=>emit('close'));
const keyBytes=value=>Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')),char=>char.charCodeAt(0));
async function prepare(){
  if(!supported)return;
  const current=capture();error.value='';ready.value=false;
  try{
    registration=await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready;
    const data=await api.getPushKey(props.childId);
    if(current()){generation ||= getDataGeneration();publicKey=keyBytes(data.public_key);ready.value=true;if(data.delivery_error)notice.value=data.delivery_error;}
  }catch(err){if(current())error.value=err?.message || String(err);}
}
onMounted(prepare);
async function enable(){
  if(saving.value || !ready.value)return;
  // Safari needs subscribe() directly in the gesture. Prepare the worker/key
  // beforehand; the subscription itself asks for notification permission.
  const subscriptionPromise=registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:publicKey});
  const current=capture();saving.value=true;emit('busy',true);error.value='';
  try{
    const subscription=await subscriptionPromise;
    if(!current())return;
    await api.subscribePush(props.childId,subscription.toJSON(),generation || getDataGeneration());
    if(current())notice.value='系统通知已开启。请在 iPad 通知设置中允许锁屏显示和声音；专注模式可能延后提醒。';
  }catch(err){if(current())error.value=err?.message || String(err);}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
async function disable(){
  if(saving.value || !supported)return;
  const current=capture();saving.value=true;emit('busy',true);error.value='';
  try{
    const registration=await navigator.serviceWorker.getRegistration('/');
    const subscription=await registration?.pushManager.getSubscription();
    if(!current())return;
    if(subscription)await api.unsubscribePush(props.childId,subscription.endpoint,generation || getDataGeneration());
    if(current())notice.value='当前设备对此孩子的系统通知已关闭。';
  }catch(err){if(current())error.value=err?.message || String(err);}
  finally{if(current()){saving.value=false;emit('busy',false);}}
}
async function testSound(){notice.value=await playRestEnd({soft:true,current:capture()})?'轻声提醒已播放，请确认设备音量。':'未能播放，请再次点击并检查设备声音设置。';}
onBeforeUnmount(()=>emit('busy',false));
</script>
