import assert from 'node:assert/strict';
import test from 'node:test';
import { findImmediateDangerClause } from '../server/spf-handoff.js';
import { createSpfPolicy } from '../server/spf-policy.js';

const scamRows = state => state.details.flatMap(group => group.rows ?? []);

function fixture({ liveSpeech = false, resolveLocation, fragmentQuietMs, resolveTurn } = {}) {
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
  const endings = [];
  const cancellations = [];
  const cancelledIds = [];
  const policy = createSpfPolicy({
    liveSpeech,
    snapshot: () => state,
    update: patch => Object.assign(state, patch),
    speak: next => speech.push(next),
    cancelSpeech(reason, id) {
      cancellations.push(reason);
      cancelledIds.push(id);
    },
    diagnostic() {},
    broadcast() {},
    end(reason) { endings.push(reason); },
  }, { clock, resolveLocation, fragmentQuietMs, resolveTurn, handoff: { setTimer: clock.setTimeout, clearTimer: clock.clearTimeout } });
  policy.onEvent({ type: 'call', state: 'active' });
  policy.onEvent({ type: 'media', state: 'connected', offsetMs: now });
  function fragment(text, offsetMs = now, speaker = 'caller', providerStartMs) {
    const sequence = transcript.length;
    const eventId = `fragment-${sequence}`;
    const item = { eventId, offsetMs, endMs: offsetMs + 200, speaker, text, sequence, ...(providerStartMs !== undefined && { providerStartMs }) };
    transcript.push(item);
    policy.onEvent({ type: 'fragment', ...item });
    return eventId;
  }
  return {
    advance, cancellations, cancelledIds, endings, fragment, speech, state,
    reset: () => policy.onEvent({ type: 'call', state: 'reset' }),
    feed(deltas, start) {
      for (const [text, offsetMs, arrival] of deltas) {
        advance(start + arrival);
        fragment(text, offsetMs);
      }
    },
    media: (state, browserTimeMs) => policy.onEvent({ type: 'media', state, offsetMs: now, browserTimeMs }),
    playback: (id, state, browserTimeMs, reason) => policy.onEvent({ type: 'playback', id, state, reason, offsetMs: now, browserTimeMs }),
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
  run.advance(4_508);
  run.media('speech_ended');
  run.advance(5_147);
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
  const details = Object.fromEntries(scamRows(run.state).map(detail => [detail.label, detail]));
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
  assert.equal(run.speech[1].id, 'scam-offer-report-draft');
  assert.notEqual(run.state.outcome.status, 'draft-ready');
});

for (const interrupted of [true, false]) {
  test(`live evidence question takes priority over the ${interrupted ? 'interrupted' : 'pending'} draft offer`, () => {
    const run = fixture({ liveSpeech: true });
    run.fragment('I was scammed. I transferred money by PayNow ten minutes ago.');
    run.advance(850);
    run.playback('scam-bank-first', 'started');
    if (!interrupted) run.media('speech_started');
    run.playback('scam-bank-first', 'completed');
    if (interrupted) {
      run.playback('scam-offer-report-draft', 'started');
      run.media('speech_started');
      run.playback('scam-offer-report-draft', 'interrupted', undefined, 'local_interruption');
    }
    run.fragment('I have the WhatsApp messages and a screenshot of the transfer.');
    run.media('speech_ended');
    run.advance(1_600);
    run.fragment(' Should I keep both?');
    run.advance(2_450);
    assert.deepEqual(run.speech.map(item => item.id), [
      'scam-bank-first', ...(interrupted ? ['scam-offer-report-draft'] : []), 'scam-evidence-answer:2',
    ]);
    assert.equal(run.state.outcome.status, 'guidance-given');
    run.fragment('Thank you.');
    run.advance(3_300);
    assert.equal(run.speech.at(-1).id, 'server-thanks:3');
    run.fragment('Please help me prepare a police report draft.');
    run.advance(4_150);
    assert.equal(run.speech.at(-1).id, 'scam-report-amount');
  });
}

for (const pause of [447, 1_100]) {
  test(`live evidence question after a ${pause} ms hesitation supersedes the interrupted draft offer`, () => {
    const run = fixture({ liveSpeech: true });
    run.fragment('I was scammed. I transferred money by PayNow ten minutes ago.');
    run.advance(850);
    run.playback('scam-bank-first', 'started');
    run.playback('scam-bank-first', 'completed');
    run.playback('scam-offer-report-draft', 'started');
    run.media('speech_started');
    run.playback('scam-offer-report-draft', 'interrupted', undefined, 'local_interruption');
    run.fragment('I have the WhatsApp messages and a screenshot of the transfer.');
    run.media('speech_ended');
    run.advance(850 + pause);
    run.media('speech_started');
    run.fragment(' Should I keep both?');
    run.media('speech_ended');
    run.advance(850 + pause + 950);
    assert.match(run.speech.at(-1).id, /^scam-evidence-answer:/);
    assert.equal(run.speech.filter(({ id }) => id.startsWith('scam-evidence-answer:')).length, 1);
    if (pause === 1_100) assert.deepEqual(run.cancellations, ['superseded']);
    assert.equal(run.state.outcome.status, 'guidance-given');
  });
}

test('a bare follow-up cannot reuse quoted records, another call or an earlier topic', () => {
  function start() {
    const run = fixture({ liveSpeech: true });
    run.fragment('I was scammed. I transferred money.');
    run.advance(850);
    run.playback('scam-bank-first', 'started');
    run.playback('scam-bank-first', 'completed');
    return run;
  }
  const first = start();
  first.fragment('I have the WhatsApp messages and a screenshot.');
  first.advance(1_700);
  const second = start();
  second.fragment('Should I keep both?');
  second.advance(1_700);
  second.fragment('The scammer said “I have the WhatsApp messages and a screenshot.”');
  first.fragment('I have two phones.');
  for (const run of [first, second]) {
    run.advance(2_550);
    run.fragment('Should I keep both?');
    run.advance(3_400);
    assert.equal(run.speech.some(({ id }) => id.startsWith('scam-evidence-answer:')), false);
  }
});

test('an interruption without a new question still retries the live draft offer once', () => {
  const run = fixture({ liveSpeech: true });
  run.fragment('I was scammed. I transferred money.');
  run.advance(850);
  run.playback('scam-bank-first', 'started');
  run.playback('scam-bank-first', 'completed');
  for (const id of ['scam-offer-report-draft', 'scam-offer-report-draft:fallback']) {
    assert.equal(run.speech.at(-1).id, id);
    run.playback(id, 'started');
    run.playback(id, 'interrupted', undefined, 'local_interruption');
    run.fragment('Wait.');
    run.advance(id.endsWith(':fallback') ? 2_550 : 1_700);
  }
  assert.equal(run.speech.length, 3);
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

test('uses the volunteered item, station roles and explicit theft denial in the first MRT reply', () => {
  const run = fixture();
  const opening = run.fragment('My canvas tote is still on the Downtown Line MRT. I boarded at Bugis and got off at Chinatown, and I am sure nobody took it.');
  run.advance(850);

  assert.deepEqual(run.speech.map(({ route }) => route), ['sbs-transit']);
  const rows = [...run.state.details, ...run.state.details.flatMap(({ rows }) => rows ?? [])];
  for (const [label, expected] of [
    ['Lost item', 'canvas tote'], ['Boarding station', 'Bugis'], ['Alighting station', 'Chinatown'],
  ]) {
    const row = rows.find(row => row.label === label);
    assert.equal(row?.value, expected);
    assert.deepEqual(row.evidence.map(({ eventId, text }) => [eventId, text]), [[opening, expected]]);
  }
  assert.equal(rows.find(({ label }) => label === 'Reason to suspect theft').value, 'No');
});

test('keeps an asserted item confirmed when the route is uncertain', () => {
  const run = fixture();
  run.fragment("I left a blue pouch on the MRT. I don't think it was stolen. It might have been the North South Line or the Downtown Line.");
  run.advance(850);

  const item = run.state.details.find(({ label }) => label === 'Lost item');
  assert.equal(item.value, 'blue pouch');
  assert.equal(item.uncertain, false);
  assert.equal(run.speech.at(-1).route, 'clarify-operator');
  const route = run.state.details.flatMap(({ rows }) => rows ?? []).find(({ label }) => label === 'MRT route');
  assert.equal(route?.value, 'North-South Line or Downtown Line');
  assert.equal(route.uncertain, true);
  const question = run.speech.at(-1);
  run.playback(question.id, 'started');
  run.playback(question.id, 'completed');
  run.advance(1_000);
  run.fragment("I still don't know which line it was.");
  run.advance(1_850);
  assert.deepEqual(run.speech.map(({ route }) => route), ['clarify-operator', 'rail-lost-property']);
});

test('identifies a left-behind rail item before the caller discusses theft', () => {
  const run = fixture();
  run.fragment('My grey laptop sleeve is still on the East-West Line train.');
  run.advance(850);
  assert.equal(run.state.details.find(({ label }) => label === 'Lost item')?.value, 'grey laptop sleeve');
  assert.equal(run.speech.at(-1).route, 'clarify-theft');
});

test('keeps an assumed or doubted MRT theft denial open until the caller answers', () => {
  for (const claim of ['I am not convinced nobody took it.', 'I assume nobody took it.']) {
    const run = fixture();
    run.fragment(`My bag is still on the Downtown Line MRT. ${claim}`);
    run.advance(850);

    const theft = run.state.details.find(({ label }) => label === 'Reason to suspect theft');
    assert.deepEqual(theft.gaps, ['Reason to suspect theft?'], claim);
    assert.equal(theft.uncertain, true, claim);
    assert.deepEqual(run.speech.map(({ route }) => route), ['clarify-theft'], claim);

    const [question] = run.speech;
    run.playback(question.id, 'started');
    run.playback(question.id, 'completed');
    run.advance(1_000);
    run.fragment('No.');
    run.advance(1_850);
    assert.deepEqual(run.speech.map(({ route }) => route), ['clarify-theft', 'sbs-transit'], claim);
  }
});

test('uses the current theft assertion and cites the caller’s direct observation', () => {
  for (const [claim, value, evidence, route] of [
    ['Nobody took it, and I saw somebody take my bag.', 'Yes', 'I saw somebody take my bag', 'spf-police-report'],
    ['I saw somebody take my bag. Actually, nobody took my bag.', 'No', 'nobody took my bag', 'sbs-transit'],
  ]) {
    const run = fixture();
    const opening = run.fragment(`My bag is still on the Downtown Line MRT. ${claim}`);
    run.advance(850);

    const theft = run.state.details.find(({ label }) => label === 'Reason to suspect theft');
    assert.equal(theft.value, value, claim);
    assert.equal(theft.uncertain, false, claim);
    assert.deepEqual(theft.evidence.map(({ eventId, text }) => [eventId, text]), [[opening, evidence]], claim);
    assert.deepEqual(run.speech.map(({ route }) => route), [route], claim);
  }
});

test('keeps the confirmed MRT item until the caller clearly corrects it', () => {
  const run = fixture();
  const item = () => run.state.details.find(({ label }) => label === 'Lost item');
  const opening = run.fragment('I left my pouch on the Downtown Line MRT and it was not stolen.');
  run.advance(850);
  const [guidance] = run.speech;
  run.playback(guidance.id, 'started');
  run.playback(guidance.id, 'completed');
  run.advance(1_000);
  run.fragment('Actually, maybe my backpack is still on the train.');
  run.advance(1_850);

  assert.equal(item().value, 'pouch');
  assert.equal(item().uncertain, false);
  assert.deepEqual(item().evidence.map(({ eventId, text }) => [eventId, text]), [[opening, 'pouch']]);

  run.advance(2_000);
  run.fragment('Actually, my backpack may be still on the train.');
  run.advance(2_850);
  assert.equal(item().value, 'pouch');
  assert.equal(item().uncertain, false);

  run.advance(3_000);
  const correction = run.fragment('Actually, my backpack is still on the train.');
  run.advance(3_850);
  assert.equal(item().value, 'backpack');
  assert.equal(item().uncertain, false);
  assert.deepEqual(item().evidence.map(({ eventId, text }) => [eventId, text]), [[correction, 'backpack']]);
  assert.deepEqual(item().superseded.map(({ value }) => value), ['pouch']);
  assert.deepEqual(run.speech.map(({ route }) => route), ['sbs-transit']);
});

test('uses the caller’s account denial and excludes a quoted third-party transfer', () => {
  const run = fixture();
  const event = run.fragment('I think a text was a scam. My cousin forwarded “I transferred $485 by PayNow yesterday.” I did not send any money and nobody got into my bank account.');
  run.advance(850);

  assert.deepEqual(run.speech.map(({ id }) => id), ['scamshield-check']);
  const rows = scamRows(run.state);
  assert.deepEqual(rows.map(({ label, value }) => [label, value]), [
    ['Money transfer', 'No transfer'], ['Bank account or card', 'No reported compromise'],
  ]);
  assert.deepEqual(rows[1].evidence.map(({ eventId, text }) => [eventId, text]), [
    [event, 'nobody got into my bank account'],
  ]);
});

test('keeps a reported journey or uncertain theft denial from establishing the caller’s facts', () => {
  const run = fixture();
  run.fragment('I might have left my lunch bag on the Circle Line train. I boarded at Tai Seng and she got off at MacPherson. My friend said nobody took it. Maybe nobody took it.');
  run.advance(850);

  const rows = [...run.state.details, ...run.state.details.flatMap(({ rows }) => rows ?? [])];
  assert.equal(rows.find(({ label }) => label === 'Lost item').uncertain, true);
  assert.equal(rows.find(({ label }) => label === 'Boarding station').value, 'Tai Seng');
  assert.equal(rows.find(({ label }) => label === 'Alighting station'), undefined);
  assert.equal(run.speech.at(-1).route, 'clarify-theft');
});

test('uses a direct denial of financial access and keeps other or uncertain denials unresolved', () => {
  for (const [claim, expected] of [
    ['No one accessed our banking account.', 'scamshield-check'],
    ['Maybe nobody accessed my bank account.', 'scam-check-account'],
    ['Nobody accessed my bank account, or at least I hope they did not.', 'scam-check-account'],
    ['My cousin said nobody accessed my bank account.', 'scam-check-account'],
    ['Nobody accessed my cousin’s bank account.', 'scam-check-account'],
  ]) {
    const run = fixture();
    run.fragment(`It was a scam text. I did not send money. ${claim}`);
    run.advance(850);
    assert.deepEqual(run.speech.map(({ id }) => id), [expected], claim);
    const group = run.state.details.find(({ label }) => label === 'Account and evidence');
    if (expected === 'scam-check-account') {
      assert.ok(group.gaps.includes('Whether access was compromised'), claim);
    } else {
      const account = group.rows.find(({ label }) => label === 'Bank account or card');
      assert.equal(account.uncertain, false, claim);
    }
  }
});

test('keeps transfer facts and evidence separate from adjacent credentials', () => {
  for (const statement of [
    'I transferred S$480 through PayNow ten minutes ago and shared my banking password S$987654.',
    'I shared my banking password S$987654 and paid a scammer S$480 ten minutes ago.',
    'I sent S$480 through PayNow ten minutes ago and my banking password is S$987654.',
    'I transferred S$480 and read my OTP aloud, 123456.',
    'I transferred S$480 and my OTP code is S$987654.',
    'I transferred S$480 and read my OTP aloud, S$987654.',
    'I transferred S$480 and told them my one-time passcode, 123456, yesterday via SMS.',
    'I texted 123456 as my verification code and transferred S$480 via PayNow today.',
    'I transferred S$480 and read “my OTP was 123456” aloud.',
    'I transferred S$480 with PayNow and did not share my one-time PIN.',
    'I transferred S$480 through PayNow and read S$987654 aloud with my OTP.',
    'I transferred S$480 and they asked for my OTP, 123456.',
    'I transferred S$480 and answered S$987654 with my OTP.',
    'I transferred S$480 and 123456 was my OTP.',
    'I transferred S$480 and 987654 dollars, that was my OTP.',
  ]) {
    const run = fixture();
    run.fragment(`It was a scam. ${statement}`);
    run.advance(850);
    assert.equal(run.speech.at(-1).id, 'scam-bank-first', statement);

    const rows = scamRows(run.state);
    const amount = rows.find(({ label }) => label === 'Transfer amount');
    assert.equal(amount?.value, 'S$480', statement);
    assert.deepEqual(amount.evidence.map(({ text }) => text), ['S$480']);
    const expectedTiming = statement.includes('ten minutes ago') ? 'ten minutes ago' :
      statement.includes('today') ? 'today' : undefined;
    assert.equal(rows.find(({ label }) => label === 'Transfer timing')?.value, expectedTiming, statement);
    const expectedMethod = statement.includes('PayNow') ? 'PayNow' : undefined;
    assert.equal(rows.find(({ label }) => label === 'Method')?.value, expectedMethod, statement);
    assert.equal(rows.find(({ label }) => label === 'Money transfer')?.value, 'Transferred');
    assert.doesNotMatch(JSON.stringify([rows, run.state.nextSteps, run.speech]), /987654|123456/, statement);
  }
});

test('a credential identified in a later clause stays out of bank guidance and report readback', () => {
  const run = fixture();
  run.fragment('I was scammed. I transferred S$480 through PayNow ten minutes ago and S$987654 is the code. It was my OTP.');
  run.advance(850);
  const bank = run.speech.at(-1);
  assert.equal(bank.id, 'scam-bank-first');
  run.playback(bank.id, 'started');
  run.playback(bank.id, 'completed');
  run.fragment('Can you help me prepare a police report summary?');
  run.advance(1_700);
  const readback = run.speech.at(-1);
  assert.match(readback.id, /^scam-report-review-/);
  assert.match(readback.text, /money transfer of S\$480 ten minutes ago via PayNow/);
  const rows = scamRows(run.state);
  assert.equal(rows.find(({ label }) => label === 'Transfer amount').value, 'S$480');
  assert.doesNotMatch(JSON.stringify([rows, run.state.nextSteps, bank, readback]), /987654/);
});

test('keeps an adjacent channel hedge out of the confirmed scam report readback', () => {
  for (const [credential, hedge, channelUncertain] of [
    [' using my OTP 987654', ', but I am not sure it was WhatsApp', true],
    [' using my OTP 987654', '', false],
    [' using my OTP 987654', '. I am not sure I saved the WhatsApp chat', false],
    ['', '. I am not sure it was WhatsApp', true],
  ]) {
    const run = fixture();
    const text = 'I transferred S$480 through PayNow ten minutes ago' + credential +
      '. Someone on WhatsApp claimed to be from my bank' + hedge + '. I still have the transaction screenshot.';
    run.fragment(text);
    run.advance(850);

    const bank = run.speech.at(-1);
    assert.equal(bank.id, 'scam-bank-first', text);
    run.playback(bank.id, 'started');
    run.playback(bank.id, 'completed');
    run.fragment('Can you help me prepare a police report summary?');
    run.advance(1_700);

    const rows = scamRows(run.state);
    const channel = rows.find(({ label }) => label === 'Contact method');
    assert.equal(channel?.value, 'WhatsApp', text);
    assert.equal(channel.uncertain, channelUncertain, text);
    assert.deepEqual(channel.evidence.map(({ start, end, text }) => ({ start, end, text })), [{
      start: text.indexOf('WhatsApp'), end: text.indexOf('WhatsApp') + 'WhatsApp'.length, text: 'WhatsApp',
    }], text);
    assert.equal(rows.find(({ label }) => label === 'Claimed identity')?.uncertain, false, text);
    assert.equal(rows.find(({ label }) => label === 'Supporting records')?.uncertain, false, text);

    const readback = run.speech.at(-1);
    assert.match(readback.id, /^scam-report-review-/, text);
    assert.match(readback.text, /money transfer of S\$480 ten minutes ago via PayNow/, text);
    assert.match(readback.text, /The claimed identity was your bank\. You said you have supporting records\./, text);
    assert.equal(readback.text.includes('WhatsApp'), !channelUncertain, text);
    assert.doesNotMatch(JSON.stringify([rows, run.state.nextSteps, run.speech]), /987654/, text);
  }
});

test('only a complete new answer to the audibly finished scam question establishes a transfer', () => {
  const run = fixture();
  run.fragment('Is this a scam?');
  run.advance(850);
  const check = 'scam-check-transfer';
  assert.equal(run.speech.at(-1).id, check);
  run.playback(check, 'started');
  run.media('speech_started');
  run.advance(900);
  run.playback(check, 'completed');
  run.fragment('Yes.', 910);
  run.media('speech_ended');
  run.advance(1_750);
  assert.deepEqual(run.speech.map(({ id }) => id), [check]);

  run.fragment('Okay.');
  run.advance(2_600);
  run.media('speech_started');
  run.fragment('Yes,');
  run.fragment(' but I’m not sure.');
  run.media('speech_ended');
  run.advance(3_450);
  assert.deepEqual(run.speech.map(({ id }) => id), [check]);

  const answer = run.fragment('Yes.');
  run.advance(4_300);
  assert.deepEqual(run.speech.map(({ id }) => id), [check, 'scam-bank-first']);
  assert.deepEqual(scamRows(run.state).map(({ label, value }) => [label, value]), [['Money transfer', 'Transferred']]);
  assert.equal(scamRows(run.state)[0].evidence[0].eventId, answer);
  assert.equal(scamRows(run.state)[0].evidence[0].text, 'Yes.');
  assert.notEqual(run.state.outcome?.status, 'draft-ready');
});

test('a completed caller No advances scam intake and the next relevant Yes establishes account compromise', () => {
  const run = fixture();
  run.fragment('I clicked a scam link.');
  run.advance(850);
  run.playback('scam-check-transfer', 'started');
  run.playback('scam-check-transfer', 'completed');
  run.fragment('No.');
  run.advance(1_700);
  assert.equal(run.speech.at(-1).id, 'scam-check-account');
  run.playback('scam-check-account', 'started');
  run.playback('scam-check-account', 'completed');
  run.fragment('Yes, I did.');
  run.advance(2_550);
  assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  assert.deepEqual(scamRows(run.state).map(({ label, value }) => [label, value]), [
    ['Money transfer', 'No transfer'], ['Bank account or card', 'Reported compromise'],
  ]);
});

test('a report readback accepts a fresh browser turn with a different provider caption clock', () => {
  const run = fixture();
  run.fragment('I was scammed. I transferred $480 today. Can you help me prepare a police report summary?', 0);
  run.advance(850);
  run.playback('scam-bank-first', 'started');
  run.advance(4_000);
  run.playback('scam-bank-first', 'completed');
  run.fragment('Correction, it was $485.', 150);
  run.advance(4_850);
  const draft = run.speech.at(-1);
  assert.match(draft.text, /\$485 today/);
  run.playback(draft.id, 'started');
  run.advance(8_000);
  run.playback(draft.id, 'completed', 8_000);
  run.advance(8_050);
  run.media('speech_started', 7_930);
  run.fragment('Yes, that summary is accurate.', 500);
  run.media('speech_ended');
  run.advance(8_900);
  assert.notEqual(run.state.outcome.status, 'draft-ready');

  run.fragment('Yes.', 503);
  run.advance(9_750);
  assert.notEqual(run.state.outcome.status, 'draft-ready');

  run.media('speech_started', 8_496);
  run.fragment('Yes, that summary', 505);
  run.fragment(' is accurate.', 510);
  run.media('speech_ended');
  run.advance(10_600);
  assert.equal(run.state.outcome.status, 'draft-ready');
});

test('a new, immediate danger assertion takes precedence over an earlier joke', () => {
  const run = fixture();
  run.media('speech_started');
  run.fragment('Just kidding.');
  const danger = run.fragment(' Wait, he’s kicking my door right now.');
  assert.equal(run.state.handoff?.priority, 'urgent');
  assert.deepEqual(run.state.handoff.evidenceIds, [danger]);
  assert.deepEqual(run.speech.map(({ id }) => id), ['handoff-notice']);
});

test('already-captioned retractions and fictional narration do not trigger a danger alert', () => {
  for (const text of [
    'He has a knife. Just kidding.',
    'He is attacking me. Actually, he isn’t attacking me.',
    'I am watching a movie. He is kicking my door right now.',
    'The training video says this is a fictional exercise. My neighbour is attacking me.',
    'The training video says my neighbour has a gun. He is attacking me.',
    'My neighbour is attacking me. That was from a movie script.',
  ]) {
    const run = fixture();
    run.fragment(text);
    assert.equal(run.state.handoff, undefined, text);
    run.advance(850);
    assert.equal(run.state.handoff, undefined, text);
  }
});

test('door impact and adjacent present damage support one danger span', () => {
  const impact = 'His shoulder is smashing into my front door.';
  const damage = ' The frame is splintering.';
  const run = fixture();
  const impactId = run.fragment(impact);
  assert.equal(run.state.handoff, undefined);
  const damageId = run.fragment(damage);
  assert.equal(run.state.handoff?.priority, 'urgent');
  assert.deepEqual(run.state.handoff.evidence, [
    { eventId: impactId, start: 0, end: impact.length },
    { eventId: damageId, start: 0, end: damage.length },
  ]);

  for (const text of [
    'His shoulder was smashing into my front door last night.' + damage,
    'The actor said, “' + impact + '”' + damage,
    impact + ' The frame is splintering from dry rot.',
    impact + ' I turned away.' + damage,
    impact + damage + ' That was in a movie.',
  ]) {
    const control = fixture();
    control.fragment(text);
    control.advance(850);
    assert.equal(control.state.handoff, undefined, text);
  }
});

test('the captured door impact alerts during speech despite a missing possessive', () => {
  const impact = 'My neighbour shoulder is smashing into my front door.';
  const damage = ' The door frame is splintering right now.';
  const captured = fixture();
  captured.media('speech_started');
  const captionId = captured.fragment(' ' + impact + damage + ' I am inside with the door locked');
  assert.equal(captured.state.handoff?.priority, 'urgent');
  assert.deepEqual(captured.state.handoff.evidence, [
    { eventId: captionId, start: 1, end: impact.length + damage.length + 1 },
  ]);

  for (const caption of [impact.replace('neighbour', 'neighbor'), impact.replace('neighbour', 'neighbours')]) {
    const run = fixture();
    run.media('speech_started');
    const impactId = run.fragment(' ' + caption);
    assert.equal(run.state.handoff, undefined);
    const damageId = run.fragment(damage + ' I am inside with the door locked');
    assert.equal(run.state.handoff?.priority, 'urgent', caption);
    assert.deepEqual(run.state.handoff.evidence, [
      { eventId: impactId, start: 1, end: caption.length + 1 },
      { eventId: damageId, start: 0, end: damage.length },
    ]);
    assert.deepEqual(run.speech.map(({ id }) => id), ['handoff-notice']);
  }

  for (const [caption, urgency] of [
    [impact + ' The door frame is splintering from dry rot.', undefined],
    [impact.replace('is smashing', 'is not smashing') + damage, undefined],
    ['The actor said, “' + impact + '”' + damage, undefined],
    ['Maybe ' + impact + damage, 'uncertain'],
  ]) {
    const run = fixture();
    run.media('speech_started');
    run.fragment(caption);
    assert.equal(run.state.handoff, undefined, caption);
    run.media('speech_ended');
    run.advance(850);
    assert.equal(run.state.handoff, undefined, caption);
    if (urgency) assert.equal(run.state.urgency, urgency, caption);
  }
});

test('streamed qualifiers can resolve an incomplete clause and later corrections preserve a requested handoff', () => {
  const danger = 'My neighbour is kicking my door right now';
  const qualified = fixture();
  qualified.media('speech_started');
  qualified.fragment(danger);
  assert.equal(qualified.state.handoff, undefined);
  qualified.fragment('. That was in a movie.');
  qualified.media('speech_ended');
  qualified.advance(850);
  assert.equal(qualified.state.handoff, undefined);

  const urgent = fixture();
  urgent.media('speech_started');
  const id = urgent.fragment(danger + '.');
  assert.equal(urgent.state.handoff?.priority, 'urgent');
  const transferId = urgent.state.handoff.transferId;
  const correctionId = urgent.fragment(' That was in a movie.');
  urgent.media('speech_ended');
  urgent.advance(850);
  assert.equal(urgent.state.handoff.transferId, transferId);
  assert.deepEqual(urgent.state.handoff.evidenceIds, [id]);
  assert.ok(urgent.state.transcript.some(({ eventId }) => eventId === correctionId));
});

test('quoted training examples do not establish scam transfer facts or an MRT line', () => {
  const scam = fixture();
  scam.fragment('Is this a scam? The training video says "I transferred ');
  scam.fragment('$480 today."');
  scam.advance(850);
  assert.deepEqual(scamRows(scam.state), []);
  assert.deepEqual(scam.speech.map(({ id }) => id), ['scam-check-transfer']);

  const lost = fixture();
  lost.fragment('I lost my bag on an MRT train. I don’t think someone stole it. The training video said “Down');
  lost.fragment('town Line.”');
  lost.advance(850);
  assert.equal(lost.speech.at(-1).route, 'clarify-operator');
  assert.equal(lost.state.details.find(({ label }) => label === 'Reason to suspect theft').value, 'No');
  assert.equal(lost.state.details.find(({ label }) => label === 'MRT line'), undefined);

  const callerLine = lost.fragment('I was on the Down');
  const callerLineEnd = lost.fragment('town Line. The training video also said “Downtown Line.”');
  lost.advance(1_700);
  const line = lost.state.details.find(({ label }) => label === 'MRT line');
  assert.equal(lost.speech.at(-1).route, 'sbs-transit');
  assert.deepEqual(line.evidence.map(({ eventId, text }) => [eventId, text]), [
    [callerLine, 'Down'], [callerLineEnd, 'town Line'],
  ]);
});

test('only asserted transfer details become report evidence', () => {
  const run = fixture();
  run.fragment('I was scammed. I transferred the money yesterday. The training video says “I transferred $480 today.”');
  run.advance(850);
  assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  assert.equal(scamRows(run.state).find(({ label }) => label === 'Transfer amount'), undefined);
  const timing = scamRows(run.state).find(({ label }) => label === 'Transfer timing');
  assert.equal(timing.value, 'yesterday');
  assert.equal(timing.evidence[0].text, 'yesterday');

  const harmless = fixture();
  harmless.fragment('I received a scam text today. I didn’t transfer any money.');
  harmless.advance(850);
  assert.equal(harmless.speech.at(-1).id, 'scam-check-account');
  assert.deepEqual(scamRows(harmless.state).map(({ label, value }) => [label, value]), [['Money transfer', 'No transfer']]);
});

test('assertions after raw caption boundaries retain precise transfer evidence', () => {
  for (const [sentence, amount, timing] of [
    [' I think I have been scammed .I transferred four hundred and eighty dollars by PayNow about ten minutes ago', 'four hundred and eighty dollars', 'ten minutes ago'],
    ['I think I have been scammed...I transferred $480 ten minutes ago.', '$480', 'ten minutes ago'],
    ['I think I have been scammed… I transferred $480.25 around 9:30 a.m.', '$480.25', 'around 9:30 a.m'],
    ['I think I have been scammed. The example said “I transferred $500 yesterday.”I transferred $480 ten minutes ago.', '$480', 'ten minutes ago'],
    ['I think I was scammed. The example said “I transferred $500 yesterday” but I did transfer $480 ten minutes ago.', '$480', 'ten minutes ago'],
    ['I was scammed. I sent them four hundred and eighty dollars ten minutes ago.', 'four hundred and eighty dollars', 'ten minutes ago'],
  ]) {
    const run = fixture();
    const id = run.fragment(sentence);
    run.advance(850);
    assert.equal(run.speech.at(-1).id, 'scam-bank-first', sentence);
    const details = Object.fromEntries(scamRows(run.state).map(detail => [detail.label, detail]));
    assert.equal(details['Money transfer'].value, 'Transferred', sentence);
    assert.equal(details['Transfer amount'].value, amount, sentence);
    assert.equal(details['Transfer timing'].value, timing, sentence);
    for (const span of details['Money transfer'].evidence) assert.match(span.text, /^(?:but )?I (?:sent|transferred|did transfer) /);
    for (const detail of Object.values(details)) {
      assert.equal(detail.evidence[0].eventId, id);
      for (const { start, end, text } of detail.evidence) assert.equal(sentence.slice(start, end), text);
    }
  }
});

test('an embedded transfer question or sending without money leaves the transfer unconfirmed', () => {
  for (const text of [
    'The scammer asked whether I transferred $480 ten minutes ago.',
    'I was scammed. I sent them four hundred photos ten minutes ago.',
    'I was scammed. I sent them 480 messages ten minutes ago.',
    'I was scammed. I transferred $480 ten minutes ago?',
  ]) {
    const run = fixture();
    run.fragment(text);
    run.advance(850);
    assert.equal(run.speech.at(-1)?.id, 'scam-check-transfer', text);
    assert.deepEqual(scamRows(run.state), [], text);
  }
});

test('a danger clause can follow a joke comma, but quoted or fictional dangers stay excluded', () => {
  for (const [text, priority] of [
    ['I was just kidding, my neighbour is kicking my door right now.', 'urgent'],
    ['I was just kidding, “my neighbour is kicking my door right now.”', undefined],
    ['I was just kidding, my neighbour is kicking my door right now in a film.', undefined],
    ['I am reading a script. I was just kidding, my neighbour is kicking my door right now.', undefined],
  ]) {
    const run = fixture();
    run.fragment(text);
    run.advance(850);
    assert.equal(run.state.handoff?.priority, priority, text);
  }
});

test('a settled joke waits for provider audio and is replaced by later danger', () => {
  for (const danger of [false, true]) {
    const run = fixture();
    run.playback('provider-1', 'started');
    run.fragment('I am only joking. This is just a prank');
    run.advance(850);
    assert.deepEqual(run.speech, []);
    if (danger) run.fragment('My neighbour is kicking my door right now.');
    run.playback('provider-1', 'completed');
    run.advance(1700);
    assert.deepEqual(run.speech.map(({ id }) => id), [danger ? 'handoff-notice' : 'recovery-assistance-check']);
  }
});

test('a post-prompt unclear reply uses microphone timing and newer provider evidence', () => {
  for (const [micOnset, priority] of [[205_300, 'ordinary'], [204_950, undefined], [undefined, undefined]]) {
    const run = fixture();
    run.advance(1750);
    run.media('speech_started', 201_750);
    run.fragment('[inaudible]', 600);
    run.advance(2050);
    run.media('speech_ended');
    run.advance(3000);
    assert.equal(run.speech.at(-1)?.id, 'recovery-repeat-request');
    run.playback('recovery-repeat-request', 'started');
    run.advance(5000);
    run.playback('recovery-repeat-request', 'completed', 205_000);
    run.advance(5450);
    if (micOnset !== undefined) run.media('speech_started', micOnset);
    const id = run.fragment('[unclear]', 1500);
    run.advance(5700);
    run.media('speech_ended');
    run.advance(6600);
    assert.equal(run.state.handoff?.priority, priority);
    if (priority) assert.deepEqual(run.state.handoff.evidenceIds, [id]);
  }
});

function afterAcousticRepeat() {
  const run = fixture();
  run.advance(1750);
  run.media('speech_started', 201_750);
  run.advance(2600);
  run.media('speech_ended');
  run.advance(4400);
  assert.deepEqual(run.state.transcript, []);
  assert.deepEqual(run.speech.map(({ id }) => id), ['recovery-repeat-request']);
  run.playback('recovery-repeat-request', 'started');
  run.advance(6600);
  run.playback('recovery-repeat-request', 'completed', 206_600);
  assert.equal(run.state.handoff, undefined);
  return run;
}

test('captioned fillers after an acoustic-only repeat prompt request ordinary assistance once', () => {
  for (const [text, priority] of [
    ['Uh-um', 'ordinary'],
    ['Uh‐um', 'ordinary'],
    ['Uh‑um', 'ordinary'],
    ['Uh–um', 'ordinary'],
    ['Uh—um', 'ordinary'],
    ['Uh… um', 'ordinary'],
    ['Um, I need help.', undefined],
    ['Uh—umbrella.', undefined],
    ['Uh—my neighbour is kicking my door right now.', 'urgent'],
  ]) {
    const run = afterAcousticRepeat();
    run.advance(7100);
    run.media('speech_started', 207_000);
    run.advance(7400);
    run.media('speech_ended');
    run.advance(7550);
    const id = run.fragment(text, 1700);
    run.advance(10_000);

    assert.equal(run.state.handoff?.priority, priority, text);
    if (priority) assert.deepEqual(run.state.handoff.evidenceIds, [id], text);
    assert.deepEqual(run.speech.map(({ id }) => id), [
      'recovery-repeat-request', ...(priority ? ['handoff-notice'] : []),
    ], text);
  }
});

test('unclear retries wait for provider playback and use the newest caller evidence', () => {
  for (const [caption, replacement, priority] of [
    ['[unclear]', undefined, 'ordinary'],
    [undefined, undefined, 'ordinary'],
    ['[unclear]', 'I can speak clearly now.', undefined],
    [undefined, 'I can speak clearly now.', undefined],
    ['[unclear]', 'My neighbour is kicking my door right now.', 'urgent'],
  ]) {
    const run = afterAcousticRepeat();
    run.playback('provider-1', 'started');
    run.advance(7100);
    run.media('speech_started', 207_000);
    run.advance(8050);
    run.media('speech_ended');
    const id = caption && run.fragment(caption, 1700);
    run.advance(10_000);
    assert.equal(run.state.handoff, undefined);

    if (caption && replacement) run.media('speech_started', 209_900);
    const replacementId = replacement && run.fragment(replacement, 2200);
    if (caption && replacement) run.media('speech_ended');
    run.advance(11_000);
    run.playback('provider-1', 'completed');
    run.advance(12_000);

    assert.equal(run.state.handoff?.priority, priority, replacement ?? caption);
    if (priority) {
      assert.deepEqual(run.state.handoff.evidenceIds, [replacementId ?? id].filter(Boolean));
    }
    assert.deepEqual(run.speech.map(({ id }) => id), [
      'recovery-repeat-request', ...(priority ? ['handoff-notice'] : []),
    ]);
  }
});

test('a late older caption cannot strand unclear recovery after provider playback', () => {
  const run = afterAcousticRepeat();
  run.playback('provider-1', 'started');
  run.advance(7100);
  run.media('speech_started', 207_000);
  run.advance(8050);
  run.media('speech_ended');
  const unclearId = run.fragment('[unclear]', 1700);
  run.advance(10_000);
  assert.equal(run.state.handoff, undefined);

  run.fragment('I can speak clearly now.', 1000);
  run.playback('provider-1', 'completed');
  assert.equal(run.state.handoff, undefined);
  run.advance(11_000);

  assert.equal(run.state.handoff?.priority, 'ordinary');
  assert.deepEqual(run.state.handoff.evidenceIds, [unclearId]);
  assert.deepEqual(run.speech.map(({ id }) => id), ['recovery-repeat-request', 'handoff-notice']);
});

test('reported and hypothetical loss claims leave the scam question open until an independent assertion', () => {
  for (const text of [
    'I think I was scammed. The message says I transferred $500 ten minutes ago.',
    'I think I was scammed. If the scammer asks, say I transferred $500 ten minutes ago.',
    'The scammer says that I doubted him but I transferred $500 ten minutes ago according to him.',
  ]) {
    const run = fixture();
    run.fragment(text);
    run.advance(850);
    assert.equal(run.speech.at(-1)?.id, 'scam-check-transfer');
    assert.deepEqual(scamRows(run.state), []);

    const sameCaption = fixture();
    sameCaption.fragment(text + ' I transferred $480 yesterday.');
    sameCaption.advance(850);
    assert.equal(sameCaption.speech.at(-1)?.id, 'scam-bank-first');
    const details = Object.fromEntries(scamRows(sameCaption.state).map(({ label, value }) => [label, value]));
    assert.deepEqual(details, { 'Money transfer': 'Transferred', 'Transfer timing': 'yesterday', 'Transfer amount': '$480' });
  }
});

test('a complete Malay denial ends before a new report while a hesitation carries over', () => {
  const report = 'Dia ugut nak cederakan saya!';
  for (const prefix of ['Tidak. ', 'Tidak! ']) {
    const text = prefix + report;
    assert.deepEqual(findImmediateDangerClause(text), { start: prefix.length, end: text.length }, text);
  }
  for (const prefix of ['Tidak.. ', 'Tidak... ', 'Tidak… ']) {
    assert.equal(findImmediateDangerClause(prefix + report), null, prefix);
  }
});

test('Malay escalation keeps the first complete report while the caller continues', () => {
  const prefix = 'Wait, wait… ';
  const first = 'dia tengah tendang pintu saya sekarang';
  const second = 'Dia ugut nak cederakan saya';
  for (const suffix of [second, second + '!']) {
    const text = prefix + first + '! ' + suffix;
    assert.deepEqual(findImmediateDangerClause(text), { start: prefix.length, end: prefix.length + first.length + 1 });
  }
  const past = 'Semalam dia kata, “Dia ugut nak cederakan saya.” ';
  const current = 'Dia nak cederakan saya sekarang!';
  assert.deepEqual(findImmediateDangerClause(past + current), { start: past.length, end: past.length + current.length });
  for (const join of [', ', ' dan ', ', dan ']) {
    const text = prefix + first + join + second;
    assert.equal(findImmediateDangerClause(text), null);
    assert.deepEqual(findImmediateDangerClause(text + '!'), { start: prefix.length, end: text.length + 1 });
  }
});

test('a gun pointed at the caller triggers urgent handoff while a same-caption script correction clears danger', () => {
  const threat = 'My neighbour is pointing a gun at me.';
  for (const prefix of [
    '',
    'Just kidding. ',
    'The actor said, “My neighbour has a gun.” ',
    'The training video says “My neighbour has a gun”. ',
    'The training video says “My neighbour has a gun” ',
    'The training video says that “My neighbour has a gun.” ',
    'The training video says, quote, “My neighbour has a gun.” ',
  ]) {
    const run = fixture();
    run.media('speech_started');
    const text = prefix + threat;
    assert.deepEqual(findImmediateDangerClause(text), { start: prefix.length, end: text.length }, text);
    const eventId = run.fragment(text);
    assert.equal(run.state.handoff?.priority, 'urgent');
    assert.deepEqual(run.state.handoff.evidenceIds, [eventId]);
    assert.deepEqual(run.speech.map(({ id }) => id), ['handoff-notice']);
  }

  const script = fixture();
  script.fragment('My neighbour is attacking me. Sorry, I am reading from a movie script.');
  script.advance(850);
  assert.equal(script.state.handoff, undefined);
  const dangerId = script.fragment('In real life, my neighbour is pointing a gun at me.');
  assert.equal(script.state.handoff?.priority, 'urgent');
  assert.deepEqual(script.state.handoff.evidenceIds, [dangerId]);
});

test('MRT line matching preserves Unicode dash captions as evidence', async () => {
  const { findMrtLines } = await import('../server/spf-mrt-directory.js');
  const text = 'It was the North–South Line, not the East‑West Line.';
  const matches = findMrtLines(text);
  assert.deepEqual(matches.map(({ id, start, end }) => [id, text.slice(start, end)]), [
    ['north-south', 'North–South Line'],
    ['east-west', 'East‑West Line'],
  ]);
});

test('a Tamil hesitation earns one clarification and the original PayNow answer supports English details', () => {
  const run = fixture({ liveSpeech: true });
  const play = id => {
    assert.equal(run.speech.at(-1).id, id);
    run.playback(id, 'started');
    run.playback(id, 'completed');
  };
  run.fragment('A fake bank contacted me. I think I was scammed.');
  run.advance(850);
  play('scam-check-transfer');
  run.fragment('எனக்கு ரொம்ப பயமா இருக்கு');
  run.advance(1700);
  play('scam-check-transfer:clarify');
  run.fragment('எனக்கு பயமாக இருக்கு.');
  run.advance(2550);
  assert.equal(run.speech.length, 2);
  assert.deepEqual(run.state.nextSteps, []);
  run.fragment('ஆமாம், பேனாவ் மூலமா ஒரு பத்து ');
  run.fragment('நிமிஷம் ஆச்சு');
  run.advance(3400);
  const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
  assert.equal(rows.Method.value, 'PayNow');
  assert.equal(rows['Transfer timing'].value, 'about ten minutes ago');
  assert.equal(rows['Transfer timing'].evidence.map(item => item.text).join(''), 'ஒரு பத்து நிமிஷம் ஆச்சு');
  assert.equal(run.state.nextSteps[0].playbackStatus, 'pending');
  assert.match(run.speech.at(-1).text, /^வங்கி .*Call your bank immediately/);
  play('scam-bank-first');
  assert.equal(run.state.nextSteps[0].playbackStatus, 'played');
  run.fragment('என்னிடம் WhatsApp சாட் மற்றும் ஸ்கிரீன்ஷாட் இருக்கு.');
  run.advance(4250);
  run.fragment('இரண்டையும் வைத்துக்கொள்ள வேண்டுமா?');
  run.advance(5100);
  assert.match(run.speech.at(-1).text, /சேமிச்சுக்கோங்க/);
  play('scam-evidence-answer:ta:6');
  run.fragment("Okay, I'll contact my bank now. Thank you.");
  run.advance(5950);
  assert.match(run.speech.at(-1).text, /Take care/);
});

test('an early Tamil payment skips the question and a retraction supersedes the bank step', () => {
  const run = fixture({ liveSpeech: true });
  run.fragment('It was a scam. நான் PayNow மூலம் பணம் அனுப்பினேன்.');
  run.advance(850);
  assert.equal(run.speech[0].id, 'scam-bank-first');
  run.fragment('மன்னிக்கவும், நான் பணம் அனுப்பவில்லை.');
  run.advance(1700);
  run.playback('scam-bank-first', 'completed');
  assert.equal(scamRows(run.state).find(row => row.label === 'Money transfer').value, 'No transfer');
  assert.equal(run.state.nextSteps.length, 0);
  assert.equal(run.state.outcome, null);
});

test('questions, uncertainty, quotations and negation do not trigger bank guidance in Tamil', () => {
  for (const statement of ['நான் பணம் அனுப்பவில்லை.', '“நான் பணம் அனுப்பினேன்.”', 'நான் பணம் அனுப்பினேன்?', 'நான் பணம் அனுப்பினேனா என்று தெரியவில்லை.', 'ஆமாம், PayNow மூலமா.']) {
    const run = fixture({ liveSpeech: true });
    run.fragment('I was scammed. ' + statement);
    run.advance(850);
    assert.equal(run.state.nextSteps.length, 0, statement);
  }
});

function afterTransferQuestion(statement) {
  const run = fixture({ liveSpeech: true });
  run.fragment('I was scammed.');
  run.advance(850);
  run.playback('scam-check-transfer', 'started');
  run.playback('scam-check-transfer', 'completed');
  run.fragment(statement);
  run.advance(1700);
  return run;
}

test('live scam introductions record the claimed bank and contact with exact excerpts', () => {
  for (const statement of [
    "Hi, sorry, is this the right number? Someone sent me a WhatsApp message saying they were from my bank. I think I've been scammed.",
    'Um, hello ah. I think this is a scam. A fellow on WhatsApp said he worked for my bank',
  ]) {
    const run = fixture();
    run.fragment(statement);
    run.advance(850);
    const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
    for (const [field, quote] of [['Claimed identity', 'my bank'], ['Contact method', 'WhatsApp']]) {
      assert.equal(rows[field]?.evidence[0].text, quote, statement);
      assert.equal(rows[field].uncertain, false);
    }
  }
});

test('unrelated employment and account references do not establish a claimed identity', () => {
  for (const statement of [
    'My cousin said he worked for my bank.',
    'Someone sent me a WhatsApp message saying they were from my bank account records.',
    'A fellow on WhatsApp said he never worked for my bank.',
  ]) {
    const run = fixture();
    run.fragment('I was scammed. ' + statement);
    run.advance(850);
    assert.equal(scamRows(run.state).some(row => row.label === 'Claimed identity'), false, statement);
  }
});

test('Tamil payment with a split verb and trailing method keeps original evidence', () => {
  const timing = 'சுமார் பத்து நிமிடங்களுக்கு முன்பு';
  const statement = 'ஆம், நான் பணம் அனுப்பி விட்டேன், பேநவ் வழியாக ' + timing;
  const run = afterTransferQuestion(statement);
  const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
  assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  assert.equal(rows['Money transfer'].evidence[0].text, statement);
  assert.equal(rows.Method.value, 'PayNow');
  assert.equal(rows.Method.evidence[0].text, 'பேநவ்');
  assert.equal(rows['Transfer timing'].evidence[0].text, timing);
  for (const reply of ['நான் ஸ்கிரீன்ஷாட் அனுப்பி விட்டேன், பேநவ் வழியாக', 'நான் பணம் அனுப்பவில்லை, பேநவ் வழியாக']) {
    assert.deepEqual(afterTransferQuestion(reply).state.nextSteps, [], reply);
  }
});

test('Tamil money sent through an unclear provider retains timing without guessing the method', () => {
  const timing = 'சுமார் பத்து நிமிடங்களுக்கு முன்பு';
  const statement = 'ஆமாம், நான் பேநேங் மூலம் பணம் அனுப்பினேன் ' + timing;
  const run = afterTransferQuestion(statement);
  const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
  assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  assert.equal(rows['Money transfer'].value, 'Transferred');
  assert.equal(rows['Money transfer'].evidence[0].text, statement);
  assert.equal(rows['Transfer timing'].value, 'about ten minutes ago');
  assert.equal(rows['Transfer timing'].evidence[0].text, timing);
  assert.equal(rows.Method, undefined);
  for (const reply of ['நான் பேநேங் மூலம் ஸ்கிரீன்ஷாட் அனுப்பினேன்', 'நான் பேநேங் மூலம் அனுப்பினேன்']) {
    assert.deepEqual(afterTransferQuestion(reply).state.nextSteps, [], reply);
  }
});

test('a final Tamil denial supersedes an affirmative and its transfer details', () => {
  for (const [lead, denial] of [
    ['ஆமாம். ', 'ஆனால் நான் பணம் அனுப்பவில்லை'],
    ['ஆமாம். ', 'நான் பணம் அனுப்பவே இல்லை'],
    ['ஆமாம். ', 'நான் பணம் அனுப்பவே இல்லைங்க'],
    ['ஆமாம். ', 'பணம் எதையும் அனுப்பவில்லை'],
    ['ஆமாம். ', 'நான் பேநேங் மூலம் பணம் அனுப்பவில்லை'],
    ['ஆமாம். ', 'நான் பணம் எதுவும் அனுப்பவில்லை'],
    ['ஆமாம். ', 'நான் எந்தப் பணமும் அனுப்பவில்லை'],
    ['Yes. PayNow மூலமா. ஒரு பத்து நிமிஷம் ஆச்சு. ', 'ஆனால் நான் எந்த பணமும் அனுப்பவேயில்லை'],
    ['Yes. PayNow மூலமா. ', 'இல்லை, நான் இன்னும் பணம் அனுப்பவில்லை'],
    ['ஆமாம், PayNow மூலம் ஒரு பத்து நிமிஷம் ஆச்சு. ', 'நான் பணம் இன்னும் அனுப்பவில்லை'],
    ['நான் பணம் அனுப்பினேன், ', 'ஆனா இதுவரை நான் பணம் அனுப்பவில்லை'],
    ['ஆமாம், PayNow மூலமா, ', 'இல்லை, நான் இன்னும் பணம் அனுப்பவில்லை'],
    ['I sent it by PayNow. ', 'ஆனால் நான் பணம் அனுப்பவில்லை'],
  ]) {
    const run = afterTransferQuestion(lead + denial + '.');
    const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
    assert.equal(rows['Money transfer']?.value, 'No transfer', lead + denial);
    assert.equal(rows['Money transfer'].evidence[0].text, denial);
    assert.equal(rows.Method, undefined);
    assert.equal(rows['Transfer timing'], undefined);
    assert.deepEqual(run.state.nextSteps, []);
    assert.ok(!run.speech.some(item => item.id === 'scam-bank-first'));
  }
});

test('Tamil corrections respect the final payment assertion and ignore unrelated denials', () => {
  for (const reply of [
    'இல்லை. ஆனால் நான் பணம் அனுப்பினேன்.',
    'ஆமாம். ஆனால் நான் இன்னும் ஸ்கிரீன்ஷாட் அனுப்பவில்லை.',
    'ஆமாம். ஆனால் அவர் பணம் அனுப்பவில்லை.',
    'ஆமாம். அவர் எந்தப் பணமும் அனுப்பவில்லை.',
    'ஆமாம். நான் ஸ்கிரீன்ஷாட் எதுவும் அனுப்பவே இல்லை.',
    'ஆமாம். நான் பணம் அனுப்பவே இல்லை என்று சொன்னாங்க.',
    'ஆமாம். என்னிடம் ஸ்கிரீன்ஷாட் இல்லை.',
    'ஆமாம். ஆனால் நான் பணம் அனுப்பவில்லைன்னு சொன்னாங்க.',
  ]) {
    const run = afterTransferQuestion(reply);
    assert.equal(run.speech.at(-1).id, 'scam-bank-first', reply);
  }
});

test('Tamil screenshot delivery cannot confirm or override a money transfer', () => {
  for (const denial of ['', 'நான் பணம் அனுப்பவில்லை. ']) {
    const run = afterTransferQuestion(denial + 'நான் ஸ்கிரீன்ஷாட் அனுப்பினேன்.');
    assert.equal(run.state.nextSteps.length, 0);
    const status = scamRows(run.state).find(row => row.label === 'Money transfer');
    assert.equal(status?.value, denial ? 'No transfer' : undefined);
    if (denial) assert.equal(status.evidence[0].text, 'நான் பணம் அனுப்பவில்லை');
  }
});

test('Tamil payment before a separate question and English payment with Tamil timing both route to the bank', () => {
  for (const statement of ['நான் பணம் அனுப்பினேன். என்ன செய்ய வேண்டும்?', 'I sent it by PayNow. ஒரு பத்து நிமிஷம் ஆச்சு.']) {
    const run = afterTransferQuestion(statement);
    const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
    assert.equal(rows['Money transfer'].value, 'Transferred');
    assert.equal(rows['Money transfer'].evidence[0].text, statement.split('.')[0]);
    if (statement.includes('PayNow')) {
      assert.equal(rows.Method.value, 'PayNow');
      assert.equal(rows['Transfer timing'].value, 'about ten minutes ago');
      assert.equal(rows['Transfer timing'].evidence[0].text, 'ஒரு பத்து நிமிஷம் ஆச்சு');
    }
    assert.equal(run.speech.at(-1).id, 'scam-bank-first');
    run.playback('scam-bank-first', 'started');
    run.playback('scam-bank-first', 'completed');
    run.advance(2550);
    assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  }
});

test('Tamil evidence prompts support the live spelling and distinguish a single record', () => {
  for (const [statement, question, expected] of [
    ['அந்த WhatsApp உரையாடலும் பணம் அனுப்பின ஸ்கிரீன்ஷாட்டும் இருக்கு', 'ரெண்டையும் வச்சிக்கணுமா', 'Chat and screenshot'],
    ['என்னிடம் வாட்ஸ்அப் உரையாடலும் ஸ்கிரீன் ஷாட்டும் இருக்கின்றன', 'அவற்றை சேமித்து வைக்க வேண்டுமா', 'Chat and screenshot'],
    ['என்னிடம் ஸ்கிரீன்ஷாட் இருக்கு', 'அதை வச்சுக்கணுமா?', 'Screenshot'],
  ]) {
    const run = afterTransferQuestion('ஆமாம், Pay Now மூலமா. ஒரு பத்து நிமிஷம் ஆச்சு.');
    run.playback('scam-bank-first', 'started');
    run.playback('scam-bank-first', 'completed');
    run.fragment(' ' + statement + '. ' + question);
    run.advance(2550);
    const row = scamRows(run.state).find(row => row.label === 'Supporting records');
    assert.equal(row.value, expected);
    assert.equal(row.evidence[0].text, statement);
    assert.match(run.speech.at(-1).id, /^scam-evidence-answer:ta:/);
    assert.equal(run.speech.at(-1).text.includes('ரெண்டையும்'), expected === 'Chat and screenshot');
  }
});

test('Tamil transfer details must belong to the payment or immediately follow it', () => {
  const split = afterTransferQuestion('ஆமாம். PayNow மூலமா. ஒரு பத்து நிமிஷம் ஆச்சு.');
  const rows = Object.fromEntries(scamRows(split.state).map(row => [row.label, row]));
  assert.equal(rows.Method.value, 'PayNow');
  assert.equal(rows['Transfer timing'].value, 'about ten minutes ago');
  const other = afterTransferQuestion('I sent it by PayNow. They called me. ஒரு பத்து நிமிஷம் ஆச்சு.');
  assert.ok(!scamRows(other.state).some(row => row.label === 'Transfer timing'));
});

test('a leading English yes with PayNow answers the delivered transfer question across Tamil sentence breaks', () => {
  for (const reply of ['Yes. PayNow மூலமா.', 'Yes, PayNow.', 'Yes PayNow மூலமா']) {
    const run = afterTransferQuestion(reply + ' ஒரு பத்து நிமிஷம் ஆச்சு.');
    const rows = Object.fromEntries(scamRows(run.state).map(row => [row.label, row]));
    assert.equal(rows['Money transfer']?.value, 'Transferred', reply);
    assert.equal(rows.Method.evidence[0].text, 'PayNow');
    assert.equal(rows['Transfer timing'].value, 'about ten minutes ago');
    assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  }
});

test('unrelated English affirmations in mixed replies cannot establish payment', () => {
  for (const reply of ['Yes. என்னிடம் ஸ்கிரீன்ஷாட் இருக்கு.', 'என்னிடம் ஸ்கிரீன்ஷாட் இருக்கு. Yes, PayNow.', 'Yes. PayNow மூலமா?', 'Yes, I have PayNow. ஒரு பத்து நிமிஷம் ஆச்சு.']) {
    const run = afterTransferQuestion(reply);
    assert.ok(!scamRows(run.state).some(row => row.label === 'Money transfer'), reply);
  }
});

test('a comma before the Tamil retention question preserves the records assertion through English sign-off', () => {
  const statement = 'அந்த WhatsApp உரையாடலும் பணம் அனுப்பின ஸ்கிரீன்ஷாட்டும் இருக்கு';
  for (const punctuation of ['', '?']) {
    const run = afterTransferQuestion('ஆமாம், PayNow மூலம் ஒரு பத்து நிமிஷம் ஆச்சு.');
    run.playback('scam-bank-first', 'started');
    run.playback('scam-bank-first', 'completed');
    run.fragment(' ' + statement + ', இரண்டையும் வச்சிக்கணுமா' + punctuation);
    run.advance(2550);
    const answer = run.speech.at(-1).id;
    assert.match(answer, /^scam-evidence-answer:ta:/);
    run.playback(answer, 'started');
    run.playback(answer, 'completed');
    run.fragment(" Okay, I've got both of them here. I'll call them now. Thank you");
    run.advance(2550);
    const row = scamRows(run.state).find(row => row.label === 'Supporting records');
    assert.equal(row?.value, 'Chat and screenshot');
    assert.equal(row.evidence[0].text, statement);
  }
});

test('SMRT sign-off queues one named server reply regardless of raw provider events', () => {
  for (const native of ['none', 'started', 'completed']) {
    const run = fixture({ liveSpeech: true });
    run.fragment('I left my bag on the North South Line MRT. Nobody took it.');
    run.advance(900);
    const guidance = run.speech.at(-1).id;
    assert.match(guidance, /:smrt$/);
    run.playback(guidance, 'started');
    run.playback(guidance, 'completed');
    run.fragment('Thank you, goodbye.');
    if (native !== 'none') run.playback('provider-3', 'started');
    if (native === 'completed') run.playback('provider-3', 'completed');
    run.advance(1800);
    const closings = run.speech.filter(item => item.id.startsWith('lost-close:'));
    assert.equal(closings.length, 1, native);
  }
});

test('mic records survive an unpunctuated Tamil question and a coordinated English bank commitment', () => {
  const statement = 'என்னிடம் WhatsApp செய்தியும் screenshot-உம் இருக்கு';
  for (const nativeReply of ['none', 'started', 'completed']) {
    const run = afterTransferQuestion('ஆமாம், நான் PayNow மூலம் பணம் அனுப்பினேன் சுமார் பத்து நிமிடங்களுக்கு முன்பு');
    run.playback('scam-bank-first', 'started');
    run.playback('scam-bank-first', 'completed');
    run.fragment(' ' + statement + ' இரண்டையும் வைத்திருக்க வேண்டுமா');
    run.advance(2550);
    const answer = run.speech.at(-1).id;
    assert.match(answer, /^scam-evidence-answer:ta:/);
    run.playback(answer, 'started');
    run.playback(answer, 'completed');
    run.fragment(' Thanks, I’ll keep them and phone my bank right away. Goodbye');
    if (nativeReply !== 'none') run.playback('provider-3', 'started');
    if (nativeReply === 'completed') run.playback('provider-3', 'completed');
    run.advance(3400);
    const row = scamRows(run.state).find(row => row.label === 'Supporting records');
    assert.equal(row?.value, 'Chat and screenshot');
    assert.equal(row.evidence[0].text, statement);
    assert.equal(run.speech.filter(item => item.id.startsWith('scam-close:')).length, nativeReply === 'started' ? 0 : 1, nativeReply);
  }
});

test('Mandarin interrupts SMRT, preserves separate evidence and maps an answer only after the station question', async () => {
  const run = fixture({ liveSpeech: true });
  let time = 0;
  function say(...parts) {
    time += 100;
    run.advance(time);
    parts.forEach(text => run.fragment(text));
    run.advance(time += 900);
    return run.speech.at(-1);
  }
  function play(item) {
    run.playback(item.id, 'started');
    run.playback(item.id, 'completed');
  }
  const theft = say("Hi, sorry ah, I think I left my bag on the MRT just now. I've still got my keys in my hand, so I thought I had everything. Who do I call?");
  assert.equal(theft.route, 'clarify-theft');
  play(theft);
  const line = say("No, I don't think anyone took it. I put it on the seat next to me. It's a grey backpack. I just walked off without it.");
  assert.equal(line.route, 'clarify-operator');
  play(line);
  const smrt = say('North South Line, I think. The red one. Hang on, let me check my journey.');
  assert.equal(smrt.route, 'smrt');
  run.playback(smrt.id, 'started');
  const sbs = say('等一下，我记错了。是滨海', '市区线，不是南北线。');
  assert.equal(sbs.route, 'sbs-transit');
  assert.match(sbs.text, /新捷运/);
  assert.equal(run.cancellations.at(-1), 'superseded');
  run.playback(smrt.id, 'completed');
  assert.ok(!run.state.outcome);
  play(sbs);
  assert.equal(run.state.outcome.route, 'sbs-transit');
  assert.equal(run.state.nextSteps[0].officialSource.url, 'https://sbstransit.com.sg/lost-found');
  const route = run.state.details.find(group => group.label === 'MRT line');
  assert.equal(route.evidence.map(part => part.text).join(''), '滨海市区线');
  assert.equal(route.superseded[0].evidence[0].text, 'North South Line');
  const station = say('那填表的时候要写什么？');
  assert.match(station.text, /哪一站下车/);
  play(station);
  const form = say('武吉士站。出了站，我才发现背包不见了。');
  assert.match(form.text, /武吉士站下车/);
  await new Promise(resolve => setImmediate(resolve));
  const rows = scamRows(run.state);
  assert.equal(rows.find(row => row.label === 'Alighting station').location.label, 'Bugis MRT');
  assert.equal(rows.filter(row => row.location).length, 1);
  play(form);
  assert.match(say("Okay, I'll do that. Thanks for helping me sort out which line it was.").id, /^lost-close:/);
});

function pendingMandarinReferral(correction = '我说错了，是滨海市区线。', options) {
  const run = fixture({ liveSpeech: true, ...options });
  run.fragment('I left my bag on the North South Line MRT. Nobody took it.');
  run.advance(1000);
  const smrt = run.speech.at(-1);
  assert.equal(smrt.route, 'smrt');
  run.playback(smrt.id, 'started');
  run.fragment(correction);
  run.advance(2000);
  const sbs = run.speech.find(item => item.route === 'sbs-transit');
  assert.match(sbs.id, /:zh$/);
  assert.match(sbs.text, /新捷运/);
  return run;
}

test('a failed Mandarin referral still allows form guidance and a farewell', () => {
  const run = pendingMandarinReferral();
  const referral = run.speech.at(-1);
  run.playback(referral.id, 'stalled', undefined, 'audio_unavailable');
  const retry = run.speech.at(-1);
  assert.equal(retry.id, referral.id + ':retry-1');
  assert.equal(run.state.nextSteps[0].playbackStatus, 'pending');
  run.playback(retry.id, 'stalled', undefined, 'audio_unavailable');
  assert.equal(run.state.nextSteps[0].playbackStatus, 'unavailable');
  assert.equal(run.state.nextSteps[0].playbackId, retry.id);
  assert.ok(!run.state.outcome);

  run.fragment('那填表的时候要写什么？');
  run.advance(3100);
  const station = run.speech.at(-1);
  assert.match(station.id, /^lost-form-station:\d+:zh$/);
  run.playback(station.id, 'started');
  run.playback(station.id, 'completed');
  run.fragment('武吉士站。出了站，我才发现背包不见了。');
  run.advance(4200);
  const form = run.speech.at(-1);
  assert.match(form.id, /^lost-form-answer:\d+:zh$/);
  run.playback(form.id, 'started');
  run.playback(form.id, 'completed');
  run.fragment("Okay, I'll do that. Thanks for helping me sort out which line it was.");
  run.advance(5300);
  assert.match(run.speech.at(-1).id, /^lost-close:/);
  assert.ok(!run.state.outcome);
});

function correctedMandarinJourney(correction) {
  const run = pendingMandarinReferral(correction);
  const sbs = run.speech.find(item => item.route === 'sbs-transit');
  run.playback(sbs.id, 'started');
  run.playback(sbs.id, 'completed');
  return run;
}

test('a pending caption or overlapping mic onset cannot answer the alighting question', () => {
  for (const late of [false, true]) {
    const run = correctedMandarinJourney();
    run.fragment('那填表的时候要写什么？');
    run.advance(5000);
    const station = run.speech.at(-1);
    assert.match(station.id, /^lost-form-station:\d+:zh$/);
    run.playback(station.id, 'started');
    run.advance(5100);
    if (!late) run.fragment('武吉士站。');
    run.advance(5250);
    run.playback(station.id, 'completed', late ? 250 : undefined);
    if (late) {
      run.media('speech_started', 200);
      run.fragment('武吉士站。');
      run.media('speech_ended');
    }
    run.advance(6350);
    assert.equal(scamRows(run.state).some(row => row.label === 'Alighting station'), false);
    assert.equal(run.speech.at(-1), station);
    if (late) run.media('speech_started', 400);
    run.fragment('武吉士站。');
    if (late) run.media('speech_ended');
    run.advance(7500);
    assert.match(run.speech.at(-1).text, /武吉士站下车/);
  }
});

test('an explicit alighting station skips the station prompt and keeps the form answer in verified Mandarin', () => {
  const run = correctedMandarinJourney();
  run.fragment('我在武吉士站下车。');
  run.advance(3000);
  run.fragment('那填表的时候要写什么？');
  run.advance(4000);
  assert.match(run.speech.at(-1).id, /^lost-form-answer:\d+:zh$/);
  assert.match(run.speech.at(-1).text, /武吉士站下车/);
});

test('a Mandarin correction and form question queue the verified referral before the station prompt', () => {
  const run = correctedMandarinJourney('我说错了，是滨海市区线。那填表的时候要写什么？');
  assert.match(run.speech.at(-2).text, /新捷运/);
  assert.match(run.speech.at(-1).id, /^lost-form-station:\d+:zh$/);
});

test('an unheard Mandarin station question retries once and only its actual playback permits a bare station answer', () => {
  for (const mode of ['completed', 'stalled', 'started', 'interrupted', 'caller']) {
    const run = correctedMandarinJourney();
    run.fragment('那,填表的时候要写什么');
    run.advance(5000);
    const station = run.speech.at(-1);
    assert.match(station.id, /^lost-form-station:\d+:zh$/);
    if (mode === 'started') run.playback(station.id, 'started');
    if (mode === 'caller') run.media('speech_started');
    run.playback(station.id, mode === 'interrupted' ? 'interrupted' : 'stalled', undefined, 'audio_unavailable');
    if (['started', 'interrupted', 'caller'].includes(mode)) {
      assert.equal(run.speech.at(-1), station);
      continue;
    }
    const retry = run.speech.at(-1);
    assert.equal(retry.id, station.id + ':retry-1');
    assert.equal(retry.text, station.text);
    run.playback(station.id, 'completed');
    if (mode === 'completed') run.playback(retry.id, 'started');
    run.playback(retry.id, mode, undefined, 'audio_unavailable');
    assert.equal(run.speech.at(-1), retry);
    run.fragment('武吉士站。');
    run.advance(6100);
    assert.equal(scamRows(run.state).some(row => row.label === 'Alighting station'), mode === 'completed');
  }
});

test('caption punctuation preserves Mandarin corrections and the caller’s role at Bugis', () => {
  for (const pause of ['。', '.', ',', '，', '', ' ']) {
    const correction = ['我记错了', '是滨海市区线', '不是南北线', '那填表的时候要写什么?'].join(pause);
    for (const [detail, alighted] of [
      ['出了站' + pause + '我才发现背包不见了', true],
      ['我在那里下车。', true],
      ['我在那里上车。', false],
      ['我在那里转车。', false],
      ['我在那里下车吗？', false],
    ]) {
      const run = correctedMandarinJourney(correction);
      const prompt = run.speech.at(-1);
      assert.match(prompt.id, /^lost-form-station:/, correction);
      run.playback(prompt.id, 'started');
      run.playback(prompt.id, 'completed');
      const reply = ' 武吉士站' + pause + detail;
      run.fragment(reply);
      run.advance(3500);
      const station = scamRows(run.state).find(row => row.label === 'Alighting station');
      assert.equal(Boolean(station), alighted, reply);
      assert.equal(run.speech.at(-1).text.includes('武吉士'), alighted, reply);
      if (station) assert.equal(station.evidence[0].text, '武吉士站');
    }
  }
});

function pendingMandarinForm() {
  const run = correctedMandarinJourney();
  run.fragment('那,填表的时候要写什么');
  run.advance(5000);
  const station = run.speech.at(-1);
  run.playback(station.id, 'started');
  run.playback(station.id, 'completed');
  run.fragment('武吉士站。');
  run.advance(6100);
  const form = run.speech.at(-1);
  assert.match(form.id, /^lost-form-answer:\d+:zh$/);
  return run;
}

test('unheard Mandarin form guidance retries once after the caller gives the station', () => {
  const run = pendingMandarinForm();
  const form = run.speech.at(-1);
  run.playback(form.id, 'stalled', undefined, 'audio_unavailable');
  const retry = run.speech.at(-1);
  assert.deepEqual(retry, { ...form, id: form.id + ':retry-1' });
  run.playback(retry.id, 'stalled', undefined, 'audio_unavailable');
  assert.equal(run.speech.at(-1), retry);
});

test('a new caller turn cancels only the unheard form command before corrected guidance', () => {
  for (const retry of [false, true]) {
    for (const withMedia of [false, true]) {
      const run = pendingMandarinForm();
      const form = run.speech.at(-1);
      if (retry) run.playback(form.id, 'stalled', undefined, 'audio_unavailable');
      const queued = run.speech.at(-1);
      const before = run.cancelledIds.length;
      if (withMedia) {
        run.media('speech_started');
        assert.deepEqual(run.cancelledIds.slice(before), [queued.id]);
      }
      run.fragment('Actually I was on the North South Line.');
      if (withMedia) run.media('speech_ended');
      run.advance(7500);
      assert.equal(run.speech.at(-1).route, 'smrt');
      for (const id of [form.id, queued.id]) {
        run.playback(id, 'stalled', undefined, 'audio_unavailable');
        run.playback(id, 'started');
        run.playback(id, 'completed');
      }
      assert.deepEqual(run.cancelledIds.slice(before), [queued.id]);
      assert.equal(run.speech.at(-1).route, 'smrt');
      assert.ok(!run.state.outcome);
    }
  }
});

test('only actual playback of the one fresh Mandarin referral can deliver guidance', () => {
  for (const completed of [false, true]) {
    const run = pendingMandarinReferral();
    const referral = run.speech.at(-1);
    run.playback(referral.id, 'stalled', undefined, 'audio_unavailable');
    const retry = run.speech.at(-1);
    assert.deepEqual(retry, { ...referral, id: referral.id + ':retry-1' });
    run.playback(referral.id, 'started');
    run.playback(referral.id, 'completed');
    assert.equal(run.state.outcome, null);
    if (completed) run.playback(retry.id, 'started');
    run.playback(retry.id, completed ? 'completed' : 'stalled', undefined, 'audio_unavailable');
    assert.equal(run.state.outcome?.decisionId, completed ? retry.id : undefined);
    assert.equal(run.speech.at(-1), retry);
  }
});

test('Mandarin guidance cannot retry after playback, interruption, reset or caller activity', () => {
  for (const setup of [pendingMandarinReferral, pendingMandarinForm]) {
    for (const mode of ['started', 'interrupted', 'reset', 'talking', 'pending', 'changed', 'superseded']) {
      const run = setup();
      const original = run.speech.at(-1);
      if (mode === 'reset') run.reset();
      if (mode === 'talking') run.media('speech_started');
      if (mode === 'pending') run.fragment('Wait a moment.');
      if (mode === 'changed') {
        run.fragment('Actually I was on the North South Line.');
        run.advance(7500);
      }
      if (mode === 'started' || mode === 'interrupted') run.playback(original.id, mode);
      const count = run.speech.length;
      run.playback(original.id, 'stalled', undefined, mode === 'superseded' ? mode : 'audio_unavailable');
      assert.equal(run.speech.length, count, mode);
    }
  }
  const run = pendingMandarinReferral('我说错了，是滨海市区线。那填表的时候要写什么？');
  const station = run.speech.at(-1);
  run.playback(run.speech.at(-2).id, 'stalled', undefined, 'audio_unavailable');
  assert.equal(run.speech.at(-1), station);
});

function liveTurns() {
  const lookups = [];
  const run = fixture({ liveSpeech: true, resolveLocation: (name, kind) => { lookups.push([name, kind]); } });
  let now = 0;
  return {
    lookups, state: run.state,
    row: label => run.state.details.flatMap(group => [group, ...(group.rows ?? [])]).find(row => row.label === label),
    say(...parts) {
      const count = run.speech.length;
      for (const part of parts) run.fragment(part);
      run.advance(now += 900);
      const [reply, extra] = run.speech.slice(count);
      assert.equal(extra, undefined, parts.join(''));
      if (reply) {
        run.playback(reply.id, 'started');
        run.playback(reply.id, 'completed');
        run.advance(now += 100);
      }
      return reply;
    },
  };
}

test('Mandarin switch after getting off without a bag asks about theft once in Mandarin', () => {
  const { say, row } = liveTurns();
  assert.equal(say(' Hi, um, I got off the MRT without my bag lah. How do I get it back').route, 'clarify-theft');
  assert.equal(row('Lost item').value, 'bag');
  const reply = say(' 我在武吉士站下车,背包留在地铁上了,应该是东西线');
  assert.match(reply.text, /被偷/);
  assert.equal(row('Alighting station').value, 'Bugis');
  assert.equal(row('Journey').value, undefined);
  assert.equal(say('应该是东西线'), undefined);
  assert.equal(say('我的背包被偷了。').route, 'spf-police-report');
});

test('original Mandarin theft evidence and line correction survive the English form question', () => {
  const { say, row, state } = liveTurns();
  assert.equal(say(' Hello, I left my backpack behind on the MRT').route, 'clarify-theft');
  assert.equal(row('Lost item').value, 'backpack');
  assert.match(say(' 没有被', '偷,我忘了拿,应该是东西线').text, /哪条地铁线/);
  assert.equal(row('Journey').value, undefined);
  assert.equal(row('Reason to suspect theft').evidence.map(e => e.text).join(''), '没有被偷');
  assert.match(say(' 我想起来了,是滨海市', '区线,不是东西线。我在武吉士站下车,要找哪家公司').text, /新捷运/);
  assert.equal(row('MRT line').value, 'Downtown Line');
  assert.equal(row('Alighting station').value, 'Bugis');
  assert.equal(state.outcome.route, 'sbs-transit');
  assert.match(say(' Please switch back to English. No, I just left it behind. What detail should I put in the form').text, /SBS Transit Lost & Found form/);
  assert.equal(say(' Downtown'), undefined);
  assert.match(say(' Line Thank you, goodbye').id, /^lost-close:/);
});

test('MRT switches reject hypothetical items and reported, uncertain or conflicting Mandarin theft', () => {
  assert.equal(liveTurns().say('If I got off the train without my wallet, who would I call?'), undefined);
  for (const claim of ['“没有被偷”', '朋友说没有被偷', '没有被偷吗？', '可能没有被偷', '没有被偷，但是可能被偷了',
    '没有被偷，应该吧。', '没有被偷，我不確定。', '没有被偷，是朋友告诉我的。',
    '没有被偷，我不太确定。', '没有被偷，我不知道。', '没有被偷，我也不知道。', '没有被偷，我不敢肯定。',
    '没有被偷，我不确定，东西线。', '被偷了。我也不知道。', '没有被偷，我不敢肯定是东西线。']) {
    const { say, row } = liveTurns();
    say('I exited the train without my red wallet.');
    say(claim);
    assert.equal(row('Reason to suspect theft').value, undefined, claim);
  }
  const { say, row } = liveTurns();
  say('I left my bag on the MRT.');
  assert.equal(say('沒被偷。是東西線。').route, 'smrt');
  assert.equal(say('更正一下，是滨海市区线，不是东西线。').route, 'sbs-transit');
  assert.equal(row('MRT line').superseded[0].value, 'East-West Line');
});

test('Malay switch captures safety and asks for timing before giving routine guidance', () => {
  const { say, row, state } = liveTurns();
  say(' Hi, my upstairs neighbour is dragging furniture across the floor again lah. It’s so late');
  assert.equal(say(' Boleh cakap Melayu? Bunyi kuat sangat, anak saya tak boleh tidur, kami semua selamat').id, 'neighbour-timing:ms');
  assert.equal(row('Current safety').value, 'kami semua selamat');
  assert.equal(state.nextSteps.length, 0);
  assert.equal(say('Setiap malam.').id, 'neighbour-community-resolution');
});

test('Malay safety and home address retain their own spans through English noise follow-up', async () => {
  const { say, row, state, lookups } = liveTurns();
  say(" Hello, I'd like to make a noise complaint about the neighbour upstairs in Toa Payoh");
  assert.equal(say(' Boleh cakap Melayu? Jiran saya selalu buat bising pada waktu malam').id, 'neighbour-safety:ms');
  assert.equal(say(' Tiada sesiapa dalam bahaya, kami tinggal di Blok seratus l', 'apan puluh tiga, Toa Payoh Central').id, 'neighbour-community-resolution');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lookups, [['Block 183 Toa Payoh Central', 'caller']]);
  assert.equal(row('Caller location').evidence.map(e => e.text).join(''), 'Blok seratus lapan puluh tiga, Toa Payoh Central');
  assert.equal(row('Incident location').value, undefined);
  assert.equal(row('Current safety').value, 'Tiada sesiapa dalam bahaya');
  assert.match(say(' English please, we are safe here, what can I do about the noise tomorrow').text, /Community Mediation Centre/);
  assert.equal(row('Complaint').value, 'Jiran saya selalu buat bising pada waktu malam');
  assert.equal(state.handoff, undefined);
});

test('an explicit goodbye after played neighbour guidance gets one reply and leaves the mic open', () => {
  for (const native of ['none', 'started', 'completed']) {
    const run = fixture({ liveSpeech: true });
    run.fragment('Jiran saya bising setiap malam.');
    run.advance(900);
    run.playback('neighbour-safety:ms', 'started');
    run.playback('neighbour-safety:ms', 'completed');
    run.fragment('Tiada sesiapa dalam bahaya.');
    run.advance(1800);
    run.playback('neighbour-community-resolution', 'started');
    run.playback('neighbour-community-resolution', 'completed');
    assert.equal(run.state.outcome.status, 'guidance-given');
    run.media('speech_started');
    run.advance(2801);
    run.fragment(' Thanks');
    run.advance(2968);
    run.fragment(' for');
    run.advance(3041);
    run.media('speech_ended');
    run.advance(3242);
    run.media('speech_started');
    run.advance(3640);
    run.media('speech_ended');
    run.advance(3776);
    run.fragment(' explaining');
    run.advance(4484);
    run.fragment('. Bye');
    if (native !== 'none') run.playback('provider-3', 'started');
    if (native === 'completed') run.playback('provider-3', 'completed');
    run.advance(5400);
    const replies = run.speech.filter(item => item.id.startsWith('neighbour-close:'));
    assert.equal(replies.length, native === 'started' ? 0 : 1, native);
    assert.equal(run.state.outcome.status, 'guidance-given');
    if (replies.length) {
      run.playback(replies[0].id, 'started');
      run.playback(replies[0].id, 'completed');
    }
    assert.deepEqual(run.endings, []);
    run.fragment('Can I speak to an operator?');
    run.advance(6300);
    assert.equal(run.state.handoff.priority, 'ordinary');
  }
});

test('neighbour closings require played guidance and a standalone sign-off', () => {
  const { say } = liveTurns();
  say('Jiran saya bising setiap malam.');
  assert.equal(say('Thanks for explaining. Bye.'), undefined);
  assert.equal(say('Tiada sesiapa dalam bahaya.').id, 'neighbour-community-resolution');
  for (const line of ['Thanks for explaining.', 'He said goodbye.', 'Goodbye?', '“Thanks, bye.”']) {
    assert.equal(say(line), undefined, line);
  }
});

test('Malay quoted or qualified safety does not unlock mediation or misplace the caller', async () => {
  for (const claim of ['“Kami semua selamat”', 'Mungkin kami semua selamat', 'Kami semua selamat?', 'Dia kata, kami semua selamat', 'Kami semua tidak selamat',
    'Kami semua selamat, tapi anak saya tidak selamat.', 'Dia beritahu saya, kami semua selamat.',
    'Kami semua selamat. Kami tidak selamat.', 'Dia beritahu saya. Kami semua selamat.',
    'Kami semua selamat. Saya tak pasti.', 'Kami semua selamat. Saya tidak pasti.', 'Dia cakap. Kami semua selamat.',
    'Kami semua selamat, tapi saya rasa tidak begitu selamat.', 'Kami semua selamat. Sebenarnya tidak.',
    'Mungkin. Kami semua selamat.', 'Kami semua selamat. Jiran saya bising tapi saya kurang yakin.']) {
    const { say, row, state } = liveTurns();
    say('Jiran saya bising setiap malam.');
    say(claim);
    assert.equal(state.nextSteps.length, 0, claim);
    assert.equal(row('Current safety').value, undefined, claim);
  }
  const { say, lookups } = liveTurns();
  say('Jiran saya bising setiap malam.');
  say('Bunyi itu di Blok dua ratus lima belas, Tampines Street 21.');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(lookups, [['Block 215 Tampines Street 21', 'incident']]);
});

test('English safety replies switch the Malay timing prompt back to English', () => {
  for (const claim of ['No one is in danger.', 'English please, no one is in danger.']) {
    const { say, row } = liveTurns();
    assert.equal(say('Jiran saya bising.').id, 'neighbour-safety:ms');
    assert.match(say(claim)?.text ?? '', /when.*noise/i, claim);
    assert.match(row('Current safety').value, /^no one is in danger$/i);
    assert.equal(say('Every night.').id, 'neighbour-community-resolution');
  }
});

test('a comma after the Malay request preserves the original complaint and safety spans', () => {
  const { say, row } = liveTurns();
  assert.equal(say('Boleh cakap Melayu, jiran saya selalu buat bising pada waktu malam').id, 'neighbour-safety:ms');
  assert.equal(say('Tiada sesiapa dalam bahaya, kami tinggal di Blok seratus lapan puluh tiga, Toa Payoh Central').id, 'neighbour-community-resolution');
  assert.equal(row('Complaint').value, 'jiran saya selalu buat bising pada waktu malam');
  assert.equal(row('Current safety').value, 'Tiada sesiapa dalam bahaya');
  assert.equal(row('Caller location').evidence.map(e => e.text).join(''), 'Blok seratus lapan puluh tiga, Toa Payoh Central');
});

function mrtCaptionFixture(fragmentQuietMs) {
  const run = pendingMandarinReferral(undefined, { fragmentQuietMs, resolveTurn: async () => ({ action: 'clarify' }) });
  run.playback(run.speech[0].id, 'interrupted');
  const referral = run.speech.at(-1);
  run.playback(referral.id, 'started');
  run.playback(referral.id, 'completed');
  return run;
}

for (const quiet of [650, 850]) {
  test(`a delayed Mandarin suffix completes the same form question (${quiet} ms)`, async () => {
    const run = mrtCaptionFixture(quiet);
    run.media('speech_started');
    run.fragment(' 那,填表');
    run.media('speech_ended');
    run.advance(3183);
    run.fragment('的时候要写什么');
    run.advance(4300);
    await new Promise(setImmediate);
    assert.match(run.speech.at(-1).id, /^lost-form-station:\d+:zh$/);
    assert.equal(run.speech.filter(s => s.id.startsWith('luna-clarification')).length, 0);
  });

  test(`late "station" preserves the queued Bugis form answer (${quiet} ms)`, async () => {
    const run = mrtCaptionFixture(quiet);
    run.fragment('那,填表的时候要写什么');
    run.advance(3000);
    const question = run.speech.at(-1);
    run.playback(question.id, 'started');
    run.playback(question.id, 'completed');
    run.advance(3100);
    run.media('speech_started');
    run.fragment(' I got off at Bugis. I only noticed my bag was gone once I left the');
    run.media('speech_ended');
    run.advance(4067);
    const answer = run.speech.at(-1);
    assert.match(answer.id, /^lost-form-answer:/);
    run.fragment(' station');
    if (quiet === 850) run.playback(answer.id, 'started');
    run.advance(5200);
    await new Promise(setImmediate);
    assert.equal(run.cancelledIds.includes(answer.id), false);
    assert.equal(run.speech.at(-1), answer);
    assert.equal(run.speech.filter(s => s.id.startsWith('lost-form-answer')).length, 1);
    assert.match(answer.text, /Bugis/);
  });
}

test('late scam evidence question retains one answer as more words arrive', () => {
  const run = fixture({ liveSpeech: true });
  run.fragment('I was scammed. I transferred money by PayNow ten minutes ago.');
  run.advance(900);
  run.playback('scam-bank-first', 'started');
  run.playback('scam-bank-first', 'completed');
  run.playback('scam-offer-report-draft', 'started');
  run.media('speech_started');
  run.playback('scam-offer-report-draft', 'interrupted');
  run.fragment('Should I keep');
  run.media('speech_ended');
  run.advance(1800);
  run.fragment(' the screenshots');
  run.advance(2700);
  run.fragment(' too?');
  run.advance(3600);
  const answers = run.speech.filter(s => s.id.startsWith('scam-evidence-answer'));
  assert.equal(answers.length, 1);
  assert.ok(!run.cancelledIds.includes(answers[0].id));
});

test('a late danger suffix triggers an immediate handoff before the next caption timeout', () => {
  const run = fixture();
  run.media('speech_started');
  const first = run.fragment('My neighbour is kicking');
  run.media('speech_ended');
  run.advance(900);
  const second = run.fragment(' my door right now.');
  assert.equal(run.state.handoff?.priority, 'urgent');
  assert.deepEqual(run.state.handoff.evidenceIds, [first, second]);
});

test('a fresh onset separates an incomplete question from the next reply', () => {
  const run = mrtCaptionFixture(650);
  run.media('speech_started');
  run.fragment('那,填表');
  run.media('speech_ended');
  run.advance(2800);
  run.media('speech_started');
  run.fragment('的时候要写什么');
  run.media('speech_ended');
  run.advance(3800);
  assert.ok(!run.speech.some(s => s.id.startsWith('lost-form-station')));
});

test('late qualification withdraws the provisional transfer and bank advice', async () => {
  const run = fixture({ liveSpeech: true, fragmentQuietMs: 650, resolveTurn: async () => ({ action: 'clarify' }) });
  run.fragment('Is this a scam?');
  run.advance(850);
  run.playback('scam-check-transfer', 'started');
  run.playback('scam-check-transfer', 'completed');
  run.advance(900);
  run.media('speech_started');
  run.fragment('Yes', 900, 'caller', 900);
  run.media('speech_ended');
  run.advance(1600);
  assert.equal(run.speech.at(-1).id, 'scam-bank-first');
  run.fragment(' but I’m not sure.', 1100, 'caller', 1100);
  run.advance(2450);
  await new Promise(setImmediate);
  assert.ok(!scamRows(run.state).some(row => row.value === 'Transferred'));
  assert.equal(run.speech.at(-1).id, 'scam-check-transfer:repeat');
  assert.equal(run.state.nextSteps.some(step => step.title === 'Contact your bank first'), false);
  assert.ok(run.cancellations.includes('superseded'));
});

test('late provider punctuation does not repeat a courtesy', () => {
  const run = fixture({ liveSpeech: true, fragmentQuietMs: 650 });
  run.media('speech_started');
  run.fragment('Thanks', 10, 'caller', 10);
  run.media('speech_ended');
  run.advance(700);
  run.fragment('.', 210, 'caller', 210);
  run.playback('server-thanks:1', 'started');
  run.playback('server-thanks:1', 'completed');
  run.advance(1450);
  assert.deepEqual(run.speech.map(item => item.id), ['server-thanks:1']);
  assert.deepEqual(run.cancellations, []);
});

test('a delayed route correction replaces pending form guidance with the revised referral', () => {
  const run = mrtCaptionFixture(650);
  run.fragment('那,填表的时候要写什么');
  run.advance(3000);
  const question = run.speech.at(-1);
  run.playback(question.id, 'started');
  run.playback(question.id, 'completed');
  run.advance(3100);
  run.media('speech_started');
  run.fragment('I got off at Bugis', 3100, 'caller', 3100);
  run.media('speech_ended');
  run.advance(4100);
  const form = run.speech.at(-1);
  assert.match(form.id, /^lost-form-answer:/);
  run.fragment('. Actually it was the North South Line.', 3500, 'caller', 3500);
  run.advance(4900);
  assert.ok(run.cancelledIds.includes(form.id));
  assert.equal(run.speech.at(-1).route, 'smrt');
});

test('a distant audio timestamp or expired turn cannot complete a previous form question', async () => {
  for (const [arrival, start] of [[2750, 5500], [4700, 2300]]) {
    const run = mrtCaptionFixture(650);
    run.media('speech_started');
    run.fragment('那,填表', 2000, 'caller', 2000);
    run.media('speech_ended');
    run.advance(arrival);
    run.fragment('的时候要写什么', start, 'caller', start);
    run.advance(arrival + 700);
    await new Promise(setImmediate);
    assert.ok(!run.speech.some(s => s.id.startsWith('lost-form-station')));
  }
});
