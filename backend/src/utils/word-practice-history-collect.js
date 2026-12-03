const { createHash } = require('node:crypto');
const { getTodayDate, shiftDate, formatDate } = require('./date');
const { reading } = require('../services/character-imports.service');
const { timeZone } = require('../config');
const { wordTestSnapshot } = require('./word-test-snapshot');
const fail = (status, message) => ({ status, message });
const testResult = row => row.mode === 'parent_dictation'
  ? row.grade === 'fluent' ? 'good' : row.grade === 'unknown' ? 'again' : 'hinted'
  : row.result === 'correct' ? 'good' : 'again';

function historyItemIds(ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 200 || ids.some(id => typeof id !== 'string' || !id || id.length > 100))
    throw fail(400, '请选择 1 至 200 项历史字词');
  return [...new Set(ids)].sort();
}

// Confirmed matching answers provide context without changing the practice-only
// history totals. Legacy daily lists without a frozen reading are labeled as
// unknown, rather than deriving a reading that was never recorded.
function laterWordResult(db, item) {
  const test = db.prepare(`SELECT i.id, i.result, i.grade, i.answered_at, t.mode, t.id test_id,
    CASE WHEN s.test_id IS NULL THEN 'test' ELSE 'practice' END source
    FROM word_test_items i JOIN word_tests t ON t.id=i.test_id
    LEFT JOIN word_practice_sessions s ON s.test_id=t.id
    WHERE t.child_id=? AND t.language=? AND t.skill=? AND i.source_id=? AND i.text=? AND i.pinyin IS ?
      AND (i.answered_at>? OR (i.answered_at=? AND i.rowid>(SELECT rowid FROM word_test_items WHERE id=?)))
    ORDER BY i.answered_at DESC,i.rowid DESC LIMIT 1`)
    .get(item.child_id,item.language,item.skill,item.source_id,item.text,item.pinyin,item.answered_at,item.answered_at,item.id);
  const daily = db.prepare(`SELECT a.id, a.result, a.created_at answered_at, i.text, i.pinyin FROM word_study_attempts a
    JOIN word_study_items i ON i.id=a.item_id JOIN word_study_batches b ON b.id=i.batch_id
    JOIN word_study_days d ON d.id=b.day_id WHERE d.child_id=? AND d.language=? AND d.skill=?
      AND COALESCE(i.character_id,i.english_word_id)=? AND i.text=? AND a.created_at>?
    ORDER BY a.created_at DESC,a.rowid DESC`)
    .all(item.child_id,item.language,item.skill,item.source_id,item.text,item.answered_at).find(row => {
      if (item.language === 'en' || !row.pinyin?.trim()) return true;
      try { return reading(row.text,row.pinyin).pinyin === item.pinyin; } catch { return false; }
    });
  if (daily && (!test || daily.answered_at > test.answered_at)) return { id:daily.id,result:daily.result,answered_at:daily.answered_at,
    source:'study',reading_unknown:item.language === 'zh' && !daily.pinyin?.trim() };
  return test ? { id:test.id, test_id:test.test_id, source:test.source, result:testResult(test), answered_at:test.answered_at } : null;
}

function prepareHistoryCollection(service, childId, itemIds) {
  const { db } = service, ids = historyItemIds(itemIds), seen = new Set(), snapshots = [];
  const items = ids.map(id => {
    const item = db.prepare(`SELECT i.*, t.child_id, t.skill, t.mode, s.test_id practice_id
      FROM word_test_items i JOIN word_tests t ON t.id=i.test_id
      LEFT JOIN word_practice_sessions s ON s.test_id=t.id WHERE i.id=?`).get(id);
    if (!item) throw fail(404, '历史答题记录已不存在，请重新读取历史');
    if (item.child_id !== childId) throw fail(403, '不能收集其他孩子的历史字词');
    if (!item.practice_id || !item.result) throw fail(400, '请选择已确认的加练历史答案');
    const entry = service.entries.entry(item.source_id, item.language);
    let reason = '', snapshot = null;
    if (!entry || entry.child_id !== childId) reason = '原词条已删除，请重新查询并收录后再加入';
    else if ((entry.char || entry.word) !== item.text) reason = '原词条已改名，请重新查询当前词条后加入';
    else {
      try {
        snapshot = wordTestSnapshot(entry, item.language, entry.pinyin, []);
        if (item.language === 'zh' && snapshot.pinyin !== item.pinyin) reason = '原词条读音已变化，请重新查询并核对后加入';
      } catch (error) { reason = error.message || '词条内容不完整，请补充后重新收集'; }
    }
    snapshots.push(snapshot);
    const key = JSON.stringify([item.language,item.source_id,item.skill]);
    const duplicate = seen.has(key); if (!reason) seen.add(key);
    const queue = service.collectionRow(childId,item.language,item.source_id,item.skill);
    const today = getTodayDate();
    const todayAnswers = !queue && !reason ? db.prepare(`SELECT i.answered_at FROM word_test_items i
      JOIN word_tests t ON t.id=i.test_id JOIN word_practice_sessions s ON s.test_id=t.id
      WHERE t.child_id=? AND t.language=? AND t.skill=? AND i.source_id=? AND i.text=? AND i.pinyin IS ?
      AND i.answered_at>=? AND i.answered_at<?`).all(childId,item.language,item.skill,item.source_id,item.text,item.pinyin,
        `${shiftDate(today,-1)}T00:00:00.000Z`,`${shiftDate(today,2)}T00:00:00.000Z`) : [];
    const practicedToday = todayAnswers.some(row => formatDate(new Date(row.answered_at)) === today);
    const status = reason ? 'invalid' : duplicate ? 'duplicate' : !queue ? practicedToday ? 'completed' : 'ready'
      : !queue.test_id ? 'pending' : queue.ended || queue.test_status !== 'in_progress' ? 'completed' : 'in_progress';
    return { item_id:id, source_id:item.source_id, text:item.text, pinyin:item.pinyin, language:item.language, skill:item.skill,
      result:testResult(item), answered_at:item.answered_at, status, reason,
      current_text:entry?.child_id === childId ? entry.char || entry.word : null, queue_id:queue?.id || null, later:laterWordResult(db,item) };
  });
  const date = getTodayDate();
  const counts = ['zh','en'].map(language => ({ language,
    pending:db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND language=? AND test_id IS NULL').get(childId,language).n,
    added:items.filter(item => item.language === language && item.status === 'ready').length }));
  const capacity = counts.every(row => row.pending + row.added <= 400);
  const revision = createHash('sha256').update(JSON.stringify({ childId,date,items,snapshots,counts })).digest('hex');
  return { child_id:childId, date, time_zone:timeZone, revision, items, capacity,
    add_count:items.filter(item => item.status === 'ready').length,
    invalid_count:items.filter(item => item.status === 'invalid').length };
}
module.exports = { historyItemIds, prepareHistoryCollection, laterWordResult };
