const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { validateWordTests } = require('../src/db/word-tests-constraints');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const parent = { role:'parent' };
async function fixture(t, language = 'zh', mode = 'self') {
  t.mock.timers.enable({ apis:['Date'], now:new Date(familyInstant('2026-12-03')) });
  const c = createTestApp({ dictDir:null }); await c.app.ready();
  t.after(async () => { await c.app.close(); cleanupTestApp(c); c.db.close(); });
  const { childrenService, charactersService:chars, englishWordsService:words, wordBooksService:books, wordTestsService:tests, wordPracticeService:practice } = c.app.services;
  const child = childrenService.createChild({ name:'自测收集' }), other = childrenService.createChild({ name:'另一个孩子' });
  const actor = { role:'child', child_id:child.id };
  const entries = language === 'zh'
    ? ['学校','天地'].map((char,i) => chars.createCharacter({ child_id:child.id, char, pinyin:['xué xiào','tiān dì'][i], categories:['write'] }))
    : ['May','June'].map(word => words.createWord({ child_id:child.id, word, definition_zh:'月份', strict_case:true }));
  const book = books.create({ child_id:child.id, language, name:'测试本' }, parent);
  entries.forEach(entry => books.add(book.id, { [language === 'zh' ? 'character_id' : 'english_word_id']:entry.id }, parent));
  let serial = 0;
  const id = () => `test-practice-${++serial}`;
  const session = tests.create({ child_id:child.id, language, skill:'write', mode, book_ids:[book.id], request_id:id() }, actor);
  function finish() {
    for (const item of session.items) tests.answer(session.id, item.id, { request_id:id(), ...(mode === 'parent_dictation' ? { grade:item.position ? 'hesitant' : 'prompted' } : language === 'en' ? { typed_answer:item.text } : { result:'wrong' }) }, actor);
  }
  const choose = (position, more = {}) => ({ item_id:session.items[position].id, ...(language === 'zh' ? { character_index:null, reasons:['needs_write'] } : { skills:['write'] }), ...more });
  const collect = (selections, more = {}, who = actor) => practice.collectTest(session.id, { request_id:id(), selections, ...more }, who);
  const call = (body, who = actor, headers = {}) => c.app.inject({ method:'POST', url:`/api/word-tests/${session.id}/practice`, payload:body,
    headers:{ authorization:'Bearer '+c.app.jwt.sign({ ...who, epoch:c.app.sessionEpoch() }), ...headers } });
  return { ...c, child, other, actor, entries, book, chars, words, books, tests, practice, session, id, finish, choose, collect, call };
}
test('completed results collect whole words and selected characters with live book inheritance, without changing progress or answers', async t => {
  const c = await fixture(t); c.finish();
  const oldBook = c.books.create({ child_id:c.child.id, language:'zh', name:'后来加入的本' }, parent);
  c.books.add(oldBook.id, { character_id:c.entries[0].id }, parent);
  const beforeTest = c.tests.get(c.session.id, c.actor);
  const tables = ['word_study_states','word_study_days','daily_tasks','point_logs'];
  const before = tables.map(table => c.db.prepare(`SELECT * FROM ${table}`).all());
  const result = c.collect([c.choose(0, { character_index:1, reasons:['fix_strokes','fix_pinyin'] }), c.choose(1)], {}, parent);
  assert.equal(result.results.length, 3); assert.ok(result.results.every(row => row.added && row.status === 'pending'));
  const derived = c.db.prepare("SELECT id FROM characters WHERE child_id=? AND char='校'").get(c.child.id);
  assert.deepEqual(c.chars.getCharacter(derived.id).books.map(book => book.id), [c.book.id]);
  assert.deepEqual(c.chars.getCharacter(c.entries[0].id).categories, ['write']);
  assert.deepEqual(tables.map(table => c.db.prepare(`SELECT * FROM ${table}`).all()), before);
  assert.deepEqual(c.tests.get(c.session.id, c.actor), beforeTest);
  validateWordTests(c.db);
  const backup = c.app.backupService;
  const archive = fs.readFileSync(backup.getPath((await backup.create('result-collection')).name));
  await backup.restore(archive);
  validateWordTests(c.db);
  assert.equal(c.practice.overview(c.child.id,'zh',c.actor).items.length,3);
});
test('batch results distinguish pending, ongoing and completed items; receipts never re-add removed work', async t => {
  const c = await fixture(t, 'en', 'parent_dictation'); c.finish();
  const selection = [c.choose(0)];
  const first = c.collect(selection); assert.equal(first.results[0].added, true);
  const pending = c.collect(selection); assert.equal(pending.results[0].added, false); assert.equal(pending.results[0].status, 'pending');
  const start = c.practice.start(c.child.id,'en',{ skill:'write', request_id:c.id() },c.actor);
  assert.equal(c.collect(selection).results[0].status, 'in_progress');
  c.tests.answer(start.id,start.items[0].id,{ typed_answer:'May', request_id:c.id() },c.actor);
  assert.equal(c.collect(selection).results[0].status, 'completed');
  const request_id = c.id(), body = { request_id, selections:[c.choose(1, { skills:['recognize','write'] })] };
  const saved = c.practice.collectTest(c.session.id,body,c.actor);
  for (const row of saved.results) c.practice.remove(c.child.id,row.id,c.actor);
  assert.equal(c.practice.collectTest(c.session.id,body,c.actor).replayed,true);
  assert.equal(c.practice.overview(c.child.id,'en',c.actor).items.some(row => row.english_word_id === c.entries[1].id),false);
  assert.throws(() => c.practice.collectTest(c.session.id,{ ...body, selections:[c.choose(0)] },c.actor), error => error.code === 'FORM_SUBMISSION_CONFLICT');
});
test('invalid later selections roll back derived characters, memberships, queue and receipts atomically', async t => {
  const c = await fixture(t); c.finish();
  const request_id = c.id();
  assert.throws(() => c.collect([c.choose(0,{ character_index:1 }), c.choose(1,{ character_index:8 })], { request_id }),error => error.status === 400);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM characters WHERE char='校'").get().n,0);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM form_submission_receipts WHERE id=?').get(request_id).n,0);
  assert.throws(() => c.collect([c.choose(0), { item_id:'unrelated-item', reasons:['needs_write'] }]), error => error.status === 404);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
});
test('requires completion, authorization and current generation; rejects changed and deleted source snapshots', async t => {
  const c = await fixture(t, 'en');
  assert.equal((await c.call({ request_id:c.id(), selections:[c.choose(0)] })).statusCode,409);
  c.finish();
  assert.equal((await c.call({ request_id:c.id(), selections:[c.choose(0)] },{ role:'child', child_id:c.other.id })).statusCode,403);
  assert.equal((await c.call({ request_id:c.id(), selections:[c.choose(0)] },parent,{ 'X-Taskie-Data-Generation':'old-generation' })).statusCode,409);
  c.words.updateWord(c.entries[0].id,{ word:'July', expected_version:c.words.getWord(c.entries[0].id).version },parent);
  assert.equal((await c.call({ request_id:c.id(), selections:[c.choose(1),c.choose(0)] })).statusCode,409);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
  c.db.prepare('DELETE FROM english_words WHERE id=?').run(c.entries[1].id);
  assert.equal((await c.call({ request_id:c.id(), selections:[c.choose(1)] })).statusCode,409);
});
test('rejects malformed batches and deduplicates repeated targets and skills', async t => {
  const c = await fixture(t); c.finish();
  for (const selections of [[], Array(201).fill(c.choose(0)), [null], [c.choose(0,{ reasons:[] })], [c.choose(0,{ reasons:['invalid'] })]]) {
    assert.equal((await c.call({ request_id:c.id(), selections })).statusCode,400);
  }
  const result = c.collect([c.choose(0),c.choose(0,{ reasons:['needs_write','needs_write','fix_pinyin'] })]);
  assert.equal(result.results.length,2); assert.ok(result.results.every(row => row.added));
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,2);
});
