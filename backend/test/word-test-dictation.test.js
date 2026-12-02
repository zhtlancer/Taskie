const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gzipSync, gunzipSync } = require('node:zlib');
const Database = require('better-sqlite3');
const { createTestApp, cleanupTestApp } = require('./helper');
const { initDb, SCHEMA_VERSION } = require('../src/db');
const { validateWordTests } = require('../src/db/word-tests-constraints');
const parent = { role: 'parent' };

async function fixture(t) {
  const c = createTestApp({ dictDir: null });
  await c.app.ready();
  t.after(async () => { await c.app.close(); cleanupTestApp(c); c.db.close(); });
  const { childrenService, englishWordsService: words, wordBooksService: books, wordTestsService: tests } = c.app.services;
  const child = childrenService.createChild({ name: '听写' });
  const book = books.create({ child_id: child.id, language: 'en', name: '英语听写本' }, parent);
  for (const word of ['May', 'apple', 'book', 'school']) {
    const entry = words.createWord({ child_id: child.id, word, definition_zh: '释义', strict_case: word === 'May' }, parent);
    books.add(book.id, { english_word_id: entry.id }, parent);
  }
  let serial = 0;
  const create = (more = {}, actor = parent) => tests.create({
    child_id: child.id, language: 'en', skill: 'write', book_ids: [book.id],
    mode: 'parent_dictation', audio_accent: 'us', request_id: `dictation-create-${++serial}`, ...more,
  }, actor);
  const answer = (session, item, grade, more = {}, actor = parent) => tests.answer(session.id, item.id, {
    grade, request_id: `dictation-answer-${++serial}`, ...more,
  }, actor);
  return { ...c, child, book, tests, create, answer };
}

test('parent-guided dictation preserves all four grades, immutable answers and mode on retry', async t => {
  const c = await fixture(t);
  const own = { role: 'child', child_id: c.child.id };
  // This is a practice method available on the child's device, not a privileged
  // parent operation. answered_by continues to identify the actual account.
  const session = c.create({}, own);
  assert.equal(session.mode, 'parent_dictation');
  assert.equal(session.audio_accent, 'us');
  assert.equal(session.items[0].grade, null);
  for (const [index, grade] of ['fluent', 'hesitant', 'prompted', 'unknown'].entries()) {
    const request_id = `dictation-immutable-${index}`;
    const first = c.answer(session, session.items[index], grade, { request_id, result: 'correct', typed_answer: 'ignored' }, own);
    assert.equal(first.item.grade, grade);
    assert.equal(first.item.typed_answer, null);
    assert.equal(first.item.answered_by, 'child');
    assert.equal(first.item.result, index < 2 ? 'correct' : 'wrong');
    assert.equal(c.answer(session, session.items[index], grade, { request_id }, own).test.answered_count, index + 1);
    assert.throws(() => c.answer(session, session.items[index], index < 2 ? 'unknown' : 'fluent', { request_id }, own), e => e.status === 409);
  }
  const finished = c.tests.get(session.id, parent);
  assert.equal(finished.status, 'completed');
  assert.equal(finished.correct_count, 2);
  const retry = c.tests.retryWrong(session.id, { request_id: 'dictation-retry-0001' }, own);
  assert.equal(retry.mode, 'parent_dictation');
  assert.equal(retry.audio_accent, 'us');
  assert.deepEqual(retry.items.map(item => [item.text, item.grade, item.result]), [['book', null, null], ['school', null, null]]);
  for (const table of ['word_study_states', 'word_study_attempts', 'daily_tasks', 'point_logs']) {
    assert.equal(c.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n, 0, table);
  }
  validateWordTests(c.db);
});

test('dictation validates modes, grades, ownership and leaves legacy spelling grading intact', async t => {
  const c = await fixture(t);
  for (const data of [{ mode: 'other' }, { audio_accent: 'au' }, { skill: 'recognize' }, { language: 'zh' }]) {
    assert.throws(() => c.create(data), e => e.status === 400);
  }
  const session = c.create();
  const other = { role: 'child', child_id: 'other-child' };
  assert.throws(() => c.create({}, other), e => e.status === 403);
  assert.throws(() => c.answer(session, session.items[0], 'fluent', {}, other), e => e.status === 403);
  for (const grade of ['correct', 'wrong', '', null, 'toString']) {
    assert.throws(() => c.answer(session, session.items[0], grade), e => e.status === 400);
  }
  assert.equal(c.tests.get(session.id, parent).answered_count, 0);
  const self = c.create({ mode: 'self' });
  assert.throws(() => c.answer(self, self.items[0], 'fluent'), e => e.status === 400);
  const result = c.answer(self, self.items[0], 'fluent', { typed_answer: 'may', result: 'correct' });
  assert.equal(result.item.result, 'wrong');
  assert.equal(result.item.grade, null);
  validateWordTests(c.db);
});

test('v48 backups retain legacy answers on upgrade; current dictation backups restore and reject corrupt grades or missing columns', async t => {
  const c = await fixture(t);
  const self = c.create({ mode: undefined, audio_accent: undefined });
  c.answer(self, self.items[0], null, { typed_answer: 'May' });
  const legacy = new Database(c.db.serialize());
  try {
    legacy.exec('ALTER TABLE word_test_items DROP COLUMN grade; ALTER TABLE word_tests DROP COLUMN mode; ALTER TABLE word_tests DROP COLUMN audio_accent');
    legacy.pragma('user_version = 48');
    validateWordTests(legacy);
    initDb(legacy);
    validateWordTests(legacy);
    assert.equal(legacy.pragma('user_version', { simple: true }), SCHEMA_VERSION);
    assert.equal(legacy.prepare('SELECT mode FROM word_tests WHERE id=?').get(self.id).mode, 'self');
    assert.equal(legacy.prepare('SELECT result FROM word_test_items WHERE id=?').get(self.items[0].id).result, 'correct');
  } finally { legacy.close(); }
  const snapshot = () => c.app.backupService.create().then(info => fs.readFileSync(c.app.backupService.getPath(info.name)));
  const mutate = (archive, change) => {
    const data = JSON.parse(gunzipSync(archive));
    const db = new Database(Buffer.from(data.database, 'base64'));
    try { change(db); return gzipSync(JSON.stringify({ ...data, database: db.serialize().toString('base64') })); }
    finally { db.close(); }
  };
  const legacyArchive = mutate(await snapshot(), db => {
    db.exec('ALTER TABLE word_test_items DROP COLUMN grade; ALTER TABLE word_tests DROP COLUMN mode; ALTER TABLE word_tests DROP COLUMN audio_accent');
    db.pragma('user_version = 48');
  });
  await c.app.backupService.restore(legacyArchive);
  assert.equal(c.tests.get(self.id, parent).items[0].result, 'correct');
  const session = c.create();
  c.answer(session, session.items[0], 'hesitant');
  const currentArchive = await snapshot();
  await c.app.backupService.restore(currentArchive);
  assert.equal(c.tests.get(session.id, parent).items[0].grade, 'hesitant');
  assert.equal(c.tests.get(session.id, parent).audio_accent, 'us');
  for (const change of [
    db => db.exec('ALTER TABLE word_test_items DROP COLUMN grade'),
    db => db.exec("PRAGMA ignore_check_constraints=ON; UPDATE word_test_items SET grade='fluent' WHERE result IS NULL"),
    db => db.prepare("UPDATE word_test_items SET grade='fluent' WHERE id=?").run(session.items[0].id),
    db => db.exec("PRAGMA ignore_check_constraints=ON; UPDATE word_test_items SET grade='prompted' WHERE grade='hesitant'"),
    db => db.exec("PRAGMA ignore_check_constraints=ON; UPDATE word_tests SET mode='parent_dictation' WHERE mode='self'"),
  ]) {
    await assert.rejects(c.app.backupService.restore(mutate(currentArchive, change)), /独立测试|完整性/);
    assert.equal(c.tests.get(session.id, parent).items[0].grade, 'hesitant');
  }
  validateWordTests(c.db);
});
