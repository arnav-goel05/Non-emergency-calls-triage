import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpfScenarioRunner } from '../public/spf-scenario-runner.js';
import { mrtScenario } from '../public/spf-scenario-mrt.js';
import { scenarioScripts } from '../public/spf-scenario-scripts.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(script, voiceOverrides = {}, runnerOverrides = {}) {
  const clips = [];
  const statuses = [];
  const requests = [];
  const voice = {
    start: async options => {
      assert.equal(options.synthetic, true);
      return true;
    },
    playScenarioClip: async (url, { beforePlay }) => {
      await beforePlay();
      clips.push(url);
    },
    hangup: () => clips.push('hangup'),
    finishReplay: () => clips.push('finish replay'),
    ...voiceOverrides,
  };
  const runner = createSpfScenarioRunner({
    script, voice,
    request: async (route, body) => { requests.push({ route, ...body }); },
    onStatus: status => statuses.push(status),
    ...runnerOverrides,
  });
  return { runner, clips, statuses, requests };
}

test('the MRT correction interrupts the SMRT reply while the remaining clips wait for playback', async t => {
  const { runner, clips, statuses } = harness(mrtScenario, { preloadScenarioClips: async () => {} });
  t.after(() => runner.cancel());
  await runner.start();
  const names = () => clips.map(clip => clip.split('/').at(-1));
  async function output(id, state = 'ended', text) {
    runner.observeOutput({ id, state, text });
    await settle();
  }
  await output('lost-property:1:clarify-theft', 'playing');
  assert.deepEqual(names(), ['backpack.mp3']);
  await output('lost-property:1:clarify-theft');
  await output('lost-property:2:clarify-operator', 'playing');
  assert.deepEqual(names(), ['backpack.mp3', 'left-behind.mp3']);
  await output('lost-property:2:clarify-operator');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  await output('lost-property:3:smrt', 'playing');
  assert.deepEqual(names(), ['backpack.mp3', 'left-behind.mp3', 'north-south-line.mp3']);
  t.mock.timers.tick(2800);
  await settle();
  assert.equal(names().at(-1), 'downtown-line.mp3');
  await output('lost-property:3:smrt', 'interrupted');
  const outcome = { route: 'sbs-transit' };
  const old = { eventId: 'old', speaker: 'caller', text: 'I’ll do that.' };
  runner.observeSnapshot({ state: 'active', outcome, transcript: [old] });
  for (const suffix of ['', ':resume-1', ':en', ':zh:resume-invalid', ':zh:resume-1:zh']) {
    await output('lost-property:4:sbs-transit' + suffix);
    assert.equal(names().at(-1), 'downtown-line.mp3', suffix);
  }
  await output('lost-property:4:sbs-transit:zh');
  assert.equal(names().at(-1), 'form-question.mp3');
  await output('lost-form-station:1');
  assert.equal(names().at(-1), 'form-question.mp3');
  await output('lost-form-station:1:zh', 'stalled');
  await output('lost-form-station:1:zh:retry-1', 'playing');
  assert.equal(names().at(-1), 'form-question.mp3');
  await output('lost-form-station:1:zh:retry-1');
  assert.equal(names().at(-1), 'bugis.mp3');
  const guidance = mrtScenario.steps.find(step => step.expect.includes('Bugis'));
  assert.ok(!guidance.until({ snapshot: { outcome }, output: [{ id: 'lost-form-answer:2', state: 'ended' }] }));
  const mapped = { state: 'active', outcome, details: [{ rows: [{
    label: 'Alighting station', location: { label: 'Bugis MRT', precision: 'point' },
  }] }], transcript: [old] };
  runner.observeSnapshot(mapped);
  await settle();
  assert.equal(names().at(-1), 'bugis.mp3');
  await output('lost-form-answer:2:zh');
  await output('lost-form-answer:2', 'stalled');
  await output('lost-form-answer:2:retry-2');
  await output('lost-form-answer:2:retry-1', 'playing');
  assert.equal(names().at(-1), 'bugis.mp3');
  await output('lost-form-answer:2:retry-1');
  assert.equal(names().at(-1), 'thanks.mp3');
  runner.observeSnapshot({ ...mapped, transcript: [old, { ...old, eventId: 'new' }] });
  await settle();
  assert.equal(names().at(-1), 'thanks.mp3');
  await output('lost-close:3:zh');
  assert.equal(names().at(-1), 'thanks.mp3');
  await output('lost-close:3');
  assert.equal(names().at(-1), 'hangup');
  assert.equal(statuses.at(-1).status, 'completed');
});

test('the MRT referral accepts both Mandarin resume formats only once playback ends', () => {
  const step = mrtScenario.steps.find(step => step.expect.includes('Downtown Line'));
  const snapshot = { outcome: { route: 'sbs-transit' } };
  for (const suffix of ['resume-1:zh', 'zh:resume-1', 'zh:retry-1', 'resume-1:zh:retry-1']) {
    const id = 'lost-property:4:sbs-transit:' + suffix;
    assert.equal(step.until({ snapshot, output: [{ id, state: 'playing' }] }), false);
    assert.equal(step.until({ snapshot, output: [{ id, state: 'ended' }] }), true);
  }
});

test('the MRT rehearsal only advances after the corrected Mandarin guidance is delivered', async t => {
  const referral = mrtScenario.steps.find(step => step.expect.includes('Downtown Line'));
  const { runner, clips, statuses } = harness({ steps: [referral] });
  t.after(() => runner.cancel());
  await runner.start();
  const id = 'lost-property:4:sbs-transit:zh';
  runner.observeSnapshot({ nextSteps: [{ playbackId: id, playbackStatus: 'unavailable' }] });
  runner.observeOutput({ id, state: 'stalled' });
  await settle();
  assert.deepEqual(clips, []);
  assert.equal(statuses.some(({ status }) => status === 'completed'), false);
  runner.observeSnapshot({ outcome: { route: 'sbs-transit' } });
  runner.observeOutput({ id: id + ':retry-1', state: 'ended' });
  await settle();
  assert.equal(clips.filter(clip => clip.endsWith('/form-question.mp3')).length, 1);
  assert.equal(statuses.at(-1).status, 'completed');
});

test('the MRT rehearsal closes instead of waiting indefinitely for a missing goodbye', async t => {
  const closing = mrtScenario.steps.at(-1);
  const { runner, clips, statuses } = harness({ steps: [{ ...closing, timeoutMs: 0 }] });
  t.after(() => runner.cancel());
  await runner.start();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(statuses.at(-1).status, 'failed');
  assert.equal(statuses.at(-1).checkpoint, 'Atlas did not finish an audible English reply.');
  assert.deepEqual(clips, ['hangup']);
});

test('a paused checkpoint retains actual completion and emits a single next line on Play', async t => {
  const { runner, clips, requests } = harness({
    steps: [
      { run: ({ speak }) => speak('first') },
      { until: ({ output }) => output.some(item => item.state === 'ended'), run: ({ speak }) => speak('next') },
    ],
  });
  t.after(() => runner.cancel());
  await runner.start();
  await settle();
  runner.pause();
  runner.pause();
  runner.observeOutput({ id: 'reply', state: 'ended' });
  await settle();
  assert.deepEqual(clips, ['first']);
  runner.resume();
  runner.resume();
  await settle();
  assert.deepEqual(clips, ['first', 'next', 'hangup']);
  assert.deepEqual(requests.map(({ status }) => status), ['paused', 'playing', 'completed']);
});

test('a scenario waiting for a late reply continues automatically without replaying the previous clip', async t => {
  let waitStarted;
  const reached = new Promise(resolve => { waitStarted = resolve; });
  const script = {
    steps: [
      { run: ({ speak }) => speak('first') },
      { expect: 'a reply', timeoutMs: 10, until: ({ output }) => {
        waitStarted();
        return output.some(item => item.state === 'ended');
      }, run: ({ speak }) => speak('next') },
    ],
  };
  const { runner, clips, statuses } = harness(script, {}, { autoResume: true });
  t.after(() => runner.cancel());
  await runner.start();
  await reached;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(statuses.at(-1), { status: 'waiting', checkpoint: 'a reply', paused: true });
  runner.observeOutput({ id: 'reply', state: 'ended' });
  await settle();
  assert.deepEqual(clips, ['first', 'next', 'hangup']);
});

test('an interruption stays at its checkpoint if the audible reply ends before the clip can start', async t => {
  let release;
  const canStart = new Promise(resolve => { release = resolve; });
  const clips = [];
  const { runner, statuses } = harness({
    steps: [{
      expect: 'an audible reply',
      live: true,
      until: ({ output }) => output.some(item => item.state === 'playing'),
      run: ({ speak }) => speak('correction'),
    }],
  }, {
    async playScenarioClip(url, { beforePlay }) {
      await canStart;
      await beforePlay();
      clips.push(url);
    },
  });
  t.after(() => runner.cancel());
  await runner.start();
  runner.observeOutput({ id: 'first', state: 'playing' });
  runner.pause();
  runner.observeOutput({ id: 'first', state: 'ended' });
  release();
  runner.resume();
  await settle();
  assert.deepEqual(clips, []);
  assert.equal(statuses.at(-1).status, 'waiting');
  runner.observeOutput({ id: 'another', state: 'playing' });
  runner.resume();
  await settle();
  assert.deepEqual(clips, ['correction']);
});

test('reset cancels a clip loading during Pause even if its source completes later', async () => {
  let release;
  const canStart = new Promise(resolve => { release = resolve; });
  const clips = [];
  const { runner, statuses } = harness({
    steps: [{ run: ({ speak }) => speak('first') }],
  }, {
    async playScenarioClip(url, { beforePlay }) {
      await canStart;
      await beforePlay();
      clips.push(url);
    },
  });
  await runner.start();
  runner.pause();
  runner.cancel();
  release();
  await settle();
  assert.deepEqual(clips, []);
  assert.deepEqual(statuses.map(({ status }) => status), ['paused']);
});


test('an off-script review stops even a waiting scenario and keeps the actual application outcome', async t => {
  const { runner, clips, statuses, requests } = harness({
    steps: [
      { run: ({ speak }) => speak('first') },
      { expect: 'the next question', timeoutMs: 5, until: () => false, run: ({ speak }) => speak('second') },
    ],
  });
  t.after(() => runner.cancel());
  await runner.start();
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.equal(statuses.at(-1).status, 'waiting');
  runner.observeSnapshot({
    state: 'review', reason: 'no_assistance_requested', outcome: { label: 'No assistance requested' },
  });
  runner.resume();
  await settle();
  assert.deepEqual(clips, ['first']);
  assert.deepEqual(statuses.at(-1), { status: 'failed', checkpoint: 'No assistance requested', paused: false });
  assert.equal(requests.at(-1).checkpoint, 'No assistance requested');
});

test('a real terminal review aborts a preloaded beat that was waiting for Play', async t => {
  let mayStart;
  const gate = new Promise(resolve => { mayStart = resolve; });
  const audio = [];
  const { runner, clips, statuses } = harness({
    steps: [{ run: ({ speak }) => speak('first') }],
  }, {
    async playScenarioClip(url, { beforePlay }) {
      await gate;
      await beforePlay();
      audio.push(url);
    },
  });
  t.after(() => runner.cancel());
  await runner.start();
  runner.pause();
  mayStart();
  await settle();
  runner.observeSnapshot({ state: 'review', reason: 'no_response', outcome: { label: 'No response · unresolved' } });
  runner.resume();
  await settle();
  assert.deepEqual(audio, []);
  assert.deepEqual(clips, []);
  assert.equal(statuses.at(-1).checkpoint, 'No response · unresolved');
});

test('the expected silence review may arrive before the completed silence check', async t => {
  const { runner, clips, statuses } = harness(scenarioScripts['silent-call']);
  t.after(() => runner.cancel());
  await runner.start();
  runner.observeOutput({ id: 'recovery-silence-check', state: 'playing' });
  runner.observeSnapshot({ state: 'review', reason: 'no_response', outcome: { label: 'No response · unresolved' } });
  await settle();
  assert.deepEqual(statuses, []);
  runner.observeOutput({ id: 'recovery-silence-check', state: 'ended' });
  await settle();
  assert.deepEqual(clips, []);
  assert.equal(statuses.at(-1).status, 'completed');
});

test('an answered scenario preserves app-owned emergency fallback and reports the real outcome', async t => {
  const { runner, clips, statuses } = harness({
    steps: [{ expect: 'an established handoff', until: () => false }],
  }, {}, { answer: async () => {} });
  t.after(() => runner.cancel());
  await runner.start();
  const outcome = { label: 'Operator did not answer' };
  runner.observeSnapshot({ state: 'active', handoff: { status: 'missed', fallback: { playbackStatus: 'playing' } }, outcome });
  await settle();
  assert.deepEqual(statuses, []);
  assert.deepEqual(clips, []);
  runner.observeSnapshot({ state: 'review', reason: 'handoff_missed', handoff: { status: 'missed' }, outcome });
  await settle();
  assert.equal(statuses.at(-1).checkpoint, outcome.label);
  assert.deepEqual(clips, []);
});

test('failed clip and preload operations close the owned synthetic call', async t => {
  const failed = async () => { throw new Error('Could not load the audio'); };
  for (const { script, overrides } of [
    { script: { steps: [{ run: ({ speak }) => speak('first') }] }, overrides: { playScenarioClip: failed } },
    { script: { steps: [], preload: ['first'] }, overrides: { preloadScenarioClips: failed } },
  ]) {
    const { runner, clips, statuses } = harness(script, overrides);
    t.after(() => runner.cancel());
    await runner.start();
    await settle();
    assert.deepEqual(clips, ['hangup']);
    assert.equal(statuses.at(-1).checkpoint, 'Could not load the audio');
  }
});

test('failed status sync closes a live synthetic call but a replaced runner leaves the new call alone', async t => {
  for (const replaced of [false, true]) {
    let rejectStatus;
    const pending = new Promise((_, reject) => { rejectStatus = reject; });
    const { runner, clips, statuses } = harness({
      steps: [{ expect: 'the caller reply', until: () => false }],
    }, {}, { request: () => pending });
    t.after(() => runner.cancel());
    await runner.start();
    runner.pause();
    await settle();
    if (replaced) runner.cancel();
    rejectStatus(new Error('Playback status unavailable'));
    await settle();
    assert.deepEqual(clips, replaced ? [] : ['hangup']);
    assert.equal(statuses.at(-1).status, replaced ? 'paused' : 'failed');
  }
});
