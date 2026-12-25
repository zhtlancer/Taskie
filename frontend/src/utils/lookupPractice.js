import { practiceReasons } from './wordPracticeCollection.js';
export const lookupPracticeBatchSize = 100;
export const lookupPracticeRows = entries => entries.map((_,position) => ({ position, selected:true, reasons:['needs_write','needs_recognize'], skills:['recognize','write'] }));
export function validLookupPracticeRows(rows, entries, draft = false) {
  return Array.isArray(rows) && rows.length === entries.length && rows.every((row,index) =>
    row && row.position === index && typeof row.selected === 'boolean' && Array.isArray(row.reasons) && row.reasons.every(key => practiceReasons.some(reason => reason.key === key)) &&
    Array.isArray(row.skills) && row.skills.every(key => ['recognize','write'].includes(key)) &&
    (draft || !row.selected || (entries[index].language === 'zh' ? row.reasons.length : row.skills.length) > 0));
}
export function lookupPracticeSelections(rows, entries) {
  return rows.flatMap((row,index) => {
    const entry = entries[index];
    const skills = entry.language === 'zh' ? ['recognize','write'].filter(skill => row.reasons.some(key =>
      (skill === 'write' ? ['needs_write','fix_strokes'] : ['fix_pinyin','needs_recognize']).includes(key))) : [...row.skills];
    return row.selected ? [{ language:entry.language, entry_id:entry.id, expected_text:entry.text, skills }] : [];
  });
}
