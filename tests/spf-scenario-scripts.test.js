import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import test from 'node:test';
import { mrtScenario } from '../public/spf-scenario-mrt.js';
import { scenarioScripts } from '../public/spf-scenario-scripts.js';

const ended = (id, text) => ({ id, state: 'ended', text });
const playing = (id, text) => ({ id, state: 'playing', text });
const waiting = priority => ({ transferId: 'transfer-1', priority, status: 'waiting' });
const accepted = (step, { output = [], snapshot, events = [] } = {}) => Boolean(step.until({ output, snapshot, events }));

test('scam waits for complete bank guidance and answers the evidence question', () => {
  const [, fear, transfer, bank, evidence] = scenarioScripts['recent-scam-transfer'].steps;
  const bankId = 'scam-bank-first';
  const snapshot = { nextSteps: [{ speechId: bankId, playbackStatus: 'played' }] };
  assert.equal(accepted(fear, { output: [playing('scam-check-transfer')] }), false);
  assert.equal(accepted(fear, { output: [ended('scam-check-transfer')] }), true);
  assert.equal(accepted(transfer, { output: [ended('scam-check-transfer')] }), false);
  assert.equal(accepted(transfer, { output: [ended('scam-check-transfer:clarify')] }), true);
  assert.equal(accepted(bank, { snapshot, output: [playing(bankId)] }), false);
  assert.equal(accepted(bank, { snapshot, output: [ended(bankId)] }), true);
  assert.equal(accepted(evidence, { output: [playing('scam-evidence-answer:2')] }), false);
  assert.equal(accepted(evidence, { output: [ended('scam-evidence-answer:2')] }), true);
});

test('silent call waits for the completed silence check and the unresolved review', () => {
  const { steps: [check, outcome], finish } = scenarioScripts['silent-call'];
  assert.equal(finish, 'retain');
  assert.equal(Boolean(check.run || outcome.run), false);
  assert.equal(accepted(check, { output: [playing('recovery-silence-check')] }), false);
  assert.equal(accepted(check, { output: [ended('recovery-silence-check')] }), true);
  assert.equal(accepted(outcome, { snapshot: { state: 'active', reason: 'no_response' } }), false);
  assert.equal(accepted(outcome, { snapshot: { state: 'review', reason: 'no_response' } }), true);
});

test('unclear speech waits for the spoken repeat and ordinary handoff notice', () => {
  const { steps: [, repeat, assistance], finish } = scenarioScripts['unclear-call'];
  assert.equal(finish, 'retain');
  assert.equal(accepted(repeat, { output: [playing('recovery-repeat-request')] }), false);
  assert.equal(accepted(repeat, { output: [ended('recovery-repeat-request')] }), true);
  const output = [ended('handoff-notice')];
  assert.equal(accepted(assistance, { snapshot: { handoff: waiting('ordinary') }, output }), false);
  assert.equal(accepted(assistance, {
    snapshot: { handoff: waiting('ordinary'), conversationStatus: 'unclear-after-repeat' }, output,
  }), true);
});

test('neighbour waits for the routine question and urgent notice to end before playing the next clip', async () => {
  const [, danger, address, answer, operator, caller] = scenarioScripts['neighbour-turns-urgent'].steps;
  assert.equal(accepted(danger, { output: [playing('neighbour-intake')] }), false);
  assert.equal(accepted(danger, { output: [ended('neighbour-intake')] }), true);
  const handoff = waiting('urgent');
  const readyForAddress = (output, transfer = handoff) => accepted(address, { snapshot: { handoff: transfer }, output });
  assert.equal(readyForAddress([playing('handoff-notice')]), false);
  assert.equal(readyForAddress([{ id: 'handoff-notice', state: 'interrupted' }]), false);
  assert.equal(readyForAddress([ended('provider-1')]), false);
  assert.equal(readyForAddress([ended('handoff-notice')], waiting('ordinary')), false);
  assert.equal(readyForAddress([ended('handoff-notice', 'Which block?')]), true);
  const answerReady = (confirmedDemoAddress, addressAcknowledgement) => accepted(answer, {
    snapshot: { handoff: { ...handoff, confirmedDemoAddress, addressAcknowledgement } },
  });
  assert.equal(answerReady(false, 'played'), false);
  assert.equal(answerReady(true, 'pending'), false);
  assert.equal(answerReady(true, 'played'), true);
  assert.equal(answerReady(true, 'unavailable'), true);
  const snapshot = { handoff: { ...handoff, status: 'connected' } };
  const ready = transferId => ({ type: 'spf-scenario-handoff-ready', data: { transferId } });
  assert.equal(accepted(operator, { snapshot, events: [ready('old-transfer')] }), false);
  assert.equal(accepted(operator, { snapshot, events: [ready(handoff.transferId)] }), true);
  const lines = [];
  const speak = async (_url, { text }) => lines.push(text);
  await operator.run({ speak });
  await caller.run({ speak });
  assert.equal(lines[0], 'I’m taking over now. Block 183, Toa Payoh Central, right?');
  assert.equal(lines[1], 'Yes, that’s right. I’m still inside.');
});

test('every scripted voice action has a packaged recording', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const signal = new AbortController().signal;
  for (const script of [mrtScenario, ...Object.values(scenarioScripts)]) {
    for (const step of script.steps) {
      const action = step.run?.({
        signal,
        answer: async () => {},
        speak: async url => {
          const file = await stat(new URL(`../public${url}`, import.meta.url));
          assert.ok(file.size > 500, url);
        },
      });
      t.mock.timers.runAll();
      await action;
    }
  }
});

test('scam waits for its named goodbye playback and fails at the deadline', () => {
  const close = scenarioScripts['recent-scam-transfer'].steps.at(-1);
  assert.ok(accepted(close, { output: [ended('scam-close:5')] }));
  assert.equal(accepted(close, { output: [playing('scam-close:5')] }), false);
  assert.equal(accepted(close, { output: [ended('provider-3', 'Goodbye.')] }), false);
  assert.equal(close.timeoutMs, 14_000);
  assert.match(close.timeoutFailure, /audible goodbye/);
});
