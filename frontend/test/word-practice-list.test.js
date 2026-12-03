import {test} from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {filterPracticeItems,selectablePracticeIds,practiceRemovalKey} from '../src/utils/wordPracticeList.js';
import {formDraftStore,formDraftScope} from '../src/utils/formDrafts.js';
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
test('practiceRemovalKey stays compact for 400-item removal drafts and fits inside formDraftStore limits',()=>{
  const ids=Array.from({length:400},()=>crypto.randomUUID());
  const key=practiceRemovalKey(ids);
  assert.equal(key,practiceRemovalKey([...ids].reverse()));
  assert.notEqual(key,practiceRemovalKey(ids.slice(0,399)));
  assert.ok(key.length<32);
  const map=new Map();
  const storage={get length(){return map.size;},key:i=>[...map.keys()][i],getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)};
  const store=formDraftStore(()=>storage);
  const token=`h.${Buffer.from(JSON.stringify({role:'parent',epoch:'e1'})).toString('base64url')}.s`;
  const scope=formDraftScope(token,'gen-1',{kind:'word-practice-remove-zh',child_id:'child-1',record_id:key});
  const sorted=[...ids].sort();
  store.save(scope,{form:{ids:sorted}},null,{request_id:'remove-400-items-1',body:{ids:sorted}});
  const [storedKey]=map.keys();
  assert.ok(storedKey.length<300);
  assert.deepEqual(store.read(scope).attempt.body.ids,sorted);
});
