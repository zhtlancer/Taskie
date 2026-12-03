import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

// Consume a detail link only after the destination's own scoped list has loaded.
// Use the full list so the user's current book/search filters cannot hide it.
export function useLinkedWordEntry({ childId, language, entries, ready, loading, error, open, missing }) {
  const route = useRoute(), router = useRouter();
  const mounted = ref(false);
  let handledPath = '';
  onMounted(() => { mounted.value = true; });
  watch(() => [mounted.value, route.fullPath, childId(), language(), entries(), ready(), loading(), error()], () => {
    const id = route.query.entry;
    if (!id) { handledPath = ''; return; }
    const lang = route.query.lang === 'en' || route.query.language === 'en' ? 'en' : 'zh';
    if (!mounted.value || typeof id !== 'string' || id.length > 100 || route.params.id !== childId() ||
        lang !== language() || !ready() || loading() || error() || handledPath === route.fullPath) return;
    handledPath = route.fullPath;
    const entry = entries().find(item => item.id === id);
    if (entry) open(entry);
    else missing();
    const query = { ...route.query };
    delete query.entry;
    router.replace({ path: route.path, query, hash: route.hash }).catch(() => {});
  }, { flush: 'post' });
}
