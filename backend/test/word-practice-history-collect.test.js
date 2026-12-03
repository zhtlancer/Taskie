const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const { validateWordPractice } = require('../src/db/word-practice-constraints');
const parent = { role:'parent' };
async function fixture(t) {
  t.mock.timers.enable({ apis:['Date'], now:new Date(familyInstant('2026-12-03','10:00:00')) });
  const c = createTestApp({ dictDir:null }); await c.app.ready();
  t.after(async () => { await c.app.close(); cleanupTestApp(c); c.db.close(); });
  const { childrenService, charactersService:chars, englishWordsService:words, wordBooksService:books,
    wordStudyService:study, wordPracticeService:practice, wordTestsService:tests } = c.app.services;
  const child = childrenService.createChild({ name:'历史再收集' }), other = childrenService.createChild({ name:'另一孩子' });
  const actor = { role:'child', child_id:child.id }; let serial = 0;
  const id = () => `history-collect-${++serial}`;
  const set = (day,time='10:00:00') => t.mock.timers.setTime(new Date(familyInstant(day,time)).getTime());
  const zh = ['云','山','雨'].map(char => chars.createCharacter({ child_id:child.id,char }));
  const en = words.createWord({ child_id:child.id,word:'May',definition_zh:'五月',strict_case:true });
  const answer = (test,good=false) => tests.answer(test.id,test.items[0].id,
    { request_id:id(),...(test.language === 'en' && test.skill === 'write' ? { typed_answer:good ? 'May' : 'bad' } : { result:good ? 'correct' : 'wrong' }) },actor);
  const make = (entry,language='zh',skill='write',who=actor,childId=child.id) => {
    practice.add(childId,language,entry.id,{ skills:[skill],request_id:id() },who);
    const test = practice.start(childId,language,{ skill,request_id:id() },who);
    tests.answer(test.id,test.items[0].id,{ request_id:id(),...(language==='en' && skill==='write' ? { typed_answer:'bad' } : { result:'wrong' }) },who);
    return test;
  };
  const sessions = zh.map(entry=>make(entry)); sessions.push(make(en,'en'));
  const ids = sessions.map(test=>test.items[0].id);
  set('2026-12-10');
  const preview = (item_ids=ids) => practice.historyCollectPreview(child.id,{ item_ids },actor);
  const body = (p,more={}) => ({ item_ids:p.items.map(item=>item.item_id),expected_revision:p.revision,request_id:id(),...more });
  const collect = (p,more={}) => practice.collectHistory(child.id,body(p,more),actor);
  const call = (path,data,who=actor,headers={}) => c.app.inject({ method:'POST',url:`/api/children/${child.id}/word-practice-history/${path}`,payload:data,
    headers:{ authorization:'Bearer '+c.app.jwt.sign({ ...who,epoch:c.app.sessionEpoch() }),...headers } });
  const unchanged = () => ['characters','english_words','word_study_states','word_study_attempts','word_test_items','word_tests','point_logs','daily_tasks']
    .map(table=>c.db.prepare(`SELECT * FROM ${table}`).all());
  return { ...c,child,other,actor,chars,words,books,study,practice,tests,id,set,zh,en,sessions,ids,answer,make,preview,body,collect,call,unchanged };
}
test('read-only preview and mixed-language atomic collect preserve history/memory/rewards, use family date, and replay never recreates removed rows',async t=>{
  const c=await fixture(t),before=c.unchanged(),serialized=c.db.serialize(),p=c.preview();
  assert.deepEqual(c.db.serialize(),serialized);assert.equal(p.add_count,4);assert.equal(p.date,'2026-12-10');
  const body=c.body(p),result=c.practice.collectHistory(c.child.id,body,c.actor);
  assert.equal(result.results.length,4);assert.deepEqual(c.unchanged(),before);
  assert.ok(result.results.every(row=>c.db.prepare('SELECT queued_date FROM word_practice_queue WHERE id=?').get(row.id).queued_date==='2026-12-10'));
  for(const row of result.results)c.practice.remove(c.child.id,row.id,c.actor);
  assert.equal(c.practice.collectHistory(c.child.id,body,c.actor).replayed,true);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE test_id IS NULL').get().n,0);
  validateWordPractice(c.db);
});
test('deleted/renamed/readings-changed entries require explicit exclusion; existing pending, ongoing and today-confirmed skills are deduplicated',async t=>{
  const c=await fixture(t);
  c.chars.deleteCharacter(c.zh[0].id,parent);
  c.db.prepare("UPDATE characters SET pinyin='shàn' WHERE id=?").run(c.zh[1].id);
  c.words.updateWord(c.en.id,{ word:'June',expected_version:c.words.getWord(c.en.id).version },parent);
  const p=c.preview();assert.equal(p.invalid_count,3);assert.equal(p.add_count,1);
  assert.ok(p.items.some(row=>row.reason.includes('读音')));assert.ok(p.items.some(row=>row.reason.includes('改名')));
  assert.throws(()=>c.collect(p),err=>err.status===400);assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE test_id IS NULL').get().n,0);
  const added=c.collect(p,{skip_invalid:true});assert.equal(added.results.length,1);
  assert.equal(c.preview([c.ids[2]]).items[0].status,'pending');
  c.practice.add(c.child.id,'zh',c.zh[2].id,{skills:['write'],request_id:c.id()},c.actor);
  c.practice.add(c.child.id,'zh',c.zh[1].id,{skills:['write'],request_id:c.id()},c.actor);
  const session=c.practice.start(c.child.id,'zh',{skill:'write',request_id:c.id()},c.actor);
  assert.equal(c.preview([c.ids[2]]).items[0].status,'in_progress');
  for(const item of session.items)c.tests.answer(session.id,item.id,{result:'correct',request_id:c.id()},c.actor);
  assert.equal(c.preview([c.ids[2]]).items[0].status,'completed');
});
test('subsequent confirmed practice, independent test and daily results are contextual; past interval weak totals remain unchanged',async t=>{
  const c=await fixture(t);c.set('2026-12-05');
  const retry=c.tests.retryWrong(c.sessions[0].id,{request_id:c.id()},c.actor);c.answer(retry,true);
  const book=c.books.create({child_id:c.child.id,language:'zh',name:'后续独立自测'},parent);c.books.add(book.id,{character_id:c.zh[1].id},parent);
  const independent=c.tests.create({child_id:c.child.id,language:'zh',skill:'write',book_ids:[book.id],request_id:c.id()},c.actor);c.answer(independent,true);
  c.set('2026-12-06');c.study.savePlan(c.child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:10,review_target:10},'zh');
  const day=c.study.today(c.child.id,'zh').days.find(day=>day.skill==='write');
  const rain=day.batches.flatMap(batch=>batch.items).find(item=>item.text==='雨');assert.ok(rain);
  c.study.grade(rain.id,{result:'hinted',request_id:c.id()},'child');c.set('2026-12-10');
  const p=c.preview();
  assert.ok(p.items.find(row=>row.text==='雨').later.reading_unknown,'unknown historical readings are labeled, never invented');
  assert.deepEqual(p.items.filter(row=>row.language==='zh').map(row=>row.later.source).sort(),['practice','study','test']);
  assert.ok(p.items.some(row=>row.later?.result==='hinted'));
  const report=c.practice.history(c.child.id,{from:'2026-12-03',to:'2026-12-03'},c.actor);
  assert.equal(report.summary.needs_practice,4);assert.equal(report.summary.improved,0);
  assert.equal(report.weak.items.filter(row=>row.later).length,3);
});
test('save rechecks full preview and family date; failed capacity and stale state roll back every row and receipt',async t=>{
  const c=await fixture(t);let p=c.preview();
  c.words.updateWord(c.en.id,{definition_zh:'五月份',expected_version:c.words.getWord(c.en.id).version},parent);
  assert.throws(()=>c.collect(p),err=>err.status===409);
  p=c.preview();c.practice.add(c.child.id,'zh',c.zh[0].id,{skills:['write'],request_id:c.id()},c.actor);
  assert.throws(()=>c.collect(p),err=>err.status===409);
  p=c.preview();c.set('2026-12-11','00:01:00');assert.throws(()=>c.collect(p),err=>err.status===409);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM form_submission_receipts WHERE kind='word-practice-history-collect'").get().n,0);
  // A late collect() failure must undo earlier items in a mixed batch as well.
  p=c.preview();const original=c.practice.collect.bind(c.practice);let count=0;
  c.practice.collect=(...args)=>{if(++count===2)throw {status:400,message:'待练清单已满'};return original(...args);};
  const before=c.db.serialize();assert.throws(()=>c.collect(p),err=>err.status===400);assert.deepEqual(c.db.serialize(),before);
});
test('API validates ownership, confirmed practice origins, malformed input and restore generation before any write',async t=>{
  const c=await fixture(t),p=c.preview();
  assert.equal((await c.call('collect-preview',{item_ids:c.ids},parent)).statusCode,200);
  assert.equal((await c.call('collect-preview',{item_ids:c.ids},{role:'child',child_id:c.other.id})).statusCode,403);
  assert.equal((await c.call('collect',c.body(p),c.actor,{'X-Taskie-Data-Generation':'old'})).statusCode,409);
  for(const item_ids of [[],Array(201).fill(c.ids[0]),[null],['missing-record']])assert.ok([400,404].includes((await c.call('collect-preview',{item_ids})).statusCode));
  const foreign=c.chars.createCharacter({child_id:c.other.id,char:'花'}),test=c.make(foreign,'zh','write',parent,c.other.id);
  assert.equal((await c.call('collect-preview',{item_ids:[test.items[0].id]})).statusCode,403);
  const book=c.books.create({child_id:c.child.id,language:'zh',name:'普通自测'},parent);c.books.add(book.id,{character_id:c.zh[0].id},parent);
  const independent=c.tests.create({child_id:c.child.id,language:'zh',skill:'write',book_ids:[book.id],request_id:c.id()},c.actor);c.answer(independent);
  assert.equal((await c.call('collect-preview',{item_ids:[independent.items[0].id]})).statusCode,400);
  const pending=c.chars.createCharacter({child_id:c.child.id,char:'天'});c.practice.add(c.child.id,'zh',pending.id,{skills:['recognize'],request_id:c.id()},c.actor);
  const open=c.practice.start(c.child.id,'zh',{skill:'recognize',request_id:c.id()},c.actor);
  assert.equal((await c.call('collect-preview',{item_ids:[open.items[0].id]})).statusCode,400);
});
test('collection receipts survive backup restore; invalid receipt ownership is rejected',async t=>{
  const c=await fixture(t),p=c.preview(),body=c.body(p);c.practice.collectHistory(c.child.id,body,c.actor);
  const backup=c.app.backupService,archive=fs.readFileSync(backup.getPath((await backup.create('history-collection')).name));
  await backup.restore(archive);validateWordPractice(c.db);
  assert.equal(c.practice.collectHistory(c.child.id,body,c.actor).replayed,true);
  c.db.prepare('UPDATE form_submission_receipts SET record_id=? WHERE id=?').run(c.other.id,body.request_id);
  assert.throws(()=>validateWordPractice(c.db),/今日加练/);
});
test('today retakes are recognized even without a queue row and later days may collect again; invalid reading snapshots never hide valid ones',async t=>{
  const c=await fixture(t),retry=c.tests.retryWrong(c.sessions[0].id,{request_id:c.id()},c.actor);c.answer(retry,true);
  assert.equal(c.preview([c.ids[0]]).items[0].status,'completed');
  c.set('2026-12-11');assert.equal(c.preview([c.ids[0]]).items[0].status,'ready');
  c.db.prepare("UPDATE characters SET pinyin='shàn' WHERE id=?").run(c.zh[1].id);
  const current=c.make(c.zh[1]);c.set('2026-12-12');
  const preview=c.preview([c.ids[1],current.items[0].id]);
  assert.equal(preview.invalid_count,1);assert.equal(preview.add_count,1);
  assert.equal(c.collect(preview,{skip_invalid:true}).results.length,1);
});
