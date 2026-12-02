<template>
  <div class="space-y-4 min-w-0" data-word-test-spelling>
    <div
      ref="entry"
      role="textbox"
      aria-label="输入拼写"
      :aria-describedby="helpId"
      :aria-readonly="Boolean(result)"
      :aria-disabled="disabled"
      tabindex="0"
      data-spelling-input
      class="rounded-xl p-1 min-w-0 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500"
      @keydown="keydown"
    >
      <div class="flex flex-wrap justify-center gap-x-3 gap-y-2" aria-label="字母框">
        <div v-for="(group, groupIndex) in groups" :key="groupIndex" class="flex flex-wrap justify-center gap-1 max-w-full" data-spelling-group>
          <template v-for="cell in group" :key="cell.index">
            <button
              v-if="cell.editable"
              type="button"
              :disabled="disabled || Boolean(result)"
              :aria-label="`第 ${cell.slot + 1} 个字母${slots[cell.slot] ? `：${slots[cell.slot]}` : '：空白'}`"
              :aria-pressed="!result && cursor === cell.slot"
              class="w-11 min-h-12 shrink-0 rounded-lg border-2 font-mono text-xl font-bold"
              :class="cellClass(cell)"
              data-spelling-cell
              @click="cursor = cell.slot; focus()"
            >{{ slots[cell.slot] || '＿' }}</button>
            <span v-else class="min-h-12 inline-flex items-center justify-center font-mono text-xl" aria-hidden="true">{{ cell.char }}</span>
          </template>
        </div>
      </div>
    </div>
    <p :id="helpId" class="text-xs text-slate-500 dark:text-slate-400">
      {{ result ? '首次答案已保存，可与下方正确拼写核对。' : '点击字母框选位置，可用下方键盘或物理键盘输入；填满后确认。' }}
      {{ strictCase ? '本题严格区分大小写。' : '本题不区分大小写。' }}
    </p>
    <template v-if="!result">
      <div role="group" aria-label="拼写键盘" class="space-y-2" @keydown="keydown">
        <div v-for="(row, index) in rows" :key="index" class="spelling-key-row" :style="{ '--key-count': row.length }">
          <button
            v-for="key in row" :key="key" type="button" :disabled="disabled"
            class="min-h-11 rounded-lg border border-slate-300 dark:border-slate-600 bg-slate-50 dark:bg-slate-800 font-bold text-lg active:bg-brand-100 dark:active:bg-brand-900 disabled:opacity-50"
            :aria-label="upper ? key.toUpperCase() : key"
            @click="edit('letter', upper ? key.toUpperCase() : key)"
          >{{ upper ? key.toUpperCase() : key }}</button>
        </div>
        <div class="grid grid-cols-3 gap-2">
          <button type="button" :disabled="disabled" :aria-pressed="upper" class="ui-button-secondary" @click="upper = !upper">{{ upper ? '大写 ↑' : '小写 ↑' }}</button>
          <button type="button" :disabled="disabled" class="ui-button-secondary" @click="numbers = !numbers">{{ numbers ? 'ABC' : '123' }}</button>
          <button type="button" :disabled="disabled" class="ui-button-secondary" aria-label="退格" @click="edit('backspace')">⌫ 退格</button>
        </div>
      </div>
      <div class="grid grid-cols-2 gap-2">
        <button type="button" :disabled="disabled" class="ui-button-secondary" @click="edit('clear')">清空</button>
        <button type="button" :disabled="disabled" class="ui-button-secondary" @click="$emit('give-up')">不会，查看答案</button>
      </div>
      <button type="button" :disabled="disabled || !complete" class="ui-button-primary w-full" @click="submit">确认拼写</button>
    </template>
  </div>
</template>

<script setup>
import { computed, ref, watch, onMounted, nextTick, useId } from 'vue';
import { spellingLayout, spellingSlots, spellingAnswer, editSpelling, isSpellingLetter } from '../utils/wordTestSpelling';

const props = defineProps({
  word: { type: String, required: true },
  modelValue: { type: String, default: '' },
  strictCase: Boolean,
  disabled: Boolean,
  result: String,
});
const emit = defineEmits(['update:modelValue', 'submit', 'give-up']);
const helpId = useId();
const slots = ref(spellingSlots(props.word, props.modelValue));
const cursor = ref(Math.max(0, slots.value.findIndex(value => !value)));
const entry = ref(null), upper = ref(false), numbers = ref(false);
const complete = computed(() => slots.value.length > 0 && slots.value.every(Boolean));
const rows = computed(() => numbers.value ? ['1234567890'] : ['qwertyuiop', 'asdfghjkl', 'zxcvbnm']);
const groups = computed(() => {
  const result = [[]];
  for (const cell of spellingLayout(props.word)) {
    if (cell.char === ' ') result.push([]);
    else result.at(-1).push(cell);
  }
  return result;
});
function cellClass(cell) {
  if (props.result) {
    const actual = slots.value[cell.slot] || '';
    const correct = props.strictCase ? actual === cell.char : actual.toLowerCase() === cell.char.toLowerCase();
    return correct
      ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-200'
      : 'border-rose-500 bg-rose-50 dark:bg-rose-950/30 text-rose-800 dark:text-rose-200';
  }
  return cursor.value === cell.slot
    ? 'border-brand-500 bg-brand-50 dark:bg-brand-950/40'
    : 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900';
}
function focus() { entry.value?.focus({ preventScroll: true }); }
function edit(action, value) {
  if (props.disabled || props.result) return;
  const updated = editSpelling(slots.value, cursor.value, action, value);
  slots.value = updated.slots;
  cursor.value = updated.cursor;
  emit('update:modelValue', spellingAnswer(props.word, slots.value));
  focus();
}
function submit() {
  if (props.disabled || props.result || !complete.value) return;
  emit('submit', spellingAnswer(props.word, slots.value));
}
function keydown(event) {
  if (props.disabled || props.result || event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return;
  // Enter on a focused button must retain that button's native action.
  if (['Enter', ' '].includes(event.key) && event.target.closest('button')) return;
  const actions = { Backspace: 'backspace', Delete: 'delete', ArrowLeft: 'left', ArrowRight: 'right', Home: 'home', End: 'end' };
  if (isSpellingLetter(event.key)) { event.preventDefault(); edit('letter', event.key); }
  else if (actions[event.key]) { event.preventDefault(); edit(actions[event.key]); }
  else if (event.key === 'Enter') { event.preventDefault(); submit(); }
  else if (event.key === ' ') { event.preventDefault(); }
}
watch(() => props.modelValue, value => {
  if (value === spellingAnswer(props.word, slots.value)) return;
  slots.value = spellingSlots(props.word, value);
  const firstEmpty = slots.value.findIndex(letter => !letter);
  cursor.value = firstEmpty < 0 ? Math.max(0, slots.value.length - 1) : firstEmpty;
});
function focusWhenReady() {
  nextTick(() => {
    const active = document.activeElement;
    const questionPanel = entry.value?.closest('[data-word-test-question]')?.parentElement;
    if (!props.result && !props.disabled && (active === document.body || active === questionPanel)) focus();
  });
}
watch(() => props.disabled, disabled => { if (!disabled) focusWhenReady(); });
onMounted(focusWhenReady);
</script>

<style scoped>
.spelling-key-row { display: grid; grid-template-columns: repeat(5, minmax(44px, 1fr)); gap: 4px; }
@media (min-width: 640px) {
  .spelling-key-row { grid-template-columns: repeat(var(--key-count), minmax(44px, 1fr)); }
}
</style>
