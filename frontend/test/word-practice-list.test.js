import {test} from 'node:test';
import assert from 'node:assert/strict';
import {filterPracticeItems,selectablePracticeIds} from '../src/utils/wordPracticeList.js';
test('skill, actual collected date and state filters compose, while only pending rows may be selected',()=>{
  const rows=[
    {id:'a',skill:'write',queued_date:'2026-12-02',status:'pending',test_id:null},
    {id:'b',skill:'recognize',queued_date:'2026-12-03',status:'pending',test_id:null},
    {id:'c',skill:'write',queued_date:'2026-12-02',status:'in_progress',test_id:'s'},
    {id:'d',skill:'write',queued_date:'2026-12-02',status:'completed',test_id:'s'},
  ];
  assert.deepEqual(filterPracticeItems(rows,'2026-12-03',{age:'carry'}).map(row=>row.id),['a','c']);
  assert.deepEqual(filterPracticeItems(rows,'2026-12-03',{skill:'write',age:'carry',status:'pending'}).map(row=>row.id),['a']);
  assert.deepEqual(filterPracticeItems(rows,'2026-12-03',{age:'today'}).map(row=>row.id),['b']);
  assert.deepEqual(selectablePracticeIds(rows),['a','b']);
  assert.deepEqual(filterPracticeItems(rows,'2026-12-03',{skill:'recognize',age:'carry'}),[]);
});
