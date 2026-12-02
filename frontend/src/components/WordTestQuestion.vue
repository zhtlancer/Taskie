<template>
  <section
    data-word-test-question
    class="rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4 space-y-4 min-w-0"
    aria-label="当前自测题目"
  >
    <p class="text-sm text-slate-500 dark:text-slate-400">
      第 {{ item.position + 1 }} / {{ total }} 题 ·
      {{ dictation ? '家长听写 · 纸上书写后由家长评价' : spelling ? '拼写由系统判分' : '揭晓后自行评定' }}
    </p>
    <p v-if="showText" class="text-center text-3xl font-black [overflow-wrap:anywhere]" data-test-word>
      <template v-if="language === 'zh'">
        <template v-for="(char, index) in Array.from(item.text)" :key="index">
          <button
            v-if="isHanzi(char)"
            type="button"
            :disabled="busy"
            :aria-label="`查看「${char}」的笔画动画`"
            class="min-h-11 min-w-11 rounded-xl hover:bg-brand-50 dark:hover:bg-brand-900/40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:opacity-50"
            @click="strokeChar = char"
          >{{ char }}</button>
          <template v-else>{{ char }}</template>
        </template>
      </template>
      <template v-else>{{ item.text }}</template>
    </p>
    <p v-if="language === 'zh' && showText" class="text-center text-xs text-slate-500 dark:text-slate-400">点击汉字查看笔画动画</p>
    <template v-if="language === 'zh'">
      <p
        v-if="skill === 'write' || revealed || item.result"
        class="text-center text-xl text-brand-700 dark:text-brand-300"
      >
        {{ item.pinyin }}
      </p>
      <button type="button" :disabled="busy" class="ui-button-secondary" @click="speak">朗读字词</button>
      <p class="text-xs text-slate-500 dark:text-slate-400">
        系统朗读可能与多音字拼音不同，请以本题拼音核对；没有声音也可纸上听写和自评。
      </p>
      <div v-if="skill === 'write' && (revealed || item.result)" class="flex flex-wrap justify-center gap-3">
        <button
          v-for="(char, index) in Array.from(item.text)"
          :key="index"
          type="button"
          :disabled="busy || !isHanzi(char)"
          :aria-label="`查看「${char}」的田字格笔画动画`"
          class="rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-500 disabled:opacity-50"
          @click="strokeChar = char"
        >
          <HanziGrid :character="char" :size="140" mode="static" :show-controls="false" :auto-play="false" />
        </button>
      </div>
    </template>
    <template v-else>
      <p v-if="phonetic && !spelling" class="text-center font-mono">/{{ phonetic }}/</p>
      <div v-if="guidedAudio" class="space-y-2">
        <p class="text-sm text-slate-500 dark:text-slate-400">
          {{ audioAccent === 'us' ? '美音' : '英音' }} · 每次读两遍，两遍之间间隔 2 秒
        </p>
        <div class="flex flex-wrap gap-2">
          <button type="button" :disabled="busy || !selectedClip" class="ui-button-secondary" @click="readDictation">
            {{ playbackStatus && playbackStatus !== 'done' ? '重新朗读两遍' : '朗读两遍' }}
          </button>
          <button v-if="playbackStatus && playbackStatus !== 'done'" type="button" class="ui-button-secondary" @click="stop">停止朗读</button>
        </div>
        <p v-if="playbackStatus" role="status" class="text-xs text-brand-700 dark:text-brand-300">
          {{ { first: '正在朗读第 1 遍…', waiting: '间隔 2 秒后朗读第 2 遍…', second: '正在朗读第 2 遍…', done: dictation ? '两遍朗读已结束，可核对书写结果。' : '两遍朗读已结束，可以填写答案。' }[playbackStatus] }}
        </p>
        <p v-if="!selectedClip" role="status" class="text-xs text-amber-700 dark:text-amber-300">
          本题未保存{{ audioAccent === 'us' ? '美音' : '英音' }}发音，{{ dictation ? '可由家长朗读后继续听写。' : '可根据释义继续作答。' }}
        </p>
      </div>
      <div v-else class="flex flex-wrap gap-2">
        <button
          v-for="clip in clips"
          :key="clip.id"
          type="button"
          :disabled="busy"
          class="ui-button-secondary"
          @click="play(clip.url)"
        >
          播放{{ clip.label }}
        </button>
      </div>
      <p v-if="!guidedAudio && !clips.length" class="text-xs text-slate-500 dark:text-slate-400">
        {{
          item.audio_refs === null
            ? '本题未保存发音来源，不会自动换用当前词典读音；可继续文字练习。'
            : '本题未保存学习发音，可继续文字练习。'
        }}
      </p>
      <p v-if="dictation || spelling || revealed || item.result" class="text-lg [overflow-wrap:anywhere]">
        {{ spelling && !item.result ? spellingHint(item) : item.meaning_zh || item.meaning_en }}
      </p>
      <p
        v-if="(dictation || (spelling ? Boolean(item.result) : revealed) || item.result) && item.meaning_zh && item.meaning_en"
        class="text-sm text-slate-500 dark:text-slate-400 [overflow-wrap:anywhere]"
      >
        {{ item.meaning_en }}
      </p>
    </template>
    <p v-if="audioError" role="status" class="text-xs text-amber-700 dark:text-amber-300">
      {{ audioError }} 可继续文字练习。
    </p>
    <button v-if="language === 'zh' && showText && testId" type="button" :disabled="busy || pending" class="ui-button-secondary" @click="learningOpen = true">标记问题 / 加入学习</button>
    <WordTestSpelling
      v-if="spelling" :key="item.id" :word="item.text" :model-value="typed"
      :strict-case="Boolean(item.strict_case)" :disabled="busy || pending" :result="item.result"
      @update:model-value="$emit('update:typed', $event)"
      @submit="submitSpelling"
      @give-up="submitSpelling('')"
    />
    <template v-if="!item.result">
      <div v-if="dictation" class="space-y-3">
        <p class="text-sm font-bold">请家长根据孩子纸上书写的结果评价</p>
        <div class="grid grid-cols-2 gap-3">
          <button v-for="grade in DICTATION_GRADES" :key="grade.value" type="button" :disabled="busy || pending" :class="grade.value === 'fluent' ? 'ui-button-primary' : 'ui-button-secondary'" class="min-h-16 flex flex-col items-center justify-center gap-1" @click="gradeAnswer(grade.value)">
            <span class="font-bold">{{ grade.label }}</span>
            <span class="text-xs">{{ grade.description }}</span>
          </button>
        </div>
        <p class="text-xs text-slate-500 dark:text-slate-400">熟练、犹豫计为独立写对；需提示、不会列为需复习。评价后可手动进入下一题。</p>
      </div>
      <template v-else-if="!spelling">
        <button
          v-if="!revealed"
          type="button"
          :disabled="busy || pending"
          class="ui-button-primary w-full"
          @click="$emit('reveal')"
        >
          {{ language === 'zh' ? (skill === 'write' ? '核对字形' : '揭晓拼音') : '揭晓释义' }}
        </button>
        <div v-else class="grid grid-cols-2 gap-3">
          <button
            type="button"
            :disabled="busy || pending"
            class="ui-button-secondary"
            @click="$emit('answer', 'wrong')"
          >
            还不熟
          </button>
          <button
            type="button"
            :disabled="busy || pending"
            class="ui-button-primary"
            @click="$emit('answer', 'correct')"
          >
            记住了
          </button>
        </div>
      </template>
      <p class="text-xs text-slate-500 dark:text-slate-400">首次确认后不可修改答案。</p>
    </template>
    <div
      v-else
      role="status"
      class="rounded-xl p-3"
      :class="
        item.result === 'correct'
          ? 'bg-emerald-50 dark:bg-emerald-950/30 text-emerald-700 dark:text-emerald-300'
          : 'bg-amber-50 dark:bg-amber-950/30 text-amber-800 dark:text-amber-200'
      "
    >
      {{ dictation ? `家长评价：${dictationGradeName(item.grade)} · ${item.result === 'correct' ? '独立写对' : '需复习'}` : item.result === 'correct' ? '本题正确' : '本题需复习' }}
      <p v-if="spelling" class="mt-1 [overflow-wrap:anywhere]">
        首次拼写：{{ item.typed_answer || '（空白）' }} · 正确拼写：{{ item.text }}
      </p>
    </div>
    <UiDialog v-if="strokeChar" :title="`笔画动画 ·「${strokeChar}」`" @close="strokeChar = ''">
      <div class="flex flex-col items-center gap-3">
        <HanziGrid :key="strokeChar" :character="strokeChar" :size="240" :auto-play="true" />
      </div>
    </UiDialog>
    <WordTestLearningModal v-if="learningOpen" :key="item.id" :test-id="testId" :child-id="childId" :item="item" @close="learningOpen = false" @busy="$emit('learning-busy', $event)" @saved="learningOpen = false; $emit('learning-saved', $event)" />
  </section>
</template>
<script>
let activeDictation = null;
</script>
<script setup>
import { computed, ref, watch, onBeforeUnmount } from 'vue';
import HanziGrid from './HanziGrid.vue';
import UiDialog from './UiDialog.vue';
import WordTestLearningModal from './WordTestLearningModal.vue';
import WordTestSpelling from './WordTestSpelling.vue';
import { audioClips } from '../utils/englishAudio';
import { playDictionaryAudio, stopDictionaryAudio } from '../utils/dictionaryAudio';
import { speakWord } from '../utils/sound';
import { DICTATION_GRADES, dictationGradeName, createDictationPlayback } from '../utils/wordTestDictation';
import { spellingHint } from '../utils/wordTestSpelling';
const props = defineProps({
  item: { type: Object, required: true },
  language: String,
  skill: String,
  total: Number,
  revealed: Boolean,
  typed: String,
  busy: Boolean,
  pending: Boolean,
  testId: String,
  childId: String,
  mode: { type: String, default: 'self' },
  audioAccent: { type: String, default: 'uk' },
  autoPlay: { type: Boolean, default: true },
});
const emit = defineEmits(['reveal', 'answer', 'update:typed', 'learning-busy', 'learning-saved']);
const strokeChar = ref(''), learningOpen = ref(false);
const isHanzi = char => /\p{Script=Han}/u.test(char);
const dictation = computed(() => props.language === 'en' && props.mode === 'parent_dictation');
const spelling = computed(() => props.language === 'en' && props.skill === 'write' && !dictation.value);
const guidedAudio = computed(() => dictation.value || spelling.value);
const showText = computed(
  () =>
    Boolean(props.item.result) ||
    (props.language === 'zh' ? props.skill === 'recognize' || props.revealed : !spelling.value),
);
const clips = computed(() => audioClips(props.item.audio_refs || [])),
  audioError = ref('');
const selectedClip = computed(() => clips.value.find(clip => clip.accent === props.audioAccent));
const phonetic = computed(() => dictation.value
  ? selectedClip.value?.phonetic || (clips.value.length ? '' : props.item.phonetic)
  : props.item.phonetic);
const playbackStatus = ref('');
const playback = createDictationPlayback({ play: playDictionaryAudio, stop: stopDictionaryAudio });
let serial = 0, ownsAudio = false;
function stop() {
  serial++;
  if (activeDictation === stop) activeDictation = null;
  if (ownsAudio) {
    ownsAudio = false;
    playback.cancel();
  }
  globalThis.speechSynthesis?.cancel();
  audioError.value = '';
  playbackStatus.value = '';
}
async function readDictation() {
  if (activeDictation && activeDictation !== stop) activeDictation();
  stop();
  const request = serial;
  ownsAudio = true;
  activeDictation = stop;
  try {
    await playback.run(selectedClip.value?.url, state => {
      if (request === serial) playbackStatus.value = state;
    });
  } catch (error) {
    if (request === serial) {
      playbackStatus.value = '';
      audioError.value = `${error?.message || '发音播放失败'}。请点“朗读两遍”重试，${dictation.value ? '也可由家长朗读。' : '也可根据释义继续作答。'}`;
    }
  } finally {
    if (request === serial) {
      ownsAudio = false;
      if (activeDictation === stop) activeDictation = null;
    }
  }
}
function gradeAnswer(grade) {
  stop();
  emit('answer', grade);
}
function submitSpelling(value) {
  if (props.busy || props.pending || props.item.result) return;
  stop();
  emit('update:typed', value);
  emit('answer', null);
}
async function play(url) {
  if (activeDictation && activeDictation !== stop) activeDictation();
  const request = ++serial;
  ownsAudio = true;
  audioError.value = '';
  try {
    await playDictionaryAudio(url);
  } catch (err) {
    if (request === serial) audioError.value = err?.message || '发音播放失败。';
  } finally {
    if (request === serial) ownsAudio = false;
  }
}
function speak() {
  if (globalThis.speechSynthesis) speakWord(props.item.text);
  else audioError.value = '此浏览器没有可用朗读。';
}
watch(() => props.item.id, stop);
let automaticKey = '';
watch(() => [props.item.id, props.item.result, props.mode, props.audioAccent, props.busy, props.pending], () => {
  if (!guidedAudio.value) return;
  stop();
  if (props.item.result || props.busy || props.pending || !props.autoPlay) return;
  const key = JSON.stringify([props.item.id, props.audioAccent]);
  if (automaticKey === key) return;
  automaticKey = key;
  if (selectedClip.value && globalThis.document?.visibilityState !== 'hidden') readDictation();
}, { immediate: true });
const visibilityChanged = () => { if (document.visibilityState === 'hidden') stop(); };
globalThis.document?.addEventListener('visibilitychange', visibilityChanged);
watch(() => [props.item.id, props.language, props.skill, showText.value], () => { strokeChar.value = ''; learningOpen.value = false; });
onBeforeUnmount(() => { stop(); globalThis.document?.removeEventListener('visibilitychange', visibilityChanged); });
</script>
