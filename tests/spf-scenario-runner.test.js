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

test('the MRT scenario matches the current guidance and waits for the audible reply to a fresh caller goodbye', async t => {
  const { runner, clips, statuses } = harness(mrtScenario);
  t.after(() => runner.cancel());
  await runner.start();
  await settle();
  const clipNames = () => clips.map(clip => clip.split('/').at(-1));
  const output = (id, state, text, channel = 'local') => runner.observeOutput({ id, state, text, channel });
  const playedGuidance = speechId => ({ state: 'active', nextSteps: [{ speechId, playbackStatus: 'played' }] });
  const first = 'lost-property:1:clarify-theft';
  const initial = 'lost-property:2:smrt';
  const corrected = 'lost-property:4:sbs-transit';

  output('provider-1', 'ended', 'Okay.', 'native');
  output(first, 'playing');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3']);

  output(first, 'ended');
  await settle();
  output(initial, 'ended');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3', 'north-south-line.mp3']);
  runner.observeSnapshot(playedGuidance(initial));
  await settle();

  output('lost-property:3:sbs-transit', 'ended');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3', 'north-south-line.mp3', 'downtown-line.mp3']);
  runner.observeSnapshot(playedGuidance(corrected));
  await settle();
  assert.equal(clipNames().length, 3);
  const oldCaller = { speaker: 'caller', eventId: 'old-caption', text: ' Goodbye.' };
  runner.observeSnapshot({ ...playedGuidance(corrected), transcript: [oldCaller] });
  output('provider-2', 'playing', 'Take care.', 'native');
  output(corrected, 'ended');
  await settle();
  const throughGoodbye = ['backpack.mp3', 'north-south-line.mp3', 'downtown-line.mp3', 'thanks.mp3'];
  assert.deepEqual(clipNames(), throughGoodbye);

  // Neither the previous turn's farewell nor an isolated acknowledgment can close the call.
  output('provider-2', 'ended', 'Take care.', 'native');
  output('provider-3', 'playing', 'Thanks for clarifying.', 'native');
  output('provider-3', 'ended', 'Thanks for clarifying.', 'native');
  output('provider-4', 'ended', 'Take care.', 'native');
  await settle();
  assert.deepEqual(clipNames(), throughGoodbye);

  output('provider-5', 'playing', 'Take care.', 'native');
  output('provider-5', 'ended', 'Take care.', 'native');
  await settle();
  assert.deepEqual(clipNames(), throughGoodbye);
  const goodbye = { speaker: 'caller', eventId: 'final-caption', text: ' Goodbye.' };
  runner.observeSnapshot({ ...playedGuidance(corrected), transcript: [oldCaller, goodbye] });
  await settle();
  assert.deepEqual(clipNames(), [...throughGoodbye, 'hangup']);
  assert.equal(statuses.at(-1).status, 'completed');
});

test('a fresh caller goodbye does not advance an acknowledgment or an in-progress farewell', async t => {
  const { runner, clips } = harness(mrtScenario);
  t.after(() => runner.cancel());
  await runner.start();
  await settle();
  runner.observeOutput({ id: 'lost-property:1:clarify-theft', state: 'ended' });
  await settle();
  for (const speechId of ['lost-property:2:smrt', 'lost-property:3:sbs-transit']) {
    runner.observeSnapshot({ state: 'active', nextSteps: [{ speechId, playbackStatus: 'played' }] });
    runner.observeOutput({ id: speechId, state: 'ended' });
    await settle();
  }
  runner.observeSnapshot({ state: 'active', transcript: [
    { speaker: 'caller', eventId: 'good', text: ' Good' },
    { speaker: 'caller', eventId: 'bye', text: 'bye.' },
  ] });
  const native = (id, state, text) => runner.observeOutput({ id, state, text, channel: 'native' });
  native('provider-1', 'playing', 'Thanks for clarifying.');
  native('provider-1', 'ended', 'Thanks for clarifying.');
  native('provider-2', 'playing', 'Okay. Take care of the report at the station.');
  native('provider-2', 'ended', 'Okay. Take care of the report at the station.');
  native('provider-3', 'playing', 'You’re welcome.');
  native('provider-3', 'ended', 'You’re welcome.');
  await settle();
  assert.equal(clips.length, 4);
  native('provider-4', 'playing', 'You’re welcome. Take care');
  await settle();
  assert.equal(clips.length, 4);
  native('provider-4', 'ended', 'You’re welcome. Take care');
  await settle();
  assert.equal(clips.at(-1), 'hangup');
});

test('the MRT closing checkpoint accepts complete goodbye variants', () => {
  const close = mrtScenario.steps.at(-1).until;
  const snapshot = { transcript: [{ eventId: 'goodbye', speaker: 'caller', text: 'Goodbye.' }] };
  for (const text of ['Goodbye!', 'Good bye.', 'Bye-bye!', 'Have a nice day.']) {
    assert.equal(close({
      snapshot,
      closingCallerCaptionIds: new Set(),
      output: [{ channel: 'native', state: 'ended', startedThisTurn: true, text }],
    }), true, text);
  }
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

test('an expired wait retries the checkpoint without replaying the previous clip', async t => {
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
  const { runner, clips, statuses } = harness(script);
  t.after(() => runner.cancel());
  await runner.start();
  await reached;
  await new Promise(resolve => setTimeout(resolve, 25));
  assert.deepEqual(statuses.at(-1), { status: 'waiting', checkpoint: 'a reply', paused: true });
  runner.observeOutput({ id: 'reply', state: 'ended' });
  runner.resume();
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

test('the expected missed urgent handoff may arrive before fallback completion is observed', async t => {
  const { runner, clips, statuses } = harness(scenarioScripts['urgent-no-answer']);
  t.after(() => runner.cancel());
  await runner.start();
  await settle();
  runner.observeOutput({ id: 'neighbour-intake', state: 'ended' });
  await settle();
  const fallback = 'handoff-emergency-fallback';
  runner.observeSnapshot({
    state: 'review', reason: 'handoff_missed',
    handoff: { status: 'missed', priority: 'urgent', transferId: 'transfer', evidenceIds: ['danger'],
      fallback: { playbackStatus: 'played' } },
  });
  await settle();
  assert.deepEqual(statuses, []);
  runner.observeOutput({ id: fallback, state: 'ended' });
  await settle();
  assert.equal(clips.length, 2);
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

test('paused scam confirmation rechecks the current completed readback before playing', async t => {
  const corrected = scenarioScripts['recent-scam-transfer'].steps[4];
  const loading = Promise.withResolvers();
  const playedClips = [];
  let loadAttempts = 0;
  const { runner, clips, statuses } = harness({ steps: [corrected] }, {
    async playScenarioClip(url, { beforePlay }) {
      loadAttempts += 1;
      await loading.promise;
      await beforePlay();
      playedClips.push(url.split('/').at(-1));
    },
  });
  t.after(() => runner.cancel());
  const draft = (title, draftRevision, amount) => {
    const text = 'You reported a money transfer of S$' + amount + ' ten minutes ago.';
    runner.observeSnapshot({ state: 'active', nextSteps: [{ title, draftRevision, text }] });
  };
  const readback = (revision, amount) => runner.observeOutput({
    id: 'scam-report-review-' + revision, channel: 'local', state: 'ended',
    text: 'Please check this report draft. You reported a money transfer of S$' + amount +
      ' ten minutes ago. Is that correct?',
  });
  await runner.start();
  draft('Draft awaiting confirmation', 2, 485);
  readback(2, 485);
  assert.equal(loadAttempts, 1);
  runner.pause();
  draft('Draft awaiting readback', 3, 486);
  loading.resolve();
  await settle();
  assert.deepEqual(playedClips, []);
  assert.equal(statuses.at(-1).status, 'paused');

  runner.resume();
  await settle();
  assert.deepEqual(playedClips, []);
  assert.deepEqual(clips, []);
  assert.equal(statuses.at(-1).status, 'waiting');
  assert.equal(statuses.at(-1).checkpoint, corrected.expect);

  // A current draft for the same amount still requires the current revision's readback.
  draft('Draft awaiting confirmation', 4, 485);
  runner.resume();
  await settle();
  assert.deepEqual(playedClips, []);
  assert.deepEqual(clips, []);
  readback(4, 485);
  await settle();
  assert.equal(loadAttempts, 2);
  assert.deepEqual(playedClips, ['confirm-draft.mp3']);
  assert.deepEqual(clips, ['hangup']);
  assert.equal(statuses.at(-1).status, 'completed');
});
