const { useLocalLearningFont } = require('./word-book-fonts.cjs');
const assert = require('node:assert/strict');
const { launchBrowser, smokePort } = require('./browser-env.cjs');
const { reportBrowserFailure } = require('./browser-diagnostics.cjs');
const { createTestApp, cleanupTestApp } = require('../backend/test/helper');
const c = createTestApp({ dictDir: null }),
  parent = { role: 'parent' };
let browser,
  hold,
  serial = 0,
  failNextDetail = null;
const requestId = () => `browser_test_${++serial}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function fillSpelling(page, text) {
  await page.getByRole('button', { name: '清空', exact: true }).click();
  const input = page.getByRole('textbox', { name: '输入拼写', exact: true });
  await input.focus();
  await input.pressSequentially(text);
}
// Hard navigation is fixture setup, not a read-cancellation assertion. WebKit
// can misclassify new XHRs from the departing document as access-control errors
// (microsoft/playwright#43120). Let history render its settled state first; the
// explicit cross-child SPA cancellation case below still holds and cancels a read.
async function settleHistory(page) {
  if (new URL(page.url()).pathname.endsWith('/word-test'))
    await page.getByRole('region', { name: '自测记录', exact: true })
      .getByRole('button', { name: '刷新记录', exact: true, disabled: false }).waitFor();
}
async function navigate(page, url) {
  await settleHistory(page);
  return url ? page.goto(url, { waitUntil: 'domcontentloaded' }) : page.reload({ waitUntil: 'domcontentloaded' });
}
async function eventually(fn) {
  for (let i = 0; i < 100; i++) {
    if (await fn()) return;
    await sleep(100);
  }
  throw new Error('Expected persisted self-test state');
}
function held(path, method = 'POST') {
  let release, reached;
  const gate = new Promise((resolve) => {
      release = resolve;
    }),
    ready = new Promise((resolve) => {
      reached = resolve;
    });
  hold = { path, method, gate, reached };
  return { release, ready };
}
async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Self-test request did not reach server')), 20000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function main() {
  c.app.addHook('onRequest', async (request, reply) => {
    if (request.method === 'GET' && request.url === failNextDetail) {
      failNextDetail = null;
      return reply.code(503).send({ error: '模拟完整答案暂时无法读取' });
    }
  });
  c.app.addHook('onSend', async (request, reply, payload) => {
    if (hold && request.method === hold.method && hold.path(request.url)) {
      const h = hold;
      hold = null;
      h.reached();
      await h.gate;
    }
    return payload;
  });
  await c.app.ready();
  const base = await c.app.listen({ host: '127.0.0.1', port: smokePort() });
  browser = await launchBrowser();
  const errors = [];
  const {
    childrenService: children,
    wordBooksService: books,
    charactersService: chars,
    englishWordsService: words,
    wordTestsService: tests,
  } = c.app.services;
  const scenarios = [
    [320, 'light'],
    [390, 'dark'],
    [820, 'light'],
    [1024, 'dark'],
    [1180, 'light'],
  ];
  const selected = process.env.WORD_TEST_WIDTH ? scenarios.filter(([width]) => width === Number(process.env.WORD_TEST_WIDTH)) : scenarios;
  assert.ok(selected.length, 'WORD_TEST_WIDTH must name a configured viewport');
  for (const [width, theme] of selected) {
    const child = children.createChild({ name: `自测-${width}` }),
      other = children.createChild({ name: `其他-${width}` });
    const a = books.create({ child_id: child.id, language: 'zh', name: '课内词本', source: '学校' }, parent),
      b = books.create({ child_id: child.id, language: 'zh', name: '多音词本', source: '课外' }, parent),
      en = books.create({ child_id: child.id, language: 'en', name: '英语词本' }, parent);
    const char = chars.createCharacter({ child_id: child.id, char: '长', pinyin: 'cháng' });
    books.add(a.id, { character_id: char.id, pinyin_override: 'chang2' }, parent);
    books.add(b.id, { character_id: char.id, pinyin_override: 'zhang3' }, parent);
    for (const [word, meaning] of [
      ['May', '五月'],
      ['apple', '苹果'],
    ]) {
      const w = words.createWord(
        {
          child_id: child.id,
          word,
          definition_zh: meaning,
          strict_case: word === 'May',
          categories: ['recognize', 'write'],
        },
        parent,
      );
      books.add(en.id, { english_word_id: w.id }, parent);
    }
    const context = await browser.newContext({
      viewport: { width, height: width < 500 ? 844 : 1024 },
      colorScheme: theme,
      locale: 'zh-CN',
      hasTouch: true,
      isMobile: true,
      reducedMotion: 'reduce',
    });
    let release;
    try {
      await useLocalLearningFont(context);
      const token = c.app.jwt.sign({ ...parent, epoch: c.app.sessionEpoch() });
      await context.addInitScript((token) => {
        if (!sessionStorage.getItem('taskie_child_token'))
          sessionStorage.setItem('taskie_parent_token', token);
      }, token);
      const page = await context.newPage();
      page.setDefaultTimeout(20000);
      page.on('pageerror', (error) => errors.push(`${error.name}: ${error.message} @ ${page.url()}`));
      await navigate(page, `${base}/child/${child.id}/characters`);
      await page.getByLabel('按词本筛选', { exact: true }).selectOption(a.id);
      await page.getByRole('link', { name: '按此词本自测', exact: true }).click();
      const start = page.getByRole('button', { name: '开始自测', exact: true });
      await start.waitFor();
      await page.getByLabel('自测词本「课内词本」', { exact: true }).waitFor();
      assert.equal(await page.getByLabel('自测词本「课内词本」', { exact: true }).isChecked(), true);
      await page.getByLabel('自测词本「多音词本」', { exact: true }).check();
      await page.getByLabel('测试方式', { exact: true }).selectOption('write');
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '24px';
      });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'launcher fits enlarged text',
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      if (width === 320) {
        const h = held((url) => url === '/api/word-tests');
        release = h.release;
        await start.click();
        await bounded(h.ready);
        assert.equal(await page.getByRole('button', { name: '新建自测', exact: true }).isDisabled(), true);
        await page.getByRole('button', { name: '重试确认创建', exact: true }).waitFor({ timeout: 30000 });
        release();
        release = null;
        await navigate(page);
        await page.getByRole('button', { name: '重试确认创建', exact: true }).click();
      } else await start.click();
      const question = page.locator('[data-word-test-question]');
      await question.getByRole('button', { name: '核对字形', exact: true }).waitFor();
      assert.equal(await question.getByRole('button', { name: '标记问题 / 加入学习', exact: true }).count(), 0, 'dictation keeps marking targets hidden until reveal');
      assert.ok(
        await question
          .getByRole('button', { name: '核对字形', exact: true })
          .evaluate((el) => el.getBoundingClientRect().height >= 44),
        'touch controls are at least 44px',
      );
      const testId = new URL(page.url()).searchParams.get('test');
      assert.ok(testId);
      assert.equal(tests.get(testId, parent).total_count, 2);
      assert.equal(tests.list({ child_id: child.id, language: 'zh' }, parent).items.length, 1);
      assert.equal(await question.getByRole('button', { name: /笔画动画/ }).count(), 0, 'dictation does not expose characters before revealing');
      await question.getByRole('button', { name: '核对字形', exact: true }).click();
      assert.equal((await question.locator('svg').count()) > 0, true, 'paper-writing grid is present');
      const beforeStrokes = tests.get(testId, parent);
      const strokeTrigger = question.getByRole('button', { name: '查看「长」的笔画动画', exact: true });
      assert.ok(await strokeTrigger.evaluate(el => el.getBoundingClientRect().height >= 44 && el.getBoundingClientRect().width >= 44));
      await strokeTrigger.click();
      const strokes = page.getByRole('dialog', { name: '笔画动画 ·「长」', exact: true });
      await strokes.locator('svg path').first().waitFor({ state: 'attached' });
      await strokes.getByRole('button', { name: '⏸️ 暂停', exact: true }).waitFor();
      assert.ok(await strokes.evaluate(el => el.scrollWidth <= el.clientWidth), 'stroke animation fits narrow screens');
      assert.equal(await page.evaluate(() => document.body.style.overflow), 'hidden');
      await page.keyboard.press('Escape');
      await strokes.waitFor({ state: 'detached' });
      assert.equal(await strokeTrigger.evaluate(el => el === document.activeElement), true, 'closing restores the clicked character focus');
      await question.getByRole('button', { name: '查看「长」的田字格笔画动画', exact: true }).click();
      await strokes.getByRole('button', { name: '⏸️ 暂停', exact: true }).waitFor();
      await strokes.getByRole('button', { name: '关闭', exact: true }).click();
      await strokes.waitFor({ state: 'detached' });
      assert.deepEqual(tests.get(testId, parent), beforeStrokes, 'viewing strokes does not reveal pinyin or submit an answer');
      if (width === 320) {
        const h = held((url) => url.endsWith('/answer'));
        release = h.release;
        await question.getByRole('button', { name: '还不熟', exact: true }).click();
        await bounded(h.ready);
        await page.getByRole('button', { name: '重试确认答案', exact: true }).waitFor({ timeout: 30000 });
        release();
        release = null;
        await navigate(page);
      } else {
        await question.getByRole('button', { name: '还不熟', exact: true }).click();
        await page.getByRole('button', { name: '下一题', exact: true }).click();
        await eventually(() => question.evaluate((el) => document.activeElement === el.parentElement));
      }
      await question.getByRole('button', { name: '核对字形', exact: true }).waitFor();
      await question.getByRole('button', { name: '核对字形', exact: true }).click();
      await question.getByRole('button', { name: '记住了', exact: true }).click();
      await page.getByRole('heading', { name: '自测已完成 · 50%', exact: true }).waitFor();
      assert.equal(tests.get(testId, parent).answered_count, 2);
      await page.getByRole('button', { name: '将错词标为易错', exact: true }).click();
      await page.getByRole('status').filter({ hasText: '易错标记：新增 1 项' }).waitFor();
      await navigate(page);
      await page.getByRole('heading', { name: '自测已完成 · 50%', exact: true }).waitFor();
      if (width === 320) {
        const h = held((url) => url.endsWith('/retry-wrong'));
        release = h.release;
        await page.getByRole('button', { name: '只复测错题', exact: true }).click();
        await bounded(h.ready);
        await page.getByRole('button', { name: '重试确认错题复测', exact: true }).waitFor({ timeout: 30000 });
        release();
        release = null;
        await navigate(page);
        await page.getByRole('button', { name: '重试确认错题复测', exact: true }).click();
      } else await page.getByRole('button', { name: '只复测错题', exact: true }).click();
      await question.getByRole('button', { name: '核对字形', exact: true }).waitFor();
      assert.equal(tests.get(new URL(page.url()).searchParams.get('test'), parent).total_count, 1);
      assert.equal(tests.list({ child_id: child.id, language: 'zh' }, parent).items.length, 2);
      await page.getByRole('button', { name: '切换英语', exact: true }).click();
      await page.getByLabel('自测词本「英语词本」', { exact: true }).check();
      await page.getByLabel('测试方式', { exact: true }).selectOption('write');
      await start.click();
      const input = question.getByLabel('输入拼写', { exact: true });
      await fillSpelling(page, 'may');
      const englishTest = new URL(page.url()).searchParams.get('test');
      await navigate(page);
      await input.waitFor();
      assert.equal(await input.locator('[data-spelling-cell]').allTextContents().then(values => values.join('')), 'may', 'unsubmitted spelling draft survives refresh');
      await page.getByRole('button', { name: '确认拼写', exact: true }).click();
      await question.getByText('本题需复习', { exact: false }).waitFor();
      assert.equal(
        tests.get(englishTest, parent).items[0].result,
        'wrong',
        'strict case is graded on server',
      );
      await page.getByRole('button', { name: '下一题', exact: true }).click();
      await fillSpelling(page, 'APPLE');
      await page.getByRole('button', { name: '确认拼写', exact: true }).click();
      await page.getByRole('heading', { name: '自测已完成 · 50%', exact: true }).waitFor();
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '24px';
      });
      assert.ok(
        await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        'results fit enlarged text',
      );
      await page.evaluate(() => {
        document.documentElement.style.fontSize = '';
      });
      await navigate(page, `${base}/child/${child.id}/characters?lang=zh`);
      await page.getByLabel('按词本筛选', { exact: true }).selectOption(a.id);
      await page.getByRole('link', { name: '最近自测：本词本正确 0/1 题', exact: true }).waitFor();
      // Two browser tabs racing a first answer must converge on the saved answer.
      if (width === 320) {
        const concurrent = tests.create(
          {
            child_id: child.id,
            language: 'en',
            skill: 'write',
            book_ids: [en.id],
            request_id: requestId(),
            limit: 1,
          },
          parent,
        );
        const tab = await context.newPage();
        await Promise.all([
          navigate(page, `${base}/child/${child.id}/word-test?language=en&test=${concurrent.id}`),
          navigate(tab, `${base}/child/${child.id}/word-test?language=en&test=${concurrent.id}`),
        ]);
        await fillSpelling(page, 'May');
        await fillSpelling(tab, 'bad');
        await page.getByRole('button', { name: '确认拼写', exact: true }).click();
        await page.getByRole('heading', { name: '自测已完成 · 100%', exact: true }).waitFor();
        await tab.getByRole('button', { name: '确认拼写', exact: true }).click();
        await tab.getByRole('heading', { name: '自测已完成 · 100%', exact: true }).waitFor();
        assert.equal(tests.get(concurrent.id, parent).items[0].typed_answer, 'May');
        await tab.close();
        // Another page answers a different item before this page submits the last answer.
        for (const failRead of [false, true]) {
          const shared = tests.create(
            {
              child_id: child.id,
              language: 'en',
              skill: 'write',
              book_ids: [en.id],
              request_id: requestId(),
            },
            parent,
          );
          await navigate(page, `${base}/child/${child.id}/word-test?language=en&test=${shared.id}`);
          await fillSpelling(page, 'May');
          tests.answer(
            shared.id,
            shared.items[1].id,
            { typed_answer: 'wrong', request_id: requestId() },
            parent,
          );
          if (failRead) failNextDetail = `/api/word-tests/${shared.id}`;
          await page.getByRole('button', { name: '确认拼写', exact: true }).click();
          if (failRead) {
            await page.getByText('模拟完整答案暂时无法读取', { exact: true }).first().waitFor();
            assert.equal(
              await page.locator('[data-word-test-result]').count(),
              0,
              'incomplete remote answers must not appear as a complete result',
            );
            await page.getByRole('button', { name: '重新读取', exact: true }).click();
          }
          const result = page.getByRole('region', { name: '自测结果', exact: true });
          await result.getByText(/需复习\s+1\s+题/).waitFor();
          assert.equal(
            await result.getByRole('button', { name: '只复测错题', exact: true }).isEnabled(),
            true,
          );
          assert.equal(tests.get(shared.id, parent).correct_count, 1);
        }
        // Simulated network loss before sending retains the immutable answer across reload.
        const offline = tests.create(
          {
            child_id: child.id,
            language: 'en',
            skill: 'write',
            book_ids: [en.id],
            request_id: requestId(),
            limit: 1,
          },
          parent,
        );
        await navigate(page, `${base}/child/${child.id}/word-test?language=en&test=${offline.id}`);
        await fillSpelling(page, 'May');
        await settleHistory(page);
        await context.setOffline(true);
        await page.getByRole('button', { name: '确认拼写', exact: true }).click();
        await page.getByRole('button', { name: '重试确认答案', exact: true }).waitFor({ timeout: 30000 });
        await context.setOffline(false);
        await navigate(page);
        await page.getByRole('button', { name: '重试确认答案', exact: true }).click();
        await page.getByRole('heading', { name: '自测已完成 · 100%', exact: true }).waitFor();
        await page.getByRole('button', { name: '新建自测', exact: true }).click();
        await page.getByLabel('自测词本「英语词本」', { exact: true }).check();
        await page.evaluate(() => window.dispatchEvent(new Event('taskie:data-restored')));
        await eventually(() =>
          page
            .getByLabel('自测词本「英语词本」', { exact: true })
            .isChecked()
            .then((value) => !value),
        );
        assert.equal(
          await page.evaluate(() =>
            Object.keys(sessionStorage).some(
              (key) =>
                key.startsWith('taskie_word_test_v1:') && JSON.parse(sessionStorage.getItem(key)).attempt,
            ),
          ),
          false,
          'restore clears pending attempts',
        );
        await navigate(page, `${base}/child/${other.id}/word-test?language=en`);
        await page.getByText('暂无词本，请先请家长在字词本整理来源。', { exact: true }).waitFor();
        assert.equal(await page.getByRole('button', { name: '开始自测', exact: true }).isDisabled(), true);
        // Slow reads from a previous child are cancelled and cannot fill the next child's page.
        await navigate(page, `${base}/child/${child.id}/word-test?language=en&test=${offline.id}`);
        await page.getByRole('heading', { name: '自测已完成 · 100%', exact: true }).waitFor();
        const stale = held((url) => url === `/api/word-tests/${offline.id}`, 'GET');
        release = stale.release;
        await page.getByRole('button', { name: '读取保存状态', exact: true }).click();
        await bounded(stale.ready);
        await page.evaluate((path) => {
          history.pushState({}, '', path);
          window.dispatchEvent(new PopStateEvent('popstate'));
        }, `/child/${other.id}/word-test?language=en`);
        await page.getByText('暂无词本，请先请家长在字词本整理来源。', { exact: true }).waitFor();
        release();
        release = null;
        await sleep(200);
        assert.equal(await page.locator('[data-word-test-result]').count(), 0);
        // Pagination uses stable server cursors and does not repeat the first page.
        for (let i = 0; i < 21; i++)
          tests.create(
            {
              child_id: child.id,
              language: 'en',
              skill: 'write',
              book_ids: [en.id],
              request_id: requestId(),
              limit: 1,
            },
            parent,
          );
        await navigate(page, `${base}/child/${child.id}/word-test?language=en&view=history`);
        const historyPanel = page.getByRole('region', { name: '自测记录', exact: true });
        await historyPanel.getByRole('button', { name: '加载更多记录', exact: true }).click();
        await eventually(() =>
          historyPanel
            .locator('button')
            .count()
            .then((n) => n > 22),
        );
        // Child entry uses the same UI without any parent management controls.
        const childToken = c.app.jwt.sign({ role: 'child', child_id: child.id, epoch: c.app.sessionEpoch() });
        const childHistory = page.waitForResponse(response => response.request().method() === 'GET' &&
          new URL(response.url()).pathname === '/api/word-tests' && response.request().headers().authorization === `Bearer ${childToken}`);
        await page.evaluate((token) => {
          sessionStorage.removeItem('taskie_parent_token');
          sessionStorage.setItem('taskie_child_token', token);
          window.dispatchEvent(new Event('taskie:session-changed'));
        }, childToken);
        const childHistoryResponse = await childHistory;
        assert.equal(childHistoryResponse.status(), 200);
        await childHistoryResponse.finished();
        await navigate(page, `${base}/child/${child.id}/word-test?language=zh`);
        await page.getByLabel('自测词本「课内词本」', { exact: true }).check();
        await start.click();
        await question.getByRole('button', { name: '揭晓拼音', exact: true }).click();
        await question.getByRole('button', { name: '记住了', exact: true }).click();
        await page.getByRole('heading', { name: '自测已完成 · 100%', exact: true }).waitFor();
      }
      // Recognition words offer each character independently, without revealing pinyin or changing the test.
      const strokeBook = books.create({ child_id: child.id, language: 'zh', name: '笔画动画词本' }, parent);
      const strokeWord = chars.createCharacter({ child_id: child.id, char: '学校', pinyin: 'xué xiào' });
      books.add(strokeBook.id, { character_id: strokeWord.id }, parent);
      const strokeTest = tests.create({ child_id: child.id, language: 'zh', skill: 'recognize', book_ids: [strokeBook.id], request_id: requestId() }, parent);
      await navigate(page, `${base}/child/${child.id}/word-test?language=zh&test=${strokeTest.id}`);
      for (const character of ['学', '校']) {
        await question.getByRole('button', { name: `查看「${character}」的笔画动画`, exact: true }).click();
        const animation = page.getByRole('dialog', { name: `笔画动画 ·「${character}」`, exact: true });
        await animation.locator('svg path').first().waitFor({ state: 'attached' });
        await animation.getByRole('button', { name: '⏸️ 暂停', exact: true }).waitFor();
        await animation.getByRole('button', { name: '关闭', exact: true }).click();
        await animation.waitFor({ state: 'detached' });
      }
      assert.equal(await question.getByText('xué xiào', { exact: true }).count(), 0, 'stroke animation does not reveal recognition pinyin');
      assert.equal(tests.get(strokeTest.id, parent).answered_count, 0);
      await question.getByRole('button', { name: '揭晓拼音', exact: true }).click();
      await question.getByRole('button', { name: '还不熟', exact: true }).click();
      await page.getByRole('heading', { name: '自测已完成 · 0%', exact: true }).waitFor();
      await page.getByText('查看本场题目与首次答案', { exact: true }).click();
      await page.getByRole('button', { name: '查看已确认第 1 题', exact: true }).click();
      await question.getByRole('button', { name: '查看「校」的笔画动画', exact: true }).click();
      await page.getByRole('dialog', { name: '笔画动画 ·「校」', exact: true }).getByRole('button', { name: '⏸️ 暂停', exact: true }).waitFor();
      await page.getByRole('button', { name: '关闭', exact: true }).click();
      assert.equal(tests.get(strokeTest.id, parent).items[0].result, 'wrong', 'reviewing strokes retains the first answer');
      // Explicit feedback for a single character joins future learning without rewriting this test.
      for (const skill of ['write', 'recognize']) c.app.services.wordStudyService.savePlan(child.id, skill,
        { scope_mode: 'books', book_ids: [strokeBook.id], days_of_week: [0,1,2,3,4,5,6] });
      const originalTest = tests.get(strokeTest.id, parent);
      const dailyBefore = c.db.prepare('SELECT * FROM word_study_items').all();
      await question.getByRole('button', { name: '标记问题 / 加入学习', exact: true }).click();
      const marking = page.getByRole('dialog', { name: '标记问题，加入后续学习', exact: true });
      await marking.getByRole('button', { name: '只标「校」', exact: true }).click();
      for (const name of ['不会写', '笔画不对', '拼音不对']) await marking.getByRole('checkbox', { name, exact: true }).check();
      assert.ok(await marking.evaluate(el => el.scrollWidth <= el.clientWidth), 'problem marking fits phone and tablet widths');
      if (width === 320) {
        const h = held(url => url.endsWith('/learning'));
        release = h.release;
        await marking.getByRole('button', { name: '加入后续学习', exact: true }).click();
        await bounded(h.ready);
        assert.equal(await marking.getByRole('button', { name: '关闭', exact: true }).isDisabled(), true);
        assert.equal(await page.getByRole('button', { name: '新建自测', exact: true }).isDisabled(), true);
        await page.keyboard.press('Escape'); assert.equal(await marking.count(), 1);
        await marking.getByRole('alert').waitFor({ timeout: 30000 });
        release(); release = null;
        await marking.getByRole('button', { name: '按原内容重试', exact: true }).click();
      } else await marking.getByRole('button', { name: '加入后续学习', exact: true }).click();
      await marking.waitFor({ state: 'detached' });
      await page.getByRole('status').filter({ hasText: '已将「校」标记为需学习' }).waitFor();
      assert.equal((await page.getByRole('status').filter({ hasText: '已将「校」' }).textContent()).includes('尚无适用'), false);
      const markedChars = chars.listCharacters({ child_id: child.id }).filter(row => row.char === '校');
      assert.equal(markedChars.length, 1);
      assert.deepEqual(markedChars[0].categories, ['needs_write','fix_strokes','fix_pinyin','error_prone']);
      assert.ok(markedChars[0].books.some(book => book.id === strokeBook.id));
      assert.equal(markedChars[0].pinyin, 'xiào');
      assert.deepEqual(tests.get(strokeTest.id, parent), originalTest);
      assert.deepEqual(c.db.prepare('SELECT * FROM word_study_items').all(), dailyBefore, 'existing daily lists stay unchanged');
      assert.deepEqual(chars.getCharacter(strokeWord.id).categories, [], 'other characters in the word are not marked');
      console.log(
        `PASS ${width}/${theme}: book entrance, polyphones, stroke animations, targeted future-learning marks, history, restore, English spelling and ${width === 320 ? 'lost responses/network/concurrent tabs/child role' : 'layout'}`,
      );
    } catch (error) {
      await reportBrowserFailure(`word-tests-${width}`, error, context);
      throw error;
    } finally {
      release?.();
      hold = null;
      await context.close();
    }
  }
  assert.deepEqual(errors, []);
}
main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    if (browser) await browser.close();
    await c.app.close();
    cleanupTestApp(c);
    c.db.close();
  });
