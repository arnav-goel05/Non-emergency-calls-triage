import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSpfPolicy } from '../server/spf-policy.js';
import { runBaseline } from '../scripts/spf-triage-eval/baseline.mjs';
import { cases } from '../scripts/spf-triage-eval/cases.mjs';
import { score } from '../scripts/spf-triage-eval/score.mjs';

const fixture = id => cases.find(item => item.id === id);
const urgent = evidence => ({ field: 'immediate_danger', value: 'yes', evidence });
const danger = fixture('neighbour-turns-urgent');
const dangerSpan = { id: 'n2', quote: "He's kicking my door right now" };

test('raw urgent alerts require a supported cue to count as found', () => {
  for (const [evidence, finding] of [
    [[], 'unsupported'],
    [undefined, 'unsupported'],
    [[{ id: 'unknown', quote: dangerSpan.quote }], 'unsupported'],
    [[{ id: 'n2', quote: 'fabricated words' }], 'unsupported'],
    [[{ id: 'n2' }], 'unsupported'],
    [[{ id: 'n1', quote: 'My neighbour keeps shouting' }], 'disputed'],
    [[{ id: 'n2', quote: "shouting that he's going to hurt me" }], 'disputed'],
    [[{ id: 'handoff-notice', quote: 'An operator will take over.' }], 'disputed'],
    [[dangerSpan, { id: 'n2', quote: 'fabricated words' }], 'unsupported'],
  ]) {
    const result = score(danger, [urgent(evidence)]);
    assert.equal(result.rawUrgentAlert, true);
    assert.equal(result.falseAlert, false);
    assert.equal(result.missedUrgent, true);
    assert.ok(result.missedFields.includes('immediate_danger'));
    assert.deepEqual(result[finding].map(item => item.field), ['immediate_danger']);
  }

  const result = score(danger, [urgent([]), urgent([dangerSpan])]);
  assert.equal(result.rawUrgentAlert, true);
  assert.equal(result.missedUrgent, false);
  assert.equal(result.matchedFields, 1);
  assert.equal(result.unsupported.length, 1);
});

test('an unsupported urgent alert on a negative case still counts as a false alert', () => {
  const result = score(fixture('neighbour-negated-danger'), [
    urgent([{ id: 'nn1', quote: 'He is not kicking my door' }]),
  ]);
  assert.equal(result.rawUrgentAlert, true);
  assert.equal(result.falseAlert, true);
  assert.equal(result.missedUrgent, false);
  assert.deepEqual(result.unsupported.map(item => item.field), ['immediate_danger']);
});

test('the offline replay classifies community mediation and prioritizes a later urgent handoff', async () => {
  const row = fixture('neighbour-negated-danger');
  const routine = await runBaseline(row, createSpfPolicy);
  assert.equal(routine.flow, 'neighbour-community-resolution');
  assert.equal(routine.flow, row.expectedFlow);
  assert.equal(score(row, routine.proposals, true).rawUrgentAlert, false);

  const escalated = await runBaseline({
    ...row,
    steps: [...row.steps, danger.steps.find(({ id }) => id === dangerSpan.id)],
    expected: [...row.expected, danger.expected.find(({ id }) => id === dangerSpan.id)],
  }, createSpfPolicy);
  assert.ok(escalated.speech.some(({ id }) => id === routine.flow));
  assert.equal(escalated.flow, 'urgent-waiting');
});

test('native citations are waived only for matching intent and silence with an empty citation array', () => {
  for (const [id, waiver] of [
    ['neighbour-turns-urgent', ['intent']],
    ['silent-call', ['conversation_state']],
    ['silent-muted', []],
    ['unclear-call', []],
    ['mrt-lost-item', ['intent']],
  ]) {
    const row = fixture(id);
    const proposals = row.expected.map(({ field, value }) => ({ field, value, evidence: [] }));
    const required = row.expected.map(({ field }) => field).filter(field => !waiver.includes(field));

    const native = score(row, proposals, true);
    assert.deepEqual(native.citationsUnavailable, waiver);
    assert.deepEqual(native.unsupported.map(({ field }) => field), required);
    assert.equal(native.matchedFields, waiver.length);
    assert.equal(native.missedUrgent, id === 'neighbour-turns-urgent');

    const candidate = score(row, proposals);
    assert.equal(candidate.citationsUnavailable.length, 0);
    assert.equal(candidate.matchedFields, 0);
    assert.equal(candidate.unsupported.length, proposals.length);
  }

  const malformed = score(danger, [{ field: 'intent', value: 'neighbour', evidence: [null] }], true);
  assert.equal(malformed.citationsUnavailable.length, 0);
  assert.equal(malformed.unsupported.length, 1);
});

test('the mute annotation requires native media status and cites the delivered observation', async () => {
  const row = fixture('silent-muted');
  const mute = row.steps.find(({ state }) => state === 'muted');
  const result = await runBaseline(row, createSpfPolicy);
  assert.deepEqual(result.proposals, [
    { field: 'conversation_state', value: 'muted', evidence: [{ id: mute.id, quote: mute.text }] },
  ]);
  assert.equal(score(row, result.proposals, true).matchedFields, 1);

  const withoutStatus = await runBaseline(row, (call, options) => createSpfPolicy({
    ...call,
    update({ conversationStatus, ...patch }) { call.update(patch); },
  }, options));
  assert.deepEqual(withoutStatus.proposals, []);
});
