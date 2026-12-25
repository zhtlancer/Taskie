// Build first. Real lookup creates, mixed-language practice, and uncertain draft retry.
const assert=require('node:assert/strict');
const path=require('node:path');
const {createTestApp,cleanupTestApp}=require('../backend/test/helper');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
async function main(){
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,release=()=>{},serial=0;const errors=[],id=()=>`lookup-practice-browser-${++serial}`;
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,wordPracticeService:practice}=c.app.services;
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]){
      const child=childrenService.createChild({name:`收录加练${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await context.addInitScript(({child,role,token,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,role,token,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await page.goto(`${base}/child/${child.id}/today`,{waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'查字 / 查词',exact:true}).tap();
        const lookup=page.getByRole('dialog',{name:'查字 / 查词',exact:true}),input=lookup.getByLabel('汉字或英文',{exact:true});
        await input.fill('春天');await lookup.getByRole('button',{name:/加入生字生词本/}).tap();
        await lookup.getByText(/成功将「春天」加入/).waitFor();
        for(const word of ['May','may','blankword']){
          await input.fill(word);await lookup.getByRole('button',{name:'查询',exact:true}).tap();
          await lookup.getByLabel('英文词条 *',{exact:true}).waitFor();
          if(word!=='blankword')await lookup.getByLabel('中文释义',{exact:true}).fill(word==='May'?'五月':'可以');
          if(word==='may')await lookup.getByRole('checkbox',{name:'确认将“may”作为独立词条保留',exact:true}).check();
          await lookup.getByRole('button',{name:'加入单词本',exact:true}).tap();
          await lookup.getByText(`成功将「${word}」加入单词本！`,{exact:true}).waitFor();
        }
        const zh=c.db.prepare('SELECT * FROM characters WHERE child_id=?').get(child.id);
        const upper=c.db.prepare("SELECT * FROM english_words WHERE child_id=? AND word='May'").get(child.id);
        const lower=c.db.prepare("SELECT * FROM english_words WHERE child_id=? AND word='may'").get(child.id);
        const blank=c.db.prepare("SELECT * FROM english_words WHERE child_id=? AND word='blankword'").get(child.id);
        practice.add(child.id,'zh',zh.id,{skills:['recognize'],request_id:id()},actor);practice.start(child.id,'zh',{skill:'recognize',request_id:id()},actor);
        practice.add(child.id,'en',upper.id,{skills:['write'],request_id:id()},actor);
        const summary=lookup.getByRole('region',{name:'本次收录',exact:true});
        const open=summary.getByRole('button',{name:'将本次收录加入今日加练',exact:true});await open.tap();
        const modal=page.getByRole('dialog',{name:'将本次收录加入今日加练',exact:true});
        const row=entry=>modal.locator(`[data-lookup-practice-entry="${entry.id}"]`);
        await modal.getByRole('button',{name:'全不选',exact:true}).tap();
        assert.equal(await modal.getByRole('button',{name:'核对所选加练',exact:true}).isDisabled(),true);
        await modal.getByRole('button',{name:'全选',exact:true}).tap();
        await row(zh).getByRole('checkbox',{name:'不会写',exact:true}).uncheck();
        await row(zh).getByRole('checkbox',{name:'拼音不对',exact:true}).check();
        await row(upper).getByRole('checkbox',{name:'认读',exact:true}).uncheck();
        await row(lower).getByRole('checkbox',{name:'默写',exact:true}).uncheck();
        await modal.getByRole('button',{name:'核对所选加练',exact:true}).tap();
        const preview=modal.locator('[data-lookup-practice-preview]');
        await preview.getByText('可新增 1 项技能；已有 2 项；异常 2 项。',{exact:true}).waitFor();
        await preview.getByText(/已在练习中/).waitFor();await preview.getByText(/已在待练清单/).waitFor();await preview.getByText(/缺少学习释义/).first().waitFor();
        const consent=modal.getByRole('checkbox',{name:'跳过上述异常词条，仅收集有效技能',exact:true});
        const confirm=modal.getByRole('button',{name:'确认加入今日加练',exact:true});assert.equal(await confirm.isDisabled(),true);await consent.check();
        // Selection edits invalidate prior checks, and a cross-device edit rejects the whole write.
        await row(upper).getByRole('checkbox',{name:'认读',exact:true}).check();assert.equal(await preview.count(),0);
        await row(upper).getByRole('checkbox',{name:'认读',exact:true}).uncheck();
        await modal.getByRole('button',{name:'核对所选加练',exact:true}).tap();await consent.check();
        c.db.prepare("UPDATE english_words SET definition_zh='五月份' WHERE id=?").run(upper.id);
        await confirm.tap();await modal.getByRole('alert').filter({hasText:'词条或加练清单已变化'}).waitFor();
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=?').get(child.id).n,2);
        await modal.getByRole('button',{name:'核对所选加练',exact:true}).tap();
        await preview.getByText('可新增 1 项技能；已有 2 项；异常 2 项。',{exact:true}).waitFor();assert.equal(await consent.isChecked(),false);await consent.check();
        await modal.screenshot({path:`/tmp/taskie-lookup-practice-${role}-${width}.png`});
        const fit=await modal.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(button=>button.getBoundingClientRect().height)}));
        assert.ok(fit.scroll<=fit.width+1,JSON.stringify(fit));assert.ok(fit.buttons.every(height=>height>=44));
        // Lose a committed response; exact-body retry after reopening must not recreate a manually removed row.
        let arrived,finished;const started=new Promise(resolve=>arrived=resolve),done=new Promise(resolve=>finished=resolve),gate=new Promise(resolve=>release=resolve);
        await page.route('**/word-practice/collect-entries',async route=>{
          try{const response=await route.fetch();assert.equal(response.status(),200);assert.equal((await response.json()).results.length,1);arrived();await gate;await route.abort('failed');}
          finally{finished();}
        },{times:1});
        await confirm.tap();await started;
        assert.equal(await modal.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);
        assert.equal(await lookup.getByRole('button',{name:'关闭',exact:true}).first().isDisabled(),true);
        assert.equal(await input.isDisabled(),true);await page.keyboard.press('Escape');assert.equal(await modal.isVisible(),true);
        await page.evaluate(async path=>{await document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(path);},`/child/${child.id}/history`);
        assert.ok(new URL(page.url()).pathname.endsWith('/today'));
        const added=c.db.prepare('SELECT id FROM word_practice_queue WHERE child_id=? AND english_word_id=? AND skill=\'recognize\'').get(child.id,lower.id);assert.ok(added);practice.remove(child.id,added.id,actor);
        release();await done;await modal.getByRole('button',{name:'按原内容重试',exact:true}).waitFor();
        assert.equal(await confirm.isDisabled(),true,'pending writes require exact retry');
        await modal.getByRole('button',{name:'关闭',exact:true}).tap();await modal.waitFor({state:'detached'});
        await open.tap();await modal.getByRole('button',{name:'恢复草稿',exact:true}).tap();
        await modal.getByRole('button',{name:'按原内容重试',exact:true}).tap();
        await modal.getByText(/此前这次收集已保存/).waitFor();
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=?').get(child.id).n,2);
        await modal.getByRole('button',{name:'返回查询，继续收录',exact:true}).tap();await modal.waitFor({state:'detached'});
        assert.equal(await page.evaluate(()=>document.body.style.overflow),'hidden');
        assert.equal(await open.evaluate(el=>el===document.activeElement),true);
        // An explicit fresh batch may collect again after a deliberate removal and reports all results.
        await open.tap();await row(blank).getByRole('checkbox',{name:'收集blankword',exact:true}).uncheck();
        await modal.getByRole('button',{name:'核对所选加练',exact:true}).tap();
        await preview.getByText('可新增 4 项技能；已有 2 项；异常 0 项。',{exact:true}).waitFor();await confirm.tap();
        await modal.locator('[data-lookup-practice-result]').getByText('已新增 4 项技能；已有 2 项；未能加入 0 项。',{exact:true}).waitFor();
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=?').get(child.id).n,6);
        // Navigation failure is visible in the lookup, rather than hidden behind the nested modal.
        await page.evaluate(()=>{window.__removeLookupGuard=document.querySelector('#app').__vue_app__.config.globalProperties.$router.beforeEach(()=>false);});
        await modal.getByRole('button',{name:'去英语今日加练',exact:true}).tap();await modal.waitFor({state:'detached'});
        await lookup.getByRole('alert').filter({hasText:'页面暂时未能打开'}).waitFor();
        await page.evaluate(()=>window.__removeLookupGuard());
        await open.tap();await row(blank).getByRole('checkbox',{name:'收集blankword',exact:true}).uncheck();
        await modal.getByRole('button',{name:'核对所选加练',exact:true}).tap();
        await preview.getByText('可新增 0 项技能；已有 6 项；异常 0 项。',{exact:true}).waitFor();await confirm.tap();
        await modal.locator('[data-lookup-practice-result]').getByText('已新增 0 项技能；已有 6 项；未能加入 0 项。',{exact:true}).waitFor();
        await modal.getByRole('button',{name:'去英语今日加练',exact:true}).tap();await modal.waitFor({state:'detached'});await lookup.waitFor({state:'detached'});
        await page.waitForURL(`**/child/${child.id}/word-study?language=en#today-practice`);
        assert.notEqual(await page.evaluate(()=>document.body.style.overflow),'hidden');
        assert.deepEqual(c.db.prepare('SELECT * FROM word_study_attempts').all(),[]);
        console.log(`PASS lookup practice ${role} ${width}/${theme}: real collection, mixed choices, current-state preview, consent reset, conflict atomicity, locks, uncertain draft retry, counts and navigation`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
