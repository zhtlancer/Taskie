export function filterPracticeItems(items, date, { skill='all', age='all', status='all' } = {}) {
  return items.filter(item => (skill === 'all' || item.skill === skill) && (status === 'all' || item.status === status) &&
    (age === 'all' || (age === 'carry' ? item.queued_date < date && item.status !== 'completed' : item.queued_date === date)));
}
export const selectablePracticeIds = items => items.filter(item => item.status === 'pending' && !item.test_id).map(item => item.id);
