const { CATEGORIES } = require('./characters.service');
const WordBooksService = require('./word-books.service');
const { formSubmission } = require('../utils/form-submission');
const { parsePinyinInput } = require('../utils/pinyin-input');
const fail = (status, message) => ({ status, message });
const REASONS = ['needs_write', 'fix_strokes', 'fix_pinyin', 'needs_recognize'];

// Explicit self-test feedback only: answers, attempts, rewards and today's lists stay intact.
class WordTestLearningService {
  constructor(db, tests, characters, study) { Object.assign(this, { db, tests, characters, study }); }

  // Resolve only a live, unchanged source. Collection shares derivation without reopening memory.
  target(test, item, index = null) {
    const chars = Array.from(item.text);
    if (index !== null && (!Number.isSafeInteger(index) || index < 0 || index >= chars.length)) throw fail(400, '请选择本题中的汉字');
    const source = item.character_id && this.characters.getCharacter(item.character_id);
    if (!source) throw fail(409, '原字词已被删除，不能从旧练习重新收录，请先核对字词本');
    if (source.child_id !== test.child_id) throw fail(403, '不能标记其他孩子的字词');
    if (source.char !== item.text) throw fail(409, '原字词内容已变化，请重新核对字词后操作');
    let entry = source;
    if (index !== null && chars.length > 1) {
      if (typeof item.pinyin !== 'string' || !item.pinyin.trim()) throw fail(400, '这份旧清单未保存完整拼音，请重新查字确认读音后收集单字');
      const pinyin = parsePinyinInput(item.pinyin, item.text).split(/\s+/)[index];
      const existing = this.db.prepare('SELECT id FROM characters WHERE child_id = ? AND char = ?').get(test.child_id, chars[index]);
      entry = existing ? this.characters.getCharacter(existing.id) : this.characters.createCharacter({
        child_id: test.child_id, char: chars[index], pinyin
      });
      const snapshotIds = JSON.parse(item.source_books_json).map(book => book.id);
      for (const book of source.books.filter(book => snapshotIds.includes(book.id))) {
        if (!entry.books.some(member => member.id === book.id)) new WordBooksService(this.db).add(book.id,
          { character_id: entry.id, pinyin_override: pinyin }, { role: 'parent' });
      }
    }
    return entry;
  }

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
        const progress = this.entries.skills(entry, 'zh');
        return { ...entry, skills: skills.map(skill => ({ skill, scheduled: progress.find(row => row.skill === skill).scheduled })) };
      };
      return formSubmission(this.db, { body, user: actor }, 'word-test-learning', test.child_id, () => {
        // Freeze unscheduled days before changing classifications or memory deadlines.
        this.study.ensureScheduled(test.child_id);
        const entry = this.target(test, item, index);
        const next = CATEGORIES.filter(key => key === 'error_prone' || reasons.includes(key) || entry.categories.includes(key));
        this.db.prepare('UPDATE characters SET categories = ? WHERE id = ?').run(JSON.stringify(next), entry.id);
        this.entries.reopen(entry, 'zh', skills);
        return describe(entry.id);
      }, describe);
    })();
  }
}
module.exports = WordTestLearningService;
