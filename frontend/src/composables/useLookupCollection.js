import { inject, provide, ref } from 'vue';
import { useAsyncScope } from './useAsyncScope';

const collectionKey = Symbol('lookup-collection');

function createCollection(scope) {
  const entries = ref([]);
  useAsyncScope(scope, () => { entries.value = []; });
  function collect(language, entry) {
    const text = language === 'zh' ? entry?.char : entry?.word;
    if (!entry?.id || !text || !['zh', 'en'].includes(language)) return;
    if (entries.value.some(item => item.language === language && (item.id === entry.id || item.text === text))) return;
    entries.value = [...entries.value, { language, id: entry.id, text }];
  }
  return { entries, collect };
}

// The unified dialog owns the collection so switching language keeps it alive.
// Standalone lookup dialogs keep their own collection for the same open cycle.
export function provideLookupCollection(scope) {
  const collection = createCollection(scope);
  provide(collectionKey, collection);
  return collection;
}

export function useLookupCollection(scope) {
  return inject(collectionKey, null) || createCollection(scope);
}
