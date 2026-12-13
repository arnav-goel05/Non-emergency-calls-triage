import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createAtlasServer } from '../server/index.js';
import { createLivePlaybackTracker, createSpfPlaybackTracker } from '../public/spf-voice.js';

const attempt = 'a'.repeat(32);
const initialOffer = { sdp: 'v=0\r\nfictional offer', attempt };

function fixtures() {
  const calls = [];
  return {
    calls,
    async open({ onEvent, onDisconnect }) {
      const call = {
        commands: [],
        ended: 0,
        emit: onEvent,
        disconnect: onDisconnect,
      };
      calls.push(call);
      onEvent({ type: 'session.started', event_id: 'event_start' });
      return {
        id: `sess_fixture_${calls.length}`,
        sdp: 'v=0\r\nfixture answer',
        send(command) { call.commands.push(command); return true; },
        async close() {
          call.ended++;
          onEvent({ type: 'session.closed', event_id: 'event_closed' });
        },
      };
    },
  };
}

async function api(url, token, body) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = 'Bearer ' + token;
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body: JSON.stringify(body) });
  return { status: response.status, data: await response.json() };
}

async function stream(url, token) {
  const response = await fetch(url + '?token=' + token);
  assert.equal(response.status, 200);
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let pending = '';
  return {
    close: () => reader.cancel(),
    async until(predicate) {
      while (true) {
        const boundary = pending.indexOf('\n\n');
        if (boundary < 0) {
          const chunk = await reader.read();
          if (chunk.done) throw new Error('SSE closed before the expected event');
          pending += decoder.decode(chunk.value, { stream: true });
          continue;
        }
        const frame = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const name = /^event: (.+)$/m.exec(frame)?.[1];
        const data = /^data: (.+)$/m.exec(frame)?.[1];
        if (data && predicate(name, JSON.parse(data))) return JSON.parse(data);
      }
    },
  };
}

test('SPF provider events, playback lifecycle, role-scoped views, cancellation, review, and reset', { timeout: 10_000 }, async () => {
  const temp = await mkdtemp(join(tmpdir(), 'atlas-spf-test-'));
  const provider = fixtures();
  const observations = [];
  const app = createAtlasServer({
    dbPath: join(temp, 'atlas.db'),
    cartoBasemapKey: 'test-browser-basemap-key',
    spfProvider: provider,
    spfPolicy(call) {
      return {
        onEvent(event) {
          observations.push(event);
          if (event.type === 'fragment' && event.speaker === 'caller') {
            call.update({ intent: 'Fixture intent', details: [{ label: 'Fixture evidence', value: event.text }] });
          }
          if (event.type === 'call' && event.state === 'active') {
            assert.equal(call.speak({ id: 'guidance:1', text: 'A fictional next step.' }), true);
            assert.equal(call.speak({ id: 'guidance:1', text: 'Duplicate must never play.' }), false);
          }
        },
      };
    },
  });
  let operatorEvents;
  let callerEvents;
  try {
    const { url } = await app.listen(0);
    assert.match(await (await fetch(url)).text(), /id="operator-view">Operator<\/button>/);
    assert.match(await (await fetch(url + '/spf/caller')).text(), /SPF non-emergency/);
    assert.equal((await fetch(url + '/gemini')).status, 404);
    assert.equal((await fetch(url + '/index.html')).status, 404);
    assert.equal((await api(url + '/api/sessions', null, {})).status, 404);
    assert.equal((await api(url + '/api/health')).data.ok, true);
    const created = await api(url + '/api/spf/sessions', null, {});
    assert.equal(created.status, 201);
    const { id, callerToken, operatorToken } = created.data;
    const base = url + '/api/spf/sessions/' + id;
    const other = await api(url + '/api/spf/sessions', null, {});
    assert.equal((await api(base, other.data.operatorToken)).status, 401);
    assert.equal((await api(base + '/offer', operatorToken, initialOffer)).status, 403);
    assert.equal((await api(base + '/diagnostics', callerToken)).status, 403);
    assert.equal((await api(base + '/basemap', callerToken)).status, 403);
    assert.deepEqual(await api(base + '/basemap', operatorToken), {
      status: 200, data: { key: 'test-browser-basemap-key' },
    });
    assert.equal((await api(base + '/reset', callerToken, {})).status, 403);

    [operatorEvents, callerEvents] = await Promise.all([
      stream(base + '/events', operatorToken),
      stream(base + '/events', callerToken),
    ]);
    assert.equal((await operatorEvents.until((name) => name === 'snapshot')).state, 'ready');
    const callerInitial = await callerEvents.until((name) => name === 'snapshot');
    assert.equal(callerInitial.state, 'ready');
    assert.equal(Object.hasOwn(callerInitial, 'transcript'), false);

    assert.deepEqual(await api(base + '/offer', callerToken, initialOffer), {
      status: 201, data: { sdp: 'v=0\r\nfixture answer' },
    });
    assert.equal((await api(base + '/offer', callerToken, initialOffer)).status, 409);
    const [relay] = provider.calls;
    const media = (body) => api(base + '/media', callerToken, { attempt, ...body });
    const playback = (id, state) => media({ kind: 'playback', state, id });
    assert.equal((await playback('demo-disclosure', 'started')).status, 200);
    assert.equal((await playback('demo-disclosure', 'completed')).status, 200);
    assert.equal((await media({ kind: 'media', state: 'connected' })).status, 200);

    const privateTranscript = 'Fictional cobalt bag';
    const callerLine = {
      type: 'session.input_transcript.delta', event_id: 'caller_evt_1',
      delta: privateTranscript, start_ms: 2320, end_ms: 2460,
    };
    relay.emit(callerLine);
    relay.emit(callerLine);
    relay.emit({ type: 'session.output_transcript.delta', event_id: 'assistant_evt_1', delta: 'I hear you.', start_ms: 2310, end_ms: 2400 });
    relay.emit({ type: 'session.input_transcript.delta', event_id: 'caller_evt_0', delta: 'My ', start_ms: 2300, end_ms: 2320 });
    const operator = await operatorEvents.until((name, data) => name === 'snapshot' && data.transcript?.length === 4);
    assert.deepEqual(operator.transcript.slice(1).map(({ eventId, speaker }) => [eventId, speaker]), [
      ['caller_evt_0', 'caller'], ['assistant_evt_1', 'assistant'], ['caller_evt_1', 'caller'],
    ]);
    assert.equal(operator.transcript.filter((row) => row.eventId === 'caller_evt_1').length, 1);
    const caller = await callerEvents.until((name, data) => name === 'snapshot' && data.speech?.id === 'guidance:1');
    assert.equal(caller.speech.text, 'A fictional next step.');
    for (const key of ['details', 'transcript', 'intent', 'urgency', 'operatorToken']) assert.equal(Object.hasOwn(caller, key), false);

    const delegation = (requestId, eventId) => ({ type: 'session.delegation.created', event_id: eventId, delegation: { id: requestId, target: 'client' } });
    relay.emit(delegation('job_a', 'job_evt_a'));
    relay.emit(delegation('job_a', 'job_evt_duplicate'));
    relay.emit({ type: 'session.delegation.cancelled', event_id: 'job_cancel', delegation_id: 'job_a' });
    relay.emit(delegation('job_b', 'job_evt_b'));
    const jobs = observations.filter((event) => event.type === 'delegation');
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].signal.aborted, true);
    assert.equal(jobs[0].respond('Outdated result'), false);
    assert.equal(jobs[1].respond('Verified result'), true);
    assert.equal(jobs[1].respond('Replayed result'), false);
    assert.equal(relay.commands.filter(({ content }) => content === 'Verified result').length, 1);

    assert.equal((await playback('guidance:1', 'completed')).status, 409);
    assert.equal((await playback('guidance:1', 'started')).status, 200);
    relay.emit({ type: 'session.output_transcript.delta', event_id: 'assistant_delayed', delta: ' Late words.', start_ms: 3330, end_ms: 3550 });
    assert.equal(observations.some((event) => event.id === 'guidance:1' && event.state === 'completed'), false);
    assert.equal((await playback('guidance:1', 'completed')).status, 200);
    assert.equal((await playback('provider-1', 'started')).status, 200);
    assert.equal((await media({ kind: 'media', state: 'speech_started' })).status, 200);
    assert.equal((await media({ kind: 'media', state: 'speech_ended' })).status, 200);
    assert.equal((await media({ kind: 'playback', state: 'interrupted', id: 'provider-1', reason: 'local_interruption' })).status, 200);

    assert.equal((await api(base + '/hangup', callerToken, { attempt })).status, 200);
    assert.equal(relay.ended, 1);
    relay.emit({ ...callerLine, event_id: 'too_late', delta: 'After teardown' });
    assert.equal((await playback('provider-2', 'started')).status, 409);
    const review = await api(base, operatorToken);
    assert.equal(review.data.state, 'review');
    assert.equal(review.data.transcript.some((row) => row.eventId === 'too_late'), false);
    const diagnostics = await api(base + '/diagnostics', operatorToken);
    assert.equal(diagnostics.status, 200);
    const names = new Set(diagnostics.data.events.map((event) => event.event));
    for (const name of ['voice.provider_attached', 'voice.provider_duplicate', 'voice.delegation_cancelled', 'audio.playback_started', 'audio.playback_completed', 'audio.playback_interrupted', 'voice.provider_closed']) assert.ok(names.has(name), name);
    assert.doesNotMatch(JSON.stringify(diagnostics.data), /fictional|After teardown|Verified result|duplicate must never play/i);

    assert.equal((await api(base + '/reset', operatorToken, {})).status, 200);
    await operatorEvents.until((name) => name === 'reset');
    await callerEvents.until((name) => name === 'reset');
    assert.equal((await api(base, operatorToken)).status, 404);
    assert.equal((await api(base, callerToken)).status, 404);
    for (const file of await readdir(temp)) {
      const persisted = await readFile(join(temp, file), 'utf8');
      assert.doesNotMatch(persisted, /Fictional cobalt bag|A fictional next step|Verified result/);
    }
  } finally {
    await operatorEvents?.close();
    await callerEvents?.close();
    await app.close();
    await rm(temp, { recursive: true, force: true });
  }
});

test('SPF reports provider setup failure and closes an offer that resolves after reset', { timeout: 8_000 }, async () => {
  let connection;
  let startOpen;
  const opened = new Promise((resolve) => { startOpen = resolve; });
  let attempts = 0;
  let closed = 0;
  const app = createAtlasServer({
    dbPath: ':memory:',
    spfProvider: {
      async open() {
        if (++attempts === 1) throw new Error('private upstream failure');
        startOpen();
        return await new Promise((resolve) => { connection = resolve; });
      },
    },
  });
  try {
    const { url } = await app.listen(0);
    const start = async () => (await api(url + '/api/spf/sessions', null, {})).data;
    let entry = await start();
    let base = url + '/api/spf/sessions/' + entry.id;
    assert.deepEqual(await api(base + '/offer', entry.callerToken, initialOffer), {
      status: 502, data: { error: 'Could not connect to GPT-Live.' },
    });
    assert.equal((await api(base, entry.operatorToken)).data.reason, 'provider_failed');
    const diagnostics = await api(base + '/diagnostics', entry.operatorToken);
    assert.doesNotMatch(JSON.stringify(diagnostics), /private upstream failure/);

    entry = await start();
    base = url + '/api/spf/sessions/' + entry.id;
    const offering = api(base + '/offer', entry.callerToken, initialOffer);
    await opened;
    assert.equal((await api(base + '/reset', entry.operatorToken, {})).status, 200);
    connection({ id: 'sess_late_fixture', sdp: 'v=0', close() { closed++; } });
    assert.equal((await offering).status, 409);
    assert.equal(closed, 1);
  } finally {
    await app.close();
  }
});

test('browser playback tracker requires measured sound and leaves a gap before completion', () => {
  const events = [];
  const tracker = createSpfPlaybackTracker((event) => events.push(event));
  tracker.sample(false, 100);
  assert.deepEqual(events, []);
  tracker.sample(true, 200);
  tracker.sample(false, 1000);
  assert.deepEqual(events, [{ state: 'started', id: 'provider-1' }]);
  tracker.sample(true, 1130);
  tracker.sample(false, 2030);
  assert.equal(tracker.playing(), true);
  tracker.sample(false, 2200);
  assert.equal(tracker.playing(), true);
  tracker.sample(false, 3030);
  assert.deepEqual(events[1], { state: 'completed', id: 'provider-1', durationMs: 970 });
  tracker.sample(true, 3200);
  assert.equal(tracker.interrupt('local_interruption'), 'provider-2');
  assert.equal(tracker.interrupt('local_interruption'), false);
  assert.deepEqual(events.at(-1), { state: 'interrupted', id: 'provider-2', reason: 'local_interruption' });
});

test('Live speech routes the disclosure and policy decision to GPT-Live without local speech', async t => {
  const provider = fixtures();
  const app = createAtlasServer({
    dbPath: ':memory:',
    spfProvider: provider,
    spfLiveSpeech: true,
    spfPolicy(call) {
      return { onEvent(event) {
        if (event.type === 'call' && event.state === 'active') {
          call.speak({ id: 'policy-question', text: 'Which train line were you on?' });
          call.update({ nextSteps: [{ title: 'Check the line', speechId: 'policy-question' }] });
        }
      } };
    },
  });
  t.after(() => app.close());
  const { url } = await app.listen(0);
  const created = await api(url + '/api/spf/sessions', undefined, {});
  const { id, callerToken, operatorToken } = created.data;
  const base = url + '/api/spf/sessions/' + id;
  const media = body => api(base + '/media', callerToken, { attempt, ...body });
  const play = (id, state, captionIds) => media({ kind: 'playback', id, state, captionIds });
  const speak = id => media({ kind: 'live-speech', id });
  const transcript = async () => (await api(base, operatorToken)).data.transcript.map(fragment => fragment.text);
  assert.equal((await api(base + '/offer', callerToken, initialOffer)).data.liveSpeech, true);
  assert.equal((await speak('policy-question')).status, 409);
  assert.equal((await speak('demo-disclosure')).status, 200);
  assert.equal((await speak('demo-disclosure')).status, 200);
  const [relay] = provider.calls;
  assert.deepEqual(relay.commands.map(event => event.type), ['session.instructions.append']);
  assert.match(relay.commands[0].content, /Hello, I’m Atlas, an AI assistant for non-emergency police enquiries/);
  await play('demo-disclosure', 'started');
  await play('demo-disclosure', 'completed');
  await media({ kind: 'media', state: 'connected' });
  await play('provider-1', 'started');
  relay.emit({ type: 'session.output_transcript.delta', event_id: 'previous-reply', delta: 'Hello.' });
  await play('provider-1', 'completed');
  assert.equal((await api(base + '/speech-audio', callerToken, { attempt, id: 'policy-question' })).status, 404);
  relay.emit({ type: 'session.output_transcript.delta', event_id: 'unheard', delta: 'Sure, checking.' });
  assert.ok(!(await transcript()).includes('Sure, checking.'));
  assert.equal((await speak('policy-question')).status, 200);
  assert.equal(relay.commands.at(-1).type, 'session.commentary.append');
  assert.match(relay.commands.at(-1).content, /Which train line were you on/);
  relay.emit({ type: 'session.output_transcript.delta', event_id: 'heard', delta: 'Which train line?' });
  await play('provider-2', 'started');
  assert.ok(!(await transcript()).includes('Sure, checking.'));
  assert.ok((await transcript()).includes('Which train line?'));
  await play('policy-question', 'started', ['heard', 'previous-reply', 'missing', 'heard']);
  const capture = async () => (await api(base, operatorToken)).data.nextSteps[0].spokenEvidence;
  assert.deepEqual(await capture(), [{ eventId: 'heard' }]);
  await play('policy-question', 'completed', ['heard', 'late']);
  relay.emit({ type: 'session.output_transcript.delta', event_id: 'late', delta: ' Were you on?' });
  assert.deepEqual(await capture(), [{ eventId: 'heard' }, { eventId: 'late' }]);
  await play('provider-2', 'completed');
  assert.equal((await speak('policy-question')).status, 409);
});

test('critical speech accepts an acknowledgment before a complete readout, and rejects a changed amount', async () => {
  const { verifiesLiveSpeech } = await import('../public/spf-live-lines.js');
  const draft = 'Please check this report draft. You reported four hundred and eighty Singapore dollars. Is that correct?';
  assert.equal(verifiesLiveSpeech('scam-report-review-1', draft, "Got it. I'll take that down. " + draft), true);
  assert.equal(verifiesLiveSpeech('scam-report-review-1', draft, draft.replace('eighty', 'eighty-five')), false);
  assert.equal(verifiesLiveSpeech('scam-report-review-1', draft, 'Mm-hmm. ' + draft.replace('four hundred and eighty', '480')), true);
  const correctedDraft = draft.replace('eighty', 'eighty-five');
  assert.equal(verifiesLiveSpeech('scam-report-review-2', correctedDraft, "Thanks. I'll update that. " + correctedDraft), true);
  assert.equal(verifiesLiveSpeech('scam-report-review-1', draft, draft.replace('four hundred and eighty', '48.0')), false);
  assert.equal(verifiesLiveSpeech('handoff-emergency-fallback', 'Call nine nine nine or text seven zero nine nine nine.', 'Call 999 or text 70999.'), true);
});

test('listening cues cannot establish substantive speech, a transfer question or a critical readout', async () => {
  const { matchesLivePrompt, verifiesLiveSpeech, ATLAS_DISCLOSURE } = await import('../public/spf-live-lines.js');
  for (const cue of ['Mm-hmm.', 'I hear you.', 'I’m here with you.', 'I’m sorry to hear that.']) {
    for (const id of ['caller-answer:1', 'scam-check-transfer', 'scam-bank-first', 'recovery-silence-check']) {
      assert.equal(matchesLivePrompt({ id }, cue), false);
    }
    assert.equal(matchesLivePrompt({ id: 'scam-check-transfer' }, cue + ' Transfer…'), false);
    assert.equal(matchesLivePrompt({ id: 'scam-check-transfer' }, cue + ' Did you send any money?'), true);
    assert.equal(verifiesLiveSpeech('demo-disclosure', ATLAS_DISCLOSURE, cue + ' ' + ATLAS_DISCLOSURE), false);
  }
});

test('scam prompts require the requested question or advice even when a cue names the topic', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  assert.equal(matchesLivePrompt({ id: 'scam-unrecognised' }, 'That must be really stressful.'), false);
  for (const [id, cue, delivery] of [
    ['scam-check-transfer:fallback', 'I hear you about the transfer.', 'Did you send any money?'],
    ['scam-check-transfer', 'I understand you transferred money.', 'Was any money transferred?'],
    ['scam-check-account', 'That must be really stressful.', 'Was any bank account or card access compromised?'],
    ['scam-check-account', 'I hear you about your account.', 'Did anyone get access to your bank account?'],
    ['scam-bank-first', 'I understand how hard it is to call the bank.', 'Please contact your bank immediately.'],
    ['scam-evidence-answer:2', 'I hear you want to keep the chat.', 'You should save the messages and screenshots.'],
    ['scam-offer-report-draft', 'I understand your concerns about the report.', 'Would you like help preparing a police report draft?'],
    ['scamshield-check', 'I understand how hard it is to call ScamShield.', 'You can call the ScamShield Helpline on 1799 for advice.'],
    ['scam-report-ready-1', 'I hear you want to file the report.', 'You still need to file the report through the Singapore Police Force website.'],
    ['scam-report-amount', 'That must be really stressful.', 'How much did you transfer?'],
    ['scam-report-timing', 'I hear you about the transfer.', 'About when did you transfer the money?'],
  ]) {
    assert.equal(matchesLivePrompt({ id }, cue), false, cue);
    assert.equal(matchesLivePrompt({ id }, delivery), true, delivery);
    assert.equal(matchesLivePrompt({ id }, cue + ' ' + delivery), true, id);
  }
});

test('recaps keep their introductory words across commas until a separate delivery', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  for (const [id, recap, delivery] of [
    ['scam-bank-first', 'I understand you need to call your bank.', 'Call your bank immediately, on their official fraud hotline, and ask them to secure your account and stop any further loss.'],
    ['scam-bank-first', 'I understand you can call your bank only tomorrow', "Mm-hmm. Mm-hmm. Please call your bank's official fraud hotline right away, and tell them to secure your account and stop any more loss."],
    ['scam-evidence-answer:2', 'I understand you need to keep the messages.', 'Yes, keep the WhatsApp messages and any screenshots.'],
    ['caller-answer:1', 'You want to know, can I file the report?', 'I understand, I can help with a draft.'],
    ['scam-check-transfer', 'You’re asking, did you transfer any money?', 'I hear you. Did you transfer any money?'],
    ['scam-offer-report-draft', 'I hear you asking, would you like a draft?', 'I hear you. Would you like help preparing a police report draft?'],
    ['scamshield-check', 'I hear you can call ScamShield tomorrow.', 'Please call ScamShield.'],
    ['scam-report-ready-1', 'I understand you should submit the report.', 'You must submit the report.'],
  ]) {
    // Streaming playback can start on any caption prefix.
    for (let end = 1; end <= recap.length; end++) {
      const prefix = recap.slice(0, end);
      assert.equal(matchesLivePrompt({ id }, prefix), false, prefix);
    }
    assert.equal(matchesLivePrompt({ id }, delivery), true, delivery);
    assert.equal(matchesLivePrompt({ id }, recap + '… ' + delivery), true, id);
  }
});

test('caller answers distinguish a recap from the following advice in one caption', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  const prompt = { id: 'caller-answer:1:fallback' };
  for (const recap of [
    'Mm-hmm. I hear you asking if I can file the report',
    'I understand you need help with a draft',
    'You need help with a draft',
    'You’re asking whether I can submit the report',
    'I understand you need the date and location',
  ]) {
    assert.equal(matchesLivePrompt(prompt, recap), false, recap);
    assert.equal(matchesLivePrompt(prompt, recap + ', but I can only prepare a draft.'), true);
    assert.equal(matchesLivePrompt(prompt, recap + '. You must submit the report yourself.'), true);
  }
  assert.equal(matchesLivePrompt(prompt, 'I understand, I can help with a draft.'), true);
  assert.equal(matchesLivePrompt(prompt, 'You’ll need to submit the report yourself.'), true);
  assert.equal(matchesLivePrompt(prompt, 'Atlas is a simulation. It can help prepare a draft.'), true);
});

test('a quiet gap after a cue or incomplete question leaves the live step pending until its own delivery', () => {
  for (const [id, partial, delivery] of [
    ['recovery-repeat-request', 'Could you go over that again later?', 'Could you go over that again'],
    ['recovery-repeat-request', 'Could you say it once more tomorrow?', 'I could not make that out. Could you say it once more'],
    ['recovery-repeat-request', 'Please repeat that later.', 'I didn’t quite hear that. Could you say it a bit more clearly, once more'],
    ['scam-report-correction-2', 'That must be really stressful.', 'What should I correct in the report draft?'],
    ['scam-report-correction-3:fallback', 'I hear you about correcting the report.', 'Could you tell me what needs to be changed?'],
    ['scam-check-transfer', 'Mm-hmm. Did you send', 'Mm-hmm. Did you transfer any money?'],
    ['scam-check-transfer:fallback', 'Have you already transferred any', 'Was any money sent?'],
    ['scam-check-account', 'Was your bank account access', 'Was any bank account or card access compromised?'],
    ['scam-report-amount', 'How much did you', 'How much did you transfer?'],
    ['scam-report-timing', 'About when did you', 'About when did you transfer the money?'],
    ['caller-answer:1', 'That must be really stressful.', 'I couldn’t verify that answer. Would you like to speak to the demo operator?'],
    ['caller-answer:2', 'I hear you want to file the report.', 'I can help prepare a draft, but you need to file the report yourself.'],
    ['caller-answer:1', 'I hear you asking if I can file the report.', 'I can’t file a report for you.'],
    ['caller-answer:1', 'I understand you need help with a draft.', 'You need to file the report yourself.'],
    ['caller-answer:3', 'I understand you need more time.', 'The form asks for the date and time and an item description.'],
    ['scam-bank-first', 'The first thing you should do is not call your bank.', 'Your next priority is to contact the bank immediately.'],
    ['scam-bank-first', 'I understand how hard it is to call your bank immediately.', 'The first thing you should do is call your bank immediately on its official fraud hotline. Ask them to secure your account and stop any further loss.'],
    ['scam-bank-first', 'I hear you about calling your bank.', 'The first thing to do is call your bank immediately using its official fraud hotline. Ask them to secure your account and stop any further loss.'],
    ['scam-bank-first:attempt-2', 'I understand how hard it is to call the bank.', 'Call your bank immediately, on their official fraud hotline, and ask them to secure your account and stop any further loss.'],
    ['scam-evidence-answer:2', 'I understand about the messages.', 'Keep the messages and any screenshots. If the transaction is still showing in your banking app, keep that record too, so you have it when you speak to your bank.'],
  ]) {
    const prompt = { id, requested: true, captionIds: [] };
    const turns = [];
    const states = [];
    const current = { livePrompt: prompt, nativeText: '', context: { currentTime: 0 }, speechIds: new Set(),
      replay: { providerTurn: (first, last) => turns.push([first, last]) } };
    const tracker = createLivePlaybackTracker(current, (_, event) => {
      if (event.id === id) states.push(event.state);
    }, () => {});
    function segment(time, event_id, delta) {
      current.context.currentTime = time / 1000;
      tracker.sample(true, time);
      tracker.caption({ event_id, delta });
      tracker.sample(false, time + 2000);
    }
    segment(0, 'partial', partial);
    assert.deepEqual(states, [], partial);
    assert.equal(current.livePrompt, prompt);
    assert.deepEqual(turns, []);
    segment(2200, 'delivery', delivery);
    assert.deepEqual(states, ['started', 'completed'], delivery);
    assert.equal(current.livePrompt, undefined);
    assert.deepEqual(turns, [['delivery', 'delivery']]);
  }
});

test('fragmented Tamil transfer questions associate measured audio with the complete caption range', () => {
  for (const [id, opening] of [
    ['scam-check-transfer', [' Mm-h', 'mm.', ' நீங்கள்', ' ஏதும்', ' பணம்']],
    ['scam-check-transfer:fallback', [' நீங்கள்', ' ஏதும்', ' பணத்தை']],
  ]) {
    const turns = [];
    const states = [];
    const current = { livePrompt: { id, requested: true, captionIds: [] }, nativeText: '', speechIds: new Set(),
      context: { currentTime: 0 }, replay: { providerTurn: (first, last) => turns.push([first, last]) } };
    const tracker = createLivePlaybackTracker(current, (_, event) => {
      if (event.id === id) states.push(event.state);
    }, () => {});
    tracker.sample(true, 0);
    const deltas = [...opening, ' அனுப்ப', 'ிவிட்ட', 'ீர்கள', 'ா', '?'];
    for (const [i, delta] of deltas.entries()) {
      tracker.caption({ event_id: 'c' + i, delta });
      if (i < deltas.length - 2) assert.deepEqual(states, []);
    }
    tracker.sample(false, 2200);
    assert.deepEqual(states, ['started', 'completed']);
    assert.deepEqual(turns, [['c0', 'c' + (deltas.length - 1)]]);
  }
});

test('the entire bank readout and Tamil transition must be verified before playout', async () => {
  const { needsVerifiedLiveSpeech, verifiesLiveSpeech } = await import('../public/spf-live-lines.js');
  const id = 'scam-bank-first:attempt-2';
  const line = 'வங்கி வழிமுறைகளை ஆங்கிலத்தில் சொல்கிறேன். Call your bank immediately using its official fraud hotline. Ask them to secure your account and stop any further loss.';
  assert.equal(needsVerifiedLiveSpeech(id), true);
  assert.equal(verifiesLiveSpeech(id, line, line), true);
  assert.equal(verifiesLiveSpeech(id, line, 'ம். ' + line), false);
  for (const heard of [line.split(' Ask')[0], line.replace('ஆங்கிலத்தில்', ''), line.replace('official', ''), line + ' You will get the money back.']) {
    assert.equal(verifiesLiveSpeech(id, line, heard), false);
  }
  assert.equal(verifiesLiveSpeech('scam-evidence-answer:ta:4', 'ஆமாம், ரெண்டையும் வச்சுக்கோங்க.', 'ஆமாம்.'), false);
});

test('Tamil clarification requires the transfer question in Tamil', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  const prompt = { id: 'scam-check-transfer:clarify' };
  assert.equal(matchesLivePrompt(prompt, 'Did you send any money?'), false);
  assert.equal(matchesLivePrompt(prompt, 'உங்க கணக்கிலிருந்து பணம் அனுப்பினீங்களா?'), true);
  assert.equal(matchesLivePrompt(prompt, 'உங்க கணக்கிலிருந்து பணம் அனுப்பி'), false);
  assert.equal(matchesLivePrompt(prompt, 'உங்க கணக்கிலிருந்து ஸ்கிரீன்ஷாட் அனுப்பினீங்களா?'), false);
  assert.equal(matchesLivePrompt(prompt, 'நான் கேட்கிறேன். பணம் அனுப்பினீங்களா?'), true);
});

test('a spontaneous reply anchors caption IDs only to completed audible playback near their arrival', () => {
  for (const mode of ['completed', 'interrupted', 'stale', 'muted']) {
    const turns = [];
    const current = { nativeText: '', context: { currentTime: 1 }, providerMuted: mode === 'muted',
      replay: { providerTurn: (...args) => turns.push(args) } };
    const tracker = createLivePlaybackTracker(current, () => {}, () => {});
    tracker.caption({ event_id: 'first', delta: ' Goodbye' });
    current.providerMuted = false;
    const start = mode === 'stale' ? 3000 : 1040;
    current.context.currentTime = start / 1000;
    tracker.sample(true, start);
    tracker.caption({ event_id: 'last', delta: ', take care.' });
    current.context.currentTime = (start + 960) / 1000;
    tracker.sample(true, start + 960);
    if (mode === 'interrupted') tracker.interrupt('local_interruption');
    tracker.sample(false, start + 3000);
    assert.deepEqual(turns, mode === 'completed' ? [['first', 'last', start, start + 1000]] : [], mode);
  }
});

test('a leading caption needs onset corroboration and keeps the measured replay boundaries', () => {
  for (const mode of ['mic', 'uncorroborated', 'too early']) {
    const turns = [];
    const events = [];
    const current = { nativeText: '', context: { currentTime: mode === 'too early' ? 0.2 : 0.499 },
      replay: { providerTurn: (...args) => turns.push(args) } };
    const tracker = createLivePlaybackTracker(current, (_, event) => events.push(event), () => {});
    tracker.caption({ event_id: 'first', delta: ' Goodbye' });
    if (mode !== 'uncorroborated') {
      current.context.currentTime = 0.920;
      tracker.caption({ event_id: 'second', delta: ', take' });
    }
    current.context.currentTime = 1;
    tracker.sample(true, 1000);
    current.context.currentTime = mode === 'uncorroborated' ? 1.400 : 1.115;
    tracker.caption({ event_id: 'last', delta: ' care.' });
    current.context.currentTime = 1.960;
    tracker.sample(true, 1960);
    tracker.sample(false, 4000);
    assert.deepEqual(turns, mode === 'mic' ? [['first', 'last', 1000, 2000]] : [], mode);
    assert.equal(events.filter(event => event.spontaneousReply).length, mode === 'mic' ? 1 : 0);
  }
});

test('a truncated farewell keeps its actual short duration for replay and scenario evaluation', () => {
  const turns = [];
  const events = [];
  const current = { nativeText: '', context: { currentTime: 1 },
    replay: { providerTurn: (...args) => turns.push(args) } };
  const tracker = createLivePlaybackTracker(current, (_, event) => events.push(event), () => {});
  tracker.sample(true, 1000);
  tracker.caption({ event_id: 'bye', delta: 'Goodbye, take care.' });
  current.context.currentTime = 1.280;
  tracker.sample(true, 1280);
  tracker.sample(false, 3300);
  assert.deepEqual(turns, [['bye', 'bye', 1000, 1320]]);
  assert.equal(events.at(-1).spontaneousReply, true);
  assert.equal(events.at(-1).durationMs, 320);
});

test('early mismatch detection is limited to retryable Mandarin lines and ignores normalized prefixes', async () => {
  const { hasMandarinMismatch } = await import('../public/spf-live-lines.js');
  for (const id of ['lost-property:5:sbs-transit:zh', 'lost-property:5:sbs-transit:resume-1:zh',
    'lost-form-station:5:zh', 'lost-form-answer:6:zh']) {
    const expected = '您在武吉士站下车。';
    for (const prefix of ['', ' ，', ' 您 在,武吉士', '您在武吉士站下车!']) {
      assert.equal(hasMandarinMismatch(id, expected, prefix), false);
    }
    assert.equal(hasMandarinMismatch(id, expected, '您在武吉士站上'), true);
    assert.equal(hasMandarinMismatch(id, expected, expected + '谢谢'), true);
    assert.equal(hasMandarinMismatch(id + ':retry-1', expected, '嗯'), false);
  }
  for (const id of ['lost-property:5:clarify-theft:zh', 'lost-form-answer:6', 'demo-disclosure']) {
    assert.equal(hasMandarinMismatch(id, '请问', '谢谢'), false);
  }
});

test('verified multilingual speech rejects altered words, prefixes and incomplete passages', async () => {
  const { needsVerifiedLiveSpeech, verifiesLiveSpeech } = await import('../public/spf-live-lines.js');
  for (const [id, expected, changed] of [
    ['neighbour-safety:ms', 'Adakah sesiapa dalam bahaya sekarang?', 'Baik.'],
    ['neighbour-timing:ms', 'Bilakah bunyi bising itu berlaku?', 'Bunyi bising itu.'],
    ['lost-property:2:clarify-theft:fallback:zh', '您有理由怀疑物品被偷了吗？', '谢谢。'],
    ['lost-property:2:clarify-operator:zh', '您能确认乘坐的是哪条地铁线吗？', '好的。'],
    ['lost-property:5:sbs-transit:zh', '请联系新捷运。', '请联系SMRT。'],
    ['lost-property:5:sbs-transit:zh:resume-1', '请联系新捷运。', '请联系SMRT。'],
    ['lost-property:5:sbs-transit:resume-1:zh', '请联系新捷运。', '请联系SMRT。'],
    ['lost-form-station:4:zh', '您在哪一站下车？', '您在哪一站上车？'],
    ['lost-form-station:4:zh:retry-1', '您在哪一站下车？', '您在哪一站上车？'],
    ['lost-property:5:sbs-transit:zh:retry-1', '请联系新捷运。', '请联系SMRT。'],
    ['lost-property:5:sbs-transit:resume-1:zh:retry-1', '请联系新捷运。', '请联系SMRT。'],
    ['lost-form-answer:5:zh:retry-1', '您在武吉士站下车。', '您在武吉士站遗失。'],
    ['lost-form-answer:5:zh', '您在武吉士站下车。', '您在武吉士站遗失。'],
    ['neighbour-close:5', 'You’re welcome. Take care.', 'You’re welcome.'],
    ['lost-close:6', 'You’re welcome. Take care.', 'You’re welcome.'],
  ]) {
    assert.equal(needsVerifiedLiveSpeech(id), true);
    assert.equal(verifiesLiveSpeech(id, expected, expected), true);
    for (const heard of [changed, '嗯。' + expected, expected.slice(0, -3)]) {
      assert.equal(verifiesLiveSpeech(id, expected, heard), false);
    }
  }
});

test('a matched interrupted question records only its audible prefix without confirming delivery', () => {
  const turns = [];
  const current = { nativeText: '', context: { currentTime: 1 }, speechIds: new Set(),
    livePrompt: { id: 'neighbour-intake', requested: true, captionIds: [] },
    replay: { providerTurn: (...args) => turns.push(args) } };
  const tracker = createLivePlaybackTracker(current, () => {}, () => {});
  tracker.caption({ event_id: 'first', delta: ' Could you' });
  tracker.sample(true, 1000);
  current.context.currentTime = 1.56;
  tracker.sample(true, 1560);
  tracker.caption({ event_id: 'last', delta: " tell me what's happening" });
  tracker.interrupt('local_interruption');
  assert.deepEqual(turns, [['first', 'last', 1000, 1560, undefined, true]]);
});

test('a live repeat needs the request itself, including a hesitant rephrasing', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  const prompt = { id: 'recovery-repeat-request' };
  for (const prefix of ['Mm-hmm.', 'I didn’t catch that.', 'I couldn’t hear you.', 'I didn’t quite hear that.']) {
    assert.equal(matchesLivePrompt(prompt, prefix), false);
    assert.equal(matchesLivePrompt(prompt, prefix + ' Could you say it a bit more, once more?'), true);
    assert.equal(matchesLivePrompt(prompt, prefix + ' Could you say that again?'), true);
  }
});

test('repeat recovery requires a request directed at the caller in the established language', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  const prompt = { id: 'recovery-repeat-request' };
  for (const caption of [
    'I didn’t quite hear that. Could you say it a bit more clearly, once more?',
    'I didn’t catch that. Could you say that a little louder?',
    'Could you repeat that?', 'Please try again.', 'Could you say it once more?',
    'Would you mind repeating that?', 'Would you mind saying that again?', 'Would you mind trying again?',
    'Could you repeat what you said?', 'Please repeat.', 'Repeat that, please.', 'Sorry, please repeat that.',
    '不好意思，我没听清楚。您能再说一遍吗？', '请再说一次。',
    'Maaf, saya kurang jelas. Boleh awak ulang sekali lagi?', 'Tolong ulang semula.',
    'மன்னிக்கவும், சரியாகக் கேட்கவில்லை. மீண்டும் சொல்ல முடியுமா?', 'இன்னொரு முறை சொல்லுங்கள்.',
  ]) assert.equal(matchesLivePrompt(prompt, caption), true, caption);
  for (const caption of [
    'You don’t need to repeat that.', 'I’ll repeat that.', 'Could you please not repeat that?',
    'I can try again.', 'Repeating that won’t help.', 'You asked, could you repeat that?', 'Could you say that',
    'You asked, could you repeat what you said?', 'You said, would you mind repeating that?',
    '不用再说一遍。', 'Saya akan ulang sekali lagi.', 'நான் மீண்டும் சொல்கிறேன்.',
  ]) assert.equal(matchesLivePrompt(prompt, caption), false, caption);
});

test('repeat recovery distinguishes a request now from a deferred retry as captions stream', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  const prompt = { id: 'recovery-repeat-request' };
  for (const caption of ['Try again later.', 'Please try again tomorrow.', 'Could you try again, later?',
    'Could you try again, please, tomorrow?', 'Could you try again please later?',
    'Could you go over that again later?', 'Could you go over that once more tomorrow?',
    'Could you repeat that later?', 'Please repeat tomorrow.', 'Would you mind repeating that, please, later?',
    'Could you say that again later?', 'Would you mind saying that again tomorrow?',
    'Could you say it a bit more clearly, once more tomorrow?', 'Please say it louder, later.',
    'I can go over that again.', 'Could you go over that']) {
    for (let end = 1; end <= caption.length; end++) {
      const prefix = caption.slice(0, end);
      assert.equal(matchesLivePrompt(prompt, prefix), false, prefix);
    }
    assert.equal(matchesLivePrompt(prompt, caption, { final: true }), false, caption);
  }
  for (const caption of ['Please try again', 'Could you try again, please', 'Could you try again please',
    'Could you try again now', 'Could you try again, now',
    'I missed that. Could you go over that again', 'Please go over it one more time, please',
    'Could you repeat that', 'Please repeat your last sentence', 'Would you mind repeating what you just said',
    'Could you say it a bit more clearly, once more', 'Could you say it once more, please']) {
    assert.equal(matchesLivePrompt(prompt, caption), false, caption);
    assert.equal(matchesLivePrompt(prompt, caption + '?'), true, caption);
    assert.equal(matchesLivePrompt(prompt, caption, { final: true }), true, caption);
  }
});

test('a description of repeat requests never releases recovery audio while streaming', async () => {
  const { matchesLivePrompt } = await import('../public/spf-live-lines.js');
  const caption = 'Repeat requests are unnecessary.';
  for (let end = 1; end <= caption.length; end++) {
    const prefix = caption.slice(0, end);
    assert.equal(matchesLivePrompt({ id: 'recovery-repeat-request' }, prefix), false, prefix);
  }
});
