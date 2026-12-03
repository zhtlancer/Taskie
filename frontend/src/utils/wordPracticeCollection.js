export const practiceReasons = [
  { key:'needs_write', label:'不会写' }, { key:'fix_strokes', label:'笔画不对' },
  { key:'fix_pinyin', label:'拼音不对' }, { key:'needs_recognize', label:'不会认读' },
];
export function practiceRows(test) {
  return test.items.map(item => ({ item_id:item.id, selected:['wrong','hinted','again'].includes(item.result), indexes:[-1],
    reasons:[test.skill === 'write' ? 'needs_write' : 'needs_recognize'], skills:[test.skill] }));
}
export function practiceSelections(rows, language) {
  return rows.filter(row => row.selected).flatMap(row => language === 'zh'
    ? row.indexes.map(index => ({ item_id:row.item_id, character_index:index < 0 ? null : index, reasons:[...row.reasons] }))
    : [{ item_id:row.item_id, skills:[...row.skills] }]);
}
export function validPracticeDraftRows(rows, test) {
  return Array.isArray(rows) && rows.length === test.items.length && test.items.every((item, position) => {
    const row = rows[position];
    return row?.item_id === item.id && typeof row.selected === 'boolean' && Array.isArray(row.indexes) && row.indexes.length > 0 &&
      row.indexes.every(index => Number.isSafeInteger(index) && index >= -1 && index < Array.from(item.text).length) &&
      new Set(row.indexes).size === row.indexes.length && !(row.indexes.includes(-1) && row.indexes.length > 1) &&
      Array.isArray(row.reasons) && row.reasons.every(key => practiceReasons.some(reason => reason.key === key)) &&
      Array.isArray(row.skills) && row.skills.every(key => ['recognize','write'].includes(key));
  });
}
export function validPracticeRows(rows, test) {
  return validPracticeDraftRows(rows, test) && rows.every(row => !row.selected || (test.language === 'zh' ? row.reasons.length > 0 : row.skills.length > 0));
}
