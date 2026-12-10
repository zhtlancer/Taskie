import { test } from 'node:test';
import assert from 'node:assert/strict';
import { studyMinutesToSeconds, studyDurationChange } from '../src/utils/studyDuration.js';

test('duration corrections retain every recorded second and distinguish empty input from zero', () => {
  for (const seconds of [0, 1, 35, 755, 3599, 43200]) assert.equal(studyMinutesToSeconds(seconds / 60), seconds);
  assert.equal(studyMinutesToSeconds('12.583'), 755);
  for (const value of ['', '  ', null, undefined, NaN, Infinity, -1, 720.001]) assert.equal(studyMinutesToSeconds(value), null);
});

test('correction comparisons show exact increases, decreases, zeros and unchanged values', () => {
  assert.equal(studyDurationChange(755, 815), '原记录 12 分钟 35 秒 → 调整后 13 分钟 35 秒（增加 1 分钟）');
  assert.equal(studyDurationChange(755, 0), '原记录 12 分钟 35 秒 → 调整后 0 分钟（减少 12 分钟 35 秒）');
  assert.equal(studyDurationChange(3601, 3601), '原记录 1 小时 1 秒 → 调整后 1 小时 1 秒（用时未变）');
  assert.equal(studyDurationChange(755, null), '原记录 12 分钟 35 秒，请填写有效用时。');
});
