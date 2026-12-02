export const DICTATION_GRADES = [
  { value: 'fluent', label: '熟练', description: '独立写对' },
  { value: 'hesitant', label: '犹豫', description: '最终独立写对' },
  { value: 'prompted', label: '需提示', description: '提示后写对' },
  { value: 'unknown', label: '不会', description: '未写对' },
];

export const dictationGradeName = grade => DICTATION_GRADES.find(item => item.value === grade)?.label || '';

// The gap starts after the first recording ends. Cancelling also settles the
// waiting promise, so changing questions never leaves a delayed replay behind.
export function createDictationPlayback({ play, stop, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let serial = 0, timer = null, settleGap = null;
  function cancel() {
    serial++;
    if (timer !== null) clearTimer(timer);
    timer = null;
    settleGap?.(false);
    settleGap = null;
    stop();
  }
  async function run(url, onState = () => {}) {
    cancel();
    const request = serial;
    if (!url) throw new Error('本题没有所选口音的词典发音');
    onState('first');
    const first = await play(url);
    if (request !== serial || first?.aborted) {
      if (request === serial) onState('');
      return { aborted: true };
    }
    onState('waiting');
    const waited = await new Promise(resolve => {
      settleGap = resolve;
      timer = setTimer(() => {
        timer = null;
        settleGap = null;
        resolve(true);
      }, 2000);
    });
    if (!waited || request !== serial) return { aborted: true };
    onState('second');
    const second = await play(url);
    if (request !== serial || second?.aborted) {
      if (request === serial) onState('');
      return { aborted: true };
    }
    onState('done');
    return { ended: true };
  }
  return { run, cancel };
}
