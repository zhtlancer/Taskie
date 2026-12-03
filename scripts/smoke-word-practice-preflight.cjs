// Build first. Isolated SQLite and real HTTP; no family data or external dictionaries.
const assert=require('node:assert/strict');
const path=require('node:path');
const {createTestApp,cleanupTestApp}=require('../backend/test/helper');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
async function main(){
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,release=()=>{},serial=0;const id=()=>`preflight-browser-${++serial}`,errors=[];
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,englishWordsService:words,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]){
      const child=childrenService.createChild({name:`预检${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const word=(word,definition_zh)=>words.createWord({child_id:child.id,word,definition_zh});
      const unknown=word('unknown'),vacant=word('vacant'),may=word('May','五月');
      const add=entry=>practice.add(child.id,'en',entry.id,{skills:['write'],request_id:id()},actor);
      [unknown,vacant,may].forEach(add);
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await context.addInitScript(({child,role,token,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,role,token,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',err=>errors.push(err.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        const url=`${base}/child/${child.id}/word-study?language=en#today-practice`;
        await page.goto(url,{waitUntil:'domcontentloaded'});
        const queue=page.locator('[data-practice-queue]'),modal=page.getByRole('dialog',{name:'开始今日加练',exact:true});
        if(width===820){let fail=true;await page.route('**/word-practice/en/start-preview?*',route=>fail?route.fulfill({status:503,json:{error:'预检暂不可用'}}):route.continue());
          await queue.getByRole('button',{name:'开始默写加练（3）',exact:true}).click();await modal.getByRole('alert').filter({hasText:'预检暂不可用'}).waitFor();
          assert.equal(await modal.getByRole('button',{name:'开始集中练习',exact:true}).isDisabled(),true);fail=false;await modal.getByRole('button',{name:'重新检查待练内容',exact:true}).click();
        }else await queue.getByRole('button',{name:'开始默写加练（3）',exact:true}).click();
        await modal.getByText('待练 3 项 · 本组可练 1 项 · 内容异常 2 项 · 容量限制暂留 0 项',{exact:true}).waitFor();
        assert.equal(await modal.getByRole('button',{name:'开始集中练习',exact:true}).isDisabled(),true);
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        await modal.screenshot({path:`/tmp/taskie-practice-preflight-${role}-${width}.png`});
        const fit=await modal.evaluate(el=>({w:el.clientWidth,s:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(el=>el.getBoundingClientRect().height)}));assert.ok(fit.s<=fit.w+1,JSON.stringify(fit));assert.ok(fit.buttons.every(h=>h>=44));
        await modal.getByRole('button',{name:'移除unknown的待练项',exact:true}).click();
        const remove=page.getByRole('dialog',{name:'移除所选待练项',exact:true});await remove.getByRole('button',{name:'确认移除所选待练项',exact:true}).click();await remove.waitFor({state:'detached'});
        await modal.getByText('待练 2 项 · 本组可练 1 项 · 内容异常 1 项 · 容量限制暂留 0 项',{exact:true}).waitFor();
        assert.ok(await page.evaluate(()=>document.activeElement.closest('[role="dialog"]')!==null));assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden');
        await modal.getByRole('button',{name:'查看并补充vacant',exact:true}).click();await page.waitForURL(url=>url.pathname.endsWith('/characters'));
        const detail=page.getByRole('dialog',{name:'vacant',exact:true});await detail.getByRole('button',{name:role==='parent'?'✏️ 编辑释义与笔记':'✏️ 编辑释义',exact:true}).click();
        await detail.getByLabel('中文释义',{exact:true}).fill('空的');await detail.getByRole('button',{name:'保存修改',exact:true}).click();
        await detail.getByText('空的',{exact:true}).waitFor();assert.equal(words.getWord(vacant.id).definition_zh,'空的');
        await page.goto(url,{waitUntil:'domcontentloaded'});add(unknown);
        await page.evaluate(({childId})=>window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId,language:'en'}})),{childId:child.id});
        await queue.getByRole('button',{name:'开始默写加练（3）',exact:true}).click();
        await modal.getByText('待练 3 项 · 本组可练 2 项 · 内容异常 1 项 · 容量限制暂留 0 项',{exact:true}).waitFor();
        if(role==='parent'){await modal.getByLabel('练习方式',{exact:true}).selectOption('parent_dictation');await modal.getByLabel('发音',{exact:true}).selectOption('us');await modal.getByText('待练 3 项 · 本组可练 2 项 · 内容异常 1 项 · 容量限制暂留 0 项',{exact:true}).waitFor();}
        const consent=modal.getByRole('checkbox',{name:'先练有效项，异常项留在待练清单',exact:true});await consent.check();
        if(width===390){
          words.updateWord(may.id,{definition_zh:'五月份',expected_version:words.getWord(may.id).version},{role:'parent'});
          await modal.getByRole('button',{name:'开始集中练习',exact:true}).click();await modal.getByRole('alert').filter({hasText:'待练清单或词条已变化'}).waitFor();
          assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_tests WHERE child_id=?').get(child.id).n,0);
          await modal.getByRole('button',{name:'重新检查待练内容',exact:true}).click();await consent.waitFor();assert.equal(await consent.isChecked(),false);await consent.check();
        }
        if(width===320){
          let arrived,lose=true;const ready=new Promise(resolve=>arrived=resolve),gate=new Promise(resolve=>release=resolve);
          await page.route('**/word-practice/en/start',async route=>{if(!lose)return route.continue();lose=false;arrived();await gate;assert.equal((await route.fetch()).status(),200);await route.abort('failed');});
          await modal.getByRole('button',{name:'开始集中练习',exact:true}).click();
          let timer;try{await Promise.race([ready,new Promise((_,reject)=>timer=setTimeout(()=>reject(new Error('start request missing')),20000))]);}finally{clearTimeout(timer);}
          assert.equal(await modal.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);await page.keyboard.press('Escape');assert.equal(await modal.count(),1);release();
          await modal.getByRole('button',{name:'按原内容重试',exact:true}).click();
        }else await modal.getByRole('button',{name:'开始集中练习',exact:true}).click();
        await page.waitForURL(url=>url.pathname.endsWith('/word-test')&&url.searchParams.has('test'));
        const test=tests.get(new URL(page.url()).searchParams.get('test'),actor);assert.equal(test.total_count,2);assert.equal(test.mode,role==='parent'?'parent_dictation':'self');assert.ok(test.items.some(row=>row.meaning_zh==='空的'));
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_tests WHERE child_id=?').get(child.id).n,1);
        const pending=practice.overview(child.id,'en',actor).items.filter(row=>row.status==='pending');assert.equal(pending.length,1);assert.equal(pending[0].english_word_id,unknown.id);
        for(const table of ['word_study_states','point_logs'])assert.equal(c.db.prepare(`SELECT COUNT(*) n FROM ${table} WHERE child_id=?`).get(child.id).n,0);
        const end=practice.endPreview(test.id,actor);practice.end(test.id,{request_id:id(),remaining_action:'discard',expected_answered_count:0,expected_revision:end.revision},actor);
        await page.goto(url,{waitUntil:'domcontentloaded'});await queue.getByRole('button',{name:'开始默写加练（1）',exact:true}).click();
        await modal.getByText('没有可开始的有效项目。请先补充内容或移除异常待练项。',{exact:true}).waitFor();assert.equal(await modal.getByRole('button',{name:'开始集中练习',exact:true}).isDisabled(),true);
        await modal.getByRole('button',{name:'关闭',exact:true}).click();
        practice.add(child.id,'en',unknown.id,{skills:['recognize'],request_id:id()},actor);
        await page.reload({waitUntil:'domcontentloaded'});await queue.getByRole('button',{name:'开始认读加练（1）',exact:true}).click();
        await modal.getByRole('button',{name:'移除unknown的待练项',exact:true}).click();
        await remove.getByText('unknown · 认读',{exact:true}).waitFor();await remove.getByRole('button',{name:'确认移除所选待练项',exact:true}).click();
        await remove.waitFor({state:'detached'});await modal.getByText('待练 0 项 · 本组可练 0 项 · 内容异常 0 项 · 容量限制暂留 0 项',{exact:true}).waitFor();
        console.log(`PASS practice preflight ${role} ${width} ${theme}: failure/retry, explicit consent, nested removal, detail repair, stale content conflict, lost reply, no empty session, generation-scoped start, layout`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{release();if(browser)await browser.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
