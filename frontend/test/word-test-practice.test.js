import { test } from 'node:test';
import assert from 'node:assert/strict';
import { practiceRows, practiceSelections, validPracticeDraftRows, validPracticeRows } from '../src/utils/wordPracticeCollection.js';
test('default collection follows wrong results including prompted/unknown, and permits correct selections', () => {
  const test = { language:'en', skill:'write', items:[
    { id:'a', text:'May', result:'correct', grade:'fluent' }, { id:'b', text:'June', result:'correct', grade:'hesitant' },
    { id:'c', text:'July', result:'wrong', grade:'prompted' }, { id:'d', text:'August', result:'wrong', grade:'unknown' },
  ] };
  const rows = practiceRows(test);
  assert.deepEqual(practiceSelections(rows,'en').map(row => row.item_id),['c','d']);
  rows[0].selected = true; rows[0].skills = ['recognize','write'];
  assert.deepEqual(practiceSelections(rows,'en')[0],{ item_id:'a', skills:['recognize','write'] });
  assert.equal(validPracticeRows(rows,test),true);
  // Unselected rows with cleared skills must not block submitting other selected rows.
  rows[1].skills = [];
  assert.equal(validPracticeRows(rows,test),true);
  // Selected English rows with empty skills stay restorable as mid-edit drafts but cannot submit.
  rows[0].skills = [];
  assert.equal(validPracticeDraftRows(rows,test),true);
  assert.equal(validPracticeRows(rows,test),false);
});
test('Chinese single-character selections preserve positions, skills reasons and strict draft boundaries', () => {
  const test = { language:'zh', skill:'recognize', items:[{ id:'a', text:'学校', result:'wrong' }, { id:'b', text:'云', result:'correct' }] };
  const rows = practiceRows(test);
  assert.deepEqual(practiceSelections(rows,'zh'),[{ item_id:'a', character_index:null, reasons:['needs_recognize'] }]);
  rows[0].indexes = [0,1]; rows[0].reasons = ['fix_pinyin','fix_strokes'];
  assert.equal(practiceSelections(rows,'zh').length,2); assert.equal(validPracticeRows(rows,test),true);
  for (const indexes of [[-1,0],[2],[-2],[1,1],[]]) assert.equal(validPracticeRows([{ ...rows[0], indexes }, rows[1]],test),false);
  assert.equal(validPracticeDraftRows([{ ...rows[0], reasons:[] }, rows[1]],test),true);
  assert.equal(validPracticeRows([{ ...rows[0], reasons:[] }, rows[1]],test),false);
  // Clearing reasons on an unselected row must not block another selected row.
  assert.equal(validPracticeRows([{ ...rows[0], selected:false, reasons:[] }, { ...rows[1], selected:true }],test),true);
  // Reordered drafts must be rejected so UI positional rendering never mismatches row.item_id.
  assert.equal(validPracticeDraftRows([rows[1], rows[0]],test),false);
  assert.equal(validPracticeRows([rows[1], rows[0]],test),false);
  assert.equal(validPracticeRows([{ ...rows[0], item_id:'another' }, rows[1]],test),false);
});
test('daily learning defaults include hinted and again but leave good results optional', () => {
  const record = { skill:'recognize', language:'zh', items:[
    { id:'a',text:'学校',result:'hinted' }, { id:'b',text:'云',result:'again' }, { id:'c',text:'山',result:'good' },
  ] };
  const rows=practiceRows(record);
  assert.deepEqual(rows.map(row=>row.selected),[true,true,false]);
  assert.deepEqual(practiceSelections(rows,'zh').map(row=>row.item_id),['a','b']);
  assert.equal(validPracticeRows(rows,record),true);
});
