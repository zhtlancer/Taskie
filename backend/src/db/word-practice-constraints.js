const fs = require('node:fs');
const path = require('node:path');
const compact = sql => sql.replace(/--[^\n]*/g, '').replace(/\s+/g, '').replace(/ifnotexists/gi, '').replace(/;$/, '').toLowerCase();
function validateWordPractice(db) {
  const bad = () => { throw new Error('今日加练数据或约束无效'); };
  const endings = db.pragma('user_version', { simple:true }) >= 51 || Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE name='word_practice_endings'").get());
  for (const match of fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8').matchAll(/CREATE TRIGGER IF NOT EXISTS (\w+)[\s\S]*?\nEND;|CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS (\w+)[\s\S]*?;/g)) {
    const name = match[1] || match[2];
    if (!/^(word_practice|idx_word_practice)/.test(name)) continue;
    if (!endings && ['word_practice_endings','word_practice_returns'].includes(name)) continue;
    const actual = db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(name)?.sql;
    if (!actual || compact(actual) !== compact(match[0])) bad();
  }
  if (db.prepare(`SELECT 1 FROM word_practice_queue q LEFT JOIN children c ON c.id=q.child_id
    LEFT JOIN characters z ON z.id=q.character_id LEFT JOIN english_words e ON e.id=q.english_word_id
    LEFT JOIN word_tests t ON t.id=q.test_id LEFT JOIN word_practice_sessions s ON s.test_id=q.test_id WHERE
    c.id IS NULL OR q.skill NOT IN ('recognize','write') OR q.language NOT IN ('zh','en') OR
    q.queued_date IS NULL OR date(q.queued_date) IS NOT q.queued_date OR length(q.queued_date)!=10 OR
    (q.language='zh' AND (z.id IS NULL OR z.child_id!=q.child_id OR q.english_word_id IS NOT NULL)) OR
    (q.language='en' AND (e.id IS NULL OR e.child_id!=q.child_id OR q.character_id IS NOT NULL)) OR
    (q.test_id IS NOT NULL AND (s.test_id IS NULL OR t.child_id!=q.child_id OR t.language!=q.language OR t.skill!=q.skill OR
      NOT EXISTS (SELECT 1 FROM word_test_items i WHERE i.test_id=q.test_id AND i.source_id=COALESCE(q.character_id,q.english_word_id)))) LIMIT 1`).get()) bad();
  if (db.prepare(`SELECT 1 FROM word_practice_sessions s LEFT JOIN word_tests t ON t.id=s.test_id
    LEFT JOIN word_study_days d ON d.id=s.reward_day_id LEFT JOIN point_logs p ON p.id=s.point_log_id WHERE
    t.id IS NULL OR typeof(s.points)!='integer' OR s.points NOT BETWEEN 0 AND 10000 OR
    (s.eligible_date IS NOT NULL AND (date(s.eligible_date) IS NOT s.eligible_date OR length(s.eligible_date)!=10)) OR
    (t.status='in_progress' AND (s.completed_at IS NOT NULL OR s.earned_date IS NOT NULL OR s.point_log_id IS NOT NULL OR s.points!=0)) OR
    (t.status='completed' AND (s.completed_at IS NOT t.completed_at OR s.earned_date IS NULL OR date(s.earned_date) IS NOT s.earned_date OR length(s.earned_date)!=10 OR
      p.id IS NULL OR p.child_id!=t.child_id OR p.points!=s.points OR p.activity_date IS NOT s.earned_date OR p.daily_task_id IS NOT NULL)) OR
    (s.reward_day_id IS NOT NULL AND (d.id IS NULL OR d.child_id!=t.child_id OR d.language!=t.language OR d.skill!=t.skill OR d.date IS NOT s.earned_date)) OR
    (s.points>0 AND (s.reward_day_id IS NULL OR s.eligible_date IS NOT s.earned_date OR t.parent_test_id IS NOT NULL)) LIMIT 1`).get()) bad();
  if (db.prepare(`SELECT 1 FROM word_practice_sessions s JOIN word_tests t ON t.id=s.test_id WHERE t.status='in_progress'
    ${endings ? 'AND NOT EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=t.id)' : ''}
    GROUP BY t.child_id,t.language,t.skill HAVING COUNT(*)>1 LIMIT 1`).get()) bad();
  if (endings) {
    for (const row of db.prepare('SELECT * FROM word_practice_endings').iterate()) {
      const test=db.prepare('SELECT * FROM word_tests WHERE id=?').get(row.test_id);
      const session=db.prepare('SELECT * FROM word_practice_sessions WHERE test_id=?').get(row.test_id);
      if (!test || !session || test.status!=='in_progress' || session.completed_at || session.points!==0 ||
        session.earned_date || session.point_log_id || session.reward_day_id || !Number.isFinite(Date.parse(row.ended_at)) ||
        row.ended_at<test.created_at || !['parent','child'].includes(row.ended_by) || !['return','discard'].includes(row.remaining_action) ||
        !/^\d{4}-\d{2}-\d{2}$/.test(row.ended_date) || db.prepare('SELECT date(?) date').get(row.ended_date).date!==row.ended_date) bad();
      let outcomes; try { outcomes=JSON.parse(row.outcomes_json); } catch { bad(); }
      const unanswered=db.prepare('SELECT * FROM word_test_items WHERE test_id=? AND result IS NULL ORDER BY position').all(row.test_id);
      if (!Array.isArray(outcomes) || outcomes.length!==unanswered.length || !outcomes.length) bad();
      for (const [position,item] of unanswered.entries()) {
        const outcome=outcomes[position];
        if (!outcome || outcome.item_id!==item.id || outcome.text!==item.text ||
          !(row.remaining_action==='discard' ? outcome.status==='discarded' : ['returned','merged','skipped'].includes(outcome.status)) ||
          (outcome.status==='skipped' && (typeof outcome.reason!=='string' || !outcome.reason || outcome.reason.length>200)) ||
          (['returned','merged'].includes(outcome.status) && (typeof outcome.queue_id!=='string' || !outcome.queue_id || outcome.queue_id.length>100))) bad();
        const queue=outcome.queue_id && db.prepare('SELECT * FROM word_practice_queue WHERE id=?').get(outcome.queue_id);
        if (queue && (queue.child_id!==test.child_id || queue.language!==test.language || queue.skill!==test.skill ||
          (queue.character_id || queue.english_word_id)!==item.source_id)) bad();
      }
      if (db.prepare(`SELECT 1 FROM word_practice_queue q JOIN word_test_items i ON i.test_id=q.test_id
        AND i.source_id=COALESCE(q.character_id,q.english_word_id) WHERE q.test_id=? AND i.result IS NULL`).get(row.test_id)) bad();
      if (!db.prepare("SELECT 1 FROM form_submission_receipts WHERE kind='word-practice-end' AND record_id=? AND child_id=?").get(row.test_id,test.child_id)) bad();
    }
    if (db.prepare(`SELECT 1 FROM word_practice_returns r LEFT JOIN word_practice_queue q ON q.id=r.queue_id
      LEFT JOIN word_practice_endings e ON e.test_id=r.source_test_id LEFT JOIN word_tests t ON t.id=r.source_test_id
      WHERE q.id IS NULL OR e.test_id IS NULL OR e.remaining_action!='return' OR t.child_id!=q.child_id OR t.language!=q.language OR t.skill!=q.skill OR
      NOT EXISTS (SELECT 1 FROM word_test_items i WHERE i.test_id=t.id AND i.source_id=COALESCE(q.character_id,q.english_word_id) AND i.result IS NULL) LIMIT 1`).get()) bad();
    const {createHash}=require('node:crypto');
    for (const receipt of db.prepare("SELECT * FROM form_submission_receipts WHERE kind='word-practice-end'").iterate()) {
      const test=db.prepare('SELECT * FROM word_tests WHERE id=?').get(receipt.record_id);
      const ending=db.prepare('SELECT * FROM word_practice_endings WHERE test_id=?').get(receipt.record_id);
      if (!test || !ending || test.child_id!==receipt.child_id || !['parent','child'].includes(receipt.actor) ||
        !/^[a-zA-Z0-9_-]{8,100}$/.test(receipt.id) || !Number.isFinite(Date.parse(receipt.created_at))) bad();
      if(receipt.actor!==ending.ended_by || !/^[a-f0-9]{64}$/.test(ending.preview_revision))bad();
      const body={expected_answered_count:test.answered_count,expected_revision:ending.preview_revision,remaining_action:ending.remaining_action,test_id:test.id};
      if (createHash('sha256').update(JSON.stringify(body)).digest('hex')!==receipt.fingerprint) bad();
    }
  }
  for (const receipt of db.prepare("SELECT * FROM form_submission_receipts WHERE kind='word-practice-single'").iterate()) {
    const item = db.prepare(`SELECT t.child_id, i.answered_by, i.result FROM word_test_items i
      JOIN word_tests t ON t.id=i.test_id JOIN word_practice_sessions s ON s.test_id=t.id WHERE i.id=?`).get(receipt.record_id);
    if (!item?.result || item.child_id !== receipt.child_id || item.answered_by !== receipt.actor ||
      !['parent','child'].includes(receipt.actor) || !/^[a-zA-Z0-9_-]{8,100}$/.test(receipt.id) ||
      !/^[a-f0-9]{64}$/.test(receipt.fingerprint) || !Number.isFinite(Date.parse(receipt.created_at))) bad();
  }
  for (const receipt of db.prepare("SELECT * FROM form_submission_receipts WHERE kind='word-study-practice'").iterate()) {
    const owner = db.prepare(`SELECT d.child_id FROM word_study_batches b JOIN word_study_days d ON d.id=b.day_id WHERE b.id=?`).get(receipt.record_id);
    if (!['parent','child'].includes(receipt.actor) || !/^[a-zA-Z0-9_-]{8,100}$/.test(receipt.id) ||
      !/^[a-f0-9]{64}$/.test(receipt.fingerprint) || !Number.isFinite(Date.parse(receipt.created_at)) ||
      (owner && owner.child_id !== receipt.child_id)) bad();
  }
  for (const receipt of db.prepare("SELECT * FROM form_submission_receipts WHERE kind IN ('word-practice-history-collect','word-practice-entry-collect')").iterate()) {
    if (receipt.record_id !== receipt.child_id || !['parent','child'].includes(receipt.actor) ||
      !/^[a-zA-Z0-9_-]{8,100}$/.test(receipt.id) || !/^[a-f0-9]{64}$/.test(receipt.fingerprint) ||
      !Number.isFinite(Date.parse(receipt.created_at))) bad();
  }
}
module.exports = { validateWordPractice };
