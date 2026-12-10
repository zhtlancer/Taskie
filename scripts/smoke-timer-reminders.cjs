// Build first. Browser API grants are simulated; app/API/database interactions are real.
const assert=require('node:assert/strict'),path=require('node:path');
const {createTestApp,cleanupTestApp}=require('../backend/test/helper');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
const webpush=require('../backend/node_modules/web-push');
async function main(){
  const sent=[],c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist'),pushSend:async(...args)=>sent.push(args)});
  let browser;const errors=[];
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    for(const [width,theme]of [[390,'light'],[820,'dark'],[1180,'light'],[320,'dark']]){
      const {childrenService,tasksService,timersService,taskStudyService,timerAttentionService:attention}=c.app.services;
      const child=childrenService.createChild({name:`提醒${width}`}),task=tasksService.createAdhocTask(child.id,{title:'提醒作业',subject:'数学',track_time:true});taskStudyService.start(task.id);
      const token=c.app.jwt.sign({role:'child',child_id:child.id,epoch:c.app.sessionEpoch()});
      const subscription={endpoint:`https://web.push.apple.com/browser-${width}`,keys:{p256dh:webpush.generateVAPIDKeys().publicKey,auth:Buffer.alloc(16,3).toString('base64url')}};
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},hasTouch:true,colorScheme:theme,serviceWorkers:'block'});
      try{
        await context.addInitScript(({token,theme,subscription})=>{
          sessionStorage.setItem('taskie_child_token',token);localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');
          window.__wakeLocks=[];Object.defineProperty(navigator,'wakeLock',{value:{request:async()=>{
            const lock=new EventTarget();lock.released=false;lock.release=async()=>{lock.released=true;lock.dispatchEvent(new Event('release'));};window.__wakeLocks.push(lock);return lock;
          }}});
          window.__audioBlocked=false;window.__notes=0;
          const param={setValueAtTime(){},linearRampToValueAtTime(){},exponentialRampToValueAtTime(){}};
          class Audio{
            constructor(){this.state='running';this.currentTime=0;this.destination={};window.__audio=this;}
            async resume(){if(window.__audioBlocked)throw new Error('test interrupted');this.state='running';}
            createOscillator(){return {frequency:param,connect(){},start(){window.__notes++;},stop(){}};}
            createGain(){return {gain:param,connect(){}};}
          }
          window.AudioContext=Audio;
          window.__pushPermission='default';window.__hasSubscription=false;
          Object.defineProperty(Notification,'permission',{configurable:true,get:()=>window.__pushPermission});
          const sub={...subscription,toJSON(){return subscription;}};
          const reg={pushManager:{subscribe:async()=>{window.__subGesture=navigator.userActivation.isActive;window.__pushPermission='granted';window.__hasSubscription=true;return sub;},getSubscription:async()=>window.__hasSubscription?sub:null}};
          navigator.serviceWorker.register=async()=>reg;navigator.serviceWorker.getRegistration=async()=>reg;
          Object.defineProperty(navigator.serviceWorker,'ready',{value:Promise.resolve(reg)});
        },{token,theme,subscription});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',e=>errors.push(e.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await page.clock.install();await page.goto(`${base}/child/${child.id}/homework`,{waitUntil:'domcontentloaded'});
        if(width<1024)await page.getByRole('button',{name:'更多学习功能',exact:true}).click();
        await page.getByRole('button',{name:'计时提醒设置',exact:true}).click();
        const settings=page.getByRole('dialog',{name:'计时提醒设置',exact:true});
        await settings.locator('[data-push-state]').filter({hasText:'未开启'}).waitFor();
        await settings.getByRole('button',{name:'开启本设备系统通知',exact:true}).click();
        await settings.getByText(/系统通知已开启/).waitFor();assert.equal(await page.evaluate(()=>window.__subGesture),true);
        assert.equal(c.app.pushService.state.subscriptions.filter(row=>row.child_id===child.id).length,1);
        await settings.locator('[data-push-permission]').filter({hasText:'已允许'}).waitFor();
        await settings.locator('[data-push-state]').filter({hasText:'已开启'}).waitFor();
        await settings.getByRole('button',{name:'试听轻声提醒',exact:true}).click();await settings.getByText(/轻声提醒已播放/).waitFor();
        assert.ok(await page.evaluate(()=>window.__notes>=6));
        const fit=await settings.evaluate(el=>({w:el.clientWidth,s:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(e=>e.getBoundingClientRect().height)}));assert.ok(fit.s<=fit.w+1);assert.ok(fit.buttons.every(h=>h>=44));
        await settings.screenshot({path:`/tmp/taskie-timer-settings-${width}-${theme}.png`});
        await settings.getByRole('button',{name:'关闭本设备对此孩子的通知',exact:true}).click();await settings.getByText(/系统通知已关闭/).waitFor();
        assert.equal(c.app.pushService.state.subscriptions.filter(row=>row.child_id===child.id).length,0);
        await settings.locator('[data-push-state]').filter({hasText:'未开启'}).waitFor();
        await settings.getByRole('button',{name:'开启本设备系统通知',exact:true}).click();await settings.getByText(/系统通知已开启/).waitFor();
        if(width===390){
          await page.keyboard.press('Escape');await page.getByRole('button',{name:'更多学习功能',exact:true}).click();await page.getByRole('button',{name:'计时提醒设置',exact:true}).click();
          await settings.locator('[data-push-state]').filter({hasText:'已开启'}).waitFor();
          c.app.pushService.state.subscriptions=c.app.pushService.state.subscriptions.filter(row=>row.child_id!==child.id);c.app.pushService.save();
          await settings.getByRole('button',{name:'刷新通知状态',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'订阅已失效'}).waitFor();
          await settings.getByRole('button',{name:'开启本设备系统通知',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'已开启'}).waitFor();
          await page.evaluate(()=>window.__pushPermission='denied');
          await settings.getByRole('button',{name:'刷新通知状态',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'被阻止'}).waitFor();
          assert.equal(await settings.getByRole('button',{name:'开启本设备系统通知',exact:true}).isDisabled(),true);
          await page.evaluate(()=>window.__pushPermission='granted');
          await settings.getByRole('button',{name:'刷新通知状态',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'已开启'}).waitFor();
          const statusUrl=`**/api/children/${child.id}/push-subscription/status`;
          await page.route(statusUrl,r=>r.fulfill({status:503,json:{error:'状态读取失败'}}),{times:1});
          await settings.getByRole('button',{name:'刷新通知状态',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'未确认'}).waitFor();await settings.getByRole('alert').filter({hasText:'状态读取失败'}).waitFor();
          await settings.getByRole('button',{name:'刷新通知状态',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'已开启'}).waitFor();
          await page.route(statusUrl,r=>r.fulfill({status:503,json:{error:'关闭后状态读取失败'}}),{times:1});
          await settings.getByRole('button',{name:'关闭本设备对此孩子的通知',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'未确认'}).waitFor();await settings.getByRole('alert').filter({hasText:'关闭后状态读取失败'}).waitFor();
          await settings.getByRole('button',{name:'刷新通知状态',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'未开启'}).waitFor();
          await settings.getByRole('button',{name:'开启本设备系统通知',exact:true}).click();await settings.locator('[data-push-state]').filter({hasText:'已开启'}).waitFor();
        }
        await page.keyboard.press('Escape');
        const running=page.getByRole('region',{name:'正在计时',exact:true});
        await running.getByRole('button').first().click();
        const study=page.getByRole('dialog',{name:'分次学习',exact:true});
        const draft=study.getByPlaceholder(/例如：写完第一部分/);await draft.fill('提醒前未保存的进展');
        const hourAgo=new Date(Date.now()-3600000).toISOString();
        c.db.prepare('UPDATE homework_sessions SET timer_started_at=?,started_at=? WHERE task_id=? AND ended_at IS NULL').run(hourAgo,hourAgo,task.id);
        attention.sync(child.id);
        // Trigger after editing: status reads while opening the study route must
        // not deliver the reminder before the draft has been focused and typed.
        c.db.prepare('UPDATE timer_attention SET next_reminder_at=? WHERE child_id=?').run(Date.now()-1,child.id);
        const event=attention.due().find(e=>e.child_id===child.id && e.type==='timer-reminder');assert.ok(event);await c.app.pushService.notify(event);assert.equal(JSON.parse(sent.at(-1)[1]).type,'timer-reminder');
        const dispatch=event=>page.evaluate(event=>navigator.serviceWorker.dispatchEvent(new MessageEvent('message',{data:{type:'taskie-timer-event',event:event.type,child_id:event.child_id,task_id:event.task_id,at:event.at}})),event);
        await dispatch(event);
        const reminder=page.getByRole('dialog',{name:'学习休息提醒',exact:true});await reminder.waitFor();
        assert.equal(await reminder.locator('[data-reminder-task]').innerText(),'数学 · 提醒作业');
        assert.match(await reminder.locator('[data-reminder-duration]').innerText(),/1 小时/);
        const contrast=await reminder.locator('[data-reminder-task]').evaluate(el=>{
          const luminance=color=>{const rgb=color.match(/[\d.]+/g).slice(0,3).map(n=>{const v=Number(n)/255;return v<=0.04045?v/12.92:((v+0.055)/1.055)**2.4;});return rgb[0]*0.2126+rgb[1]*0.7152+rgb[2]*0.0722;};
          const text=luminance(getComputedStyle(el).color),background=luminance(getComputedStyle(el.parentElement).backgroundColor);
          return (Math.max(text,background)+0.05)/(Math.min(text,background)+0.05);
        });assert.ok(contrast>=4.5,'task detail text must remain readable in both themes');
        const rect=await reminder.boundingBox(),viewport=page.viewportSize();
        assert.ok(Math.abs(rect.x+rect.width/2-viewport.width/2)<=2,'reminder horizontally centered');
        assert.ok(Math.abs(rect.y+rect.height/2-viewport.height/2)<=2,'reminder vertically centered on phones and tablets');
        assert.ok(await reminder.evaluate(el=>{const r=el.getBoundingClientRect();return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));}),'reminder above study dialog');
        await page.waitForFunction(()=>[...document.querySelectorAll('[role=dialog]')].some(el=>el.textContent.includes('学习休息提醒') && el.contains(document.activeElement)));
        assert.equal(timersService.running(child.id)?.id,task.id,'opening reminder keeps timing');
        await page.screenshot({path:`/tmp/taskie-timer-centered-${width}-${theme}.png`});
        await reminder.getByRole('button',{name:'继续学习',exact:true}).click();await reminder.waitFor({state:'detached'});
        assert.equal(await draft.inputValue(),'提醒前未保存的进展');assert.equal(await draft.evaluate(el=>document.activeElement===el),true,'focus returns to draft');
        assert.ok(timersService.running(child.id),'continue does not pause');
        await dispatch(event);assert.equal(await reminder.count(),0,'same push does not reopen');
        await dispatch({...event,task_id:'stale-other-task',at:event.at+1});await page.waitForLoadState('networkidle');assert.equal(await reminder.count(),0,'delayed push for another task does not open or target current timer');
        await dispatch({...event,at:event.at+2});await reminder.waitFor();
        await reminder.getByRole('button',{name:'休息一下',exact:true}).click();
        const picker=page.getByRole('dialog',{name:'☕ 休息一下',exact:true});await picker.getByRole('button',{name:'试听提醒音',exact:true}).click();await picker.getByText(/试听已播放/).waitFor();
        assert.equal(timersService.running(child.id),null,'rest action pauses before choosing a duration');
        assert.equal(await draft.inputValue(),'提醒前未保存的进展','rest action preserves underlying draft');
        await picker.getByRole('button',{name:'5 分钟',exact:true}).click();
        const rest=page.getByRole('dialog',{name:'☕ 休息中',exact:true});await rest.getByText('正在保持屏幕常亮',{exact:true}).waitFor();
        await rest.getByRole('button',{name:'收起',exact:true}).click();assert.equal(await page.evaluate(()=>window.__wakeLocks.at(-1).released),false,'minimizing keeps the active rest awake');
        await study.getByRole('button',{name:'关闭',exact:true}).click();
        await page.evaluate(()=>{window.__audioBlocked=true;window.__audio.state='interrupted';});
        await page.clock.runFor(5*60000+2000);
        const ended=page.getByRole('dialog',{name:'⏰ 休息结束',exact:true});await ended.getByText('提醒音未能启动，请点“重播提醒音”解锁声音。',{exact:true}).waitFor();
        assert.equal(await page.evaluate(()=>window.__wakeLocks.every(lock=>lock.released)),true,'expiry releases wake lock');
        await page.evaluate(()=>window.__audioBlocked=false);await ended.getByRole('button',{name:'重播提醒音',exact:true}).click();await ended.getByText(/已播放提醒/).waitFor();
        await ended.getByRole('button',{name:'知道了',exact:true}).click();
        // Cold-load race: timer-attention arrives before current-timer finishes;
        // taking a rest from the reminder must still pause and open the picker.
        if(width===390){
          taskStudyService.start(task.id);
          c.db.prepare('UPDATE timer_attention SET next_reminder_at=? WHERE child_id=?').run(Date.now()-1,child.id);
          assert.ok(attention.due().find(e=>e.child_id===child.id && e.type==='timer-reminder'));
          let releaseTimer;const timerGate=new Promise(resolve=>releaseTimer=resolve);
          const delayTimer=async route=>{await timerGate;await route.continue();};
          await page.route(`**/api/children/${child.id}/current-timer`,delayTimer);
          try{
            await page.reload({waitUntil:'domcontentloaded'});
            await page.waitForResponse(res=>res.url().includes('/timer-attention'));
            releaseTimer();
            await reminder.waitFor();
            await reminder.getByRole('button',{name:'休息一下',exact:true}).click();
            await picker.waitFor();
            assert.equal(timersService.running(child.id),null,'cold-load reminder rest pauses the running timer');
            await picker.getByRole('button',{name:'关闭',exact:true}).click();
            await picker.waitFor({state:'detached'});
          }finally{releaseTimer();await page.unroute(`**/api/children/${child.id}/current-timer`,delayTimer);}
          // A delayed poll status for another task must not reopen or pause the current task.
          taskStudyService.start(task.id);
          const stalePoll=route=>route.fulfill({status:200,json:{server_now:Date.now(),last_activity_at:Date.now(),next_reminder_at:Date.now()+60000,idle_deadline:Date.now()+7200000,last_reminder_at:Date.now(),reminder_task_id:'stale-poll-task',stopped_at:null,stopped_task_id:null}});
          await page.route(`**/api/children/${child.id}/timer-attention`,stalePoll,{times:1});
          const staleDone=page.waitForResponse(res=>res.url().includes('/timer-attention'));
          await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
          await staleDone;await page.waitForLoadState('networkidle');
          assert.equal(await reminder.count(),0,'delayed poll status for another task does not open reminder');
          assert.equal(timersService.running(child.id)?.id,task.id,'delayed poll status does not pause current task');
        }
        // Start a separate session then simulate the persisted server inactivity deadline.
        taskStudyService.start(task.id);const session=c.db.prepare('SELECT * FROM homework_sessions WHERE task_id=? AND ended_at IS NULL').get(task.id);
        c.db.prepare('UPDATE homework_sessions SET timer_started_at=?,started_at=? WHERE id=?').run(new Date(Date.now()-7200000).toISOString(),new Date(Date.now()-7200000).toISOString(),session.id);
        attention.sync(child.id);c.db.prepare('UPDATE timer_attention SET last_activity_at=? WHERE child_id=?').run(Date.now()-7200000,child.id);
        const before=c.db.prepare('SELECT COUNT(*) n FROM point_logs WHERE child_id=?').get(child.id).n;
        await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
        await page.getByText('连续两小时无操作，本次作业计时已自动结束，用时已保存；任务仍待完成。',{exact:true}).waitFor();
        await page.getByRole('button',{name:'知道了',exact:true}).click();
        await page.reload({waitUntil:'domcontentloaded'});
        await page.waitForLoadState('networkidle');
        assert.equal(await page.getByText('连续两小时无操作，本次作业计时已自动结束，用时已保存；任务仍待完成。',{exact:true}).count(),0,'acknowledged idle-stop notice must not reappear on reload');
        assert.equal(timersService.running(child.id),null);assert.equal(taskStudyService.details(task.id).sessions.length,1);
        assert.equal(c.db.prepare('SELECT is_completed FROM daily_tasks WHERE id=?').get(task.id).is_completed,0);
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM point_logs WHERE child_id=?').get(child.id).n,before);
        console.log(`PASS timer reminders ${width} ${theme}: gesture subscription, revoke, light audio, wake lifecycle, interrupted retry, thirty-minute push and idle save without completion`);
      }finally{await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{if(browser)await browser.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
