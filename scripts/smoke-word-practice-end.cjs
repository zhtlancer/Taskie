// Build first; all writes use a temporary database and local real HTTP server.
const assert=require('node:assert/strict');
const path=require('node:path');
const {launchBrowser,smokePort}=require('./browser-env.cjs');
const {createTestApp,cleanupTestApp}=require('../backend/test/helper');
async function main(){
  const c=createTestApp({dictDir:null,clientDistDir:path.resolve(__dirname,'../frontend/dist')});
  let browser,release=()=>{},serial=0;const id=()=>`end-browser-${++serial}`,errors=[];
  try{
    await c.app.ready();const base=await c.app.listen({host:'127.0.0.1',port:smokePort()});browser=await launchBrowser();
    const {childrenService,charactersService:chars,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
    for(const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]){
      const child=childrenService.createChild({name:`结束加练${width}`}),actor={role,...(role==='child'?{child_id:child.id}:{})};
      const entries=[['云','yún'],['山','shān'],['雨','yǔ']].map(([char,pinyin])=>chars.createCharacter({child_id:child.id,char,pinyin}));
      entries.forEach(entry=>practice.add(child.id,'zh',entry.id,{skills:['write'],request_id:id()},actor));
      const session=practice.start(child.id,'zh',{skill:'write',request_id:id()},actor);
      tests.answer(session.id,session.items[0].id,{result:'wrong',request_id:id()},actor);
      const token=c.app.jwt.sign({...actor,epoch:c.app.sessionEpoch()});
      const context=await browser.newContext({viewport:{width,height:width<500?844:1024},colorScheme:theme,hasTouch:true,reducedMotion:'reduce',serviceWorkers:'block'});
      try{
        await context.addInitScript(({child,role,token,theme})=>{sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');},{child,role,token,theme});
        const page=await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',err=>errors.push(err.message));
        await page.route('**/*',route=>new URL(route.request().url()).origin===base?route.continue():route.abort());
        await page.goto(`${base}/child/${child.id}/word-test?language=zh&test=${session.id}`,{waitUntil:'domcontentloaded'});
        const opener=page.getByRole('button',{name:'提前结束本组',exact:true});await opener.click();
        const modal=page.getByRole('dialog',{name:'提前结束本组加练',exact:true});
        await modal.getByText('未答项目如何处理',{exact:true}).waitFor();
        if(width===320)await page.evaluate(()=>document.documentElement.style.fontSize='24px');
        await modal.screenshot({path:`/tmp/taskie-practice-end-${role}-${width}.png`});
        const fit=await modal.evaluate(el=>({w:el.clientWidth,s:el.scrollWidth,buttons:[...el.querySelectorAll('button')].map(el=>el.getBoundingClientRect().height)}));
        assert.ok(fit.s<=fit.w+1,JSON.stringify(fit));assert.ok(fit.buttons.every(h=>h>=44));
        if(width===390){
          tests.answer(session.id,session.items[1].id,{result:'correct',request_id:id()},actor);
          await modal.getByRole('button',{name:'确认提前结束本组',exact:true}).click();
          await modal.getByRole('alert').filter({hasText:'本组状态已变化'}).waitFor();
          assert.equal(tests.get(session.id,actor).status,'in_progress');
          await modal.getByRole('button',{name:'关闭',exact:true}).click();await opener.click();await modal.getByText('未答项目如何处理',{exact:true}).waitFor();
          await modal.getByRole('button',{name:'恢复草稿',exact:true}).click();
        }
        if(width===320){
          let arrived,lose=true;const ready=new Promise(resolve=>arrived=resolve),gate=new Promise(resolve=>release=resolve);
          await page.route('**/api/word-tests/*/practice-end',async route=>{if(!lose)return route.continue();lose=false;arrived();await gate;assert.equal((await route.fetch()).status(),200);await route.abort('failed');});
          await modal.getByRole('button',{name:'确认提前结束本组',exact:true}).click();
          let timer;try{await Promise.race([ready,new Promise((_,reject)=>timer=setTimeout(()=>reject(new Error('end request missing')),20000))]);}finally{clearTimeout(timer);}
          assert.equal(await modal.getByRole('button',{name:'关闭',exact:true}).isDisabled(),true);await page.keyboard.press('Escape');assert.equal(await modal.count(),1);release();
          await modal.getByRole('button',{name:'按原内容重试',exact:true}).click();
        }else await modal.getByRole('button',{name:'确认提前结束本组',exact:true}).click();
        await modal.waitFor({state:'detached'});const result=page.getByRole('region',{name:'提前结束结果',exact:true});await result.getByText('本组已提前结束',{exact:true}).waitFor();
        assert.equal(await page.getByRole('button',{name:'提前结束本组',exact:true}).count(),0);
        assert.equal(tests.get(session.id,actor).status,'ended');assert.equal(tests.get(session.id,actor).practice.points,0);
        assert.equal(practice.attention(child.id,{role:'parent'}).languages[0].ongoing_groups,0);
        await page.reload({waitUntil:'domcontentloaded'});await result.getByText('本组已提前结束',{exact:true}).waitFor();
        await page.getByRole('link',{name:'返回今日加练清单 →',exact:true}).click();
        const queue=page.locator('[data-practice-queue]');await queue.getByText('今日提前结束记录',{exact:true}).waitFor();
        const next=practice.start(child.id,'zh',{skill:'write',request_id:id()},actor);
        chars.deleteCharacter(next.items[0].source_id,{role:'parent'});
        await page.evaluate(({childId})=>window.dispatchEvent(new CustomEvent('taskie:word-practice-changed',{detail:{childId,language:'zh'}})),{childId:child.id});
        await queue.getByRole('button',{name:'提前结束书写加练',exact:true}).click();
        await modal.getByText(/无法放回：原词条已删除/).waitFor();
        await modal.getByLabel('不再安排这些未答项目',{exact:true}).check();await modal.getByRole('button',{name:'确认提前结束本组',exact:true}).click();
        await modal.waitFor({state:'detached'});await queue.getByText(/本组已提前结束，已答记录已保留/).waitFor();
        const digest=practice.attention(child.id,{role:'parent'}).languages[0];assert.equal(digest.pending,0);assert.equal(digest.ongoing_groups,0);
        assert.equal(tests.get(next.id,actor).ending.remaining_action,'discard');
        console.log(`PASS practice ending ${role} ${width} ${theme}: return/discard, snapshots, stale answers, lost response retry, locks, history, invalid sources, attention counts, layout`);
      }finally{release();await context.close();}
    }
    assert.deepEqual(errors,[]);
  }finally{release();if(browser)await browser.close();await c.app.close();cleanupTestApp(c);c.db.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
