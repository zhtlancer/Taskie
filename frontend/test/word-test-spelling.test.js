import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spellingLayout, spellingSlots, spellingAnswer, editSpelling, spellingHint } from '../src/utils/wordTestSpelling.js';
import { compareSpellingAnswer } from '../src/utils/englishWord.js';

test('spelling slots skip fixed spaces, apostrophes, hyphens and punctuation while retaining digits', () => {
  for (const [word, count] of [['stand up', 7], ["don't", 4], ['Ms.', 2], ['mother-in-law', 11], ['a/b2', 3]]) {
    const layout = spellingLayout(word);
    assert.equal(layout.filter(cell => cell.editable).length, count);
    const slots = spellingSlots(word, word);
    assert.equal(spellingAnswer(word, slots), word);
  }
});

test('positional drafts preserve holes and phrase boundaries across refresh without changing case', () => {
  for (const word of ['apple', 'stand up', "don't", 'USA', 'long-word']) {
    const slots = spellingSlots(word);
    slots[1] = 'A';
    const typed = spellingAnswer(word, slots);
    assert.equal(typed.length, word.length);
    assert.deepEqual(spellingSlots(word, typed), slots);
    assert.equal(compareSpellingAnswer(typed, word, true).is_correct, false);
  }
  assert.deepEqual(spellingSlots('May', ' May '), ['M', 'a', 'y'], 'legacy free-input drafts are still readable');
});

test('cell edits support replacement, backspace, delete, arrows, bounds and clear', () => {
  let state = { slots: ['', '', ''], cursor: 0 };
  for (const letter of 'May') state = editSpelling(state.slots, state.cursor, 'letter', letter);
  assert.deepEqual(state, { slots: ['M', 'a', 'y'], cursor: 2 });
  state = editSpelling(state.slots, state.cursor, 'backspace');
  assert.deepEqual(state, { slots: ['M', 'a', ''], cursor: 2 });
  state = editSpelling(state.slots, state.cursor, 'backspace');
  assert.deepEqual(state, { slots: ['M', '', ''], cursor: 1 });
  assert.equal(editSpelling(state.slots, 0, 'left').cursor, 0);
  assert.equal(editSpelling(state.slots, 2, 'right').cursor, 2);
  assert.equal(editSpelling(state.slots, 1, 'home').cursor, 0);
  assert.equal(editSpelling(state.slots, 0, 'end').cursor, 2);
  assert.deepEqual(editSpelling(['a', 'b'], 0, 'delete').slots, ['', 'b']);
  assert.deepEqual(editSpelling(state.slots, 0, 'letter', '中').slots, state.slots);
  assert.deepEqual(editSpelling(state.slots, 2, 'clear'), { slots: ['', '', ''], cursor: 0 });
});

test('self-test hints prefer Chinese and mask the target in English-only or bilingual definitions', () => {
  assert.equal(spellingHint({ text: 'apple', meaning_zh: '苹果', meaning_en: 'an apple is a fruit' }), '苹果');
  assert.equal(spellingHint({ text: 'apple', meaning_en: 'An APPLE is a fruit; pineapple is different.' }), 'An （待填写） is a fruit; pineapple is different.');
  assert.equal(spellingHint({ text: 'stand up', meaning_en: 'Please stand   up now.' }), 'Please （待填写） now.');
  assert.equal(spellingHint({ text: "don't", meaning_en: 'You don’t know.' }), 'You （待填写） know.');
  assert.equal(spellingHint({ text: 'Ms.', meaning_en: 'Ms. is a title.' }), '（待填写） is a title.');
  assert.equal(spellingHint({ text: 'to', meaning_zh: 'to 表示向、到', meaning_en: 'to' }), '（待填写） 表示向、到');
});
