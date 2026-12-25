const { createHash } = require('node:crypto');
const { getTodayDate, shiftDate, formatDate } = require('./date');
const { wordTestSnapshot } = require('./word-test-snapshot');
const fail = (status, message) => ({ status, message });

function entrySelections(selections) {
  if (!Array.isArray(selections) || !selections.length || selections.length > 200) throw fail(400, '请选择 1 至 200 个词条');
  return selections.map(item => {
    if (!item || !['zh','en'].includes(item.language) || typeof item.entry_id !== 'string' || !item.entry_id || item.entry_id.length > 100 ||
      typeof item.expected_text !== 'string' || !item.expected_text || item.expected_text.length > 100 ||
      !Array.isArray(item.skills) || !item.skills.length || item.skills.length > 2 || item.skills.some(skill => !['recognize','write'].includes(skill)))
      throw fail(400, '请选择有效的词条及加练技能');
    return { language:item.language, entry_id:item.entry_id, expected_text:item.expected_text,
      skills:['recognize','write'].filter(skill => item.skills.includes(skill)) };
  });
}

function prepareEntryCollection(service, childId, selections) {
  const date = getTodayDate();
  const seen = new Set(), snapshots = [], items = [];
  for (const selection of selections) {
    const entry = service.entries.entry(selection.entry_id, selection.language);
    if (entry && entry.child_id !== childId) throw fail(403, '不能收集其他孩子的词条');
    let reason = '', snapshot = null;
    if (!entry) reason = '词条已删除，请重新查询并收录';
    else if ((entry.char || entry.word) !== selection.expected_text) reason = '词条已改名，请重新查询当前词条';
    else {
      try { snapshot = wordTestSnapshot(entry, selection.language); }
      catch (error) { reason = error.message || '词条内容不完整，请补充后重新收集'; }
    }
    snapshots.push(snapshot);
    for (const skill of selection.skills) {
      const key = JSON.stringify([selection.language, selection.entry_id, skill]), duplicate = seen.has(key);
      if (!reason) seen.add(key);
      const queue = !reason ? service.collectionRow(childId, selection.language, selection.entry_id, skill) : null;
      // Retakes have no queue row. A confirmed answer today still counts as practiced.
      const todayAnswers = !reason && !queue ? service.db.prepare(`SELECT i.answered_at FROM word_test_items i
        JOIN word_tests t ON t.id=i.test_id JOIN word_practice_sessions s ON s.test_id=t.id
        WHERE t.child_id=? AND t.language=? AND t.skill=? AND i.source_id=? AND i.text=? AND i.pinyin IS ?
        AND i.answered_at>=? AND i.answered_at<?`).all(childId,selection.language,skill,selection.entry_id,selection.expected_text,snapshot.pinyin,
          `${shiftDate(date,-1)}T00:00:00.000Z`,`${shiftDate(date,2)}T00:00:00.000Z`) : [];
      const practicedToday = todayAnswers.some(row => formatDate(new Date(row.answered_at)) === date);
      const status = reason ? 'invalid' : duplicate ? 'duplicate' : !queue ? practicedToday ? 'completed' : 'ready' : !queue.test_id ? 'pending'
        : queue.ended || queue.test_status !== 'in_progress' ? 'completed' : 'in_progress';
      items.push({ entry_id:selection.entry_id, language:selection.language, text:selection.expected_text, skill, status, reason,
        current_text:entry ? entry.char || entry.word : null, pinyin:snapshot?.pinyin || null, queue_id:queue?.id || null });
    }
  }
  const counts = ['zh','en'].map(language => ({ language,
    pending:service.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND language=? AND test_id IS NULL').get(childId,language).n,
    added:items.filter(item => item.language === language && item.status === 'ready').length }));
  return { child_id:childId, date, items, capacity:counts.every(row => row.pending + row.added <= 400),
    add_count:items.filter(item => item.status === 'ready').length, invalid_count:items.filter(item => item.status === 'invalid').length,
    revision:createHash('sha256').update(JSON.stringify({ childId,date,selections,items,snapshots,counts })).digest('hex') };
}
module.exports = { entrySelections, prepareEntryCollection };
