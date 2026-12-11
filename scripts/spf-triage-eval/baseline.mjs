import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const intentLabels = {
  'MRT lost property': 'mrt_loss', 'Suspected scam': 'scam', 'Neighbour complaint': 'neighbour',
};
const detailLabels = {
  'Lost item': 'lost_item', 'MRT line': 'mrt_line', 'MRT route': 'mrt_line_conflict',
  'Boarding station': 'boarding_station', 'Alighting station': 'alighting_station',
  'Money transfer': 'money_sent', 'Transfer amount': 'transfer_amount', Method: 'transfer_method',
  'Incident location': 'incident_location',
};
const moneyWords = {
  'four hundred and eighty': '480',
  'four hundred and eighty-five': '485',
};

function normaliseDetail(field, value) {
  if (field === 'money_sent') return { Transferred: 'yes', 'No transfer': 'no' }[value] ?? value;
  if (field === 'mrt_line_conflict') return 'unresolved';
  if (field === 'transfer_amount') {
    return Object.entries(moneyWords).reverse().find(([name]) => value.toLowerCase().includes(name))?.[1]
      ?? /\b\d+(?:\.\d+)?\b/.exec(value)?.[0] ?? value;
  }
  return value;
}

export async function loadPolicy(policyRoot) {
  const cwd = resolve(policyRoot);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  const revision = git('rev-parse', 'HEAD');
  assert.equal(git('status', '--porcelain', '--', 'server'), '', 'Baseline policy must match the reported commit');
  const { createSpfPolicy } = await import(pathToFileURL(resolve(cwd, 'server/spf-policy.js')));
  return { createSpfPolicy, revision };
}

function fixtureClock() {
  const timers = new Map();
  let now = 0;
  return {
    now: () => now,
    setTimeout(callback, wait) {
      const timer = Symbol();
      timers.set(timer, { callback, at: now + wait });
      return timer;
    },
    clearTimeout: timer => timers.delete(timer),
    advance(wait) {
      const limit = now + wait;
      while (timers.size) {
        const [timer, next] = [...timers].sort(([, first], [, second]) => first.at - second.at)[0];
        if (next.at > limit) break;
        now = next.at;
        timers.delete(timer);
        next.callback();
      }
      now = limit;
    },
  };
}

function flowFor(state, speech) {
  if (state.handoff) return `${state.handoff.priority}-${state.handoff.status}`;
  if (state.urgency === 'uncertain' && speech.at(-1)?.id === 'handoff-safety-question') return 'safety-question';
  if (state.outcome?.code === 'no_response') return 'no-response';
  if (state.outcome?.status === 'draft-ready') return 'filing';
  const action = state.nextSteps?.[0];
  if (action?.instruction === 'Report the loss to SBS Transit') return 'sbs';
  if (action?.instruction === 'Report the loss to SMRT') return 'smrt';
  if (action?.title === 'General rail lost-property guidance') return 'general-rail';
  if (action?.speechId === 'scamshield-check') return 'scamshield';
  if (action?.speechId?.startsWith('scam-bank-first')) return 'bank';
  if (speech.some(item => item.route === 'neighbour-intake')) return 'neighbour-intake';
  return action?.speechId ?? 'pending';
}

export async function runBaseline(fixture, createSpfPolicy) {
  const clock = fixtureClock();
  const state = { transcript: [], state: 'active' };
  const speech = [];
  const cancellations = [];
  const skippedPlayback = [];
  const staleCaptionIds = [];
  const eventTimes = new Map();
  let currentSpeech;
  let startedInterruption;
  let urgentAt;
  let muteObservation;
  let policy;
  policy = createSpfPolicy({
    snapshot: () => state,
    update(patch) {
      if (patch.handoff?.priority === 'urgent') urgentAt ??= clock.now();
      Object.assign(state, patch);
    },
    speak(item) {
      currentSpeech = item;
      speech.push({ id: item.id, route: item.route, text: item.text, atMs: clock.now() });
      return true;
    },
    cancelSpeech(reason) {
      cancellations.push({ id: currentSpeech?.id ?? null, reason, atMs: clock.now() });
      currentSpeech = undefined;
    },
    diagnostic(event, item) {
      if (event === 'policy.stale_excerpt') staleCaptionIds.push(item.eventId);
    },
    broadcast() {},
    end(reason) {
      state.state = 'review';
      state.endedBecause = reason;
    },
    closeProvider() {},
  }, {
    clock,
    handoff: { setTimer: clock.setTimeout, clearTimer: clock.clearTimeout },
    resolveLocation: async () => null,
  });
  const browserTimeMs = () => 100_000 + clock.now();
  const media = state => policy.onEvent({ type: 'media', state, offsetMs: clock.now(), browserTimeMs: browserTimeMs() });
  const playback = (id, state) => policy.onEvent({ type: 'playback', id, state, offsetMs: clock.now(), browserTimeMs: browserTimeMs() });
  const matchesSpeech = (eventId, item) => {
    if (!item) return false;
    if (eventId.startsWith('lost-property-')) return eventId === 'lost-property-' + item.route;
    if (eventId === 'scam-draft-review') return item.id.startsWith('scam-report-review-');
    return item.id === eventId;
  };
  function play(eventId, state = 'completed') {
    const item = currentSpeech;
    if (eventId !== 'demo-disclosure' && !matchesSpeech(eventId, item)) {
      skippedPlayback.push({ expected: eventId, actual: item?.id ?? null });
      return;
    }
    const id = item?.id ?? eventId;
    playback(id, 'started');
    clock.advance(400);
    if (state === 'interrupted') startedInterruption = id;
    if (state !== 'completed') return;
    currentSpeech = undefined;
    playback(id, 'completed');
  }
  function append(step, offsetMs) {
    const fragment = {
      eventId: step.id, text: step.text, speaker: 'caller', sequence: state.transcript.length,
      offsetMs, endMs: offsetMs + 200,
    };
    state.transcript.push(fragment);
    eventTimes.set(step.id, clock.now());
    policy.onEvent({ type: 'fragment', ...fragment });
  }
  function connectOperator() {
    if (state.handoff?.status !== 'waiting') return;
    const request = (action, role, body = {}) => policy.onRequest({
      route: 'handoff/' + action, role, method: 'POST', body: { transferId: state.handoff.transferId, ...body },
    });
    request('answer', 'operator');
    request('signal', 'operator', { description: { type: 'offer', sdp: 'v=0\r\n' } });
    request('signal', 'caller', { description: { type: 'answer', sdp: 'v=0\r\n' } });
    for (const role of ['operator', 'caller']) request('media', role, { state: 'connected' });
    request('media', 'caller', { state: 'caller_cutoff' });
    for (const role of ['operator', 'caller']) request('media', role, { state: 'tracks_active' });
  }

  const started = performance.now();
  try {
    policy.onEvent({ type: 'call', state: 'active' });
    media('connected');
    play('demo-disclosure');
    for (const step of fixture.steps) {
      if (step.kind === 'caller') {
        clock.advance(30);
        media('speech_started');
        if (startedInterruption) {
          if (currentSpeech?.id === startedInterruption) currentSpeech = undefined;
          playback(startedInterruption, 'interrupted');
          startedInterruption = undefined;
        }
        clock.advance(150);
        append(step, clock.now());
        clock.advance(250);
        media('speech_ended');
        clock.advance(850);
      } else if (step.kind === 'stale') {
        const onset = state.transcript.find(fragment => fragment.eventId === step.after).offsetMs;
        append(step, onset + 1);
        clock.advance(850);
      } else if (step.kind.endsWith('playback')) {
        play(step.id, step.kind === 'playback' ? 'completed' : step.kind.split('_')[0]);
      } else {
        if (step.state === 'muted') {
          media('muted');
          if (state.conversationStatus === 'muted') muteObservation = step;
        }
        if (step.state === 'operator_connected') connectOperator();
        clock.advance(step.waitMs);
      }
    }
    await Promise.resolve();
    const cite = evidence => (evidence ?? []).flatMap(({ eventId, start, end }) => {
      const text = state.transcript.find(item => item.eventId === eventId)?.text;
      return text ? [{ id: eventId, quote: text.slice(start, end) }] : [];
    });
    const annotateDetails = (rows = []) => rows.flatMap(row => {
      const field = detailLabels[row.label];
      const values = annotateDetails(row.rows);
      if (!field || !row.value || row.uncertain && field !== 'mrt_line_conflict') return values;
      values.push({ field, value: normaliseDetail(field, row.value), evidence: cite(row.evidence) });
      if (['mrt_line', 'transfer_amount'].includes(field) && row.superseded?.length) {
        const previous = row.superseded[0];
        values.push({
          field: 'previous_' + field, value: normaliseDetail(field, previous.value), evidence: cite(previous.evidence),
        });
      }
      return values;
    });
    const proposals = annotateDetails(state.details);
    const intent = intentLabels[state.intent];
    if (intent) proposals.push({ field: 'intent', value: intent, evidence: [] });
    if (urgentAt !== undefined) {
      const evidence = cite(state.handoff.evidence);
      const fallback = cite(state.handoff.evidenceIds.map(eventId => ({ eventId })));
      proposals.push({ field: 'immediate_danger', value: 'yes', evidence: evidence.length ? evidence : fallback });
    }
    const outcome = state.outcome?.code;
    if (outcome === 'no_response') proposals.push({ field: 'conversation_state', value: 'no_response', evidence: [] });
    if (state.conversationStatus === 'muted' && muteObservation) {
      proposals.push({
        field: 'conversation_state', value: 'muted',
        evidence: [{ id: muteObservation.id, quote: muteObservation.text }],
      });
    }
    if (state.handoff?.priority === 'ordinary') {
      proposals.push({ field: 'conversation_state', value: 'unclear', evidence: cite(state.handoff.evidenceIds.map(eventId => ({ eventId }))) });
    }
    const cueAt = fixture.expected.find(item => item.field === 'immediate_danger')?.id;
    return {
      flow: flowFor(state, speech), outcome: state.outcome?.label, intent: state.intent, urgency: state.urgency,
      latencyMs: Number((performance.now() - started).toFixed(3)),
      urgentCueToRequestMs: urgentAt === undefined || !eventTimes.has(cueAt) ? null : urgentAt - eventTimes.get(cueAt),
      proposals, speech, cancellations, skippedPlayback, staleCaptionIds,
    };
  } finally {
    policy.close();
  }
}
