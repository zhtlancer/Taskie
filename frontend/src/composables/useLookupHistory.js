import { ref, watch, onMounted, onBeforeUnmount } from 'vue';
import { lookupHistoryKey, readLookupHistory, writeLookupHistory, prependLookupHistory } from '../utils/lookupHistory.js';

const changedEvent = 'taskie:lookup-history-changed';
export function useLookupHistory(childId) {
  const entries = ref([]), notice = ref('');
  function load() { entries.value = readLookupHistory(childId()); notice.value = ''; }
  watch(childId, load, { immediate: true, flush: 'sync' });
  function remember(text) {
    const latest = readLookupHistory(childId());
    // An empty stored list can mean another window just cleared it. Never revive
    // our older in-memory list while that window's storage event is still queued.
    entries.value = prependLookupHistory(latest, text);
    const saved = writeLookupHistory(childId(), entries.value);
    notice.value = saved ? '' : '浏览器未能保存查询记录，当前窗口仍可继续使用。';
    if (saved) window.dispatchEvent(new CustomEvent(changedEvent, { detail: { childId: childId() } }));
  }
  function clear(language) {
    const remaining = language ? readLookupHistory(childId()).filter(item => item.language !== language) : [];
    if (!writeLookupHistory(childId(), remaining)) { notice.value = '未能清空查询记录，请检查浏览器存储设置后重试。'; return; }
    entries.value = remaining; notice.value = '';
    window.dispatchEvent(new CustomEvent(changedEvent, { detail: { childId: childId() } }));
  }
  const changed = event => { if (event.detail?.childId === childId()) load(); };
  const stored = event => { if (event.key === null || event.key === lookupHistoryKey(childId())) load(); };
  onMounted(() => { window.addEventListener(changedEvent, changed); window.addEventListener('storage', stored); });
  onBeforeUnmount(() => { window.removeEventListener(changedEvent, changed); window.removeEventListener('storage', stored); });
  return { entries, notice, remember, clear };
}
