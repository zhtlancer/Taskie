const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createTestApp,cleanupTestApp,familyInstant}=require('./helper');
const parent={role:'parent'};
async function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:new Date(familyInstant('2026-12-03','09:00:00'))});
  const c=createTestApp({dictDir:null});await c.app.ready();
  t.after(async()=>{await c.app.close();cleanupTestApp(c);c.db.close();});
  const {childrenService,charactersService:chars,englishWordsService:words,wordBooksService:books,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
  const child=childrenService.createChild({name:'开始前检查'}),other=childrenService.createChild({name:'别的孩子'}),actor={role:'child',child_id:child.id};
  let n=0;const id=()=>`preflight-test-${++n}`;
  const word=(word,definition_zh)=>words.createWord({child_id:child.id,word,definition_zh});
  const add=(entry,language='en',skill='write')=>practice.add(child.id,language,entry.id,{skills:[skill],request_id:id()},actor);
  const preview=(language='en',more={})=>practice.startPreview(child.id,language,{skill:'write',...more},actor);
  const body=(p,allow_partial=false)=>({request_id:id(),skill:p.skill,mode:p.mode,audio_accent:p.audio_accent,expected_revision:p.revision,allow_partial});
  const start=(p,partial=false)=>practice.start(child.id,p.language,body(p,partial),actor);
  const call=(method,language,query,who=actor)=>c.app.inject({method,url:`/api/children/${child.id}/word-practice/${language}/start-preview${query || ''}`,
    headers:{authorization:'Bearer '+c.app.jwt.sign({...who,epoch:c.app.sessionEpoch()})}});
  return {...c,child,other,actor,chars,words,books,practice,tests,id,word,add,preview,body,start,call};
}
test('read-only preview reports every invalid item and partial start requires explicit consent, leaving errors pending with no learning effects',async t=>{
  const c=await fixture(t),bad=c.word('unknown'),good=c.word('May','五月');c.add(bad);c.add(good);
  const before=c.db.serialize(),p=c.preview();assert.deepEqual(c.db.serialize(),before);
  assert.equal(p.invalid_count,1);assert.equal(p.ready_count,1);assert.match(p.items[0].reason,/释义/);assert.equal(p.items[1].text,'May');
  assert.throws(()=>c.start(p),err=>err.status===400);assert.deepEqual(c.db.serialize(),before,'declined partial start writes nothing, including receipts');
  const session=c.start(p,true);assert.equal(session.items.length,1);assert.equal(session.items[0].text,'May');
  assert.equal(c.practice.overview(c.child.id,'en',c.actor).items.find(row=>row.english_word_id===bad.id).status,'pending');
  for(const table of ['word_study_days','word_study_states','daily_tasks','point_logs'])assert.equal(c.db.prepare(`SELECT COUNT(*) n FROM ${table}`).get().n,0);
  const active=c.preview();assert.equal(active.active_id,session.id);assert.equal(c.start(active,true).id,session.id);
});
test('empty/all-invalid queues never create sessions; missing pinyin normalizes while malformed pinyin reports a reason',async t=>{
  const c=await fixture(t);let p=c.preview();assert.equal(p.pending_count,0);assert.throws(()=>c.start(p,true),err=>err.status===400);
  c.add(c.word('empty'));p=c.preview();assert.throws(()=>c.start(p,true),err=>err.status===400);
  const zh=c.chars.createCharacter({child_id:c.child.id,char:'云',pinyin:null});c.add(zh,'zh');
  assert.equal(c.preview('zh').ready_count,1);
  c.db.prepare("UPDATE characters SET pinyin='invalid pinyin' WHERE id=?").run(zh.id);
  p=c.preview('zh');assert.equal(p.invalid_count,1);assert.match(p.items[0].reason,/拼音/);
  assert.throws(()=>c.start(p,true),err=>err.status===400);assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_tests').get().n,0);
});
test('server rechecks queue, frozen definitions, readings, books, modes and family date before creating a session',async t=>{
  const c=await fixture(t),a=c.word('one','一'),b=c.word('two','二');c.add(a);let p=c.preview();
  c.add(b);assert.throws(()=>c.start(p),err=>err.status===409);
  p=c.preview();c.words.updateWord(a.id,{definition_zh:'一个',expected_version:c.words.getWord(a.id).version},parent);
  assert.throws(()=>c.start(p),err=>err.status===409);
  p=c.preview();const book=c.books.create({child_id:c.child.id,language:'en',name:'新增词本'},parent);c.books.add(book.id,{english_word_id:a.id},parent);
  assert.throws(()=>c.start(p),err=>err.status===409);
  p=c.preview();assert.throws(()=>c.practice.start(c.child.id,'en',{...c.body(p),mode:'parent_dictation'},c.actor),err=>err.status===409);
  p=c.preview();t.mock.timers.setTime(new Date(familyInstant('2026-12-04','00:01:00')).getTime());
  assert.throws(()=>c.start(p),err=>err.status===409);assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_tests').get().n,0);
  const updated=c.preview(),session=c.start(updated);assert.equal(session.items[0].meaning_zh,'一个');assert.equal(session.book_ids[0],book.id);
});
test('original successful request replays its existing snapshot even after completing it, removing anomalies and adding new pending items',async t=>{
  const c=await fixture(t),bad=c.word('bad'),good=c.word('nice','好');c.add(bad);c.add(good);const p=c.preview(),data=c.body(p,true);
  const session=c.practice.start(c.child.id,'en',data,c.actor);c.tests.answer(session.id,session.items[0].id,{request_id:c.id(),typed_answer:'nice'},c.actor);
  const pending=c.practice.overview(c.child.id,'en',c.actor).items.find(row=>row.status==='pending');c.practice.remove(c.child.id,pending.id,c.actor);
  c.add(c.word('fresh','新'));const replay=c.practice.start(c.child.id,'en',data,c.actor);
  assert.equal(replay.id,session.id);assert.equal(replay.status,'completed');assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_tests').get().n,1);
  assert.throws(()=>c.practice.start(c.child.id,'en',{...data,allow_partial:false},c.actor),err=>err.status===409);
});
test('preflight ownership and options are enforced; newly active groups reject a stale preview rather than silently replacing its planned contents',async t=>{
  const c=await fixture(t);c.add(c.word('May','五月'));const p=c.preview();
  assert.equal((await c.call('GET','en','?skill=write',{role:'child',child_id:c.other.id})).statusCode,403);
  assert.equal((await c.call('GET','en','?skill=write',parent)).statusCode,200);
  assert.equal((await c.call('GET','en','?skill=wrong')).statusCode,400);
  assert.equal((await c.call('GET','zh','?skill=write&mode=parent_dictation')).statusCode,400);
  assert.equal((await c.call('GET','xx','?skill=write')).statusCode,400);
  assert.throws(()=>c.practice.start(c.child.id,'en',{...c.body(p),allow_partial:'true'},c.actor),err=>err.status===400);
  c.practice.start(c.child.id,'en',{skill:'write',request_id:c.id()},c.actor);
  assert.throws(()=>c.start(p),err=>err.status===409);assert.equal(c.db.prepare('SELECT COUNT(*) n FROM word_tests').get().n,1);
});
test('valid entries beyond the 200-item group or 200-book union stay pending; an individually oversized entry is reported without blocking others',async t=>{
  const c=await fixture(t),a=c.word('a','一'),b=c.word('b','二'),oversized=c.word('oversized','太多词本');c.add(a);c.add(b);c.add(oversized);
  for(let i=0;i<201;i++){
    const book=c.books.create({child_id:c.child.id,language:'en',name:`词本${i}`},parent);
    c.books.add(book.id,{english_word_id:oversized.id},parent);
    c.books.add(book.id,{english_word_id:i<200?a.id:b.id},parent);
  }
  let p=c.preview();assert.equal(p.ready_count,1);assert.equal(p.later_count,1);assert.equal(p.invalid_count,1);assert.match(p.items[2].reason,/200/);
  const session=c.start(p,true);assert.equal(session.items[0].text,'a');assert.equal(session.book_ids.length,200);
  assert.equal(c.practice.overview(c.child.id,'en',c.actor).items.filter(row=>row.status==='pending').length,2);
  // A separate skill has >200 valid entries plus one invalid item at the front.
  c.add(c.word('undefined'),'en','recognize');
  for(let i=0;i<201;i++)c.add(c.word(`word${String.fromCharCode(97+Math.floor(i/26))}${String.fromCharCode(97+i%26)}`,'释义'),'en','recognize');
  p=c.preview('en',{skill:'recognize'});assert.equal(p.ready_count,200);assert.equal(p.invalid_count,1);assert.equal(p.later_count,1);
  assert.equal(c.start(p,true).total_count,200);
});
