const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const Database = require('better-sqlite3');
const { validateWordTests } = require('../src/db/word-tests-constraints');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const { getTodayDate, shiftDate } = require('../src/utils/date');
const parent = { role: 'parent' };
async function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(familyInstant('2026-12-02', '12:00:00')) });
  const c = createTestApp({ dictDir: null }); await c.app.ready();
  t.after(async () => { await c.app.close(); cleanupTestApp(c); c.db.close(); });
  const { childrenService, charactersService: chars, wordBooksService: books, wordTestsService: tests, wordStudyService: study } = c.app.services;
  const child = childrenService.createChild({ name: '问题标记' }), other = childrenService.createChild({ name: '其他孩子' });
  const book = books.create({ child_id: child.id, language: 'zh', name: '语文课本' }, parent);
  const word = chars.createCharacter({ child_id: child.id, char: '学校', pinyin: 'xué xiào' });
  books.add(book.id, { character_id: word.id }, parent);
  const exam = tests.create({ child_id: child.id, language: 'zh', skill: 'write', book_ids: [book.id], request_id: 'create-learning-test' }, parent);
  let serial = 0;
  const call = (body = {}, actor = parent, path = `/${exam.id}/items/${exam.items[0].id}/learning`, extraHeaders = {}) => c.app.inject({
    method: 'POST', url: '/api/word-tests' + path,
    headers: { authorization: `Bearer ${c.app.jwt.sign({ ...actor, epoch: c.app.sessionEpoch() })}`, ...extraHeaders },
    payload: { reasons: ['needs_write'], request_id: `mark-learning-test-${++serial}`, ...body }
  });
  const plan = skill => study.savePlan(child.id, skill, { scope_mode: 'books', book_ids: [book.id], days_of_week: [0,1,2,3,4,5,6] });
  const today = getTodayDate();
  const state = (id, skill = 'write') => c.db.prepare('SELECT * FROM word_study_states WHERE character_id = ? AND skill = ?').get(id, skill);
  const seed = (id, skill) => c.db.prepare(`INSERT INTO word_study_states
    (id,child_id,language,character_id,skill,stage,next_due_date,last_review_date,failures) VALUES (?,?,'zh',?,?,4,?,?,2)`)
    .run(`state-${id}-${skill}`, child.id, id, skill, shiftDate(today, 30), today);
  return { ...c, chars, books, tests, study, child, other, book, word, exam, call, plan, today, state, seed };
}

test('marking a word reopens only requested memory skills, preserves answers, daily snapshots and actual learning records', async t => {
  const c = await fixture(t); c.plan('write'); c.plan('recognize');
  c.seed(c.word.id, 'write'); c.seed(c.word.id, 'recognize');
  c.chars.markMastered(c.word.id, true);
  const tables = ['word_tests','word_test_items','word_study_days','word_study_batches','word_study_items','word_study_attempts','daily_tasks','point_logs','homework_sessions'];
  const snapshot = () => tables.map(table => c.db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot(), prior = c.state(c.word.id), recognition = c.state(c.word.id, 'recognize');
  const response = await c.call({ reasons: ['needs_write','fix_strokes'] });
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(response.json().categories, ['needs_write','fix_strokes','error_prone']);
  assert.equal(response.json().is_mastered, false);
  assert.deepEqual(response.json().skills, [{ skill: 'write', scheduled: true }]);
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(c.state(c.word.id), { ...prior, stage: 0, next_due_date: shiftDate(c.today, 1) });
  assert.deepEqual(c.state(c.word.id, 'recognize'), recognition);
  assert.equal(c.chars.getCharacter(c.word.id).pinyin, 'xué xiào');
  t.mock.timers.setTime(new Date(familyInstant(shiftDate(c.today, 1))).getTime());
  const next = c.study.today(c.child.id, 'zh').days;
  assert.ok(next.find(day => day.skill === 'write').batches[0].items.some(item => item.character_id === c.word.id && item.kind === 'review'));
  assert.equal(next.find(day => day.skill === 'recognize').base_total, 0, 'an unrelated reading interval is not brought forward');
});

test('single characters inherit only live source-book membership and snapshot reading; existing readings and other words survive', async t => {
  const c = await fixture(t); c.plan('write'); c.plan('recognize');
  const original = c.chars.getCharacter(c.word.id);
  const response = await c.call({ character_index: 1, reasons: ['needs_write', 'fix_pinyin'] }, { role: 'child', child_id: c.child.id });
  assert.equal(response.statusCode, 200, response.body);
  const entry = response.json();
  assert.equal(entry.char, '校'); assert.equal(entry.pinyin, 'xiào');
  assert.ok(entry.books.some(book => book.id === c.book.id));
  assert.deepEqual(entry.skills, [{ skill: 'write', scheduled: true }, { skill: 'recognize', scheduled: true }]);
  assert.deepEqual(c.chars.getCharacter(c.word.id), original);
  assert.equal(c.state(entry.id), undefined, 'unlearned characters enter as fresh, without invented study dates');
  const xue = c.chars.createCharacter({ child_id: c.child.id, char: '学', pinyin: 'xuè', categories: ['recognize'] });
  await c.call({ character_index: 0, reasons: ['fix_pinyin'] });
  assert.equal(c.chars.getCharacter(xue.id).pinyin, 'xuè', 'standard reading is never overwritten');
  assert.equal(c.books.items(c.book.id, {}, parent).items.find(item => item.character_id === xue.id).pinyin_override, 'xué');
  assert.equal(c.tests.get(c.exam.id, parent).items[0].pinyin, 'xué xiào');
  t.mock.timers.setTime(new Date(familyInstant(shiftDate(c.today, 1))).getTime());
  for (const day of c.study.today(c.child.id, 'zh').days) {
    assert.ok(day.batches[0].items.some(item => item.character_id === entry.id && item.kind === 'new'), 'derived character joins the next planned list');
  }
});

test('receipts prevent duplicate marks, stale retries do not reset later study, and deleted entries are not resurrected', async t => {
  const c = await fixture(t); c.plan('write'); c.seed(c.word.id, 'write');
  const body = { request_id: 'stable-mark-learning-1', reasons: ['needs_write'] };
  const first = await c.call(body); assert.equal(first.statusCode, 200, first.body);
  c.db.prepare('UPDATE word_study_states SET stage = 2, next_due_date = ? WHERE character_id = ?').run(shiftDate(c.today, 7), c.word.id);
  const afterStudy = c.state(c.word.id);
  assert.equal((await c.call(body)).json().id, c.word.id);
  assert.deepEqual(c.state(c.word.id), afterStudy);
  assert.equal((await c.call({ ...body, reasons: ['fix_pinyin'] })).statusCode, 409);
  c.chars.deleteCharacter(c.word.id, parent);
  assert.equal((await c.call(body)).statusCode, 409);
  assert.equal((await c.call({ character_index: 0 })).statusCode, 409);
  assert.equal(c.db.prepare('SELECT count(*) n FROM characters WHERE child_id = ?').get(c.child.id).n, 0);
});

test('permissions, bound item IDs, invalid marks and restore generations reject without writes', async t => {
  const c = await fixture(t), alien = { role: 'child', child_id: c.other.id };
  const before = c.db.prepare('SELECT * FROM characters').all();
  assert.equal((await c.call({}, alien)).statusCode, 403);
  assert.equal((await c.call({}, parent, `/${c.exam.id}/items/missing/learning`)).statusCode, 404);
  const another = c.tests.create({ child_id: c.child.id, language: 'zh', skill: 'write', book_ids: [c.book.id], request_id: 'another-bound-test' }, parent);
  assert.equal((await c.call({}, parent, `/${c.exam.id}/items/${another.items[0].id}/learning`)).statusCode, 404);
  for (const body of [{ reasons: [] }, { reasons: ['write'] }, { reasons: null }, { character_index: -1 }, { character_index: 2 }, { character_index: '1' }, { request_id: 'bad' }]) {
    assert.equal((await c.call(body)).statusCode, 400, JSON.stringify(body));
  }
  assert.equal((await c.call({}, parent, undefined, { 'x-taskie-data-generation': 'old' })).statusCode, 409);
  assert.deepEqual(c.db.prepare('SELECT * FROM characters').all(), before);
});

test('learning scope, category and quantity restrictions remain explicit; markings survive backup and safe replay', async t => {
  const c = await fixture(t);
  const noPlan = await c.call({ character_index: 1, reasons: ['fix_strokes','fix_pinyin'] });
  assert.ok(noPlan.json().skills.every(skill => !skill.scheduled));
  c.study.savePlan(c.child.id, 'write', { days_of_week: [0,1,2,3,4,5,6], categories: ['write'], new_target: 0, review_target: 10 });
  assert.equal((await c.call()).json().skills[0].scheduled, false);
  const body = { request_id: 'backup-mark-learning-1', reasons: ['needs_recognize'] };
  const marked = await c.call(body);
  const damaged = new Database(c.db.serialize());
  try {
    damaged.prepare("UPDATE form_submission_receipts SET child_id = ? WHERE kind = 'word-test-learning'").run(c.other.id);
    assert.throws(() => validateWordTests(damaged), /独立测试/);
  } finally { damaged.close(); }
  const archive = fs.readFileSync(c.app.backupService.getPath((await c.app.backupService.create('marks')).name));
  c.db.prepare('UPDATE characters SET categories = ?').run('[]');
  await c.app.backupService.restore(archive);
  assert.ok(c.chars.getCharacter(c.word.id).categories.includes('needs_recognize'));
  assert.equal((await c.call(body)).json().id, marked.json().id);
});
