import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDictationPlayback } from '../src/utils/wordTestDictation.js';

function fixture() {
  const calls = [], timers = new Map();
  let finish, nextTimer = 0;
  const playback = createDictationPlayback({
    play: url => { calls.push(url); return new Promise(resolve => { finish = resolve; }); },
    stop: () => { finish?.({ aborted: true }); finish = null; },
    setTimer: (callback, delay) => { const id = ++nextTimer; timers.set(id, { callback, delay }); return id; },
    clearTimer: id => timers.delete(id),
  });
  const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
  return { playback, calls, timers, flush, end: () => { const done = finish; finish = null; done({ ended: true }); },
    gap: () => { const [id, timer] = timers.entries().next().value; timers.delete(id); timer.callback(); } };
}

test('dictation reads twice and starts its two-second gap only after the first clip ends', async () => {
  const c = fixture(), states = [];
  const result = c.playback.run('/uk', state => states.push(state));
  assert.deepEqual(c.calls, ['/uk']);
  assert.equal(c.timers.size, 0);
  c.end(); await c.flush();
  assert.deepEqual(states, ['first', 'waiting']);
  assert.equal([...c.timers.values()][0].delay, 2000);
  c.gap(); await c.flush();
  assert.deepEqual(c.calls, ['/uk', '/uk']);
  c.end();
  assert.deepEqual(await result, { ended: true });
  assert.deepEqual(states, ['first', 'waiting', 'second', 'done']);
});

test('cancelling on question changes, rating or hiding the page stops both active clips and pending gaps', async () => {
  for (const stage of ['first', 'gap', 'second']) {
    const c = fixture();
    const result = c.playback.run('/uk');
    if (stage !== 'first') { c.end(); await c.flush(); }
    if (stage === 'second') { c.gap(); await c.flush(); }
    c.playback.cancel();
    assert.deepEqual(await result, { aborted: true });
    assert.equal(c.timers.size, 0);
    assert.equal(c.calls.length, stage === 'second' ? 2 : 1);
  }
});

test('manual replay cancels the old sequence without leaving a delayed extra reading', async () => {
  const c = fixture();
  const first = c.playback.run('/uk');
  c.end(); await c.flush();
  const second = c.playback.run('/us');
  assert.deepEqual(await first, { aborted: true });
  assert.equal(c.timers.size, 0);
  c.end(); await c.flush();
  c.gap(); await c.flush();
  c.end();
  assert.deepEqual(await second, { ended: true });
  assert.deepEqual(c.calls, ['/uk', '/us', '/us']);
});

test('missing or blocked dictionary audio fails explicitly and never attempts the second reading', async () => {
  const c = fixture();
  await assert.rejects(c.playback.run(''), /所选口音/);
  let attempts = 0;
  const playback = createDictationPlayback({ play: async () => { attempts++; throw new Error('autoplay blocked'); }, stop: () => {} });
  await assert.rejects(playback.run('/us'), /autoplay blocked/);
  assert.equal(attempts, 1);
});

test('external audio interruption clears active playback status and skips remaining stages', async () => {
  for (const stage of ['first', 'second']) {
    let finish;
    const timers = new Map();
    const states = [];
    let calls = 0;
    let nextTimer = 0;
    const playback = createDictationPlayback({
      play: () => {
        calls++;
        return new Promise(resolve => { finish = resolve; });
      },
      stop: () => {},
      setTimer: (callback, delay) => {
        const id = ++nextTimer;
        timers.set(id, { callback, delay });
        return id;
      },
      clearTimer: id => timers.delete(id),
    });
    const run = playback.run('/uk', state => states.push(state));
    if (stage === 'second') {
      finish({ ended: true });
      await Promise.resolve();
      await Promise.resolve();
      const [id, timer] = timers.entries().next().value;
      timers.delete(id);
      timer.callback();
      await Promise.resolve();
      await Promise.resolve();
    }
    finish({ aborted: true });
    assert.deepEqual(await run, { aborted: true });
    assert.equal(calls, stage === 'second' ? 2 : 1);
    assert.equal(timers.size, 0);
    assert.equal(states.at(-1), '');
  }
});
