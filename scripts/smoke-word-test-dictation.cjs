const assert = require('node:assert/strict');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { reportBrowserFailure } = require('./browser-diagnostics.cjs');
const { useLocalLearningFont } = require('./word-book-fonts.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
const { wav } = require('../backend/test/dictionary-audio-fixture');
const c = createTestApp({ dictDir: null }), parent = { role: 'parent' };
let browser;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function eventually(fn) {
  for (let i = 0; i < 100; i++) { if (await fn()) return; await sleep(50); }
  throw new Error('Dictation state did not settle');
}
async function main() {
  await c.app.ready();
  const base = await c.app.listen({ host: '127.0.0.1', port: smokePort() });
  browser = await launchBrowser();
  const { childrenService: children, englishWordsService: words, wordBooksService: books, wordTestsService: tests } = c.app.services;
  for (const [width, colorScheme] of [[390, 'dark'], [1180, 'light']]) {
    const child = children.createChild({ name: `听写-${width}` });
    const book = books.create({ child_id: child.id, language: 'en', name: '听写英语本' }, parent);
    for (const word of ['apple', 'book']) {
      const refs = (word === 'apple' ? ['uk', 'us'] : ['uk']).map(accent => ({
        dict_id: 'oald8', accent, file: `${word}-${accent}.wav`, sha256: 'a'.repeat(64),
        entry_key: 'b'.repeat(64), headword: word, phonetic: `${word}-${accent}`,
      }));
      const entry = words.createWord({ child_id: child.id, word, senses: [{ id: 'main', definition_zh: word === 'apple' ? '苹果' : '书', audio_refs: refs }] }, parent);
      books.add(book.id, { english_word_id: entry.id }, parent);
    }
    const context = await browser.newContext({ viewport: { width, height: width < 500 ? 844 : 820 }, colorScheme, hasTouch: true, isMobile: true });
    const audioRequests = [], errors = [];
    try {
      await useLocalLearningFont(context);
      await context.route('**/api/dictionary/audio/**', async route => {
        audioRequests.push(route.request().url());
        await route.fulfill({ status: 200, contentType: 'audio/wav', body: wav() });
      });
      await context.addInitScript(token => {
        sessionStorage.setItem('taskie_parent_token', token);
        window.__dictationAudio = [];
        window.Audio = class {
          play() {
            if (window.__blockDictationOnce) {
              window.__blockDictationOnce = false;
              return Promise.reject(new Error('模拟浏览器阻止自动播放'));
            }
            window.__dictationAudio.push({ type: 'play', at: Date.now() });
            this.timer = setTimeout(() => {
              window.__dictationAudio.push({ type: 'ended', at: Date.now() });
              this.onended?.();
            }, 40);
            return Promise.resolve();
          }
          pause() { clearTimeout(this.timer); }
        };
      }, c.app.jwt.sign({ ...parent, epoch: c.app.sessionEpoch() }));
      const page = await context.newPage();
      page.on('pageerror', error => errors.push(error.message));
      page.setDefaultTimeout(15000);
      const question = page.locator('[data-word-test-question]');
      const launcher = `${base}/child/${child.id}/word-test?language=en`;
      await page.goto(launcher);
      await page.getByLabel('练习模式', { exact: true }).selectOption('parent_dictation');
      await page.getByLabel('自测词本「听写英语本」', { exact: true }).check();
      assert.equal(await page.getByLabel('测试方式', { exact: true }).inputValue(), 'write');
      await page.getByRole('button', { name: '开始听写', exact: true }).click();
      await question.locator('[data-test-word]').filter({ hasText: 'apple' }).waitFor();
      await question.getByText('苹果', { exact: true }).waitFor();
      await question.getByText('/apple-uk/', { exact: true }).waitFor();
      assert.equal(await question.getByRole('textbox').count(), 0);
      await question.getByText('两遍朗读已结束，可核对书写结果。', { exact: true }).waitFor();
      const firstAudio = await page.evaluate(() => window.__dictationAudio);
      assert.deepEqual(firstAudio.map(event => event.type), ['play', 'ended', 'play', 'ended']);
      assert.ok(firstAudio[2].at - firstAudio[1].at >= 1950, 'two-second gap follows the end of the first recording');
      assert.ok(audioRequests[0].includes('apple-uk.wav'));
      for (const label of ['熟练', '犹豫', '需提示', '不会']) {
        const button = question.getByRole('button', { name: new RegExp(`^${label}`) });
        assert.ok(await button.evaluate(el => el.getBoundingClientRect().height >= 44));
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await question.getByRole('button', { name: /^犹豫/ }).click();
      await page.getByRole('button', { name: '下一题', exact: true }).waitFor();
      const ukId = new URL(page.url()).searchParams.get('test');
      assert.equal(tests.get(ukId, parent).items[0].grade, 'hesitant');
      await page.reload();
      await question.locator('[data-test-word]').filter({ hasText: 'book' }).waitFor();
      await question.getByText('间隔 2 秒后朗读第 2 遍…', { exact: true }).waitFor();
      if (width === 390) {
        await context.setOffline(true);
        await question.getByRole('button', { name: /^不会/ }).click();
        await page.getByRole('button', { name: '重试确认答案', exact: true }).waitFor();
        await context.setOffline(false);
        await page.reload();
        await page.getByRole('button', { name: '重试确认答案', exact: true }).waitFor();
        assert.equal(await page.evaluate(() => window.__dictationAudio.length), 0, 'uncertain answer does not start a new reading');
        await page.getByRole('button', { name: '重试确认答案', exact: true }).click();
      } else {
        await question.getByRole('button', { name: /^不会/ }).click();
        const count = await page.evaluate(() => window.__dictationAudio.length);
        await sleep(2200);
        assert.equal(await page.evaluate(() => window.__dictationAudio.length), count, 'rating cancels the second reading');
      }
      await page.getByRole('heading', { name: '自测已完成 · 50%', exact: true }).waitFor();
      await page.locator('[aria-label="家长评价统计"]').getByText('犹豫：1 题', { exact: true }).waitFor();
      assert.equal(tests.get(ukId, parent).answered_count, 2);
      await page.getByRole('button', { name: '只复测错题', exact: true }).click();
      await question.locator('[data-test-word]').filter({ hasText: 'book' }).waitFor();
      const retryId = new URL(page.url()).searchParams.get('test');
      assert.equal(tests.get(retryId, parent).mode, 'parent_dictation');
      assert.equal(tests.get(retryId, parent).audio_accent, 'uk');
      await page.getByRole('button', { name: '新建自测', exact: true }).click();
      const stoppedCount = await page.evaluate(() => window.__dictationAudio.length);
      await sleep(2200);
      assert.equal(await page.evaluate(() => window.__dictationAudio.length), stoppedCount, 'leaving a question cancels playback');
      await page.getByLabel('练习模式', { exact: true }).selectOption('parent_dictation');
      await page.getByLabel('听写口音', { exact: true }).selectOption('us');
      await page.getByLabel('自测词本「听写英语本」', { exact: true }).check();
      await page.evaluate(() => { window.__blockDictationOnce = true; });
      await page.getByRole('button', { name: '开始听写', exact: true }).click();
      await question.getByRole('status').filter({ hasText: '模拟浏览器阻止自动播放' }).waitFor();
      await question.getByRole('button', { name: '朗读两遍', exact: true }).click();
      await question.getByText('两遍朗读已结束，可核对书写结果。', { exact: true }).waitFor();
      await question.getByText('/apple-us/', { exact: true }).waitFor();
      assert.ok(audioRequests.some(url => url.includes('apple-us.wav')));
      await question.getByRole('button', { name: /^熟练/ }).click();
      await page.getByRole('button', { name: '下一题', exact: true }).click();
      await question.getByRole('status').filter({ hasText: '本题未保存美音发音' }).waitFor();
      assert.equal(await question.getByRole('button', { name: '朗读两遍', exact: true }).isDisabled(), true);
      const missingCount = await page.evaluate(() => window.__dictationAudio.length);
      await sleep(2200);
      assert.equal(await page.evaluate(() => window.__dictationAudio.length), missingCount, 'missing US audio does not fall back to UK');
      await question.getByRole('button', { name: /^需提示/ }).click();
      await page.getByRole('heading', { name: '自测已完成 · 50%', exact: true }).waitFor();
      assert.deepEqual(errors, []);
      console.log(`PASS parent dictation, two readings, accents, four grades, retries and layout: ${width} ${colorScheme}`);
    } finally { await context.close(); }
  }
}
main().catch(async error => {
  console.error(error);
  await reportBrowserFailure('word-test-dictation', error, browser);
  process.exitCode = 1;
}).finally(async () => {
  if (browser) await browser.close();
  await c.app.close();
  cleanupTestApp(c);
  c.db.close();
});
