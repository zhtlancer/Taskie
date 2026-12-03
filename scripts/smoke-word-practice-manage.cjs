// Build first. Temporary database + real HTTP; no external dictionaries or family data.
const assert=require('node:assert/strict');
const path=require('node:path');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
const {createTestApp,cleanupTestApp}=require('../backend/test/helper');
const {getTodayDate,shiftDate}=require('../backend/src/utils/date');
async function main(){
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,serial=0,release=()=>{};const id=()=>`manage-browser-${++serial}`,parent={role:'parent'},errors=[];
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,charactersService:chars,englishWordsService:words,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]){
      const child=childrenService.createChild({name:`整理加练${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const add=(lang,entry,skills)=>practice.add(child.id,lang,entry.id,{skills,request_id:id()},actor);
      const make=(char,pinyin)=>chars.createCharacter({child_id:child.id,char,pinyin});
      const school=make('学校','xué xiào'),cloud=make('云','yún'),mountain=make('山','shān'),may=words.createWord({child_id:child.id,word:'May',definition_zh:'五月'});
      add('zh',school,['write']);const original=practice.start(child.id,'zh',{skill:'write',request_id:id()},actor);
      tests.answer(original.id,original.items[0].id,{result:'wrong',request_id:id()},actor);
      const retry=tests.retryWrong(original.id,{request_id:id()},actor);tests.answer(retry.id,retry.items[0].id,{result:'correct',request_id:id()},actor);
      add('zh',cloud,['recognize','write']);add('zh',mountain,['write']);add('en',may,['write']);
      c.db.prepare('UPDATE word_practice_queue SET queued_date=? WHERE child_id=? AND character_id=?').run(shiftDate(getTodayDate(),-1),child.id,cloud.id);
      practice.start(child.id,'zh',{skill:'recognize',request_id:id()},actor);
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()}),parentToken=c.app.jwt.sign({...parent,epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await context.addInitScript(({child,token,role,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,token,role,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await page.goto(`${base}/child/${child.id}/word-study?language=zh#today-practice`,{waitUntil:'domcontentloaded'});
        const queue=page.locator('[data-practice-queue]'),results=queue.locator('[data-practice-results]');
        await results.getByText('本日练后独立完成 1 项',{exact:true}).waitFor();
        await results.getByText('查看薄弱项与复习安排',{exact:true}).click();
        await results.getByText('今日首次：还不熟 → 最新：独立完成 · 2 次',{exact:true}).waitFor();
        await results.getByText(/当前下次复习：/).waitFor();
        await queue.getByLabel('加练技能筛选',{exact:true}).selectOption('write');await queue.getByLabel('加练收集时间筛选',{exact:true}).selectOption('carry');await queue.getByLabel('加练状态筛选',{exact:true}).selectOption('pending');
        await queue.getByText('云 · 待练',{exact:true}).waitFor();assert.equal(await queue.locator('[data-practice-item]').count(),1);
        await queue.getByRole('button',{name:'批量整理待练项',exact:true}).click();
        await queue.getByRole('button',{name:'选择筛选内全部待练项（1）',exact:true}).click();
        await queue.getByLabel('加练收集时间筛选',{exact:true}).selectOption('today');
        assert.equal(await queue.getByRole('button',{name:'移除所选（0）',exact:true}).isDisabled(),true);
        await queue.getByLabel('加练收集时间筛选',{exact:true}).selectOption('carry');await queue.getByRole('button',{name:'选择筛选内全部待练项（1）',exact:true}).click();
        await queue.getByRole('button',{name:'移除所选（1）',exact:true}).click();
        const modal=page.getByRole('dialog',{name:'移除所选待练项',exact:true});
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        await modal.screenshot({path:`/tmp/taskie-practice-manage-${role}-${width}.png`});
        const fit=await modal.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(button=>button.getBoundingClientRect().height)}));
        assert.ok(fit.scroll<=fit.width+1,JSON.stringify(fit));assert.ok(fit.buttons.every(height=>height>=44));
        // A second device starts a group after selection: all removals reject, no completed data is lost.
        practice.start(child.id,'zh',{skill:'write',request_id:id()},actor);
        await modal.getByRole('button',{name:'确认移除所选待练项',exact:true}).click();
        await modal.getByRole('alert').filter({hasText:'所选项目已开始练习'}).waitFor();
        await modal.getByRole('button',{name:'关闭',exact:true}).click();
        const wind=make('风','fēng'),rain=make('雨','yǔ');add('zh',wind,['write']);add('zh',rain,['write']);
        c.db.prepare('UPDATE word_practice_queue SET queued_date=? WHERE child_id=? AND character_id=?').run(shiftDate(getTodayDate(),-1),child.id,wind.id);
        await page.evaluate(({childId})=>window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId,language:'zh'}})),{childId:child.id});
        await queue.getByText('风 · 待练',{exact:true}).waitFor();
        await queue.getByRole('button',{name:'选择筛选内全部待练项（1）',exact:true}).click();await queue.getByRole('button',{name:'移除所选（1）',exact:true}).click();
        if(width===320){
          let reached,lose=true;const ready=new Promise(resolve=>reached=resolve),gate=new Promise(resolve=>release=resolve);
          await page.route('**/api/children/*/word-practice/zh/remove-items',async route=>{if(!lose)return route.continue();lose=false;reached();await gate;const response=await route.fetch();assert.equal(response.status(),200);await route.abort('failed');});
          await modal.getByRole('button',{name:'确认移除所选待练项',exact:true}).click();
          let timer;try{await Promise.race([ready,new Promise((_,reject)=>timer=setTimeout(()=>reject(new Error('removal request missing')),20000))]);}finally{clearTimeout(timer);}
          assert.equal(await modal.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);await page.keyboard.press('Escape');assert.equal(await modal.count(),1);release();
          await modal.getByRole('button',{name:'按原内容重试',exact:true}).click();
        }else await modal.getByRole('button',{name:'确认移除所选待练项',exact:true}).click();
        await modal.waitFor({state:'detached'});await queue.getByText('所选待练项已移除。',{exact:true}).waitFor();
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND character_id=?').get(child.id,wind.id).n,0);
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND character_id=?').get(child.id,rain.id).n,1);
        assert.equal(tests.get(original.id,actor).status,'completed');assert.equal(tests.get(retry.id,actor).status,'completed');
        await queue.getByLabel('加练收集时间筛选',{exact:true}).selectOption('all');await queue.getByLabel('加练状态筛选',{exact:true}).selectOption('all');
        await queue.getByRole('button',{name:'结束整理',exact:true}).click();
        await queue.screenshot({path:`/tmp/taskie-practice-manage-list-${role}-${width}.png`});
        const listFit=await queue.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth}));assert.ok(listFit.scroll<=listFit.width+1,JSON.stringify(listFit));
        // Parent digest is informational, fails visibly, retries and deep-links to the correct language.
        await page.evaluate(token=>sessionStorage.setItem('taskie_parent_token',token),parentToken);
        let fail=true;await page.route(`**/api/children/${child.id}/word-practice-summary`,route=>fail?route.fulfill({status:503,json:{error:'加练摘要暂不可用'}}):route.continue());
        await page.goto(`${base}/parent/dashboard`,{waitUntil:'domcontentloaded'});
        const card=page.locator(`[data-child-summary="${child.id}"]`);
        await card.getByText('字词加练暂不可用',{exact:true}).waitFor();assert.equal(await card.locator('[data-child-practice]').count(),0);
        fail=false;await page.getByRole('button',{name:'刷新总览',exact:true}).click();
        const digest=card.locator('[data-child-practice]');await digest.getByText('字词加练 · 自愿安排',{exact:true}).waitFor();
        await digest.getByText('待练 1 项 · 未完成 2 组（剩余 3 项） →',{exact:true}).waitFor();
        assert.match(await page.locator('[data-todo-count]').innerText(),/0 项/);
        await digest.locator('[data-practice-language="en"]').click();
        await page.waitForURL(url=>url.pathname===`/child/${child.id}/word-study`&&url.searchParams.get('language')==='en'&&url.hash==='#today-practice');
        await queue.getByText('May · 待练',{exact:true}).waitFor();
        console.log(`PASS practice management ${role} ${width} ${theme}: actual-day/retake results, filters, scoped select-all, atomic conflict, removal retry, preserved history, parent summary/error/retry/deep-link`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{release();await browser?.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
