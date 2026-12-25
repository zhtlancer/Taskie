import { lookupQuery } from './lookupQuery.js';

export const LOOKUP_HISTORY_LIMIT = 20;
export function lookupHistoryKey(childId) {
  return typeof childId === 'string' && childId.trim() && childId.length <= 200
    ? `taskie_lookup_history_v1_${encodeURIComponent(childId)}` : null;
}
export function normalizeLookupHistory(rows) {
  if (!Array.isArray(rows)) return [];
  const result = [], seen = new Set();
  for (const row of rows.slice(0, 200)) {
    if (!row || typeof row.text !== 'string') continue;
    const item = lookupQuery(row.text);
    if (item.error || item.language !== row.language) continue;
    const key = `${item.language}:${item.text}`;
    if (seen.has(key)) continue;
    seen.add(key); result.push({ language: item.language, text: item.text });
    if (result.length === LOOKUP_HISTORY_LIMIT) break;
  }
  return result;
}
function browserStorage() { try { return globalThis.localStorage; } catch { return null; } }
export function readLookupHistory(childId, storage = browserStorage()) {
  const key = lookupHistoryKey(childId);
  if (!key) return [];
  try {
    const raw = storage?.getItem(key);
    return raw && raw.length <= 16384 ? normalizeLookupHistory(JSON.parse(raw)) : [];
  } catch { return []; }
}
export function writeLookupHistory(childId, rows, storage = browserStorage()) {
  const key = lookupHistoryKey(childId);
  if (!key || !storage) return false;
  try {
    const entries = normalizeLookupHistory(rows);
    if (entries.length) storage.setItem(key, JSON.stringify(entries));
    else storage.removeItem(key);
    return true;
  } catch { return false; }
}
export function prependLookupHistory(rows, raw) {
  const item = lookupQuery(raw);
  return item.error ? normalizeLookupHistory(rows) : normalizeLookupHistory([item, ...rows]);
}
