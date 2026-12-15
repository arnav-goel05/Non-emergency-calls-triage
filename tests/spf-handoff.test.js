import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpfHandoff, SPF_EMERGENCY_SOURCE } from '../server/spf-handoff.js';
import { createSpfHandoffPeer } from '../public/spf-handoff.js';
import { installSpfHandoffView } from '../public/spf-handoff-view.js';
import { createSpfScenarioCaller, createSpfScenarioHandoff } from '../public/spf-scenario-handoff.js';
import { createSpfScenarioRunner } from '../public/spf-scenario-runner.js';

function fixture({ closeProvider } = {}) {
  const transcript = [];
  const updates = {};
  const log = [];
  const timers = new Map();
  let time = 0;
  let counter = 0;
  const policy = createSpfHandoff({
    snapshot: () => ({ ...updates, transcript }),
    update: (patch) => Object.assign(updates, patch),
    speak: item => log.push({ event: 'speak', ...item }),
    cancelSpeech: reason => log.push({ event: 'cancel', reason }),
    closeProvider: reason => {
      log.push({ event: 'close_provider', reason });
      return closeProvider?.();
    },
    cutoffReplay: () => log.push({ event: 'cutoff_replay' }),
    end: reason => log.push({ event: 'end', reason }),
    diagnostic: (event, payload) => log.push({ event, ...payload }),
    broadcast: (event, role, payload) => log.push({ event, role, payload }),
  }, {
    noAnswerMs: 200,
    urgentNoAnswerMs: 120,
    connectionMs: 150,
    safetyMs: 100,
    fallbackMs: 160,
    setTimer: (callback, ms) => {
      const timer = ++counter;
      timers.set(timer, { callback, deadline: time + ms });
      return timer;
    },
    clearTimer: timer => timers.delete(timer),
  });
  policy.onEvent({ type: 'call', state: 'active' });
  return {
    policy, updates, log,
    tick(ms) {
      const until = time + ms;
      const nextTimer = () => [...timers.entries()].sort(([, a], [, b]) => a.deadline - b.deadline)[0];
      for (let next = nextTimer(); next?.[1].deadline <= until; next = nextTimer()) {
        const [timer, { callback, deadline }] = next;
        time = deadline;
        timers.delete(timer);
        callback();
      }
      time = until;
    },
    fragment(text, offsetMs, speaker = 'caller') {
      const fragment = { speaker, offsetMs, text, eventId: 'fragment-' + transcript.length };
      transcript.push(fragment);
      policy.onEvent({ type: 'fragment', ...fragment });
      return fragment.eventId;
    },
    playback(id, state = 'completed') {
      policy.onEvent({ type: 'playback', id, state });
    },
    request(route, role, body = {}) {
      return policy.onRequest({
        route: 'handoff/' + route,
        role,
        method: 'POST',
        body: { transferId: updates.handoff?.transferId, ...body },
      });
    },
  };
}

function signalBoth(testCall) {
  testCall.request('signal', 'operator', { description: { type: 'offer', sdp: 'v=0\r\n' } });
  testCall.request('signal', 'caller', { description: { type: 'answer', sdp: 'v=0\r\n' } });
}

test('declining an operator does not start an ordinary handoff', () => {
  for (const line of [
    'I don’t want to speak to an operator.',
    'I do not need an operator.',
    "Please don't get me an officer.",
    'I would rather not talk with a person.',
    'No need to speak to a human.',
    'I no longer want an operator.',
    'I don’t really need to talk to an operator.',
    "I don't want or need an operator.",
    "I don't want to speak to an operator or talk to a human.",
    'I don’t, um, need an operator.',
    "I don't want to have to talk to an operator.",
    "I don't think I need an operator.",
    'I do not believe that we need to talk to an officer.',
    'I do not, uh, want an officer, or, um, need a human.',
  ]) {
    const intake = fixture();
    intake.fragment(line, 100);
    assert.equal(intake.updates.handoff, undefined, line);
  }
  const intake = fixture();
  intake.fragment('I do not want to', 100);
  intake.fragment('speak to an operator.', 200);
  assert.equal(intake.updates.handoff, undefined);
  intake.fragment('Actually, can I speak to an operator?', 400);
  assert.equal(intake.updates.handoff.priority, 'ordinary');
});

test('reported instructions alone do not request a handoff', () => {
  for (const line of ['He told me to speak to an operator.', 'They advised us to get an officer.']) {
    const intake = fixture();
    intake.fragment(line, 100);
    assert.equal(intake.updates.handoff, undefined, line);
  }
});

test('operator refusals leave separate requests and urgent disclosures actionable', () => {
  for (const line of [
    "I don't need an officer, but I want an operator.",
    "I don't need an operator but I do want to speak to a human.",
    "I don't want or need an operator. Actually, get me an officer.",
    'He told me to speak to an operator, and I want an operator.',
    "I don't think I need a human. Actually, please get me a human.",
  ]) {
    const ordinary = fixture();
    ordinary.fragment(line, 100);
    assert.equal(ordinary.updates.handoff?.priority, 'ordinary', line);
  }
  const urgent = fixture();
  urgent.fragment('I do not need an operator. He is trying to break in now.', 100);
  assert.equal(urgent.updates.handoff.priority, 'urgent');
});

test('an ordinary request becomes urgent once and retains the supporting caller evidence', () => {
  const intake = fixture();
  intake.fragment('I think my neighbour is playing music too late.', 100);
  assert.equal(intake.policy.ownsConversation(), false);
  intake.fragment('Is anyone in immediate danger right now?', 500, 'assistant');
  assert.equal(intake.updates.handoff, undefined);
  const ordinaryExcerpt = intake.fragment('Can I talk with a person?', 1_200);
  assert.equal(intake.updates.handoff.priority, 'ordinary');
  assert.deepEqual(intake.updates.handoff.evidenceIds, [ordinaryExcerpt]);
  const transferId = intake.updates.handoff.transferId;
  const dangerExcerpt = intake.fragment('Wait, he has a knife now and is trying to break in.', 2_000);
  assert.equal(intake.updates.urgency, 'urgent');
  assert.equal(intake.updates.handoff.priority, 'urgent');
  assert.equal(intake.updates.handoff.transferId, transferId);
  assert.deepEqual(intake.updates.handoff.evidenceIds, [dangerExcerpt]);
  intake.fragment('He is still at my door.', 3_000);
  intake.policy.onEvent({ type: 'media', state: 'muted', muted: true });
  assert.equal(intake.updates.handoff.priority, 'urgent');
  assert.equal(intake.log.filter(entry => entry.event === 'speak' && entry.id === 'handoff-notice').length, 1);
  assert.deepEqual(intake.log.filter(entry => entry.event === 'handoff.transition').map(entry => entry.reason), ['requested', 'urgent_override']);
  assert.equal(intake.log.findLast(entry => entry.event === 'spf-handoff').payload.evidenceIds, undefined);
});

test('the safety check waits from played audio and escalates on continuing uncertainty', () => {
  const intake = fixture();
  const cue = intake.fragment('I heard someone scream and I cannot tell what happened.', 100);
  assert.equal(intake.policy.hasUrgency(), true);
  assert.equal(intake.policy.ownsConversation(), true);
  assert.equal(intake.updates.urgency, 'uncertain');
  intake.tick(99);
  intake.playback('handoff-safety-question');
  intake.tick(99);
  assert.equal(intake.updates.handoff, undefined);
  const unsure = intake.fragment("I'm not sure, it still sounds serious.", 1_100);
  assert.equal(intake.updates.handoff.priority, 'urgent');
  assert.deepEqual(intake.updates.handoff.evidenceIds, [cue, unsure]);
  assert.equal(intake.log.filter(entry => entry.id === 'handoff-safety-question').length, 1);
});

test('explicit safety confirmation clears uncertainty and a later danger cue still escalates', () => {
  const intake = fixture();
  intake.fragment('Someone is screaming downstairs.', 100);
  intake.playback('handoff-safety-question');
  intake.fragment('No, everyone is safe.', 1_100);
  intake.tick(200);
  assert.equal(intake.policy.ownsConversation(), false);
  assert.equal(intake.updates.urgency, 'routine');
  intake.fragment('He is kicking my door now.', 5_000);
  assert.equal(intake.updates.handoff.priority, 'urgent');
});

test('a completed safety check still escalates when plausible danger remains and the caller falls silent', () => {
  const intake = fixture();
  const cue = intake.fragment('Someone is screaming downstairs.', 100);
  intake.playback('handoff-safety-question');
  intake.tick(99);
  assert.equal(intake.updates.handoff, undefined);
  intake.tick(1);
  assert.deepEqual(intake.updates.handoff.evidenceIds, [cue]);
  assert.equal(intake.updates.handoff.priority, 'urgent');
});


test('a stale short answer cannot resolve a safety check before the question plays', () => {
  const intake = fixture();
  intake.fragment('Someone is screaming downstairs.', 100);
  intake.fragment('No.', 200);
  intake.fragment('Yes.', 300);
  assert.equal(intake.updates.handoff, undefined);
  assert.equal(intake.updates.urgency, 'uncertain');
  intake.policy.onEvent({ type: 'playback', id: 'handoff-safety-question', state: 'completed', offsetMs: 500 });
  intake.fragment('No.', 400);
  assert.equal(intake.updates.urgency, 'uncertain');
  intake.fragment('No.', 600);
  assert.equal(intake.updates.urgency, 'routine');
  assert.equal(intake.updates.handoff, undefined);
});

test('takeover waits for both transports, the notice, provider closure, caller cutoff and both microphones', async () => {
  let finishProviderClose;
  const intake = fixture({ closeProvider: () => new Promise(resolve => { finishProviderClose = resolve; }) });
  intake.fragment('Can I speak to an operator?', 100);
  assert.throws(() => intake.request('answer', 'caller'), { status: 403 });
  assert.throws(() => intake.request('answer', 'operator', { transferId: 'late-transfer' }), { status: 409 });
  assert.deepEqual(intake.request('answer', 'operator'), { ok: true });
  assert.throws(() => intake.request('answer', 'operator'), { status: 409 });
  assert.throws(() => intake.request('signal', 'caller', { description: { type: 'offer', sdp: 'v=0' } }), { status: 400 });
  assert.throws(() => intake.request('media', 'operator', { state: 'connected' }), { status: 409 });
  signalBoth(intake);
  assert.deepEqual(intake.log.filter(entry => entry.event === 'spf-handoff-signal').map(entry => entry.role), ['caller', 'operator']);
  intake.request('media', 'operator', { state: 'connected' });
  intake.request('media', 'operator', { state: 'connected' });
  intake.request('media', 'caller', { state: 'connected' });
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.equal(intake.log.find(entry => entry.event === 'close_provider'), undefined);
  intake.playback('handoff-notice');
  await Promise.resolve();
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.throws(() => intake.request('media', 'caller', { state: 'caller_cutoff' }), { status: 409 });
  finishProviderClose();
  await Promise.resolve();
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.equal(intake.updates.handoff.cutoffPending, true);
  assert.throws(() => intake.request('media', 'operator', { state: 'caller_cutoff' }), { status: 403 });
  for (const role of ['operator', 'caller']) {
    assert.throws(() => intake.request('media', role, { state: 'tracks_active' }), { status: 409 });
    assert.throws(() => intake.request('media', role, { state: 'playback_unmuted' }), { status: 409 });
  }
  assert.equal(intake.log.some(entry => entry.event === 'cutoff_replay'), false);
  intake.request('media', 'caller', { state: 'caller_cutoff' });
  intake.request('media', 'caller', { state: 'caller_cutoff' });
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.equal(intake.updates.handoff.cutoffPending, undefined);
  assert.equal(intake.updates.handoff.activationPending, true);
  intake.request('media', 'operator', { state: 'tracks_active' });
  intake.request('media', 'operator', { state: 'tracks_active' });
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.equal(intake.updates.handoff.connectedOffsetMs, undefined);
  assert.equal(intake.log.filter(entry => entry.event === 'cutoff_replay').length, 1);
  intake.request('media', 'caller', { state: 'tracks_active' });
  assert.equal(intake.updates.handoff.status, 'connected');
  assert.equal(intake.updates.handoff.activationPending, undefined);
  assert.deepEqual(intake.log.filter(entry => [
    'handoff.transport_ready', 'close_provider', 'cutoff_replay', 'handoff.caller_cutoff_confirmed',
    'handoff.browser_tracks_active', 'handoff.audio_connected',
  ].includes(entry.event)).map(entry => entry.event), [
    'handoff.transport_ready', 'close_provider', 'cutoff_replay', 'handoff.caller_cutoff_confirmed',
    'handoff.browser_tracks_active', 'handoff.browser_tracks_active', 'handoff.audio_connected',
  ]);
  assert.equal(intake.log.filter(entry => entry.event === 'handoff.browser_audio_ready').length, 2);
  assert.throws(() => intake.request('answer', 'operator'), { status: 409 });
  intake.policy.onEvent({ type: 'call', state: 'reset' });
  assert.throws(() => intake.request('media', 'caller', { state: 'connected' }), { status: 409 });
  assert.equal(intake.log.filter(entry => entry.event === 'close_provider').length, 1);
});

test('urgent no-answer gives one verified fallback and waits for caller playback', async () => {
  const intake = fixture();
  intake.fragment('He is attacking my neighbour now.', 100);
  intake.tick(119);
  assert.equal(intake.updates.handoff.status, 'waiting');
  intake.tick(1);
  assert.equal(intake.updates.handoff.status, 'missed');
  assert.equal(intake.updates.handoff.source, SPF_EMERGENCY_SOURCE);
  assert.match(intake.updates.handoff.fallback.display, /999.*70999/);
  assert.match(intake.log.find(entry => entry.id === 'handoff-emergency-fallback').text, /nine nine nine.*seven zero nine nine nine/);
  assert.equal(intake.log.find(entry => entry.event === 'end'), undefined);
  intake.playback('handoff-emergency-fallback');
  await Promise.resolve();
  assert.equal(intake.log.find(entry => entry.event === 'end').reason, 'handoff_missed');
  assert.throws(() => intake.request('answer', 'operator'), { status: 409 });
});

test('an urgent media failure gives guidance, while ordinary no-answer and caller disconnect do not', () => {
  const failed = fixture();
  failed.fragment('He is breaking in right now.', 100);
  failed.request('answer', 'operator');
  failed.request('media', 'operator', { state: 'failed' });
  assert.equal(failed.updates.handoff.status, 'failed');
  assert.ok(failed.updates.handoff.fallback);
  assert.equal(failed.log.find(entry => entry.event === 'close_provider'), undefined);

  const missed = fixture();
  missed.fragment('Please get an operator.', 100);
  missed.tick(200);
  assert.equal(missed.updates.handoff.status, 'missed');
  assert.equal(missed.updates.handoff.fallback, null);
  assert.equal(missed.log.find(entry => entry.event === 'end').reason, 'handoff_missed');

  const lost = fixture();
  lost.fragment('He is breaking in right now.', 100);
  lost.policy.onEvent({ type: 'media', state: 'disconnected' });
  assert.equal(lost.updates.handoff.status, 'disconnected');
  assert.equal(lost.updates.handoff.fallback, null);
  assert.equal(lost.log.find(entry => entry.event === 'end').reason, 'handoff_disconnected');
});

test('late provider closure after a timed-out connection cannot publish a second outcome', async () => {
  let finishProviderClose;
  const intake = fixture({ closeProvider: () => new Promise(resolve => { finishProviderClose = resolve; }) });
  intake.fragment('He is threatening to kill me.', 100);
  intake.request('answer', 'operator');
  signalBoth(intake);
  intake.playback('handoff-notice');
  intake.request('media', 'caller', { state: 'connected' });
  intake.request('media', 'operator', { state: 'connected' });
  intake.tick(150);
  assert.equal(intake.updates.handoff.status, 'failed');
  finishProviderClose();
  await Promise.resolve();
  assert.equal(intake.updates.handoff.status, 'failed');
  assert.equal(intake.log.filter(entry => entry.event === 'close_provider').length, 1);
});

test('missing caller cutoff times out without sealing replay or showing a completed handoff', () => {
  const intake = fixture();
  intake.fragment('He is threatening to kill me.', 100);
  intake.request('answer', 'operator');
  signalBoth(intake);
  intake.playback('handoff-notice');
  for (const role of ['operator', 'caller']) intake.request('media', role, { state: 'connected' });
  assert.equal(intake.updates.handoff.cutoffPending, true);
  intake.tick(150);
  assert.equal(intake.updates.handoff.status, 'failed');
  assert.equal(intake.updates.handoff.cutoffPending, undefined);
  assert.equal(intake.updates.handoff.connectedOffsetMs, undefined);
  assert.ok(intake.updates.handoff.fallback);
  assert.throws(() => intake.request('media', 'caller', { state: 'caller_cutoff' }), { status: 409 });
  assert.equal(intake.log.some(entry => entry.event === 'cutoff_replay'), false);
});

test('a failed microphone activation never records a completed transfer after the caller cutoff', () => {
  const intake = fixture();
  intake.fragment('He is threatening to kill me.', 100);
  intake.request('answer', 'operator');
  signalBoth(intake);
  intake.playback('handoff-notice');
  for (const role of ['operator', 'caller']) intake.request('media', role, { state: 'connected' });
  intake.request('media', 'caller', { state: 'caller_cutoff' });
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.equal(intake.updates.handoff.connectedOffsetMs, undefined);
  intake.request('media', 'operator', { state: 'tracks_active' });
  intake.request('media', 'caller', { state: 'failed' });
  assert.equal(intake.updates.handoff.status, 'failed');
  assert.equal(intake.updates.handoff.connectedOffsetMs, undefined);
  assert.ok(intake.updates.handoff.fallback);
  assert.equal(intake.log.some(entry => entry.event === 'handoff.audio_connected'), false);
});

test('one microphone acknowledgement cannot clear the connection timeout', () => {
  const intake = fixture();
  intake.fragment('He is threatening to kill me.', 100);
  intake.request('answer', 'operator');
  signalBoth(intake);
  intake.playback('handoff-notice');
  for (const role of ['operator', 'caller']) intake.request('media', role, { state: 'connected' });
  intake.request('media', 'caller', { state: 'caller_cutoff' });
  intake.request('media', 'operator', { state: 'tracks_active' });
  intake.tick(150);
  assert.equal(intake.updates.handoff.status, 'failed');
  assert.equal(intake.updates.handoff.activationPending, undefined);
  assert.equal(intake.updates.handoff.connectedOffsetMs, undefined);
  assert.throws(() => intake.request('media', 'caller', { state: 'tracks_active' }), { status: 409 });
  assert.equal(intake.log.filter(entry => entry.event === 'cutoff_replay').length, 1);
});

class FixtureTrack extends EventTarget {
  kind = 'audio';
  muted = false;
  enabled = true;
  readyState = 'live';

  clone() {
    return new FixtureTrack();
  }

  stop() {
    this.readyState = 'ended';
  }
}

class FixtureStream {
  constructor(tracks = []) {
    this.tracks = tracks;
  }

  addTrack(track) { this.tracks.push(track); }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks; }
}

async function browserFixture(t, { simulated = false, manual = false, beforeSourceStart, waitForActiveAudio = false } = {}) {
  const intake = fixture();
  const callerMic = new FixtureStream([new FixtureTrack()]);
  const operatorMic = new FixtureStream([new FixtureTrack()]);
  const replaceGate = {};
  const media = {};
  const signals = {};
  const peers = {};
  const fixtures = [];
  const events = [];
  const captions = [];
  const sources = [];
  const ready = [];
  let scenario;
  let micRequests = 0;
  let releaseView;
  t.after(() => releaseView?.());

  class FixturePeer extends EventTarget {
    iceGatheringState = 'complete';
    connectionState = 'new';

    constructor() {
      super();
      fixtures.push(this);
    }

    async createOffer() { return { type: 'offer', sdp: 'v=0' }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription(description) { this.remoteDescription = description; }
    close() { this.connectionState = 'closed'; }

    addTrack(silence) {
      assert.equal(silence.enabled, false);
      const role = fixtures[0] === this ? 'operator' : 'caller';
      return {
        replaceTrack: async track => {
          events.push(role + ':replace');
          assert.equal(track, (role === 'operator' ? operatorMic : callerMic).getAudioTracks()[0]);
          await replaceGate[role]?.promise;
          if (waitForActiveAudio && fixtures.every(peer => peer.realTrackInstalled || peer === this)) {
            for (const peer of fixtures) {
              peer.incomingTrack.muted = false;
              peer.incomingTrack.dispatchEvent(new Event('unmute'));
            }
            media.operator.audioGate.resolve();
            media.caller.audioGate.resolve();
          }
          this.realTrackInstalled = true;
        },
      };
    }

    receive() {
      this.connectionState = 'connected';
      const incoming = media[fixtures[0] === this ? 'operator' : 'caller'];
      const receiver = { getStats: async () => {
        if (!incoming.paused) incoming.currentTime += 0.12;
        if (!incoming.stalled) {
          incoming.packets += 6;
          incoming.emitted += 5760;
        }
        if (incoming.speech) incoming.energy += 0.01;
        const { packets, emitted, energy } = incoming;
        const gate = incoming.statsGate;
        gate?.entered.resolve();
        await gate?.sample.promise;
        return new Map([['audio', {
          type: 'inbound-rtp', kind: 'audio', packetsReceived: packets,
          jitterBufferEmittedCount: emitted, totalAudioEnergy: energy,
        }]]);
      } };
      this.incomingTrack = new FixtureTrack();
      this.incomingTrack.muted = waitForActiveAudio;
      this.dispatchEvent(Object.assign(new Event('track'), { track: this.incomingTrack, receiver }));
    }
  }

  for (const [name, value] of Object.entries({
    RTCPeerConnection: FixturePeer,
    MediaStream: FixtureStream,
    navigator: { mediaDevices: { getUserMedia: async () => { micRequests++; return operatorMic; } } },
    ...((simulated || manual) && { document: new EventTarget(), window: new EventTarget() }),
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  }

  function deliver(role) {
    if (manual && role === 'operator') {
      document.dispatchEvent(new CustomEvent('spf-snapshot', { detail: { id: 'demo', state: 'active', ...intake.updates } }));
      return;
    }
    if (scenario) return scenario.update(role, { handoff: { ...intake.updates.handoff } });
    peers[role].update({ ...intake.updates.handoff });
  }

  async function request(role, route, body) {
    if (route === 'handoff/scenario-caption') {
      captions.push(body);
      return;
    }
    if (route === 'handoff/media') events.push(role + ':' + body.state);
    const result = intake.policy.onRequest({ route, role, method: 'POST', body });
    if (route === 'handoff/answer') deliver('caller');
    if (route === 'handoff/signal') signals[role === 'operator' ? 'caller' : 'operator'](body);
    return result;
  }

  const roles = ['operator', 'caller'];
  const nextTask = () => new Promise(resolve => setImmediate(resolve));
  intake.fragment(manual ? 'Can I talk with a person?' : 'He is threatening to kill me.', 100);
  for (const role of roles) {
    media[role] = {
      muted: true, paused: true, volume: 1, readyState: 4,
      currentTime: 0, packets: 0, emitted: 0, energy: 0,
      audioGate: waitForActiveAudio ? Promise.withResolvers() : undefined,
      async play() {
        await this.audioGate?.promise;
        this.paused = false;
      },
      pause() { this.paused = true; },
    };
    if (simulated || manual) continue;
    peers[role] = createSpfHandoffPeer({
      role,
      request: (route, body) => request(role, route, body),
      subscribe(_event, listener) { signals[role] = listener; },
      microphone: () => callerMic,
      audio: media[role],
      onCutoff() { events.push('caller:frozen'); },
    });
    t.after(() => peers[role].close());
  }

  if (simulated) {
    intake.updates.scenario = { id: 'neighbour-turns-urgent' };
    const audioElements = [media.caller, media.operator];
    document.createElement = () => audioElements.shift();
    scenario = createSpfScenarioHandoff({
      callerVoice: {
        microphone: () => callerMic,
        scenarioOperatorMicrophone: () => operatorMic,
        async playScenarioClip(url, { beforePlay, signal }) {
          let checkStart;
          do {
            checkStart = await beforePlay();
            signal.throwIfAborted();
            beforeSourceStart?.(media);
          } while (checkStart?.() === false);
          sources.push(url);
          return 200;
        },
      },
      request,
      subscribeSignal: (role, listener) => { signals[role] = listener; },
      onPlaybackReady: detail => ready.push(detail),
    });
    t.after(() => scenario.close());
  }
  if (manual) {
    const actions = {
      after() {},
      append(button) { this.button = button; },
      replaceChildren() { this.button = undefined; },
    };
    document.getElementById = id => id === 'handoff-actions' ? actions : {};
    const audioElements = [media.caller, media.operator];
    document.createElement = tag => tag === 'audio' ? audioElements.shift() : new EventTarget();
    intake.updates.scenario = { id: 'unclear-call', status: 'playing' };
    scenario = createSpfScenarioCaller({
      callerVoice: { microphone: () => callerMic, finishReplay: () => events.push('caller:frozen') },
      request,
      subscribeSignal: (role, listener) => { signals[role] = listener; },
    });
    t.after(() => scenario.close());
    releaseView = installSpfHandoffView({
      role: 'operator', hasScenarioCaller: () => true,
      request: (route, body) => request('operator', route, body),
      subscribe(_event, listener) { signals.operator = listener; },
    });
    for (const role of roles) deliver(role);
    assert.equal(actions.hidden, true);
    intake.playback('handoff-notice');
    intake.updates.scenario = { id: 'unclear-call', status: 'completed' };
    deliver('operator');
    assert.equal(actions.hidden, false);
    assert.equal(actions.button.textContent, 'Answer call');
    assert.equal(intake.updates.handoff.status, 'waiting');
    assert.equal(micRequests, 0);
    actions.button.dispatchEvent(new Event('click'));
    await nextTask();
    assert.equal(micRequests, 1);
    assert.equal(actions.hidden, true);
  } else {
    for (const role of roles) deliver(role);
    await (scenario ?? peers.operator).answer();
  }
  await nextTask();
  for (const rtc of fixtures) rtc.receive();
  await nextTask();
  if (!manual) intake.playback('handoff-notice');
  await nextTask();
  assert.equal(intake.updates.handoff.cutoffPending, true, 'the caller should be released after transport setup');

  return { intake, deliver, media, replaceGate, events, nextTask, scenario, captions, sources, ready, operatorMic };
}

test('unclear scenario waits for Answer, connects the real operator to the synthetic caller and releases the mic on reset', async t => {
  const { intake, deliver, media, nextTask, operatorMic } = await browserFixture(t, { manual: true });
  deliver('caller');
  await nextTask();
  deliver('operator');
  deliver('caller');
  await nextTask();
  assert.equal(intake.updates.handoff.status, 'connected');
  assert.equal(intake.updates.handoff.priority, 'ordinary');
  assert.equal(intake.log.filter(entry => entry.event === 'cutoff_replay').length, 1);
  assert.equal(media.caller.volume, 0);
  document.dispatchEvent(new Event('spf-reset'));
  assert.equal(operatorMic.getTracks()[0].readyState, 'ended');
});

test('Operator-first updates preserve the caller cutoff and hold both receivers muted through activation', async t => {
  const { intake, deliver, media, replaceGate, events, nextTask } = await browserFixture(t);

  deliver('operator');
  assert.deepEqual(events, ['operator:connected', 'caller:connected']);
  assert.ok(media.operator.muted && media.caller.muted);

  deliver('caller');
  await nextTask();
  assert.deepEqual(events.slice(-2), ['caller:frozen', 'caller:caller_cutoff']);
  assert.equal(intake.updates.handoff.activationPending, true);
  assert.equal(intake.log.filter(entry => entry.event === 'cutoff_replay').length, 1);

  deliver('operator');
  await nextTask();
  assert.deepEqual(events.slice(-2), ['operator:replace', 'operator:tracks_active']);
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.ok(media.operator.muted && media.caller.muted);

  replaceGate.caller = Promise.withResolvers();
  deliver('caller');
  await nextTask();
  assert.equal(events.at(-1), 'caller:replace');
  assert.equal(intake.updates.handoff.status, 'connecting');
  assert.ok(media.operator.muted && media.caller.muted);

  replaceGate.caller.resolve();
  await nextTask();
  assert.equal(events.at(-1), 'caller:tracks_active');
  assert.equal(intake.updates.handoff.status, 'connected');
  assert.ok(media.operator.muted && media.caller.muted);

  deliver('operator');
  assert.equal(media.operator.muted, false);
  assert.equal(media.caller.muted, true);
  deliver('caller');
  assert.equal(media.caller.muted, false);
  assert.deepEqual(events.slice(-2), ['operator:playback_unmuted', 'caller:playback_unmuted']);
});

test('simulated handoff connects when placeholder audio stays muted until the real tracks are installed', async t => {
  const { intake, deliver, media, events, nextTask } = await browserFixture(t, { simulated: true, waitForActiveAudio: true });
  for (let i = 0; i < 4; i++) {
    deliver('caller');
    deliver('operator');
    await nextTask();
  }
  assert.equal(intake.updates.handoff.status, 'connected');
  assert.equal(media.caller.muted, false);
  assert.equal(media.operator.muted, false);
  assert.equal(events.filter(event => event.endsWith(':tracks_active')).length, 2);
});

test('replaceTrack rejection reports a failure while both receivers remain muted', async t => {
  const { intake, deliver, media, replaceGate, events, nextTask } = await browserFixture(t);
  deliver('caller');
  await nextTask();

  replaceGate.operator = Promise.withResolvers();
  deliver('operator');
  deliver('caller');
  await nextTask();
  assert.equal(events.at(-1), 'caller:tracks_active');
  assert.equal(intake.updates.handoff.status, 'connecting');

  replaceGate.operator.reject(new Error('Fixture rejected microphone replacement.'));
  await nextTask();
  assert.equal(events.at(-1), 'operator:failed');
  assert.equal(intake.updates.handoff.status, 'failed');
  assert.equal(intake.updates.handoff.connectedOffsetMs, undefined);
  assert.equal(intake.log.some(entry => entry.event === 'handoff.audio_connected'), false);
  deliver('caller');
  deliver('operator');
  assert.ok(media.operator.muted && media.caller.muted);
  assert.equal(events.includes('operator:tracks_active'), false);
  assert.equal(events.some(event => event.endsWith(':playback_unmuted')), false);
});

async function connectedScenario(t, options) {
  const browser = await browserFixture(t, { ...options, simulated: true });
  const { intake, deliver, nextTask, ready } = browser;
  deliver('caller');
  await nextTask();
  deliver('operator');
  deliver('caller');
  await nextTask();
  assert.equal(intake.updates.handoff.status, 'connected');
  deliver('operator');
  deliver('caller');
  assert.equal(ready.length, 1);
  return browser;
}

test('connected scenario clips require speech and playout on the opposing receiver before captioning', async t => {
  const { media, scenario, captions, sources } = await connectedScenario(t);

  const speak = speaker => scenario.speak(speaker + '.mp3', { speaker, text: speaker });
  media.caller.pause();
  media.operator.pause();
  await assert.rejects(speak('operator'), /simulated audio receiver is not playing/);
  await assert.rejects(speak('caller'), /simulated audio receiver is not playing/);
  assert.deepEqual(sources, []);
  assert.deepEqual(captions, []);

  await media.caller.play();
  await media.operator.play();
  media.operator.speech = true;
  await assert.rejects(speak('operator'), /receiver received no speech/);
  assert.deepEqual(captions, []);

  media.caller.speech = true;
  await speak('operator');
  assert.equal(captions[0].speaker, 'operator');
  assert.ok(captions[0].playoutTailMs >= 500);
  await speak('caller');
  assert.deepEqual(captions.map(({ speaker }) => speaker), ['operator', 'caller']);

  media.operator.stalled = true;
  await assert.rejects(speak('caller'), /audio receiver stalled/);
  assert.equal(captions.length, 2);
});

async function startHeldOperatorClip(t) {
  const browser = await connectedScenario(t);
  const reachedPause = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const speaking = browser.scenario.speak('operator.mp3', {
    speaker: 'operator', text: 'operator',
    beforePlay() {
      reachedPause.resolve();
      return resume.promise;
    },
  });
  await reachedPause.promise;
  return { ...browser, resume, speaking };
}

test('an opposing receiver that stops playing during Pause prevents the operator clip from starting', async t => {
  const { media, captions, sources, resume, speaking } = await startHeldOperatorClip(t);
  media.caller.pause();
  resume.resolve();
  await assert.rejects(speaking, /simulated audio receiver is not playing/);
  assert.deepEqual(sources, []);
  assert.deepEqual(captions, []);
});

test('opposing receiver energy from during Pause cannot verify speech in a later clip', async t => {
  const { media, captions, sources, resume, speaking } = await startHeldOperatorClip(t);
  media.caller.energy += 0.01;
  resume.resolve();
  await assert.rejects(speaking, /receiver received no speech/);
  assert.deepEqual(sources, ['operator.mp3']);
  assert.deepEqual(captions, []);
});

test('a Pause and Resume during an in-flight baseline discards that receiver sample', async t => {
  const { media, nextTask, scenario, captions, sources } = await connectedScenario(t);
  const statsGate = { entered: Promise.withResolvers(), sample: Promise.withResolvers() };
  media.caller.statsGate = statsGate;
  const finished = Promise.withResolvers();
  const runner = createSpfScenarioRunner({
    script: { steps: [{ run: ({ speak }) => speak('operator.mp3', { speaker: 'operator', text: 'operator' }) }] },
    voice: { start: async () => true, hangup() {} },
    request: async () => {},
    onStatus(entry) {
      if (entry.status === 'completed' || entry.status === 'failed') finished.resolve(entry);
    },
    speakAfterHandoff: scenario.speak,
  });
  t.after(() => runner.cancel());
  await runner.start();
  await statsGate.entered.promise;
  runner.pause();
  media.caller.energy += 0.01;
  runner.resume();
  await nextTask();
  assert.deepEqual(sources, []);

  media.caller.statsGate = undefined;
  statsGate.sample.resolve();
  const outcome = await finished.promise;
  assert.equal(outcome.status, 'failed');
  assert.match(outcome.checkpoint, /receiver received no speech/);
  assert.deepEqual(sources, ['operator.mp3']);
  assert.deepEqual(captions, []);
});

test('an opposing receiver that stops after baseline sampling still prevents source startup', async t => {
  const { scenario, captions, sources } = await connectedScenario(t, {
    beforeSourceStart: media => media.caller.pause(),
  });
  await assert.rejects(scenario.speak('operator.mp3', { speaker: 'operator', text: 'operator' }),
    /simulated audio receiver is not playing/);
  assert.deepEqual(sources, []);
  assert.deepEqual(captions, []);
});
