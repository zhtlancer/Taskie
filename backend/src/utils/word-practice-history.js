const {getTodayDate,parseDate,shiftDate}=require('./date');
const {timeZone}=require('../config');
const fail=message=>({status:400,message});
const grade=row=>row.mode==='parent_dictation' ? row.grade==='fluent' ? 'good' : row.grade==='unknown' ? 'again' : 'hinted' : row.result==='correct' ? 'good' : 'again';
function wordPracticeHistory(db,childId,query={}){
  const today=getTodayDate(),from=query.from ?? shiftDate(today,-6),to=query.to ?? today;
  const start=parseDate(from),end=parseDate(to),language=query.language ?? 'all',skill=query.skill ?? 'all';
  if(from<'0001-01-02' || end<start || end-start>365*86400000 || to>today)throw fail('请选择不晚于今天、开始不晚于结束且最多 366 天的日期区间');
  if(!['all','zh','en'].includes(language) || !['all','recognize','write'].includes(skill))throw fail('加练历史的语言或技能筛选无效');
  const number=(value,fallback,max)=>{
    if(value===undefined)return fallback;
    const n=Number(value);if(!['string','number'].includes(typeof value) || !Number.isSafeInteger(n) || n<1 || n>max)throw fail('历史分页参数无效');return n;
  };
  const page=number(query.page,1,1000000),weakPage=number(query.weak_page,1,1000000),limit=number(query.limit,20,50);
  const utcFrom=`${shiftDate(from,-1)}T00:00:00.000Z`,utcTo=`${shiftDate(to,2)}T00:00:00.000Z`;
  const formatter=new Intl.DateTimeFormat('en-CA',{timeZone,year:'numeric',month:'2-digit',day:'2-digit'});
  const inRange=value=>{if(!value)return false;const date=formatter.format(new Date(value));return date>=from && date<=to;};
  const where=`t.child_id=? ${language==='all'?'':'AND t.language=?'} ${skill==='all'?'':'AND t.skill=?'}`;
  const params=[childId,...(language==='all'?[]:[language]),...(skill==='all'?[]:[skill])];
  const answers=db.prepare(`SELECT i.id,i.test_id,i.source_id,i.text,i.pinyin,i.result,i.grade,i.answered_at,
    t.language,t.skill,t.mode FROM word_test_items i JOIN word_tests t ON t.id=i.test_id
    JOIN word_practice_sessions s ON s.test_id=t.id WHERE ${where} AND i.answered_at>=? AND i.answered_at<?
    ORDER BY i.answered_at,i.rowid`).all(...params,utcFrom,utcTo).filter(row=>inRange(row.answered_at));
  const grouped=new Map(),byTest=new Map();
  for(const row of answers){
    const key=JSON.stringify([row.language,row.source_id,row.text,row.pinyin,row.skill]),previous=grouped.get(key),result=grade(row);
    grouped.set(key,{key,language:row.language,source_id:row.source_id,text:row.text,pinyin:row.pinyin,skill:row.skill,
      first_result:previous?.first_result || result,latest_result:result,attempts:(previous?.attempts || 0)+1,item_id:row.id,test_id:row.test_id,answered_at:row.answered_at});
    const activity=byTest.get(row.test_id) || {count:0,last:''};activity.count++;activity.last=row.answered_at;byTest.set(row.test_id,activity);
  }
  const records=[...grouped.values()],weak=records.filter(row=>row.latest_result!=='good').sort((a,b)=>b.answered_at.localeCompare(a.answered_at)||a.key.localeCompare(b.key));
  const groups=db.prepare(`SELECT t.id,t.language,t.skill,t.title,t.mode,t.created_at,t.completed_at,t.parent_test_id,
    t.status,t.answered_count,t.correct_count,t.total_count,s.points,s.earned_date,e.ended_at,e.ended_date
    FROM word_practice_sessions s JOIN word_tests t ON t.id=s.test_id LEFT JOIN word_practice_endings e ON e.test_id=t.id
    WHERE ${where} AND ((t.created_at>=? AND t.created_at<?) OR (t.completed_at>=? AND t.completed_at<?)
      OR (e.ended_at>=? AND e.ended_at<?) OR EXISTS (SELECT 1 FROM word_test_items i WHERE i.test_id=t.id AND i.answered_at>=? AND i.answered_at<?))`)
    .all(...params,utcFrom,utcTo,utcFrom,utcTo,utcFrom,utcTo,utcFrom,utcTo).flatMap(row=>{
      const activity=byTest.get(row.id),events=[row.created_at,row.completed_at,row.ended_at].filter(inRange);
      if(activity)events.push(activity.last);
      if(!events.length)return [];
      return [{...row,status:row.ended_at?'ended':row.status,range_attempts:activity?.count || 0,last_activity_at:events.sort().at(-1)}];
    }).sort((a,b)=>b.last_activity_at.localeCompare(a.last_activity_at)||b.id.localeCompare(a.id));
  return {child_id:childId,date:today,time_zone:timeZone,from,to,language,skill,
    summary:{practiced:records.length,attempts:answers.length,needs_practice:weak.length,improved:records.filter(row=>row.first_result!=='good' && row.latest_result==='good').length,
      groups:groups.length,completed:groups.filter(row=>row.status==='completed').length,ended:groups.filter(row=>row.status==='ended').length,in_progress:groups.filter(row=>row.status==='in_progress').length},
    groups:{page,limit,total:groups.length,items:groups.slice((page-1)*limit,page*limit)},
    weak:{page:weakPage,limit,total:weak.length,items:weak.slice((weakPage-1)*limit,weakPage*limit).map(row=>({...row,
      later:require('./word-practice-history-collect').laterWordResult(db,{...row,id:row.item_id,child_id:childId})}))}};
}
module.exports={wordPracticeHistory};
