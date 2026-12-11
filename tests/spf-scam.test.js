import assert from 'node:assert/strict';
import test from 'node:test';
import { createEvidenceLedger } from '../server/spf-evidence.js';
import { createScamIntake, SCAM_FIELDS, SCAM_SOURCES, validateScamFact } from '../server/spf-scam.js';

function scenario() {
  const ledger = createEvidenceLedger();
  let numberOfFragments = 0;

  function hear(text, offsetMs, speaker = 'caller', extra = {}) {
    const eventId = `f-${++numberOfFragments}`;
    ledger.appendFragment({ eventId, text, speaker, offsetMs, ...extra });
    return [{ eventId, start: 0, end: text.length }];
  }

  function capture(field, value, evidence, options = {}) {
    return ledger.propose({ field, value, evidence, ...options }, validateScamFact).ok;
  }

  function discloseTransfer() {
    const evidence = hear('I paid a scammer 600 dollars through a bank transfer ten minutes ago.', 100);
    assert.ok(capture(SCAM_FIELDS.transferStatus, 'transferred', evidence));
    assert.ok(capture(SCAM_FIELDS.transferTiming, 'ten minutes ago', evidence));
    assert.ok(capture(SCAM_FIELDS.transferAmount, '600 dollars', evidence));
    return evidence;
  }

  const scam = createScamIntake(ledger);
  function receive(text, offsetMs, options) {
    const evidence = hear(text, offsetMs);
    return scam.receive({ text, evidence: (start = 0, end = text.length) => [{ ...evidence[0], start, end }] }, options);
  }

  return { ledger, scam, hear, capture, discloseTransfer, receive };
}

test('bank guidance has the first stable speech ID until playback completes', () => {
  const { scam, hear, capture, receive } = scenario();
  const evidence = hear('I transferred money five minutes ago.', 50);
  assert.ok(capture(SCAM_FIELDS.transferStatus, 'transferred', evidence));
  const bank = scam.decision();
  assert.match(bank.text, /^Call your bank immediately\b.*loss\.$/);
  assert.equal(bank.sources[0], SCAM_SOURCES.response);
  assert.equal(bank.sources[1], SCAM_SOURCES.bank);
  assert.equal(bank.evidence[0].eventId, evidence[0].eventId);
  assert.equal(scam.snapshot().reportDraft, null);

  assert.ok(capture(SCAM_FIELDS.transferTiming, 'five minutes ago', evidence));
  assert.equal(scam.playback({ id: bank.id, state: 'started' }), true);
  assert.equal(scam.playback({ id: 'scam-report-review-1', state: 'completed' }), false);
  assert.equal(scam.decision().id, bank.id);
  assert.equal(scam.decision().text, bank.text);
    assert.equal(scam.decision().id, bank.id);
  assert.equal(scam.playback({ id: bank.id, state: 'completed' }), true);
  assert.equal(scam.playback({ id: bank.id, state: 'completed' }), false);

  const offer = scam.decision();
  assert.equal(offer.id, 'scam-offer-report-draft');
  assert.equal(scam.snapshot().reportDraft, null);
  receive('Can you help me prepare a police report summary?', 400);
  assert.equal(scam.decision().id, 'scam-report-amount');
  receive('S$485.', 500, { question: scam.decision() });
  const followUp = scam.decision();
  assert.match(followUp.text, /five minutes ago/);
  assert.equal(followUp.sources[0], SCAM_SOURCES.report);
  assert.equal(followUp.sources[1], SCAM_SOURCES.reportDetails);
  assert.equal(scam.decision().id, followUp.id);
  assert.equal(scam.snapshot().bank.status, 'advice-delivered');
});

test('volunteered credentials are absent from bank and draft evidence while the category still links to the caller', () => {
  for (const secret of ['FictionalExample', 'Fictional123abc']) {
    const { ledger, scam, receive } = scenario();
    const text = `I shared my ${secret} banking password.`;
    receive(text, 100);
    const fact = ledger.get(SCAM_FIELDS.accountCompromised);
    const [anchor] = fact.evidence;
    assert.equal(fact.value, 'compromised');
    assert.equal(anchor.text, 'banking password');
    assert.equal(text.slice(anchor.start, anchor.end), 'banking password');
    assert.equal(anchor.eventId, ledger.snapshot().fragments[0].eventId);
    assert.deepEqual(scam.snapshot().bank.evidence, [anchor]);
    assert.ok(scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    assert.deepEqual(scam.snapshot().reportDraft.evidence, [anchor]);
    assert.equal(ledger.snapshot().fragments[0].text, text);
  }
});

test('a transfer and credential disclosure in one clause keep separate safe evidence', () => {
  const disclosure = 'I shared my FictionalExample banking password';
  const transfer = 'I transferred 600 dollars ten minutes ago';
  for (const text of [`${transfer} and ${disclosure}.`, `${disclosure} and ${transfer}.`]) {
    const { ledger, scam, receive } = scenario();
    receive(text, 100);
    const [transferAnchor] = ledger.get(SCAM_FIELDS.transferStatus).evidence;
    const [accountAnchor] = ledger.get(SCAM_FIELDS.accountCompromised).evidence;
    assert.match(transferAnchor.text, /^I transferred 600 dollars ten minutes ago/);
    assert.equal(accountAnchor.text, 'banking password');
    assert.equal(transferAnchor.eventId, accountAnchor.eventId);
    const bank = scam.decision();
    assert.doesNotMatch(JSON.stringify(bank.evidence), /FictionalExample/);
    assert.ok(scam.playback({ id: bank.id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    assert.doesNotMatch(JSON.stringify(scam.snapshot().reportDraft.evidence), /FictionalExample/);
  }
});

test('draft readback includes an independent transfer and a safe compromise category', () => {
  for (const [disclosure, credential] of [
    ['read my OTP aloud, S$987654', 'OTP'],
    ['told them my PIN was 123456', 'PIN'],
    ['provided the one-time passcode 123456', 'one-time passcode'],
    ['texted 123456 as my verification code', 'verification code'],
    ['recited 123456 from my banking password', null],
  ]) {
    const { ledger, scam, receive } = scenario();
    receive('I transferred S$480 through PayNow ten minutes ago and ' + disclosure + '.', 100);
    assert.equal(ledger.get(SCAM_FIELDS.accountCompromised)?.evidence[0].text, credential ?? undefined, disclosure);
    const bank = scam.decision();
    assert.ok(scam.playback({ id: bank.id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    const review = scam.decision();
    assert.match(review.text, /money transfer of S\$480 ten minutes ago via PayNow/);
    assert.doesNotMatch(JSON.stringify([bank, review, scam.snapshot().reportDraft]), /123456|987654/);
  }
});

test('a cross-clause credential is absent from transfer fields, bank speech and draft readback', () => {
  const { ledger, scam, receive } = scenario();
  receive('I transferred S$480 through PayNow ten minutes ago and S$987654 is the code. It was my OTP.', 100);
  const bank = scam.decision();
  assert.equal(bank.id, 'scam-bank-first');
  assert.ok(scam.playback({ id: bank.id, state: 'started', offsetMs: 150 }));
  assert.ok(scam.playback({ id: bank.id, state: 'completed', offsetMs: 200 }));
  receive('Can you help me prepare a police report summary?', 300);
  const review = scam.decision();
  assert.equal(ledger.get(SCAM_FIELDS.transferAmount)?.value, 's$480');
  assert.match(review.text, /money transfer of S\$480 ten minutes ago via PayNow/);
  assert.doesNotMatch(JSON.stringify([ledger.snapshot().fields, bank, review, scam.snapshot()]), /987654/);
});

test('a detached currency-looking adjunct does not become transfer evidence before or after its explanation', () => {
  for (const separate of [false, true]) {
    const { ledger, scam, receive } = scenario();
    const payment = 'I transferred S$480 through PayNow ten minutes ago';
    const assertion = payment + ', with S$987654.';
    receive(separate ? assertion : assertion + ' It was my OTP.', 100);
    const assertSafeFacts = () => {
      const status = ledger.get(SCAM_FIELDS.transferStatus);
      assert.equal(status.value, 'transferred');
      assert.deepEqual(status.evidence.map(({ text }) => text), [payment]);
      assert.deepEqual(ledger.get(SCAM_FIELDS.transferAmount).evidence.map(({ text }) => text), ['S$480']);
      assert.doesNotMatch(JSON.stringify([ledger.snapshot().fields, scam.snapshot()]), /987654/);
    };
    assertSafeFacts();
    if (separate) receive('It was my OTP.', 150);
    assertSafeFacts();
    assert.ok(scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    const readback = scam.decision();
    assert.match(readback.text, /money transfer of S\$480 ten minutes ago via PayNow/);
    assert.doesNotMatch(JSON.stringify(readback), /987654/);
  }
});

test('credential usage leaves the independently reported transfer in the draft', () => {
  for (const adjunct of ['using my OTP S$987654', 'with S$987654 as my OTP']) {
    const { ledger, scam, receive } = scenario();
    const payment = 'I transferred S$480 through PayNow ten minutes ago';
    receive(payment + ' ' + adjunct + '.', 100);
    assert.deepEqual(ledger.get(SCAM_FIELDS.transferStatus).evidence.map(({ text }) => text), [payment]);
    assert.ok(scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    assert.match(scam.decision().text, /money transfer of S\$480 ten minutes ago via PayNow/);
    assert.doesNotMatch(JSON.stringify([ledger.snapshot().fields, scam.snapshot(), scam.decision()]), /987654/);
  }
});

test('a coordinated contact report after a credential keeps its own exact evidence', () => {
  const { ledger, scam, receive } = scenario();
  const text = 'I transferred S$480 through PayNow ten minutes ago using my OTP 987654, and Someone on WhatsApp claimed to be from my bank, and I still have the transaction screenshot.';
  receive(text, 100);

  for (const [field, expected] of [
    [SCAM_FIELDS.transferAmount, 'S$480'],
    [SCAM_FIELDS.transferMethod, 'PayNow'],
    [SCAM_FIELDS.transferTiming, 'ten minutes ago'],
    [SCAM_FIELDS.contactChannel, 'WhatsApp'],
    [SCAM_FIELDS.claimedIdentity, 'my bank'],
    [SCAM_FIELDS.records, 'screenshot'],
  ]) {
    const [span] = ledger.get(field)?.evidence ?? [];
    assert.equal(span?.text, expected);
    assert.equal(text.slice(span.start, span.end), expected);
  }

  const bank = scam.decision();
  assert.ok(scam.playback({ id: bank.id, state: 'completed', offsetMs: 200 }));
  receive('Can you help me prepare a police report summary?', 300);
  const review = scam.decision();
  assert.match(review.text, /S\$480 ten minutes ago via PayNow/);
  assert.match(review.text, /contacted you via WhatsApp.*claimed identity was your bank.*supporting records/);
  assert.doesNotMatch(JSON.stringify([ledger.snapshot().fields, bank, review, scam.snapshot().reportDraft]), /987654/);
});

test('a direct contact report after a credential preserves the contact method', () => {
  const { ledger, receive } = scenario();
  receive('I used my OTP 987654, and They contacted me through Telegram.', 100);
  assert.deepEqual(ledger.get(SCAM_FIELDS.contactChannel)?.evidence.map(({ text }) => text), ['Telegram']);
});

test('an adjacent hedge only affects the contact facts it qualifies after a credential', () => {
  for (const [tail, channelStatus, identityStatus] of [
    [', but I am not sure it was WhatsApp.', 'uncertain', 'confirmed'],
    [', but I’m not sure.', 'uncertain', 'uncertain'],
    ['. I am not sure they were from my bank.', 'confirmed', 'uncertain'],
    [', but I am not sure I saved the WhatsApp screenshot.', 'confirmed', 'confirmed'],
  ]) {
    const { ledger, scam, receive } = scenario();
    const text = 'I transferred S$480 through PayNow ten minutes ago using my OTP 987654, and Someone on WhatsApp claimed to be from my bank' + tail;
    receive(text, 100);

    for (const [field, status, expected] of [
      [SCAM_FIELDS.transferAmount, 'confirmed', 'S$480'],
      [SCAM_FIELDS.contactChannel, channelStatus, 'WhatsApp'],
      [SCAM_FIELDS.claimedIdentity, identityStatus, 'my bank'],
    ]) {
      const fact = ledger.get(field);
      assert.equal(fact?.status, status, tail);
      const [span] = fact.evidence;
      assert.equal(span.text, expected);
      assert.equal(span.start, text.indexOf(expected));
      assert.equal(text.slice(span.start, span.end), expected);
    }

    const bank = scam.decision();
    assert.ok(scam.playback({ id: bank.id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    const review = scam.decision();
    assert.match(review.text, /S\$480 ten minutes ago via PayNow/);
    assert.equal(review.text.includes('WhatsApp'), channelStatus === 'confirmed', tail);
    assert.equal(review.text.includes('claimed identity was your bank'), identityStatus === 'confirmed', tail);
    assert.doesNotMatch(JSON.stringify([ledger.snapshot().fields, bank, review, scam.snapshot().reportDraft]), /987654/);
  }
});

test('an unsupported or quoted contact after a credential does not enter the draft', () => {
  for (const tail of [
    'Someone on WhatsApp',
    'Someone claimed to be from my bank and WhatsApp was open',
    'Someone on WhatsApp claimed to be from my book club',
    'Someone on WhatsApp claimed to be from my bank or a delivery company',
    '"Someone on WhatsApp claimed to be from my bank"',
  ]) {
    const { ledger, scam, receive } = scenario();
    receive('I transferred S$480 through PayNow ten minutes ago using my OTP 987654, and ' + tail + '.', 100);
    assert.equal(ledger.get(SCAM_FIELDS.contactChannel), null, tail);
    assert.equal(ledger.get(SCAM_FIELDS.transferAmount)?.value, 's$480', tail);
    const bank = scam.decision();
    assert.ok(scam.playback({ id: bank.id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    assert.doesNotMatch(JSON.stringify([bank, scam.decision(), scam.snapshot().reportDraft]), /WhatsApp|987654/, tail);
  }
});

test('a credential request preserves exact contact evidence and a separate transfer denial', () => {
  const { ledger, scam, receive } = scenario();
  receive('The scammer contacted me on WhatsApp to ask for my OTP. I did not send any money.', 100);
  assert.deepEqual(ledger.get(SCAM_FIELDS.contactChannel).evidence.map(({ text }) => text), ['WhatsApp']);
  assert.equal(ledger.get(SCAM_FIELDS.transferStatus).value, 'not_transferred');
  assert.equal(ledger.get(SCAM_FIELDS.accountCompromised), null);
  assert.equal(scam.decision().id, 'scam-check-account');
});

test('only a clear amount correction survives an adjacent credential disclosure', () => {
  for (const [correction, expected] of [
    ['Actually, it was S$485 and I shared my OTP 987654.', 'S$485'],
    ['Correction, it was S$485. I shared my OTP 987654.', 'S$485'],
    ['Correction, it might have been S$485 and I shared my OTP 987654.', 'S$480'],
    ['It was S$485 and I shared my OTP 987654.', 'S$480'],
    ['Actually, it was S$987654. It was my OTP.', 'S$480'],
  ]) {
    const { ledger, scam, receive } = scenario();
    receive('I transferred S$480 through PayNow ten minutes ago.', 100);
    assert.ok(scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    const original = scam.decision();
    assert.ok(scam.playback({ id: original.id, state: 'completed', offsetMs: 350 }));
    receive(correction, 450);
    const revised = scam.decision();
    assert.ok((revised ?? original).text.includes(expected), correction);
    assert.deepEqual(ledger.get(SCAM_FIELDS.transferAmount).evidence.map(({ text }) => text), [expected], correction);
    if (expected === 'S$485') {
      assert.notEqual(revised?.id, original.id);
      assert.deepEqual(ledger.get(SCAM_FIELDS.accountCompromised).evidence.map(({ text }) => text), ['OTP']);
    }
    assert.doesNotMatch(JSON.stringify([ledger.snapshot().fields, revised, scam.snapshot()]), /987654/);
  }
});

test('a monetary-looking disclosure cannot supply details missing from a transfer', () => {
  const { ledger, scam, receive } = scenario();
  receive('I transferred money and S$987654 is the code. It was my OTP.', 100);
  assert.equal(ledger.get(SCAM_FIELDS.transferStatus)?.value, 'transferred');
  assert.equal(ledger.get(SCAM_FIELDS.transferAmount), null);
  assert.doesNotMatch(JSON.stringify(scam.decision()), /987654/);
});

test('an unqualified reference after a transfer does not establish its amount', () => {
  const { ledger, receive } = scenario();
  receive('I transferred some money today and it was S$987654.', 100);
  assert.equal(ledger.get(SCAM_FIELDS.transferStatus)?.value, 'transferred');
  assert.equal(ledger.get(SCAM_FIELDS.transferAmount), null);
  assert.doesNotMatch(JSON.stringify(ledger.snapshot().fields), /987654/);
});

test('grounded coordinated transfers and an explicit amount correction remain supported', () => {
  for (const secondTransfer of ['I paid S$240 via PayNow today', 'then paid S$240 via PayNow today']) {
    const { ledger, receive } = scenario();
    receive('I transferred S$480 through PayPal yesterday and ' + secondTransfer + '.', 100);
    assert.equal(ledger.get(SCAM_FIELDS.transferAmount)?.value, 's$240');
    assert.equal(ledger.get(SCAM_FIELDS.transferTiming)?.value, 'today');
    assert.equal(ledger.get(SCAM_FIELDS.transferMethod)?.value, 'paynow');
    receive('Correction, it was S$250.', 200);
    assert.equal(ledger.get(SCAM_FIELDS.transferAmount)?.value, 's$250');
  }
});

test('asking about or mentioning a credential does not establish a transfer or a compromise', () => {
  for (const text of [
    'Should I read my OTP aloud, 123456?',
    'I never said my PIN was 123456.',
    'I gave the scammer a receipt, and my OTP code is S$987654.',
    'They said I read out my OTP 123456.',
    'I read my OTP 123456 to myself.',
    'I entered the shop and my card number is 123456.',
    'I told them I would never share my OTP.',
    'I shared a pin on the map.',
  ]) {
    const { scam, receive } = scenario();
    receive(text, 100);
    assert.equal(scam.decision().id, 'scam-check-transfer', text);
    assert.doesNotMatch(JSON.stringify(scam.snapshot()), /123456|987654/, text);
  }
});

test('the word and in a spoken transfer amount does not end the transfer clause', () => {
  const { ledger, receive } = scenario();
  receive('I transferred four hundred and eighty dollars and answered S$987654 with my OTP.', 100);
  const amount = ledger.get(SCAM_FIELDS.transferAmount);
  assert.equal(amount.value, 'four hundred and eighty dollars');
  assert.deepEqual(amount.evidence.map(span => span.text), ['four hundred and eighty dollars']);
  assert.doesNotMatch(JSON.stringify(ledger.snapshot().fields), /987654/);
});

test('credential text cannot fill a draft question that asks for a transfer amount', () => {
  for (const answer of [
    'S$987654. That is my one-time password.',
    'S$987654. I read my PIN aloud.',
    'S$987654 is the code.',
  ]) {
    const { ledger, scam, receive } = scenario();
    receive('I transferred money five minutes ago.', 100);
    assert.ok(scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 200 }));
    receive('Can you help me prepare a police report summary?', 300);
    const question = scam.decision();
    assert.equal(question.id, 'scam-report-amount');
    receive(answer, 500, { question });
    assert.equal(ledger.get(SCAM_FIELDS.transferAmount), null, answer);
    assert.equal(scam.snapshot().reportDraft, null, answer);
    assert.doesNotMatch(JSON.stringify(scam.snapshot()), /987654/, answer);
  }
});

test('a caller correction invalidates the old draft, and only a new reviewed revision can become ready', () => {
  const { scam, hear, capture, discloseTransfer, receive } = scenario();
  const transfer = discloseTransfer();
  assert.equal(scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 250 }), true);
  receive('Can you help me prepare a police report summary?', 265);
  const firstDraft = scam.decision();
  assert.match(firstDraft.text, /600 dollars ten minutes ago/);
  const early = hear('Yes.', 290);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: early }), false);
  assert.equal(scam.playback({ id: firstDraft.id, state: 'completed', offsetMs: 400 }), true);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: early }), false);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: hear('Yes.', 310) }), false);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: hear('Yes.', 410, 'assistant') }), false);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: hear('Yes, but the amount is wrong.', 420) }), false);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: hear('No, that is wrong.', 430) }), true);
  assert.equal(scam.snapshot().reportDraft.status, 'needs-correction');
  assert.match(scam.decision().text, /What should I correct/);

  const correction = hear('Actually, the transfer was 160 dollars.', 500);
  assert.ok(capture(SCAM_FIELDS.transferAmount, '160 dollars', correction));
  const secondDraft = scam.decision();
  assert.notEqual(secondDraft.id, firstDraft.id);
  assert.match(secondDraft.text, /160 dollars/);
  assert.deepEqual(secondDraft.evidence.map(span => span.eventId), [transfer[0].eventId, correction[0].eventId]);
  assert.equal(scam.playback({ id: firstDraft.id, state: 'completed', offsetMs: 510 }), false);
  assert.equal(scam.snapshot().reportDraft.status, 'awaiting-review');
  assert.equal(scam.playback({ id: secondDraft.id, state: 'completed', offsetMs: 600 }), true);
  assert.equal(scam.snapshot().reportDraft.status, 'awaiting-confirmation');
  const approval = hear("Yes, that's correct.", 670);
  assert.equal(scam.confirmDraft({ revision: firstDraft.revision, evidence: approval }), false);
  assert.equal(scam.confirmDraft({ revision: secondDraft.revision, evidence: approval }), true);
  assert.equal(scam.confirmDraft({ revision: secondDraft.revision, evidence: approval }), false);
  assert.equal(scam.snapshot().reportDraft.status, 'ready');
  assert.equal(scam.snapshot().reportDraft.confirmationEvidence[0].eventId, approval[0].eventId);

  const filing = scam.decision();
  assert.match(filing.text, /still need to file.+Singapore Police Force/);
  assert.equal(filing.sources[0], SCAM_SOURCES.report);
  assert.equal(scam.decision().id, filing.id);
  assert.equal(scam.snapshot().bank.status, 'advice-delivered');

  const changed = hear('I was mistaken, the payment failed.', 710);
  assert.ok(capture(SCAM_FIELDS.transferStatus, 'not_transferred', changed));
  assert.equal(scam.snapshot().reportDraft, null);
  assert.equal(scam.snapshot().bank.status, 'not-required');
});

test('account compromise gets the same bank advice without asking for a credential value', () => {
  const { scam, hear, capture } = scenario();
  assert.match(scam.decision().text, /Did you transfer any money/);
  const noTransfer = hear("I didn't transfer any money.", 100);
  assert.ok(capture(SCAM_FIELDS.transferStatus, 'not_transferred', noTransfer));
  assert.match(scam.decision().text, /share only whether it happened/);

  const compromised = hear('I entered my card details on the fake site.', 200);
  assert.ok(capture(SCAM_FIELDS.accountCompromised, 'compromised', compromised));
  assert.equal(scam.decision().id, 'scam-bank-first');
  assert.deepEqual(scam.decision().evidence.map(span => span.eventId), [compromised[0].eventId]);
});

test('caller uncertainty, assistant claims and irrelevant text cannot authorize bank guidance', () => {
  const { scam, hear, capture } = scenario();
  assert.equal(capture(SCAM_FIELDS.transferStatus, 'transferred', hear('They sent me a message.', 100)), false);
  assert.equal(capture(SCAM_FIELDS.transferStatus, 'transferred', hear('You transferred money.', 110, 'assistant')), false);
  assert.ok(capture(SCAM_FIELDS.transferStatus, 'transferred', hear('I might have transferred money.', 150)));
  assert.equal(scam.decision().id, 'scam-check-transfer');

  const noLoss = hear("I didn't send any money and I didn't share bank details.", 200);
  assert.ok(capture(SCAM_FIELDS.transferStatus, 'not_transferred',
    [{ ...noLoss[0], end: "I didn't send any money".length }]));
  assert.ok(capture(SCAM_FIELDS.accountCompromised, 'not_compromised', noLoss));
  const advice = scam.decision();
  assert.equal(advice.id, 'scamshield-check');
  assert.match(advice.text, /1799/);
  assert.equal(advice.sources[0], SCAM_SOURCES.helpline);
  assert.equal(scam.snapshot().reportDraft, null);
});

test('only scoped facts become structured details', () => {
  const message = 'My fictional OTP is 123456 and my fictional PIN is 1234.';
  assert.equal(validateScamFact({ field: 'otp', value: '123456', text: message }), null);
  assert.equal(validateScamFact({ field: SCAM_FIELDS.transferAmount, value: '123456', text: message }), null);
  assert.equal(validateScamFact({ field: SCAM_FIELDS.transferTiming, value: message, text: message }), null);
  assert.equal(validateScamFact({ field: SCAM_FIELDS.transferTiming, value: 'yesterday', text: 'I transferred it today.' }), null);
});

test('uses the current amount and time from an explicit self-correction', () => {
  const context = 'I transferred $500 yesterday, sorry, I mean $50 today.';
  for (const [field, stale, current] of [
    [SCAM_FIELDS.transferAmount, '$500', '$50'],
    [SCAM_FIELDS.transferTiming, 'yesterday', 'today'],
  ]) {
    assert.equal(validateScamFact({ field, value: stale, text: stale, context }), null);
    assert.equal(validateScamFact({ field, value: stale, text: context, context }), null);
    assert.equal(validateScamFact({ field, value: current, text: current, context })?.value, current);
  }
});

test('a suspicion about being scammed does not make a separate affirmed transfer uncertain', () => {
  const text = 'I think I’ve been scammed. I transferred four hundred and eighty dollars ten minutes ago.';
  assert.equal(validateScamFact({ field: SCAM_FIELDS.transferStatus, value: 'transferred', text })?.uncertain, false);
  assert.equal(validateScamFact({ field: SCAM_FIELDS.transferAmount, value: 'four hundred and eighty dollars', text })?.uncertain, false);
});

test('draft review checks the latest complete caller utterance and preserves exact multi-fragment evidence', () => {
  const { scam, hear, discloseTransfer, receive } = scenario();
  discloseTransfer();
  scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 250 });
  receive('Can you help me prepare a police report summary?', 265);
  const draft = scam.decision();
  scam.playback({ id: draft.id, state: 'completed', offsetMs: 400 });
  const head = hear('Yes', 410, 'caller', { streamId: 'qualified', sequence: 1 });
  const tail = hear(' but the amount is wrong.', 420, 'caller', { streamId: 'qualified', sequence: 2 });
  assert.equal(scam.confirmDraft({ revision: draft.revision, evidence: head }), false);
  assert.equal(scam.confirmDraft({ revision: draft.revision, evidence: [...head, ...tail] }), false);
  assert.equal(scam.snapshot().reportDraft.status, 'awaiting-confirmation');

  const last = hear(' that summary is accurate.', 450, 'caller', { streamId: 'approval', sequence: 2 });
  const first = hear('Yes,', 440, 'caller', { streamId: 'approval', sequence: 1 });
  assert.equal(scam.confirmDraft({ revision: draft.revision, evidence: [...last, ...first] }), true);
  assert.deepEqual(scam.snapshot().reportDraft.confirmationEvidence.map(({ text }) => text), ['Yes,', ' that summary is accurate.']);
});

test('a report approval cannot use a partial span or an older caller utterance', () => {
  const { scam, hear, discloseTransfer, receive } = scenario();
  discloseTransfer();
  scam.playback({ id: scam.decision().id, state: 'completed', offsetMs: 250 });
  receive('Can you help me prepare a police report summary?', 265);
  const draft = scam.decision();
  scam.playback({ id: draft.id, state: 'completed', offsetMs: 400 });
  const initial = hear('Yes.', 410);
  const first = hear('No,', 440, 'caller', { streamId: 'rejection', sequence: 1 });
  const second = hear(' that is wrong.', 450, 'caller', { streamId: 'rejection', sequence: 2 });
  assert.equal(scam.confirmDraft({ revision: draft.revision, evidence: initial }), false);
  assert.equal(scam.confirmDraft({ revision: draft.revision, evidence: [{ ...first[0], end: 2 }, ...second] }), false);
  assert.equal(scam.confirmDraft({ revision: draft.revision, evidence: [...first, ...second] }), true);
  assert.equal(scam.snapshot().reportDraft.status, 'needs-correction');
  assert.deepEqual(scam.decision().evidence.map(({ text }) => text), ['No,', ' that is wrong.']);
});
