// Build first. Real API/database; no external dictionary or persistent user data.
const assert = require('node:assert/strict');
const path = require('node:path');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
const { getTodayDate, shiftDate } = require('../backend/src/utils/date');
async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Held lookup did not settle')),15000); })]); }
  finally { clearTimeout(timer); }
}

async function main() {
  const c = createTestApp({ dictDir: null, clientDistDir: path.resolve(__dirname, '../frontend/dist') });
  let browser;
  const errors = [];
  try {
    await c.app.ready(); const base = await c.app.listen({ host: '127.0.0.1', port: smokePort() });
    browser = await launchBrowser();
    const { childrenService, charactersService: chars, englishWordsService: english, wordBooksService: books, wordStudyService: study } = c.app.services;
    for (const [role, width, theme] of [['child',320,'light'],['parent',390,'dark'],['child',820,'dark'],['parent',1180,'light']]) {
      const child = childrenService.createChild({ name: `查询状态${role}${width}` });
      const word = chars.createCharacter({ child_id: child.id, char: '学校', pinyin: 'xué xiào', categories: ['write'] });
      const single = chars.createCharacter({ child_id: child.id, char: '校', pinyin: 'xiào', categories: ['fix_pinyin'] });
      const book = books.create({ child_id: child.id, language: 'zh', name: '课堂生词' }, { role: 'parent' });
      books.add(book.id, { character_id: word.id }, { role: 'parent' });
      const upper = english.createWord({ child_id: child.id, word: 'May', definition_zh: '已保存的五月释义', categories: ['write'], strict_case: true });
      const lower = english.createWord({ child_id: child.id, word: 'may', definition_zh: '可以', confirmed_case_variants: ['May'], categories: ['recognize'] });
      for (const language of ['zh','en']) for (const skill of ['recognize','write']) study.savePlan(child.id, skill, { days_of_week: [0,1,2,3,4,5,6] }, language);
      for (const [language, entry] of [['zh',word],['en',upper]]) c.db.prepare(`INSERT INTO word_study_states
        (id,child_id,language,character_id,english_word_id,skill,stage,next_due_date,last_review_date,failures) VALUES (?,?,?,?,?,'write',4,?,?,1)`)
        .run(`state-${entry.id}`, child.id, language, language === 'zh' ? entry.id : null, language === 'en' ? entry.id : null, shiftDate(getTodayDate(),30), getTodayDate());
      const token = c.app.jwt.sign({ role, ...(role === 'child' ? { child_id: child.id } : {}), epoch: c.app.sessionEpoch() });
      const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 1024 }, colorScheme: theme, hasTouch: true, reducedMotion: 'reduce', serviceWorkers: 'block' });
      let releaseRead = () => {};
      try {
        await context.addInitScript(({ child, token, role, theme }) => {
          sessionStorage.setItem(`taskie_${role}_token`, token); sessionStorage.setItem('current_child',JSON.stringify(child));
          localStorage.setItem('taskie_theme',theme); localStorage.setItem('app_sound_muted','true');
        }, { child, token, role, theme });
        const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.goto(`${base}/child/${child.id}/today`, { waitUntil: 'domcontentloaded' });
        await page.getByRole('button',{ name:'查字 / 查词',exact:true }).click();
        const dialog = page.getByRole('dialog',{ name:'查字 / 查词',exact:true });
        let input = dialog.getByLabel('汉字或英文',{ exact:true });
        await input.fill('学校');
        const panel = dialog.locator('[data-word-entry-learning]');
        await panel.getByText('「学校」· 手工标记：未掌握',{exact:true}).waitFor();
        await panel.getByText('课堂生词',{exact:true}).waitFor();
        assert.match(await panel.locator('[data-entry-skill="write"]').innerText(), /复习中/);
        chars.markMastered(word.id,true);
        await panel.getByRole('button',{name:'重新读取学习状态',exact:true}).click();
        await panel.getByText('「学校」· 手工标记：已掌握',{exact:true}).waitFor();
        chars.markMastered(word.id,false);
        await input.press('Enter');
        await panel.getByText('「学校」· 手工标记：未掌握',{exact:true}).waitFor();
        await panel.getByRole('button',{ name:'修改要求',exact:true }).click();
        let editor = page.getByRole('dialog',{ name:'修改学习要求',exact:true });
        if (width === 390) await editor.screenshot({ path:'/tmp/taskie-lookup-learning-edit.png' });
        assert.equal(await editor.getByLabel('会写',{exact:true}).isDisabled(), role === 'child');
        await editor.getByLabel('笔画要改正',{exact:true}).check();
        await editor.getByLabel('会解释',{exact:true}).check();
        if (width === 390) {
          let arrived; const started = new Promise(resolve => { arrived = resolve; });
          const gate = new Promise(resolve => { releaseRead = resolve; });
          await page.route(`**/api/children/${child.id}/word-entry-learning/zh/${word.id}`,async route => { arrived(); await gate; await route.continue(); },{times:1});
          await editor.getByRole('button',{ name:'保存要求',exact:true }).click(); await bounded(started);
          await page.keyboard.press('Escape'); assert.equal(await editor.isVisible(),true);
          assert.equal(await input.isDisabled(),true); releaseRead();
        } else await editor.getByRole('button',{ name:'保存要求',exact:true }).click();
        await editor.waitFor({state:'detached'});
        assert.equal(c.db.prepare('SELECT stage FROM word_study_states WHERE character_id = ?').get(word.id).stage,4);
        assert.ok(chars.getCharacter(word.id).categories.includes('fix_strokes'));
        await panel.getByText(/口头解释 · 待掌握/).waitFor();
        await panel.getByRole('button',{ name:'需要重新学习',exact:true }).click();
        editor = page.getByRole('dialog',{ name:'需要重新学习',exact:true });
        assert.equal(await editor.getByLabel('书写',{exact:true}).isChecked(),true);
        assert.equal(await editor.getByLabel('认读',{exact:true}).isChecked(),false);
        await editor.getByRole('button',{ name:'确认加入后续学习',exact:true }).click(); await editor.waitFor({state:'detached'});
        const state = c.db.prepare('SELECT * FROM word_study_states WHERE character_id = ?').get(word.id);
        assert.equal(state.stage,0); assert.equal(state.next_due_date,shiftDate(getTodayDate(),1));
        await dialog.getByRole('button',{name:'单独查询「校」',exact:true}).click();
        await panel.getByText('「校」· 手工标记：未掌握',{exact:true}).waitFor();
        assert.deepEqual(chars.getCharacter(single.id).categories,['fix_pinyin']);

        if (width === 820) {
          let arrived, finished;
          const started = new Promise(resolve => { arrived = resolve; });
          const done = new Promise(resolve => { finished = resolve; });
          const gate = new Promise(resolve => { releaseRead = resolve; });
          await page.route(`**/api/children/${child.id}/word-entry-learning?language=zh&text=${encodeURIComponent('学校')}`,async route => {
            try {
              const response = await route.fetch(); arrived(); await gate;
              try { await route.fulfill({response}); } catch (error) { if (!/already handled|has been closed|context disposed/i.test(error.message)) throw error; }
            } finally { finished(); }
          },{times:1});
          await input.fill('学校'); await bounded(started);
          await input.fill('校'); await panel.getByText('「校」· 手工标记：未掌握',{exact:true}).waitFor();
          releaseRead(); await bounded(done);
          assert.equal(await panel.getByText('「学校」· 手工标记：未掌握',{exact:true}).count(),0);

          await panel.getByRole('button',{ name:'修改要求',exact:true }).click();
          editor = page.getByRole('dialog',{ name:'修改学习要求',exact:true });
          await editor.getByLabel('不会认读',{ exact:true }).check();
          chars.setCategories(single.id, ['fix_pinyin', 'error_prone'], { role: 'parent' });
          await editor.getByRole('button',{ name:'保存要求',exact:true }).click();
          await editor.getByRole('alert').filter({ hasText: '词条已有新修改' }).waitFor();
          await page.keyboard.press('Escape'); await editor.waitFor({ state: 'detached' });
          await panel.getByRole('button',{ name:'重新读取学习状态',exact:true }).click();
          await panel.getByText('易错字',{ exact:true }).waitFor();
          await panel.getByRole('button',{ name:'修改要求',exact:true }).click();
          editor = page.getByRole('dialog',{ name:'修改学习要求',exact:true });
          await editor.getByRole('button',{ name:'恢复草稿',exact:true }).click();
          assert.equal(await editor.getByLabel('不会认读',{ exact:true }).isChecked(), true);
          assert.equal(await editor.getByLabel('易错字',{ exact:true }).isChecked(), true);
          assert.equal(await editor.getByLabel('易错字',{ exact:true }).isDisabled(), true);
          await editor.getByRole('button',{ name:'保存要求',exact:true }).click();
          await editor.waitFor({ state: 'detached' });
          assert.deepEqual(chars.getCharacter(single.id).categories, ['fix_pinyin', 'needs_recognize', 'error_prone']);

          chars.deleteCharacter(single.id, { role: 'parent' });
          await panel.getByRole('button',{ name:'重新读取学习状态',exact:true }).click();
          await dialog.getByRole('button',{ name:/加入生字生词本/ }).waitFor();
          await dialog.getByRole('button',{ name:/加入生字生词本/ }).click();
          await panel.getByText('「校」· 手工标记：未掌握',{ exact:true }).waitFor();
          const recreated = chars.listCharacters({ child_id: child.id }).find(row => row.char === '校');
          assert.ok(recreated && recreated.id !== single.id);
        }

        await input.fill('May'); await input.press('Enter');
        await panel.getByText('「May」· 手工标记：未掌握',{exact:true}).waitFor();
        await panel.getByText('默写大小写：严格区分（可在单词本详情中修改）',{exact:true}).waitFor();
        assert.equal(await dialog.getByRole('button',{name:'加入单词本',exact:true}).count(),0);
        await panel.locator('[data-saved-learning-content]').getByText('已保存的五月释义',{exact:true}).waitFor();
        assert.equal(english.getWord(upper.id).definition_zh,'已保存的五月释义');
        english.markMastered(upper.id,true);
        await dialog.getByLabel('汉字或英文',{exact:true}).press('Enter');
        await panel.getByText('「May」· 手工标记：已掌握',{exact:true}).waitFor();
        english.markMastered(upper.id,false);
        input = dialog.getByLabel('汉字或英文',{exact:true}); await input.fill('may'); await input.press('Enter');
        await panel.getByText('「may」· 手工标记：未掌握',{exact:true}).waitFor();
        assert.equal(english.getWord(lower.id).is_mastered,false);

        if (width === 820) {
          const lowerOnlyDict = {
            available: true, index_ready: true, query: 'May', suggestions: [],
            exact_matches: [{ word: 'may', pos: 'modal verb', phonetic_uk: 'meɪ', senses: [{ id: 's1', definition_zh: '词典小写释义', definition_en: '' }] }],
          };
          const safeFulfill = async (route, options) => {
            try { await route.fulfill(options); }
            catch (error) { if (!/already handled|has been closed|context disposed/i.test(error.message)) throw error; }
          };
          // Order 1: dictionary returns lowercase-only match before saved-entry lookup resolves.
          let dictDone, statusArrived, statusDone;
          const dictSent = new Promise(resolve => { dictDone = resolve; });
          const entryArrived = new Promise(resolve => { statusArrived = resolve; });
          const entryDone = new Promise(resolve => { statusDone = resolve; });
          const gate1 = new Promise(resolve => { releaseRead = resolve; });
          await page.route('**/api/dictionary/lookup?word=May', async route => {
            await safeFulfill(route, { status: 200, contentType: 'application/json', body: JSON.stringify(lowerOnlyDict) });
            dictDone();
          }, { times: 1 });
          await page.route(`**/api/children/${child.id}/word-entry-learning?language=en&text=May`, async route => {
            try {
              await bounded(dictSent);
              const response = await route.fetch();
              statusArrived();
              await gate1;
              await safeFulfill(route, { response });
            } finally { statusDone(); }
          }, { times: 1 });
          await input.fill('May'); await input.press('Enter');
          await bounded(entryArrived);
          await dialog.locator('span').filter({ hasText: /^may$/ }).waitFor();
          await dialog.locator('[data-dictionary-entry-notice]').filter({ hasText: '词典近似匹配：may；当前管理：May' }).waitFor();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          releaseRead(); await bounded(entryDone);
          await panel.getByText('「May」· 手工标记：未掌握', { exact: true }).waitFor();
          await panel.locator('[data-saved-learning-content]').getByText('已保存的五月释义', { exact: true }).waitFor();
          assert.equal(await panel.getByText('「may」· 手工标记：未掌握', { exact: true }).count(), 0);
          assert.equal(await dialog.getByRole('button', { name: '加入单词本', exact: true }).count(), 0);

          // Order 2: saved-entry lookup resolves before lowercase-only dictionary response arrives.
          await input.fill('may'); await input.press('Enter');
          await panel.getByText('「may」· 手工标记：未掌握', { exact: true }).waitFor();
          let dict2Arrived, dict2Done;
          const dictLookupArrived = new Promise(resolve => { dict2Arrived = resolve; });
          const dictLookupDone = new Promise(resolve => { dict2Done = resolve; });
          const gate2 = new Promise(resolve => { releaseRead = resolve; });
          await page.route('**/api/dictionary/lookup?word=May', async route => {
            try {
              dict2Arrived();
              await gate2;
              await safeFulfill(route, { status: 200, contentType: 'application/json', body: JSON.stringify(lowerOnlyDict) });
            } finally { dict2Done(); }
          }, { times: 1 });
          await input.fill('May'); await input.press('Enter');
          await bounded(dictLookupArrived);
          await panel.getByText('「May」· 手工标记：未掌握', { exact: true }).waitFor();
          releaseRead(); await bounded(dictLookupDone);
          await dialog.locator('span').filter({ hasText: /^may$/ }).waitFor();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          await panel.getByText('「May」· 手工标记：未掌握', { exact: true }).waitFor();
          await panel.locator('[data-saved-learning-content]').getByText('已保存的五月释义', { exact: true }).waitFor();
          assert.equal(await panel.getByText('「may」· 手工标记：未掌握', { exact: true }).count(), 0);
          await panel.getByRole('button', { name: '修改要求', exact: true }).click();
          editor = page.getByRole('dialog', { name: '修改学习要求', exact: true });
          await editor.getByLabel('易错词', { exact: true }).check();
          await editor.getByRole('button', { name: '保存要求', exact: true }).click();
          await editor.waitFor({ state: 'detached' });
          assert.equal(english.getWord(upper.id).categories.includes('error_prone'), true);
          assert.equal(english.getWord(lower.id).categories.includes('error_prone'), false);
        }

        if (width === 390) {
          // Commit succeeds but the response is lost. A stale retry must not reset later study.
          await input.fill('May'); await input.press('Enter');
          await panel.getByText('「May」· 手工标记：未掌握',{exact:true}).waitFor();
          await panel.getByRole('button',{name:'需要重新学习',exact:true}).click();
          editor = page.getByRole('dialog',{name:'需要重新学习',exact:true});
          let original;
          await page.route(`**/api/children/${child.id}/word-entry-learning/en/${upper.id}`,async route => {
            original = route.request().postDataJSON(); const result = await route.fetch(); assert.equal(result.status(),200); await route.abort('failed');
          },{times:1});
          await editor.getByRole('button',{name:'确认加入后续学习',exact:true}).click();
          await editor.getByRole('button',{name:'按原内容重试',exact:true,disabled:false}).waitFor();
          c.db.prepare('UPDATE word_study_states SET stage = 2 WHERE english_word_id = ?').run(upper.id);
          await page.keyboard.press('Escape'); await editor.waitFor({state:'detached'});
          await panel.getByRole('button',{name:'需要重新学习',exact:true}).click();
          editor = page.getByRole('dialog',{name:'需要重新学习',exact:true});
          await editor.getByRole('button',{name:'恢复草稿',exact:true}).click();
          const request = page.waitForRequest(req => req.url().endsWith(`/word-entry-learning/en/${upper.id}`) && req.method() === 'POST');
          await editor.getByRole('button',{name:'按原内容重试',exact:true}).click();
          assert.deepEqual((await request).postDataJSON(),original); await editor.waitFor({state:'detached'});
          assert.equal(c.db.prepare('SELECT stage FROM word_study_states WHERE english_word_id = ?').get(upper.id).stage,2);
        }
        if (width === 320) await page.evaluate(() => document.documentElement.style.fontSize = '24px');
        await panel.screenshot({ path:`/tmp/taskie-lookup-learning-${width}.png` });
        const geometry = await panel.evaluate(element => ({ width: element.clientWidth, scroll: element.scrollWidth,
          buttons: [...element.querySelectorAll('button')].map(button => ({width:button.getBoundingClientRect().width,height:button.getBoundingClientRect().height})) }));
        assert.ok(geometry.scroll <= geometry.width + 1,JSON.stringify(geometry));
        assert.ok(geometry.buttons.every(button => button.width >= 44 && button.height >= 44));
        // A refresh retains the current entry, but stale content cannot be edited.
        // A repeated May lookup keeps the previous title visible. Settle the Enter
        // request before intercepting the manual refresh on the same URL.
        const mayUrl = `${base}/api/children/${child.id}/word-entry-learning?language=en&text=May`;
        await input.fill('May');
        const [lookupResponse] = await Promise.all([
          page.waitForResponse(response => response.url() === mayUrl && response.request().method() === 'GET'),
          input.press('Enter'),
        ]);
        assert.equal(lookupResponse.status(), 200);
        assert.equal(await lookupResponse.finished(), null);
        const savedTitle = panel.getByText('「May」· 手工标记：未掌握',{exact:true});
        await savedTitle.waitFor();
        await panel.getByRole('button',{ name:'修改要求',exact:true,disabled:false }).waitFor();
        let arrived;
        const started = new Promise(resolve => { arrived = resolve; });
        const held = new Promise(resolve => { releaseRead = resolve; });
        await page.route(mayUrl,async route => {
          arrived(); await held;
          await route.fulfill({ status:503, contentType:'application/json',body:JSON.stringify({message:'临时读取失败'}) });
        },{times:1});
        await panel.getByRole('button',{name:'重新读取学习状态',exact:true}).click(); await bounded(started);
        assert.equal(await savedTitle.isVisible(),true);
        assert.equal(await panel.getByRole('button',{name:'修改要求',exact:true}).isDisabled(),true);
        assert.equal(await panel.getByRole('button',{name:'打开词条详情',exact:true}).isDisabled(),true);
        assert.equal(await dialog.getByRole('button',{name:'加入单词本',exact:true}).count(),0);
        releaseRead();
        await panel.getByRole('alert').filter({hasText:'当前显示上次读取的数据'}).waitFor();
        assert.equal(await savedTitle.isVisible(),true);
        assert.equal(await panel.getByRole('button',{name:'修改要求',exact:true}).isDisabled(),true);
        await panel.getByRole('button',{name:'重试读取学习状态',exact:true}).click();
        await panel.getByRole('alert').waitFor({state:'detached'});
        await panel.getByRole('button',{name:'打开词条详情',exact:true}).click();
        let detail = page.getByRole('dialog',{name:'May',exact:true});
        await detail.waitFor(); await dialog.waitFor({state:'detached'});
        await page.waitForURL(url => url.pathname === `/child/${child.id}/characters` && url.searchParams.get('lang') === 'en' && !url.searchParams.has('entry'));
        assert.equal(await page.getByRole('dialog').count(),1);
        assert.ok(await detail.evaluate(el => el.contains(document.activeElement)), 'detail owns keyboard focus');
        await detail.getByText('已保存的五月释义',{exact:true}).waitFor();
        await page.keyboard.press('Escape'); await detail.waitFor({state:'detached'});

        // Same-page lookup reuses detail handlers even with a filter hiding this word.
        await page.getByPlaceholder('搜索单词、释义或单元…',{exact:true}).fill('看不到May的筛选');
        await page.getByRole('button',{name:/查词 · 收录单词/}).click();
        const bookLookup = page.getByRole('dialog',{name:'查词与收录单词',exact:true});
        await bookLookup.getByPlaceholder('输入英文单词或短语，如 apple / May / look after',{exact:true}).fill('May');
        await bookLookup.getByPlaceholder('输入英文单词或短语，如 apple / May / look after',{exact:true}).press('Enter');
        await bookLookup.getByRole('button',{name:'打开词条详情',exact:true}).click();
        await detail.waitFor(); await bookLookup.waitFor({state:'detached'});
        assert.equal(await page.getByRole('dialog').count(),1);
        await page.keyboard.press('Escape'); await detail.waitFor({state:'detached'});
        if (width === 1180) {
          let staleArrived, staleDone;
          const staleListArrived = new Promise(resolve => { staleArrived = resolve; });
          const staleListDone = new Promise(resolve => { staleDone = resolve; });
          const staleGate = new Promise(resolve => { releaseRead = resolve; });
          await page.route(`**/api/english-words?child_id=${child.id}`, async route => {
            try {
              const response = await route.fetch();
              staleArrived();
              await staleGate;
              try { await route.fulfill({ response }); }
              catch (error) { if (!/already handled|has been closed|context disposed/i.test(error.message)) throw error; }
            } finally { staleDone(); }
          }, { times: 1 });
          await page.evaluate(() => window.dispatchEvent(new Event('pageshow')));
          await bounded(staleListArrived);

          const remoteEn = english.createWord({child_id:child.id,word:'remote',definition_zh:'另一设备新加的词'});
          await page.getByRole('button',{name:/查词 · 收录单词/}).click();
          await bookLookup.getByPlaceholder('输入英文单词或短语，如 apple / May / look after',{exact:true}).fill('remote');
          await bookLookup.getByPlaceholder('输入英文单词或短语，如 apple / May / look after',{exact:true}).press('Enter');
          await bookLookup.getByRole('button',{name:'打开词条详情',exact:true}).click();
          releaseRead(); await bounded(staleListDone);
          const remoteDetail = page.getByRole('dialog',{name:'remote',exact:true});
          await remoteDetail.waitFor(); await bookLookup.waitFor({state:'detached'});
          await remoteDetail.getByText('另一设备新加的词',{exact:true}).waitFor();
          await page.keyboard.press('Escape'); await remoteDetail.waitFor({state:'detached'});

          await page.getByRole('button',{name:/查词 · 收录单词/}).click();
          await bookLookup.getByPlaceholder('输入英文单词或短语，如 apple / May / look after',{exact:true}).fill('remote');
          await bookLookup.getByPlaceholder('输入英文单词或短语，如 apple / May / look after',{exact:true}).press('Enter');
          await bookLookup.getByRole('button',{name:'打开词条详情',exact:true}).waitFor();
          english.deleteWord(remoteEn.id,{role:'parent'});
          await bookLookup.getByRole('button',{name:'打开词条详情',exact:true}).click();
          await bookLookup.waitFor({state:'detached'});
          await page.getByRole('alert').filter({hasText:'该单词已被移除，请重新查询'}).waitFor();
          assert.equal(await page.getByRole('dialog').count(),0);
        }

        await page.goto(`${base}/child/${child.id}/today`,{waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'查字 / 查词',exact:true}).click();
        input = dialog.getByLabel('汉字或英文',{exact:true}); await input.fill('学校');
        await panel.getByText('「学校」· 手工标记：未掌握',{exact:true}).waitFor();
        await panel.getByRole('button',{name:'打开词条详情',exact:true}).click();
        detail = page.getByRole('dialog',{name:'生词笔顺与临摹',exact:true});
        await detail.waitFor(); await dialog.waitFor({state:'detached'});
        await page.waitForURL(url => url.pathname === `/child/${child.id}/characters` && url.searchParams.get('lang') === 'zh' && !url.searchParams.has('entry'));
        await page.keyboard.press('Escape'); await detail.waitFor({state:'detached'});
        if (width === 1180) {
          const remoteZh = chars.createCharacter({child_id:child.id,char:'飞',pinyin:'fēi'});
          await page.getByRole('button',{name:/查笔画/}).click();
          const strokeLookup = page.getByRole('dialog',{name:'实时查笔画',exact:true});
          await strokeLookup.getByLabel('汉字或词语',{exact:true}).fill('飞');
          await strokeLookup.getByRole('button',{name:'打开词条详情',exact:true}).click();
          const remoteZhDetail = page.getByRole('dialog',{name:'生字笔顺与临摹',exact:true});
          await remoteZhDetail.waitFor(); await strokeLookup.waitFor({state:'detached'});
          await page.keyboard.press('Escape'); await remoteZhDetail.waitFor({state:'detached'});

          await page.getByRole('button',{name:/查笔画/}).click();
          await strokeLookup.getByLabel('汉字或词语',{exact:true}).fill('飞');
          await strokeLookup.getByRole('button',{name:'打开词条详情',exact:true}).waitFor();
          chars.deleteCharacter(remoteZh.id,{role:'parent'});
          await strokeLookup.getByRole('button',{name:'打开词条详情',exact:true}).click();
          await strokeLookup.waitFor({state:'detached'});
          await page.getByRole('alert').filter({hasText:'该字词已被移除，请重新查询'}).waitFor();
          assert.equal(await page.getByRole('dialog').count(),0);
        }
        // A link to another child's row must never expose its detail.
        const other = childrenService.createChild({name:`其它孩子${width}`});
        const foreign = english.createWord({child_id:other.id,word:'secret',definition_zh:'不能出现的内容'});
        await page.goto(`${base}/child/${child.id}/characters?lang=en&entry=${foreign.id}`,{waitUntil:'domcontentloaded'});
        await page.getByRole('alert').filter({hasText:'该单词已被移除，请重新查询'}).waitFor();
        assert.equal(await page.getByRole('dialog').count(),0);
        assert.equal(await page.getByText('不能出现的内容',{exact:true}).count(),0);

        study.savePlan(child.id,'write',{enabled:false},'en');
        const plansBefore = study.plans(child.id,'en');
        await page.goto(`${base}/child/${child.id}/today`,{waitUntil:'domcontentloaded'});
        await page.getByRole('button',{name:'查字 / 查词',exact:true}).click();
        input = dialog.getByLabel('汉字或英文',{exact:true}); await input.fill('May'); await input.press('Enter');
        await panel.getByText('未启用此技能的学习计划',{exact:true}).waitFor();
        if (role === 'parent') {
          await panel.getByRole('button',{name:'配置默写计划',exact:true}).click();
          await page.waitForURL(url => url.pathname === '/parent/word-plans' && url.searchParams.get('child') === child.id && url.searchParams.get('language') === 'en' && url.searchParams.get('skill') === 'write');
          const card = page.locator('[data-plan-skill="write"]');
          await card.getByRole('heading',{name:'英语单词默写',exact:true}).waitFor();
          assert.equal(await page.locator('[data-plan-skill]').first().getAttribute('data-plan-skill'),'write');
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-plan-skill') === 'write');
          assert.equal(await card.getByRole('checkbox',{name:'未开启',exact:true}).isChecked(),false);
          assert.deepEqual(study.plans(child.id,'en'),plansBefore,'navigation never changes the saved plan');
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.getByRole('tab',{name:/语文字词计划/}).click();
          await page.locator('[data-plan-skill="recognize"]').getByRole('heading',{name:'语文字词认读',exact:true}).waitFor();
          assert.equal(await page.locator('[data-plan-skill]').first().getAttribute('data-plan-skill'),'recognize');
        } else {
          assert.equal(await panel.getByRole('button',{name:/配置.*计划/}).count(),0);
          await page.keyboard.press('Escape'); await dialog.waitFor({state:'detached'});
        }
        console.log(`PASS lookup learning ${role} ${width} ${theme}`);
      } finally { releaseRead(); await context.close(); }
    }
    assert.deepEqual(errors,[]);
  } finally { await browser?.close(); await c.app.close(); cleanupTestApp(c); c.db.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
