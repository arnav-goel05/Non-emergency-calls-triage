import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpfRecovery, SPF_RECOVERY_PROMPTS } from '../server/spf-recovery.js';

function setup(options = {}) {
  let now = 0;
  const jobs = new Map();
  const diagnostics = [];
  const spoken = [];
  const statuses = [];
  const outcomes = [];
  const endings = [];
  const transfers = [];
  let urgency = false;
  const clock = {
    setTimeout(callback, delay) {
      const id = Symbol();
      jobs.set(id, { at: now + delay, callback });
      return id;
    },
    clearTimeout: id => jobs.delete(id),
  };
  function tick(ms) {
    const destination = now + ms;
    while (true) {
      const next = [...jobs.entries()].filter(([, job]) => job.at <= destination)
        .sort((first, second) => first[1].at - second[1].at)[0];
      if (!next) break;
      const [id, job] = next;
      jobs.delete(id);
      now = job.at;
      job.callback();
    }
    now = destination;
  }
  const call = {
    diagnostic: (event, payload) => diagnostics.push({ event, payload, time: now }),
    speak: item => spoken.push(item),
    update(patch) {
      if (patch.outcome) outcomes.push(patch.outcome);
      if (Object.hasOwn(patch, 'conversationStatus')) statuses.push(patch.conversationStatus);
    },
    end: reason => endings.push(reason),
  };
  const handoff = {
    request: request => transfers.push(request),
    ownsConversation: () => transfers.length > 0,
    hasUrgency: () => urgency,
  };
  const recovery = createSpfRecovery({ call, handoff, clock, ...options });
  const event = (type, fields) => recovery.onEvent({ type, offsetMs: now, ...fields });
  const playback = (state, id = 'demo-disclosure') => event('playback', { id, state });
  const media = (state, payload) => event('media', { state, ...payload });
  const fragment = (eventId, text, fields) => event('fragment', {
    speaker: 'caller', streamId: eventId, eventId, text, ...fields,
  });
  const ready = () => {
    playback('started');
    playback('completed');
    event('call', { state: 'active' });
    media('connected');
  };
  const assess = (intent, ...evidenceIds) => event('assessment', { intent, evidenceIds });
  const silenceTimerEvents = () => diagnostics.filter(({ event }) => event.startsWith('policy.silence_timer_'));
  return {
    clock, tick, event, playback, media, fragment, ready, assess, diagnostics, spoken, outcomes, endings,
    transfers, statuses, silenceTimerEvents, stopSilence: recovery.stopSilence, urgent: () => { urgency = true; },
  };
}

test('times both waits from their actual audible completion and checks once', () => {
  const run = setup();
  run.event('call', { state: 'active' });
  run.media('connected');
  run.playback('started');
  run.tick(30_000);
  assert.equal(run.spoken.length, 0);
  run.playback('completed');
  run.tick(7_999);
  assert.equal(run.spoken.length, 0);
  run.tick(1);
  assert.deepEqual(run.spoken.map(item => item.id), [SPF_RECOVERY_PROMPTS.silence]);
  run.playback('started', SPF_RECOVERY_PROMPTS.silence);
  run.tick(30_000);
  assert.deepEqual(run.endings, []);
  run.playback('completed', SPF_RECOVERY_PROMPTS.silence);
  run.tick(9_999);
  assert.deepEqual(run.endings, []);
  run.tick(1);
  assert.deepEqual(run.endings, ['no_response']);
  assert.deepEqual(run.outcomes, [{ status: 'unresolved', label: 'No response · unresolved', code: 'no_response' }]);
  assert.deepEqual(run.silenceTimerEvents().map(event => [event.event, event.payload.id, event.time]), [
    ['policy.silence_timer_started', 'initial', 30_000],
    ['policy.silence_timer_expired', 'initial', 38_000],
    ['policy.silence_timer_started', 'check', 68_000],
    ['policy.silence_timer_expired', 'check', 78_000],
  ]);
});

test('speech queued at either configurable boundary wins over the silence timer', () => {
  const run = setup({ firstWaitMs: 80, secondWaitMs: 100 });
  run.ready();
  run.clock.setTimeout(() => run.media('speech_started'), 80);
  run.tick(80);
  assert.deepEqual(run.spoken, []);
  run.fragment('caller-first', 'Hello?');
  run.media('speech_ended');
  run.tick(30_000);
  assert.deepEqual(run.spoken, []);
  assert.deepEqual(run.endings, []);

  const checked = setup({ firstWaitMs: 80, secondWaitMs: 100 });
  checked.ready();
  checked.tick(80);
  assert.equal(checked.spoken.length, 1);
  checked.playback('started', SPF_RECOVERY_PROMPTS.silence);
  checked.playback('completed', SPF_RECOVERY_PROMPTS.silence);
  checked.clock.setTimeout(() => checked.media('speech_started'), 100);
  checked.tick(100);
  assert.deepEqual(checked.endings, []);
  checked.tick(3_000);
  checked.fragment('caller-second', 'I am still here');
  checked.media('speech_ended');
  checked.tick(30_000);
  assert.deepEqual(checked.endings, []);
  assert.equal(checked.spoken.length, 1);
  for (const fixture of [run, checked]) {
    assert.equal(fixture.diagnostics.filter(({ event }) => event === 'policy.silence_timer_cancelled.speech').length, 1);
    assert.doesNotMatch(JSON.stringify(fixture.diagnostics), /Hello\?|I am still here/);
    assert.equal(fixture.statuses.at(-1), null);
  }
});

test('ignores an old caller caption and an assistant transcript while playing the check', () => {
  const run = setup();
  run.ready();
  run.tick(8_000);
  run.playback('started', SPF_RECOVERY_PROMPTS.silence);
  run.fragment('assistant-caption', 'Are you still there?', { speaker: 'assistant' });
  run.tick(2_000);
  run.playback('completed', SPF_RECOVERY_PROMPTS.silence);
  run.tick(9_900);
  run.fragment('late-caller-caption', 'Hmmm', { offsetMs: 4_000 });
  run.playback('completed', SPF_RECOVERY_PROMPTS.silence);
  run.tick(100);
  assert.deepEqual(run.endings, ['no_response']);
  assert.equal(run.spoken.length, 1);
});

test('an interrupted check and a never-audible initial prompt cannot qualify silence', () => {
  const interrupted = setup();
  interrupted.ready();
  interrupted.tick(8_000);
  interrupted.playback('started', SPF_RECOVERY_PROMPTS.silence);
  interrupted.media('speech_started');
  interrupted.playback('interrupted', SPF_RECOVERY_PROMPTS.silence);
  interrupted.fragment('caller-1', 'Can you hear me?');
  interrupted.media('speech_ended');
  interrupted.tick(30_000);
  assert.deepEqual(interrupted.endings, []);
  assert.equal(interrupted.spoken.length, 1);

  const stalled = setup();
  stalled.event('call', { state: 'active' });
  stalled.media('connected');
  stalled.playback('stalled');
  stalled.tick(30_000);
  assert.deepEqual(stalled.spoken, []);
});

test('mute and transport loss are excluded from time spent waiting over healthy media', () => {
  const run = setup();
  run.ready();
  run.tick(7_000);
  run.media('muted', { muted: true });
  run.tick(20_000);
  assert.deepEqual(run.spoken, []);
  run.media('unmuted', { muted: false });
  run.tick(8_000);
  run.playback('started', SPF_RECOVERY_PROMPTS.silence);
  run.playback('completed', SPF_RECOVERY_PROMPTS.silence);
  run.tick(9_000);
  run.media('stalled');
  run.tick(60_000);
  assert.deepEqual(run.endings, []);
  run.media('recovered');
  run.tick(9_000);
  run.media('disconnected');
  run.tick(60_000);
  assert.deepEqual(run.endings, []);
  assert.equal(run.spoken.length, 1);
  assert.deepEqual(run.silenceTimerEvents().filter(({ event }) => event.includes('cancelled')).map(({ event }) => event), [
    'policy.silence_timer_cancelled.muted', 'policy.silence_timer_cancelled.stalled', 'policy.silence_timer_cancelled.disconnected',
  ]);
});

test('a transcript gap holds recovery until matching caller evidence arrives', () => {
  const run = setup();
  run.ready();
  run.tick(4_000);
  run.media('speech_started');
  run.tick(600);
  run.media('speech_ended');
  run.media('transcript_gap');
  run.tick(20_000);
  run.fragment('stale', 'Hello?', { offsetMs: 100 });
  run.tick(20_000);
  assert.deepEqual(run.spoken, []);
  run.fragment('matching', 'Hello?', { offsetMs: 4_650 });
  run.tick(30_000);
  assert.deepEqual(run.spoken, []);
  assert.equal(run.statuses.at(-1), null);
  assert.ok(run.diagnostics.some(({ event }) => event === 'policy.caller_transcript_pending'));
  assert.ok(run.diagnostics.some(({ event }) => event === 'policy.caller_transcript_missing'));
});

test('isolated microphone activity during unrelated playback does not create a transcript gap or race the check', () => {
  const run = setup();
  run.ready();
  run.tick(7_500);
  run.playback('started', 'provider-1');
  run.media('speech_started');
  run.tick(500);
  run.media('speech_ended');
  run.tick(1_000);
  assert.deepEqual(run.spoken, []);
  run.playback('completed', 'provider-1');
  run.tick(8_000);
  assert.deepEqual(run.spoken.map(item => item.id), [SPF_RECOVERY_PROMPTS.silence]);
  assert.ok(!run.diagnostics.some(({ event }) => event === 'policy.caller_transcript_pending'));
});

test('asks once for a repeat and uses only a new unclear attempt after audible playback for handoff', () => {
  const run = setup();
  run.ready();
  assert.equal(run.assess('unclear_speech', 'missing'), false);
  run.tick(400);
  run.fragment('unclear-one', '[unintelligible]');
  assert.equal(run.assess('unclear_speech', 'unclear-one'), true);
  run.playback('started', SPF_RECOVERY_PROMPTS.repeat);
  run.tick(1_200);
  run.fragment('overlapping', '[unclear]');
  assert.equal(run.assess('unclear_speech', 'overlapping'), false);
  run.playback('completed', SPF_RECOVERY_PROMPTS.repeat);
  assert.equal(run.assess('unclear_speech', 'unclear-one'), false);
  assert.equal(run.assess('unclear_speech', 'overlapping'), false);
  run.tick(300);
  run.fragment('unclear-two', '[unintelligible]');
  assert.equal(run.assess('unclear_speech', 'unclear-two'), true);
  assert.equal(run.spoken.length, 1);
  assert.deepEqual(run.transfers.map(({ priority, evidenceIds }) => [priority, evidenceIds]), [['ordinary', ['unclear-two']]]);
  run.tick(90_000);
  assert.deepEqual(run.endings, []);
});

test('missing text can support unclear recovery only when the microphone observed a speech attempt', () => {
  const run = setup();
  run.ready();
  assert.equal(run.assess('unclear_speech'), false);
  run.media('transcript_gap');
  assert.equal(run.assess('unclear_speech'), false);
  run.tick(400);
  run.media('speech_started');
  run.tick(400);
  run.media('speech_ended');
  assert.equal(run.assess('unclear_speech'), true);
  run.playback('started', SPF_RECOVERY_PROMPTS.repeat);
  run.tick(1_000);
  run.playback('completed', SPF_RECOVERY_PROMPTS.repeat);
  assert.equal(run.assess('unclear_speech'), false);
  run.tick(400);
  run.media('speech_started');
  run.tick(400);
  run.media('speech_ended');
  assert.equal(run.assess('unclear_speech'), true);
  assert.deepEqual(run.transfers.map(({ priority, evidenceIds }) => [priority, evidenceIds]), [['ordinary', []]]);
});

test('joking never closes the call until a new explicit response to the audible question', () => {
  const run = setup();
  run.ready();
  run.fragment('joke', 'I am only joking.');
  assert.equal(run.assess('apparent_joke', 'joke'), true);
  run.playback('started', SPF_RECOVERY_PROMPTS.joke);
  run.tick(500);
  run.fragment('overlap', 'No thanks');
  assert.equal(run.assess('no_assistance', 'overlap'), false);
  run.playback('completed', SPF_RECOVERY_PROMPTS.joke);
  assert.equal(run.assess('no_assistance', 'overlap'), false);
  run.tick(500);
  run.fragment('vague', 'Relax, I am kidding.');
  assert.equal(run.assess('no_assistance', 'vague'), false);
  assert.deepEqual(run.endings, []);
  run.tick(500);
  run.fragment('decline', 'No, I don’t need help.');
  assert.equal(Boolean(run.assess('no_assistance', 'decline')), true);
  assert.deepEqual(run.endings, ['no_assistance_requested']);
  assert.deepEqual(run.outcomes, [{
    status: 'resolved', label: 'No assistance requested', code: 'no_assistance_requested', evidenceIds: ['decline'],
  }]);
});

test('silence, repeated unintelligible speech, and an explicit decline cannot override urgent handoff', () => {
  const silent = setup();
  silent.ready();
  silent.tick(7_000);
  silent.urgent();
  silent.fragment('danger', 'I need police now.');
  silent.tick(60_000);
  assert.deepEqual(silent.spoken, []);
  assert.deepEqual(silent.endings, []);
  assert.ok(silent.diagnostics.some(({ event }) => event === 'policy.silence_timer_cancelled.handoff'));

  const joke = setup();
  joke.ready();
  joke.fragment('joke', 'I am only joking.');
  joke.assess('apparent_joke', 'joke');
  joke.playback('started', SPF_RECOVERY_PROMPTS.joke);
  joke.playback('completed', SPF_RECOVERY_PROMPTS.joke);
  joke.tick(500);
  joke.urgent();
  joke.fragment('danger', 'He is going to hurt me now.');
  assert.equal(joke.assess('unclear_speech', 'danger'), false);
  joke.fragment('decline', 'No thanks.');
  assert.equal(joke.assess('no_assistance', 'decline'), false);
  joke.tick(90_000);
  assert.deepEqual(joke.endings, []);
  assert.deepEqual(joke.transfers, []);
});

test('resolved routine guidance and call reset disarm outstanding silence timers', () => {
  const guided = setup();
  guided.ready();
  guided.stopSilence();
  guided.tick(20_000);
  assert.deepEqual(guided.spoken, []);
  const reset = setup();
  reset.ready();
  reset.event('call', { state: 'reset' });
  reset.tick(20_000);
  assert.deepEqual(reset.spoken, []);
});

test('a delayed decline fragment cannot close a qualified reply to the assistance check', () => {
  const run = setup();
  run.ready();
  run.fragment('joke', 'I am only joking.');
  assert.equal(run.assess('apparent_joke', 'joke'), true);
  run.playback('started', SPF_RECOVERY_PROMPTS.joke);
  run.playback('completed', SPF_RECOVERY_PROMPTS.joke);
  run.tick(500);
  run.fragment('tail', ' but I need help', { streamId: 'reply', sequence: 2 });
  run.tick(100);
  run.fragment('head', 'No', { streamId: 'reply', sequence: 1 });
  assert.equal(run.assess('no_assistance', 'head'), false);
  assert.equal(run.assess('no_assistance', 'head', 'tail'), false);
  assert.deepEqual(run.endings, []);
});

test('sustained uncaptioned caller speech during the silence check disqualifies a silence outcome', () => {
  const run = setup();
  run.ready();
  run.tick(8_000);
  run.playback('started', SPF_RECOVERY_PROMPTS.silence);
  run.media('speech_started');
  run.tick(850);
  run.media('speech_ended');
  run.playback('completed', SPF_RECOVERY_PROMPTS.silence);
  run.tick(20_000);
  assert.deepEqual(run.endings, []);
  assert.ok(run.diagnostics.some(({ event }) => event === 'policy.caller_transcript_pending'));
  assert.equal(run.assess('unclear_speech'), true);
});

test('closes on the full explicit decline and records every fragment in provider order', () => {
  const run = setup();
  run.ready();
  run.fragment('joke', 'I am only joking.');
  run.assess('apparent_joke', 'joke');
  run.playback('started', SPF_RECOVERY_PROMPTS.joke);
  run.playback('completed', SPF_RECOVERY_PROMPTS.joke);
  run.tick(500);
  run.fragment('tail', ' thanks.', { streamId: 'reply', sequence: 2 });
  run.tick(100);
  run.fragment('head', 'No,', { streamId: 'reply', sequence: 1 });
  assert.equal(Boolean(run.assess('no_assistance', 'tail', 'head')), true);
  assert.deepEqual(run.outcomes[0].evidenceIds, ['head', 'tail']);
});
