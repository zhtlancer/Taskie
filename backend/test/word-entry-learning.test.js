const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const { getTodayDate, shiftDate } = require('../src/utils/date');
const parent = { role: 'parent' };
async function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(familyInstant('2026-12-03')) });
  const c = createTestApp({ dictDir: null }); await c.app.ready();
  t.after(async () => { await c.app.close(); cleanupTestApp(c); c.db.close(); });
  const { childrenService, charactersService: chars, englishWordsService: english, wordEntryLearningService: entries, wordStudyService: study, wordBooksService: books } = c.app.services;
  const child = childrenService.createChild({ name: '查询学习状态' }), other = childrenService.createChild({ name: '其他孩子' });
  const zh = chars.createCharacter({ child_id: child.id, char: '学校', pinyin: 'xué xiào', categories: ['write'] });
  const en = english.createWord({ child_id: child.id, word: 'May', definition_zh: '五月', strict_case: true, categories: ['write'] });
  const lower = english.createWord({ child_id: child.id, word: 'may', definition_zh: '可以', confirmed_case_variants: ['May'] });
  const book = books.create({ child_id: child.id, language: 'zh', name: '课堂生词' }, parent);
  books.add(book.id, { character_id: zh.id }, parent);
  let serial = 0;
  const call = (method, path, body, actor = parent, headers = {}) => c.app.inject({ method, url: '/api/children/' + child.id + '/word-entry-learning' + path,
    headers: { authorization: 'Bearer ' + c.app.jwt.sign({ ...actor, epoch: c.app.sessionEpoch() }), ...headers }, payload: body });
  const read = (lang, text, actor) => call('GET', `?language=${lang}&text=${encodeURIComponent(text)}`, undefined, actor);
  const save = (lang, entry, data = {}, actor, headers) => call('POST', `/${lang}/${entry.id}`, {
    action: 'relearn', skills: ['write'], categories: entry.categories, expected_categories: entry.categories,
    expected_text: entry.char || entry.word, expected_version: entry.version ?? null, request_id: `entry-learning-${++serial}`, ...data
  }, actor, headers);
  const seed = (lang, entry, skill) => c.db.prepare(`INSERT INTO word_study_states
    (id, child_id, language, character_id, english_word_id, skill, stage, next_due_date, last_review_date, failures) VALUES (?,?,?,?,?,?,4,?,?,3)`)
    .run(`${entry.id}-${skill}`, child.id, lang, lang === 'zh' ? entry.id : null, lang === 'en' ? entry.id : null, skill, shiftDate(getTodayDate(), 30), getTodayDate());
  const state = (id, skill = 'write') => c.db.prepare('SELECT * FROM word_study_states WHERE (character_id = ? OR english_word_id = ?) AND skill = ?').get(id, id, skill);
  const plan = (lang, skill, data = {}) => study.savePlan(child.id, skill, { days_of_week: [0,1,2,3,4,5,6], ...data }, lang);
  return { ...c, child, other, chars, english, entries, study, books, zh, en, lower, book, read, save, seed, state, plan };
}

test('lookup is exact, scoped and read-only; saved metadata, books and per-skill progress survive dictionary independence', async t => {
  const c = await fixture(t); c.seed('en', c.en, 'write'); c.plan('en', 'write');
  const tables = ['word_study_days','word_study_states','word_study_items','daily_tasks','point_logs'];
  const snapshot = () => tables.map(table => c.db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot();
  const upper = await c.read('en', 'May'); assert.equal(upper.statusCode, 200, upper.body);
  assert.equal(upper.json().id, c.en.id); assert.equal(upper.json().strict_case, true);
  assert.equal(upper.json().skills.find(row => row.skill === 'write').stage, 4);
  assert.equal((await c.read('en', 'may')).json().id, c.lower.id);
  assert.equal((await c.read('en', 'MAY')).json(), null);
  assert.equal((await c.read('zh', '学校')).json().books[0].name, '课堂生词');
  assert.equal((await c.read('zh', '校')).json(), null);
  assert.deepEqual(snapshot(), before);
  assert.equal((await c.read('en', 'May', { role: 'child', child_id: c.other.id })).statusCode, 403);
  assert.equal((await c.read('xx', 'May')).statusCode, 400);
});

for (const lang of ['zh', 'en']) test(`${lang}: reopening selected skills preserves histories, snapshots, other skills and safe receipts`, async t => {
  const c = await fixture(t), entry = lang === 'zh' ? c.zh : c.en;
  c.seed(lang, entry, 'write'); c.seed(lang, entry, 'recognize'); c.plan(lang, 'write'); c.plan(lang, 'recognize');
  if (lang === 'zh') c.chars.markMastered(entry.id, true); else c.english.markMastered(entry.id, true);
  const current = c.entries.entry(entry.id, lang), beforeWrite = c.state(entry.id), beforeRecognize = c.state(entry.id, 'recognize');
  const tables = ['word_study_days','word_study_batches','word_study_items','word_study_attempts','daily_tasks','point_logs','homework_sessions'];
  const snapshot = () => tables.map(table => c.db.prepare(`SELECT * FROM ${table}`).all());
  const before = snapshot(), body = { request_id: `stable-relearn-${lang}` };
  const result = await c.save(lang, current, body); assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().is_mastered, false);
  assert.deepEqual(c.state(entry.id), { ...beforeWrite, stage: 0, next_due_date: shiftDate(getTodayDate(), 1) });
  assert.deepEqual(c.state(entry.id, 'recognize'), beforeRecognize); assert.deepEqual(snapshot(), before);
  c.db.prepare('UPDATE word_study_states SET stage = 2, next_due_date = ? WHERE id = ?').run(shiftDate(getTodayDate(), 7), beforeWrite.id);
  const advanced = c.state(entry.id);
  assert.equal((await c.save(lang, current, body)).statusCode, 200);
  assert.deepEqual(c.state(entry.id), advanced, 'old retry must not reset later learning');
  assert.equal((await c.save(lang, current, { ...body, skills: ['recognize'] })).statusCode, 409);
  const archive = fs.readFileSync(c.app.backupService.getPath((await c.app.backupService.create('relearn')).name));
  await c.app.backupService.restore(archive);
  assert.equal((await c.save(lang, current, body)).statusCode, 200);
  assert.deepEqual(c.state(entry.id), advanced);
  if (lang === 'zh') c.chars.deleteCharacter(entry.id, parent); else c.english.deleteWord(entry.id, parent);
  assert.ok([404, 409].includes((await c.save(lang, current, body)).statusCode));
  assert.equal(c.entries.entry(entry.id, lang), null);
});

test('fresh relearning does not invent study records; eligibility explains absent plans, scope, quantities and meanings', async t => {
  const c = await fixture(t);
  const result = await c.save('zh', c.zh); assert.equal(result.statusCode, 200, result.body);
  assert.equal(c.state(c.zh.id), undefined);
  assert.ok(result.json().skills.every(row => row.plan_status === 'disabled'));
  c.plan('zh', 'write', { new_target: 0, review_target: 5 });
  assert.equal(c.entries.describe(c.zh.id, 'zh').skills.find(row => row.skill === 'write').plan_status, 'no_new_target');
  c.plan('zh', 'write', { new_target: 3, categories: ['fix_pinyin'] });
  assert.equal(c.entries.describe(c.zh.id, 'zh').skills.find(row => row.skill === 'write').plan_status, 'outside_scope');
  c.plan('zh', 'write', { categories: [], scope_mode: 'books', book_ids: [c.book.id] });
  assert.equal(c.entries.describe(c.zh.id, 'zh').skills.find(row => row.skill === 'write').plan_status, 'eligible');
  c.seed('zh', c.zh, 'write'); c.plan('zh', 'write', { new_target: 3, review_target: 0 });
  assert.equal(c.entries.describe(c.zh.id, 'zh').skills.find(row => row.skill === 'write').plan_status, 'no_review_target');
  const empty = c.english.createWord({ child_id: c.child.id, word: 'empty' }); c.plan('en', 'write');
  assert.equal(c.entries.describe(empty.id, 'en').skills.find(row => row.skill === 'write').plan_status, 'no_definition');
});

for (const lang of ['zh', 'en']) test(`${lang}: categories alone preserve mastery and memory; child cannot remove; concurrent edits and restore reject atomically`, async t => {
  const c = await fixture(t), entry = lang === 'zh' ? c.zh : c.en, childActor = { role: 'child', child_id: c.child.id };
  c.seed(lang, entry, 'write'); const prior = c.state(entry.id);
  const result = await c.save(lang, entry, { action: 'categories', categories: ['write','error_prone'] }, childActor);
  assert.equal(result.statusCode, 200, result.body); assert.deepEqual(c.state(entry.id), prior);
  const current = c.entries.entry(entry.id, lang);
  assert.equal((await c.save(lang, current, { categories: [] }, childActor)).statusCode, 403);
  assert.equal((await c.save(lang, entry, { categories: ['recognize'] })).statusCode, 409);
  assert.equal((await c.save(lang, current, {}, parent, { 'x-taskie-data-generation': 'stale' })).statusCode, 409);
  assert.equal((await c.save(lang, current, {}, { role: 'child', child_id: c.other.id })).statusCode, 403);
  assert.deepEqual(c.state(entry.id), prior);
  for (const invalid of [{ skills: [] }, { skills: ['bad'] }, { categories: ['bad'] }, { expected_categories: null }, { action: 'bad' }, { request_id: 'bad' }]) {
    assert.equal((await c.save(lang, current, invalid)).statusCode, 400, JSON.stringify(invalid));
  }
  if (lang === 'zh') c.chars.markMastered(entry.id, true); else c.english.markMastered(entry.id, true);
  const mastered = c.entries.entry(entry.id, lang);
  assert.equal((await c.save(lang, mastered, { action: 'categories', categories: [] })).json().is_mastered, true);
  assert.deepEqual(c.state(entry.id), prior);
});
