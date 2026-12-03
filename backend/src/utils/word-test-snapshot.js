const { reading } = require('../services/character-imports.service');
const { normalizeAudioRefs } = require('./english-audio');

// A practice session always uses the spelling, meaning and audio frozen at its start.
function wordTestSnapshot(row, language, pinyin = row.pinyin, sourceBooks = []) {
  const zh = language === 'zh';
  const snapshot = {
    language, source_id: row.id, character_id: zh ? row.id : null, english_word_id: zh ? null : row.id,
    text: zh ? row.char : row.word, pinyin: null, phonetic: null, meaning_zh: null, meaning_en: null,
    strict_case: 0, audio_refs: null, source_books: sourceBooks,
  };
  if (zh) snapshot.pinyin = reading(row.char, pinyin || '').pinyin;
  else {
    if (!row.definition_zh?.trim() && !row.definition_en?.trim()) throw { status: 400, message: `「${row.word}」缺少学习释义，请先补充词条` };
    const senses = Array.isArray(row.senses) ? row.senses : JSON.parse(row.senses || '[]');
    const selected = senses.find(sense => sense.id === row.primary_sense_id);
    const refs = selected?.audio_refs === undefined ? null : normalizeAudioRefs(selected.audio_refs);
    if (refs?.some(ref => ref.headword !== row.word)) throw { status: 400, message: '词条发音来源与当前单词不一致，请先核对' };
    Object.assign(snapshot, { phonetic: refs?.[0]?.phonetic || row.phonetic || row.phonetic_uk || row.phonetic_us || null,
      meaning_zh: row.definition_zh, meaning_en: row.definition_en, strict_case: +Boolean(row.strict_case), audio_refs: refs });
  }
  return snapshot;
}
module.exports = { wordTestSnapshot };
