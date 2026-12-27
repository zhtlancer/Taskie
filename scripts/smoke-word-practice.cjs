// Build first. Isolated real APIs/SQLite; no persistent data or external dictionaries.
const assert = require('node:assert/strict');
const path = require('node:path');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
async function main() {
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser; const errors=[];
  try {
    await c.app.ready(); const base=await c.app.listen({host:'127.0.0.1',port:smokePort()}); browser=await launchBrowser();
    const {childrenService,charactersService:chars,englishWordsService:words,wordStudyService:study}=c.app.services;
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]) {
      const child=childrenService.createChild({name:`加练${role}${width}`});
      const school=chars.createCharacter({child_id:child.id,char:'学校',pinyin:'xué xiào',categories:['write']});
      chars.createCharacter({child_id:child.id,char:'云',pinyin:'yún',categories:['write','error_prone']});
      const word=words.createWord({child_id:child.id,word:'May',definition_zh:'五月',strict_case:true,categories:['write']});
      const token=c.app.jwt.sign({role,...(role==='child'?{child_id:child.id}:{}),epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      let release=()=>{};
      try {
        await context.addInitScript(({child,token,role,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,token,role,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error=>errors.push(error.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await page.goto(`${base}/child/${child.id}/today`,{waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'查字 / 查词',exact:true}).click();
        const lookup=page.getByRole('dialog',{name:'查字 / 查词',exact:true});
        const collect=page.getByRole('dialog',{name:'加入今日加练',exact:true});
        const input=()=>lookup.getByLabel('汉字或英文',{exact:true});
        async function add(text,skills) {
          await input().fill(text);await input().press('Enter');
          await lookup.locator('[data-word-entry-learning]').getByText(`「${text}」· 手工标记：未掌握`,{exact:true}).waitFor();
          await lookup.getByRole('button',{name:'加入今日加练',exact:true}).click();
          for(const label of ['认读',text==='May'?'默写':'书写']) {
            const checkbox=collect.getByRole('checkbox',{name:label,exact:true});
            if(skills.includes(label))await checkbox.check();else await checkbox.uncheck();
          }
          await collect.getByRole('button',{name:'确认加入今日加练',exact:true}).click();await collect.waitFor({state:'detached'});
        }
        await add('学校',['书写']);await add('学校',['认读','书写']);await add('云',['认读']);await add('May',['默写']);
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=?').get(child.id).n,4);
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_study_states WHERE child_id=?').get(child.id).n,0);
        await lookup.getByRole('button',{name:'查看今日加练 →',exact:true}).click();await lookup.waitFor({state:'detached'});
        const queue=page.locator('[data-practice-queue]');
        await queue.getByRole('heading',{name:'今日加练 · 英语单词',exact:true}).waitFor();
        await page.getByRole('tab',{name:'语文字词',exact:true}).click();
        const recognize=queue.locator('[data-practice-skill="recognize"]'),writing=queue.locator('[data-practice-skill="write"]');
        await recognize.getByText('云 · 待练',{exact:true}).waitFor();
        const single=page.getByRole('dialog',{name:'单项加练',exact:true});
        const practiceOne=(scope,text,skill,again=false)=>scope.getByRole('button',{name:`${again?'再练一次':'单独加练'} · ${text} · ${skill}`,exact:true});
        await practiceOne(recognize,'学校','认读').click();
        await single.getByRole('button',{name:'揭晓拼音'}).click();
        await page.keyboard.press('Escape');
        await single.waitFor({state:'detached'});
        assert.equal(c.app.services.wordPracticeService.overview(child.id,'zh',{role:'parent'}).sessions.length,0);
        await practiceOne(recognize,'学校','认读').click();
        await single.getByRole('button',{name:'揭晓拼音'}).click();
        if(width===320) await page.route('**/api/children/*/word-practice/items/*/answer',async route=>{
          const response=await route.fetch();assert.equal(response.status(),200);await route.abort('failed');
        },{times:1});
        await single.getByRole('button',{name:'还不熟',exact:true}).click();
        if(width===320) {
          await single.getByRole('button',{name:'按原内容重试',disabled:false}).waitFor();
          await page.keyboard.press('Escape'); await single.waitFor({state:'detached'});
          const questionPattern='**/api/children/*/word-practice/items/*/question';
          const isQuestion=req=>req.method()==='GET'&&/\/api\/children\/[^/]+\/word-practice\/items\/[^/]+\/question$/.test(new URL(req.url()).pathname);
          let releaseQuestion=()=>{}, finishRoute=()=>{};
          const questionGate=new Promise(resolve=>{releaseQuestion=resolve;});
          const routeDone=new Promise(resolve=>{finishRoute=resolve;});
          const questionRoute=async route=>{
            try { await questionGate; await route.fulfill({status:503,json:{error:'读取暂不可用'}}); }
            catch {}
            finally { finishRoute(); }
          };
          await page.route(questionPattern,questionRoute,{times:1});
          try {
            const questionRequested=page.waitForRequest(isQuestion,{timeout:15000});
            const questionFailed=page.waitForEvent('requestfailed',{predicate:isQuestion,timeout:15000});
            await practiceOne(recognize,'学校','认读').click();
            await questionRequested;
            await single.getByRole('button',{name:'恢复草稿',exact:true}).click();
            await single.getByRole('button',{name:'按原内容重试',disabled:false}).click();
            await questionFailed;
            await single.getByText('本题需复习',{exact:true}).waitFor();
            releaseQuestion();
            await Promise.race([routeDone,new Promise((_,reject)=>setTimeout(()=>reject(new Error('question route did not settle')),5000))]);
            await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
            assert.equal(await single.getByRole('alert').count(),0,'aborted mount read cannot overwrite a recovered retry');
          } finally { releaseQuestion(); await page.unroute(questionPattern,questionRoute).catch(()=>{}); }
        }
        await single.getByText('本题需复习',{exact:true}).waitFor();
        await single.getByRole('button',{name:'再练一次'}).click();
        await single.getByRole('button',{name:'揭晓拼音'}).click();
        await single.getByRole('button',{name:'记住了',exact:true}).click();
        await single.getByText('本题正确',{exact:true}).waitFor();
        await single.getByRole('button',{name:'返回加练清单'}).click();
        await recognize.getByText('今日 2 次 · 最新独立完成',{exact:true}).waitFor();
        await writing.getByText('学校 · 待练',{exact:true}).waitFor();
        await recognize.getByRole('button',{name:'移除云的认读加练',exact:true}).click();
        await recognize.getByText('云 · 待练',{exact:true}).waitFor({state:'detached'});
        await writing.getByRole('button',{name:'增加学校的加练技能',exact:true}).click();
        await collect.getByRole('checkbox',{name:'认读',exact:true}).check();
        await collect.getByRole('button',{name:'确认加入今日加练',exact:true}).click();await collect.waitFor({state:'detached'});
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=?').get(child.id).n,3);

        // Complete the ordinary target first; the collected queue shares its reward quota.
        study.savePlan(child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:1,extra_points:2,extra_reward_limit:1},'zh');
        const day=study.today(child.id).days.find(row=>row.skill==='write');
        for(const item of day.batches[0].items)study.grade(item.id,{result:'good',request_id:`base-${item.id}`},role);
        const baseTask=c.db.prepare('SELECT * FROM daily_tasks WHERE study_day_id=?').get(day.id);
        await writing.getByRole('button',{name:'开始书写加练（1）',exact:true}).click();
        const start=page.getByRole('dialog',{name:'开始今日加练',exact:true});
        await start.getByRole('button',{name:'开始集中练习',exact:true}).click();
        await page.waitForURL(url=>url.pathname.endsWith('/word-test')&&url.searchParams.has('test'));
        const testId=new URL(page.url()).searchParams.get('test');
        await page.getByRole('button',{name:'核对字形',exact:true}).click();
        await page.getByRole('button',{name:'记住了',exact:true}).click();
        await page.getByRole('status').filter({hasText:'今日加练已完成 · +2 分'}).waitFor();
        assert.equal(c.db.prepare('SELECT points FROM word_practice_sessions WHERE test_id=?').get(testId).points,2);
        assert.deepEqual(c.db.prepare('SELECT * FROM daily_tasks WHERE study_day_id=?').get(day.id),baseTask);
        await page.getByRole('link',{name:'返回今日加练清单 →',exact:true}).click();
        await writing.getByText('学校 · 已确认 · 写对 / 认对',{exact:true}).waitFor();

        // The query dialog can close directly to the queue when already on this same URL.
        await queue.getByRole('button',{name:'查字 / 查词并收集',exact:true}).click();
        await add('学校',['书写']);
        await lookup.getByRole('button',{name:'查看今日加练 →',exact:true}).click();await lookup.waitFor({state:'detached'});
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND character_id=? AND skill=?').get(child.id,school.id,'write').n,1);
        await page.getByRole('tab',{name:'英语单词',exact:true}).click();
        const enWrite=queue.locator('[data-practice-skill="write"]');
        await enWrite.getByRole('button',{name:'开始默写加练（1）',exact:true}).click();
        if(role==='parent')await start.getByLabel('练习方式',{exact:true}).selectOption('parent_dictation');
        await start.getByLabel('发音',{exact:true}).selectOption('us');
        await start.getByRole('button',{name:'开始集中练习',exact:true}).click();
        await page.waitForURL(url=>url.pathname.endsWith('/word-test')&&url.searchParams.has('test'));
        const englishTest=new URL(page.url()).searchParams.get('test');
        if(role==='parent')await page.getByRole('button',{name:/熟练/}).click();
        else {
          await page.locator('[data-spelling-input]').focus();await page.keyboard.type('May');
          await page.getByRole('button',{name:'确认拼写',exact:true}).click();
        }
        await page.getByRole('status').filter({hasText:'今日加练已完成 · +0 分'}).waitFor();
        assert.equal(c.app.services.wordTestsService.get(englishTest,{role:'parent'}).correct_count,1);
        assert.equal(c.db.prepare('SELECT last_review_date FROM word_study_states WHERE english_word_id=?').get(word.id).last_review_date,c.app.services.wordPracticeService.overview(child.id,'en',{role:'parent'}).date);
        await page.getByRole('link',{name:'返回今日加练清单 →',exact:true}).click();
        await queue.getByRole('heading',{name:'今日加练 · 英语单词',exact:true}).waitFor();
        await practiceOne(enWrite,'May','默写',true).click();
        if(role==='parent') await single.getByRole('button',{name:/需提示/}).click();
        else {
          await single.locator('[data-spelling-input]').focus();await page.keyboard.type('may');
          await single.getByRole('button',{name:'确认拼写',exact:true}).click();
        }
        await single.getByText('本次结果已记录。',{exact:true}).waitFor();
        await single.getByText(/需复习/).first().waitFor();
        assert.ok(await single.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
        await single.getByRole('button',{name:'返回加练清单'}).click();
        await enWrite.getByText(/今日 2 次 · 最新/).waitFor();
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        await queue.screenshot({path:`/tmp/taskie-practice-${role}-${width}.png`});
        const fit=await queue.evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(button=>button.getBoundingClientRect().height)}));
        assert.ok(fit.scroll<=fit.width+1,JSON.stringify(fit));assert.ok(fit.buttons.every(height=>height>=44));
        if(width===820) {
          let reads=0;
          page.on('request',request=>{if(request.url().includes(`/children/${child.id}/word-practice?`))reads++;});
          await page.evaluate(()=>{sessionStorage.removeItem('taskie_child_token');window.dispatchEvent(new Event('taskie:session-changed'));});
          await queue.getByRole('alert').filter({hasText:'请先登录后读取加练清单'}).waitFor();
          assert.equal(await queue.locator('[data-practice-item]').count(),0);
          assert.equal(reads,0,'logout cannot issue recursive unauthorized reads');
          await page.evaluate(token=>{sessionStorage.setItem('taskie_child_token',token);window.dispatchEvent(new Event('taskie:session-changed'));},token);
          await queue.getByText('May · 已确认 · 写对 / 认对',{exact:true}).waitFor();
        }
        // Cached stroke data can mount before the detail link consumes its entry query.
        await page.getByRole('tab',{name:'语文字词',exact:true}).click();
        await writing.getByRole('link',{name:'查看学校详情',exact:true}).click();
        const detail=page.getByRole('dialog',{name:'生词笔顺与临摹',exact:true});
        await detail.waitFor();
        await page.waitForURL(url=>url.pathname.endsWith('/characters')&&!url.searchParams.has('entry'));
        for (const [char,count] of [['学',8],['校',10]]) {
          if (char==='校') await detail.getByRole('button',{name:char,exact:true}).click();
          await detail.getByText(`${count} 画`,{exact:true}).waitFor();
          const strokes=detail.locator('svg path[clip-path]');
          await strokes.first().waitFor({state:'attached'});
          const valid=await strokes.evaluateAll(paths=>paths.length>0 && paths.every(path=>{
            const ref=path.getAttribute('clip-path').match(/^url\(["']?(.*?)["']?\)$/)?.[1];
            if (!ref) return false;
            const url=new URL(ref,document.baseURI);
            const clip=path.ownerSVGElement.getElementById(url.hash.slice(1));
            url.hash='';
            return url.href===location.href.split('#')[0] && clip?.localName==='clipPath' && clip.querySelector('path[d]');
          }));
          assert.ok(valid,`${char} strokes must still clip to their own outlines after navigation`);
          const offsets=await strokes.evaluateAll(paths=>paths.map(path=>path.style.strokeDashoffset));
          await page.waitForFunction(initial=>Array.from(document.querySelectorAll('[role="dialog"] svg path[clip-path]'))
            .some((path,i)=>path.style.strokeDashoffset!==initial[i]),offsets);
        }
        console.log(`PASS collected practice ${role} ${width} ${theme}: collection, merge, skill editing, completion, shared rewards, same-route query, ${role==='parent'?'dictation':'spelling'}, layout, linked stroke animation`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{await browser?.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
