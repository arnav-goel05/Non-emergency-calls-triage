import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as flush } from 'node:timers/promises';
import { createOperatorTranslations } from '../server/spf-translations.js';
import { matchesLivePrompt } from '../public/spf-live-lines.js';
import { transcriptGroups } from '../public/spf-turns.js';

function fixture(t, translate) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const requests = [];
  let snapshots = 0;
  const service = createOperatorTranslations((text, signal) => {
    const deferred = Promise.withResolvers();
    requests.push({ ...deferred, text, signal });
    return translate ? translate(text) : deferred.promise;
  }, () => snapshots++);
  t.after(service.reset);
  return {
    requests, service, count: () => snapshots,
    async settle() { t.mock.timers.tick(1000); await flush(); },
  };
}

function fragment(text, sequence = 0, speaker = 'caller') {
  return { text, speaker, sequence, offsetMs: sequence * 100, eventId: 'f' + sequence, streamId: speaker + ':provider' };
}

test('translated turns follow source order, regrouping, attempt, role and reset even when obsolete jobs resolve', async t => {
  const f = fixture(t);
  const source = { transcript: [fragment('எனக்கு')] };
  const view = (attempt = 'first') => f.service.project(source, attempt);
  assert.equal(view().translations.f0.status, 'pending');
  await f.settle();
  source.transcript.push(fragment(' பயம்.', 1));
  view();
  await f.settle();
  const [old, first] = f.requests;
  assert(old.signal.aborted);
  assert.equal(first.text, 'எனக்கு பயம்.');
  first.resolve({ language: 'ta', english: 'I’m afraid.' });
  old.resolve({ language: 'ta', english: 'Wrong.' });
  await flush();
  assert.equal(view().translations.f0.english, 'I’m afraid.');
  source.handoff = { requestedAfterSequence: 0 };
  assert.deepEqual(Object.keys(view().translations), ['f0', 'f1']);
  await f.settle();
  source.transcript[0].speaker = 'operator';
  view('second');
  await f.settle();
  assert(f.requests[2].signal.aborted);
  assert(f.requests[3].signal.aborted);
  f.service.reset();
  for (const request of f.requests.slice(2)) {
    assert(request.signal.aborted);
    request.resolve({ language: 'ta', english: 'Wrong.' });
  }
  await flush();
  assert.equal(f.count(), 1);
});

test('all speakers and every display field use English while retaining IDs, links, source offsets and originals', async t => {
  const glossary = new Map([
    ['南北线', 'North South Line'], ['滨海市区线', 'Downtown Line'], ['武吉士站', 'Bugis'],
    ['下车', 'Alight'], ['请联系新捷运。', 'Contact SBS Transit.'], ['Saya ambil alih.', 'I’ll take over.'],
  ]);
  const f = fixture(t, text => ({ language: text.startsWith('Saya') ? 'ms' : 'zh', english: glossary.get(text) }));
  const url = 'https://example.org/path';
  const source = {
    transcript: [fragment('滨海市区线'), fragment('请联系新捷运。', 1, 'assistant'), fragment('Saya ambil alih.', 2, 'operator')],
    details: [{ label: 'Journey', rows: [{
      label: 'Line', value: '滨海市区线', evidence: [{ eventId: 'f0', start: 0, end: 5, text: '滨海市区线' }],
      superseded: [{ value: '南北线' }], location: { id: 'station', label: '武吉士站' }, notes: ['下车'],
    }] }],
    nextSteps: [{ instruction: '请联系新捷运。', officialSource: { url, title: '武吉士站' } }],
    outcome: { summary: '滨海市区线', quote: '下车' },
  };
  const before = structuredClone(source);
  const view = () => f.service.project(source, 'a');
  assert.equal(view().details[0].rows[0].value, 'Translating…');
  await f.settle();
  const { translations, details, nextSteps, outcome } = view();
  assert.deepEqual(Object.values(translations).map(item => item.english),
    ['Downtown Line', 'Contact SBS Transit.', 'I’ll take over.']);
  assert.deepEqual(details[0].rows[0], {
    label: 'Line', value: 'Downtown Line', evidence: [{ eventId: 'f0', start: 0, end: 5, text: 'Downtown Line' }],
    superseded: [{ value: 'North South Line' }], location: { id: 'station', label: 'Bugis' }, notes: ['Alight'],
  });
  assert.deepEqual(nextSteps, [{ instruction: 'Contact SBS Transit.', officialSource: { url, title: 'Bugis' } }]);
  assert.deepEqual(outcome, { summary: 'Downtown Line', quote: 'Alight' });
  assert.deepEqual(source, before);
});

test('split Tamil evidence uses one turn translation and keeps every original highlight range', async t => {
  const english = 'Yes, via PayNow about ten minutes ago.';
  const transcript = ['ஆமாம்', ', PayNow', ' மூலமா ஒரு', ' பத்து', ' நிமிஷ', 'ம் ஆச்ச', 'ு.'].map((text, i) => fragment(text, i));
  const evidence = transcript.map(({ eventId, text }, i) => {
    const start = i === 2 ? text.indexOf('ஒரு') : 0;
    return { eventId, start, end: text.length, text: text.slice(start) };
  });
  const source = { transcript, details: [
    { value: 'about ten minutes ago', evidence: evidence.slice(2) },
    { value: 'PayNow', evidence: [{ ...evidence[1], start: 2, text: 'PayNow' }] },
  ], nextSteps: [{ evidence: evidence.slice(3) }] };
  const before = structuredClone(source);
  const f = fixture(t, () => ({ language: 'ta', english }));
  const view = () => f.service.project(source, 'a');
  const join = row => row.evidence.map(span => span.text).join('');
  assert.equal(join(view().details[0]), 'Translating…');
  await f.settle();
  const result = view();
  assert.equal(join(result.details[0]), english);
  assert.equal(join(result.nextSteps[0]), english);
  assert.equal(join(result.details[1]), 'PayNow');
  const ranges = row => row.evidence.map(({ text, ...range }) => range);
  assert.deepEqual(ranges(result.details[0]), ranges(source.details[0]));
  assert.deepEqual(f.requests.map(request => request.text), [transcript.map(item => item.text).join('')]);
  assert.deepEqual(source, before);
});

test('failed turn translation keeps grouped evidence masked across split credentials', async t => {
  const transcript = [fragment('எனக்கு OTP is 98'), fragment('7654', 1)];
  const evidence = transcript.map(({ text, eventId }) => ({ text, eventId, start: 0, end: text.length }));
  const source = { transcript, details: [{ evidence }] };
  const f = fixture(t, () => { throw new Error('Unavailable'); });
  const view = () => f.service.project(source, 'a');
  assert.doesNotMatch(JSON.stringify(view()), /98|7654/);
  await f.settle();
  const result = view();
  assert.equal(result.details[0].evidence.map(span => span.text).join(''),
    'எனக்கு OTP is •••••• · Translation unavailable');
  assert.deepEqual(f.requests.map(request => request.text), Array(2).fill('எனக்கு OTP is ••••••'));
});

test('bounded failure keeps originals, masks split secrets before sending and avoids repeating English', async t => {
  const f = fixture(t, text => {
    if (text.includes('OTP')) throw new Error('Unavailable');
    return { language: 'ms', english: 'Okay, I see.' };
  });
  const source = {
    transcript: [fragment('எனக்கு OTP is 98'), fragment('7654', 1), fragment('Okay lah, I see.', 2, 'assistant')],
    details: [{ evidence: [{ eventId: 'f1', text: '7654', start: 0, end: 4 }] }],
  };
  const view = () => f.service.project(source, 'a');
  assert.doesNotMatch(JSON.stringify(view()), /98|7654/);
  await f.settle();
  assert.deepEqual(f.requests.map(item => item.text), ['எனக்கு OTP is ••••••', 'எனக்கு OTP is ••••••', 'Okay lah, I see.']);
  assert.deepEqual(view().translations, { f0: { status: 'unavailable', language: 'ta' } });
  assert.equal(view().transcript[0].text, 'எனக்கு OTP is ••');
  await f.settle();
  assert.equal(f.requests.length, 3);
});

test('the Tamil transfer question requires both money and a completed question', () => {
  const match = text => matchesLivePrompt({ id: 'scam-check-transfer:1' }, text);
  assert(match('நான் கேட்கிறேன். பணம் அனுப்பினீங்களா?'));
  assert(match('நீங்கள் பணம் அனுப்பினீர்களா?'));
  assert(match('Mm-hmm. நீங்கள் ஏதும் பணம் அனுப்பிவிட்டீர்களா?'));
  assert(match('நீங்கள் ஏதும் பணத்தை அனுப்பிவிட்டீர்களா?'));
  assert(!match('நான் கேட்கிறேன்.'));
  assert(!match('பணம் அனுப்பி'));
  assert(!match('தகவல் அனுப்பினீங்களா?'));
});

test('a password before its label stays out of operator fields and translation requests', async t => {
  const f = fixture(t);
  const secret = 'Fictional123,abc';
  const text = `I shared my ${secret} banking password.`;
  const start = text.indexOf(secret);
  const source = {
    transcript: [fragment(text)],
    details: [{ value: secret, evidence: [{ eventId: 'f0', start, end: start + secret.length, text: secret }] }],
  };
  const view = f.service.project(source, 'a');
  await f.settle();
  assert(!JSON.stringify(view).includes(secret));
  assert(f.requests.every(request => !request.text.includes(secret)));
  assert.equal(view.transcript[0].text, text.replace(secret, '•'.repeat(secret.length)));
  assert.deepEqual(view.details[0].evidence[0], { ...source.details[0].evidence[0], text: '•'.repeat(secret.length) });
  assert.equal(source.transcript[0].text, text);
});

test('a pause between a credential label and value does not reset masking', async t => {
  const f = fixture(t);
  const source = {
    transcript: [fragment('எனக்கு OTP is'), fragment('Okay.', 1, 'assistant'), fragment('987654 thanks', 20)],
    details: [{ value: '987654', evidence: [{ eventId: 'f20', start: 0, end: 6, text: '987654' }] }],
  };
  const view = f.service.project(source, 'a');
  await f.settle();
  assert.doesNotMatch(JSON.stringify(view), /987654/);
  assert(f.requests.every(request => !request.text.includes('987654')));
  assert.deepEqual(view.transcript.map(item => item.text), ['எனக்கு OTP is', 'Okay.', '•••••• thanks']);
  assert.equal(view.details[0].evidence[0].text, '••••••');
});

test('Malay outside language hints uses the confirmed turn translation on the dashboard', async t => {
  const f = fixture(t, () => ({ language: 'ms', english: 'Run!' }));
  const source = {
    transcript: [fragment('Lari!')],
    details: [{ value: 'Lari!', evidence: [{ eventId: 'f0', start: 0, end: 5, text: 'Lari!' }] }],
  };
  const view = () => f.service.project(source, 'a');
  assert.equal(view().translations, undefined);
  await f.settle();
  assert.equal(view().translations.f0.english, 'Run!');
  assert.equal(view().details[0].value, 'Run!');
  assert.equal(view().details[0].evidence[0].text, 'Run!');
  assert.equal(f.requests.length, 1);
});

test('an excerpt of a provider-confirmed Malay turn gets its own English rendering', async t => {
  const f = fixture(t, text => ({ language: 'ms', english: text === 'Lari!' ? 'Run!' : 'Run! Run!' }));
  const source = {
    transcript: [fragment('Lari! Lari!')],
    details: [{ value: 'Lari!', evidence: [{ eventId: 'f0', start: 0, end: 5, text: 'Lari!' }] }],
  };
  const view = () => f.service.project(source, 'a');
  view();
  await f.settle();
  assert.equal(view().translations.f0.english, 'Run! Run!');
  await f.settle();
  assert.equal(view().details[0].value, 'Run!');
  assert.equal(view().details[0].evidence[0].text, 'Run!');
});

test('credential separators preserve source offsets and hide values before translation', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const [label, separator] of [['password', ', '], ['passcode', ' — '], ['verification code', ': '], ['密码', '，']]) {
    const prefix = 'I shared my ' + label + separator;
    const secret = 'FictionalExample';
    const text = prefix + secret + '.';
    const source = {
      transcript: [fragment(text)],
      details: [{ value: secret, evidence: [{ eventId: 'f0', start: prefix.length, end: text.length - 1, text: secret }] }],
    };
    const view = f.service.project(source, 'a');
    await f.settle();
    assert(!JSON.stringify(view).includes(secret));
    assert.equal(view.transcript[0].text.length, text.length);
    assert.equal(view.details[0].evidence[0].text, '•'.repeat(secret.length));
    assert(!f.requests.at(-1).text.includes(secret));
  }
});

test('numeric secrets continue across multiple pauses and other speakers without masking independent numbers', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  const source = { transcript: [fragment('My OTP is 9876')] };
  f.service.project(source, 'a');
  await f.settle();
  source.transcript.push(fragment('Okay.', 10, 'assistant'), fragment('54 thanks', 20),
    fragment('My card number is 1234', 40), fragment(' 5678-9012', 60), fragment('3456 thanks', 80));
  source.details = [{ value: '987654' }, { value: '1234567890123456' }];
  const view = f.service.project(source, 'a');
  await f.settle();
  assert.deepEqual(view.details, [{ value: '••••••' }, { value: '••••••••••••••••' }]);
  assert.deepEqual(view.transcript.map(item => item.text),
    ['My OTP is ••••', 'Okay.', '•• thanks', 'My card number is ••••', '••••••••••', '•••• thanks']);
  assert(f.requests.some(request => request.text === '•• thanks'));
  assert(f.requests.every(request => !/\d/.test(request.text)));
});

test('a payment and postal code survive credential redaction and translation', async t => {
  const f = fixture(t, text => ({ language: 'ms', english: text.replace('Saya', 'I') }));
  const text = 'Saya sent S$4800 and my OTP is 987 654 at postal code 123456.';
  const safe = text.replace('987 654', '•••••••');
  const source = { transcript: [fragment(text)], details: [{ value: 'S$4800' }] };
  assert.equal(f.service.project(source, 'a').transcript[0].text, safe);
  await f.settle();
  const view = f.service.project(source, 'a');
  assert.deepEqual(f.requests.map(request => request.text), [safe]);
  assert.equal(view.translations.f0.english, safe.replace('Saya', 'I'));
  assert.equal(view.details[0].value, 'S$4800');
});

test('punctuation does not expose the rest of a password', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const secret of ['1234!Example', '$123Example', '1234.Example', '1234,Example', '1234;Example', 'abc,Example', '1234，Example']) {
    const source = { transcript: [fragment('My password is ' + secret)] };
    const view = f.service.project(source, 'a');
    await f.settle();
    assert.equal(view.transcript[0].text, 'My password is ' + '•'.repeat(secret.length));
    assert(!f.requests.at(-1).text.includes('Example'));
  }
});

test('caption punctuation does not end a paused OTP or hide a later payment', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const ending of ['.', '?!', '。', '…', '，']) {
    const suffix = ending === '.' ? ' thanks' : '.';
    const source = {
      transcript: [fragment('My OTP is 987' + ending), fragment('654' + suffix, 20), fragment('S$4800 sent', 40)],
      details: [{ value: '987654' }, { value: 'S$4800' }],
    };
    const view = f.service.project(source, ending);
    await f.settle();
    assert.deepEqual(view.transcript.map(item => item.text), ['My OTP is •••' + ending, '•••' + suffix, 'S$4800 sent']);
    assert.deepEqual(view.details, [{ value: '••••••' }, { value: 'S$4800' }]);
    assert(f.requests.every(request => !/987|654/.test(request.text)));
  }
});

test('quoted credentials stay masked in unquoted fields and translation requests', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const quoted of ['"Example123"', '“Example123”', "'Example123'"]) {
    const source = {
      transcript: [fragment('My password is ' + quoted + '.')],
      details: [{ value: 'Example123' }, { summary: 'Saya shared Example123.' }],
    };
    const view = f.service.project(source, quoted);
    await f.settle();
    assert.equal(view.details[0].value, '••••••••••');
    assert(!JSON.stringify(view).includes('Example123'));
    assert(f.requests.every(request => !request.text.includes('Example123')));
  }
});

test('numeric credentials use the same digit sequence across captions, fields and translation requests', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const [open, close] of [['"', '"'], ['“', '”'], ['「', '」'], ['', '']]) {
    for (const separator of [' ', '… ', '。', '?! ', '\u202f', '\u200b', ' — ', '，', '” “']) {
      for (const gap of [0, 1, 20]) {
        const left = 'My OTP is ' + open + '987';
        const right = separator + '654' + close + '.';
        const source = {
          transcript: gap ? [fragment(left), fragment(right, gap)] : [fragment(left + right)],
          details: [{ value: '987654' }, { value: '98‐76 54' }, { summary: 'Saya shared 987654.' }, { value: 'S$9870' }],
        };
        const view = f.service.project(source, JSON.stringify([open, separator, gap]));
        const start = f.requests.length;
        await f.settle();
        assert.deepEqual(view.transcript.map(item => item.text.length), source.transcript.map(item => item.text.length));
        assert.doesNotMatch(view.transcript.map(item => item.text).join(''), /\d/);
        assert.deepEqual(view.details.slice(0, 2), [{ value: '••••••' }, { value: '••••••••' }]);
        assert.equal(view.details[3].value, 'S$9870');
        for (const request of f.requests.slice(start)) assert.doesNotMatch(request.text.replace('S$9870', ''), /\d/);
      }
    }
  }
});

test('adjacent amounts survive pauses and summaries with reformatted numeric credentials', () => {
  const service = createOperatorTranslations();
  for (const caption of ['验证码是「987… 654」。谢谢', 'My OTP is ９８７…６５４', '“987 654” is my OTP', 'My OTP is 987654']) {
    const view = service.project({
      transcript: [fragment(caption), fragment('S$4800 sent', 20)],
      details: [{ value: 'S$4800, 987 654, 123456' }],
    });
    assert.doesNotMatch(view.transcript[0].text, /\p{Nd}/u);
    assert.equal(view.transcript[1].text, 'S$4800 sent');
    assert.equal(view.details[0].value, 'S$4800, •••••••, 123456');
  }
});

test('suffix currencies stay visible beside a grouped OTP across pauses and summaries', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const payment of ['4800 dollars sent', '4800 SGD', '4,800.50 Singapore dollars', '4,800 USD', '4800 AUD']) {
    for (const gap of [0, 20]) {
      const left = 'My OTP is 987';
      const right = ' 654. ' + payment;
      const source = {
        transcript: gap ? [fragment(left), fragment(right, gap)] : [fragment(left + right)],
        details: [{ summary: '987654, S$4800' }, { value: '987654' }, { summary: left + right }],
      };
      const view = f.service.project(source, payment + gap);
      await f.settle();
      const safe = 'My OTP is •••••••. ' + payment;
      assert.equal(view.transcript.map(item => item.text).join(''), safe);
      assert.deepEqual(view.details, [{ summary: '••••••, S$4800' }, { value: '••••••' }, { summary: safe }]);
      assert(f.requests.every(request => !/987|654/.test(request.text)));
    }
  }
});

test('a separate dashboard code stays masked when another number follows in the caption', () => {
  const view = createOperatorTranslations().project({
    transcript: [fragment('My OTP is 987 654. 123456 is my postal code.')],
    details: [{ summary: '987654, S$4800' }, { value: '987 654' }],
  });
  assert.deepEqual(view.details, [{ summary: '••••••, S$4800' }, { value: '•••••••' }]);
});

test('numeric credentials end at punctuation even when the next caption starts without a space', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const label of ['My OTP is ', 'PIN: ', 'verification code ', '验证码是', 'kod rahsia ialah ', 'ரகசிய எண் ']) {
    for (const digits of ['987 654', '987654', '987-654', '987… 654']) {
      for (const ending of [',', '.', '?!', '，', '。', '…', '”;', ',\u200b']) {
        const next = 'then I sent 4800 dollars.';
        const left = label + digits + ending;
        const safe = label + '•'.repeat(digits.length) + ending;
        const view = f.service.project({
          transcript: [fragment(left), fragment(next, 1)],
          details: [{ value: '987654' }, { summary: left + next }],
        }, left);
        const start = f.requests.length;
        await f.settle();
        assert.deepEqual(view.transcript.map(item => item.text), [safe, next], left);
        assert.equal(view.details[0].value, '••••••', left);
        assert.equal(f.requests[start].text, safe + next, left);
        for (const request of f.requests.slice(start)) assert.doesNotMatch(request.text, /987|654/);
      }
    }
  }
});

test('a comma before a payment cannot turn the end of an OTP into thousands', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const payment of ['800 dollars', '4800SGD', '4,800.50USD', '800,000 dollars']) {
    for (const code of ['987 654', '98 76 54', '9876-54', '987654']) {
      const left = 'My OTP is ' + code + ',';
      const safe = 'My OTP is ' + '•'.repeat(code.length) + ',';
      const view = f.service.project({
        transcript: [fragment(left), fragment(payment, 1)],
        details: [{ value: '987654' }, { summary: left + payment }],
      }, left + payment);
      await f.settle();
      assert.deepEqual(view.transcript.map(item => item.text), [safe, payment]);
      assert.deepEqual(view.details, [{ value: '••••••' }, { summary: safe + payment }]);
      assert.equal(f.requests.at(-1).text, safe + payment);
    }
  }
});

test('a suffix payment never takes the last digit group of a credential', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const [label, code, ending, payment] of [
    ['验证码是', '987 654', ',', '4800元'],
    ['验证码是', '987 654', '，', '4800新元'],
    ['My OTP is ', '987 654', ',', '4800元'],
    ['PIN is ', '98 76', ',', '800 dollars'],
    ['My OTP is ', '987,654', ',', '800 dollars'],
    ['My OTP is ', '987…654', ',', '800 dollars'],
    ['ரகசிய எண் ', '987 654', ',', '4800வெள்ளி'],
    ['kod rahsia ialah ', '9876 5432', ',', '800 dolar'],
    ['verification code ', '98 76 54 32', ',', '800USD'],
    ['PIN is ', '98 76', ',\u200b', '800 Singapore dollars'],
  ]) {
    for (const gap of [0, 1, 20]) {
      const left = label + code + ending;
      const transcript = gap ? [fragment(left), fragment(payment, gap)] : [fragment(left + payment)];
      const key = code.replace(/\D/g, '');
      const start = f.requests.length;
      const view = f.service.project({
        transcript, details: [{ value: key }, { summary: left + payment }],
      }, left + payment + gap);
      await f.settle();
      assert.equal(view.transcript.map(item => item.text).join(''), label + '•'.repeat(code.length) + ending + payment, left);
      assert.equal(view.details[0].value, '•'.repeat(key.length), left);
      for (const request of f.requests.slice(start)) assert(!request.text.replace(payment, '').match(/\d/), request.text);
    }
  }
});

test('ambiguous numeric continuations stay masked even with an unknown attached unit', () => {
  for (const tail of [' 800 dollars', ',4800வெள்ளிகள்', ' 4800XYZ']) {
    const view = createOperatorTranslations().project({
      transcript: [fragment('PIN is 98 76' + tail)], details: [{ value: '9876' }],
    });
    assert.doesNotMatch(view.transcript[0].text, /\d/);
    assert.equal(view.details[0].value, '••••');
  }
});

test('adjacent labelled codes are indexed separately for dashboard fields and translation', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const caption of [
    'OTP:987654. PIN:5678',
    'My OTP:987654, PIN:5678',
    'OTP:987 654; PIN:5678',
    '验证码是987654。 PIN:5678',
    'OTP:987654—PIN:5678',
    'OTP:987654! PIN:5678? CVV:321',
    'My OTP:987654.PIN:5678 CVV:321',
  ]) {
    const view = f.service.project({
      transcript: [fragment(caption)],
      details: [{ value: '987654' }, { value: '5678' }, { summary: 'Saya shared 987654' }],
    }, caption);
    const start = f.requests.length;
    await f.settle();
    assert.equal(view.details[0].value, '••••••', caption);
    assert.equal(view.details[1].value, '••••', caption);
    assert.equal(view.transcript[0].text, caption.replace(/987 ?654|5678|321/g, code => '•'.repeat(code.length)));
    const sent = f.requests.slice(start).map(request => request.text);
    assert(sent.includes('Saya shared ••••••'));
    assert.doesNotMatch(sent.join(''), /\d/);
  }
});

test('any numeric excerpt of one masked span stays hidden in fields and translation requests', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const caption of ['My OTP is 987654. 5678 is my PIN.', 'OTP:987654. 5678 is my PIN']) {
    const view = f.service.project({
      transcript: [fragment(caption)],
      details: [{ value: '5678' }, { value: '７６ ５４' }, { summary: 'Saya shared 5678' }],
    }, caption);
    const start = f.requests.length;
    await f.settle();
    assert.equal(view.details[0].value, '••••');
    assert.equal(view.details[1].value, '•••••');
    const sent = f.requests.slice(start).map(request => request.text);
    assert(sent.includes('Saya shared ••••'));
    assert.doesNotMatch(sent.join(''), /\p{Nd}/u);
  }
});

test('redaction preserves assistant bubble boundaries across a replay timing change', () => {
  const timed = new Set(['f0']);
  const replay = { intervals: [{ eventId: 'f0' }] };
  for (const right of ['654. PIN:5678', ' 654. PIN:5678']) {
    const transcript = [fragment('எனக்கு OTP:987', 0, 'assistant'), fragment(right, 1, 'assistant')];
    const view = createOperatorTranslations().project({ transcript, replay });
    const bubbles = items => transcriptGroups(items, timed)[0].map(group => group.fragments.map(item => item.eventId));
    assert.deepEqual(bubbles(view.transcript), bubbles(transcript));
    assert.doesNotMatch(view.transcript.map(item => item.text).join(''), /\d/);
  }
});

test('all label orders protect both values across any replay split, including translation inputs', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const first of ['987654 is my OTP', 'OTP:987654']) {
    for (const second of ['5678 is my PIN.', 'PIN:5678', 'PIN: 5678', 'PIN is 5678']) {
      const caption = first + '. ' + second;
      for (let split = 1; split < caption.length; split++) {
        for (const [eventId, gap] of [100, 1551, 2000].flatMap(gap => [['f0', gap], ['f1', gap]])) {
          const transcript = [fragment(caption.slice(0, split), 0, 'assistant'),
            { ...fragment(caption.slice(split), 1, 'assistant'), offsetMs: gap }];
          const replay = { intervals: [{ eventId }] };
          const start = f.requests.length;
          const view = f.service.project({
            transcript, replay, details: [{ value: '987654' }, { value: '5678' }, { summary: 'Saya shared 987654 and 5678' }],
          }, caption + split + eventId + gap);
          await f.settle();
          const expected = transcriptGroups(transcript, new Set([eventId])).flat().map(group =>
            group.fragments.map(item => item.eventId));
          const actual = transcriptGroups(view.transcript, new Set([eventId])).flat().map(group =>
            group.fragments.map(item => item.eventId));
          assert.deepEqual(actual, expected);
          if (gap > 1550) assert.equal(actual.length, 2);
          assert.equal(view.transcript[1].offsetMs, gap);
          assert.doesNotMatch(view.transcript.map(item => item.text).join(''), /\d/, caption + split);
          assert.deepEqual(view.details.slice(0, 2), [{ value: '••••••' }, { value: '••••' }]);
          const sent = f.requests.slice(start).map(request => request.text);
          assert(sent.includes('Saya shared •••••• and ••••'));
          assert.doesNotMatch(sent.join(''), /\d/);
        }
      }
    }
  }
});

test('numbers inside masked passwords stay hidden without exposing the rest of the password', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  const view = f.service.project({
    transcript: [fragment('My password is Example5678!')],
    details: [{ value: 'Example5678' }, { value: '5678' }, { summary: 'Saya shared 5678' }],
  });
  await f.settle();
  assert.equal(view.details[0].value, '•••••••••••');
  assert.equal(view.details[1].value, '••••');
  assert(f.requests.some(request => request.text === 'Saya shared ••••'));
});

test('incidental short digit matches preserve amounts and times in summaries and translation inputs', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  for (const suffix of ['I sent S$98, 4 minutes ago.', 'I sent 98 dollars 5 minutes ago.', 'I sent S$98.54.']) {
    const caption = 'My OTP is 987654. ' + suffix;
    const view = f.service.project({
      transcript: [fragment(caption)], details: [{ summary: caption }, { summary: 'Saya ' + suffix }],
    }, caption);
    await f.settle();
    assert.equal(view.details[0].summary, 'My OTP is ••••••. ' + suffix);
    assert(f.requests.some(request => request.text === 'Saya ' + suffix));
  }
});

test('a split inside a payment never overrides a sentence break after a credential', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  const caption = 'My OTP is 987654. 4,800.50 Singapore dollars';
  const safe = caption.replace('987654', '••••••');
  for (const gap of [100, 1551, 2000]) {
    for (let split = 1; split < caption.length; split++) {
      const transcript = [fragment(caption.slice(0, split)), { ...fragment(caption.slice(split), 1), offsetMs: gap }];
      const view = f.service.project({ transcript, details: [{ summary: caption }] }, [gap, split]);
      await f.settle();
      assert.equal(view.transcript.map(item => item.text).join(''), safe, gap + '/' + split);
      assert.equal(view.details[0].summary, safe);
    }
  }
});

test('a postfix credential label never masks the following payment across caption splits', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  const ambiguous = f.service.project({ transcript: [fragment('987654 is my OTP. 5678')] });
  assert.equal(ambiguous.transcript[0].text, '•••••• is my OTP. ••••');
  for (const payment of ['4,800.50 Singapore dollars', '4800 SGD', 'S$4800']) {
    const caption = '987654 is my OTP. ' + payment;
    const safe = caption.replace('987654', '••••••');
    for (const gap of [100, 2000]) {
      for (let split = 0; split < caption.length; split++) {
        const transcript = split ? [fragment(caption.slice(0, split)), fragment(caption.slice(split), gap / 100)]
          : [fragment(caption)];
        const start = f.requests.length;
        const view = f.service.project({ transcript, details: [{ summary: 'Caller said ' + caption }, { value: payment }] },
          [payment, gap, split]);
        await f.settle();
        assert.equal(view.transcript.map(item => item.text).join(''), safe, caption + '/' + gap + '/' + split);
        assert.deepEqual(view.details, [{ summary: 'Caller said ' + safe }, { value: payment }]);
        assert.equal(f.requests.slice(start).map(request => request.text).join(''), view.transcript
          .filter(item => gap === 100 || /[a-z]/i.test(item.text)).map(item => item.text).join(''));
      }
    }
  }
});

test('a later label masks earlier evidence across pauses without changing another speaker’s payment', async t => {
  const f = fixture(t, () => ({ language: 'en' }));
  const transcript = [fragment('987'), fragment('S$4800 sent.', 10, 'assistant'), fragment('654', 20)];
  f.service.project({ transcript }, 'same call');
  transcript.push(fragment(' is my OT', 40), fragment('P. PIN:5678', 60));
  const view = f.service.project({
    transcript, details: [{ summary: 'Saya shared 987654 and 5678', evidence: [{ eventId: 'f0', text: '987', start: 0, end: 3 }] }],
  }, 'same call');
  await f.settle();
  assert.deepEqual(view.transcript.map(fragment => fragment.text), ['•••', 'S$4800 sent.', '•••', ' is my OT', 'P. PIN:••••']);
  assert.equal(view.details[0].evidence[0].text, '•••');
  assert(f.requests.some(request => request.text === 'Saya shared •••••• and ••••'));
  assert(f.requests.some(request => request.text === 'S$4800 sent.'));
  assert(f.requests.every(request => !/987|654|5678/.test(request.text)));
});

test('urgent request during contiguous caller speech keeps the sentence together until a pause', () => {
  const handoff = { priority: 'urgent', requestedAfterSequence: 39 };
  const fragments = [' sekarang', '. Dia', ' ugut', ' nak', ' cederakan', ' saya'].map((text, index) => {
    const offsetMs = [26400, 27000, 27400, 27800, 28400, 28600][index];
    return { ...fragment(text, 38 + index), offsetMs, endMs: offsetMs + 200 };
  });
  fragments.push({ ...fragment(' Hello?', 44), offsetMs: 30800 });
  const [before, waiting] = transcriptGroups(fragments, new Set(), handoff);
  assert.equal(before.length, 1);
  assert.equal(before[0].fragments.map(f => f.text).join(''), ' sekarang. Dia ugut nak cederakan saya');
  assert.deepEqual(waiting[0].fragments, [fragments.at(-1)]);
  assert.equal(handoff.requestedAfterSequence, 39);
});
