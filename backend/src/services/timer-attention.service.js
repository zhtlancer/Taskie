const {timerSeconds}=require('../utils/timer');
const REMINDER_MS=30*60000, IDLE_MS=2*3600000;
const keyOf=t=>JSON.stringify([t.kind,t.id,t.session_id || null,t.started_at]);
class TimerAttentionService {
  constructor(db,timers){Object.assign(this,{db,timers});}
  row(childId){return this.db.prepare('SELECT * FROM timer_attention WHERE child_id=?').get(childId);}
  running(childId){const timer=this.timers.running(childId);return timer && timer.kind!=='goal'?timer:null;}
  sync(childId,now=Date.now()){
    const timer=this.running(childId),row=this.row(childId),key=timer?keyOf(timer):null;
    if(row?.timer_key===key)return row;
    if(timer && row?.timer_key){
      const previous=JSON.parse(row.timer_key);
      // Opening an old plain timer's study record changes its representation,
      // not the running segment or the user's last actual interaction.
      if(previous[0]==='task' && timer.kind==='session' && previous[1]===timer.id && previous[3]===timer.started_at){
        this.db.prepare('UPDATE timer_attention SET timer_key=? WHERE child_id=?').run(key,childId);return this.row(childId);
      }
    }
    if(!timer){if(row)this.db.prepare('UPDATE timer_attention SET timer_key=NULL,next_reminder_at=NULL WHERE child_id=?').run(childId);return this.row(childId);}
    this.db.prepare(`INSERT INTO timer_attention(child_id,timer_key,last_activity_at,next_reminder_at)
      VALUES(?,?,?,?) ON CONFLICT(child_id) DO UPDATE SET timer_key=excluded.timer_key,
      last_activity_at=excluded.last_activity_at,next_reminder_at=excluded.next_reminder_at,last_reminder_at=NULL`)
      .run(childId,key,now,now+REMINDER_MS);
    return this.row(childId);
  }
  expire(childId,now=Date.now()){
    const row=this.sync(childId,now),timer=this.running(childId);
    if(!timer || !row || now<row.last_activity_at+IDLE_MS)return null;
    return this.db.transaction(()=>{
      // Cut at the actual deadline, even if the server was down for hours.
      const cutoff=Math.max(Date.parse(timer.started_at),row.last_activity_at+IDLE_MS);
      if(timer.kind==='task')this.timers.taskStudyService.preserveTime(timer.id);
      const session=this.db.prepare('SELECT * FROM homework_sessions WHERE task_id=? AND ended_at IS NULL AND timer_started_at IS NOT NULL').get(timer.id);
      if(session){
        this.timers.homeworkStudyService.pause(session,cutoff);
        this.db.prepare('UPDATE homework_sessions SET ended_at=?,note=? WHERE id=?')
          .run(new Date(cutoff).toISOString(),'连续两小时无操作，系统自动结束计时；任务仍待完成',session.id);
      }else{
        const task=this.db.prepare('SELECT * FROM daily_tasks WHERE id=?').get(timer.id);
        if(task?.timer_started_at)this.db.prepare('UPDATE daily_tasks SET timer_elapsed_seconds=?,timer_started_at=NULL WHERE id=?').run(timerSeconds(task,cutoff),timer.id);
      }
      this.db.prepare('UPDATE timer_attention SET timer_key=NULL,next_reminder_at=NULL,stopped_at=?,stopped_task_id=? WHERE child_id=?').run(cutoff,timer.id,childId);
      return {type:'idle-stop',child_id:childId,task_id:timer.id,at:cutoff};
    })();
  }
  touch(childId,now=Date.now()){
    const stopped=this.expire(childId,now);
    if(this.running(childId))this.db.prepare('UPDATE timer_attention SET last_activity_at=? WHERE child_id=?').run(now,childId);
    return stopped;
  }
  status(childId){
    this.expire(childId);const row=this.row(childId);
    return {server_now:Date.now(),last_activity_at:row?.last_activity_at || null,next_reminder_at:row?.next_reminder_at || null,
      idle_deadline:row?.timer_key?row.last_activity_at+IDLE_MS:null,last_reminder_at:row?.timer_key?row.last_reminder_at:null,
      reminder_task_id:row?.timer_key && row.last_reminder_at?JSON.parse(row.timer_key)[1]:null,
      stopped_at:row?.stopped_at || null,stopped_task_id:row?.stopped_task_id || null};
  }
  due(now=Date.now()){
    const events=[];
    for(const {id} of this.db.prepare('SELECT id FROM children').all()){
      this.expire(id,now);
      const row=this.row(id),timer=this.running(id);
      if(row?.stopped_at && row.stop_notified_at!==row.stopped_at){
        this.db.prepare('UPDATE timer_attention SET stop_notified_at=? WHERE child_id=?').run(row.stopped_at,id);
        if(now-row.stopped_at<120000)events.push({type:'idle-stop',child_id:id,task_id:row.stopped_task_id,at:row.stopped_at});
      }
      if(!timer || !row?.next_reminder_at || now<row.next_reminder_at)continue;
      // Claim before asynchronous delivery: one reminder per interval, no replay burst.
      this.db.prepare('UPDATE timer_attention SET next_reminder_at=?,last_reminder_at=? WHERE child_id=?').run(row.next_reminder_at+(Math.floor((now-row.next_reminder_at)/REMINDER_MS)+1)*REMINDER_MS,now,id);
      events.push({type:'timer-reminder',child_id:id,task_id:timer.id,at:now});
    }
    return events;
  }
}
module.exports={TimerAttentionService,REMINDER_MS,IDLE_MS};
