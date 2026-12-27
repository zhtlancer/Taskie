const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { gunzipSync, gzipSync } = require('node:zlib');
const Database = require('better-sqlite3');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const { getTodayDate, shiftDate } = require('../src/utils/date');
const { SCHEMA_VERSION } = require('../src/db');
const { validateWordPractice } = require('../src/db/word-practice-constraints');
const { validateWordTests } = require('../src/db/word-tests-constraints');
const parent = { role:'parent' };
async function fixture(t) {
  t.mock.timers.enable({ apis:['Date'], now:new Date(familyInstant('2026-12-03')) });
  const c = createTestApp({ dictDir:null }); await c.app.ready();
  t.after(async () => { await c.app.close(); cleanupTestApp(c); c.db.close(); });
  const { childrenService, charactersService:chars, englishWordsService:words, wordBooksService:books, wordPracticeService:practice, wordTestsService:tests, wordStudyService:study } = c.app.services;
  const child = childrenService.createChild({ name:'收集加练' }), other = childrenService.createChild({ name:'其他孩子' });
  const zh = chars.createCharacter({ child_id:child.id, char:'学校', pinyin:'xué xiào', categories:['write'] });
  const en = words.createWord({ child_id:child.id, word:'May', definition_zh:'五月', strict_case:true, categories:['write'] });
  const actor = { role:'child', child_id:child.id };
  let serial = 0;
  const id = () => `practice-test-${++serial}`;
  const add = (lang = 'zh', entry = zh, skills = ['write'], more = {}, who = actor) => practice.add(child.id, lang, entry.id, { skills,request_id:id(), ...more }, who);
  const start = (lang = 'zh', skill = 'write', more = {}, who = actor) => practice.start(child.id,lang,{skill,request_id:id(), ...more},who);
  const answer = (session, item = session.items[0], more = {}) => tests.answer(session.id,item.id,{request_id:id(),result:'correct', ...more},actor);
  const list = (lang = 'zh') => practice.overview(child.id,lang,actor);
  const call = (method, path, body, who = actor, headers = {}) => c.app.inject({ method,url:`/api/children/${child.id}/word-practice${path}`,payload:body,
    headers:{ authorization:'Bearer '+c.app.jwt.sign({...who,epoch:c.app.sessionEpoch()}),...headers } });
  return { ...c, child,other,chars,words,books,practice,tests,study,zh,en,actor,id,add,start,answer,list,call };
}
test('collection is scoped, additive, exact-case, durable across days and has no learning or task side effects', async t => {
  const c = await fixture(t);
  const lower = c.words.createWord({child_id:c.child.id,word:'may',definition_zh:'可以',confirmed_case_variants:['May']});
  const before = ['word_study_states','word_study_days','daily_tasks','point_logs'].map(table => c.db.prepare(`SELECT * FROM ${table}`).all());
  c.add(); c.add('zh',c.zh,['recognize','write']); c.add('en',c.en); c.add('en',lower);
  assert.equal(c.list().items.length,2); assert.equal(c.list('en').items.length,2);
  assert.deepEqual(['word_study_states','word_study_days','daily_tasks','point_logs'].map(table => c.db.prepare(`SELECT * FROM ${table}`).all()),before);
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04')).getTime());
  c.add(); assert.equal(c.list().items.length,2); assert.equal(c.list().items[0].queued_date,'2026-12-03');
  c.practice.remove(c.child.id,c.list().items.find(item => item.skill==='recognize').id,c.actor);
  assert.equal(c.list().items.length,1);
  assert.equal((await c.call('GET','?language=zh',undefined,{role:'child',child_id:c.other.id})).statusCode,403);
  assert.equal((await c.call('POST',`/zh/${c.zh.id}`,{skills:['write'],request_id:c.id()},{role:'child',child_id:c.other.id})).statusCode,403);
  const foreign = c.chars.createCharacter({child_id:c.other.id,char:'云',pinyin:'yún'});
  assert.throws(() => c.add('zh',foreign),error => error.status===403);
  validateWordPractice(c.db);
});
test('starting freezes one skill only, is idempotent, admits later collection separately, and supports invalid-content recovery', async t => {
  const c = await fixture(t); c.add('zh',c.zh,['recognize','write']);
  const request_id = c.id(), session = c.start('zh','write',{request_id});
  assert.equal(c.start('zh','write',{request_id}).id,session.id);
  assert.equal(c.start().id,session.id,'another device resumes the active group');
  assert.equal(c.list().items.find(row => row.skill==='recognize').status,'pending');
  assert.throws(() => c.practice.remove(c.child.id,c.list().items.find(row=>row.skill==='write').id,c.actor),error => error.status===409);
  const fresh = c.chars.createCharacter({child_id:c.child.id,char:'云',pinyin:'yún'}); c.add('zh',fresh);
  assert.equal(c.tests.get(session.id,c.actor).total_count,1);
  c.answer(session,session.items[0],{result:'wrong'}); assert.equal(c.start().items[0].text,'云');
  assert.throws(() => c.tests.retryWrong(session.id,{request_id:c.id()},c.actor),error => error.status===409);
  const unknown = c.words.createWord({child_id:c.child.id,word:'unknown'}); c.add('en',unknown);
  assert.throws(() => c.start('en'),error => error.status===400 && error.message.includes('unknown'));
  assert.equal(c.list('en').items[0].status,'pending');
  validateWordPractice(c.db); validateWordTests(c.db);
});
test('answers preserve the frozen required list, record actual dates once, avoid early advancement, and allow same-day correction', async t => {
  const c = await fixture(t); c.study.savePlan(c.child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:1},'zh');
  const day = c.study.today(c.child.id).days.find(day=>day.skill==='write');
  const frozen = c.db.prepare('SELECT * FROM daily_tasks WHERE study_day_id=?').get(day.id);
  c.add(); const session = c.start(); const request_id=c.id();
  c.answer(session,session.items[0],{request_id}); c.answer(session,session.items[0],{request_id});
  assert.deepEqual(c.db.prepare('SELECT * FROM daily_tasks WHERE study_day_id=?').get(day.id),frozen);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM point_logs').get().n,1);
  assert.equal(c.tests.get(session.id,c.actor).practice.points,0,'unfinished base never rewards a manual extra');
  const state = () => c.db.prepare('SELECT * FROM word_study_states WHERE character_id=? AND skill=?').get(c.zh.id,'write');
  assert.equal(state().last_review_date,getTodayDate());
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04')).getTime());
  c.db.prepare('UPDATE word_study_states SET stage=3,next_due_date=?').run(shiftDate(getTodayDate(),15));
  c.add(); const early=c.start(); c.answer(early);
  assert.equal(state().stage,3); assert.equal(state().next_due_date,shiftDate(getTodayDate(),15));
  // A completed queue entry cannot be inserted again on the same day.
  c.add(); assert.equal(c.list().items.length,1); assert.equal(c.list().items[0].status,'completed');
  validateWordPractice(c.db); validateWordTests(c.db);
});
test('cross-day continuation and dictation grades update memory with server dates; strict case is judged on the server', async t => {
  const c = await fixture(t); c.add('en',c.en);
  const session=c.start('en','write',{mode:'parent_dictation',audio_accent:'us'});
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04')).getTime());
  const result=c.answer(session,session.items[0],{grade:'prompted'});
  assert.equal(result.item.result,'wrong'); assert.equal(result.test.practice.earned_date,'2026-12-04');
  const state=c.db.prepare('SELECT * FROM word_study_states WHERE english_word_id=?').get(c.en.id);
  assert.equal(state.last_review_date,'2026-12-04'); assert.equal(state.next_due_date,'2026-12-05');
  const retry=c.tests.retryWrong(session.id,{request_id:c.id()},c.actor); assert.ok(retry.practice);
  c.answer(retry,retry.items[0],{grade:'fluent'});
  assert.equal(c.db.prepare('SELECT stage FROM word_study_states WHERE id=?').get(state.id).stage,0,'same-day answer never advances twice');
  const other=c.words.createWord({child_id:c.child.id,word:'I',definition_zh:'我',strict_case:true}); c.add('en',other);
  const spelling=c.start('en'); assert.equal(c.answer(spelling,spelling.items[0],{typed_answer:'i'}).item.result,'wrong');
  validateWordPractice(c.db); validateWordTests(c.db);
});
test('collected practice and automatic extra groups share the same reward quota and safe retries never award twice', async t => {
  const c=await fixture(t);
  const extra=c.chars.createCharacter({child_id:c.child.id,char:'云',pinyin:'yún',categories:['write']});
  const third=c.chars.createCharacter({child_id:c.child.id,char:'雨',pinyin:'yǔ',categories:['write']});
  c.study.savePlan(c.child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:1,extra_points:3,extra_reward_limit:1},'zh');
  const day=c.study.today(c.child.id).days.find(day=>day.skill==='write');
  c.study.grade(day.batches[0].items[0].id,{result:'good',request_id:c.id()},'child');
  const target=[c.zh,extra,third].find(entry=>entry.id!==day.batches[0].items[0].character_id);
  c.add('zh',target); const session=c.start(); const request_id=c.id();
  const result=c.answer(session,session.items[0],{request_id,result:'wrong'}); assert.equal(result.test.practice.points,3);
  c.answer(session,session.items[0],{request_id,result:'wrong'}); assert.equal(c.study.extraRewardCount(day.id),1);
  const retry=c.tests.retryWrong(session.id,{request_id:c.id()},c.actor);
  assert.equal(c.answer(retry).test.practice.points,0,'retesting the same group cannot farm rewards');
  const automatic=c.study.extra(day.id,c.id()).batches.find(batch=>batch.is_extra);
  assert.ok(automatic);
  for(const item of automatic.items) c.study.grade(item.id,{result:'good',request_id:c.id()},'child');
  assert.equal(c.study.describeDay(day.id).batches.find(batch=>batch.id===automatic.id).points,0);
  assert.equal(c.study.describeDay(day.id).extra_rewarded,1);
  validateWordPractice(c.db); validateWordTests(c.db);
});
test('deleted sources keep session snapshots, do not recreate memory, and current backups restore queues and settlements safely', async t => {
  const c=await fixture(t); c.add(); const session=c.start(); c.chars.deleteCharacter(c.zh.id,parent);
  assert.equal(c.list().items.length,0); assert.equal(c.tests.get(session.id,c.actor).items[0].text,'学校');
  c.answer(session); assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_study_states').get().n,0);
  c.add('en',c.en); const pending=c.list('en').items[0];
  const backup=c.app.backupService, archive=fs.readFileSync(backup.getPath((await backup.create('practice')).name));
  c.practice.remove(c.child.id,pending.id,c.actor);
  await backup.restore(archive); assert.equal(c.list('en').items[0].id,pending.id);
  assert.equal(c.tests.get(session.id,c.actor).practice.points,0);
  validateWordPractice(c.db); validateWordTests(c.db);
});
test('v49 backups upgrade empty queues, v50 missing tables and forged ownership/settlement are rejected before live restore', async t => {
  const c=await fixture(t), backup=c.app.backupService;
  const original=JSON.parse(gunzipSync(fs.readFileSync(backup.getPath((await backup.create()).name))));
  const mutate=fn=>{const db=new Database(Buffer.from(original.database,'base64'));try{fn(db);return gzipSync(Buffer.from(JSON.stringify({...original,database:db.serialize().toString('base64')})));}finally{db.close();}};
  const old=mutate(db=>{db.exec('DROP TABLE word_practice_returns; DROP TABLE word_practice_endings; DROP TABLE word_practice_queue; DROP TABLE word_practice_sessions');db.pragma('user_version = 49');});
  await backup.restore(old); assert.equal(c.db.pragma('user_version',{simple:true}),SCHEMA_VERSION); assert.deepEqual(c.list().items,[]);
  const damaged=mutate(db=>db.exec('DROP TABLE word_practice_queue'));
  await assert.rejects(backup.restore(damaged),/加练|完整性/);
  c.add(); const snapshot=await backup.create(), data=JSON.parse(gunzipSync(fs.readFileSync(backup.getPath(snapshot.name))));
  const db=new Database(Buffer.from(data.database,'base64'));
  try { db.exec('DROP TRIGGER word_practice_queue_update'); db.prepare('UPDATE word_practice_queue SET child_id=?').run(c.other.id);
    await assert.rejects(backup.restore(gzipSync(Buffer.from(JSON.stringify({...data,database:db.serialize().toString('base64')})))),/加练/);
  } finally { db.close(); }
  assert.equal(c.list().items.length,1);
  const session=c.start(); c.answer(session);
  const settled=JSON.parse(gunzipSync(fs.readFileSync(backup.getPath((await backup.create()).name))));
  const forged=new Database(Buffer.from(settled.database,'base64'));
  try {
    forged.prepare('UPDATE point_logs SET points=99 WHERE id=(SELECT point_log_id FROM word_practice_sessions WHERE test_id=?)').run(session.id);
    await assert.rejects(backup.restore(gzipSync(Buffer.from(JSON.stringify({...settled,database:forged.serialize().toString('base64')})))),/加练/);
  } finally { forged.close(); }
  assert.equal(c.tests.get(session.id,c.actor).practice.points,0);
});

test('starting freezes live source books (capped at 200) so marked single characters inherit still-live books into scoped plans', async t => {
  const c = await fixture(t);
  const bookA = c.books.create({ child_id: c.child.id, language: 'zh', name: '课本A' }, parent);
  const bookB = c.books.create({ child_id: c.child.id, language: 'zh', name: '课本B' }, parent);
  const bookC = c.books.create({ child_id: c.child.id, language: 'zh', name: '课本C' }, parent);
  c.books.add(bookA.id, { character_id: c.zh.id }, parent);
  const itemB = c.books.add(bookB.id, { character_id: c.zh.id }, parent);
  c.study.savePlan(c.child.id, 'write', { scope_mode: 'books', book_ids: [bookA.id], days_of_week: [0, 1, 2, 3, 4, 5, 6] }, 'zh');
  c.add('zh', c.zh, ['write']);
  const session = c.start('zh', 'write');
  const expectedBooks = [bookA.id, bookB.id].sort();
  assert.deepEqual(session.book_ids, expectedBooks);
  assert.deepEqual(session.items[0].source_books.map(book => book.id), expectedBooks);
  // Detach B and attach C after start; only A was both in snapshot and still live on source.
  c.books.removeItem(bookB.id, itemB.id, { expected_version: itemB.version }, parent);
  c.books.add(bookC.id, { character_id: c.zh.id }, parent);
  const derived = c.tests.learning.mark(session.id, session.items[0].id, { character_index: 1, reasons: ['needs_write'], request_id: c.id() }, c.actor);
  assert.equal(derived.char, '校');
  assert.deepEqual(derived.books.map(book => book.id), [bookA.id]);
  assert.deepEqual(derived.skills, [{ skill: 'write', scheduled: true }]);
  c.answer(session, session.items[0], { result: 'wrong' });
  const retry = c.tests.retryWrong(session.id, { request_id: c.id() }, c.actor);
  assert.deepEqual(retry.book_ids, expectedBooks);
  assert.deepEqual(retry.items[0].source_books.map(book => book.id), expectedBooks);

  const backup = c.app.backupService;
  const archive = fs.readFileSync(backup.getPath((await backup.create('books-snapshot')).name));
  await backup.restore(archive);
  assert.deepEqual(c.tests.get(session.id, c.actor).book_ids, expectedBooks);
  assert.deepEqual(c.tests.get(retry.id, c.actor).items[0].source_books.map(book => book.id), expectedBooks);
  validateWordPractice(c.db); validateWordTests(c.db);

  // Exceeding the 200-book per-session cap rejects cleanly with 400 and leaves no partial session.
  const other = c.chars.createCharacter({ child_id: c.child.id, char: '天地', pinyin: 'tiān dì' });
  for (let i = 0; i < 205; i++) {
    const book = c.books.create({ child_id: c.child.id, language: 'zh', name: `册${i}` }, parent);
    c.books.add(book.id, { character_id: other.id }, parent);
  }
  c.add('zh', other, ['recognize']);
  assert.throws(() => c.start('zh', 'recognize'), error => error.status === 400 && error.message.includes('200'));
  const pendingRecognize = c.list('zh').items.filter(item => item.skill === 'recognize');
  assert.equal(pendingRecognize.length, 1);
  assert.equal(pendingRecognize[0].status, 'pending');
  assert.equal(pendingRecognize[0].character_id, other.id);
  assert.equal(c.list('zh').sessions.filter(item => item.skill === 'recognize').length, 0);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM word_tests WHERE skill = 'recognize'").get().n, 0);
  validateWordPractice(c.db); validateWordTests(c.db);
});

test('renamed entries keep frozen snapshot text on started/completed queue items and track current text for pending or added skills', async t => {
  const c = await fixture(t);
  c.add('en', c.en, ['recognize', 'write']);
  const session = c.start('en', 'write');
  c.words.updateWord(c.en.id, { word: 'June', expected_version: c.words.getWord(c.en.id).version }, parent);
  c.answer(session, session.items[0], { typed_answer: 'May' });
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_study_states WHERE english_word_id = ?').get(c.en.id).n, 0);
  const items = c.list('en').items;
  const completedItem = items.find(item => item.skill === 'write');
  const pendingItem = items.find(item => item.skill === 'recognize');
  assert.equal(completedItem.text, 'May');
  assert.equal(completedItem.current_text, 'June');
  assert.equal(completedItem.result, 'correct');
  assert.equal(pendingItem.text, 'June');
  assert.equal(pendingItem.current_text, 'June');
  assert.throws(() => c.add('en', c.en, ['recognize'], { expected_text: 'May' }), error => error.status === 409);
  c.add('en', c.en, ['recognize'], { expected_text: 'June' });
  validateWordPractice(c.db); validateWordTests(c.db);
});

test('single practice is read-only until confirmation, retries safely, keeps each result and restores receipts', async t => {
  const c = await fixture(t);
  c.add('zh', c.zh, ['write', 'recognize']);
  const row = c.list().items.find(i => i.skill === 'write');
  const path = '/items/' + row.id;
  const preview = async () => (await c.call('GET', path + '/question')).json();
  const send = (data, actor, headers) => c.call('POST', path + '/answer', data, actor, headers);
  const first = await preview();
  assert.equal(first.item.text, '学校');
  assert.equal(c.list().sessions.length, 0);
  const body = { request_id:c.id(), expected_revision:first.revision, mode:'self', audio_accent:'uk', result:'wrong' };
  const other = { role:'child', child_id:c.other.id };
  assert.equal((await c.call('GET', path + '/question', undefined, other)).statusCode, 403);
  assert.equal((await send(body, other)).statusCode, 403);
  assert.equal((await send(body, c.actor, {'x-taskie-data-generation':'stale'})).statusCode, 409);
  assert.equal((await send({...body,result:'invalid'})).statusCode, 400);
  assert.equal(c.list().sessions.length, 0);
  const response = await send(body);
  assert.equal(response.statusCode, 200, response.body);
  assert.equal((await send(body)).json().id, response.json().id);
  assert.equal((await send({...body,result:'correct'})).statusCode, 409);
  assert.equal((await send({...body,request_id:c.id()})).statusCode, 409);
  assert.equal(c.list().items.find(i => i.skill === 'recognize').status, 'pending');
  const repeat = await preview();
  assert.equal(repeat.status, 'completed');
  assert.equal(repeat.item.result, undefined);
  const second = { ...body, request_id:c.id(), expected_revision:repeat.revision, result:'correct' };
  assert.equal((await send(second)).json().item.result, 'correct');
  assert.equal(c.list().sessions.length, 2);
  assert.equal(c.list().summary.attempts, 2);
  assert.equal(c.list().summary.improved, 1);
  assert.equal(c.list().items.find(i => i.id === row.id).result, 'wrong');
  const backup = c.app.backupService;
  await backup.restore(fs.readFileSync(backup.getPath((await backup.create()).name)));
  assert.equal(c.practice.answerSingle(c.child.id,row.id,body,c.actor).id, response.json().id);
  assert.equal(c.list().summary.attempts, 2);
  c.db.prepare("UPDATE form_submission_receipts SET record_id='missing' WHERE kind='word-practice-single'").run();
  assert.throws(() => validateWordPractice(c.db), /加练/);
});

test('single practice does not spend group rewards, even while another group is being answered', async t => {
  const c = await fixture(t);
  const entries = [c.zh, ...['云','雨','花'].map(char => c.chars.createCharacter({child_id:c.child.id,char,categories:['write']}))];
  c.study.savePlan(c.child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:1,extra_points:3,extra_reward_limit:1},'zh');
  const day=c.study.today(c.child.id).days.find(day=>day.skill==='write');
  const base=day.batches[0].items[0];
  c.study.grade(base.id,{result:'good',request_id:c.id()},'child');
  const [one,two,three]=entries.filter(entry=>entry.id!==base.character_id);
  c.add('zh',one); c.add('zh',two);
  const preview = row => c.practice.singlePreview(c.child.id,row.id,c.actor);
  const answer = (row,q=preview(row)) => c.practice.answerSingle(c.child.id,row.id,{
    request_id:c.id(),expected_revision:q.revision,mode:q.mode,audio_accent:q.audio_accent,result:'correct'
  },c.actor);
  const [a,b] = c.list().items, stale = preview(a);
  const group = c.start();
  assert.throws(() => answer(a,stale), err=>err.status===409);
  c.add('zh',three);
  const single = answer(c.list().items.find(i=>i.character_id===three.id));
  assert.equal(single.test.practice.points,0);
  assert.equal(c.study.extraRewardCount(day.id),0);
  assert.equal(answer(b).test.id,group.id);
  assert.equal(c.tests.get(group.id,c.actor).items[0].result,null);
  assert.equal(answer(b).test.practice.points,0);
  assert.equal(answer(a).test.practice.points,3);
  assert.equal(c.study.extraRewardCount(day.id),1);
  validateWordTests(c.db); validateWordPractice(c.db);
});

test('single spelling uses server grading and snapshots, rejects date drift, stale entries and group mode overrides', async t => {
  const c=await fixture(t);
  c.add('en',c.en);
  const row=c.list('en').items[0];
  const preview=()=>c.practice.singlePreview(c.child.id,row.id,c.actor);
  const answer=(question,more={})=>c.practice.answerSingle(c.child.id,row.id,{
    request_id:c.id(),expected_revision:question.revision,mode:'self',audio_accent:'uk',typed_answer:'may',...more
  },c.actor);
  const old=preview();
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04')).getTime());
  assert.throws(()=>answer(old),err=>err.status===409);
  const stale=preview();
  c.db.prepare("UPDATE english_words SET definition_zh='五月份' WHERE id=?").run(c.en.id);
  assert.throws(()=>answer(stale),err=>err.status===409);
  c.start('en','write',{mode:'parent_dictation',audio_accent:'us'});
  const group=preview();
  assert.throws(()=>answer(group),err=>err.status===400);
  assert.equal(answer(group,{mode:'parent_dictation',audio_accent:'us',grade:'fluent'}).item.grade,'fluent');
  c.db.prepare("UPDATE english_words SET definition_zh='新释义' WHERE id=?").run(c.en.id);
  const retry=preview();
  assert.equal(retry.item.meaning_zh,'五月份');
  assert.equal(answer(retry,{result:'correct'}).item.result,'wrong');
  assert.equal(c.list('en').summary.attempts,2);
  validateWordTests(c.db); validateWordPractice(c.db);
});
