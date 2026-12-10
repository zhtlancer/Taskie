import { MAX_TIMER_SECONDS } from './taskTimer.js';

export function studyMinutesToSeconds(value) {
  if (value === '' || value === null || value === undefined || (typeof value === 'string' && !value.trim())) return null;
  const minutes = Number(value);
  if (!Number.isFinite(minutes) || minutes < 0 || minutes > MAX_TIMER_SECONDS / 60) return null;
  return Math.round(minutes * 60);
}

function exactDuration(seconds) {
  const hours = Math.floor(seconds / 3600), minutes = Math.floor(seconds % 3600 / 60), remainder = seconds % 60;
  return [hours && `${hours} 小时`, minutes && `${minutes} 分钟`, remainder && `${remainder} 秒`].filter(Boolean).join(' ') || '0 分钟';
}

export function studyDurationChange(original, adjusted) {
  if (adjusted === null) return `原记录 ${exactDuration(original)}，请填写有效用时。`;
  const difference = adjusted - original;
  const change = difference === 0 ? '用时未变' : `${difference > 0 ? '增加' : '减少'} ${exactDuration(Math.abs(difference))}`;
  return `原记录 ${exactDuration(original)} → 调整后 ${exactDuration(adjusted)}（${change}）`;
}
