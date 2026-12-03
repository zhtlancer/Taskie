const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createTestApp,cleanupTestApp,familyInstant}=require('./helper');
const parent={role:'parent'};
async function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:new Date(familyInstant('2026-12-10','12:00:00'))});
  const c=createTestApp({dictDir:null});await c.app.ready();
  t.after(async()=>{await c.app.close();cleanupTestApp(c);c.db.close();});
  const {childrenService,charactersService:chars,englishWordsService:words,wordBooksService:books,wordPracticeService:practice,wordTestsService:tests}=c.app.services;
  const child=childrenService.createChild({name:'历史查询'}),other=childrenService.createChild({name:'其他孩子'}),actor={role:'child',child_id:child.id};
  let n=0;const id=()=>`practice-history-${++n}`;
  const set=(date,time='12:00:00')=>t.mock.timers.setTime(new Date(familyInstant(date,time)).getTime());
  const zh=[['云','yún'],['山','shān'],['雨','yǔ']].map(([char,pinyin])=>chars.createCharacter({child_id:child.id,char,pinyin}));
  const add=(entry,language='zh',skill='write')=>practice.add(child.id,language,entry.id,{skills:[skill],request_id:id()},actor);
  const start=(language='zh',skill='write',mode='self')=>practice.start(child.id,language,{skill,mode,request_id:id()},actor);
  const answer=(session,index=0,data={result:'correct'})=>tests.answer(session.id,session.items[index].id,{...data,request_id:id()},actor);
  const end=session=>{const p=practice.endPreview(session.id,actor);return practice.end(session.id,{request_id:id(),remaining_action:'discard',expected_answered_count:p.answered_count,expected_revision:p.revision},actor);};
  const report=(from='2026-12-01',to='2026-12-10',more={})=>practice.history(child.id,{from,to,...more},actor);
  const call=(query,who=actor)=>c.app.inject({method:'GET',url:`/api/children/${child.id}/word-practice-history?${new URLSearchParams(query)}`,
    headers:{authorization:'Bearer '+c.app.jwt.sign({...who,epoch:c.app.sessionEpoch()})}});
  return {...c,child,other,actor,id,set,zh,chars,words,books,practice,tests,add,start,answer,end,report,call};
}
test('cross-day activities use actual family answer dates; group status is current, unanswered entries never count wrong, and reads have no side effects',async t=>{
  const c=await fixture(t);c.set('2026-12-01');c.zh.forEach(entry=>c.add(entry));const session=c.start();
  c.set('2026-12-02','00:01:00');c.answer(session,0,{result:'wrong'});
  c.set('2026-12-03','23:59:00');c.answer(session,1);c.end(session);c.set('2026-12-10');
  const before=c.db.serialize(),r=c.report('2026-12-02','2026-12-02');assert.deepEqual(c.db.serialize(),before);
  assert.equal(r.summary.attempts,1);assert.equal(r.summary.practiced,1);assert.equal(r.weak.total,1);assert.equal(r.summary.ended,1);
  assert.equal(r.groups.items[0].range_attempts,1);assert.equal(r.groups.items[0].answered_count,2);assert.equal(r.groups.items[0].total_count,3);
  assert.equal(c.report('2026-12-01','2026-12-01').summary.attempts,0);assert.equal(c.report('2026-12-01','2026-12-01').summary.groups,1,'creation-only activity remains visible');
  assert.equal(c.report('2026-12-03','2026-12-03').summary.needs_practice,0);assert.equal(c.report('2026-12-04','2026-12-10').summary.groups,0,'inactive old groups are excluded');
  assert.equal(r.groups.items[0].id,session.id);
});
test('latest result is bounded by the requested range, includes retakes and unfinished answers, and separates languages/skills/frozen names',async t=>{
  const c=await fixture(t);c.set('2026-12-04');c.add(c.zh[0]);c.add(c.zh[1]);const session=c.start();c.answer(session,0,{result:'wrong'});c.answer(session,1);
  c.set('2026-12-05');const retry=c.tests.retryWrong(session.id,{request_id:c.id()},c.actor);c.answer(retry);
  c.add(c.zh[0],'zh','recognize');const recognize=c.start('zh','recognize');c.answer(recognize,0,{result:'wrong'});
  const en=c.words.createWord({child_id:c.child.id,word:'May',definition_zh:'五月'}),other=c.words.createWord({child_id:c.child.id,word:'June',definition_zh:'六月'});
  c.add(en,'en');c.add(other,'en');const dictation=c.start('en','write','parent_dictation');c.answer(dictation,0,{grade:'hesitant'});c.set('2026-12-10');
  let r=c.report('2026-12-04','2026-12-04');assert.equal(r.summary.attempts,2);assert.equal(r.summary.needs_practice,1);
  r=c.report('2026-12-04','2026-12-05');assert.equal(r.summary.practiced,4);assert.equal(r.summary.attempts,5);assert.equal(r.summary.improved,1);assert.equal(r.summary.needs_practice,2);
  assert.equal(r.summary.in_progress,1);assert.equal(r.weak.items.find(row=>row.language==='en').latest_result,'hinted');
  assert.equal(c.report('2026-12-04','2026-12-05',{language:'zh',skill:'write'}).summary.needs_practice,0);
  c.words.updateWord(en.id,{word:'July',expected_version:c.words.getWord(en.id).version},parent);c.chars.deleteCharacter(c.zh[0].id,parent);
  r=c.report();assert.ok(r.weak.items.some(row=>row.text==='May'));assert.ok(r.weak.items.some(row=>row.text==='云'));
});
test('empty ranges, independent self-tests and other children do not leak into summaries or groups; endpoint validates owner and query',async t=>{
  const c=await fixture(t);const foreign=c.chars.createCharacter({child_id:c.other.id,char:'花',pinyin:'huā'});
  c.practice.add(c.other.id,'zh',foreign.id,{skills:['write'],request_id:c.id()},parent);c.practice.start(c.other.id,'zh',{skill:'write',request_id:c.id()},parent);
  const book=c.books.create({child_id:c.child.id,language:'zh',name:'独立自测词本'},parent);c.books.add(book.id,{character_id:c.zh[0].id},parent);
  const independent=c.tests.create({child_id:c.child.id,language:'zh',skill:'write',book_ids:[book.id],request_id:c.id()},c.actor);c.answer(independent);
  assert.equal(c.report().summary.groups,0);assert.equal(c.report().summary.attempts,0);
  assert.equal((await c.call({},parent)).statusCode,200);
  assert.equal((await c.call({},{role:'child',child_id:c.other.id})).statusCode,403);
  for(const query of [{from:'2026-02-30'},{from:'2026-12-05',to:'2026-12-04'},{from:'2025-01-01'},{to:'2026-12-11'},
    {language:'other'},{skill:'other'},{page:'0'},{weak_page:'-1'},{limit:'51'},{page:'NaN'}])assert.equal((await c.call(query)).statusCode,400,JSON.stringify(query));
});
test('group and weak pages have stable ties, independent pagination and full-range counts; modified/deleted source records preserve historical identities',async t=>{
  const c=await fixture(t);c.set('2026-12-06');
  for(const [i,char] of ['风','花','雪'].entries()){
    const entry=c.chars.createCharacter({child_id:c.child.id,char,pinyin:['fēng','huā','xuě'][i]});c.add(entry);const session=c.start();c.answer(session,0,{result:'wrong'});
  }
  c.set('2026-12-10');const all=c.report(),first=c.report(undefined,undefined,{limit:1}),second=c.report(undefined,undefined,{limit:1,page:2,weak_page:2});
  assert.equal(first.summary.groups,3);assert.equal(first.summary.practiced,3);assert.equal(first.groups.items.length,1);assert.equal(first.weak.items.length,1);
  assert.equal(first.groups.items[0].id,all.groups.items[0].id);assert.equal(second.groups.items[0].id,all.groups.items[1].id);
  assert.equal(second.weak.items[0].key,all.weak.items[1].key);assert.equal(first.groups.total,3);
});
