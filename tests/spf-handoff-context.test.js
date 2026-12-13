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

test('direct requests override the last observation and corrections replace their evidence', () => {
  for (const [text, language] of [
    ['I prefer to speak Tamil.', 'Tamil'],
    ['I would like to speak in Tamil please.', 'Tamil'],
    ['Please speak English with me from now on.', 'English'],
    ['Tamil please.', 'Tamil'],
  ]) {
    const snapshot = { handoff, translations, transcript: [malay, turn(3, text)] };
    assert.deepEqual(handoffContext(snapshot), [
      { label: 'Language', value: language + ' · caller preference', anchors: ['e3'] },
    ], text);
    snapshot.transcript.push(turn(4, 'Actually, English please.'));
    assert.deepEqual(handoffContext(snapshot), [
      { label: 'Language', value: 'English · caller preference', anchors: ['e4'] },
    ]);
  }
});

test('only the caller withdrawing the active preference clears it and restores observed language', () => {
  const snapshot = { handoff, translations, transcript: [malay, turn(3, 'Tamil please.'),
    turn(4, 'I don’t want Mandarin anymore.'), turn(5, 'I don’t want Tamil anymore.', 'operator'),
    turn(6, 'She said “I don’t want Tamil anymore.”'), turn(7, '“I prefer Mandarin.”')] };
  assert.deepEqual(handoffContext(snapshot), [
    { label: 'Language', value: 'Tamil · caller preference', anchors: ['e3'] },
  ]);
  snapshot.transcript.push(turn(8, 'I don’t want Tamil anymore.'));
  assert.deepEqual(handoffContext(snapshot), [
    { label: 'Language', value: 'English · switched from Malay', anchors: ['e8', 'e2'] },
  ]);
});

test('quoted speech and repeated acknowledgements alone cannot establish a switch', () => {
  for (const text of ['“I need help now.”', "'I need help now.'", 'Please, please, please.', 'Yes I do.']) {
    assert.deepEqual(handoffContext({ handoff, translations, transcript: [malay, turn(3, text)] }), [
      { label: 'Language', value: 'Malay · observed', anchors: ['e2'] },
    ], text);
  }
});

test('adjacent requests in one bubble and late translated withdrawals use the caller’s evidence', () => {
  const snapshot = { handoff, transcript: [malay, turn(3, 'Tamil please.'),
    { ...turn(4, ' Actually, English please.'), offsetMs: 9200 }, turn(5, 'Saya tidak mahu bahasa Inggeris lagi.')],
    translations: { ...translations, e5: { language: 'ms', status: 'pending' } } };
  assert.deepEqual(handoffContext(snapshot), [
    { label: 'Language', value: 'English · caller preference', anchors: ['e3', 'e4'] },
  ]);
  snapshot.translations.e5 = { language: 'ms', status: 'ready', english: "I don't want English anymore." };
  assert.deepEqual(handoffContext(snapshot), [
    { label: 'Language', value: 'Malay · observed', anchors: ['e5'] },
  ]);
});

test('standalone corrections and withdrawals count alongside ordinary caller speech', () => {
  for (const [text, value] of [
    ['I don’t want Tamil anymore. My bag is gone.', 'English · observed'],
    ['Actually, English please. I’m scared.', 'English · caller preference'],
    ['My bag is gone. Mandarin please.', 'Mandarin · caller preference'],
    ['“He ran away.” English please.', 'English · caller preference'],
    ['Malay please. My bag is gone. English please.', 'English · caller preference'],
  ]) {
    assert.deepEqual(handoffContext({ handoff, transcript: [turn(1, 'Tamil please.'), turn(2, text)] }), [
      { label: 'Language', value, anchors: ['e2'] },
    ], text);
  }
});

test('reported requests and sentences inside quotes cannot change a caller preference', () => {
  for (const text of [
    'My bag is gone. She said English please.',
    'She said “Wait. English please. Come here.”',
    "He said 'I can't hear. I don't want Tamil anymore. Speak up.'",
    'He said "Wait. Mandarin please.',
  ]) {
    assert.deepEqual(handoffContext({ handoff, transcript: [turn(1, 'Tamil please.'), turn(2, text)] }), [
      { label: 'Language', value: 'Tamil · caller preference', anchors: ['e1'] },
    ], text);
  }
});

test('acknowledgements and auxiliary replies need meaningful content to signal a switch', () => {
  for (const text of ['Oh, I see.', 'Yes, I can.', 'No, I can’t.', 'Yeah, I will.', 'Okay, I understand.']) {
    assert.deepEqual(handoffContext({ handoff, translations, transcript: [malay, turn(3, text)] }), [
      { label: 'Language', value: 'Malay · observed', anchors: ['e2'] },
    ], text);
  }
  assert.deepEqual(handoffContext({ handoff, translations, transcript: [malay, turn(3, 'Yes, I can hear him.')] }), [
    { label: 'Language', value: 'English · switched from Malay', anchors: ['e3', 'e2'] },
  ]);
});

test('quoted caller speech stays masked across separate bubbles until the closing mark', () => {
  const transcript = [turn(1, 'Tamil please.'), turn(2, 'He said “Wait.'), turn(3, 'English please.'), turn(4, 'Come here.”')];
  for (const translations of [{}, { e3: { status: 'ready', language: 'ms', english: 'English please.' } }]) {
    assert.deepEqual(handoffContext({ handoff, transcript, translations }), [
      { label: 'Language', value: 'Tamil · caller preference', anchors: ['e1'] },
    ]);
  }
  transcript.push(turn(5, 'Malay please.'));
  assert.equal(handoffContext({ handoff, transcript })[0].value, 'Malay · caller preference');
  assert.deepEqual(handoffContext({ handoff, translations, transcript: [malay,
    turn(3, 'He said “Wait.'), turn(4, 'I need help now.'), turn(5, 'Come here.”')] }), [
    { label: 'Language', value: 'Malay · observed', anchors: ['e2'] },
  ]);
});

test('a direct language directive can lead into another clause without treating reported speech as a request', () => {
  for (const [text, value] of [
    ['Actually, English please, I’m scared.', 'English · caller preference'],
    ['I don’t want Tamil anymore, my bag is gone.', 'English · observed'],
    ['Please, speak Mandarin, I can’t hear.', 'Mandarin · caller preference'],
    ['He said, English please, I’m scared.', 'Tamil · caller preference'],
  ]) {
    assert.equal(handoffContext({ handoff, transcript: [turn(1, 'Tamil please.'), turn(2, text)] })[0].value, value, text);
  }
});

test('late translation can reveal a quote spanning several caller bubbles', () => {
  const transcript = [turn(1, 'Tamil please.'), turn(2, 'Dia kata tunggu.'), turn(3, 'English please.'), turn(4, 'Mari sini.')];
  const translations = {
    e2: { language: 'ms', status: 'ready', english: 'He said “Wait.' },
    e4: { language: 'ms', status: 'ready', english: 'Come here.”' },
  };
  assert.deepEqual(handoffContext({ handoff, transcript, translations }), [
    { label: 'Language', value: 'Tamil · caller preference', anchors: ['e1'] },
  ]);
});

test('each clause needs its own evidence of a language switch after a translated turn', () => {
  const transcript = [turn(1, 'Saya di dalam.')];
  const translations = { e1: { status: 'ready', language: 'ms', english: 'I am inside.' } };
  for (const text of ['Uh, I see.', 'Yes, I know.', 'I see, I know.', 'Well, I do understand.',
    'I see. Toa Payoh Central.', 'Yes I know.', 'I got it.', 'Uh, yes, I understand you.']) {
    assert.deepEqual(handoffContext({ handoff, translations, transcript: [...transcript, turn(2, text)] }), [
      { label: 'Language', value: 'Malay · observed', anchors: ['e1'] },
    ], text);
  }
  for (const text of ['The door is locked.', 'Both windows were open.', 'Yes, I know his name.', 'Uh, I see him.']) {
    assert.deepEqual(handoffContext({ handoff, translations, transcript: [...transcript, turn(2, text)] }), [
      { label: 'Language', value: 'English · switched from Malay', anchors: ['e2', 'e1'] },
    ], text);
  }
});

test('trailing attribution and corrections qualify the preceding directive before applying it', () => {
  for (const text of ['I prefer Tamil, he said.', 'English please, my neighbour asked.',
    'I don’t want Malay anymore, she told me.', 'I prefer Tamil, actually English please, he said.']) {
    assert.deepEqual(handoffContext({ handoff, transcript: [turn(1, 'Malay please.'), turn(2, text)] }), [
      { label: 'Language', value: 'Malay · caller preference', anchors: ['e1'] },
    ], text);
  }
  for (const text of ['I prefer Tamil, actually English please.', 'Tamil, please, actually, English, please.',
    'I prefer Tamil, no, I mean English please.']) {
    assert.deepEqual(handoffContext({ handoff, transcript: [turn(1, text)] }), [
      { label: 'Language', value: 'English · caller preference', anchors: ['e1'] },
    ], text);
  }
});

test('short opinions and agreement alone preserve the last observation, while incident details update it', () => {
  for (const text of ['I think so.', 'I agree with you.', 'I don’t think so.', 'Yes, I completely agree with that.']) {
    assert.deepEqual(handoffContext({ handoff, translations, transcript: [malay, turn(3, text)] }), [
      { label: 'Language', value: 'Malay · observed', anchors: ['e2'] },
    ], text);
  }
  for (const text of ['The man ran away.', 'A woman called me.', 'I think someone left.', 'I agree with you, the door opened.']) {
    assert.deepEqual(handoffContext({ handoff, translations, transcript: [malay, turn(3, text)] }), [
      { label: 'Language', value: 'English · switched from Malay', anchors: ['e3', 'e2'] },
    ], text);
  }
});

test('a caller can change language after an ordinary clause, but reported requests remain excluded', () => {
  for (const text of ['My bag is gone, Mandarin please.', 'My bag is gone, please speak Mandarin.',
    'My bag is gone, please, speak Mandarin.', 'I’m outside, Mandarin, please.']) {
    assert.deepEqual(handoffContext({ handoff, transcript: [turn(1, 'Tamil please.'), turn(2, text)] }), [
      { label: 'Language', value: 'Mandarin · caller preference', anchors: ['e2'] },
    ], text);
  }
  for (const text of ['My bag is gone, she said, Mandarin please.', 'My bag is gone, Mandarin please, he said.']) {
    assert.deepEqual(handoffContext({ handoff, transcript: [turn(1, 'Tamil please.'), turn(2, text)] }), [
      { label: 'Language', value: 'Tamil · caller preference', anchors: ['e1'] },
    ], text);
  }
});
