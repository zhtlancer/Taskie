const { generateId } = require('./crypto');
const { shiftDate } = require('./date');
const INTERVALS = [1, 3, 7, 14, 30];

function recordWordMemory(db, item, result, today, correctSameDay = false) {
  const col = item.english_word_id ? 'english_word_id' : 'character_id';
  const target = item.english_word_id || item.character_id;
  if (!target) return;
  const state = db.prepare(`SELECT * FROM word_study_states WHERE ${col} = ? AND skill = ?`).get(target, item.skill);
  if (correctSameDay && state?.last_review_date === today && result !== 'good') {
    db.prepare(`UPDATE word_study_states SET stage = CASE WHEN ? = 'again' THEN 0 ELSE stage END,
      next_due_date = ?, failures = failures + CASE WHEN ? = 'again' THEN 1 ELSE 0 END WHERE id = ?`)
      .run(result, shiftDate(today, 1), result, state.id);
  } else if (item.is_early && result === 'good' && state) {
    db.prepare('UPDATE word_study_states SET last_review_date = ? WHERE id = ?').run(today, state.id);
  } else if (state?.last_review_date !== today) {
    const stage = result === 'good' ? (state ? Math.min(state.stage + 1, INTERVALS.length - 1) : 0) : result === 'again' ? 0 : (state?.stage || 0);
    db.prepare(`INSERT INTO word_study_states
      (id, child_id, language, character_id, english_word_id, skill, stage, next_due_date, last_review_date, failures)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(${col}, skill) DO UPDATE SET stage=excluded.stage, next_due_date=excluded.next_due_date,
        last_review_date=excluded.last_review_date, failures=excluded.failures`)
      .run(state?.id || generateId(), item.child_id, item.language || 'zh', item.character_id || null, item.english_word_id || null,
        item.skill, stage, shiftDate(today, result === 'good' ? INTERVALS[stage] : 1), today, (state?.failures || 0) + (result === 'again' ? 1 : 0));
  }
}
module.exports = { recordWordMemory, INTERVALS };
