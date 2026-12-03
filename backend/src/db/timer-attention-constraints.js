function validateTimerAttention(db) {
  const actual=db.prepare("SELECT sql FROM sqlite_master WHERE name='timer_attention'").get()?.sql;
  const expected=require('node:fs').readFileSync(require('node:path').join(__dirname,'schema.sql'),'utf8').match(/CREATE TABLE IF NOT EXISTS timer_attention[\s\S]*?;/)?.[0];
  const compact=sql=>sql?.replace(/[\s;]/g,'').replace(/ifnotexists/gi,'').toLowerCase();
  if(!actual || compact(actual)!==compact(expected))throw new Error('计时提醒数据结构无效');
  for(const row of db.prepare('SELECT * FROM timer_attention').iterate()){
    let key;try{key=row.timer_key && JSON.parse(row.timer_key);}catch{throw new Error('计时提醒记录无效');}
    if((row.timer_key!==null && (!Array.isArray(key) || key.length!==4 || !['task','session'].includes(key[0]) || typeof key[1]!=='string' ||
      !(key[2]===null || typeof key[2]==='string') || !Number.isFinite(Date.parse(key[3])))) ||
      !Number.isSafeInteger(row.last_activity_at) || row.last_activity_at<0 ||
      [row.next_reminder_at,row.last_reminder_at,row.stopped_at,row.stop_notified_at].some(value=>value!==null && (!Number.isSafeInteger(value) || value<0)) ||
      Boolean(row.timer_key)!==(row.next_reminder_at!==null) ||
      !db.prepare('SELECT 1 FROM children WHERE id=?').get(row.child_id))throw new Error('计时提醒记录无效');
  }
}
module.exports={validateTimerAttention};
