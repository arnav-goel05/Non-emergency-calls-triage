import assert from 'node:assert/strict';
import test from 'node:test';
import { handoffContext } from '../public/spf-handoff-context.js';

const handoff = { transferId: 'requested', requestedAfterSequence: 1, priority: 'urgent' };
function turn(sequence, text, speaker = 'caller') {
  return { sequence, eventId: 'e' + sequence, offsetMs: sequence * 3000, streamId: speaker + ':provider', speaker, text };
}
const english = turn(1, 'My neighbour is shouting.');
const malay = turn(2, 'Dia ugut nak cederakan saya.');
const translations = { e2: { language: 'ms', status: 'ready', english: 'He threatened to hurt me.' } };

test('handoff language follows caller turn order, surviving late work, proper nouns and short answers', () => {
  const snapshot = { transcript: [english, malay, turn(3, 'Speak Tamil please.', 'operator'),
    turn(4, 'My phone is here.', 'assistant'), turn(5, 'Toa Payoh Central.'), turn(6, 'PayNow'), turn(7, '183'),
    turn(8, 'Ya, betul.')], translations: {
    e2: { language: 'ms', status: 'pending' }, e8: { language: 'ms', status: 'ready', english: 'Yes, correct.' },
  } };
  assert.deepEqual(handoffContext(snapshot), []);
  snapshot.handoff = handoff;
  assert.deepEqual(handoffContext(snapshot), [{ label: 'Language', value: 'English · observed', anchors: ['e1'] }]);
  snapshot.translations.e2 = translations.e2;
  assert.deepEqual(handoffContext(snapshot), [{ label: 'Language', value: 'Malay · switched from English', anchors: ['e2', 'e1'] }]);
  snapshot.transcript.push(turn(9, 'I am inside.'));
  assert.deepEqual(handoffContext(snapshot), [{ label: 'Language', value: 'English · switched from Malay', anchors: ['e9', 'e2'] }]);
  snapshot.translations.e2 = { status: 'unavailable', language: 'ms' };
  assert.deepEqual(handoffContext(snapshot), [{ label: 'Language', value: 'English · observed', anchors: ['e9'] }]);
});

test('a stated preference is distinct from an observation and linked to its complete source', () => {
  const snapshot = { handoff, translations, transcript: [english, malay,
    turn(3, 'I do not want Tamil.'), turn(4, 'He said “I prefer Tamil.”')] };
  assert.equal(handoffContext(snapshot)[0].value, 'English · switched from Malay');
  snapshot.transcript.push(turn(5, 'Can we speak '), { ...turn(6, 'Mandarin?'), offsetMs: 15100 });
  assert.deepEqual(handoffContext(snapshot), [{ label: 'Language', value: 'Mandarin · caller preference', anchors: ['e5', 'e6'] }]);
  snapshot.transcript.push(turn(7, 'Saya lebih suka bahasa Tamil.'));
  snapshot.translations = { ...translations, e7: { language: 'ms', status: 'ready', english: 'I prefer Tamil.' } };
  assert.deepEqual(handoffContext(snapshot), [{ label: 'Language', value: 'Tamil · caller preference', anchors: ['e7'] }]);
});

test('only qualified caller pauses remain linked through takeover, failure and review', () => {
  const snapshot = { transcript: [malay, turn(3, 'Yes?', 'assistant')], observations: { e3: 'Long pause', e2: 'Unknown' } };
  assert.deepEqual(handoffContext({ ...snapshot, handoff }), []);
  snapshot.observations.e2 = 'Long pause';
  for (const status of ['waiting', 'connecting', 'connected', 'failed', 'missed', 'disconnected', 'completed']) {
    assert.deepEqual(handoffContext({ ...snapshot, handoff: { ...handoff, status } }), [
      { label: 'Speech', value: 'Caller took a long pause mid-turn.', anchors: ['e2'] },
    ]);
  }
  assert.deepEqual(handoffContext({ ...snapshot, handoff, state: 'reset' }), []);
  assert.deepEqual(handoffContext({ ...snapshot, handoff, transcript: [] }), []);
});

test('only a simulated handoff can supply new caller context after the recording cutoff', () => {
  const snapshot = { transcript: [english, malay, turn(3, '“I prefer Mandarin.”')], translations,
    handoff: { ...handoff, connectedAfterSequence: 1, status: 'connected' } };
  assert.equal(handoffContext(snapshot)[0].value, 'English · observed');
  snapshot.handoff.simulated = true;
  assert.equal(handoffContext(snapshot)[0].value, 'Malay · switched from English');
});
