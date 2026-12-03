const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const { validateWordPractice } = require('../src/db/word-practice-constraints');
const parent = { role:'parent' };
async function fixture(t, language = 'zh', scope = 'books') {
  t.mock.timers.enable({ apis:['Date'], now:new Date(familyInstant('2026-12-03')) });
  const c = createTestApp({ dictDir:null }); await c.app.ready();
  t.after(async () => { await c.app.close();cleanupTestApp(c);c.db.close(); });
  const { childrenService, charactersService:chars, englishWordsService:words, wordBooksService:books, wordStudyService:study, wordPracticeService:practice } = c.app.services;
  const child = childrenService.createChild({ name:'日常收集' }), other = childrenService.createChild({ name:'其他孩子' });
  const actor = { role:'child', child_id:child.id };
  const entries = language === 'zh' ? ['学校','天地'].map((char,i) => chars.createCharacter({ child_id:child.id,char,pinyin:['xué xiào','tiān dì'][i] }))
    : ['May','June'].map(word => words.createWord({ child_id:child.id,word,definition_zh:'月份',strict_case:true }));
  entries.forEach((entry,index)=>c.db.prepare(`UPDATE ${language === 'zh' ? 'characters' : 'english_words'} SET created_at=? WHERE id=?`)
    .run(new Date(Date.now()-2000+index).toISOString(),entry.id));
  const book = books.create({ child_id:child.id, language, name:'来源词本' },parent);
  for (const entry of entries) books.add(book.id,{ [language === 'zh' ? 'character_id' : 'english_word_id']:entry.id },parent);
  study.savePlan(child.id,'write',{ days_of_week:[0,1,2,3,4,5,6],new_target:2,review_target:1,scope_mode:scope,...(scope === 'books' ? {book_ids:[book.id]} : {}) },language);
  const day = study.today(child.id,language).days.find(day => day.skill === 'write'), batch = day.batches[0];
  let serial = 0;
  const id = () => `study-collect-${++serial}`;
  const grade = (index = 0,result = 'hinted') => study.grade(batch.items[index].id,{ result,request_id:id() },'child');
  const choose = (index = 0, more = {}) => ({ item_id:batch.items[index].id,...(language === 'zh' ? { character_index:null,reasons:['needs_write'] } : {skills:['write']}),...more });
  const collect = (selections = [choose()],more = {},who = actor) => practice.collectStudy(batch.id,{ selections,request_id:id(),...more },who);
  const call = (body,who = actor,headers = {}) => c.app.inject({method:'POST',url:`/api/word-study/batches/${batch.id}/practice`,payload:body,
    headers:{authorization:'Bearer '+c.app.jwt.sign({...who,epoch:c.app.sessionEpoch()}),...headers}});
  const unchanged = () => ['word_study_states','word_study_days','word_study_batches','word_study_items','word_study_attempts','daily_tasks','point_logs']
    .map(table => c.db.prepare(`SELECT * FROM ${table}`).all());
  return { ...c,chars,words,books,study,practice,child,other,actor,entries,book,day,batch,id,grade,choose,collect,call,unchanged };
}
test('single recorded item can be collected before group completion without altering any results, tasks, memory or awards', async t => {
  const c = await fixture(t);c.grade();
  const before = c.unchanged();
  const saved = c.collect([c.choose(0,{character_index:1,reasons:['fix_pinyin','fix_strokes']})]);
  assert.equal(saved.results.length,2);assert.ok(saved.results.every(row => row.added && row.status === 'pending'));
  assert.deepEqual(c.unchanged(),before);
  const derived = c.db.prepare("SELECT id FROM characters WHERE child_id=? AND char='校'").get(c.child.id);
  assert.deepEqual(c.chars.getCharacter(derived.id).books.map(book => book.id),[c.book.id]);
  assert.equal(c.chars.getCharacter(derived.id).pinyin,'xiào');
  assert.deepEqual(c.chars.getCharacter(c.entries[0].id).categories,[]);
  const body = { selections:[c.choose(0,{character_index:1,reasons:['fix_pinyin','fix_strokes']})],request_id:c.id() };
  const merged = c.practice.collectStudy(c.batch.id,body,c.actor);assert.ok(merged.results.every(row => !row.added));
  for (const row of merged.results)c.practice.remove(c.child.id,row.id,c.actor);
  assert.equal(c.practice.collectStudy(c.batch.id,body,c.actor).replayed,true);
  assert.equal(c.practice.overview(c.child.id,'zh',c.actor).items.length,0);
});
test('whole group batches collect good/hinted/again results with English skill merging and frozen reward isolation', async t => {
  const c = await fixture(t,'en');c.grade(0,'again');c.grade(1,'good');
  const before = c.unchanged();
  const response = await c.call({ request_id:c.id(), selections:[c.choose(0,{skills:['recognize','write']}),c.choose(1)] },parent);
  assert.equal(response.statusCode,200);assert.equal(response.json().results.length,3);
  assert.deepEqual(c.unchanged(),before);
  c.practice.start(c.child.id,'en',{ skill:'write',request_id:c.id() },c.actor);
  assert.equal(c.collect().results[0].status,'in_progress');
  validateWordPractice(c.db);
  const backup = c.app.backupService,archive=fs.readFileSync(backup.getPath((await backup.create('daily-collection')).name));
  await backup.restore(archive);validateWordPractice(c.db);
  assert.deepEqual(c.unchanged(),before);
  const receipt=c.db.prepare("SELECT id FROM form_submission_receipts WHERE kind='word-study-practice' LIMIT 1").get();
  c.db.prepare('UPDATE form_submission_receipts SET child_id=? WHERE id=?').run(c.other.id,receipt.id);
  assert.throws(()=>validateWordPractice(c.db),/今日加练/);
});
test('unfinished or foreign batch items fail atomically and source snapshot changes cannot be collected', async t => {
  const c=await fixture(t);c.grade(0);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose(0,{character_index:1}),c.choose(1)]})).statusCode,409);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM characters WHERE char='校'").get().n,0);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose()]},{role:'child',child_id:c.other.id})).statusCode,403);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose()]},c.actor,{'X-Taskie-Data-Generation':'obsolete'})).statusCode,409);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose(),{item_id:'other-batch-item',reasons:['needs_write']}]})).statusCode,404);
  c.db.prepare("UPDATE characters SET char='校园' WHERE id=?").run(c.entries[0].id);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose()]})).statusCode,409);
  c.db.prepare('DELETE FROM characters WHERE id=?').run(c.entries[0].id);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose()]})).statusCode,409);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
});
test('old completed lists collect into actual business date without reopening the old list or guessing book membership', async t => {
  const c=await fixture(t,'zh','all');c.grade();const before=c.unchanged();
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04')).getTime());
  c.collect([c.choose(0,{character_index:1})]);
  const row=c.practice.overview(c.child.id,'zh',c.actor).items[0];assert.equal(row.queued_date,'2026-12-04');
  assert.deepEqual(c.chars.getCharacter(row.character_id).books,[]);
  assert.deepEqual(c.unchanged(),before);
});
test('only a still-live recorded source book can be inherited, never books attached after scheduling', async t => {
  const c=await fixture(t);c.grade();
  const later=c.books.create({child_id:c.child.id,language:'zh',name:'后加词本'},parent);
  c.books.add(later.id,{character_id:c.entries[0].id},parent);
  const member=c.books.items(c.book.id,{},parent).items.find(item=>item.character_id===c.entries[0].id);
  c.books.removeItem(c.book.id,member.id,{expected_version:member.version},parent);
  c.collect([c.choose(0,{character_index:1})]);
  const entry=c.db.prepare("SELECT id FROM characters WHERE child_id=? AND char='校'").get(c.child.id);
  assert.deepEqual(c.chars.getCharacter(entry.id).books,[]);
});
test('legacy invalid pinyin cannot derive an invented single-character reading, and malformed selections roll back', async t => {
  const c=await fixture(t);c.grade();
  c.db.prepare('UPDATE word_study_items SET pinyin=NULL WHERE id=?').run(c.batch.items[0].id);
  assert.equal((await c.call({request_id:c.id(),selections:[c.choose(0,{character_index:1})]})).statusCode,400);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM characters WHERE char='校'").get().n,0);
  for(const selections of [[],Array(201).fill(c.choose()),[null],[c.choose(0,{reasons:[]})]])assert.equal((await c.call({request_id:c.id(),selections})).statusCode,400);
  const result=c.collect([c.choose()]);assert.equal(result.results.length,1,'whole-word collection needs no historical pinyin derivation');
});
