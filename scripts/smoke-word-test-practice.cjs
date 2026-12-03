// Build first. Uses temporary SQLite and real APIs; never touches family data.
const assert = require('node:assert/strict');
const path = require('node:path');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
async function main() {
  const c = createTestApp({ dictDir:null, clientDistDir:path.resolve(__dirname,'../frontend/dist') });
  let browser, serial = 0, release = () => {};
  const id = () => `result-browser-${++serial}`, parent = { role:'parent' }, errors = [];
  try {
    await c.app.ready();
    const base = await c.app.listen({ host:'127.0.0.1', port:smokePort() }); browser = await launchBrowser();
    const { childrenService, charactersService:chars, englishWordsService:words, wordBooksService:books, wordTestsService:tests, wordPracticeService:practice } = c.app.services;
    for (const [role,width,theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]) {
      const child = childrenService.createChild({ name:`结果收集${width}` });
      const actor = { role, ...(role === 'child' ? { child_id:child.id } : {}) };
      const token = c.app.jwt.sign({ ...actor, epoch:c.app.sessionEpoch() });
      const school = chars.createCharacter({ child_id:child.id, char:'学校', pinyin:'xué xiào' });
      const cloud = chars.createCharacter({ child_id:child.id, char:'云', pinyin:'yún' });
      const zhBook = books.create({ child_id:child.id, language:'zh', name:'语文结果' },parent);
      for (const entry of [school,cloud]) books.add(zhBook.id,{ character_id:entry.id },parent);
      const enBook = books.create({ child_id:child.id, language:'en', name:'英语结果' },parent);
      for (const word of ['May','June']) {
        const entry = words.createWord({ child_id:child.id, word, definition_zh:'月份', strict_case:true });
        books.add(enBook.id,{ english_word_id:entry.id },parent);
      }
      const zh = tests.create({ child_id:child.id, language:'zh', skill:'write', book_ids:[zhBook.id], request_id:id() },actor);
      const en = tests.create({ child_id:child.id, language:'en', skill:'write', mode:role === 'parent' ? 'parent_dictation' : 'self', book_ids:[enBook.id], request_id:id() },actor);
      for (const item of zh.items) tests.answer(zh.id,item.id,{ result:item.text === '学校' ? 'wrong' : 'correct', request_id:id() },actor);
      for (const item of en.items) tests.answer(en.id,item.id,{ ...(role === 'parent' ? { grade:item.text === 'May' ? 'prompted' : 'hesitant' } : { typed_answer:item.text === 'May' ? 'may' : 'June' }), request_id:id() },actor);
      const originalZh = tests.get(zh.id,actor), originalEn = tests.get(en.id,actor);
      const context = await browser.newContext({ viewport:{ width,height:width < 500 ? 844 : 1024 }, colorScheme:theme, hasTouch:true, reducedMotion:'reduce', serviceWorkers:'block' });
      try {
        await context.addInitScript(({ child,token,role,theme }) => {
          sessionStorage.setItem(`taskie_${role}_token`,token);sessionStorage.setItem('current_child',JSON.stringify(child));
          localStorage.setItem('taskie_theme',theme);localStorage.setItem('app_sound_muted','true');
        },{ child,token,role,theme });
        const page = await context.newPage();page.setDefaultTimeout(15000);page.on('pageerror',error => errors.push(error.message));
        await page.route('**/*',route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.goto(`${base}/child/${child.id}/word-test?language=zh&test=${zh.id}`,{ waitUntil:'domcontentloaded' });
        const opener = page.getByRole('button',{ name:'批量加入今日加练',exact:true });
        await opener.click();
        const modal = page.getByRole('dialog',{ name:'批量加入今日加练',exact:true });
        await modal.getByRole('checkbox',{ name:'收集学校',exact:true }).waitFor();
        assert.equal(await modal.getByRole('checkbox',{ name:'收集学校',exact:true }).isChecked(),true);
        assert.equal(await modal.getByRole('checkbox',{ name:'收集云',exact:true }).isChecked(),false);
        const schoolChoice = modal.locator(`[data-practice-choice="${zh.items.find(item => item.text === '学校').id}"]`);
        await schoolChoice.getByRole('button',{ name:'只练「校」（第 2 字）',exact:true }).click();
        await schoolChoice.getByRole('checkbox',{ name:'拼音不对',exact:true }).check();
        if (width === 320) await page.evaluate(() => document.documentElement.style.fontSize='24px');
        const fit = await modal.evaluate(el => ({ width:el.clientWidth, scroll:el.scrollWidth, buttons:[...el.querySelectorAll('button')].map(button => button.getBoundingClientRect().height) }));
        assert.ok(fit.scroll <= fit.width+1,JSON.stringify(fit)); assert.ok(fit.buttons.every(height => height >= 44));
        await modal.screenshot({ path:`/tmp/taskie-result-practice-${role}-${width}.png` });
        if (width === 320) {
          let reached, lose = true;
          const ready = new Promise(resolve => reached=resolve), gate = new Promise(resolve => release=resolve);
          await page.route('**/api/word-tests/*/practice',async route => {
            if (!lose) return route.continue();
            lose = false; reached(); await gate;
            const response = await route.fetch();assert.equal(response.status(),200);await route.abort('failed');
          });
          await modal.getByRole('button',{ name:'确认收集（1 项）',exact:true }).click();await ready;
          assert.equal(await modal.getByRole('button',{ name:'关闭',exact:true }).isDisabled(),true);
          await page.keyboard.press('Escape'); assert.equal(await modal.count(),1); release();
          await modal.getByRole('button',{ name:'按原内容重试',exact:true }).waitFor();
          await page.reload({ waitUntil:'domcontentloaded' });await opener.click();
          await modal.getByRole('button',{ name:'恢复草稿',exact:true }).click();
          await modal.getByRole('button',{ name:'按原内容重试',exact:true }).click();
          await modal.getByText('此前这次收集已保存，请在今日加练清单核对；不会重新加入后来手动移除的内容。',{ exact:true }).waitFor();
        } else {
          await modal.getByRole('button',{ name:'确认收集（1 项）',exact:true }).click();
          await modal.getByText('新增 2 项技能；其余与已有清单合并。',{ exact:true }).waitFor();
        }
        assert.deepEqual(tests.get(zh.id,actor),originalZh);
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_study_states WHERE child_id=?').get(child.id).n,0);
        const derived = c.db.prepare("SELECT id FROM characters WHERE child_id=? AND char='校'").get(child.id);
        assert.deepEqual(chars.getCharacter(derived.id).books.map(book => book.id),[zhBook.id]);
        await modal.getByRole('button',{ name:'去今日加练',exact:true }).click();await modal.waitFor({ state:'detached' });
        const queue = page.locator('[data-practice-queue]');
        await queue.locator('[data-practice-skill="write"]').getByText('校 · 待练',{ exact:true }).waitFor();
        await queue.locator('[data-practice-skill="recognize"]').getByText('校 · 待练',{ exact:true }).waitFor();
        // Repeated source selections merge; an active group and finished group are reported distinctly.
        const body = { selections:[{ item_id:zh.items.find(item => item.text === '学校').id, character_index:1, reasons:['needs_write','fix_pinyin'] }], request_id:id() };
        const first = practice.start(child.id,'zh',{ skill:'write',request_id:id() },actor);
        await page.goto(`${base}/child/${child.id}/word-test?language=zh&test=${zh.id}`,{ waitUntil:'domcontentloaded' });await opener.click();
        await schoolChoice.getByRole('button',{ name:'只练「校」（第 2 字）',exact:true }).click();
        await schoolChoice.getByRole('checkbox',{ name:'拼音不对',exact:true }).check();
        await modal.getByRole('button',{ name:'确认收集（1 项）',exact:true }).click();
        await modal.getByText('校 · 书写 · 已在练习中',{ exact:true }).waitFor();
        await modal.getByText('校 · 认读 · 已在待练清单',{ exact:true }).waitFor();
        await modal.getByRole('button',{ name:'返回结果，继续收集',exact:true }).click();
        assert.equal(await opener.evaluate(el => document.activeElement === el),true);
        for (const item of first.items) tests.answer(first.id,item.id,{ result:'correct', request_id:id() },actor);
        const completed = practice.collectTest(zh.id,{ ...body,request_id:id() },actor);
        assert.equal(completed.results.find(row => row.skill === 'write').status,'completed');
        // English spelling and parent dictation share defaults, editable skills and exact-case source IDs.
        await page.goto(`${base}/child/${child.id}/word-test?language=en&test=${en.id}`,{ waitUntil:'domcontentloaded' });await opener.click();
        assert.equal(await modal.getByRole('checkbox',{ name:'收集May',exact:true }).isChecked(),true);
        assert.equal(await modal.getByRole('checkbox',{ name:'收集June',exact:true }).isChecked(),false);
        const englishChoice = modal.locator(`[data-practice-choice="${en.items.find(item => item.text === 'May').id}"]`);
        await englishChoice.getByRole('checkbox',{ name:'认读',exact:true }).check();
        await modal.getByRole('button',{ name:'确认收集（1 项）',exact:true }).click();
        await modal.getByText('May · 默写 · 已加入待练',{ exact:true }).waitFor();
        await modal.getByText('May · 认读 · 已加入待练',{ exact:true }).waitFor();
        assert.deepEqual(tests.get(en.id,actor),originalEn);
        await modal.getByRole('button',{ name:'去今日加练',exact:true }).click();
        await queue.getByRole('heading',{ name:'今日加练 · 英语单词',exact:true }).waitFor();
        assert.equal(c.db.prepare('SELECT COUNT(*) n FROM point_logs WHERE child_id=?').get(child.id).n,1,'only the deliberately completed practice group settles a log');
        console.log(`PASS result collection ${role} ${width} ${theme}: defaults, single characters, skills, merge states, source snapshots, progress isolation, navigation${width === 320 ? ', uncertain write recovery' : ''}`);
      } finally { release(); await context.close(); }
    }
    assert.deepEqual(errors,[]);
  } finally { release(); await browser?.close(); await c.app.close();cleanupTestApp(c);c.db.close(); }
}
main().catch(error => { console.error(error);process.exitCode=1; });
