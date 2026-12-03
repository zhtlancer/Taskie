import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testPracticeRows, practiceSelections, validPracticeRows } from '../src/utils/wordTestPractice.js';
test('default collection follows wrong results including prompted/unknown, and permits correct selections', () => {
  const test = { language:'en', skill:'write', items:[
    { id:'a', text:'May', result:'correct', grade:'fluent' }, { id:'b', text:'June', result:'correct', grade:'hesitant' },
    { id:'c', text:'July', result:'wrong', grade:'prompted' }, { id:'d', text:'August', result:'wrong', grade:'unknown' },
  ] };
  const rows = testPracticeRows(test);
  assert.deepEqual(practiceSelections(rows,'en').map(row => row.item_id),['c','d']);
  rows[0].selected = true; rows[0].skills = ['recognize','write'];
  assert.deepEqual(practiceSelections(rows,'en')[0],{ item_id:'a', skills:['recognize','write'] });
  assert.equal(validPracticeRows(rows,test),true);
});
test('Chinese single-character selections preserve positions, skills reasons and strict draft boundaries', () => {
  const test = { language:'zh', skill:'recognize', items:[{ id:'a', text:'学校', result:'wrong' }] };
  const rows = testPracticeRows(test);
  assert.deepEqual(practiceSelections(rows,'zh'),[{ item_id:'a', character_index:null, reasons:['needs_recognize'] }]);
  rows[0].indexes = [0,1]; rows[0].reasons = ['fix_pinyin','fix_strokes'];
  assert.equal(practiceSelections(rows,'zh').length,2); assert.equal(validPracticeRows(rows,test),true);
  for (const indexes of [[-1,0],[2],[-2],[1,1],[]]) assert.equal(validPracticeRows([{ ...rows[0], indexes }],test),false);
  assert.equal(validPracticeRows([{ ...rows[0], reasons:[] }],test),false);
  assert.equal(validPracticeRows([{ ...rows[0], item_id:'another' }],test),false);
});
