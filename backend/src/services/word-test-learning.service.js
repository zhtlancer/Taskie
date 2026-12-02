const { CATEGORIES } = require('./characters.service');
const WordBooksService = require('./word-books.service');
const { formSubmission } = require('../utils/form-submission');
const { getTodayDate, shiftDate } = require('../utils/date');
const fail = (status, message) => ({ status, message });
const REASONS = ['needs_write', 'fix_strokes', 'fix_pinyin', 'needs_recognize'];

// Explicit self-test feedback only: answers, attempts, rewards and today's lists stay intact.
class WordTestLearningService {
  constructor(db, tests, characters, study) { Object.assign(this, { db, tests, characters, study }); }

  mark(testId, itemId, data, actor) {
    return this.db.transaction(() => {
      const test = this.tests.row(testId, actor);
      const item = this.db.prepare('SELECT * FROM word_test_items WHERE test_id = ? AND id = ?').get(testId, itemId);
      if (!item) throw fail(404, '自测题目不存在');
      if (test.language !== 'zh') throw fail(400, '此标记仅用于语文字词');
      const index = data.character_index ?? null;
      const chars = Array.from(item.text);
      if (index !== null && (!Number.isSafeInteger(index) || index < 0 || index >= chars.length)) throw fail(400, '请选择本题中的汉字');
      if (!Array.isArray(data.reasons) || !data.reasons.length || data.reasons.some(key => !REASONS.includes(key))) throw fail(400, '请选择有效的问题标记');
      if (typeof data.request_id !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(data.request_id)) throw fail(400, '缺少有效的标记请求标识');
      const reasons = REASONS.filter(key => data.reasons.includes(key));
      const skills = [...new Set(reasons.map(key => ['needs_write', 'fix_strokes'].includes(key) ? 'write' : 'recognize'))];
      const body = { test_id: testId, item_id: itemId, character_index: index, reasons, request_id: data.request_id };
      const describe = id => {
        const entry = this.characters.getCharacter(id);
        if (!entry || entry.child_id !== test.child_id) return null;
        const plans = this.study.plans(test.child_id, 'zh');
        return { ...entry, skills: skills.map(skill => {
          const plan = plans.find(plan => plan.skill === skill && plan.enabled);
          let scheduled = false;
          if (plan) {
            try {
              const tomorrow = shiftDate(getTodayDate(), 1);
              const date = plan.start_date > tomorrow ? plan.start_date : tomorrow;
              const pool = this.study.pool(plan, date);
              scheduled = Boolean((plan.new_target && pool.fresh.some(row => row.id === id)) ||
                (plan.review_target && [...pool.review, ...pool.early].some(row => row.id === id)));
            } catch (error) { if (![400, 403].includes(error.status)) throw error; }
          }
          return { skill, scheduled };
        }) };
      };
      return formSubmission(this.db, { body, user: actor }, 'word-test-learning', test.child_id, () => {
        const source = item.character_id && this.characters.getCharacter(item.character_id);
        if (!source) throw fail(409, '原字词已被删除，不能从旧自测重新收录，请先核对字词本');
        if (source.child_id !== test.child_id) throw fail(403, '不能标记其他孩子的字词');
        if (source.char !== item.text) throw fail(409, '原字词内容已变化，请重新自测后标记');
        // Freeze unscheduled days before changing classifications or memory deadlines.
        this.study.ensureScheduled(test.child_id);
        let entry = source;
        if (index !== null && chars.length > 1) {
          const existing = this.db.prepare('SELECT id FROM characters WHERE child_id = ? AND char = ?').get(test.child_id, chars[index]);
          entry = existing ? this.characters.getCharacter(existing.id) : this.characters.createCharacter({
            child_id: test.child_id, char: chars[index], pinyin: item.pinyin.split(/\s+/)[index]
          });
          // A derived single character may inherit only this source's still-live snapshot books.
          // No client-supplied book IDs or general child book-management permission are accepted.
          const snapshotIds = JSON.parse(item.source_books_json).map(book => book.id);
          for (const book of source.books.filter(book => snapshotIds.includes(book.id))) {
            if (!entry.books.some(member => member.id === book.id)) new WordBooksService(this.db).add(book.id,
              { character_id: entry.id, pinyin_override: item.pinyin.split(/\s+/)[index] }, { role: 'parent' });
          }
        }
        const next = CATEGORIES.filter(key => key === 'error_prone' || reasons.includes(key) || entry.categories.includes(key));
        this.db.prepare('UPDATE characters SET categories = ?, is_mastered = 0, mastered_at = NULL WHERE id = ?').run(JSON.stringify(next), entry.id);
        for (const skill of skills) {
          // Advance existing reviews, without pretending this mark was a daily study attempt.
          this.db.prepare(`UPDATE word_study_states SET stage = 0, next_due_date = MIN(next_due_date, ?)
            WHERE character_id = ? AND child_id = ? AND skill = ?`)
            .run(shiftDate(getTodayDate(), 1), entry.id, test.child_id, skill);
        }
        return describe(entry.id);
      }, describe);
    })();
  }
}
module.exports = WordTestLearningService;
