import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createPauseObserver } from '../public/spf-observations.js';

function sample({ ai = false, gap = 120, left = 100, right = 100, flaw = 0, flat = false } = {}) {
  const bit = ai ? 10 : 1;
  const voice = length => Array.from({ length }, (_, index) => bit | (flat || index % 3 ? 32 : 0));
  const quiet = length => Array(length).fill(0);
  const data = [...quiet(20), ...voice(left), ...quiet(gap), ...voice(right), ...quiet(210)];
  data[30] |= flaw;
  return Uint8Array.from(data);
}

test('only heard, completed and separated speech around an internal pause can produce a measurement', async () => {
  for (const options of [
    { gap: 80 }, { gap: 160 }, { left: 50 }, { right: 50 }, { flat: true },
    { disabledDuringTurn: true }, { flaw: 2 }, { flaw: 4 }, { flaw: 16 }, { ai: true, flaw: 1 },
    { ai: true, interrupted: true }, { ai: true, muted: true }, { ai: true, unmatched: true },
  ]) {
    const sent = [];
    const observer = createPauseObserver(value => sent.push(value), new AbortController().signal);
    const data = sample(options);
    if (options.disabledDuringTurn) observer.interrupt(1600);
    if (options.muted) data[30] = 8;
    const end = (data.length - 210) * 10;
    if (!options.ai) observer.caller('input', end);
    else if (!options.interrupted) observer.reply(['output'], options.unmatched ? 600 : 200, end);
    observer.batch(data, 10);
    await flush();
    assert.deepEqual(sent, [], JSON.stringify(options));
  }
});

test('both voices report once across batch boundaries, without PCM or caption text', async () => {
  const sent = [];
  const observer = createPauseObserver(value => sent.push(value), new AbortController().signal);
  observer.caller('first', 1250);
  observer.caller('last', 3680);
  for (const ai of [false, true]) {
    const data = sample({ ai });
    if (ai) observer.reply(['answer'], 7700, 10900);
    for (let i = 0; i < data.length; i += 100) observer.batch(data.slice(i, i + 100), 10);
    await flush();
    observer.batch(new Uint8Array(200), 10);
    await flush();
  }
  assert.deepEqual(sent, [
    { speaker: 'caller', ids: ['first', 'last'], pauseMs: 1200, durationMs: 3200 },
    { speaker: 'assistant', ids: ['answer'], pauseMs: 1200, durationMs: 3200 },
  ]);
});

test('reset cancels pending work and a failed or stalled measurement never queues retries', async () => {
  for (const mode of ['pending', 'rejected', 'cancelled']) {
    const controller = new AbortController();
    const sent = [];
    const observer = createPauseObserver((value, signal) => {
      sent.push(signal);
      if (mode === 'rejected') throw new Error('Unavailable');
      return new Promise(() => {});
    }, controller.signal);
    observer.caller('input', 3400);
    observer.batch(sample(), 10);
    if (mode === 'cancelled') controller.abort();
    await flush();
    observer.batch(sample(), 10);
    controller.abort();
    observer.batch(sample(), 10);
    await flush();
    assert.equal(sent.length, mode === 'cancelled' ? 0 : 1);
    if (sent.length) assert(sent[0].aborted);
  }
});
