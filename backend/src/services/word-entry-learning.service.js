const { CATEGORIES } = require('./characters.service');
const { ENGLISH_CATEGORIES, identityKey } = require('../utils/english-word');
const { getTodayDate, shiftDate } = require('../utils/date');
const { formSubmission } = require('../utils/form-submission');
const fail = (status, message) => ({ status, message });

// Shared by dictionary lookup and explicit feedback from a Chinese self-test.
// Neither reading a status nor reopening a skill creates a study attempt.
class WordEntryLearningService {
  constructor(db, characters, english, study) { Object.assign(this, { db, characters, english, study }); }

  language(language) {
    if (!['zh', 'en'].includes(language)) throw fail(400, '字词语言无效');
    return language;
  }

  entry(id, language) { return language === 'zh' ? this.characters.getCharacter(id) : this.english.getWord(id); }

  find(childId, language, text) {
    this.language(language);
    if (typeof text !== 'string' || text.length > 200) throw fail(400, '查询词条无效');
    const row = language === 'zh'
      ? this.db.prepare('SELECT id FROM characters WHERE child_id = ? AND char = ?').get(childId, text.trim())
      : this.db.prepare('SELECT id FROM english_words WHERE child_id = ? AND identity_key = ?').get(childId, identityKey(text));
    return row ? this.describe(row.id, language) : null;
  }

  skills(entry, language) {
    const col = language === 'zh' ? 'character_id' : 'english_word_id';
    const states = this.db.prepare(`SELECT * FROM word_study_states WHERE child_id = ? AND ${col} = ?`).all(entry.child_id, entry.id);
    const today = getTodayDate(), tomorrow = shiftDate(today, 1);
    const plans = this.study.plans(entry.child_id, language);
    return ['recognize', 'write'].map(skill => {
      const state = states.find(row => row.skill === skill), plan = plans.find(row => row.skill === skill);
      let planStatus = 'disabled';
      if (plan?.enabled) {
        const date = plan.start_date > tomorrow ? plan.start_date : tomorrow;
        try {
          const pool = this.study.pool(plan, date);
          const eligible = pool.scope_items.some(row => row.id === entry.id);
          planStatus = !eligible ? (language === 'en' && !entry.definition_zh?.trim() && !entry.definition_en?.trim() ? 'no_definition' : 'outside_scope')
            : !(state ? plan.review_target : plan.new_target) ? (state ? 'no_review_target' : 'no_new_target') : 'eligible';
        } catch (error) {
          if (![400, 403].includes(error.status)) throw error;
          planStatus = 'outside_scope';
        }
      }
      return { skill, status: !state ? 'unlearned' : state.next_due_date <= today && state.last_review_date !== today ? 'due' : 'learning',
        stage: state?.stage ?? null, last_review_date: state?.last_review_date ?? null, next_due_date: state?.next_due_date ?? null,
        plan_status: planStatus, scheduled: planStatus === 'eligible' };
    });
  }

  describe(id, language) {
    const entry = this.entry(id, language);
    return entry ? { ...entry, language, skills: this.skills(entry, language) } : null;
  }

  reopen(entry, language, skills) {
    const table = language === 'zh' ? 'characters' : 'english_words', col = language === 'zh' ? 'character_id' : 'english_word_id';
    this.db.prepare(`UPDATE ${table} SET is_mastered = 0, mastered_at = NULL${language === 'en' ? ', version = version + 1' : ''} WHERE id = ?`).run(entry.id);
    for (const skill of skills) this.db.prepare(`UPDATE word_study_states SET stage = 0, next_due_date = MIN(next_due_date, ?)
      WHERE ${col} = ? AND child_id = ? AND skill = ?`).run(shiftDate(getTodayDate(), 1), entry.id, entry.child_id, skill);
  }

  save(childId, language, id, data, actor) {
    this.language(language);
    const existing = this.entry(id, language);
    if (!existing) throw fail(404, '字词已被移出，请重新查询');
    if (existing.child_id !== childId) throw fail(403, '不能操作其他孩子的字词');
    if (!['categories', 'relearn'].includes(data.action)) throw fail(400, '字词操作无效');
    if (typeof data.request_id !== 'string' || !/^[a-zA-Z0-9_-]{8,100}$/.test(data.request_id)) throw fail(400, '缺少有效的提交标识');
    const allowed = language === 'zh' ? CATEGORIES : ENGLISH_CATEGORIES;
    if (!Array.isArray(data.categories) || data.categories.some(key => !allowed.includes(key)) ||
      !Array.isArray(data.expected_categories) || data.expected_categories.some(key => !allowed.includes(key))) throw fail(400, '要求标记无效');
    if (data.action === 'relearn' && (!Array.isArray(data.skills) || !data.skills.length || data.skills.some(skill => !['recognize', 'write'].includes(skill)))) throw fail(400, '请选择需要重新学习的技能');
    return this.db.transaction(() => formSubmission(this.db, { body: { ...data, language, entry_id: id }, user: actor },
      `word-entry-learning-${language}`, childId, () => {
        const sameCategories = JSON.stringify(allowed.filter(key => existing.categories.includes(key))) === JSON.stringify(allowed.filter(key => data.expected_categories.includes(key)));
        if (!sameCategories || data.expected_text !== (existing.char ?? existing.word) || (language === 'en' && data.expected_version !== existing.version)) {
          throw fail(409, '词条已有新修改，请关闭本窗口、重新读取后再操作。当前草稿已保留。');
        }
        if (actor.role !== 'parent' && existing.categories.some(key => !data.categories.includes(key))) throw fail(403, '只有家长可以移除已有要求标记');
        // Freeze existing days before modifying classifications or memory deadlines.
        this.study.ensureScheduled(childId);
        if (language === 'zh') this.characters.setCategories(id, data.categories, actor);
        else this.english.setCategories(id, data.categories, { ...actor, expected_version: existing.version });
        if (data.action === 'relearn') this.reopen(existing, language, [...new Set(data.skills)]);
        return this.describe(id, language);
      }, recordId => this.describe(recordId, language)))();
  }
}
module.exports = WordEntryLearningService;
