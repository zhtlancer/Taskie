// Build first. Use real HTTP and an isolated database for history-to-practice flows.
const assert=require('node:assert/strict');
const path=require('node:path');
const {createTestApp,cleanupTestApp,familyInstant}=require('../backend/test/helper');
const {getTodayDate,shiftDate}=require('../backend/src/utils/date');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
async function main(){
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,release=()=>{},serial=0;const id=()=>`history-collect-browser-${++serial}`,errors=[];
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,charactersService:chars,englishWordsService:words,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
    const today=getTodayDate(),past=shiftDate(today,-10);
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]){
      const child=childrenService.createChild({name:`历史收集${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const zh=['云','山','雨','花','天'].map(char=>chars.createCharacter({child_id:child.id,char}));
      const en=['May','June'].map(word=>words.createWord({child_id:child.id,word,definition_zh:'月份',strict_case:true}));
      const add=(entry,language='zh',skill='write')=>practice.add(child.id,language,entry.id,{skills:[skill],request_id:id()},actor);
      const start=(language='zh',skill='write')=>practice.start(child.id,language,{skill,request_id:id()},actor);
      const answer=(test,correct=false)=>tests.answer(test.id,test.items[0].id,{request_id:id(),...(test.language==='en'?{typed_answer:correct?test.items[0].text:'bad'}:{result:correct?'correct':'wrong'})},actor);
      const backdate=(test,date)=>{
        const instant=familyInstant(date,'09:00:00');
        c.db.prepare('UPDATE word_tests SET created_at=?,completed_at=? WHERE id=?').run(instant,instant,test.id);
        c.db.prepare('UPDATE word_test_items SET answered_at=? WHERE test_id=?').run(instant,test.id);
        c.db.prepare('UPDATE word_practice_sessions SET completed_at=?,earned_date=? WHERE test_id=?').run(instant,date,test.id);
        c.db.prepare('UPDATE word_practice_queue SET queued_date=?,created_at=? WHERE test_id=?').run(date,instant,test.id);
        c.db.prepare('UPDATE point_logs SET earned_at=?,activity_date=? WHERE id=(SELECT point_log_id FROM word_practice_sessions WHERE test_id=?)').run(instant,date,test.id);
      };
      const old=[];
      for(const entry of [...zh,...en]){const language=entry.word?'en':'zh',skill=entry.char==='雨'?'recognize':'write';add(entry,language,skill);const test=start(language,skill);answer(test);backdate(test,past);old.push(test);}
      const retry=tests.retryWrong(old[0].id,{request_id:id()},actor);answer(retry,true);backdate(retry,shiftDate(today,-1));
      add(zh[1]);start();add(zh[4]); // An ongoing skill and a separate pending skill.
      add(en[0],'en');answer(start('en')); // Today's answered item is not added twice.
      c.db.prepare("UPDATE characters SET char='草' WHERE id=?").run(zh[3].id);
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await context.addInitScript(({child,role,token,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,role,token,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',err=>errors.push(err.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        const url=`${base}/child/${child.id}/word-study?language=zh#today-practice`;
        await page.goto(url,{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'查看加练历史',exact:true}).click();
        const history=page.getByRole('dialog',{name:'加练历史',exact:true}),modal=page.getByRole('dialog',{name:'核对历史字词加练',exact:true});
        await history.locator('[data-practice-history-report]').waitFor();
        await history.getByLabel('开始日期',{exact:true}).fill(past);await history.getByLabel('结束日期',{exact:true}).fill(past);
        await history.getByLabel('历史语言筛选',{exact:true}).selectOption('all');await history.getByRole('button',{name:'查询加练历史',exact:true}).click();
        await history.getByText('末次仍薄弱 7 项',{exact:true}).waitFor();await history.getByText(/此后加练：独立完成/).waitFor();
        // A single-item entry can inspect then leave without changing the queue.
        await history.getByRole('button',{name:'将雨的认读加入今日加练',exact:true}).click();
        await modal.getByText('本次选中 1 项技能，可新增 1 项；异常 0 项，其余已在清单或今日已练。',{exact:true}).waitFor();
        await page.keyboard.press('Escape');await modal.waitFor({state:'detached'});await history.waitFor();
        assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden');
        // Full-page selection includes both languages, existing states and a renamed entry.
        await history.getByRole('button',{name:'全选本页薄弱项',exact:true}).click();
        await history.getByRole('button',{name:'核对并加入今日加练（7 项）',exact:true}).click();
        await modal.getByText('本次选中 7 项技能，可新增 3 项；异常 1 项，其余已在清单或今日已练。',{exact:true}).waitFor();
        await modal.getByText('已在待练清单',{exact:true}).waitFor();await modal.getByText('已在练习中',{exact:true}).waitFor();await modal.getByText('今日已练，不重复加入',{exact:true}).waitFor();
        await modal.getByText(/原词条已改名/).waitFor();await modal.getByText(/此后加练：独立完成/).waitFor();
        const consent=modal.getByRole('checkbox',{name:'跳过上述异常词条，仅加入可新增项；异常词条稍后重新查询确认',exact:true});
        const confirm=modal.getByRole('button',{name:'确认新增 3 项加练技能',exact:true});assert.equal(await confirm.isDisabled(),true);await consent.check();
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        await modal.screenshot({path:`/tmp/taskie-history-collect-${role}-${width}.png`});
        const fits=await modal.evaluate(el=>({w:el.clientWidth,s:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(e=>e.getBoundingClientRect().height)}));
        assert.ok(fits.s<=fits.w+1,JSON.stringify(fits));assert.ok(fits.buttons.every(h=>h>=44));
        // Another device changes the collection after preview. No partial collect is accepted.
        add(en[1],'en');await confirm.click();await modal.getByRole('alert').filter({hasText:'清单已变化'}).waitFor();
        assert.equal(c.db.prepare("SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND language='zh' AND test_id IS NULL").get(child.id).n,1);
        await modal.getByRole('button',{name:'重新检查所选字词',exact:true}).click();
        await modal.getByText('本次选中 7 项技能，可新增 2 项；异常 1 项，其余已在清单或今日已练。',{exact:true}).waitFor();assert.equal(await consent.isChecked(),false);await consent.check();
        // Lose the response after committing. Retry via a reopened draft must not
        // re-add a row manually removed after that successful server write.
        let arrived;const ready=new Promise(resolve=>arrived=resolve),gate=new Promise(resolve=>release=resolve);let lose=true;
        await page.route('**/word-practice-history/collect',async route=>{if(!lose)return route.continue();lose=false;const response=await route.fetch();assert.equal(response.status(),200);arrived();await gate;await route.abort('failed');});
        await modal.getByRole('button',{name:'确认新增 2 项加练技能',exact:true}).click();await ready;
        assert.equal(await modal.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);assert.equal(await history.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);
        await page.evaluate(async path=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(path);},`/child/${child.id}/history`);
        assert.ok(new URL(page.url()).pathname.endsWith('/word-study'),'route changes stay blocked during the collect write');
        await page.keyboard.press('Escape');await modal.waitFor();release();await modal.getByRole('button',{name:'按原内容重试',exact:true}).waitFor();
        const queue=c.db.prepare("SELECT id FROM word_practice_queue WHERE child_id=? AND character_id=? AND skill='write' AND test_id IS NULL").get(child.id,zh[0].id);assert.ok(queue);practice.remove(child.id,queue.id,actor);
        await modal.getByRole('button',{name:'关闭',exact:true}).click();await modal.waitFor({state:'detached'});
        await history.getByRole('button',{name:'核对并加入今日加练（7 项）',exact:true}).click();
        await modal.getByRole('button',{name:'恢复草稿',exact:true}).click();await modal.getByRole('button',{name:'按原内容重试',exact:true}).click();
        await modal.getByText(/此前这次收集已保存/).waitFor();assert.equal(c.db.prepare("SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND character_id=? AND test_id IS NULL").get(child.id,zh[0].id).n,0);
        await modal.getByRole('button',{name:'去语文今日加练',exact:true}).click();await history.waitFor({state:'detached'});
        await page.waitForURL(url=>url.pathname.endsWith('/word-study') && url.hash==='#today-practice');
        await page.locator('[data-practice-queue]').getByText('雨 · 待练',{exact:true}).waitFor();assert.equal(await page.evaluate(()=>document.body.style.overflow),'');
        if(width===320){
          await page.getByRole('button',{name:'查看加练历史',exact:true}).click();await history.locator('[data-practice-history-report]').waitFor();
          await history.getByLabel('开始日期',{exact:true}).fill(past);await history.getByLabel('结束日期',{exact:true}).fill(past);await history.getByRole('button',{name:'查询加练历史',exact:true}).click();
          await history.getByText('末次仍薄弱 5 项',{exact:true}).waitFor();
          let previewArrived;const previewReady=new Promise(resolve=>previewArrived=resolve),previewGate=new Promise(resolve=>release=resolve);
          await page.route('**/word-practice-history/collect-preview',async route=>{const response=await route.fetch();previewArrived();await previewGate;try{await route.fulfill({response});}catch{}});
          await history.getByRole('button',{name:'将雨的认读加入今日加练',exact:true}).click();await previewReady;
          await page.evaluate(()=>{sessionStorage.removeItem('taskie_child_token');window.dispatchEvent(new Event('taskie:session-changed'));});release();
          await modal.waitFor({state:'detached'});await history.waitFor({state:'detached'});
          await page.locator('[data-practice-queue]').getByRole('alert').filter({hasText:'请先登录后读取加练清单'}).waitFor();
        }
        console.log(`PASS history collection ${role} ${width} ${theme}: single/batch, later results, skip consent, live conflicts, nested locks, lost-response draft replay, removal preservation, practice navigation`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{release();if(browser)await browser.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
