<template>
  <UiDialog :title="taskId ? '分次学习' : '分次做作业'" :busy="busy" wide @close="$emit('close')">
    <div class="space-y-4">
      <p v-if="error" role="alert" class="bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 rounded-xl p-3 text-sm">{{ error }}</p>
      <p v-if="notice" role="status" class="bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 rounded-xl p-3 text-sm">{{ notice }}</p>
      <p v-if="!study" class="text-slate-400">正在加载学习记录…</p>
      <template v-else>
        <p class="whitespace-pre-line text-sm font-bold">{{ study.record.content ? `${study.record.subject}：${study.record.content}` : study.record.recurring_title || study.record.subject }}</p>
        <p class="text-xs text-slate-500 dark:text-slate-400">{{ taskId ? '任务' : '作业' }}截止 {{ study.record.task.due_date }} · 已保存累计 {{ formatDuration(study.total_seconds) }} · {{ study.sessions.length }} 次学习</p>
        <p v-if="study.record.task.expected_minutes" class="text-xs text-slate-500 dark:text-slate-400">整项任务预计 {{ study.record.task.expected_minutes }} 分钟<span v-if="pace"> · {{ pace.text }}</span></p>
        <p v-if="study.legacy_seconds" class="text-xs text-slate-400">其中旧累计用时 {{ formatDuration(study.legacy_seconds) }}，没有分次明细，不重新分配到每天。</p>
        <div v-if="asParent && study.legacy_available" class="rounded-xl border p-3 space-y-2 text-sm">
          <button v-if="!legacyEdit" type="button" :disabled="busy" class="min-h-[44px] text-indigo-600 dark:text-indigo-300 disabled:opacity-50" @click="openLegacy">更正旧累计用时</button>
          <form v-if="legacyEdit" class="space-y-3" @submit.prevent="saveLegacy">
            <p class="text-xs text-slate-500 dark:text-slate-400">当前旧累计 {{ formatDuration(study.legacy_seconds) }}。仅更正旧累计，不修改分次学习、积分或完成状态；允许归零。</p>
            <StudyDurationInput v-model="legacyEdit.minutes" :original-seconds="legacyEdit.expected" label="旧累计用时" :disabled="busy" />
            <label class="block">更正原因<textarea v-model="legacyEdit.reason" maxlength="500" required :disabled="busy" rows="2" class="mt-1 w-full rounded-xl border p-3" /></label>
            <button :disabled="busy || legacySeconds === null" class="rounded-xl bg-indigo-600 px-4 py-3 text-white disabled:opacity-50">保存旧累计更正</button>
            <button type="button" :disabled="busy" class="px-4 py-3" @click="legacyEdit = null">取消</button>
          </form>
          <details v-if="study.legacy_corrections?.length">
            <summary class="min-h-[44px] cursor-pointer py-3">旧累计更正记录（{{ study.legacy_corrections.length }}）</summary>
            <article v-for="(entry, index) in study.legacy_corrections" :key="index" class="border-t py-2 space-y-1">
              <p>{{ dateOf(entry.created_at) }} {{ businessClock(Date.parse(entry.created_at), calendar.timeZone) }} · 家长 · {{ formatDuration(entry.old_seconds) }} → {{ formatDuration(entry.new_seconds) }}</p>
              <p class="whitespace-pre-line break-words text-slate-500 dark:text-slate-400">{{ entry.reason }}</p>
            </article>
          </details>
        </div>
        <p v-if="study.record.completion_requested_at && !study.record.task.is_completed" class="bg-amber-50 dark:bg-amber-950/40 rounded-xl p-3 text-sm text-amber-700 dark:text-amber-300">已申请全部完成，等待家长确认。仍可继续学习、记录用时。</p>
        <p v-if="study.record.task.is_completed" class="text-emerald-600 dark:text-emerald-300 font-bold">✓ {{ taskId ? '任务已完成' : '作业已全部完成' }}</p>
        <p v-else-if="study.record.task.is_failed" class="text-rose-700 dark:text-rose-300 font-bold">确认未完成 · {{ study.record.task.failure_reason }}。请由家长在看板恢复为待完成。</p>
        <p v-else-if="overdue && !taskId" class="text-amber-700 dark:text-amber-300 text-xs">已过截止日期，可以继续学习；全部完成需家长确认。</p>

        <p v-if="taskId && overdue && !asParent" class="text-amber-700 dark:text-amber-300 text-xs">任务已超期，请由家长补卡。已有学习记录和用时保留。</p>
        <div v-if="!study.record.task.is_completed && !study.record.task.is_skipped && !study.record.task.is_failed" class="rounded-2xl bg-indigo-50 dark:bg-indigo-950/40 p-4 space-y-3">
          <div class="text-2xl font-black tabular-nums">{{ formatClock(elapsed) }} <span class="text-xs font-normal">{{ study.active ? (study.active.timer_started_at ? '正在计时' : '已暂停') : '本次学习' }}</span></div>
          <div class="flex flex-wrap gap-2">
            <button v-if="!study.active?.timer_started_at && canStart" :disabled="busy" class="rounded-xl px-4 py-3 bg-indigo-600 text-white disabled:opacity-50" @click="act(() => studyApi.start())">{{ study.active ? '继续本次' : '开始本次' }}</button>
            <button v-else-if="study.active?.timer_started_at" :disabled="busy" class="rounded-xl px-4 py-3 bg-white dark:bg-slate-900 border disabled:opacity-50" @click="act(() => studyApi.pause(study.active.id))">暂停</button>
            <button v-if="study.active" :disabled="busy" class="rounded-xl px-4 py-3 bg-white dark:bg-slate-900 border disabled:opacity-50" @click="finish(false)">结束本次学习</button>
          </div>
          <label class="block text-xs">本次进展（选填）<textarea v-model="note" maxlength="500" rows="2" placeholder="例如：写完第一部分，剩下两题明天做" class="mt-1 w-full rounded-xl border p-3 text-sm" /></label>
          <button v-if="canComplete" :disabled="busy" class="rounded-xl px-4 py-3 bg-emerald-600 text-white disabled:opacity-50" @click="finish(true)">{{ taskId ? (study.active ? '结束计时并完成任务' : '完成任务') : overdue && !asParent ? '申请作业全部完成' : '作业全部完成' }}</button>
          <p class="text-xs text-slate-500 dark:text-slate-400">暂停后继续属于同一次；结束后再开始是新的一次。同一天可记录多次，完成奖励只结算一次。关闭此窗口后，正在进行的计时仍继续。</p>
        </div>
        <div class="flex flex-wrap gap-3">
          <button v-if="!study.record.task.is_failed || asParent" :disabled="busy" class="text-sm text-indigo-600 dark:text-indigo-300 py-2" @click="manualOpen = !manualOpen">＋ 手动补记学习</button>
          <button v-if="study.record.task.is_completed && (asParent || !overdue)" :disabled="busy" class="text-sm text-slate-500 dark:text-slate-400 py-2" @click="undo">撤销全部完成</button>
          <template v-if="asParent && study.record.completion_requested_at && !study.record.task.is_completed">
            <button :disabled="busy || Boolean(study.active)" class="text-sm text-emerald-700 dark:text-emerald-300 py-2" @click="act(() => api.completeHomework(recordId))">确认全部完成</button>
            <button :disabled="busy" class="text-sm text-slate-500 dark:text-slate-400 py-2" @click="act(() => api.rejectHomeworkCompletion(recordId))">暂不确认</button>
          </template>
        </div>
        <form v-if="manualOpen && (!study.record.task.is_failed || asParent)" class="rounded-xl border p-3 space-y-2" @submit.prevent="manual">
          <label class="block text-sm">学习日期 <input v-model="manualDate" type="date" :disabled="!asParent" :min="study.record.assigned_date" :max="today" required class="border rounded-lg p-2" /></label>
          <label class="block text-sm">本次用时（分钟）<input v-model.number="manualMinutes" type="number" min="0" max="720" step="0.1" required class="border rounded-lg p-2 w-24" /></label>
          <textarea v-model="manualNote" maxlength="500" placeholder="本次进展（选填）" class="border rounded-xl p-2 w-full" />
          <button :disabled="busy" class="bg-indigo-600 text-white rounded-xl px-4 py-2">保存本次</button>
        </form>
        <div class="space-y-3">
          <h4 class="font-bold">学习记录</h4>
          <p v-if="!study.sessions.length" class="text-xs text-slate-400">还没有已结束的学习记录。</p>
          <article v-for="session in study.sessions" :key="session.id" class="border rounded-xl p-3 text-sm space-y-2">
            <div>{{ session.days.length ? session.days.map(day => day.date).join(' / ') : dateOf(session.started_at) }} · {{ formatDuration(session.duration_seconds) }}</div>
            <p v-if="session.days.length > 1" class="text-xs text-slate-400">跨日用时：{{ session.days.map(day => `${day.date} ${formatDuration(day.seconds)}`).join('；') }}</p>
            <p class="whitespace-pre-line text-slate-600 dark:text-slate-300">{{ session.note || '未填写进展' }}</p>
            <button v-if="canEdit(session)" :disabled="busy" class="text-indigo-600 dark:text-indigo-300 text-xs py-2" @click="openEdit(session)">更正本次记录</button>
            <form v-if="editing?.id === session.id && canEdit(session)" class="space-y-2" @submit.prevent="saveEdit">
              <StudyDurationInput v-for="day in editing.days" :key="day.date" v-model="day.minutes" :original-seconds="day.seconds" :label="`${day.date} 用时`" :disabled="busy" />
              <div v-if="editing.days.length > 1" class="rounded-xl bg-indigo-50 dark:bg-indigo-950/40 p-3 text-xs space-y-1">
                <p class="font-bold">本次合计</p>
                <p>{{ studyDurationChange(editing.originalSeconds, editedSeconds) }}</p>
                <p class="text-slate-500 dark:text-slate-400">各日期用时分别保存，本次总用时最多 12 小时。</p>
              </div>
              <p v-if="editedSeconds !== null && editedSeconds > MAX_TIMER_SECONDS" role="alert" class="text-xs text-rose-600 dark:text-rose-300">本次合计超过 12 小时，请调整后保存。</p>
              <textarea v-model="editing.note" :disabled="busy" maxlength="500" class="border rounded-xl p-2 w-full" />
              <button :disabled="busy || editedSeconds === null || editedSeconds > MAX_TIMER_SECONDS" class="min-h-[44px] bg-indigo-600 text-white rounded-lg px-3 py-2 disabled:opacity-50">保存更正</button>
              <button type="button" :disabled="busy" class="min-h-[44px] px-3 py-2 disabled:opacity-50" @click="editing = null">取消</button>
            </form>
          </article>
        </div>
      </template>
    </div>
  </UiDialog>
  <DurationModal v-if="durationPrompt" :key="durationPrompt.total" :title="study.record.content || study.record.recurring_title || study.record.subject" :initial-seconds="durationPrompt.initial"
    additive :recorded-seconds="durationPrompt.total" :note="durationPrompt.note"
    :expected-minutes="study.record.task.expected_minutes" :busy="busy" :error="error"
    @close="durationPrompt = false" @submit="completeWithDuration" />
</template>
<script setup>
import { useCalendarStore } from '../stores/calendar';
import UiDialog from './UiDialog.vue';
import DurationModal from './DurationModal.vue';
import StudyDurationInput from './StudyDurationInput.vue';
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import api from '../api/client';
import { useRunningTimerStore } from '../stores/runningTimer.js';
import { formatDuration, formatClock, paceLabel, MAX_TIMER_SECONDS } from '../utils/taskTimer.js';
import { studyMinutesToSeconds, studyDurationChange } from '../utils/studyDuration.js';
import { businessDate, businessClock } from '../utils/businessDate.js';
const calendar = useCalendarStore();
const props = defineProps({ recordId: String, taskId: String, asParent: Boolean });
const studyApi = {
  get: () => props.taskId ? api.getTaskStudy(props.taskId) : api.getHomeworkStudy(props.recordId),
  start: () => props.taskId ? api.startTaskStudy(props.taskId) : api.startHomeworkStudy(props.recordId),
  pause: sid => props.taskId ? api.pauseTaskStudy(props.taskId, sid) : api.pauseHomeworkStudy(props.recordId, sid),
  finish: (sid, data) => props.taskId ? api.finishTaskStudy(props.taskId, sid, data) : api.finishHomeworkStudy(props.recordId, sid, data),
  legacy: data => props.taskId ? api.correctTaskLegacy(props.taskId, data) : api.correctHomeworkLegacy(props.recordId, data),
  complete: (data, options) => props.taskId ? api.completeTaskStudy(props.taskId, data, options) : api.completeHomework(props.recordId, data, options),
  add: data => props.taskId ? api.addTaskStudy(props.taskId, data) : api.addHomeworkStudy(props.recordId, data),
  edit: (sid, data) => props.taskId ? api.editTaskStudy(props.taskId, sid, data) : api.editHomeworkStudy(props.recordId, sid, data)
};
const emit = defineEmits(['close', 'saved']);
const requestId = () => globalThis.crypto?.randomUUID?.() || `study_${Date.now()}_${Math.random().toString(36).slice(2)}`;
const study = ref(null), error = ref(''), notice = ref(''), busy = ref(false), note = ref(''), now = ref(Date.now());
const durationPrompt = ref(false);
let completionAttempt = null;
const manualOpen = ref(false), manualDate = ref(calendar.today), manualMinutes = ref(0), manualNote = ref(''), manualId = ref(requestId()), editing = ref(null);
const editedSeconds = computed(() => {
  if (!editing.value) return null;
  const values = editing.value.days.map(day => studyMinutesToSeconds(day.minutes));
  return values.some(value => value === null) ? null : values.reduce((sum, value) => sum + value, 0);
});
let manualAttempt = null;
const closeRestoredForm = () => { manualAttempt = null; manualOpen.value = false; manualId.value = requestId(); emit('close'); };
onMounted(() => window.addEventListener('taskie:data-restored', closeRestoredForm));
onUnmounted(() => window.removeEventListener('taskie:data-restored', closeRestoredForm));
const legacyEdit = ref(null);
const legacySeconds = computed(() => legacyEdit.value ? studyMinutesToSeconds(legacyEdit.value.minutes) : null);
const today = computed(() => calendar.today);
const dateOf = iso => businessDate(Date.parse(iso), calendar.timeZone);
watch(today, date => { if (!props.asParent) manualDate.value = date; });
const overdue = computed(() => study.value && study.value.record.task.due_date < today.value);
const canStart = computed(() => !props.taskId || (study.value?.record.task.track_time && !overdue.value && study.value?.record.assigned_date <= today.value));
const canComplete = computed(() => !props.taskId || props.asParent || !overdue.value);
const elapsed = computed(() => {
  const active = study.value?.active;
  if (!active) return 0;
  return Math.min(43200, active.timer_seconds + (active.timer_started_at ? Math.max(0, Math.floor((now.value - active.loaded_at) / 1000)) : 0));
});
const pace = computed(() => {
  if (!study.value) return null;
  const seconds = study.value.total_seconds + elapsed.value;
  const expected = study.value.record.task.expected_minutes;
  return expected && seconds === expected * 60 ? { text: '已达到预计用时' } : paceLabel(seconds, expected);
});
let clock, refresh, requestSerial = 0;
const hydrate = value => ({ ...value, active: value.active ? { ...value.active, loaded_at: Date.now() } : null });
async function load() {
  const serial = ++requestSerial;
  const result = await studyApi.get();
  if (serial === requestSerial && !busy.value) {
    study.value = hydrate(result);
    if (!manualOpen.value) manualDate.value = today.value;
  }
}
// Starting, pausing or finishing here changes what the running-timer bar shows on any page.
const timerStore = useRunningTimerStore();
async function act(fn) {
  if (busy.value) return;
  busy.value = true; requestSerial += 1; error.value = ''; notice.value = '';
  try {
    const result = await fn();
    study.value = hydrate(result);
    if (result.completion_result && ['rejected', 'not_completed'].includes(result.completion_result.status)) {
      notice.value = `学习已保存。${result.completion_result.message}`;
    }
    emit('saved');
  }
  catch (err) {
    error.value = typeof err === 'string' ? err : err?.message || '操作失败，请重试';
    // A save may have committed before the response was lost or completion failed.
    try { study.value = hydrate(await studyApi.get()); emit('saved'); } catch { /* Keep input for retry. */ }
  }
  finally { busy.value = false; timerStore.refresh(); }
}
function openLegacy() {
  legacyEdit.value = { minutes: study.value.legacy_seconds / 60, expected: study.value.legacy_seconds, reason: '' };
}
async function saveLegacy() {
  if (busy.value || !legacyEdit.value || legacySeconds.value === null) return;
  await act(() => studyApi.legacy({ duration_seconds: legacySeconds.value, expected_old_seconds: legacyEdit.value.expected, reason: legacyEdit.value.reason }));
  if (!error.value) legacyEdit.value = null;
  // A conflict reloads the latest value shown in the form; saving the kept draft again is deliberate.
  else if (legacyEdit.value && study.value) legacyEdit.value.expected = study.value.legacy_seconds;
}
async function finish(complete) {
  if (busy.value) return;
  const active = study.value.active;
  const emptyPaused = active && !active.timer_started_at && active.duration_seconds === 0;
  if (complete && study.value.record.task.track_time && (!active || emptyPaused)) {
    error.value = ''; completionAttempt = null; openDurationPrompt();
    return;
  }
  await act(() => study.value.active ? studyApi.finish(study.value.active.id, { note: note.value, complete }) : studyApi.complete());
  if (!error.value) note.value = '';
}
function openDurationPrompt() {
  const total = study.value.total_seconds;
  durationPrompt.value = { total, initial: total || (study.value.record.task.expected_minutes ? study.value.record.task.expected_minutes * 60 : null),
    note: total ? `已有累计用时 ${formatDuration(total)}，可补充增加，不能减少已有记录。原来的学习记录会保留。` : '' };
}
async function completeWithDuration(seconds) {
  if (busy.value) return;
  // An uncertain response stays tied to the same amount and id, including on retry.
  if (completionAttempt && completionAttempt.duration_seconds !== seconds) {
    error.value = '上次完成操作尚未确认，请先按原用时重试确认，再通过学习记录更正。';
    return;
  }
  completionAttempt ||= { duration_seconds: seconds, expected_total_seconds: durationPrompt.value.total, request_id: requestId(), note: note.value };
  let uncertain = false;
  await act(() => studyApi.complete(completionAttempt, { preserveNetworkError: true })
    .catch(err => { uncertain = Boolean(err?.networkFailure); throw err; }));
  const addedTime = seconds !== null && seconds > completionAttempt.expected_total_seconds;
  const confirmed = addedTime ? study.value?.sessions.some(session => session.id === completionAttempt.request_id)
    : study.value?.record.task.is_completed || study.value?.record.completion_requested_at;
  if (!error.value || confirmed) {
    durationPrompt.value = false; completionAttempt = null; note.value = '';
  } else if (!uncertain) {
    // The server answered and refused: nothing was saved, so another amount is a new attempt.
    completionAttempt = null;
    const active = study.value?.active;
    if (study.value?.record.task.is_completed || (active && (active.timer_started_at || active.duration_seconds > 0))) durationPrompt.value = false;
    else openDurationPrompt();
  }
}
async function manual() {
  manualAttempt ||= { request_id: manualId.value };
  Object.assign(manualAttempt, { date: manualDate.value, duration_seconds: Math.round(manualMinutes.value * 60), note: manualNote.value });
  await act(() => studyApi.add(manualAttempt));
  if (!error.value) { manualAttempt = null; manualId.value = requestId(); manualOpen.value = false; manualNote.value = ''; manualMinutes.value = 0; }
}
const canEdit = session => props.asParent || (!study.value?.record?.task?.is_failed && (session.days.length ? session.days.every(day => day.date === today.value) : dateOf(session.started_at) === today.value));
function openEdit(session) { editing.value = { id: session.id, note: session.note, originalSeconds: session.duration_seconds, days: (session.days.length ? session.days : [{ date: dateOf(session.started_at), seconds: 0 }]).map(day => ({ ...day, minutes: day.seconds / 60 })) }; }
async function saveEdit() {
  if (busy.value || editedSeconds.value === null || editedSeconds.value > MAX_TIMER_SECONDS) return;
  const days = editing.value.days.map(day => ({ date: day.date, seconds: studyMinutesToSeconds(day.minutes) }));
  await act(() => studyApi.edit(editing.value.id, { duration_seconds: days.reduce((n, day) => n + day.seconds, 0), days, note: editing.value.note }));
  if (!error.value) editing.value = null;
}
async function undo() { await act(async () => { await api.uncompleteDailyTask(study.value.record.task.id); return studyApi.get(); }); }
onMounted(async () => {
  try { await load(); } catch (err) { error.value = typeof err === 'string' ? err : '读取失败'; }
  clock = setInterval(() => { now.value = Date.now(); }, 1000);
  refresh = setInterval(() => { if (!busy.value) load().catch(() => {}); }, 10000);
});
onUnmounted(() => { clearInterval(clock); clearInterval(refresh); });
</script>
