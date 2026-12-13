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

test('Atlas waits for successful prompt acknowledgement without holding up provider playback or caller observations', async t => {
  const { createSpfReplayCapture } = await import('../public/spf-replay-capture.js');
  const { createLivePlaybackTracker } = await import('../public/spf-voice.js');
  const original = globalThis.AudioWorkletNode;
  t.after(() => {
    if (original) globalThis.AudioWorkletNode = original;
    else delete globalThis.AudioWorkletNode;
  });
  globalThis.AudioWorkletNode = class {
    port = {};
    connect() {}
    disconnect() {}
  };
  for (const outcome of ['completed', 'failed', 'reset']) {
    const controller = new AbortController();
    const sent = [];
    const observer = createPauseObserver(value => sent.push(value), controller.signal);
    const context = { currentTime: 0, audioWorklet: { addModule() {} } };
    const replay = await createSpfReplayCapture(context, controller.signal, observer);
    const batch = activity => replay.node.port.onmessage({ data: { activity, pcm: [0] } });
    replay.node.port.onmessage({ data: { origin: 0, rate: 48000, windowSize: 480 } });
    context.currentTime = 3.4;
    replay.caption('caller', true);
    const id = 'scam-check-transfer';
    const prompt = { id, requested: true, captionIds: [] };
    const current = { context, replay, livePrompt: prompt, nativeText: '', speechIds: new Set() };
    const pending = Promise.withResolvers();
    const events = [];
    const tracker = createLivePlaybackTracker(current, (_, event) => {
      events.push([event.id, event.state]);
      return event.id === id && event.state === 'completed' ? pending.promise : Promise.resolve(true);
    }, () => {});
    context.currentTime = 5.7;
    tracker.sample(true, 5700);
    replay.caption('answer', false);
    tracker.caption({ event_id: 'answer', delta: 'Did you transfer any money?' });
    context.currentTime = 8.86;
    tracker.sample(true, 8860);
    tracker.sample(false, 10800);
    assert.deepEqual(events.slice(-2), [[id, 'completed'], ['provider-1', 'completed']]);
    batch(sample());
    await flush();
    batch(sample({ ai: true }));
    await flush();
    assert.deepEqual(sent.map(item => item.speaker), ['caller']);
    if (outcome === 'reset') controller.abort();
    pending.resolve(outcome !== 'failed');
    await flush();
    batch(new Uint8Array(100));
    await flush();
    assert.deepEqual(sent.map(item => item.speaker), outcome === 'completed' ? ['caller', 'assistant'] : ['caller']);
    controller.abort();
  }
});

test('a mic mute and unmute during a gap suppress that turn and allow a later natural pause', async () => {
  const sent = [];
  const observer = createPauseObserver(value => sent.push(value), new AbortController().signal);
  observer.caller('muted', 3400);
  observer.interrupt(1200);
  observer.interrupt(2400);
  observer.batch(sample(), 10);
  await flush();
  assert.deepEqual(sent, []);
  observer.caller('clean', 8900);
  observer.batch(sample(), 10);
  await flush();
  assert.deepEqual(sent.map(item => item.ids), [['clean']]);
});
