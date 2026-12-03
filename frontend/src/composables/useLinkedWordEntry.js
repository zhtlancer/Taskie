import { onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';

// Consume a detail link only after the destination's own scoped list has refreshed
// for this link. Use the full list so the user's current book/search filters cannot hide it.
export function useLinkedWordEntry({ childId, language, entries, ready, loading, error, open, missing, refresh }) {
  const route = useRoute(), router = useRouter();
  const mounted = ref(false);
  let initialPath = route.query.entry ? route.fullPath : '';
  let handledPath = '', refreshedPath = '';
  onMounted(() => { mounted.value = true; });
  watch(() => [mounted.value, route.fullPath, childId(), language(), entries(), ready(), loading(), error()], () => {
    const id = route.query.entry;
    if (route.fullPath !== initialPath) initialPath = '';
    if (!id) { handledPath = ''; refreshedPath = ''; return; }
    const lang = route.query.lang === 'en' || route.query.language === 'en' ? 'en' : 'zh';
    if (!mounted.value || typeof id !== 'string' || id.length > 100 || route.params.id !== childId() ||
        lang !== language() || handledPath === route.fullPath) return;
    if (refresh && refreshedPath !== route.fullPath) {
      refreshedPath = route.fullPath;
      // An initial mount with ?entry= already started a fresh fetch in onMounted;
      // an in-flight read from before a same-page link must be superseded by a new refresh.
      if (loading() && route.fullPath === initialPath) return;
      refresh();
      return;
    }
    if (loading() || !ready() || error()) return;
    handledPath = route.fullPath;
    const entry = entries().find(item => item.id === id);
    if (entry) open(entry);
    else missing();
    const query = { ...route.query };
    delete query.entry;
    router.replace({ path: route.path, query, hash: route.hash }).catch(() => {});
  }, { flush: 'post' });
}
