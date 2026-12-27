const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),{gzipSync,gunzipSync}=require('node:zlib'),Database=require('better-sqlite3');
const {createTestApp,cleanupTestApp,familyInstant}=require('./helper');
const {REMINDER_MS,IDLE_MS}=require('../src/services/timer-attention.service');
const {validateSubscription}=require('../src/services/push.service');
async function fixture(t){
  t.mock.timers.enable({apis:['Date'],now:new Date(familyInstant('2026-12-04','23:00:00'))});
  const sent=[];
  const c=createTestApp({pushSend:async(...args)=>{sent.push(args);return {};}});await c.app.ready();
  t.after(async()=>{await c.app.close();cleanupTestApp(c);c.db.close();});
  const {childrenService,tasksService:tasks,taskStudyService:study,homeworkService:homework,homeworkStudyService, timersService:timers,timerAttentionService:attention}=c.app.services;
  const child=childrenService.createChild({name:'计时提醒'}),other=childrenService.createChild({name:'另一个孩子'});
  const task=tasks.createAdhocTask(child.id,{title:'作业',subject:'数学',track_time:true,points:5,carry_over:true,due_date:'2026-12-10'});
  const actor={role:'child',child_id:child.id,epoch:c.app.sessionEpoch()};
  const call=(method,path,body,who=actor,headers={})=>c.rawInject({method,url:`/api/children/${child.id}/${path}`,payload:body,
    headers:{authorization:'Bearer '+c.app.jwt.sign(who),...headers}});
  const advance=ms=>t.mock.timers.setTime(Date.now()+ms);
  const sub={endpoint:'https://web.push.apple.com/Q-test',keys:{p256dh:require('web-push').generateVAPIDKeys().publicKey,auth:Buffer.alloc(16,2).toString('base64url')}};
  return {...c,sent,child,other,task,actor,tasks,study,homework,homeworkStudyService,timers,attention,call,advance,sub};
}
test('thirty-minute reminders are durable, do not count as activity, never burst on delayed ticks and stop on pause',async t=>{
  const c=await fixture(t);c.study.start(c.task.id);const start=Date.now();
  assert.equal(c.attention.due().length,0);assert.equal(c.attention.status(c.child.id).reminder_task_id,null);c.advance(REMINDER_MS);
  assert.deepEqual(c.attention.due().map(e=>e.type),['timer-reminder']);assert.equal(c.attention.due().length,0);
  assert.equal(c.attention.status(c.child.id).reminder_task_id,c.task.id);
  assert.equal(c.attention.row(c.child.id).last_activity_at,start);
  c.advance(REMINDER_MS*2+500);assert.equal(c.attention.due().length,1);
  c.timers.pauseCurrent(c.child.id);c.advance(REMINDER_MS);assert.equal(c.attention.due().length,0);
  assert.equal(c.attention.status(c.child.id).reminder_task_id,null);
});
test('running reminder time sums saved sessions and legacy totals while excluding pauses',async t=>{
  const c=await fixture(t);
  c.study.start(c.task.id);c.advance(20*60000);
  const first=c.study.details(c.task.id).active.id;c.study.finish(c.task.id,first,{},'child');
  c.db.prepare('UPDATE daily_tasks SET homework_legacy_seconds=300 WHERE id=?').run(c.task.id);
  c.advance(10*60000);c.study.start(c.task.id);c.advance(60*60000);
  const before=c.db.prepare('SELECT COUNT(*) n FROM homework_sessions').get().n;
  const timer=c.timers.running(c.child.id);
  assert.equal(timer.timer_seconds,3600);assert.equal(timer.total_seconds,5100);assert.equal(timer.title,c.task.title);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM homework_sessions').get().n,before,'reading totals never creates sessions');
});
test('subscription status is read-only and scoped to child, endpoint, current device and authorization epoch',async t=>{
  const c=await fixture(t),file=c.app.pushService.file;
  assert.equal((await c.call('POST','push-subscription/status',{endpoint:c.sub.endpoint})).json().status,'off');
  assert.equal(fs.existsSync(file),false,'status never creates delivery credentials');
  await c.call('POST','push-subscription',{subscription:c.sub});
  assert.equal((await c.call('POST','push-subscription/status',{endpoint:c.sub.endpoint})).json().status,'active');
  assert.equal((await c.call('POST','push-subscription/status',{endpoint:c.sub.endpoint},{role:'child',child_id:c.other.id,epoch:c.app.sessionEpoch()})).statusCode,403);
  assert.equal((await c.call('POST','push-subscription/status',{endpoint:c.sub.endpoint},c.actor,{cookie:'taskie_device=other-browser'})).json().status,'off');
  const otherStatus=await c.rawInject({method:'POST',url:`/api/children/${c.other.id}/push-subscription/status`,payload:{endpoint:c.sub.endpoint},headers:{authorization:'Bearer '+c.app.jwt.sign({role:'parent',epoch:c.app.sessionEpoch()})}});
  assert.equal(otherStatus.statusCode,200);assert.equal(otherStatus.json().status,'off');
  const bytes=fs.readFileSync(file,'utf8');
  c.db.prepare("UPDATE children SET session_epoch='new-pin' WHERE id=?").run(c.child.id);
  const parent={role:'parent',epoch:c.app.sessionEpoch()};
  assert.equal((await c.call('POST','push-subscription/status',{endpoint:c.sub.endpoint},parent)).json().status,'expired');
  assert.equal(fs.readFileSync(file,'utf8'),bytes,'status never prunes or rewrites subscriptions');
  assert.equal((await c.call('POST','push-subscription/status',{},parent)).statusCode,400);
});
test('shared actual interaction extends idle cutoff; polling and notifications do not, cutoff ends the session without completion or rewards',async t=>{
  const c=await fixture(t);c.study.start(c.task.id);const start=Date.now();
  c.advance(60*60000);assert.equal((await c.call('GET','timer-attention')).statusCode,200);
  assert.equal(c.attention.row(c.child.id).last_activity_at,start,'reads never count');
  assert.equal((await c.call('POST','timer-activity',{}, {role:'parent',epoch:c.app.sessionEpoch()})).statusCode,200);
  const last=Date.now();c.advance(IDLE_MS-1);assert.equal(c.attention.due().filter(e=>e.type==='idle-stop').length,0);
  c.advance(1001);assert.equal(c.attention.due().filter(e=>e.type==='idle-stop').length,1);
  const ended=c.study.details(c.task.id);assert.equal(ended.active,null);assert.equal(ended.sessions.length,1);
  assert.equal(ended.sessions[0].ended_at,new Date(last+IDLE_MS).toISOString());assert.equal(ended.sessions[0].duration_seconds,10800);
  assert.equal(ended.sessions[0].days.reduce((n,d)=>n+d.seconds,0),10800);assert.equal(ended.sessions[0].days.length,2);
  assert.equal(c.db.prepare('SELECT is_completed FROM daily_tasks WHERE id=?').get(c.task.id).is_completed,0);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM point_logs').get().n,0);assert.equal(c.attention.due().length,0);
});
test('restart and late user operations cannot extend expired time; legacy plain timers become actual split sessions',async t=>{
  const c=await fixture(t);c.timers.apply('task',c.task.id,'start');const start=Date.now();
  c.advance(IDLE_MS+3*3600000);
  const {TimerAttentionService}=require('../src/services/timer-attention.service');
  const restarted=new TimerAttentionService(c.db,c.timers);restarted.touch(c.child.id);
  assert.equal(c.timers.running(c.child.id),null);
  const record=c.study.details(c.task.id).sessions[0];assert.equal(record.duration_seconds,7200);assert.equal(record.ended_at,new Date(start+IDLE_MS).toISOString());
  c.study.start(c.task.id);assert.ok(c.timers.running(c.child.id));assert.equal(c.attention.row(c.child.id).last_activity_at,Date.now());
});
test('opening the legacy study representation cannot extend the idle deadline or postpone reminders',async t=>{
  const c=await fixture(t);c.timers.apply('task',c.task.id,'start');const state=c.attention.row(c.child.id);
  c.advance(60000);c.study.details(c.task.id);c.attention.sync(c.child.id);
  const after=c.attention.row(c.child.id);assert.equal(after.last_activity_at,state.last_activity_at);assert.equal(after.next_reminder_at,state.next_reminder_at);
});
test('course homework auto-ends once at its idle deadline and remains available for another session',async t=>{
  const c=await fixture(t);
  const record=c.homework.create(c.child.id,{subject:'英语',content:'课后作业',due_date:'2026-12-10',create_task:true,points:10},'parent');
  c.homeworkStudyService.start(record.id);const first=c.homeworkStudyService.details(record.id).active.id;
  c.advance(REMINDER_MS);assert.equal(c.attention.due()[0].task_id,record.task.id);
  c.advance(IDLE_MS);c.attention.due();c.attention.due();
  const ended=c.homeworkStudyService.details(record.id);
  assert.equal(ended.active,null);assert.equal(ended.sessions.length,1);assert.equal(ended.sessions[0].id,first);
  assert.equal(ended.sessions[0].duration_seconds,7200);assert.equal(ended.record.task.is_completed,false);
  assert.equal(c.db.prepare('SELECT COUNT(*) n FROM point_logs').get().n,0);
  c.homeworkStudyService.start(record.id);const resumed=c.homeworkStudyService.details(record.id);
  assert.notEqual(resumed.active.id,first);assert.equal(resumed.total_seconds,7200);
});
test('activity and subscription endpoints enforce child ownership and restore generation; push credentials are external and stale epochs are revoked',async t=>{
  const c=await fixture(t);c.study.start(c.task.id);
  const sibling={role:'child',child_id:c.other.id,epoch:c.app.sessionEpoch()};
  assert.equal((await c.call('POST','timer-activity',{},sibling)).statusCode,403);
  const before=c.attention.row(c.child.id).last_activity_at;c.advance(1000);
  assert.equal((await c.call('POST','timer-activity',{},c.actor,{'X-Taskie-Data-Generation':'old'})).statusCode,409);
  assert.equal(c.attention.row(c.child.id).last_activity_at,before,'stale generation cannot extend the timer');
  assert.equal((await c.call('POST','push-subscription',{subscription:c.sub},sibling)).statusCode,403);
  assert.equal((await c.call('GET','push-key')).statusCode,200);
  assert.equal((await c.call('POST','push-subscription',{subscription:c.sub})).statusCode,200);
  const push=c.app.pushService;assert.equal(fs.statSync(push.file).mode&0o777,0o600);
  await push.notify({type:'timer-reminder',child_id:c.child.id,task_id:c.task.id,at:Date.now()});
  assert.equal(c.sent.length,1);assert.equal(c.sent[0][2].urgency,'high');assert.equal(c.sent[0][2].TTL,120);
  c.db.prepare("UPDATE settings SET value='new-epoch' WHERE key='auth_epoch'").run();await push.notify({type:'timer-reminder',child_id:c.child.id,task_id:c.task.id,at:Date.now()});
  assert.equal(c.sent.length,1);assert.equal(push.state.subscriptions.length,0);
});
test('push endpoints reject arbitrary destinations and malformed keys; expired subscriptions are removed without leaking endpoints',async t=>{
  const c=await fixture(t);
  for(const endpoint of ['http://web.push.apple.com/foo','https://127.0.0.1/test','https://web.push.apple.com.evil.test/x','https://user@web.push.apple.com/x'])
    assert.throws(()=>validateSubscription({...c.sub,endpoint}));
  assert.throws(()=>validateSubscription({...c.sub,keys:{auth:'bad',p256dh:'bad'}}));
  await c.call('POST','push-subscription',{subscription:c.sub});
  c.app.pushService.send=async()=>{throw {statusCode:410};};
  await c.app.pushService.notify({type:'timer-reminder',child_id:c.child.id,task_id:c.task.id,at:Date.now()});
  assert.equal(c.app.pushService.state.subscriptions.length,0);
});
test('v52 backups restore attention deadlines; v51 upgrades; missing or corrupt current attention data rejects atomically',async t=>{
  const c=await fixture(t);c.study.start(c.task.id);const state=c.attention.row(c.child.id),backup=c.app.backupService;
  const archive=fs.readFileSync(backup.getPath((await backup.create('timer-attention')).name));
  const data=JSON.parse(gunzipSync(archive));
  const mutate=change=>{const d=JSON.parse(JSON.stringify(data)),db=new Database(Buffer.from(d.database,'base64'));change(db);d.database=db.serialize().toString('base64');db.close();return gzipSync(Buffer.from(JSON.stringify(d)));};
  c.advance(1000);c.attention.touch(c.child.id);await backup.restore(archive);assert.deepEqual(c.attention.row(c.child.id),state);
  await assert.rejects(backup.restore(mutate(db=>db.exec('DROP TABLE timer_attention'))),/计时提醒/);
  await assert.rejects(backup.restore(mutate(db=>{db.pragma('ignore_check_constraints=ON');db.prepare("UPDATE timer_attention SET timer_key='false'").run();})),/计时提醒/);
  await backup.restore(mutate(db=>{db.exec('DROP TABLE timer_attention');db.pragma('user_version=51');}));
  assert.equal(c.db.pragma('user_version',{simple:true}),require('../src/db').SCHEMA_VERSION);assert.equal(c.attention.row(c.child.id),undefined);
});
