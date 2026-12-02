import { normalizeWordDisplay } from './englishWord.js';

export const isSpellingLetter = char => /^[a-z0-9]$/i.test(char);

export function spellingLayout(word) {
  let slot = 0;
  return Array.from(word).map((char, index) => ({
    index, char, editable: isSpellingLetter(char), slot: isSpellingLetter(char) ? slot++ : -1,
  }));
}

export function spellingSlots(word, typed = '') {
  const layout = spellingLayout(word);
  // New drafts are positional strings: an empty letter is a literal space.
  // Keep the original positions instead of collapsing the gaps on restoration.
  if (typed.length === word.length && layout.every(cell => cell.editable || typed[cell.index] === cell.char)) {
    return layout.filter(cell => cell.editable).map(cell => isSpellingLetter(typed[cell.index]) ? typed[cell.index] : '');
  }
  const letters = Array.from(normalizeWordDisplay(typed)).filter(isSpellingLetter);
  return layout.filter(cell => cell.editable).map((_, index) => letters[index] || '');
}

export function spellingAnswer(word, slots) {
  return spellingLayout(word).map(cell => cell.editable ? slots[cell.slot] || ' ' : cell.char).join('');
}

export function spellingHint(item) {
  const hint = item.meaning_zh?.trim() || item.meaning_en?.trim() || '';
  const escaped = normalizeWordDisplay(item.text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+');
  return normalizeWordDisplay(hint).replace(new RegExp(`(?<![a-z0-9])${escaped}(?![a-z0-9])`, 'gi'), '（待填写）');
}

export function editSpelling(slots, cursor, action, value = '') {
  const next = [...slots], last = Math.max(0, next.length - 1);
  const position = Math.max(0, Math.min(last, cursor));
  if (action === 'clear') return { slots: next.map(() => ''), cursor: 0 };
  if (action === 'left') return { slots: next, cursor: Math.max(0, position - 1) };
  if (action === 'right') return { slots: next, cursor: Math.min(last, position + 1) };
  if (action === 'home') return { slots: next, cursor: 0 };
  if (action === 'end') return { slots: next, cursor: last };
  if (action === 'delete') next[position] = '';
  if (action === 'backspace') {
    const target = next[position] ? position : Math.max(0, position - 1);
    next[target] = '';
    return { slots: next, cursor: target };
  }
  if (action === 'letter' && isSpellingLetter(value) && next.length) {
    next[position] = value;
    return { slots: next, cursor: Math.min(last, position + 1) };
  }
  return { slots: next, cursor: position };
}
