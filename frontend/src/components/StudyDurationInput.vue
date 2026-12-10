<template>
  <fieldset :disabled="disabled" class="min-w-0 rounded-xl bg-slate-50 dark:bg-slate-800/60 p-3 space-y-2">
    <legend class="px-1 text-sm font-bold">{{ label }}</legend>
    <div class="flex flex-wrap items-center justify-between gap-2">
      <output class="font-bold tabular-nums text-indigo-700 dark:text-indigo-300">{{ formatClock(seconds) }}</output>
      <label class="flex min-w-0 flex-wrap items-center gap-2 text-xs">
        <span>{{ label }}（分钟）</span>
        <input :value="displayMinutes" type="number" min="0" max="720" step="any" required inputmode="decimal"
          class="w-28 min-h-[44px] rounded-lg border p-2 disabled:opacity-50"
          @input="emit('update:modelValue', $event.target.value === '' ? '' : $event.target.valueAsNumber)" />
      </label>
    </div>
    <input type="range" min="0" :max="rangeMax" step="1" :value="Math.round(seconds / 60)"
      :aria-label="`${label}，拖动调整分钟`" :aria-valuetext="formatClock(seconds)"
      class="study-duration-range block w-full min-h-[44px] cursor-pointer disabled:opacity-50"
      @input="emit('update:modelValue', Number($event.target.value))" />
    <div class="flex justify-between text-xs text-slate-500 dark:text-slate-400"><span>0 分钟</span><span>{{ rangeMax }} 分钟</span></div>
    <div class="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
      <span>拖动按 1 分钟调整，也可输入小数。</span>
      <button v-if="rangeMax < 720" type="button" class="min-h-[44px] px-2 text-indigo-600 dark:text-indigo-300 disabled:opacity-50"
        @click="rangeMax = Math.min(720, rangeMax * 2)">扩大拖动范围</button>
    </div>
  </fieldset>
</template>

<script setup>
import { computed, ref, watch } from 'vue';
import { formatClock } from '../utils/taskTimer.js';

const props = defineProps({ modelValue: { type: [Number, String], required: true }, label: { type: String, required: true }, disabled: Boolean });
const emit = defineEmits(['update:modelValue']);
const seconds = computed(() => Number.isFinite(Number(props.modelValue)) ? Math.max(0, Math.round(Number(props.modelValue) * 60)) : 0);
// Formatting the field must not round the saved model merely by opening the form.
const displayMinutes = computed(() => typeof props.modelValue === 'number' && Number.isFinite(props.modelValue) ? Number(props.modelValue.toFixed(3)) : props.modelValue);
const rangeMax = ref(60);
// Keep the scale steady while dragging down; longer records and typed values can expand it.
watch(() => props.modelValue, value => {
  if (Number.isFinite(Number(value)) && Number(value) > rangeMax.value) rangeMax.value = Math.min(720, Math.ceil(Number(value) / 30) * 30);
}, { immediate: true });
</script>

<style scoped>
.study-duration-range { appearance: none; -webkit-appearance: none; background: transparent; }
.study-duration-range:focus-visible { outline: 2px solid #6366f1; outline-offset: 2px; border-radius: 9999px; }
.study-duration-range::-webkit-slider-runnable-track { height: 8px; border-radius: 9999px; background: #c7d2fe; }
.study-duration-range::-moz-range-track { height: 8px; border-radius: 9999px; background: #c7d2fe; }
.study-duration-range::-webkit-slider-thumb { -webkit-appearance: none; width: 28px; height: 28px; margin-top: -10px; border-radius: 9999px; border: 3px solid #fff; background: #4f46e5; box-shadow: 0 1px 3px rgb(0 0 0 / 0.3); }
.study-duration-range::-moz-range-thumb { box-sizing: border-box; width: 28px; height: 28px; border-radius: 9999px; border: 3px solid #fff; background: #4f46e5; box-shadow: 0 1px 3px rgb(0 0 0 / 0.3); }
.dark .study-duration-range::-webkit-slider-runnable-track { background: #475569; }
.dark .study-duration-range::-moz-range-track { background: #475569; }
.dark .study-duration-range::-webkit-slider-thumb { border-color: #1e293b; background: #a5b4fc; }
.dark .study-duration-range::-moz-range-thumb { border-color: #1e293b; background: #a5b4fc; }
</style>
