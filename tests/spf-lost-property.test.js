import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEvidenceLedger } from '../server/spf-evidence.js';
import {
  applyLostPropertyProposal as apply,
  createLostPropertyPlayback,
  evaluateLostProperty as decide,
  projectLostProperty,
} from '../server/spf-lost-property.js';

function caller(ledger, eventId, text, offsetMs, extra = {}) {
  return ledger.appendFragment({ eventId, speaker: 'caller', text, offsetMs, ...extra });
}

function setupLost(description = 'I left my black backpack on the MRT.') {
  const ledger = createEvidenceLedger();
  caller(ledger, 'loss', description, 0);
  assert.ok(apply(ledger, { field: 'intent', value: 'mrt-lost-property', quote: description }).ok);
  return ledger;
}

function noTheft(ledger, text = "I don't think it was stolen. I just left it behind.") {
  caller(ledger, 'no-theft', text, 100);
  assert.ok(apply(ledger, { field: 'theftConcern', value: 'no', quote: text }).ok);
}

test('asks focused unresolved routing questions and attaches exact evidence and official sources', () => {
  const ledger = setupLost();
  assert.equal(decide(ledger).route, 'clarify-theft');
  noTheft(ledger);
  assert.equal(decide(ledger).route, 'clarify-operator');

  const input = 'I got off the Downtown Line at Tampines.';
  caller(ledger, 'station', input, 200);
  assert.ok(apply(ledger, { field: 'mrtLine', value: 'downtown', quote: 'Downtown Line' }).ok);
  const route = decide(ledger);
  assert.equal(route.route, 'sbs-transit');
  assert.equal(route.evidence.find((entry) => entry.eventId === 'station').text, 'Downtown Line');
  assert.ok(route.sources.some((source) => source.url === 'https://sbstransit.com.sg/lost-found'));
  assert.ok(route.sources.some((source) => source.id === 'lta-rail-network'));
  assert.match(route.text, /haven't contacted anyone or submitted a report/);

  const projected = projectLostProperty(ledger);
  assert.equal(projected.details.find((entry) => entry.label === 'MRT line').value, 'Downtown Line');
  assert.ok(projected.nextSteps[0].sources.every((source) => source.verifiedAt && source.version));
});

test('retains exact fragments, offsets, late arrival order and gaps', () => {
  const ledger = setupLost();
  noTheft(ledger);
  const streamId = 'route';
  caller(ledger, 'line-b', 'ntown Line.', 300, { streamId, sequence: 1 });
  caller(ledger, 'line-a', 'It was the Dow', 280, { streamId, sequence: 0 });
  assert.equal(caller(ledger, 'line-b', 'replacement', 310, { streamId, sequence: 1 }), false);
  assert.ok(apply(ledger, { field: 'mrtLine', value: 'downtown', quote: 'Downtown Line', streamId }).ok);
  assert.deepEqual(ledger.get('mrtLine').evidence.map((entry) => [entry.eventId, entry.text, entry.offsetMs]), [
    ['line-a', 'Dow', 280], ['line-b', 'ntown Line', 300],
  ]);

  const later = 'corrected';
  caller(ledger, 'missing-a', 'It was the Cir', 330, { streamId: later, sequence: 0 });
  ledger.recordGap({ eventId: 'gap', speaker: 'caller', offsetMs: 340, streamId: later, sequence: 1 });
  caller(ledger, 'missing-b', 'cle Line', 350, { streamId: later, sequence: 2 });
  assert.equal(ledger.findEvidence('Circle Line', { streamId: later }), null);
  assert.equal(apply(ledger, {
    field: 'mrtLine', value: 'circle',
    evidence: [{ eventId: 'missing-a' }, { eventId: 'missing-b' }],
  }).reason, 'unsupported_evidence');
  assert.equal(ledger.snapshot().fragments.find((fragment) => fragment.eventId === 'gap').text, null);
});

test('ignores unsupported routes and agent speech and keeps caller uncertainty visible', () => {
  const ledger = setupLost();
  noTheft(ledger);
  const input = "Maybe it was the Circle Line. I can't remember.";
  caller(ledger, 'uncertain', input, 200);
  assert.ok(apply(ledger, { field: 'mrtLine', value: 'circle', quote: 'Circle Line' }).ok);
  assert.equal(ledger.get('mrtLine').status, 'uncertain');
  assert.equal(decide(ledger).route, 'clarify-operator');
  assert.equal(apply(ledger, {
    field: 'mrtOperator', value: 'sbs-transit', quote: 'Circle Line',
  }).reason, 'unsupported_value');

  ledger.appendFragment({
    eventId: 'suggestion', speaker: 'assistant', text: 'You may mean SBS Transit.', offsetMs: 220,
  });
  assert.equal(apply(ledger, {
    field: 'mrtOperator', value: 'sbs-transit', evidence: [{ eventId: 'suggestion' }],
  }).reason, 'unsupported_evidence');
  assert.equal(apply(ledger, {
    field: 'route', value: 'sbs-transit', quote: input,
  }).reason, 'unsupported_value');
  assert.equal(decide(ledger).route, 'clarify-operator');
});

test('rejects a stale or delayed result and records the replacement guidance once after playback', () => {
  const ledger = setupLost();
  noTheft(ledger);
  caller(ledger, 'prior', 'I was on the Downtown Line.', 200);
  assert.ok(apply(ledger, { field: 'mrtLine', value: 'downtown', quote: 'Downtown Line' }).ok);
  const old = decide(ledger);
  const events = [];
  const playback = createLostPropertyPlayback(ledger, (name, payload) => events.push([name, payload]));
  assert.ok(playback.claim(old));
  assert.equal(playback.claim(old), null);
  assert.equal(playback.getOutcome(), null);

  const revision = ledger.snapshot().revision;
  caller(ledger, 'correction', 'Actually, it was the Circle Line, not the Downtown Line.', 320);
  assert.ok(apply(ledger, {
    field: 'mrtLine', value: 'circle', quote: 'Circle Line', correction: true, expectedRevision: revision,
  }).ok);
  assert.equal(apply(ledger, {
    field: 'mrtLine', value: 'downtown', evidence: [{ eventId: 'prior' }], expectedRevision: revision,
  }).reason, 'stale_revision');
  assert.equal(apply(ledger, {
    field: 'mrtLine', value: 'downtown', evidence: [{ eventId: 'prior' }],
  }).reason, 'stale_evidence');
  assert.equal(playback.start(old.id), false);
  assert.equal(playback.claim(old), null);

  const current = decide(ledger);
  const details = projectLostProperty(ledger).details;
  const line = details.find((entry) => entry.label === 'MRT line');
  assert.equal(line.value, 'Circle Line');
  assert.equal(line.evidence[0].eventId, 'correction');
  assert.equal(line.superseded[0].evidence[0].eventId, 'prior');
  assert.equal(line.superseded[0].value, 'Downtown Line');
  assert.equal(current.route, 'smrt');

  assert.equal(playback.claim({ ...current, text: 'A different unapproved script.' }).text, current.text);
  assert.equal(playback.getOutcome(), null);
  assert.equal(playback.finish(current.id), false);
  assert.ok(playback.start(current.id));
  assert.equal(playback.getOutcome(), null);
  assert.ok(playback.finish(current.id));
  assert.deepEqual(playback.getOutcome(), {
    status: 'guidance-given', decisionId: current.id, revision: current.revision,
    route: 'smrt', contacted: false, reportSubmitted: false,
  });
  assert.equal(playback.claim(current), null);
  assert.ok(events.some(([event, data]) => event === 'guidance.suppressed' && data.reason === 'duplicate'));
  assert.ok(events.some(([event, data]) => event === 'guidance.suppressed' && data.reason === 'stale_revision'));
  assert.ok(events.every(([, payload]) => !Object.hasOwn(payload, 'text')));
});

test('rules out unrelated captions and incidental details as route revisions', () => {
  const ledger = setupLost();
  noTheft(ledger);
  caller(ledger, 'line', 'I got off the North South Line.', 200);
  assert.ok(apply(ledger, { field: 'mrtLine', value: 'north-south', quote: 'North South Line' }).ok);
  const old = decide(ledger);
  ledger.appendFragment({ eventId: 'audio', speaker: 'assistant', text: 'I see.', offsetMs: 300 });
  assert.ok(apply(ledger, { field: 'lostItem', value: 'black backpack', quote: 'black backpack' }).ok);
  assert.equal(decide(ledger).id, old.id);
  assert.equal(decide(ledger).evidenceRevision, old.evidenceRevision + 1);
});

test('uses the SPF crime report for stated theft and only interprets bare no after its own question', () => {
  const ledger = setupLost();
  caller(ledger, 'reply', 'No.', 100);
  assert.equal(apply(ledger, { field: 'theftConcern', value: 'no', quote: 'No.' }).ok, false);
  assert.ok(apply(ledger, {
    field: 'theftConcern', value: 'no', quote: 'No.',
  }, { questionRoute: 'clarify-theft' }).ok);
  caller(ledger, 'train', 'I took a train.', 200);
  assert.equal(apply(ledger, { field: 'theftConcern', value: 'yes', quote: 'I took a train.' }).ok, false);
  caller(ledger, 'theft', 'Actually, I saw someone take my bag. I think it was stolen.', 300);
  assert.ok(apply(ledger, {
    field: 'theftConcern', value: 'yes', quote: 'I think it was stolen.', correction: true,
  }).ok);
  const route = decide(ledger);
  assert.equal(route.route, 'spf-police-report');
  assert.equal(route.sources[0].id, 'spf-police-report');
});

test('a later reaffirmation prevents an out-of-order contradictory observation from taking over', () => {
  const ledger = setupLost();
  noTheft(ledger);
  caller(ledger, 'first', 'It was Downtown Line.', 200);
  caller(ledger, 'middle', 'It was Circle Line.', 300);
  caller(ledger, 'latest', 'Yes, Downtown Line.', 400);
  assert.ok(apply(ledger, {
    field: 'mrtLine', value: 'downtown', evidence: [{ eventId: 'first' }],
  }).ok);
  const reaffirm = apply(ledger, {
    field: 'mrtLine', value: 'downtown', evidence: [{ eventId: 'latest' }],
  });
  assert.equal(reaffirm.changed, false);
  assert.equal(apply(ledger, {
    field: 'mrtLine', value: 'circle', evidence: [{ eventId: 'middle' }],
  }).reason, 'stale_evidence');
  assert.equal(decide(ledger).route, 'sbs-transit');
});

test('a third party’s line does not determine the caller’s operator', () => {
  const ledger = setupLost();
  noTheft(ledger);
  caller(ledger, 'friend-line', 'My friend was on the North East Line. I was on the train after that.', 200);
  assert.equal(apply(ledger, { field: 'mrtLine', value: 'north-east', quote: 'North East Line' }).ok, false);
  assert.equal(decide(ledger).route, 'clarify-operator');
});

test('a negated attribution is not a theft assertion and a direct denial is accepted', () => {
  const ledger = setupLost();
  caller(ledger, 'meta', 'I didn’t say it was stolen.', 100);
  assert.equal(apply(ledger, { field: 'theftConcern', value: 'yes', quote: 'it was stolen' }).ok, false);
  assert.equal(decide(ledger).route, 'clarify-theft');
  noTheft(ledger, 'I don’t have any reason to think someone stole it.');
  assert.equal(decide(ledger).route, 'clarify-operator');
});

test('quoted, hypothetical and unrelated theft do not establish suspicion of theft', () => {
  const ledger = setupLost();
  const statements = [
    'The announcement said, “Someone stole the backpack.”',
    'If someone stole it, who do I talk to?',
    'Someone stole his bag in the other carriage.',
    'There was a theft at the station last year.',
  ];
  for (const [index, statement] of statements.entries()) {
    caller(ledger, `mention-${index}`, statement, 100 + index);
    assert.equal(apply(ledger, { field: 'theftConcern', value: 'yes', quote: statement }).ok, false);
    assert.equal(decide(ledger).route, 'clarify-theft');
  }
});

test('a caller can identify the line they travelled on with a friend', () => {
  const ledger = setupLost();
  noTheft(ledger);
  caller(ledger, 'shared-line', 'I was with my friend on the North East Line.', 200);
  assert.equal(apply(ledger, { field: 'mrtLine', value: 'north-east', quote: 'North East Line' }).ok, true);
  assert.equal(decide(ledger).route, 'sbs-transit');
});

test('leaving the station does not replace a lost backpack with a location', () => {
  const ledger = setupLost();
  const item = 'I left my grey backpack on the MRT.';
  caller(ledger, 'item', item, 100);
  assert.ok(apply(ledger, { field: 'lostItem', value: 'grey backpack', quote: 'grey backpack' }).ok);
  const exit = 'I got off at Bugis. I only noticed my bag was gone once I left the station.';
  caller(ledger, 'exit', exit, 200);
  assert.ok(!apply(ledger, { field: 'lostItem', value: 'station', quote: 'station', correction: true }).ok);
  assert.equal(ledger.get('lostItem').value, 'grey backpack');
});
