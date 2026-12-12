import assert from 'node:assert/strict';
import { stat } from 'node:fs/promises';
import test from 'node:test';
import { createSpfScenarioRunner } from '../public/spf-scenario-runner.js';
import { scenarioScripts } from '../public/spf-scenario-scripts.js';

const audio = (id, state, text) => ({ id, state, text, channel: 'local' });
const ended = (id, text) => audio(id, 'ended', text);
const playing = (id, text) => audio(id, 'playing', text);
const waiting = priority => ({ transferId: 'transfer-1', priority, status: 'waiting', evidenceIds: ['danger-fragment'] });
const accepted = (step, { output = [], snapshot, events = [] } = {}) => Boolean(step.until({ output, snapshot, events }));

test('scam checkpoints require the complete bank prompt, both exact readbacks and the finished filing instruction', () => {
  const [, bank, offer, initial, corrected, filing] = scenarioScripts['recent-scam-transfer'].steps;
  const bankId = 'scam-bank-first';
  const bankState = { nextSteps: [{ speechId: bankId, playbackStatus: 'played' }] };
  assert.equal(accepted(bank, { snapshot: bankState, output: [ended('provider-ack', 'Okay.'), playing(bankId)] }), false);
  assert.equal(accepted(bank, { snapshot: bankState, output: [ended(bankId)] }), true);
  assert.equal(accepted(offer, { output: [ended(bankId), playing('scam-offer-report-draft')] }), false);
  assert.equal(accepted(offer, { output: [ended(bankId), ended('scam-offer-report-draft')] }), true);
  const oldText = 'You reported a money transfer of four hundred and eighty Singapore dollars.';
  const newText = 'You reported a money transfer of four hundred and eighty-five Singapore dollars.';
  const oldReview = 'scam-report-review-1';
  const newReview = 'scam-report-review-2';
  const review = (text, draftRevision) => ({ nextSteps: [{ title: 'Draft awaiting confirmation', text, draftRevision }] });
  assert.equal(accepted(initial, { snapshot: review(oldText, 1), output: [playing(oldReview, oldText)] }), false);
  assert.equal(accepted(initial, { snapshot: review(oldText, 1), output: [ended(oldReview, oldText)] }), true);
  assert.equal(accepted(initial, { snapshot: review(newText, 2), output: [ended(newReview, newText)] }), false);
  assert.equal(accepted(corrected, { snapshot: review(newText, 2), output: [ended(oldReview, oldText)] }), false);
  assert.equal(accepted(corrected, { snapshot: review(oldText, 1), output: [ended(newReview, newText)] }), false);
  assert.equal(accepted(corrected, { snapshot: review(newText, 2), output: [ended(newReview, newText)] }), true);
  assert.equal(accepted(corrected, { snapshot: review(newText, 2), output: [ended(newReview + ':fallback:resume-1', newText)] }), true);
  const filingId = 'scam-report-ready-2';
  const ready = { outcome: { status: 'draft-ready' }, nextSteps: [{ speechId: filingId, playbackStatus: 'played' }] };
  assert.equal(accepted(filing, { snapshot: ready, output: [playing(filingId)] }), false);
  assert.equal(accepted(filing, { snapshot: ready, output: [ended(filingId)] }), true);
});

test('silent call has no caller audio and waits for the real outcome after the completed silence check', () => {
  const { steps, finish } = scenarioScripts['silent-call'];
  const [check, outcome] = steps;
  assert.equal(finish, 'retain');
  assert.equal(steps.some(step => step.run), false);
  assert.equal(accepted(check, { output: [ended('demo-disclosure'), playing('recovery-silence-check')] }), false);
  assert.equal(accepted(check, { output: [ended('recovery-silence-check')] }), true);
  assert.equal(accepted(outcome, { snapshot: { state: 'active', reason: 'no_response' } }), false);
  assert.equal(accepted(outcome, { snapshot: { state: 'review', reason: 'no_response' } }), true);
});

test('no-answer plan leaves the urgent request unanswered and waits for full emergency audio', () => {
  const { steps, finish } = scenarioScripts['urgent-no-answer'];
  const [, routine, urgent, fallback, close] = steps;
  assert.equal(finish, 'retain');
  assert.equal(accepted(routine, { output: [ended('provider-ack'), playing('neighbour-intake')] }), false);
  assert.equal(accepted(routine, { output: [ended('neighbour-intake')] }), true);
  assert.equal(accepted(urgent, { snapshot: { handoff: waiting('ordinary') } }), false);
  assert.equal(accepted(urgent, { snapshot: { handoff: { ...waiting('urgent'), evidenceIds: [] } } }), false);
  assert.equal(accepted(urgent, { snapshot: { handoff: waiting('urgent') } }), true);
  assert.equal(steps.slice(2).some(step => step.run), false);
  const snapshot = { handoff: { status: 'missed', fallback: { playbackStatus: 'played' } } };
  const fallbackId = 'handoff-emergency-fallback';
  assert.equal(accepted(fallback, { snapshot, output: [playing(fallbackId)] }), false);
  assert.equal(accepted(fallback, { snapshot, output: [ended(fallbackId)] }), true);
  assert.equal(accepted(close, { snapshot: { state: 'review', reason: 'handoff_missed' } }), true);
});

test('unclear speech requires the spoken repeat and the ordinary handoff from that assessment', async () => {
  const { steps: [first, repeat, assistance], finish } = scenarioScripts['unclear-call'];
  const utterances = [];
  const speak = async url => utterances.push(url);
  await first.run({ speak });
  assert.equal(accepted(repeat, { output: [ended('neighbour-intake'), playing('recovery-repeat-request')] }), false);
  assert.equal(accepted(repeat, { output: [ended('recovery-repeat-request')] }), true);
  await repeat.run({ speak });
  assert.deepEqual(utterances.map(url => url.split('/').at(-1)), ['hesitation-one.mp3', 'hesitation-two.mp3']);
  assert.equal(finish, 'retain');
  const output = [ended('handoff-notice')];
  assert.equal(accepted(assistance, { snapshot: { handoff: waiting('ordinary') }, output }), false);
  assert.equal(accepted(assistance, {
    snapshot: { handoff: waiting('ordinary'), conversationStatus: 'unclear-after-repeat' },
    output,
  }), true);
});

test('MRT correction requires an in-progress relevant reply and waits for the current SBS Transit delivery', async () => {
  const { steps: [, interrupt, guidance], preload } = scenarioScripts['mrt-line-interruption'];
  assert.equal(interrupt.live, true);
  await interrupt.run({ speak: async url => assert.deepEqual(preload, [url]) });
  const initial = 'lost-property:3:smrt';
  const corrected = 'lost-property:4:sbs-transit';
  const nextStep = speechId => ({
    outcome: { status: 'guidance-given' },
    nextSteps: [{ speechId, playbackStatus: 'played' }],
  });
  assert.equal(accepted(interrupt, { output: [ended(initial), playing('provider-ack', 'Okay.')] }), false);
  assert.equal(accepted(interrupt, { output: [playing(initial)] }), true);
  assert.equal(accepted(guidance, { snapshot: nextStep(initial), output: [ended(initial)] }), false);
  assert.equal(accepted(guidance, { snapshot: nextStep(corrected), output: [playing(corrected)] }), false);
  assert.equal(accepted(guidance, { snapshot: nextStep(corrected), output: [ended(corrected)] }), true);
});

test('the operator can answer while the notice plays and waits for confirmed audio before speaking', async () => {
  const [, , answer, connection, operator, caller] = scenarioScripts['neighbour-turns-urgent'].steps;
  const snapshot = { handoff: waiting('urgent') };
  assert.equal(accepted(answer, { snapshot, output: [] }), true);
  assert.equal(accepted(answer, { snapshot, output: [playing('handoff-notice')] }), true);
  assert.equal(accepted(answer, { snapshot, output: [ended('handoff-notice')] }), true);
  const exchange = [];
  await answer.run({ answer: async () => exchange.push('answer') });
  assert.equal(accepted(connection, { snapshot: { handoff: { ...snapshot.handoff, status: 'connecting' } } }), false);
  assert.equal(accepted(connection, { snapshot: { handoff: { ...snapshot.handoff, status: 'failed' } } }), false);
  const connected = { handoff: { ...snapshot.handoff, status: 'connected' } };
  assert.equal(accepted(connection, { snapshot: connected }), true);
  assert.equal(accepted(operator, { snapshot: connected }), false);
  const readiness = transferId => ({ type: 'spf-scenario-handoff-ready', data: { transferId } });
  assert.equal(accepted(operator, { snapshot: connected, events: [readiness('old-transfer')] }), false);
  assert.equal(accepted(operator, { snapshot: connected, events: [readiness(connected.handoff.transferId)] }), true);
  const speak = async (_url, { speaker, text }) => exchange.push({ speaker, text });
  await operator.run({ speak });
  assert.equal(accepted(caller, { snapshot: connected }), true);
  await caller.run({ speak });
  assert.deepEqual(exchange, [
    'answer',
    { speaker: 'operator', text: 'This is the demo operator. Can you hear me?' },
    { speaker: 'caller', text: 'Yes, I can hear you. I’m still inside my flat.' },
  ]);
});

test('the operator reads back the resolved incident point, with a generic check for an approximate area', async () => {
  const [, , , , operator, caller] = scenarioScripts['neighbour-turns-urgent'].steps;
  const handoff = { ...waiting('urgent'), status: 'connected' };
  const clips = [];
  const speak = async (url, { text }) => {
    assert.ok((await stat(new URL('../public' + url, import.meta.url))).size > 0);
    clips.push({ url, text });
  };
  const state = precision => ({ handoff, details: [{
    location: { id: 'incidentLocation', precision, label: precision === 'point' ? 'Blk 183 Toa Payoh Central' : 'Toa Payoh' },
  }] });
  await operator.run({ speak, snapshot: state('area') });
  await operator.run({ speak, snapshot: state('point') });
  await caller.run({ speak, snapshot: state('point') });
  assert.match(clips[0].url, /operator-check\.mp3$/);
  assert.match(clips[1].text, /Toa Payoh Central on the map/);
  assert.match(clips[2].text, /right block/);
});

test('pausing receiver readiness preserves the remaining wait and lets the same transfer recover', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  function tick(ms) {
    now += ms;
    t.mock.timers.tick(ms);
  }
  const flush = () => new Promise(resolve => setImmediate(resolve));
  const [, , , connection, operator] = scenarioScripts['neighbour-turns-urgent'].steps;
  const statuses = [];
  const clips = [];
  const runner = createSpfScenarioRunner({
    script: { steps: [connection, operator] },
    voice: { start: async () => true, hangup() {} },
    request: async () => {},
    onStatus: status => statuses.push(status),
    async speakAfterHandoff(url, { beforePlay }) {
      (await beforePlay()).prepare();
      clips.push(url);
    },
  });
  t.after(() => runner.cancel());
  const handoff = { ...waiting('urgent'), status: 'connected' };
  runner.observeSnapshot({ handoff });
  await runner.start();
  await flush();
  tick(3200);
  runner.pause();
  tick(9000);
  assert.equal(statuses.at(-1).status, 'paused');
  assert.deepEqual(clips, []);

  runner.resume();
  await flush();
  tick(1799);
  assert.equal(statuses.at(-1).status, 'playing');
  tick(1);
  assert.equal(statuses.at(-1).status, 'waiting');
  assert.equal(statuses.at(-1).checkpoint, operator.expect);

  runner.observeEvent('spf-scenario-handoff-ready', { transferId: handoff.transferId });
  await flush();
  assert.deepEqual(clips, []);
  runner.resume();
  await flush();
  assert.equal(statuses.at(-1).status, 'completed');
  assert.equal(clips[0].split('/').at(-1), 'operator-check.mp3');
});

test('every scripted voice action has a packaged recording', async () => {
  for (const script of Object.values(scenarioScripts)) {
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
