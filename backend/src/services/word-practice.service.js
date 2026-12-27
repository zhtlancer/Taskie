const { generateId } = require('../utils/crypto');
const { createHash } = require('node:crypto');
const { getTodayDate, formatDate, shiftDate } = require('../utils/date');
const { formSubmission } = require('../utils/form-submission');
const { wordTestSnapshot } = require('../utils/word-test-snapshot');
const { recordWordMemory } = require('../utils/word-memory');
const fail = (status, message) => ({ status, message });

class WordPracticeService {
  constructor(db, tests, entries, study) { Object.assign(this, { db, tests, entries, study }); }
  scope(childId, language, actor) {
    this.tests.child(childId, actor);
    if (!['zh', 'en'].includes(language)) throw fail(400, '请选择有效的练习语言');
  }
  history(childId,query,actor){
    this.tests.child(childId,actor);
    return require('../utils/word-practice-history').wordPracticeHistory(this.db,childId,query);
  }
  entryCollectPreview(childId, data, actor) {
    this.tests.child(childId, actor);
    const { entrySelections, prepareEntryCollection } = require('../utils/word-practice-entry-collect');
    return prepareEntryCollection(this, childId, entrySelections(data.selections));
  }
  collectEntries(childId, data, actor) {
    this.tests.child(childId, actor);
    const { entrySelections, prepareEntryCollection } = require('../utils/word-practice-entry-collect');
    const selections = entrySelections(data.selections);
    if (typeof data.request_id !== 'string' || !/^[a-f0-9]{64}$/.test(data.expected_revision || '')) throw fail(400, '请先核对所选词条再收集');
    if (data.skip_invalid !== undefined && typeof data.skip_invalid !== 'boolean') throw fail(400, '请确认异常词条的处理方式');
    const body = { request_id:data.request_id, child_id:childId, selections, expected_revision:data.expected_revision, skip_invalid:data.skip_invalid === true };
    return this.db.transaction(() => formSubmission(this.db, { body, user:actor }, 'word-practice-entry-collect', childId, () => {
      const preview = prepareEntryCollection(this, childId, selections);
      if (preview.revision !== body.expected_revision) throw fail(409, '词条或加练清单已变化，请重新检查后确认');
      if (preview.invalid_count && !body.skip_invalid) throw fail(400, '请明确确认跳过异常词条后再收集');
      if (!preview.capacity) throw fail(400, '待练清单容量不足，请先整理清单');
      const results = preview.items.filter(item => item.status === 'ready').flatMap(item =>
        this.collect(childId, item.language, item.entry_id, [item.skill]).map(row => ({ ...item, ...row })));
      return { id:childId, child_id:childId, results, items:preview.items, replayed:false };
    }, () => ({ id:childId, child_id:childId, results:[], items:[], replayed:true })))();
  }
  historyCollectPreview(childId, data, actor) {
    this.tests.child(childId, actor);
    return require('../utils/word-practice-history-collect').prepareHistoryCollection(this, childId, data.item_ids);
  }
  collectHistory(childId, data, actor) {
    this.tests.child(childId, actor);
    const { historyItemIds, prepareHistoryCollection } = require('../utils/word-practice-history-collect');
    const ids = historyItemIds(data.item_ids);
    if (typeof data.request_id !== 'string' || !/^[a-f0-9]{64}$/.test(data.expected_revision || '')) throw fail(400, '请先核对历史字词再收集');
    if (data.skip_invalid !== undefined && typeof data.skip_invalid !== 'boolean') throw fail(400, '请确认异常项目的处理方式');
    const body = { request_id:data.request_id, child_id:childId, item_ids:ids, expected_revision:data.expected_revision, skip_invalid:data.skip_invalid === true };
    return this.db.transaction(() => formSubmission(this.db, { body, user:actor }, 'word-practice-history-collect', childId, () => {
      const preview = prepareHistoryCollection(this, childId, ids);
      if (preview.revision !== data.expected_revision) throw fail(409, '词条、后续结果或清单已变化，请重新检查后确认');
      if (preview.invalid_count && !body.skip_invalid) throw fail(400, '请明确确认跳过异常词条后再收集');
      if (!preview.capacity) throw fail(400, '待练清单容量不足，请先整理清单再重新检查');
      if (!preview.add_count) throw fail(400, '没有可新增的加练项目，请核对已有清单或重新查询词条');
      const results = preview.items.filter(item => item.status === 'ready').flatMap(item =>
        this.collect(childId, item.language, item.source_id, [item.skill]).map(row => ({ ...row, text:item.text, language:item.language })));
      return { id:childId, child_id:childId, results, replayed:false };
    }, () => ({ id:childId, child_id:childId, results:[], replayed:true })))();
  }
  overview(childId, language, actor) {
    this.scope(childId, language, actor);
    const date = getTodayDate();
    const items = this.db.prepare(`SELECT q.*, COALESCE(i.text, c.char, w.word) text, COALESCE(c.char, w.word) current_text,
      COALESCE(c.categories, w.categories) categories, t.status, i.result, s.completed_at FROM word_practice_queue q
      LEFT JOIN characters c ON c.id = q.character_id LEFT JOIN english_words w ON w.id = q.english_word_id
      LEFT JOIN word_tests t ON t.id = q.test_id LEFT JOIN word_practice_sessions s ON s.test_id = q.test_id
      LEFT JOIN word_test_items i ON i.test_id = q.test_id AND i.source_id = COALESCE(q.character_id, q.english_word_id)
      WHERE q.child_id = ? AND q.language = ? AND (q.test_id IS NULL OR
        (t.status = 'in_progress' AND NOT EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=t.id)) OR s.earned_date = ?)
      ORDER BY q.created_at, q.rowid`).all(childId, language, date)
      .map(row => ({ ...row, categories: JSON.parse(row.categories || '[]'), status: row.test_id ? row.result ? 'completed' : 'in_progress' : 'pending' }));
    const sessions = this.db.prepare(`SELECT t.id, t.skill, t.title, t.status, t.mode, t.audio_accent, t.total_count, t.answered_count,
      s.points, s.earned_date, e.ended_at, e.ended_date FROM word_practice_sessions s JOIN word_tests t ON t.id = s.test_id
      LEFT JOIN word_practice_endings e ON e.test_id=t.id
      WHERE t.child_id = ? AND t.language = ? AND ((t.status = 'in_progress' AND e.test_id IS NULL) OR s.earned_date = ? OR e.ended_date=?) ORDER BY t.created_at DESC, t.rowid DESC`)
      .all(childId, language, date, date).map(row=>({...row,status:row.ended_at ? 'ended' : row.status}));
    return { date, language, items, sessions, summary:this.results(childId, language, date) };
  }
  results(childId, language, date) {
    // The surrounding UTC days contain every possible family-day instant, including DST changes.
    const rows = this.db.prepare(`SELECT i.*, t.skill, t.mode FROM word_test_items i
      JOIN word_tests t ON t.id=i.test_id JOIN word_practice_sessions p ON p.test_id=t.id
      WHERE t.child_id=? AND t.language=? AND i.answered_at>=? AND i.answered_at<?
      ORDER BY i.answered_at, i.rowid`).all(childId, language, `${shiftDate(date,-1)}T00:00:00.000Z`, `${shiftDate(date,2)}T00:00:00.000Z`);
    const grouped = new Map(); let attempts = 0;
    for (const row of rows) {
      if (formatDate(new Date(row.answered_at)) !== date) continue;
      attempts++;
      const result = row.mode === 'parent_dictation' ? row.grade === 'fluent' ? 'good' : row.grade === 'unknown' ? 'again' : 'hinted'
        : row.result === 'correct' ? 'good' : 'again';
      const key = JSON.stringify([row.source_id,row.text,row.skill]);
      const previous = grouped.get(key);
      grouped.set(key, { key, source_id:row.source_id, text:row.text, skill:row.skill,
        first_result:previous?.first_result || result, latest_result:result, attempts:(previous?.attempts || 0)+1,
        test_id:row.test_id, answered_at:row.answered_at });
    }
    const items = [...grouped.values()].reverse().map(row => {
      const entry = this.entries.entry(row.source_id, language);
      const available = Boolean(entry && entry.child_id === childId && (entry.char || entry.word) === row.text);
      const state = available ? this.db.prepare(`SELECT next_due_date FROM word_study_states WHERE ${language === 'zh' ? 'character_id' : 'english_word_id'}=? AND skill=?`).get(row.source_id,row.skill) : null;
      return { ...row, source_available:available, next_due_date:state?.next_due_date || null };
    });
    return { practiced:items.length, attempts, needs_practice:items.filter(row=>row.latest_result !== 'good').length,
      improved:items.filter(row=>row.first_result !== 'good' && row.latest_result === 'good').length, items };
  }
  attention(childId, actor) {
    this.tests.child(childId,actor);
    const date=getTodayDate();
    const languages=['zh','en'].map(language=>{
      const pending=this.db.prepare(`SELECT COUNT(*) n,COALESCE(SUM(queued_date<?),0) carry FROM word_practice_queue
        WHERE child_id=? AND language=? AND test_id IS NULL`).get(date,childId,language);
      const ongoing=this.db.prepare(`SELECT COUNT(*) groups,COALESCE(SUM(t.total_count-t.answered_count),0) remaining
        FROM word_practice_sessions p JOIN word_tests t ON t.id=p.test_id WHERE t.child_id=? AND t.language=? AND t.status='in_progress'
        AND NOT EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=t.id)`).get(childId,language);
      return { language,pending:pending.n,carry_pending:pending.carry,ongoing_groups:ongoing.groups,remaining:ongoing.remaining };
    });
    return { date,languages };
  }
  removeMany(childId, language, ids, actor) {
    this.scope(childId,language,actor);
    if (!Array.isArray(ids) || !ids.length || ids.length > 400 || ids.some(id=>typeof id !== 'string' || !id || id.length>100)) throw fail(400,'请选择 1 至 400 项待练技能');
    return this.db.transaction(()=>{
      const rows=[...new Set(ids)].map(id=>this.db.prepare('SELECT * FROM word_practice_queue WHERE id=?').get(id));
      for (const row of rows) {
        if (!row) continue; // A repeated removal is harmless, including a lost response retry.
        if (row.child_id!==childId || row.language!==language) throw fail(403,'不能移除其他孩子或语言的加练');
        if (row.test_id) throw fail(409,'所选项目已开始练习，请重新读取清单后整理');
      }
      const remove=this.db.prepare('DELETE FROM word_practice_queue WHERE id=?');
      rows.filter(Boolean).forEach(row=>remove.run(row.id));
      return { removed:rows.filter(Boolean).length };
    })();
  }
  add(childId, language, entryId, data, actor) {
    this.scope(childId, language, actor);
    if (!Array.isArray(data.skills) || !data.skills.length || data.skills.some(skill => !['recognize', 'write'].includes(skill))) throw fail(400, '请选择需要加练的技能');
    const skills = ['recognize', 'write'].filter(skill => data.skills.includes(skill));
    if (typeof data.request_id !== 'string') throw fail(400, '缺少加练请求标识');
    const body = { request_id: data.request_id, language, entry_id: entryId, skills, ...(data.expected_text !== undefined ? { expected_text:data.expected_text } : {}) };
    return this.db.transaction(() => formSubmission(this.db, { body, user: actor }, 'word-practice-add', childId, () => {
      const entry = this.entries.entry(entryId, language);
      if (!entry) throw fail(404, '词条已被移除，请重新查询');
      if (entry.child_id !== childId) throw fail(403, '不能加入其他孩子的词条');
      if (data.expected_text !== undefined && data.expected_text !== (entry.char || entry.word)) throw fail(409, '词条内容已变化，请重新查询后加入');
      const results = this.collect(childId, language, entryId, skills);
      return { id:results[0].id, child_id:childId };
    }, id => {
      const row = this.db.prepare('SELECT id,child_id FROM word_practice_queue WHERE id = ?').get(id);
      return row || null;
    }))();
  }
  collectionRow(childId, language, entryId, skill) {
    const col = language === 'zh' ? 'character_id' : 'english_word_id', today = getTodayDate();
    const utcFrom = `${shiftDate(today, -1)}T00:00:00.000Z`, utcTo = `${shiftDate(today, 2)}T00:00:00.000Z`;
    return this.db.prepare(`SELECT q.id, q.test_id, q.queued_date, i.result, i.answered_at, t.status test_status, s.earned_date,
        EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=q.test_id) ended FROM word_practice_queue q
        LEFT JOIN word_tests t ON t.id = q.test_id LEFT JOIN word_practice_sessions s ON s.test_id = q.test_id
        LEFT JOIN word_test_items i ON i.test_id = q.test_id AND i.source_id = q.${col}
        WHERE q.child_id = ? AND q.${col} = ? AND q.skill = ?
        AND (q.test_id IS NULL OR (t.status = 'in_progress' AND NOT EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=t.id))
          OR s.earned_date = ? OR q.queued_date = ?
          OR (EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=t.id) AND i.answered_at>=? AND i.answered_at<?))
        ORDER BY q.created_at, q.rowid`).all(childId, entryId, skill, today, today, utcFrom, utcTo)
        .find(candidate => !candidate.ended || candidate.queued_date === today ||
          (candidate.answered_at && formatDate(new Date(candidate.answered_at)) === today));
  }
  collect(childId, language, entryId, skills) {
    const today = getTodayDate();
    return [...new Set(skills)].map(skill => {
      let row = this.collectionRow(childId, language, entryId, skill);
      const added = !row;
      if (!row) {
        if (this.db.prepare("SELECT COUNT(*) n FROM word_practice_queue WHERE child_id = ? AND language = ? AND test_id IS NULL").get(childId, language).n >= 400) throw fail(400, '待练清单已满，请先完成或整理已有字词');
        row = { id:generateId() };
        this.db.prepare(`INSERT INTO word_practice_queue(id,child_id,language,character_id,english_word_id,skill,queued_date,created_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(row.id, childId, language, language === 'zh' ? entryId : null, language === 'en' ? entryId : null, skill, today, new Date().toISOString());
      }
      const status = !row.test_id ? 'pending' : row.ended ? 'completed' : row.test_status === 'in_progress' ? 'in_progress' : 'completed';
      return { id:row.id, skill, added, status };
    });
  }

  remove(childId, id, actor) {
    this.tests.child(childId, actor);
    const row = this.db.prepare('SELECT * FROM word_practice_queue WHERE id = ?').get(id);
    if (!row) return { removed: true };
    if (row.child_id !== childId) throw fail(403, '不能移除其他孩子的加练');
    if (row.test_id) throw fail(409, '已开始的练习需要保留，请继续完成');
    this.db.prepare('DELETE FROM word_practice_queue WHERE id = ?').run(id);
    return { removed: true };
  }
  collectTest(testId, data, actor) {
    return this.db.transaction(() => {
      const test = this.tests.row(testId, actor);
      if (test.status !== 'completed') throw fail(409, '请先完成本场自测，再批量收集');
      if (typeof data.request_id !== 'string' || !Array.isArray(data.selections) || !data.selections.length || data.selections.length > 200) throw fail(400, '请选择 1 至 200 项加练内容');
      return formSubmission(this.db, { body: { request_id:data.request_id, test_id:testId, selections:data.selections }, user:actor },
        'word-test-practice', test.child_id, () => {
          const results = this.collectItems(test, data.selections, selection => this.tests.item(testId, selection.item_id, actor).item);
          return { id:testId, child_id:test.child_id, results, replayed:false };
        }, () => ({ id:testId, child_id:test.child_id, results:[], replayed:true }));
    })();
  }
  collectItems(context, selections, readItem) {
    const results = [];
    for (const selection of selections) {
      if (!selection || typeof selection.item_id !== 'string') throw fail(400, '练习条目无效');
      const item = readItem(selection);
      let entry, skills;
      if (context.language === 'zh') {
        const reasons = selection.reasons;
        if (!Array.isArray(reasons) || !reasons.length || reasons.some(reason => !['needs_write','fix_strokes','fix_pinyin','needs_recognize'].includes(reason))) throw fail(400, '请选择有效的问题点');
        skills = [...new Set(reasons.map(reason => ['needs_write','fix_strokes'].includes(reason) ? 'write' : 'recognize'))];
        entry = this.tests.learning.target(context, item, selection.character_index ?? null);
      } else {
        if (selection.character_index != null) throw fail(400, '英语单词请按整个词收集');
        skills = selection.skills;
        if (!Array.isArray(skills) || !skills.length || skills.some(skill => !['recognize','write'].includes(skill))) throw fail(400, '请选择有效的加练技能');
        entry = this.entries.entry(item.english_word_id, 'en');
        if (!entry || entry.child_id !== context.child_id || entry.word !== item.text) throw fail(409, `「${item.text}」已删除或改名，请重新核对单词本`);
      }
      for (const result of this.collect(context.child_id, context.language, entry.id, skills)) {
        if (!results.some(row => row.id === result.id)) results.push({ ...result, text:entry.char || entry.word });
      }
    }
    return results;
  }
  studyBatch(batchId, actor) {
    const batch = this.db.prepare(`SELECT b.id, b.day_id, d.child_id, d.language, d.skill FROM word_study_batches b
      JOIN word_study_days d ON d.id=b.day_id WHERE b.id=?`).get(batchId);
    if (!batch) throw fail(404, '学习小组不存在');
    this.scope(batch.child_id, batch.language || 'zh', actor);
    return batch;
  }
  collectStudy(batchId, data, actor) {
    return this.db.transaction(() => {
      const batch = this.studyBatch(batchId, actor);
      if (typeof data.request_id !== 'string' || !Array.isArray(data.selections) || !data.selections.length || data.selections.length > 200) throw fail(400, '请选择 1 至 200 项加练内容');
      return formSubmission(this.db, { body:{ request_id:data.request_id, batch_id:batchId, selections:data.selections }, user:actor },
        'word-study-practice', batch.child_id, () => {
          const results = this.collectItems(batch, data.selections, selection => {
            const item = this.db.prepare('SELECT * FROM word_study_items WHERE batch_id=? AND id=?').get(batchId, selection.item_id);
            if (!item) throw fail(404, '条目不属于本组学习');
            if (!item.result) throw fail(409, '请先记录本项学习结果，再加入今日加练');
            // Daily book plans retain one known source; all/legacy lists have no historical membership snapshot.
            const source = this.db.prepare(`SELECT source_book_id id, source_book_name name FROM word_study_day_scope_items
              WHERE day_id=? AND source_id=? AND text=?`).get(batch.day_id, item.character_id || item.english_word_id, item.text);
            return { ...item, source_books_json:JSON.stringify(source ? [source] : []) };
          });
          return { id:batchId, child_id:batch.child_id, results, replayed:false };
        }, () => ({ id:batchId, child_id:batch.child_id, results:[], replayed:true }));
    })();
  }

  active(childId, language, skill) {
    return this.db.prepare(`SELECT t.id FROM word_practice_sessions s JOIN word_tests t ON t.id = s.test_id
      WHERE t.child_id = ? AND t.language = ? AND t.skill = ? AND t.status = 'in_progress'
      AND NOT EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=t.id)`).get(childId, language, skill);
  }
  endPreview(testId, actor) {
    const test=this.tests.get(testId,actor);
    if (!test.practice) throw fail(400,'只能提前结束今日加练');
    const items=test.items.filter(item=>!item.result).map(item=>{
      const entry=this.entries.entry(item.source_id,test.language);
      let reason='';
      if (!entry || entry.child_id!==test.child_id) reason='原词条已删除';
      else if ((entry.char || entry.word)!==item.text) reason='原词条已改名，请重新查询后收集';
      else {
        try {
          const snapshot = wordTestSnapshot(entry, test.language, entry.pinyin, []);
          if (test.language === 'zh' && snapshot.pinyin !== item.pinyin) reason = '原词条读音已变化，请重新查询后收集';
        } catch { reason='当前词条无法练习，请补全拼音或释义后重新收集'; }
      }
      return {id:item.id,text:item.text,can_return:!reason,reason};
    });
    const revision=createHash('sha256').update(JSON.stringify({answered_count:test.answered_count,items})).digest('hex');
    return {id:test.id,child_id:test.child_id,language:test.language,status:test.status,revision,
      answered_count:test.answered_count,total_count:test.total_count,items};
  }
  end(testId,data,actor) {
    const test=this.tests.get(testId,actor);
    if (!test.practice) throw fail(400,'只能提前结束今日加练');
    if (!['return','discard'].includes(data.remaining_action) || !Number.isSafeInteger(data.expected_answered_count) || !/^[a-f0-9]{64}$/.test(data.expected_revision || ''))
      throw fail(400,'请选择未答项目的处理方式并重新读取本组状态');
    const body={request_id:data.request_id,test_id:testId,remaining_action:data.remaining_action,expected_answered_count:data.expected_answered_count,expected_revision:data.expected_revision};
    return this.db.transaction(()=>this.tests.submission('word-practice-end',body,actor,test.child_id,()=>{
      const current=this.tests.get(testId,actor);
      if (current.status!=='in_progress' || current.answered_count!==data.expected_answered_count)
        throw fail(409,'本组状态已变化，请重新读取后再结束');
      const preview=this.endPreview(testId,actor),outcomes=[];
      if(preview.revision!==data.expected_revision)throw fail(409,'未答词条已变化，请重新打开窗口核对后再结束');
      const rows=this.db.prepare(`SELECT q.*,r.source_test_id return_origin FROM word_practice_queue q
        LEFT JOIN word_practice_returns r ON r.queue_id=q.id WHERE q.test_id=?`).all(testId);
      // Keep answered queue rows for same-day collection deduplication. The session remains the history authority.
      for (const item of current.items.filter(item=>!item.result)) {
        for (const row of rows.filter(row=>(row.character_id || row.english_word_id)===item.source_id))
          this.db.prepare('DELETE FROM word_practice_queue WHERE id=?').run(row.id);
      }
      const now=new Date().toISOString(),date=getTodayDate();
      // Store the ending before the provenance rows (both are rolled back on any failure).
      this.db.prepare('INSERT INTO word_practice_endings(test_id,ended_at,ended_date,ended_by,remaining_action,preview_revision,outcomes_json) VALUES (?,?,?,?,?,?,?)')
        .run(testId,now,date,actor.role,data.remaining_action,preview.revision,'[]');
      for (const item of current.items.filter(item=>!item.result)) {
        const check=preview.items.find(row=>row.id===item.id);
        if (data.remaining_action==='discard') { outcomes.push({item_id:item.id,text:item.text,status:'discarded'}); continue; }
        if (!check.can_return) { outcomes.push({item_id:item.id,text:item.text,status:'skipped',reason:check.reason}); continue; }
        const pending=this.db.prepare(`SELECT id FROM word_practice_queue WHERE child_id=? AND language=? AND skill=?
          AND COALESCE(character_id,english_word_id)=? AND test_id IS NULL`).get(current.child_id,current.language,current.skill,item.source_id);
        if (pending) { outcomes.push({item_id:item.id,text:item.text,status:'merged',queue_id:pending.id}); continue; }
        if (this.db.prepare('SELECT COUNT(*) n FROM word_practice_queue WHERE child_id=? AND language=? AND test_id IS NULL').get(current.child_id,current.language).n>=400)
          throw fail(409,'待练清单空间不足，请先整理待练项后重新结束本组，或选择不再安排');
        const queueId=generateId(),old=rows.find(row=>(row.character_id || row.english_word_id)===item.source_id);
        // A retake may share today's collection identity with its completed original.
        // Replace only its queue projection; frozen answers remain in word_test_items.
        this.db.prepare(`DELETE FROM word_practice_queue WHERE child_id=? AND language=? AND skill=?
          AND COALESCE(character_id,english_word_id)=? AND queued_date=? AND test_id IS NOT NULL
          AND (EXISTS (SELECT 1 FROM word_tests t WHERE t.id=test_id AND t.status='completed') OR
            EXISTS (SELECT 1 FROM word_practice_endings e WHERE e.test_id=word_practice_queue.test_id))`)
          .run(current.child_id,current.language,current.skill,item.source_id,old?.queued_date || date);
        this.db.prepare(`INSERT INTO word_practice_queue(id,child_id,language,character_id,english_word_id,skill,queued_date,created_at)
          VALUES (?,?,?,?,?,?,?,?)`).run(queueId,current.child_id,current.language,item.character_id,item.english_word_id,current.skill,old?.queued_date || date,old?.created_at || now);
        this.db.prepare('INSERT INTO word_practice_returns(queue_id,source_test_id) VALUES (?,?)').run(queueId,old?.return_origin || testId);
        outcomes.push({item_id:item.id,text:item.text,status:'returned',queue_id:queueId});
      }
      this.db.prepare('UPDATE word_practice_endings SET outcomes_json=? WHERE test_id=?').run(JSON.stringify(outcomes),testId);
      return this.tests.get(testId,actor);
    }))();
  }
  startOptions(data) {
    const { skill }=data,mode=data.mode || 'self',audio_accent=data.audio_accent || 'uk';
    if (!['recognize','write'].includes(skill) || !['self','parent_dictation'].includes(mode) || !['uk','us'].includes(audio_accent))
      throw fail(400,'加练技能或方式无效');
    return {skill,mode,audio_accent};
  }
  prepareStart(childId,language,data,actor) {
    this.scope(childId,language,actor);
    const options=this.startOptions(data);
    if(options.mode==='parent_dictation' && (language!=='en' || options.skill!=='write'))throw fail(400,'加练技能或方式无效');
    const date=getTodayDate(),active_id=this.active(childId,language,options.skill)?.id || null;
    const rows=this.db.prepare(`SELECT * FROM word_practice_queue WHERE child_id=? AND language=? AND skill=?
      AND test_id IS NULL ORDER BY created_at,rowid`).all(childId,language,options.skill);
    const books=new Map(),ready=[],items=[],fingerprints=[];
    for(const row of rows){
      const entryId=row.character_id || row.english_word_id,entry=this.entries.entry(entryId,language);
      const item={id:row.id,entry_id:entryId,text:entry?.child_id===childId ? entry.char || entry.word : '已失效词条',status:'ready',reason:''};
      let snapshot;
      const sourceBooks=[...new Map((entry?.child_id===childId ? entry.books || [] : []).map(book=>[book.id,{id:book.id,name:book.name}])).values()];
      if(!entry || entry.child_id!==childId){item.status='invalid';item.reason='词条不存在或归属已变化，请重新读取清单';}
      else {
        try {
          snapshot=wordTestSnapshot(entry,language,entry.pinyin,sourceBooks);
          if(sourceBooks.length>200){item.status='invalid';item.reason='本词条关联词本超过 200 本上限，请整理词本后重试';}
        }catch(error){
          if(error.status!==400)throw error;
          item.status='invalid';item.reason=error.message || '词条内容不完整，请补全拼音或释义';
        }
      }
      if(item.status==='ready'){
        if(ready.length>=200){item.status='later';item.reason='本组已满 200 项，暂留待练，完成本组后再练';}
        else if(new Set([...books.keys(),...sourceBooks.map(book=>book.id)]).size>200){
          item.status='later';item.reason='本组关联词本已达容量限制，暂留待练，可整理词本后重试';
        }else{
          sourceBooks.forEach(book=>books.set(book.id,book));ready.push({row,snapshot});
        }
      }
      items.push(item);fingerprints.push({row,item,snapshot});
    }
    const revision=createHash('sha256').update(JSON.stringify({childId,language,date,...options,active_id,items:fingerprints})).digest('hex');
    const preview={date,child_id:childId,language,...options,active_id,revision,pending_count:rows.length,
      ready_count:ready.length,invalid_count:items.filter(item=>item.status==='invalid').length,later_count:items.filter(item=>item.status==='later').length,items};
    return {preview,ready,books:[...books.values()]};
  }
  startPreview(childId,language,data,actor){return this.prepareStart(childId,language,data,actor).preview;}
  start(childId, language, data, actor) {
    this.scope(childId,language,actor);
    const options=this.startOptions(data);
    if(options.mode==='parent_dictation' && (language!=='en' || options.skill!=='write'))throw fail(400,'加练技能或方式无效');
    const checked=data.expected_revision!==undefined || data.allow_partial!==undefined;
    if(checked && (!/^[a-f0-9]{64}$/.test(data.expected_revision || '') || typeof data.allow_partial!=='boolean'))
      throw fail(400,'请先检查待练内容，并明确选择是否先练有效项');
    const body={request_id:data.request_id,language,...options,...(checked ? {expected_revision:data.expected_revision,allow_partial:data.allow_partial} : {})};
    return this.db.transaction(()=>this.tests.submission('word-practice-start',body,actor,childId,()=>{
      const existing=this.active(childId,language,options.skill);
      if(existing && !checked)return this.tests.get(existing.id,actor); // Old clients can still resume an active group.
      const plan=this.prepareStart(childId,language,options,actor);
      if(checked && plan.preview.revision!==data.expected_revision)throw fail(409,'待练清单或词条已变化，请重新检查后再开始');
      if(existing)return this.tests.get(existing.id,actor);
      if(plan.preview.invalid_count && !data.allow_partial){
        const first=plan.preview.items.find(item=>item.status==='invalid');
        throw fail(400,`「${first.text}」暂不能练习：${first.reason}。请先处理异常项，或确认先练有效项`);
      }
      if(!plan.ready.length)throw fail(400,'没有可开始的有效项目，请补充内容或移除异常待练项');
      const test=this.tests.insert({child_id:childId,language,...options,books:plan.books,scope_filter:'all',order_mode:'ordered',
        title:`今日加练 · ${language==='zh' ? '语文字词' : '英语单词'}${options.skill==='recognize' ? '认读' : language==='zh' ? '书写' : '默写'}`,created_by:actor.role},plan.ready.map(item=>item.snapshot));
      this.db.prepare('INSERT INTO word_practice_sessions(test_id) VALUES (?)').run(test.id);
      const link=this.db.prepare('UPDATE word_practice_queue SET test_id=? WHERE id=?');
      for(const {row} of plan.ready)link.run(test.id,row.id);
      return this.tests.get(test.id,actor);
    }))();
  }
  singlePreview(childId, queueId, actor) {
    this.tests.child(childId, actor);
    const row = this.db.prepare('SELECT * FROM word_practice_queue WHERE id=? AND child_id=?').get(queueId, childId);
    if (!row) throw fail(404, '该加练项已移除，请重新读取清单');
    const date = getTodayDate(), { language, skill } = row;
    const entryId = row.character_id || row.english_word_id;
    let item, mode = 'self', audio_accent = 'uk', status = 'pending';
    if (row.test_id) {
      const test = this.tests.get(row.test_id, actor);
      const saved = test.items.find(i => i.source_id === entryId);
      if (!saved || !test.practice || test.child_id !== childId || test.language !== language || test.skill !== skill ||
          test.status === 'ended' || (test.status === 'completed' && test.practice.earned_date !== date))
        throw fail(409, '原组已结束或不在今日清单，请重新读取');
      status = saved.result ? 'completed' : 'in_progress';
      mode = test.mode;
      audio_accent = test.audio_accent;
      // Never expose the original answer in a fresh attempt, or replace a frozen question.
      const { id, source_id, character_id, english_word_id, text, pinyin, phonetic, meaning_zh, meaning_en,
        strict_case, audio_refs, source_books } = saved;
      item = { id, source_id, character_id, english_word_id, text, pinyin, phonetic, meaning_zh, meaning_en,
        strict_case, audio_refs, source_books };
    } else {
      const entry = this.entries.entry(entryId, language);
      if (!entry || entry.child_id !== childId) throw fail(404, '词条已失效，请重新读取');
      const books = entry.books.map(({ id, name }) => ({ id, name }));
      if (books.length > 200) throw fail(400, '本词条关联词本超过 200 本上限，请整理后重试');
      item = { ...wordTestSnapshot(entry, language, entry.pinyin, books), id: queueId };
    }
    const question = { date, language, skill, mode, audio_accent, status, item: { ...item, position: 0 } };
    const revision = createHash('sha256').update(JSON.stringify({ row, question })).digest('hex');
    return { ...question, revision };
  }
  answerSingle(childId, queueId, data, actor) {
    this.tests.child(childId, actor);
    const { request_id, expected_revision, mode, audio_accent, result, grade, typed_answer } = data;
    if (typeof request_id !== 'string' || typeof expected_revision !== 'string' || !/^[a-f0-9]{64}$/.test(expected_revision))
      throw fail(400, '请重新打开单项加练');
    const body = { request_id, queue_id: queueId, expected_revision, mode, audio_accent, result, grade, typed_answer };
    return this.db.transaction(() => formSubmission(this.db, { body, user: actor }, 'word-practice-single', childId, () => {
      const question = this.singlePreview(childId, queueId, actor);
      if (question.revision !== expected_revision) throw fail(409, '题目或练习状态已变化，请重新打开单项加练');
      const { skill, language, item, status } = question;
      const grouped = status === 'in_progress';
      if (!['self', 'parent_dictation'].includes(mode) || !['uk', 'us'].includes(audio_accent) ||
          (mode === 'parent_dictation' && (language !== 'en' || skill !== 'write')) ||
          (grouped && (mode !== question.mode || audio_accent !== question.audio_accent)))
        throw fail(400, '练习方式或发音无效，请重新打开');
      let testId, itemId;
      if (grouped) {
        testId = this.db.prepare('SELECT test_id FROM word_practice_queue WHERE id=?').get(queueId).test_id;
        itemId = item.id;
      } else {
        // Create and finish atomically: opening or cancelling never reserves a group.
        const test = this.tests.insert({ child_id: childId, language, skill, mode, audio_accent, books: item.source_books,
          scope_filter: 'all', order_mode: 'ordered', title: `单项加练 · ${item.text} · ${skill === 'recognize' ? '认读' : language === 'en' ? '默写' : '书写'}`,
          created_by: actor.role }, [item]);
        testId = test.id;
        itemId = this.db.prepare('SELECT id FROM word_test_items WHERE test_id=?').get(testId).id;
        this.db.prepare('INSERT INTO word_practice_sessions(test_id) VALUES (?)').run(testId);
        if (status === 'pending') this.db.prepare('UPDATE word_practice_queue SET test_id=? WHERE id=?').run(testId, queueId);
      }
      return this.tests.answer(testId, itemId, { request_id: generateId(), result, grade, typed_answer }, actor, { standalone: !grouped });
    }, id => {
      const item = this.db.prepare('SELECT test_id FROM word_test_items WHERE id=?').get(id);
      return item ? this.tests.answerReply(item.test_id, id, actor) : null;
    }))();
  }
  answered(testId, itemId, actor, { standalone = false } = {}) {
    const session = this.db.prepare('SELECT * FROM word_practice_sessions WHERE test_id = ?').get(testId);
    if (!session) return;
    const { test, item } = this.tests.item(testId, itemId, actor), today = getTodayDate();
    // Freeze the required list before changing any memory state.
    this.study.ensureScheduled(test.child_id);
    const day = this.db.prepare('SELECT * FROM word_study_days WHERE child_id = ? AND language = ? AND skill = ? AND date = ?').get(test.child_id, test.language, test.skill, today);
    const entry = this.entries.entry(item.character_id || item.english_word_id, test.language);
    if (entry && entry.child_id === test.child_id && (entry.char || entry.word) === item.text) {
      const col = test.language === 'zh' ? 'character_id' : 'english_word_id';
      const state = this.db.prepare(`SELECT next_due_date,last_review_date FROM word_study_states WHERE ${col} = ? AND skill = ?`).get(entry.id, test.skill);
      const reserved = day && this.db.prepare(`SELECT 1 FROM word_study_items i JOIN word_study_batches b ON b.id=i.batch_id WHERE b.day_id=? AND i.${col}=?`).get(day.id, entry.id);
      const returnedRetake=this.db.prepare(`SELECT 1 FROM word_practice_returns r JOIN word_practice_queue q ON q.id=r.queue_id
        JOIN word_tests source ON source.id=r.source_test_id WHERE q.test_id=? AND COALESCE(q.character_id,q.english_word_id)=?
        AND source.parent_test_id IS NOT NULL`).get(testId,item.source_id);
      if (!standalone && day && !test.parent_test_id && !returnedRetake && state?.last_review_date !== today && !reserved &&
          this.study.pool(day, today, day.created_at).scope_items.some(row => row.id === entry.id)) {
        this.db.prepare('UPDATE word_practice_sessions SET eligible_date=? WHERE test_id=?').run(today, testId);
      }
      const result = test.mode === 'parent_dictation' ? item.grade === 'fluent' ? 'good' : item.grade === 'unknown' ? 'again' : 'hinted' : item.result === 'correct' ? 'good' : 'again';
      recordWordMemory(this.db, { ...item, child_id: test.child_id, language: test.language, skill: test.skill,
        is_early: Boolean(state && state.next_due_date > today) }, result, today, true);
    }
    if (test.status !== 'completed' || session.completed_at) return;
    const eligibleDate = this.db.prepare('SELECT eligible_date FROM word_practice_sessions WHERE test_id=?').get(testId).eligible_date;
    const points = day && !test.parent_test_id && eligibleDate === today && this.study.describeDay(day.id).base_done && this.study.extraRewardCount(day.id) < day.extra_reward_limit ? day.extra_points : 0;
    const now = new Date().toISOString(), logId = generateId();
    this.db.prepare('INSERT INTO point_logs(id,child_id,points,earned_at,activity_date,activity_title) VALUES (?,?,?,?,?,?)')
      .run(logId, test.child_id, points, now, today, test.title);
    this.db.prepare('UPDATE word_practice_sessions SET points=?,earned_date=?,completed_at=?,reward_day_id=?,point_log_id=? WHERE test_id=?')
      .run(points, today, test.completed_at, day?.id || null, logId, testId);
    this.study.rewardsService?.checkAndUnlockBadges(test.child_id);
  }
}
module.exports = WordPracticeService;
