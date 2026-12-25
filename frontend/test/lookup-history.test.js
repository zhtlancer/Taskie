import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lookupHistoryKey, readLookupHistory, writeLookupHistory, prependLookupHistory, normalizeLookupHistory } from '../src/utils/lookupHistory.js';

function storage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) };
}
test('recent queries mix both languages, normalize whitespace/punctuation, preserve case and move duplicates to the front', () => {
  let rows = [];
  for (const text of ['春 天', 'May', 'may', 'don’t', 'look   after', ' 春天 ']) rows = prependLookupHistory(rows, text);
  assert.deepEqual(rows, [
    { language: 'zh', text: '春天' }, { language: 'en', text: 'look after' }, { language: 'en', text: "don't" },
    { language: 'en', text: 'may' }, { language: 'en', text: 'May' }
  ]);
  for (const invalid of ['', null, '春apple', '123', 'a'.repeat(81)]) assert.deepEqual(prependLookupHistory(rows, invalid), rows);
});
test('history is bounded to the latest 20 entries and round-trips without leaking across children', () => {
  const store = storage();
  let rows = [];
  for (let i = 0; i < 30; i++) rows = prependLookupHistory(rows, `word${i}`);
  assert.equal(rows.length, 20);
  assert.equal(rows[0].text, 'word29'); assert.equal(rows.at(-1).text, 'word10');
  assert.equal(writeLookupHistory('child-a', rows, store), true);
  assert.deepEqual(readLookupHistory('child-a', store), rows);
  assert.deepEqual(readLookupHistory('child-b', store), []);
  writeLookupHistory('child-b', [{ language: 'zh', text: '学习' }], store);
  writeLookupHistory('child-a', [], store);
  assert.deepEqual(readLookupHistory('child-a', store), []);
  assert.deepEqual(readLookupHistory('child-b', store), [{ language: 'zh', text: '学习' }]);
});
test('malformed, excessive, mismatched or invalid stored rows are ignored; storage failures never break lookup', () => {
  const store = storage(), key = lookupHistoryKey('child');
  for (const raw of ['bad json', '{}', 'x'.repeat(17000)]) {
    store.setItem(key, raw); assert.deepEqual(readLookupHistory('child', store), []);
  }
  assert.deepEqual(normalizeLookupHistory([null, { language: 'en', text: '学' }, { language: 'zh', text: '<script>' },
    { language: 'zh', text: '学' }, { language: 'zh', text: '学' }]), [{ language: 'zh', text: '学' }]);
  const denied = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('full'); }, removeItem() { throw new Error('denied'); } };
  assert.deepEqual(readLookupHistory('child', denied), []);
  assert.equal(writeLookupHistory('child', [{ language: 'zh', text: '学' }], denied), false);
  assert.equal(writeLookupHistory('child', [], denied), false);
  assert.equal(lookupHistoryKey(''), null);
  assert.equal(lookupHistoryKey(null), null);
});
