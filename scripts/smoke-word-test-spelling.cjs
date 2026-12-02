const assert = require('node:assert/strict');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { reportBrowserFailure } = require('./browser-diagnostics.cjs');
const { useLocalLearningFont } = require('./word-book-fonts.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
const { wav } = require('../backend/test/dictionary-audio-fixture');
const c = createTestApp({ dictDir: null }), parent = { role: 'parent' };
let browser, serial = 0;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function main() {
  await c.app.ready();
  const base = await c.app.listen({ host: '127.0.0.1', port: smokePort() });
  browser = await launchBrowser();
  const { childrenService: children, englishWordsService: words, wordBooksService: books, wordTestsService: tests } = c.app.services;
  for (const [width, colorScheme] of [[320, 'light'], [390, 'dark'], [820, 'light'], [1180, 'dark']]) {
    const child = children.createChild({ name: `孩子拼写-${width}` });
    const book = books.create({ child_id: child.id, language: 'en', name: '孩子拼写本' }, parent);
    for (const [word, meaning, strict] of [
      ['May', '五月', true], ['stand up', 'Please stand up now.', false],
      ["don't", '不要', false], ['B2', '第二级', true], ['a'.repeat(65), '长词排版', false],
    ]) {
      const refs = ['uk', 'us'].map(accent => ({
        dict_id: 'oald8', accent, file: `${++serial}-${accent}.wav`, sha256: 'a'.repeat(64),
        entry_key: 'b'.repeat(64), headword: word, phonetic: 'hidden-phonetic',
      }));
      const englishOnly = word === 'stand up';
      const entry = words.createWord({ child_id: child.id, word, strict_case: strict,
        senses: [{ id: 'main', definition_zh: englishOnly ? '' : meaning, definition_en: englishOnly ? meaning : `English definition: ${word}`, audio_refs: refs }] }, parent);
      books.add(book.id, { english_word_id: entry.id }, parent);
    }
    const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 1024 }, colorScheme, hasTouch: true, isMobile: true });
    try {
      await useLocalLearningFont(context);
      const audioRequests = [], errors = [];
      await context.route('**/api/dictionary/audio/**', async route => {
        audioRequests.push(route.request().url());
        await route.fulfill({ status: 200, contentType: 'audio/wav', body: wav() });
      });
      await context.addInitScript(token => {
        sessionStorage.setItem('taskie_child_token', token);
        window.__spellingAudio = [];
        window.Audio = class {
          play() {
            window.__spellingAudio.push({ type: 'play', time: Date.now() });
            this.timer = setTimeout(() => {
              window.__spellingAudio.push({ type: 'end', time: Date.now() });
              this.onended?.();
            }, 40);
            return Promise.resolve();
          }
          pause() { clearTimeout(this.timer); }
        };
      }, c.app.jwt.sign({ role: 'child', child_id: child.id, epoch: c.app.sessionEpoch() }));
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(20000);
      const question = page.locator('[data-word-test-question]');
      const input = page.getByRole('textbox', { name: '输入拼写', exact: true });
      const cells = () => input.locator('[data-spelling-cell]');
      const keyboard = page.getByRole('group', { name: '拼写键盘', exact: true });
      const start = page.getByRole('button', { name: '开始自测', exact: true });
      const letters = async () => (await cells().allTextContents()).join('');
      const enter = async text => { await input.focus(); await input.pressSequentially(text); };
      const next = async () => { await page.getByRole('button', { name: '下一题', exact: true }).click(); await input.waitFor(); };
      await page.goto(`${base}/child/${child.id}/word-test?language=en`);
      await page.getByLabel('自测词本「孩子拼写本」', { exact: true }).check();
      assert.equal(await page.getByLabel('测试方式', { exact: true }).inputValue(), 'write');
      await page.getByLabel('听写口音', { exact: true }).selectOption('us');
      await start.click();
      await input.waitFor();
      const id = new URL(page.url()).searchParams.get('test');
      assert.equal(await cells().count(), 3);
      assert.equal(await question.locator('[data-test-word]').count(), 0);
      assert.equal((await question.textContent()).includes('hidden-phonetic'), false);
      assert.equal((await question.textContent()).includes('English definition'), false);
      assert.equal(await page.getByRole('button', { name: '确认拼写', exact: true }).isDisabled(), true);
      await question.getByText('两遍朗读已结束，可以填写答案。', { exact: true }).waitFor();
      const audio = await page.evaluate(() => window.__spellingAudio);
      assert.deepEqual(audio.map(event => event.type), ['play', 'end', 'play', 'end']);
      assert.ok(audio[2].time - audio[1].time >= 1950);
      assert.ok(audioRequests[0].includes('-us.wav'));
      for (const button of await keyboard.getByRole('button').all()) {
        assert.ok(await button.evaluate(el => el.getBoundingClientRect().width >= 44 && el.getBoundingClientRect().height >= 44));
      }
      // Fixed cells are buttons/divs, so touching them never focuses a native text input.
      await cells().nth(1).click();
      await keyboard.getByRole('button', { name: 'a', exact: true }).click();
      assert.equal(await letters(), '＿a＿');
      await page.reload();
      await input.waitFor();
      assert.equal(await letters(), '＿a＿', 'refresh retains a hole before a typed letter');
      assert.equal(await page.evaluate(() => ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)), false);
      await page.getByRole('button', { name: '清空', exact: true }).click();
      await keyboard.getByRole('button', { name: '小写 ↑', exact: true }).click();
      await keyboard.getByRole('button', { name: 'M', exact: true }).click();
      await keyboard.getByRole('button', { name: '大写 ↑', exact: true }).click();
      await keyboard.getByRole('button', { name: 'a', exact: true }).click();
      await keyboard.getByRole('button', { name: 'y', exact: true }).click();
      assert.equal(await letters(), 'May');
      assert.equal(tests.get(id, parent).answered_count, 0, 'filling all cells does not submit');
      // Button Enter keeps its native action; input Enter submits only once.
      await page.getByRole('button', { name: '清空', exact: true }).focus();
      await page.keyboard.press('Enter');
      assert.equal(await letters(), '＿＿＿');
      await enter('may');
      await input.press('Enter');
      await question.getByText('本题需复习', { exact: false }).waitFor();
      assert.equal(tests.get(id, parent).items[0].typed_answer, 'may');
      assert.equal(tests.get(id, parent).items[0].result, 'wrong');
      assert.equal(await keyboard.count(), 0);
      await next();
      assert.equal(await cells().count(), 7);
      assert.equal(await input.locator('[data-spelling-group]').count(), 2);
      await question.getByText('Please （待填写） now.', { exact: true }).waitFor();
      await enter('stand up');
      assert.equal(await letters(), 'standup');
      await input.press('Home');
      await input.press('Delete');
      assert.equal(await letters(), '＿tandup');
      await enter('S');
      await input.press('End');
      await input.press('Backspace');
      await enter('P');
      assert.equal(await letters(), 'StanduP');
      await input.press('Enter');
      await page.getByRole('button', { name: '下一题', exact: true }).waitFor();
      assert.equal(tests.get(id, parent).items[1].typed_answer, 'Stand uP');
      assert.equal(tests.get(id, parent).items[1].result, 'correct');
      await next();
      assert.equal(await cells().count(), 4);
      assert.ok((await input.textContent()).includes("'"));
      await enter('don');
      await page.getByRole('button', { name: '不会，查看答案', exact: true }).click();
      await page.getByRole('button', { name: '下一题', exact: true }).waitFor();
      assert.equal(tests.get(id, parent).items[2].typed_answer, '');
      assert.equal(tests.get(id, parent).items[2].result, 'wrong');
      await next();
      await keyboard.getByRole('button', { name: '小写 ↑', exact: true }).click();
      await keyboard.getByRole('button', { name: 'B', exact: true }).click();
      await keyboard.getByRole('button', { name: '123', exact: true }).click();
      await keyboard.getByRole('button', { name: '2', exact: true }).click();
      if (width === 390) {
        await context.setOffline(true);
        await page.getByRole('button', { name: '确认拼写', exact: true }).click();
        await page.getByRole('button', { name: '重试确认答案', exact: true }).waitFor();
        await context.setOffline(false);
        await page.reload();
        await page.getByRole('button', { name: '重试确认答案', exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '确认拼写', exact: true }).isDisabled(), true);
        await page.getByRole('button', { name: '重试确认答案', exact: true }).click();
      } else await page.getByRole('button', { name: '确认拼写', exact: true }).click();
      await page.getByRole('button', { name: '下一题', exact: true }).waitFor();
      assert.equal(tests.get(id, parent).items[3].typed_answer, 'B2');
      await next();
      assert.equal(await cells().count(), 65);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'long words and keyboard fit');
      await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'enlarged text still fits');
      await page.getByRole('button', { name: '不会，查看答案', exact: true }).click();
      await page.getByRole('heading', { name: '自测已完成 · 40%', exact: true }).waitFor();
      assert.equal(tests.get(id, parent).answered_count, 5);
      assert.deepEqual(errors, []);
      console.log(`PASS child spelling: virtual/physical keyboards, holes, phrases, case, give-up, audio and layout ${width}/${colorScheme}`);
    } catch (error) {
      await reportBrowserFailure('word-test-spelling', error, context);
      throw error;
    } finally { await context.close(); }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; }).finally(async () => {
  await browser?.close(); await c.app.close(); cleanupTestApp(c); c.db.close();
});
