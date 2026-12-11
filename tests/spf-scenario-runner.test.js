import test from 'node:test';
import assert from 'node:assert/strict';
import { createSpfScenarioRunner } from '../public/spf-scenario-runner.js';
import { mrtScenario } from '../public/spf-scenario-mrt.js';

const settle = () => new Promise(resolve => setImmediate(resolve));

function harness(script, voiceOverrides = {}) {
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
    ...voiceOverrides,
  };
  const runner = createSpfScenarioRunner({
    script, voice,
    request: async (route, body) => { requests.push({ route, ...body }); },
    onStatus: status => statuses.push(status),
  });
  return { runner, clips, statuses, requests };
}

test('the MRT scenario waits for the matching response to finish each turn', async t => {
  const { runner, clips, statuses } = harness(mrtScenario);
  t.after(() => runner.cancel());
  await runner.start();
  await settle();
  const clipNames = () => clips.map(clip => clip.split('/').at(-1));
  const output = (id, state, text, channel = 'local') => runner.observeOutput({ id, state, text, channel });

  output('provider-1', 'ended', 'Okay.', 'native');
  output('lost-property:1:clarify-theft', 'playing');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3']);

  output('lost-property:1:clarify-theft', 'ended');
  await settle();
  output('lost-property:2:smrt', 'ended');
  await settle();
  output('lost-property:2:smrt', 'ended');
  output('lost-property:3:sbs-transit', 'playing');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3', 'north-south-line.mp3', 'downtown-line.mp3']);

  output('lost-property:3:sbs-transit', 'ended');
  await settle();
  output('provider-2', 'playing', 'You’re welcome.', 'native');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3', 'north-south-line.mp3', 'downtown-line.mp3', 'thanks.mp3']);
  output('provider-2', 'ended', 'You’re welcome.', 'native');
  await settle();
  assert.deepEqual(clipNames(), ['backpack.mp3', 'north-south-line.mp3', 'downtown-line.mp3', 'thanks.mp3', 'hangup']);
  assert.equal(statuses.at(-1).status, 'completed');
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
