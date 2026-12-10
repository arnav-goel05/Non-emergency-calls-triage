import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpfPolicy } from '../server/spf-policy.js';

function fixture() {
  const timers = new Map();
  const transcript = [];
  const state = { transcript };
  const speech = [];
  const clock = {
    setTimeout(callback, duration) {
      const timer = Symbol();
      timers.set(timer, { callback, at: now + duration });
      return timer;
    },
    clearTimeout: timer => timers.delete(timer),
  };
  let now = 0;
  function advance(to) {
    assert.ok(to >= now);
    const nextTimer = () => [...timers].sort(([, a], [, b]) => a.at - b.at)[0];
    for (let next = nextTimer(); next?.[1].at <= to; next = nextTimer()) {
      const [timer, { callback, at }] = next;
      now = at;
      timers.delete(timer);
      callback();
    }
    now = to;
  }
  const cancellations = [];
  const policy = createSpfPolicy({
    snapshot: () => state,
    update: patch => Object.assign(state, patch),
    speak: next => speech.push(next),
    cancelSpeech: reason => cancellations.push(reason),
    diagnostic() {},
    broadcast() {},
    end() {},
  }, { clock, handoff: { setTimer: clock.setTimeout, clearTimer: clock.clearTimeout } });
  policy.onEvent({ type: 'call', state: 'active' });
  policy.onEvent({ type: 'media', state: 'connected', offsetMs: now });
  function fragment(text, offsetMs = now, speaker = 'caller') {
    const sequence = transcript.length;
    const eventId = `fragment-${sequence}`;
    const item = { eventId, offsetMs, endMs: offsetMs + 200, speaker, text, sequence };
    transcript.push(item);
    policy.onEvent({ type: 'fragment', ...item });
    return eventId;
  }
  return {
    advance, cancellations, fragment, speech, state,
    feed(deltas, start) {
      for (const [text, offsetMs, arrival] of deltas) {
        advance(start + arrival);
        fragment(text, offsetMs);
      }
    },
    media: state => policy.onEvent({ type: 'media', state, offsetMs: now }),
    playback: (id, state) => policy.onEvent({ type: 'playback', id, state, offsetMs: now }),
  };
}

test('alerts on a complete caller danger clause during continuous speech and upgrades the same handoff', () => {
  const run = fixture();
  run.fragment('Could I speak to a human operator?');
  run.advance(850);
  const transfer = run.state.handoff;
  assert.equal(transfer.priority, 'ordinary');

  run.media('speech_started');
  run.fragment('The noise started hours ago.');
  run.fragment('He is kicking my ');
  const firstId = run.state.transcript.at(-1).eventId;
  run.advance(2_500);
  assert.equal(run.state.handoff.priority, 'ordinary');
  const secondId = run.fragment('door right now!');
  assert.equal(run.state.handoff.priority, 'urgent');
  assert.equal(run.state.handoff.transferId, transfer.transferId);
  assert.deepEqual(run.state.handoff.evidenceIds, [firstId, secondId]);
  run.fragment('He has a knife. I have more to tell you.');
  run.advance(5_000);
  assert.deepEqual(run.speech.map(({ id }) => id), ['handoff-notice']);
});

test('an unresolved danger cue waits for the safety question while quoted, fictional and negated cues do not alert', () => {
  const run = fixture();
  run.media('speech_started');
  run.fragment('He has a knife');
  run.advance(1_000);
  assert.equal(run.state.handoff, undefined);
  run.fragment(' in a movie. The actor says, “He is attacking me right now.”');
  run.fragment(' He is not attacking anyone.');
  run.fragment(' He is stabbing someone.', undefined, 'assistant');
  run.media('speech_ended');
  run.advance(1_850);
  assert.equal(run.state.handoff, undefined);
  assert.deepEqual(run.speech, []);

  run.media('speech_started');
  run.fragment('I think my neighbour is being attacked. I heard someone scream.');
  run.advance(3_000);
  assert.deepEqual(run.speech, []);
  run.media('speech_ended');
  run.advance(3_850);
  assert.equal(run.state.urgency, 'uncertain');
  assert.deepEqual(run.speech.map(({ id }) => id), ['handoff-safety-question']);
});

test('the live scam-caption pacing and a 762 ms mid-turn pause preserve the transfer and defer bank guidance', () => {
  const run = fixture();
  run.media('speech_started');
  run.feed([
    [' I', 400, 0], [' think', 600, 204], [' I', 800, 418], [' was', 1000, 571],
    [' scammed', 1400, 967], ['. I', 1800, 1358], [' transferred', 2200, 1779],
    [' four hundred', 2800, 2420], [' and', 3000, 2642], [' eighty', 3200, 2769],
    [' dollars', 3600, 3198], [' ten', 3800, 3403], [' minutes', 4000, 3602], [' ago', 4400, 4009],
  ], 0);
  run.advance(4_508); // The first 4,238 ms of speech plus the mic's 270 ms hangover.
  run.media('speech_ended');
  run.advance(5_147); // Speech resumed at 5,000 ms and the mic reported it 147 ms later.
  run.media('speech_started');
  run.advance(5_358);
  assert.deepEqual(run.speech, []);
  run.feed([
    ['. It', 5150, 0], [' happened', 5300, 500], [' after', 5600, 900],
    [' I', 5800, 1100], [' received', 5900, 1400], [' a message.', 6200, 1800],
  ], 5_400);
  run.advance(13_751);
  assert.deepEqual(run.speech, []);
  run.media('speech_ended');
  run.advance(14_600);
  assert.deepEqual(run.speech, []);
  run.advance(14_601);
  assert.deepEqual(run.speech.map(({ id }) => id), ['scam-bank-first']);
  const details = Object.fromEntries(run.state.details.map(detail => [detail.label, detail]));
  assert.equal(details['Money transfer'].value, 'Transferred');
  assert.equal(details['Transfer timing'].value, 'ten minutes ago');
  assert.equal(details['Transfer amount'].value, 'four hundred and eighty dollars');
  assert.equal(details['Transfer amount'].evidence[0].offsetMs, 2800);

  run.playback('scam-bank-first', 'started');
  run.media('speech_started');
  run.fragment('Okay.');
  run.playback('scam-bank-first', 'completed');
  run.advance(15_000);
  assert.deepEqual(run.speech.map(({ id }) => id), ['scam-bank-first']);
  assert.deepEqual(run.cancellations, []);
  run.media('speech_ended');
  run.advance(15_850);
  assert.equal(run.speech.length, 2);
  assert.match(run.speech[1].text, /four hundred and eighty dollars/);
  assert.notEqual(run.state.outcome.status, 'draft-ready');
});

test('late word-by-word MRT denial supports operator guidance and a later Downtown Line correction', () => {
  const run = fixture();
  run.fragment('I left my backpack on the East West Line MRT.');
  run.advance(850);
  const question = run.speech.at(-1);
  assert.equal(question.route, 'clarify-theft');
  run.playback(question.id, 'started');
  run.playback(question.id, 'completed');

  run.feed([
    ['. I', 11600, 0], [' do', 11800, 193], [' not', 12000, 395], [' have', 12200, 603],
    [' any', 12400, 759], [' reason to', 12800, 1245], [' think', 13000, 1370],
    [' someone', 13400, 1817], [' stole', 13600, 2010], [' it', 13800, 2183],
  ], 12_000);
  assert.equal(run.speech.length, 1);
  run.advance(15_033);
  const smrt = run.speech.at(-1);
  assert.equal(smrt.route, 'smrt');
  assert.equal(run.state.details.find(({ label }) => label === 'Reason to suspect theft').value, 'No');
  run.playback(smrt.id, 'started');
  run.playback(smrt.id, 'completed');

  const correction = run.fragment('Sorry, it was the Downtown Line.');
  run.advance(15_883);
  const sbs = run.speech.at(-1);
  assert.equal(sbs.route, 'sbs-transit');
  assert.equal(sbs.evidence.find(({ eventId }) => eventId === correction).text, 'Downtown Line');
  assert.deepEqual(run.speech.map(({ route }) => route), ['clarify-theft', 'smrt', 'sbs-transit']);
});
