const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {gunzipSync,gzipSync}=require('node:zlib');
const Database=require('better-sqlite3');
const {createTestApp,cleanupTestApp,familyInstant}=require('./helper');
const {validateWordPractice}=require('../src/db/word-practice-constraints');
const {validateWordTests}=require('../src/db/word-tests-constraints');
const parent={role:'parent'};
async function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:new Date(familyInstant('2026-12-03','23:50:00'))});
  const c=createTestApp({dictDir:null});await c.app.ready();
  t.after(async()=>{await c.app.close();cleanupTestApp(c);c.db.close();});
  const {childrenService,charactersService:chars,englishWordsService:words,wordPracticeService:practice,wordTestsService:tests,wordStudyService:study}=c.app.services;
  const child=childrenService.createChild({name:'结束加练'}),other=childrenService.createChild({name:'其他孩子'}),actor={role:'child',child_id:child.id};
  let n=0;const id=()=>`practice-ending-${++n}`;
  const entries=['云','山','雨'].map((char,i)=>chars.createCharacter({child_id:child.id,char,pinyin:['yún','shān','yǔ'][i],categories:['write']}));
  const add=(entry=entries[0],lang='zh')=>practice.add(child.id,lang,entry.id,{skills:['write'],request_id:id()},actor);
  const start=(lang='zh')=>practice.start(child.id,lang,{skill:'write',request_id:id()},actor);
  const answer=(session,index=0,result='correct',request_id=id())=>tests.answer(session.id,session.items[index].id,{result,request_id},actor);
  const body=(session,action='return')=>{const p=practice.endPreview(session.id,actor);return {request_id:id(),remaining_action:action,expected_answered_count:p.answered_count,expected_revision:p.revision};};
  const end=(session,action='return')=>practice.end(session.id,body(session,action),actor);
  const call=(method,session,payload,who=actor,headers={})=>c.app.inject({method,url:`/api/word-tests/${session.id}/practice-end${method==='GET'?'-preview':''}`,payload,
    headers:{authorization:'Bearer '+c.app.jwt.sign({...who,epoch:c.app.sessionEpoch()}),...headers}});
  const valid=()=>{validateWordPractice(c.db);validateWordTests(c.db);};
  return {...c,child,other,actor,chars,words,practice,tests,study,entries,id,add,start,answer,body,end,call,valid};
}
test('partial ending preserves immutable answers, memory and actual dates, returns only unanswered items and safely replays lost replies',async t=>{
  const c=await fixture(t);c.entries.forEach(entry=>c.add(entry));const session=c.start();
  const request_id=c.id();c.answer(session,0,'wrong',request_id);
  const before=c.db.prepare('SELECT * FROM word_study_states').all(),logs=c.db.prepare('SELECT * FROM point_logs').all();
  const original=c.practice.overview(c.child.id,'zh',c.actor).items;
  const data=c.body(session);t.mock.timers.setTime(new Date(familyInstant('2026-12-04','00:10:00')).getTime());
  const result=c.practice.end(session.id,data,c.actor);
  assert.equal(result.status,'ended');assert.equal(result.completed_at,null);assert.equal(result.ending.ended_date,'2026-12-04');
  assert.equal(result.answered_count,1);assert.equal(result.practice.points,0);assert.equal(result.ending.outcomes.length,2);
  assert.deepEqual(c.db.prepare('SELECT * FROM word_study_states').all(),before);assert.deepEqual(c.db.prepare('SELECT * FROM point_logs').all(),logs);
  let queue=c.practice.overview(c.child.id,'zh',c.actor);assert.equal(queue.items.length,2);assert.ok(queue.items.every(row=>row.status==='pending'&&row.queued_date==='2026-12-03'));
  assert.ok(queue.items.every(row=>!original.some(old=>old.id===row.id)),'returned items get new UUIDs; old remove retries cannot affect them');
  assert.equal(c.practice.active(c.child.id,'zh','write'),undefined);assert.equal(c.practice.attention(c.child.id,parent).languages[0].ongoing_groups,0);
  assert.equal(c.practice.end(session.id,data,c.actor).status,'ended');
  assert.equal(c.answer(session,0,'wrong',request_id).test.status,'ended','an original confirmed answer remains safely replayable');
  assert.throws(()=>c.answer(session,1),err=>err.status===409);
  assert.throws(()=>c.tests.retryWrong(session.id,{request_id:c.id()},c.actor),err=>err.status===409);
  const next=c.start();assert.equal(next.total_count,2);assert.equal(c.tests.get(session.id,c.actor).items[0].result,'wrong');c.valid();
});
test('discard and invalid sources finish cleanly; preview rejects changed sources and answer races atomically',async t=>{
  const c=await fixture(t);c.entries.forEach(entry=>c.add(entry));let session=c.start();
  const stale=c.body(session);c.answer(session);
  assert.throws(()=>c.practice.end(session.id,stale,c.actor),err=>err.status===409);assert.equal(c.tests.get(session.id,c.actor).status,'in_progress');
  c.chars.deleteCharacter(session.items[1].source_id,parent);
  const preview=c.practice.endPreview(session.id,c.actor);assert.equal(preview.items.find(row=>row.id===session.items[1].id).can_return,false);
  const result=c.end(session);assert.equal(result.ending.outcomes[0].status,'skipped');assert.equal(result.ending.outcomes[1].status,'returned');c.valid();
  session=c.start();c.end(session,'discard');assert.equal(c.practice.attention(c.child.id,parent).languages[0].pending,0);c.valid();
  const en=c.words.createWord({child_id:c.child.id,word:'May',definition_zh:'五月'});c.add(en,'en');session=c.start('en');const data=c.body(session);
  c.words.updateWord(en.id,{word:'June',expected_version:c.words.getWord(en.id).version},parent);
  assert.throws(()=>c.practice.end(session.id,data,c.actor),err=>err.status===409);
  assert.equal(c.end(session).ending.outcomes[0].status,'skipped');c.valid();
});
test('endpoint scopes owner and generation, rejects independent/completed sessions and altered receipt retries',async t=>{
  const c=await fixture(t);c.add();const session=c.start(),data=c.body(session);
  assert.equal((await c.call('GET',session,undefined,{role:'child',child_id:c.other.id})).statusCode,403);
  assert.equal((await c.call('POST',session,data,{role:'child',child_id:c.other.id})).statusCode,403);
  assert.equal((await c.call('POST',session,data,c.actor,{'X-Taskie-Data-Generation':'stale'})).statusCode,409);
  assert.equal((await c.call('POST',session,{...data,remaining_action:'bad'})).statusCode,400);
  assert.equal((await c.call('POST',session,data,parent)).statusCode,200);
  assert.equal((await c.call('POST',session,{...data,remaining_action:'discard'},parent)).statusCode,409);
  assert.equal((await c.call('POST',session,c.body(session),parent)).statusCode,409);
  const fake={...session,id:'missing-test'};assert.equal((await c.call('GET',fake)).statusCode,404);c.valid();
});
test('ending a retake returns snapshots without restoring eligibility for rewards, including repeated endings',async t=>{
  const c=await fixture(t);c.entries.forEach(entry=>c.add(entry));const session=c.start();
  session.items.forEach((_,i)=>c.answer(session,i,'wrong'));
  const retake=c.tests.retryWrong(session.id,{request_id:c.id()},c.actor);c.answer(retake,0,'wrong');
  const ended=c.end(retake);assert.equal(ended.ending.outcomes.length,2);c.valid();
  let next=c.start();c.end(next);next=c.start();
  const inherited=c.db.prepare(`SELECT t.parent_test_id FROM word_practice_returns r JOIN word_practice_queue q ON q.id=r.queue_id JOIN word_tests t ON t.id=r.source_test_id WHERE q.test_id=?`).all(next.id);
  assert.equal(inherited.length,2);assert.ok(inherited.every(row=>row.parent_test_id===session.id));
  // On a new day with a completed base and available rewards, returned retakes still cannot become eligible.
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04','10:00:00')).getTime());
  c.study.savePlan(c.child.id,'write',{days_of_week:[0,1,2,3,4,5,6],new_target:0,review_target:1,extra_points:3,extra_reward_limit:5},'zh');
  const day=c.study.today(c.child.id).days.find(row=>row.skill==='write');
  for(const item of day.batches[0].items)c.study.grade(item.id,{result:'good',request_id:c.id()},'child');
  assert.equal(c.study.describeDay(day.id).base_done,true);
  next.items.forEach((_,i)=>c.answer(next,i));assert.equal(c.tests.get(next.id,c.actor).practice.points,0);c.valid();
});
test('current endings survive backup restore; genuine v50 upgrades; missing tables and forged ending receipts reject before touching live data',async t=>{
  const c=await fixture(t);c.entries.forEach(entry=>c.add(entry));const session=c.start();c.answer(session);const data=c.body(session);c.practice.end(session.id,data,c.actor);
  const backup=c.app.backupService,archive=fs.readFileSync(backup.getPath((await backup.create('ending')).name));
  c.start();await backup.restore(archive);assert.equal(c.tests.get(session.id,c.actor).status,'ended');assert.equal(c.practice.overview(c.child.id,'zh',c.actor).items.length,2);c.valid();
  const original=JSON.parse(gunzipSync(archive));
  const mutate=fn=>{const db=new Database(Buffer.from(original.database,'base64'));try{fn(db);return gzipSync(Buffer.from(JSON.stringify({...original,database:db.serialize().toString('base64')})));}finally{db.close();}};
  await assert.rejects(backup.restore(mutate(db=>db.exec('DROP TABLE word_practice_returns'))),/加练/);
  await assert.rejects(backup.restore(mutate(db=>db.prepare("UPDATE word_practice_endings SET remaining_action='discard'").run())),/加练/);
  assert.equal(c.tests.get(session.id,c.actor).status,'ended');
  const old=mutate(db=>{db.exec("DELETE FROM word_practice_returns; DELETE FROM word_practice_endings; DELETE FROM form_submission_receipts WHERE kind='word-practice-end'; DROP TABLE word_practice_returns; DROP TABLE word_practice_endings");db.pragma('user_version=50');});
  await backup.restore(old);assert.equal(c.db.pragma('user_version',{simple:true}),require('../src/db').SCHEMA_VERSION);assert.equal(c.tests.get(session.id,c.actor).status,'in_progress');c.valid();
});
test('endPreview compares normalized Chinese readings and same-day dedup respects actual answer date on ended carry-over items',async t=>{
  const c=await fixture(t);
  const autoPinyin=c.chars.createCharacter({child_id:c.child.id,char:'风',pinyin:null});
  const numericPinyin=c.chars.createCharacter({child_id:c.child.id,char:'花',pinyin:'hua1'});
  const changedPinyin=c.chars.createCharacter({child_id:c.child.id,char:'行',pinyin:'xíng'});
  for(const entry of [autoPinyin,numericPinyin,changedPinyin])c.add(entry);
  const session=c.start();
  c.db.prepare("UPDATE characters SET pinyin='háng' WHERE id=?").run(changedPinyin.id);
  const preview=c.practice.endPreview(session.id,c.actor);
  assert.equal(preview.items.find(row=>row.text==='风').can_return,true);
  assert.equal(preview.items.find(row=>row.text==='花').can_return,true);
  assert.equal(preview.items.find(row=>row.text==='行').can_return,false);
  assert.match(preview.items.find(row=>row.text==='行').reason,/读音已变化/);
  const ended=c.end(session);
  assert.deepEqual(ended.ending.outcomes.map(row=>row.status),['returned','returned','skipped']);

  // Carry-over item queued Day 1, answered Day 2, ended Day 2: must deduplicate on Day 2 (not re-queue).
  const day1Carry=c.entries[0], day1Unanswered=c.entries[1];
  c.add(day1Carry);c.add(day1Unanswered);
  t.mock.timers.setTime(new Date(familyInstant('2026-12-04','09:00:00')).getTime());
  const next=c.start();
  const carryIndex=next.items.findIndex(item=>item.source_id===day1Carry.id);
  c.answer(next,carryIndex,'correct');
  c.end(next,'discard');
  const retrySameDay=c.practice.collect(c.child.id,'zh',day1Carry.id,['write']);
  assert.equal(retrySameDay[0].added,false);assert.equal(retrySameDay[0].status,'completed');

  // On Day 3, that ended item becomes collectible again.
  t.mock.timers.setTime(new Date(familyInstant('2026-12-05','09:00:00')).getTime());
  const nextDay=c.practice.collect(c.child.id,'zh',day1Carry.id,['write']);
  assert.equal(nextDay[0].added,true);assert.equal(nextDay[0].status,'pending');
  c.valid();
});
