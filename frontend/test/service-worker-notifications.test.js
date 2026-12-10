import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';

function fixture(windows=[]){
  const handlers={},notifications=[],opened=[];
  const self={location:{origin:'https://taskie.test'},addEventListener:(type,fn)=>handlers[type]=fn,
    registration:{showNotification:async(...args)=>notifications.push(args)},
    clients:{matchAll:async()=>windows,openWindow:async url=>opened.push(url)}};
  runInNewContext(readFileSync(new URL('../public/sw.js',import.meta.url),'utf8'),{self,URL});
  return {notifications,opened,async fire(type,fields){let pending;handlers[type]({...fields,waitUntil:p=>pending=p});await pending;}};
}
const payload={type:'timer-reminder',child_id:'child-a',task_id:'task-a',at:123,title:'作业计时提醒',body:'提醒',url:'/child/child-a/today?study=task-a'};
test('push always shows a notification; only matching visible child pages replace system sound with a page message',async()=>{
  const messages=[];
  const same={url:'https://taskie.test/child/child-a/homework',visibilityState:'visible',postMessage:m=>messages.push(m)};
  const other={url:'https://taskie.test/child/child-b/today',visibilityState:'visible',postMessage:()=>assert.fail('other child must not receive event')};
  const c=fixture([same,other]);await c.fire('push',{data:{json:()=>payload}});
  assert.equal(c.notifications.length,1);assert.equal(c.notifications[0][1].silent,true);
  assert.equal(messages.length,1);assert.equal(messages[0].child_id,'child-a');assert.equal(messages[0].task_id,'task-a');
  const background=fixture([other,{...same,visibilityState:'hidden'}]);
  await background.fire('push',{data:{json:()=>payload}});
  assert.equal(background.notifications[0][1].silent,false);assert.equal(messages.length,1);
  const invalid=fixture();await invalid.fire('push',{data:{json:()=>({type:'unknown'})}});assert.equal(invalid.notifications.length,0);
});
test('notification navigation is restricted to the application origin and push targets stay in the child area',async()=>{
  const c=fixture();await c.fire('push',{data:{json:()=>({...payload,url:'https://evil.test'})}});
  assert.equal(c.notifications[0][1].data.url,'/child/child-a/today');
  let closed=0;
  await c.fire('notificationclick',{notification:{close:()=>closed++,data:{url:'https://evil.test'}}});
  assert.equal(closed,1);assert.equal(c.opened.length,0);
  await c.fire('notificationclick',{notification:{close(){},data:{url:payload.url}}});
  assert.equal(c.opened[0],'https://taskie.test'+payload.url);
  const actions=[],existing=fixture([{url:'https://taskie.test/',navigate:async url=>actions.push(url),focus:async()=>actions.push('focus')}]);
  await existing.fire('notificationclick',{notification:{close(){},data:{url:payload.url}}});
  assert.deepEqual(actions,['https://taskie.test'+payload.url,'focus']);assert.equal(existing.opened.length,0);
});
