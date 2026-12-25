import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupPracticeRows,lookupPracticeSelections,validLookupPracticeRows,lookupPracticeBatchSize } from '../src/utils/lookupPractice.js';
import { practiceRemovalKey } from '../src/utils/wordPracticeList.js';
const entries=[{language:'zh',id:'zh',text:'春天'},{language:'en',id:'upper',text:'May'},{language:'en',id:'lower',text:'may'}];
test('lookup collection choices map Chinese reasons to unique skills and preserve source identity/case',()=>{
  const rows=lookupPracticeRows(entries);rows[0].reasons=['needs_write','fix_strokes','fix_pinyin'];rows[1].selected=false;rows[1].skills=[];
  assert.equal(validLookupPracticeRows(rows,entries),true);
  assert.deepEqual(lookupPracticeSelections(rows,entries),[
    {language:'zh',entry_id:'zh',expected_text:'春天',skills:['recognize','write']},
    {language:'en',entry_id:'lower',expected_text:'may',skills:['recognize','write']}
  ]);
  rows[0].reasons=[];assert.equal(validLookupPracticeRows(rows,entries),false);assert.equal(validLookupPracticeRows(rows,entries,true),true);
  rows[0].selected=false;assert.equal(validLookupPracticeRows(rows,entries),true);
  rows[2].skills=['unknown'];assert.equal(validLookupPracticeRows(rows,entries,true),false);
  assert.equal(validLookupPracticeRows(rows.slice(1),entries,true),false);
  const reordered=lookupPracticeRows(entries);[reordered[0],reordered[1]]=[reordered[1],reordered[0]];
  assert.equal(validLookupPracticeRows(reordered,entries,true),false);
});
test('100-word batches keep full identity and uncertain exact-body drafts within local storage limits',()=>{
  const entries=Array.from({length:lookupPracticeBatchSize},(_,i)=>({language:'en',id:`12345678-1234-1234-1234-${String(i).padStart(12,'0')}`,text:'w'.repeat(80)}));
  const rows=lookupPracticeRows(entries),body={selections:lookupPracticeSelections(rows,entries),expected_revision:'a'.repeat(64),skip_invalid:false};
  const payload={form:{entries,rows,skip_invalid:false}},attempt={request_id:'a'.repeat(36),body};
  assert.ok(JSON.stringify({payload,attempt}).length<49000);
  assert.ok(practiceRemovalKey([JSON.stringify(entries)]).length<32);
});
