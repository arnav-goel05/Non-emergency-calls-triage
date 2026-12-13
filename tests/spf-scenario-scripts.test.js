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

test('neighbour interrupts the live intake, asks for the block while waiting, and answers with the exact point', async () => {
  const [, interrupt, address, answer, operator, caller] = scenarioScripts['neighbour-turns-urgent'].steps;
  const location = precision => ({
    id: precision === 'area' ? 'callerLocation' : 'incidentLocation', precision, label: precision === 'area' ? 'Toa Payoh' : 'Blk 183 Toa Payoh Central',
  });
  const area = { details: [{ location: location('area') }] };
  const live = [playing('neighbour-intake', 'What’s happening right now?')];
  assert.equal(accepted(interrupt, { output: live }), false);
  assert.equal(accepted(interrupt, { snapshot: area, output: live }), true);
  assert.equal(accepted(interrupt, { snapshot: area, output: [ended('neighbour-intake', live[0].text)] }), false);
  const handoff = waiting('urgent');
  const notice = 'Saya sedang menghubungi operator. Blok berapa?';
  assert.equal(accepted(address, { snapshot: { handoff }, output: [playing('handoff-notice', notice)] }), false);
  for (const incomplete of ['Saya sedang menghubungi operator.', 'Blok berapa?', 'Which block are you at?']) {
    assert.equal(accepted(address, { snapshot: { handoff }, output: [ended('handoff-notice', incomplete)] }), false);
  }
  assert.equal(accepted(address, { snapshot: { handoff }, output: [ended('handoff-notice', notice)] }), true);
  assert.equal(accepted(answer, { snapshot: { ...area, handoff } }), false);
  assert.equal(accepted(answer, { snapshot: { details: [{ location: location('point') }], handoff } }), true);
  const snapshot = { handoff: { ...handoff, status: 'connected' } };
  const ready = transferId => ({ type: 'spf-scenario-handoff-ready', data: { transferId } });
  assert.equal(accepted(operator, { snapshot, events: [ready('old-transfer')] }), false);
  assert.equal(accepted(operator, { snapshot, events: [ready(handoff.transferId)] }), true);
  const lines = [];
  const speak = async (_url, { text }) => lines.push(text);
  await operator.run({ speak });
  await caller.run({ speak });
  assert.equal(lines[0], 'Saya ambil alih sekarang. Blok 183, Toa Payoh Central, betul?');
  assert.equal(lines[1], 'Ya, betul. Saya masih di dalam.');
});

test('every scripted voice action has a packaged recording', async () => {
  for (const script of [mrtScenario, ...Object.values(scenarioScripts)]) {
    for (const step of script.steps) {
      await step.run?.({
        answer: async () => {},
        speak: async url => {
          const file = await stat(new URL(`../public${url}`, import.meta.url));
          assert.ok(file.size > 500, url);
        },
      });
    }
  }
});

test('scam close accepts a completed spontaneous reply only after the final caller turn', () => {
  const close = scenarioScripts['recent-scam-transfer'].steps.at(-1);
  assert.ok(accepted(close, { output: [ended('scam-close:5')] }));
  const reply = { ...ended('provider-3', ' Goodbye, take care.'), spontaneousReply: true, startedThisTurn: true, durationMs: 1200 };
  const context = { snapshot: { transcript: [{ speaker: 'caller', eventId: 'last' }] },
    closingCallerCaptionIds: new Set(['first']) };
  for (const change of [{ state: 'playing' }, { spontaneousReply: false }, { startedThisTurn: false }]) {
    assert.equal(close.until({ ...context, output: [{ ...reply, ...change }] }), false);
  }
  assert.equal(close.until({ ...context, output: [reply] }), true);
  for (const text of ['Okay.', 'Good…', 'Goodbye, take', 'Take care of what?', 'You’re welcome.', undefined]) {
    assert.equal(close.until({ ...context, output: [{ ...reply, text }] }), false, text);
  }
  for (const text of ['Goodbye.', 'You’re welcome. Take care.', 'Take care, bye!']) {
    assert.equal(close.until({ ...context, output: [{ ...reply, text }] }), true, text);
  }
  for (const durationMs of [undefined, Infinity, 320, 600]) {
    assert.equal(close.until({ ...context, output: [{ ...reply, durationMs }] }), false);
  }
  assert.equal(close.until({ ...context, output: [{ ...reply, text: 'Goodbye.', durationMs: 600 }] }), true);
  context.closingCallerCaptionIds.add('last');
  assert.equal(close.until({ ...context, output: [reply] }), false);
});
