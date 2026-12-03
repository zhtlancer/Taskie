// Build first; real temporary SQLite/API and fixed build artifacts.
const assert = require('node:assert/strict');
const path = require('node:path');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
async function main() {
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,serial=0,release=()=>{};
  const errors=[],parent={role:'parent'},id=()=>`daily-browser-${++serial}`;
  try {
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,charactersService:chars,englishWordsService:words,wordBooksService:books,wordStudyService:study}=c.app.services;
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]) {
      const child=childrenService.createChild({name:`日常收集${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()});
      const school=chars.createCharacter({child_id:child.id,char:'学校',pinyin:'xué xiào'}),cloud=chars.createCharacter({child_id:child.id,char:'云',pinyin:'yún'});
      for(const [position,entry] of [school,cloud].entries())c.db.prepare('UPDATE characters SET created_at=? WHERE id=?').run(new Date(Date.now()-10000+position).toISOString(),entry.id);
      const book=books.create({child_id:child.id,language:'zh',name:'日常语文来源'},parent);
      for(const entry of [school,cloud])books.add(book.id,{character_id:entry.id},parent);
      const may=words.createWord({child_id:child.id,word:'May',definition_zh:'五月',strict_case:true});
      study.savePlan(child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:2,review_target:1,scope_mode:'books',book_ids:[book.id]},'zh');
      study.savePlan(child.id,'recognize',{days_of_week:[0,1,2,3,4,5,6],new_target:1,review_target:1},'en');
      const zh=study.today(child.id,'zh').days.find(day=>day.skill==='write'),batch=zh.batches[0],schoolItem=batch.items.find(item=>item.character_id===school.id);
      const unchanged=()=>['word_study_states','word_study_batches','word_study_items','word_study_attempts','daily_tasks','point_logs'].map(table=>c.db.prepare(`SELECT * FROM ${table}`).all());
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try {
        await context.addInitScript(({child,token,role,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,token,role,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await page.goto(`${base}/child/${child.id}/word-study?language=zh`,{waitUntil:'domcontentloaded'});
        const day=page.locator('[data-study-day-skill="write"]');
        await day.getByRole('button',{name:'开始 / 继续学习 →',exact:true}).click();
        const practice=page.getByRole('dialog',{name:'书写练习 · 新学',exact:true});
        await practice.getByRole('button',{name:'我已尝试，揭晓核对',exact:true}).click();
        await practice.getByRole('button',{name:'提示后完成',exact:true}).click();
        await practice.getByText('已记录“提示后完成”。同日再练不会重复加分或连续升级。',{exact:true}).waitFor();
        const before=unchanged();
        const openSingle=practice.getByRole('button',{name:'加入今日加练',exact:true});await openSingle.click();
        const modal=page.getByRole('dialog',{name:'批量加入今日加练',exact:true});
        assert.equal(await modal.getByRole('checkbox',{name:'收集学校',exact:true}).isChecked(),true);
        assert.equal(await modal.locator('[data-practice-choice]').count(),1,'single collection excludes unfinished items');
        const choose=modal.locator(`[data-practice-choice="${schoolItem.id}"]`);
        await choose.getByRole('button',{name:'只练「校」（第 2 字）',exact:true}).click();
        await choose.getByRole('checkbox',{name:'不会写',exact:true}).uncheck();
        await modal.getByRole('button',{name:'关闭',exact:true}).click();
        assert.equal(await openSingle.evaluate(el=>document.activeElement===el),true);
        await openSingle.click();await modal.getByRole('button',{name:'恢复草稿',exact:true}).click();
        assert.equal(await modal.getByRole('button',{name:'确认收集（1 项）',exact:true}).isDisabled(),true);
        await choose.getByRole('checkbox',{name:'笔画不对',exact:true}).check();await choose.getByRole('checkbox',{name:'拼音不对',exact:true}).check();
        assert.equal(await choose.getByRole('button',{name:'只练「校」（第 2 字）',exact:true}).getAttribute('aria-pressed'),'true');
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        const fit=await modal.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(button=>button.getBoundingClientRect().height)}));
        assert.ok(fit.scroll<=fit.width+1,JSON.stringify(fit));assert.ok(fit.buttons.every(height=>height>=44));
        await modal.screenshot({path:`/tmp/taskie-study-collect-${role}-${width}.png`});
        if(width===320){
          let lose=true,reached;
          const ready=new Promise(resolve=>reached=resolve),gate=new Promise(resolve=>release=resolve);
          await page.route('**/api/word-study/batches/*/practice',async route=>{
            if(!lose)return route.continue();lose=false;reached();await gate;const response=await route.fetch();assert.equal(response.status(),200);await route.abort('failed');
          });
          await modal.getByRole('button',{name:'确认收集（1 项）',exact:true}).click();await ready;
          assert.equal(await modal.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);
          assert.equal(await practice.getByRole('button',{name:'关闭练习',exact:true}).isDisabled(),true);
          await page.keyboard.press('Escape');assert.equal(await modal.count(),1);release();
          await modal.getByRole('button',{name:'按原内容重试',exact:true}).waitFor();
          await modal.getByRole('button',{name:'关闭',exact:true}).click();await openSingle.click();
          await modal.getByRole('button',{name:'恢复草稿',exact:true}).click();await modal.getByRole('button',{name:'按原内容重试',exact:true}).click();
          await modal.getByText('此前这次收集已保存，请在今日加练清单核对；不会重新加入后来手动移除的内容。',{exact:true}).waitFor();
        }else{
          await modal.getByRole('button',{name:'确认收集（1 项）',exact:true}).click();await modal.getByText('新增 2 项技能；其余与已有清单合并。',{exact:true}).waitFor();
        }
        assert.deepEqual(unchanged(),before);
        const derived=c.db.prepare("SELECT id FROM characters WHERE child_id=? AND char='校'").get(child.id);
        assert.deepEqual(chars.getCharacter(derived.id).books.map(book=>book.id),[book.id]);
        await modal.getByRole('button',{name:'返回结果，继续收集',exact:true}).click();assert.equal(await openSingle.evaluate(el=>document.activeElement===el),true);
        await practice.getByRole('button',{name:'下一项 / 返回清单',exact:true}).click();
        await practice.getByRole('button',{name:'我已尝试，揭晓核对',exact:true}).click();await practice.getByRole('button',{name:'独立完成',exact:true}).click();
        await practice.getByRole('button',{name:'下一项 / 返回清单',exact:true}).click();await practice.waitFor({state:'detached'});
        const beforeBatch=unchanged();
        await day.getByRole('button',{name:/收集.*基础本组结果/}).click();
        assert.equal(await modal.getByRole('button',{name:'恢复草稿',exact:true}).count(),0,'single and batch drafts are separate');
        assert.equal(await modal.getByRole('checkbox',{name:'收集学校',exact:true}).isChecked(),true);assert.equal(await modal.getByRole('checkbox',{name:'收集云',exact:true}).isChecked(),false);
        await choose.getByRole('button',{name:'只练「校」（第 2 字）',exact:true}).click();await choose.getByRole('checkbox',{name:'拼音不对',exact:true}).check();
        await modal.getByRole('button',{name:'确认收集（1 项）',exact:true}).click();
        await modal.getByText('校 · 书写 · 已在待练清单',{exact:true}).waitFor();await modal.getByText('校 · 认读 · 已在待练清单',{exact:true}).waitFor();
        assert.deepEqual(unchanged(),beforeBatch);
        await modal.getByRole('button',{name:'去今日加练',exact:true}).click();await modal.waitFor({state:'detached'});
        const queue=page.locator('[data-practice-queue]');await queue.getByText('校 · 待练',{exact:true}).first().waitFor();
        assert.equal(await queue.evaluate(el=>document.activeElement===el),true);
        await page.getByRole('tab',{name:'英语单词',exact:true}).click();
        const englishDay=page.locator('[data-study-day-skill="recognize"]');await englishDay.getByRole('button',{name:'开始 / 继续学习 →',exact:true}).click();
        const englishPractice=page.getByRole('dialog',{name:'英语认读练习 · 新学',exact:true});
        await englishPractice.getByRole('button',{name:'我已回忆，揭晓释义',exact:true}).click();await englishPractice.getByRole('button',{name:'还不熟',exact:true}).click();
        await englishPractice.getByRole('button',{name:'加入今日加练',exact:true}).click();
        const englishChoice=modal.locator('[data-practice-choice]');await englishChoice.getByRole('checkbox',{name:'默写',exact:true}).check();
        const beforeEnglish=unchanged();await modal.getByRole('button',{name:'确认收集（1 项）',exact:true}).click();
        await modal.getByText('May · 认读 · 已加入待练',{exact:true}).waitFor();await modal.getByText('May · 默写 · 已加入待练',{exact:true}).waitFor();assert.deepEqual(unchanged(),beforeEnglish);
        await modal.getByRole('button',{name:'去今日加练',exact:true}).click();await modal.waitFor({state:'detached'});await englishPractice.waitFor({state:'detached'});
        await queue.getByRole('heading',{name:'今日加练 · 英语单词',exact:true}).waitFor();
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND english_word_id=?').get(child.id,may.id).n,2);
        console.log(`PASS daily collection ${role} ${width} ${theme}: single/batch defaults, partial groups, draft isolation/recovery, nested focus/locks, Chinese characters, English skills, merge, navigation, unchanged memory/tasks/rewards`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{release();await browser?.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
