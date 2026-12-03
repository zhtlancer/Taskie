export function filterPracticeItems(items, date, { skill='all', age='all', status='all' } = {}) {
  return items.filter(item => (skill === 'all' || item.skill === skill) && (status === 'all' || item.status === status) &&
    (age === 'all' || (age === 'carry' ? item.queued_date < date && item.status !== 'completed' : item.queued_date === date)));
}
export const selectablePracticeIds = items => items.filter(item => item.status === 'pending' && !item.test_id).map(item => item.id);
export function practiceRemovalKey(ids) {
  const text = JSON.stringify([...ids].sort());
  let a = 0x811c9dc5, b = 0x9e3779b1;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return `${ids.length}:${a.toString(36)}:${b.toString(36)}`;
}
