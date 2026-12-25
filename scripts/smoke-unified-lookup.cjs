// Build first. Parent/child homepage, real API, temporary dictionary and database.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { browserEngine, launchBrowser, smokePort } = require('./browser-env.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
const { writeAudioFixture } = require('../backend/test/dictionary-audio-fixture');

async function bounded(promise) {
  let timer;
  try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Held query did not settle')), 15000); })]); }
  finally { clearTimeout(timer); }
}

async function main() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taskie-unified-lookup-'));
  const dictDir = path.join(root, 'dicts'); writeAudioFixture(dictDir);
  const ctx = createTestApp({ dictDir, dictCacheDir: path.join(root, 'cache'), clientDistDir: path.resolve(__dirname, '../frontend/dist') });
  let browser;
  try {
    await ctx.app.ready();
    const base = await ctx.app.listen({ host: '127.0.0.1', port: smokePort() });
    const api = async (method, url, payload) => { const r = await ctx.app.inject({ method, url: `/api${url}`, payload }); assert.ok(r.statusCode < 300, r.body); return r.json(); };
    browser = await launchBrowser(); const errors = [];
    for (const role of ['child', 'parent']) for (const [width, theme] of [[390, 'light'], [820, 'dark']]) {
      const child = await api('POST', '/children', { name: `统一查询${role}${width}` });
      const token = ctx.app.jwt.sign({ role, ...(role === 'child' ? { child_id: child.id } : {}), epoch: ctx.app.sessionEpoch() });
      const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 1024 }, colorScheme: theme, hasTouch: true, isMobile: browserEngine() === 'webkit', serviceWorkers: 'block', reducedMotion: 'reduce' });
      let release = () => {};
      try {
        await context.addInitScript(({ token, role, child, theme }) => {
          sessionStorage.setItem(`taskie_${role}_token`, token); sessionStorage.setItem('current_child', JSON.stringify(child));
          localStorage.setItem('taskie_theme', theme); localStorage.setItem('app_sound_muted', 'true');
          const NativeAudio = window.Audio; window.__lookupPlayed = [];
          window.Audio = function(src) { const audio = new NativeAudio(src); audio.addEventListener('ended', () => window.__lookupPlayed.push(audio.duration)); return audio; };
        }, { token, role, child, theme });
        const page = await context.newPage(); page.setDefaultTimeout(15000); page.on('pageerror', error => errors.push(error.message));
        await page.route('**/*', route => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
        await page.goto(`${base}/child/${child.id}/today`, { waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => document.querySelector('#app').__vue_app__.config.globalProperties.$pinia._s.get('calendar')?.ready);
        const opener = page.getByRole('button', { name: '查字 / 查词', exact: true });
        await opener.tap();
        const dialog = page.getByRole('dialog', { name: '查字 / 查词', exact: true });
        let input = dialog.getByLabel('汉字或英文', { exact: true });
        await input.waitFor(); await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '汉字或英文');
        assert.equal(await input.inputValue(), '', 'homepage lookup starts empty');
        const history = dialog.getByRole('region', { name: '最近查询', exact: true });
        const collection = dialog.getByRole('region', { name: '本次收录', exact: true });
        assert.equal(await collection.count(), 0);
        await history.getByText('暂无查询记录', { exact: true }).waitFor();
        async function checkContinue(text) {
          await dialog.getByRole('button', { name: '继续查下一个', exact: true }).tap();
          assert.deepEqual(await input.evaluate(el => ({ focused: el === document.activeElement, start: el.selectionStart, end: el.selectionEnd, value: el.value,
            visible: el.getBoundingClientRect().top >= 0 && el.getBoundingClientRect().bottom <= innerHeight })),
          { focused: true, start: 0, end: text.length, value: text, visible: true });
          assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
        }
        let dictionaryReads = 0;
        page.on('request', r => { if (new URL(r.url()).pathname.startsWith('/api/dictionary/lookup')) dictionaryReads++; });
        await input.fill('学apple'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await dialog.getByRole('alert').getByText(/中英混合/).waitFor();
        assert.equal(await dialog.getByRole('button', { name: /加入生字生词本/ }).isDisabled(), true);
        assert.equal(dictionaryReads, 0);
        await history.getByText('暂无查询记录', { exact: true }).waitFor();

        // Pinyin during composition must not switch to English or issue dictionary reads.
        await input.dispatchEvent('compositionstart'); await input.fill('chuntian'); await input.press('Enter');
        assert.equal(await dialog.getByText('录入英语单词本', { exact: true }).count(), 0); assert.equal(dictionaryReads, 0);
        await input.fill('春天'); await input.dispatchEvent('compositionend', { data: '春天' });
        await dialog.getByRole('button', { name: /加入生字生词本/ }).tap();
        await dialog.getByText(/成功将「春天」加入/).waitFor();
        await collection.getByText('本次收录（1）', { exact: true }).waitFor();
        await collection.getByRole('listitem').filter({ hasText: /^春天$/ }).waitFor();
        await history.getByRole('button', { name: '重新查询 春天', exact: true }).waitFor();
        await checkContinue('春天');
        assert.deepEqual((await api('GET', `/characters?child_id=${child.id}`)).map(item => item.char), ['春天']);

        // Submitting English replaces the content, carries the complete input and queries automatically.
        await input.fill('record'); await input.press('Enter');
        await dialog.getByText('录入英语单词本', { exact: true }).waitFor();
        await collection.getByText('本次收录（1）', { exact: true }).waitFor();
        input = dialog.getByLabel('汉字或英文', { exact: true });
        await dialog.locator('span').filter({ hasText: /^英 \/ˈrekɔːd\/$/ }).waitFor();
        assert.equal(await input.inputValue(), 'record');
        assert.equal(await dialog.getByLabel('收录到词本', { exact: true }).count(), role === 'child' ? 0 : 1);
        await dialog.getByPlaceholder('例如：n. 苹果').fill('课堂记录');
        let arrived, finished;
        let gate = new Promise(resolve => { release = resolve; });
        const saving = new Promise(resolve => { arrived = resolve; });
        const doneSave = new Promise(resolve => { finished = resolve; });
        await page.route('**/api/english-words', async route => {
          try { arrived(); await gate; await route.continue(); } finally { finished(); }
        }, { times: 1 });
        await dialog.getByRole('button', { name: '加入单词本', exact: true }).tap(); await bounded(saving);
        await page.keyboard.press('Escape'); assert.equal(await dialog.isVisible(), true);
        assert.equal(await input.isDisabled(), true);
        assert.equal(await dialog.getByLabel('英文词条 *', { exact: true }).isDisabled(), true);
        assert.equal(await dialog.getByRole('button', { name: '查询', exact: true }).isDisabled(), true);
        assert.equal(await history.getByRole('button', { name: '清空查询记录', exact: true }).isDisabled(), true);
        assert.equal(await history.getByRole('button', { name: '重新查询 春天', exact: true }).isDisabled(), true);
        release(); await bounded(doneSave);
        await dialog.getByText('成功将「record」加入单词本！', { exact: true }).waitFor();
        await collection.getByText('本次收录（2）', { exact: false }).waitFor();
        await collection.getByText('汉字词 1 · 英语 1', { exact: true }).waitFor();
        await dialog.getByText('✅ 已在单词本中', { exact: true }).waitFor();
        assert.equal(await dialog.isVisible(), true, 'English collection keeps the lookup open like Chinese collection');
        assert.equal(await input.inputValue(), 'record');
        assert.equal(await dialog.getByRole('button', { name: '加入单词本', exact: true }).count(), 0);
        await dialog.getByRole('button', { name: '修改要求', exact: true }).waitFor({ state: 'visible' });
        assert.equal(await dialog.getByRole('button', { name: '加入今日加练', exact: true }).isEnabled(), true);
        await history.getByRole('button', { name: '重新查询 春天', exact: true }).waitFor();
        await history.getByRole('button', { name: '重新查询 record', exact: true }).waitFor();
        await checkContinue('record');
        await history.getByRole('button', { name: '重新查询 春天', exact: true }).tap();
        await dialog.getByText('已在生字生词本', { exact: true }).waitFor();
        input = dialog.getByLabel('汉字或英文', { exact: true });
        assert.equal(await input.inputValue(), '春天');
        await history.getByRole('button', { name: '重新查询 record', exact: true }).tap();
        await dialog.getByText('✅ 已在单词本中', { exact: true }).waitFor();
        input = dialog.getByLabel('汉字或英文', { exact: true });
        assert.equal(await input.inputValue(), 'record');
        const saved = (await api('GET', `/english-words?child_id=${child.id}`));
        assert.equal(await collection.getByRole('listitem').count(), 2, 'querying existing entries does not increase the collection');
        assert.equal(saved.length, 1); assert.equal(saved[0].word, 'record'); assert.equal(saved[0].definition_zh, '课堂记录');
        assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
        // Continue collecting a second word without reopening the dialog, then switch back
        // to the first entry and verify its saved definition and no duplicate add control.
        await input.fill('book'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await dialog.getByLabel('英文词条 *', { exact: true }).waitFor();
        await dialog.getByPlaceholder('例如：n. 苹果').fill('书本');
        await dialog.getByRole('button', { name: '加入单词本', exact: true }).tap();
        await dialog.getByText('成功将「book」加入单词本！', { exact: true }).waitFor();
        await collection.getByText('book', { exact: true }).waitFor();
        assert.equal(await collection.getByRole('listitem').count(), 3);
        await dialog.getByText('✅ 已在单词本中', { exact: true }).waitFor();
        assert.equal(await dialog.getByText('成功将「record」加入单词本！', { exact: true }).count(), 0);
        assert.equal((await api('GET', `/english-words?child_id=${child.id}`)).length, 2);
        await input.fill('record'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await dialog.locator('[data-saved-learning-content]').getByText('课堂记录', { exact: true }).waitFor();
        assert.equal(await dialog.getByRole('button', { name: '加入单词本', exact: true }).count(), 0);

        // A delayed approximate dictionary result must not replace the form's identity
        // while a new entry is being saved, even when all definition fields were blank.
        let releaseDictionary, releaseSave, dictionaryArrived, saveArrived;
        const dictionaryGate = new Promise(resolve => { releaseDictionary = resolve; });
        const saveGate = new Promise(resolve => { releaseSave = resolve; });
        const dictionaryStarted = new Promise(resolve => { dictionaryArrived = resolve; });
        const saveStarted = new Promise(resolve => { saveArrived = resolve; });
        release = () => { releaseDictionary(); releaseSave(); };
        await page.route('**/api/dictionary/lookup?word=LATEWORD', async route => {
          dictionaryArrived(); await dictionaryGate;
          await route.fulfill({ json: { exact_matches: [{ word: 'lateword', definition_zh: '迟到的近似匹配' }], suggestions: [] } });
        }, { times: 1 });
        await page.route('**/api/english-words', async route => { saveArrived(); await saveGate; await route.continue(); }, { times: 1 });
        await input.fill('LATEWORD'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await bounded(dictionaryStarted);
        await dialog.getByRole('button', { name: '加入单词本', exact: true }).tap(); await bounded(saveStarted);
        releaseDictionary();
        await dialog.locator('[data-dictionary-entry-notice]').getByText(/当前管理：LATEWORD/).waitFor();
        assert.equal(await dialog.getByLabel('英文词条 *', { exact: true }).inputValue(), 'LATEWORD');
        assert.equal(await dialog.getByLabel('中文释义', { exact: true }).inputValue(), '');
        // Even if the post-save learning refresh fails once, keep the entry marked collected
        // without flashing back the create form or duplicate add button, then recover on retry.
        await page.route(`**/api/children/${child.id}/word-entry-learning?*text=LATEWORD*`, route =>
          route.fulfill({ status: 503, json: { error: '学习状态暂不可用' } }), { times: 1 });
        releaseSave();
        await dialog.getByText('成功将「LATEWORD」加入单词本！', { exact: true }).waitFor();
        await collection.getByText('LATEWORD', { exact: true }).waitFor();
        assert.equal(await collection.getByRole('listitem').count(), 4, 'failed learning refresh does not lose a confirmed collection');
        await dialog.getByRole('alert').filter({ hasText: '学习状态暂不可用' }).waitFor();
        assert.equal(await dialog.getByRole('button', { name: '加入单词本', exact: true }).count(), 0);
        assert.equal(await dialog.getByRole('button', { name: '关闭', exact: true }).count(), 2);
        await dialog.getByRole('button', { name: '重试读取学习状态', exact: true }).tap();
        await dialog.locator('[data-word-entry-learning]').getByText('「LATEWORD」· 手工标记：未掌握', { exact: true }).waitFor();
        assert.equal((await api('GET', `/english-words?child_id=${child.id}`)).filter(word => word.word === 'lateword').length, 0);
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '查字 / 查词');
        assert.notEqual(await page.evaluate(() => document.body.style.overflow), 'hidden');

        await opener.tap(); input = dialog.getByLabel('汉字或英文', { exact: true });
        await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '汉字或英文');
        assert.equal(await input.inputValue(), '');
        assert.equal(await collection.count(), 0, 'close/reopen resets only the session summary');
        await page.route('**/api/dictionary/lookup?word=record', route => route.fulfill({ status: 503, json: { error: '词典暂时不可用' } }), { times: 1 });
        await input.fill('record'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await dialog.getByRole('button', { name: '重试查询', exact: true }).waitFor();
        await dialog.getByRole('button', { name: '重试查询', exact: true }).tap();
        await dialog.locator('span').filter({ hasText: /^英 \/ˈrekɔːd\/$/ }).waitFor();
        await dialog.getByText('✅ 已在单词本中', { exact: true }).waitFor();
        assert.equal(await collection.count(), 0, 'existing words are not newly collected');
        await dialog.locator('[data-english-pronunciations]').getByRole('button', { name: '🔊 英音', exact: true }).first().tap();
        await page.waitForFunction(() => window.__lookupPlayed.length === 1);
        await dialog.getByRole('button', { name: /查看完整原词典/ }).tap();
        const article = page.getByRole('dialog', { name: '原词典 · record', exact: true }); await article.waitFor();
        await page.keyboard.press('Escape'); await article.waitFor({ state: 'detached' });
        assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');

        // A slow English success must not replace the Chinese view after switching back.
        let arriveRead, finishRead; gate = new Promise(resolve => { release = resolve; });
        const readStarted = new Promise(resolve => { arriveRead = resolve; });
        const doneRead = new Promise(resolve => { finishRead = resolve; });
        await page.route('**/api/dictionary/lookup?word=oldword', async route => {
          try {
            const response = await route.fetch(); arriveRead(); await gate;
            try { await route.fulfill({ response }); } catch (error) { if (!/already handled|has been closed|context disposed/i.test(error.message)) throw error; }
          } finally { finishRead(); }
        }, { times: 1 });
        await input.fill('oldword'); await dialog.getByRole('button', { name: '查询', exact: true }).tap(); await bounded(readStarted);
        await input.fill('秋天'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await dialog.getByRole('button', { name: /加入生字生词本/ }).waitFor();
        release(); await bounded(doneRead);
        input = dialog.getByLabel('汉字或英文', { exact: true });
        assert.equal(await input.inputValue(), '秋天'); assert.equal(await dialog.getByText('录入英语单词本', { exact: true }).count(), 0);
        await history.getByRole('button', { name: '重新查询 秋天', exact: true }).waitFor();
        await page.evaluate(() => window.dispatchEvent(new Event('taskie:data-restored')));
        await dialog.waitFor({ state: 'detached' });
        await opener.tap(); await dialog.getByLabel('汉字或英文', { exact: true }).waitFor();
        assert.equal(await dialog.getByLabel('汉字或英文', { exact: true }).inputValue(), '');
        assert.equal(await collection.count(), 0, 'restoring data resets the summary');
        // Queries persist across page reloads and remain distinct by case.
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        await page.reload({ waitUntil: 'domcontentloaded' }); await opener.tap();
        await history.getByRole('button', { name: '重新查询 春天', exact: true }).waitFor();
        await history.getByRole('button', { name: '重新查询 record', exact: true }).waitFor();
        await history.getByRole('button', { name: '清空查询记录', exact: true }).tap();
        await history.getByText('暂无查询记录', { exact: true }).waitFor();
        input = dialog.getByLabel('汉字或英文', { exact: true });
        await input.fill('May'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await history.getByRole('button', { name: '重新查询 May', exact: true }).waitFor();
        await input.fill('may'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await history.getByRole('button', { name: '重新查询 may', exact: true }).waitFor();
        await history.getByRole('button', { name: '重新查询 May', exact: true }).waitFor();
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        if (role === 'parent') {
          const other = await api('POST', '/children', { name: `另一个孩子${width}` });
          await page.goto(`${base}/child/${other.id}/today`, { waitUntil: 'domcontentloaded' }); await opener.tap();
          await history.getByText('暂无查询记录', { exact: true }).waitFor();
          await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
          await page.goto(`${base}/child/${child.id}/today`, { waitUntil: 'domcontentloaded' }); await opener.tap();
          await history.getByRole('button', { name: '重新查询 May', exact: true }).waitFor();
        } else await opener.tap();
        // A clear in another window can precede its storage event. The next query
        // must read that empty list instead of resurrecting this window's old copy.
        await page.evaluate(id => localStorage.removeItem(`taskie_lookup_history_v1_${encodeURIComponent(id)}`), child.id);
        input = dialog.getByLabel('汉字或英文', { exact: true });
        await input.fill('书'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await history.getByRole('button', { name: '重新查询 书', exact: true }).waitFor();
        assert.equal(await history.getByRole('button', { name: '重新查询 May', exact: true }).count(), 0);
        await history.getByRole('button', { name: '清空查询记录', exact: true }).tap();
        await history.getByText('暂无查询记录', { exact: true }).waitFor();
        // Rendering and expanding a full history keeps long English phrases within
        // the dialog, and clear persists across another reload.
        await page.evaluate(id => {
          const key = `taskie_lookup_history_v1_${encodeURIComponent(id)}`;
          localStorage.setItem(key, JSON.stringify(Array.from({ length: 20 }, (_, i) => ({ language: 'en', text: i ? `historyword${i}` : 'w'.repeat(80) }))));
          window.dispatchEvent(new StorageEvent('storage', { key }));
        }, child.id);
        await history.getByRole('button', { name: '重新查询 historyword5', exact: true }).waitFor();
        assert.equal(await history.getByRole('button', { name: /^重新查询 / }).count(), 6);
        await history.getByRole('button', { name: '展开其余 14 条', exact: true }).tap();
        assert.equal(await history.getByRole('button', { name: /^重新查询 / }).count(), 20);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await history.getByRole('button', { name: '清空查询记录', exact: true }).tap();
        // Clear remains authoritative when a dictionary response finishes later.
        let startLate, finishLate, releaseLate;
        const lateStarted = new Promise(resolve => { startLate = resolve; });
        const lateFinished = new Promise(resolve => { finishLate = resolve; });
        const lateGate = new Promise(resolve => { releaseLate = resolve; });
        release = releaseLate;
        await page.route('**/api/dictionary/lookup?word=historyclear', async route => {
          try { startLate(); await lateGate; await route.fulfill({ json: { exact_matches: [], suggestions: [] } }); }
          finally { finishLate(); }
        }, { times: 1 });
        input = dialog.getByLabel('汉字或英文', { exact: true });
        await input.fill('historyclear'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await bounded(lateStarted);
        await history.getByRole('button', { name: '清空查询记录', exact: true }).tap();
        releaseLate(); await bounded(lateFinished);
        await history.getByText('暂无查询记录', { exact: true }).waitFor();
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        await page.reload({ waitUntil: 'domcontentloaded' }); await opener.tap();
        await history.getByText('暂无查询记录', { exact: true }).waitFor();
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        // Collecting a manually corrected spelling records that saved target as well,
        // even when the search box still contains a different dictionary query.
        input = dialog.getByLabel('汉字或英文', { exact: true });
        await input.fill('manualsource'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        await dialog.getByLabel('英文词条 *', { exact: true }).fill('manualcollected');
        await dialog.getByLabel('中文释义', { exact: true }).fill('手工收录测试');
        await dialog.getByRole('button', { name: '加入单词本', exact: true }).tap();
        await dialog.getByText('成功将「manualcollected」加入单词本！', { exact: true }).waitFor();
        await history.getByRole('button', { name: '重新查询 manualcollected', exact: true }).waitFor();
        await collection.getByText('manualcollected', { exact: true }).waitFor();
        assert.equal(await collection.getByText('manualsource', { exact: true }).count(), 0, 'summary uses the saved spelling');
        await history.getByRole('button', { name: '清空查询记录', exact: true }).tap();
        await collection.getByText('本次收录（1）', { exact: true }).waitFor();
        // Real successful writes cover case preservation, long spelling wrap and folding.
        for (const word of ['May', 'may', 'summaryone', 'summarytwo', 'summarythree', 'w'.repeat(80)]) {
          await input.fill(word); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
          await dialog.getByLabel('英文词条 *', { exact: true }).waitFor();
          if (word === 'may') await dialog.getByRole('checkbox', { name: '确认将“may”作为独立词条保留', exact: true }).check();
          if (word === 'summaryone') {
            await page.route('**/api/english-words', route => route.fulfill({ status: 503, json: { error: '收录暂不可用' } }), { times: 1 });
            await dialog.getByRole('button', { name: '加入单词本', exact: true }).tap();
            await dialog.getByText('收录暂不可用', { exact: true }).waitFor();
            await collection.getByText('本次收录（3）', { exact: true }).waitFor();
          }
          await dialog.getByRole('button', { name: '加入单词本', exact: true }).tap();
          await dialog.getByText(`成功将「${word}」加入单词本！`, { exact: true }).waitFor();
        }
        await collection.getByText('本次收录（7）', { exact: true }).waitFor();
        assert.equal(await collection.getByRole('listitem').count(), 6);
        await collection.getByText('May', { exact: true }).waitFor();
        await collection.getByText('may', { exact: true }).waitFor();
        await collection.getByRole('button', { name: '展开其余 1 个收录词条', exact: true }).tap();
        assert.equal(await collection.getByRole('listitem').count(), 7);
        await collection.getByText('w'.repeat(80), { exact: true }).waitFor();
        assert.equal(await collection.evaluate(el => el.scrollWidth <= el.clientWidth), true);
        assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
        await collection.getByRole('button', { name: '收起本次收录', exact: true }).tap();
        assert.equal(await collection.getByRole('listitem').count(), 6);
        // Another device can collect after the lookup's empty-state read. A 409
        // must refresh the entry state without counting that other device's write.
        await input.fill('霜'); await dialog.getByRole('button', { name: '查询', exact: true }).tap();
        const addChinese = dialog.getByRole('button', { name: /加入生字生词本/ });
        await addChinese.waitFor({ state: 'visible' });
        await page.waitForFunction(() => Array.from(document.querySelectorAll('[role="dialog"] button')).some(el => el.textContent.includes('加入生字生词本') && !el.disabled));
        await api('POST', '/characters', { child_id: child.id, char: '霜' });
        await addChinese.tap();
        await dialog.getByText('该字词已在生字生词本中，请勿重复添加', { exact: true }).waitFor();
        await collection.getByText('本次收录（7）', { exact: false }).waitFor();
        assert.equal(await collection.getByText('霜', { exact: true }).count(), 0);
        await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
        await opener.tap(); assert.equal(await collection.count(), 0);
        console.log(`PASS unified lookup ${browser.browserType().name()} ${role} ${width}/${theme}: IME, mixed-input rejection, Chinese/English collection, retry, duplicates, playback/article, save lock, stale read, restore and focus`);
      } finally { release(); await context.close(); }
    }
    assert.deepEqual(errors, []);
  } finally { await browser?.close(); await ctx.app.close(); cleanupTestApp(ctx); fs.rmSync(root, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
