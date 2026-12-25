const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { createTestApp, cleanupTestApp, familyInstant } = require('./helper');
const { validateWordPractice } = require('../src/db/word-practice-constraints');
const parent = { role:'parent' };
async function fixture(t) {
  t.mock.timers.enable({ apis:['Date'], now:new Date(familyInstant('2026-12-25','23:00:00')) });
  const c=createTestApp({dictDir:null});await c.app.ready();
  t.after(async()=>{await c.app.close();cleanupTestApp(c);c.db.close();});
  const { childrenService,charactersService:chars,englishWordsService:words,wordPracticeService:practice,wordTestsService:tests }=c.app.services;
  const child=childrenService.createChild({name:'收录加练'}),other=childrenService.createChild({name:'另一个孩子'}),actor={role:'child',child_id:child.id};
  const zh=['云','春天'].map(char=>chars.createCharacter({child_id:child.id,char}));
  const en=words.createWord({child_id:child.id,word:'May',definition_zh:'五月',strict_case:true});
  let serial=0;const id=()=>`entry-collect-${++serial}`;
  const selection=(entry,skills=['recognize','write'])=>({language:entry.word?'en':'zh',entry_id:entry.id,expected_text:entry.char || entry.word,skills});
  const selections=[...zh,en].map(entry=>selection(entry));
  const preview=(rows=selections)=>practice.entryCollectPreview(child.id,{selections:rows},actor);
  const body=(p,rows=selections,more={})=>({selections:rows,expected_revision:p.revision,request_id:id(),...more});
  const collect=(p,rows=selections,more={})=>practice.collectEntries(child.id,body(p,rows,more),actor);
  const call=(path,data,who=actor,headers={})=>c.app.inject({method:'POST',url:`/api/children/${child.id}/word-practice/${path}`,payload:data,
    headers:{authorization:'Bearer '+c.app.jwt.sign({...who,epoch:c.app.sessionEpoch()}),...headers}});
  const unchanged=()=>['characters','english_words','word_tests','word_test_items','word_study_states','word_study_attempts','point_logs','daily_tasks']
    .map(table=>c.db.prepare(`SELECT * FROM ${table}`).all());
  return {...c,child,other,actor,chars,words,practice,tests,zh,en,id,selection,selections,preview,body,collect,call,unchanged};
}
test('read-only mixed preview and atomic collection preserve source data and use family date; exact receipt replay never recreates removed rows',async t=>{
  const c=await fixture(t),before=c.unchanged(),serialized=c.db.serialize(),p=c.preview();
  assert.deepEqual(c.db.serialize(),serialized);assert.equal(p.date,'2026-12-25');assert.equal(p.add_count,6);
  const body=c.body(p),result=c.practice.collectEntries(c.child.id,body,c.actor);
  assert.equal(result.results.length,6);assert.deepEqual(c.unchanged(),before);
  assert.ok(c.db.prepare('SELECT queued_date FROM word_practice_queue').all().every(row=>row.queued_date===p.date));
  c.practice.remove(c.child.id,result.results[0].id,c.actor);
  assert.equal(c.practice.collectEntries(c.child.id,body,c.actor).replayed,true);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,5);
  assert.throws(()=>c.practice.collectEntries(c.child.id,{...body,skip_invalid:true},c.actor),e=>e.code==='FORM_SUBMISSION_CONFLICT');
  validateWordPractice(c.db);
});
test('pending, active, confirmed and duplicate skills are reported and never added twice',async t=>{
  const c=await fixture(t);
  c.practice.add(c.child.id,'zh',c.zh[0].id,{skills:['write'],request_id:c.id()},c.actor);
  const active=c.practice.start(c.child.id,'zh',{skill:'write',request_id:c.id()},c.actor);
  c.practice.add(c.child.id,'zh',c.zh[1].id,{skills:['recognize'],request_id:c.id()},c.actor);
  let p=c.preview([...c.selections,c.selections[0]]);
  assert.ok(p.items.some(item=>item.status==='in_progress'));assert.ok(p.items.some(item=>item.status==='pending'));
  assert.equal(p.items.filter(item=>item.status==='duplicate').length,2);
  c.tests.answer(active.id,active.items[0].id,{result:'correct',request_id:c.id()},c.actor);
  p=c.preview();assert.ok(p.items.some(item=>item.status==='completed'));
  assert.equal(c.collect(p).results.length,4);
  p=c.preview();assert.equal(p.add_count,0);assert.equal(c.collect(p).results.length,0);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,6);
});
test('deleted, renamed and incomplete words require explicit skip consent and preserve separate English case identities',async t=>{
  const c=await fixture(t);
  c.chars.deleteCharacter(c.zh[0].id,parent);
  c.db.prepare("UPDATE characters SET char='秋天' WHERE id=?").run(c.zh[1].id);
  c.db.prepare("UPDATE english_words SET definition_zh='' WHERE id=?").run(c.en.id);
  const lower=c.words.createWord({child_id:c.child.id,word:'may',definition_zh:'可以',confirmed_case_variants:['May']});
  const rows=[...c.selections,c.selection(lower)],p=c.preview(rows);
  assert.equal(p.invalid_count,6);assert.equal(p.add_count,2);
  assert.throws(()=>c.collect(p,rows),e=>e.status===400);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
  const result=c.collect(p,rows,{skip_invalid:true});assert.equal(result.results.length,2);assert.ok(result.results.every(row=>row.text==='may'));
});
test('full revision and family day are rechecked; late failures roll back the whole mixed batch and its receipt',async t=>{
  const c=await fixture(t);let p=c.preview();
  c.db.prepare("UPDATE english_words SET definition_zh='五月份' WHERE id=?").run(c.en.id);
  assert.throws(()=>c.collect(p),e=>e.status===409);
  p=c.preview();c.practice.add(c.child.id,'zh',c.zh[0].id,{skills:['write'],request_id:c.id()},c.actor);
  assert.throws(()=>c.collect(p),e=>e.status===409);
  p=c.preview();t.mock.timers.setTime(new Date(familyInstant('2026-12-26','00:01:00')).getTime());
  assert.throws(()=>c.collect(p),e=>e.status===409);
  p=c.preview();const original=c.practice.collect.bind(c.practice);let calls=0;
  c.practice.collect=(...args)=>{if(++calls===2)throw {status:400,message:'待练清单已满'};return original(...args);};
  const before=c.db.serialize();assert.throws(()=>c.collect(p),e=>e.status===400);assert.deepEqual(c.db.serialize(),before);
});
test('capacity is checked per language with pending skills and duplicates excluded',async t=>{
  const c=await fixture(t);
  const insert=c.db.prepare('INSERT INTO word_practice_queue(id,child_id,language,english_word_id,skill,queued_date,created_at) VALUES (?,?,?,?,?,?,?)');
  for(let i=0;i<399;i++){
    const entry=c.words.createWord({child_id:c.child.id,word:`capacity${i}`,definition_zh:'容量'});
    insert.run(c.id(),c.child.id,'en',entry.id,'write','2026-12-25',new Date().toISOString());
  }
  let p=c.preview();assert.equal(p.capacity,false);assert.throws(()=>c.collect(p),e=>e.status===400);
  assert.equal(c.db.prepare("SELECT COUNT(*) n FROM word_practice_queue WHERE language='zh'").get().n,0);
  const rows=[...c.selections.slice(0,2),c.selection(c.en,['write'])];p=c.preview(rows);assert.equal(p.capacity,true);
  assert.equal(c.collect(p,rows).results.length,5);assert.equal(c.preview(rows).capacity,true);
});
test('API enforces child ownership, generation, valid selection limits and cross-child entry rejection',async t=>{
  const c=await fixture(t),p=c.preview();
  assert.equal((await c.call('collect-preview',{selections:c.selections},parent)).statusCode,200);
  assert.equal((await c.call('collect-preview',{selections:c.selections},{role:'child',child_id:c.other.id})).statusCode,403);
  const foreign=c.chars.createCharacter({child_id:c.other.id,char:'山'});
  assert.equal((await c.call('collect-preview',{selections:[c.selection(foreign)]})).statusCode,403);
  assert.equal((await c.call('collect-entries',c.body(p),c.actor,{'X-Taskie-Data-Generation':'old'})).statusCode,409);
  for(const selections of [null,[],Array(201).fill(c.selections[0]),[null],[{...c.selections[0],language:'xx'}],[{...c.selections[0],skills:[]}],[{...c.selections[0],skills:['bad']}],[{...c.selections[0],expected_text:9}]])
    assert.equal((await c.call('collect-preview',{selections})).statusCode,400);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_practice_queue').get().n,0);
});
test('entry collection receipts survive backup restore and reject corrupt ownership',async t=>{
  const c=await fixture(t),p=c.preview(),body=c.body(p);c.practice.collectEntries(c.child.id,body,c.actor);
  const backup=c.app.backupService,archive=fs.readFileSync(backup.getPath((await backup.create('entry-collection')).name));
  await backup.restore(archive);validateWordPractice(c.db);
  assert.equal(c.practice.collectEntries(c.child.id,body,c.actor).replayed,true);
  c.db.prepare('UPDATE form_submission_receipts SET record_id=? WHERE id=?').run(c.other.id,body.request_id);
  assert.throws(()=>validateWordPractice(c.db),/今日加练/);
});
test('today confirmed retakes without queue rows deduplicate until the next family day',async t=>{
  const c=await fixture(t),rows=[c.selection(c.zh[0],['write'])];
  c.practice.add(c.child.id,'zh',c.zh[0].id,{skills:['write'],request_id:c.id()},c.actor);
  const session=c.practice.start(c.child.id,'zh',{skill:'write',request_id:c.id()},c.actor);
  c.tests.answer(session.id,session.items[0].id,{result:'wrong',request_id:c.id()},c.actor);
  c.db.prepare("UPDATE word_practice_queue SET queued_date='2026-12-24' WHERE test_id=?").run(session.id);
  c.db.prepare("UPDATE word_practice_sessions SET earned_date='2026-12-24' WHERE test_id=?").run(session.id);
  const retake=c.tests.retryWrong(session.id,{request_id:c.id()},c.actor);
  c.tests.answer(retake.id,retake.items[0].id,{result:'correct',request_id:c.id()},c.actor);
  assert.equal(c.practice.collectionRow(c.child.id,'zh',c.zh[0].id,'write'),undefined);
  assert.equal(c.preview(rows).items[0].status,'completed');
  t.mock.timers.setTime(new Date(familyInstant('2026-12-26','00:01:00')).getTime());
  assert.equal(c.preview(rows).items[0].status,'ready');
});
