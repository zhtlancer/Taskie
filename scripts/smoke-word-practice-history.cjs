// Build first; all records are created in a temporary database and served over real HTTP.
const assert=require('node:assert/strict');
const path=require('node:path');
const {createTestApp,cleanupTestApp,familyInstant}=require('../backend/test/helper');
const {getTodayDate,shiftDate}=require('../backend/src/utils/date');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
async function main(){
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,release=()=>{},serial=0;const id=()=>`history-browser-${++serial}`,errors=[];
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,charactersService:chars,englishWordsService:words,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
    const today=getTodayDate(),past=shiftDate(today,-10);
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]){
      const child=childrenService.createChild({name:`加练历史${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const add=(entry,language='zh',skill='write')=>practice.add(child.id,language,entry.id,{skills:[skill],request_id:id()},actor);
      const start=(language='zh',skill='write',mode='self')=>practice.start(child.id,language,{skill,mode,request_id:id()},actor);
      const answer=(test,index=0,data={result:'wrong'})=>tests.answer(test.id,test.items[index].id,{...data,request_id:id()},actor);
      const entries=[...new Set(Array.from('云山雨风花雪月日水火木土金石天地人上下左右大小多少中'))].map(char=>chars.createCharacter({child_id:child.id,char}));
      assert.equal(entries.length,26);
      let first;
      for(const entry of entries){add(entry);const test=start();answer(test);first ||= test;}
      const retry=tests.retryWrong(first.id,{request_id:id()},actor);answer(retry,0,{result:'correct'});
      add(entries[0],'zh','recognize');add(entries[1],'zh','recognize');const ongoing=start('zh','recognize');answer(ongoing);
      const may=words.createWord({child_id:child.id,word:'May',definition_zh:'五月'}),june=words.createWord({child_id:child.id,word:'June',definition_zh:'六月'});
      add(may,'en');add(june,'en');const ended=start('en','write','parent_dictation');answer(ended,0,{grade:'hesitant'});
      const preview=practice.endPreview(ended.id,actor);practice.end(ended.id,{request_id:id(),remaining_action:'discard',expected_answered_count:1,expected_revision:preview.revision},actor);
      const old=words.createWord({child_id:child.id,word:'Past',definition_zh:'过去'});add(old,'en');const oldTest=start('en');answer(oldTest,0,{typed_answer:'Past'});
      const oldInstant=familyInstant(past,'09:00:00');
      c.db.prepare('UPDATE word_tests SET created_at=?,completed_at=? WHERE id=?').run(oldInstant,oldInstant,oldTest.id);
      c.db.prepare('UPDATE word_test_items SET answered_at=? WHERE test_id=?').run(oldInstant,oldTest.id);
      c.db.prepare('UPDATE word_practice_sessions SET completed_at=?,earned_date=? WHERE test_id=?').run(oldInstant,past,oldTest.id);
      c.db.prepare('UPDATE point_logs SET earned_at=?,activity_date=? WHERE id=(SELECT point_log_id FROM word_practice_sessions WHERE test_id=?)').run(oldInstant,past,oldTest.id);
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await context.addInitScript(({child,role,token,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,role,token,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',err=>errors.push(err.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        const url=`${base}/child/${child.id}/word-study?language=zh#today-practice`;
        await page.goto(url,{waitUntil:'domcontentloaded'});
        let fail=width===820;
        await page.route('**/word-practice-history?*',route=>fail?route.fulfill({status:503,json:{error:'历史读取暂不可用'}}):route.continue());
        await page.getByRole('button',{name:'查看加练历史',exact:true}).click();
        const modal=page.getByRole('dialog',{name:'加练历史',exact:true}),report=modal.locator('[data-practice-history-report]');
        if(fail){await modal.getByRole('alert').filter({hasText:'历史读取暂不可用'}).waitFor();assert.equal(await report.count(),0);fail=false;await modal.getByRole('button',{name:'重新读取当前查询',exact:true}).click();}
        await report.waitFor();await modal.getByLabel('历史语言筛选',{exact:true}).selectOption('all');await modal.getByRole('button',{name:'查询加练历史',exact:true}).click();
        await report.getByText('实际作答 29 次',{exact:true}).waitFor();await report.getByText('练习项目 28 项',{exact:true}).waitFor();
        await report.getByText('当前已完成 27 组 · 提前结束 1 组 · 仍在进行 1 组',{exact:true}).waitFor();
        assert.equal(await report.locator('[data-history-group]').count(),20);assert.equal(await report.locator('[data-history-weak]').count(),20);
        fail=true;await modal.getByRole('button',{name:'下一页分组',exact:true}).click();await modal.getByRole('alert').filter({hasText:'历史读取暂不可用'}).waitFor();
        fail=false;await modal.getByRole('button',{name:'下一页薄弱项',exact:true}).click();await modal.getByText('薄弱项第 2 / 2 页',{exact:true}).waitFor();await modal.getByText('分组第 1 / 2 页',{exact:true}).waitFor();assert.equal(await report.locator('[data-history-weak]').count(),7);assert.equal(await report.locator('[data-history-group]').count(),20);
        fail=true;await modal.getByLabel('历史语言筛选',{exact:true}).selectOption('en');await modal.getByRole('button',{name:'查询加练历史',exact:true}).click();await modal.getByRole('alert').filter({hasText:'历史读取暂不可用'}).waitFor();
        fail=false;await modal.getByLabel('历史语言筛选',{exact:true}).selectOption('all');await modal.getByRole('button',{name:'下一页分组',exact:true}).click();await modal.getByText('分组第 2 / 2 页',{exact:true}).waitFor();await modal.getByText('薄弱项第 2 / 2 页',{exact:true}).waitFor();assert.equal(await report.locator('[data-history-group]').count(),9);assert.equal(await report.locator('[data-history-weak]').count(),7);
        await modal.getByLabel('历史语言筛选',{exact:true}).selectOption('en');await modal.getByLabel('历史技能筛选',{exact:true}).selectOption('write');
        await modal.getByText(/筛选条件已修改/).waitFor();await report.getByText('实际作答 29 次',{exact:true}).waitFor();
        await modal.getByRole('button',{name:'查询加练历史',exact:true}).click();await report.getByText('实际作答 1 次',{exact:true}).waitFor();
        await report.getByText('当前已完成 0 组 · 提前结束 1 组 · 仍在进行 0 组',{exact:true}).waitFor();
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        await modal.screenshot({path:`/tmp/taskie-practice-history-${role}-${width}.png`});
        const fit=await modal.evaluate(el=>{const box=el.getBoundingClientRect();return {w:el.clientWidth,s:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(e=>e.getBoundingClientRect().height),dates:[...el.querySelectorAll('input[type=date]')].map(e=>{const r=e.getBoundingClientRect();return r.left>=box.left && r.right<=box.right+1;})};});assert.ok(fit.s<=fit.w+1,JSON.stringify(fit));assert.ok(fit.buttons.every(h=>h>=44));assert.ok(fit.dates.every(Boolean));
        await modal.getByLabel('开始日期',{exact:true}).fill(today);await modal.getByLabel('结束日期',{exact:true}).fill(shiftDate(today,-1));await modal.getByRole('button',{name:'查询加练历史',exact:true}).click();
        await modal.getByRole('alert').filter({hasText:'结束日期不能早于开始日期'}).waitFor();await report.getByText('实际作答 1 次',{exact:true}).waitFor();
        await modal.getByLabel('开始日期',{exact:true}).fill(past);await modal.getByLabel('结束日期',{exact:true}).fill(past);await modal.getByRole('button',{name:'查询加练历史',exact:true}).click();
        await report.getByText('当前已完成 1 组 · 提前结束 0 组 · 仍在进行 0 组',{exact:true}).waitFor();assert.equal(await report.locator('[data-history-weak]').count(),0);
        fail=true;await modal.getByRole('button',{name:'近 7 天',exact:true}).click();await modal.getByRole('alert').filter({hasText:'历史读取暂不可用'}).waitFor();await report.getByText('当前已完成 1 组 · 提前结束 0 组 · 仍在进行 0 组',{exact:true}).waitFor();
        fail=false;await modal.getByRole('button',{name:'重新读取当前查询',exact:true}).click();await report.getByText('当前已完成 0 组 · 提前结束 1 组 · 仍在进行 0 组',{exact:true}).waitFor();
        await report.locator(`[data-history-group="${ended.id}"]`).getByRole('link',{name:'查看本组题目与处理结果 →',exact:true}).click();await page.waitForURL(url=>url.pathname.endsWith('/word-test'));
        await page.getByRole('region',{name:'提前结束结果',exact:true}).getByText('June · 不再安排',{exact:true}).waitFor();assert.equal(await modal.count(),0);
        if(width===320){
          await page.goto(url,{waitUntil:'domcontentloaded'});await page.getByRole('button',{name:'查看加练历史',exact:true}).click();await report.waitFor();
          let arrived;const ready=new Promise(resolve=>arrived=resolve),gate=new Promise(resolve=>release=resolve);
          await page.route('**/word-practice-history?*',async route=>{const response=await route.fetch();arrived();await gate;try{await route.fulfill({response});}catch{}});
          await modal.getByRole('button',{name:'近 30 天',exact:true}).click();await ready;
          await page.evaluate(()=>{sessionStorage.removeItem('taskie_child_token');window.dispatchEvent(new Event('taskie:session-changed'));});release();await modal.waitFor({state:'detached'});
          await page.locator('[data-practice-queue]').getByRole('alert').filter({hasText:'请先登录后读取加练清单'}).waitFor();
        }
        console.log(`PASS practice history ${role} ${width} ${theme}: actual-day counts, filters, group/weak pagination, dirty/error separation, old dates, ended detail, scope cancellation, date layout`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{release();if(browser)await browser.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
