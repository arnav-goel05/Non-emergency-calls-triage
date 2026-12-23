import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpfCallerVoice } from '../public/spf-voice.js';

function browser(t, outcomes = {}, { speechAudio, replayTransport, capture = Boolean(speechAudio), deferBrowserStart = false, browserSpeakError = false, onScenarioOutput } = {}) {
  const posts = [];
  const errors = [];
  const statuses = [];
  let now = 1;
  let sample;
  let peer;
  let utterance;
  const levels = { microphone: 0, provider: 0 };
  const providerSamples = new Map();
  const heard = [];
  const uploads = [];
  class Track extends EventTarget {
    stop() { this.stopped = true; }
  }
  class Stream {
    constructor(tracks) { this.tracks = tracks; }
    getAudioTracks() { return this.tracks; }
    getTracks() { return this.tracks; }
  }
  class Audio extends EventTarget {
    async play() {
      this.paused = false;
      queueMicrotask(() => this.dispatchEvent(new Event('ended')));
    }
    pause() { this.paused = true; }
  }
  function node(level = () => 0) {
    return {
      level,
      connect(next) { next.input = this; },
      disconnect() {},
    };
  }
  class Context {
    state = 'running';
    get currentTime() { return now / 1000; }
    async resume() {}
    async close() {}
    createMediaStreamSource(stream) { return node(() => levels[stream.tracks[0].source]); }
    createAnalyser() {
      return { getFloatTimeDomainData(values) { values.fill(this.input.level()); } };
    }
    createConstantSource() {
      return Object.assign(node(() => 0), { offset: { value: 0 }, start() {} });
    }
    createGain() {
      const gain = { value: 1 };
      const result = node(() => result.input.level() * gain.value);
      return Object.assign(result, { gain });
    }
    createDelay() {
      const delayTime = { value: 0 };
      return { ...node(() => providerSamples.get(now - delayTime.value * 1000) ?? 0), delayTime };
    }
    createMediaStreamDestination() {
      const stream = new Stream([new Track()]);
      const destination = { stream };
      stream.level = () => destination.input.level();
      stream.gated = () => destination.input.gain?.value === 0;
      return destination;
    }
  }
  if (speechAudio) {
    Context.prototype.destination = {};
    Context.prototype.createMediaElementSource = () => node();
    Context.prototype.createBufferSource = () => Object.assign(node(), { start() {}, stop() {} });
    Context.prototype.decodeAudioData = async bytes => {
      if (!bytes.byteLength) throw new Error('Invalid audio');
      return {};
    };
  }
  if (capture) Context.prototype.audioWorklet = { async addModule() {} };
  class Peer extends EventTarget {
    channel = new EventTarget();
    iceGatheringState = 'complete';
    constructor() {
      super();
      peer = this;
    }
    createDataChannel() { return this.channel; }
    addTrack(track) {
      this.track = track;
      return { replaceTrack: async next => { this.track = next; } };
    }
    async createOffer() { return { sdp: 'fixture SDP' }; }
    async setLocalDescription(description) { this.localDescription = description; }
    async setRemoteDescription() {
      this.channel.dispatchEvent(new MessageEvent('message', { data: '{"type":"session.started"}' }));
      this.dispatchEvent(Object.assign(new Event('track'), { track: Object.assign(new Track(), { source: 'provider' }) }));
    }
    close() { this.closed = true; }
  }
  const original = new Map();
  function install(key, value) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, { configurable: true, value });
  }
  const microphone = new Stream([Object.assign(new Track(), { source: 'microphone' })]);
  install('navigator', { mediaDevices: { async getUserMedia() { return microphone; } } });
  install('RTCPeerConnection', Peer);
  install('MediaStream', Stream);
  install('AudioContext', Context);
  install('Audio', Audio);
  install('AudioWorkletNode', class {
    port = {
      postMessage() {
        this.onmessage({ data: {
          origin: 0, rate: 8000, windowSize: 80, pcm: new Int16Array(320).fill(500),
          activity: Uint8Array.of(1, 2, 4, 0), ended: true,
        } });
      },
    };
    connect() {}
    disconnect() {}
  });
  install('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  install('speechSynthesis', {
    getVoices: () => [{ localService: true, lang: 'en-SG' }],
    speak(item) {
      if (browserSpeakError) throw new Error('Browser speech unavailable');
      utterance = item;
      if (!deferBrowserStart) item.onstart();
    },
    cancel() { utterance = undefined; },
  });
  t.after(() => {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  t.mock.method(globalThis, 'setInterval', (callback) => { sample = callback; });
  t.mock.method(globalThis, 'setTimeout', () => {});
  t.mock.method(performance, 'now', () => now);
  const audio = new Audio();
  const voice = createSpfCallerVoice({
    async request(route, body, { signal } = {}) {
      posts.push({ route, ...body });
      const result = outcomes[body.id] ?? outcomes[body.state] ?? outcomes[route];
      if (typeof result === 'function') return result(signal);
      if (result instanceof Error) throw result;
      return result ?? { sdp: 'fixture SDP', outcome: body.state === 'provider_yield' ? 'requested' : 'scheduled' };
    },
    replayTransport: replayTransport ?? (speechAudio ? () => ({ speech: speechAudio, upload: async body => uploads.push(body) }) : undefined),
    remoteAudio: audio, disclosureAudio: new Audio(),
    onStatus: value => statuses.push(value), onError: value => errors.push(value), onScenarioOutput,
  });
  return {
    voice, audio, errors, statuses, posts, levels, microphone, heard, uploads, install, Context,
    tick(duration, values = {}) {
      Object.assign(levels, values);
      for (const end = now + duration; now < end;) {
        now += 40;
        providerSamples.set(now, levels.provider);
        sample();
        if (!audio.muted && audio.srcObject) heard.push(audio.srcObject.level());
      }
    },
    flush: () => new Promise(resolve => setImmediate(resolve)),
    get peer() { return peer; },
    get utterance() { return utterance; },
  };
}

test('a scenario streams the opening before captions and starts the call after the greeting ends', async t => {
  const state = browser(t, { offer: { sdp: 'fixture SDP', liveSpeech: true } });
  const started = state.voice.start({ synthetic: true });
  await state.flush();
  assert.ok(state.posts.some(({ kind, id }) => kind === 'live-speech' && id === 'demo-disclosure'));

  state.tick(320, { provider: 0.025 });
  await state.flush();
  assert.ok(state.heard.some(level => level > 0));
  assert.deepEqual(state.posts.filter(({ kind, id }) => kind === 'playback' && id === 'demo-disclosure')
    .map(({ state }) => state), ['started']);
  assert.equal(state.posts.some(({ state }) => state === 'connected'), false);

  state.tick(2400, { provider: 0 });
  assert.equal(await started, true);
  assert.deepEqual(state.posts.filter(({ kind, id }) => kind === 'playback' && id === 'demo-disclosure')
    .map(({ state }) => state), ['started', 'completed']);
  assert.equal(state.posts.at(-1).state, 'connected');
  state.voice.finish();
});

for (const [id, text, first, rest] of [
  ['lost-property:5:sbs-transit:zh', '是滨海市区线。请向新捷运失物招领处报失。',
    '好的，是滨海市区线。', '您可以联系新捷运的失物招领处。'],
  ['scam-bank-first', 'Call your bank immediately. Ask them to secure your account.',
    'Call your bank immediately.', ' Ask them to secure your account.'],
  ['handoff-emergency-fallback', 'Call nine nine nine or text seven zero nine nine nine.',
    'Call 999', ' or text 70999.'],
]) test(`live speech plays before captions arrive for ${id}`, async t => {
  const state = browser(t, { offer: { sdp: 'fixture SDP', liveSpeech: true } });
  state.install('MediaRecorder', class {
    constructor() { throw new Error('Live speech should play without a verification recording'); }
  });
  const started = state.voice.start({ synthetic: true });
  await state.flush();
  state.tick(320, { provider: 0.025 });
  state.tick(2400, { provider: 0 });
  assert.equal(await started, true);
  state.heard.length = 0;
  let sequence = 0;
  function caption(delta) {
    state.peer.channel.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({
      type: 'session.output_transcript.delta', event_id: String(++sequence), delta,
    }) }));
  }

  state.voice.update({ state: 'active', liveSpeech: true, speech: { id, text } });
  state.tick(400, { provider: 0 });
  await state.flush();
  assert.ok(state.posts.some(post => post.id === id && post.kind === 'live-speech'));

  state.tick(320, { provider: 0.025 });
  await state.flush();
  assert.ok(state.heard.some(level => level > 0));
  assert.equal(state.posts.some(post => post.id === id && post.state === 'completed'), false);
  caption(first);
  caption(rest);
  state.tick(320, { provider: 0.025 });
  state.tick(2400, { provider: 0 });
  await state.flush();
  assert.deepEqual(state.posts.filter(post => post.id === id && post.kind === 'playback').map(post => post.state),
    ['started', 'completed']);
  state.voice.finish();
});

test('pending local guidance waits for settled captions and an audible item survives a short acknowledgement', async t => {
  const state = browser(t);
  await state.voice.start();
  const speech = { id: 'lost-property:3:clarify-operator', text: 'Which MRT line were you on?', deferDuringCallerTurn: true };
  state.voice.update({ state: 'active', speech, routineSpeechHeld: true });
  state.tick(600, { microphone: 0.04 });
  state.tick(680, { microphone: 0 });
  await state.flush();
  assert.equal(state.utterance, undefined);
  assert.ok(state.posts.some(({ state }) => state === 'speech_ended'));
  const corrected = { ...speech, id: 'lost-property:4:sbs-transit', text: 'You can use SBS Transit Lost & Found.' };
  state.voice.update({ state: 'active', speech: corrected, routineSpeechHeld: false });
  state.tick(40);
  assert.equal(state.utterance.text, corrected.text);
  state.voice.update({ state: 'active', speech: corrected, routineSpeechHeld: true });
  state.tick(300, { microphone: 0.04 });
  assert.equal(state.utterance.text, corrected.text);
  await state.flush();
  assert.deepEqual(state.posts.filter(({ id, state }) => id !== 'demo-disclosure' && state === 'started').map(({ id }) => id), [corrected.id]);
});

test('sends first microphone signal time even when speech detection follows synthesis completion', async t => {
  const state = browser(t);
  await state.voice.start();
  const speech = { id: 'scam-report-review-2', text: 'Is that accurate?' };
  state.voice.update({ state: 'active', speech });
  state.tick(560);
  state.tick(80, { microphone: 0.04 });
  state.utterance.onend();
  state.tick(80);
  await state.flush();
  const endIndex = state.posts.findIndex(item => item.id === speech.id && item.state === 'completed');
  const speechIndex = state.posts.findIndex(item => item.state === 'speech_started');
  assert.ok(endIndex >= 0 && speechIndex > endIndex);
  assert.equal(state.posts[endIndex].browserTimeMs - state.posts[speechIndex].browserTimeMs, 40);
});

test('remote playback survives an ordinary pause and suppresses stale sound during a sustained interruption', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(240, { provider: 0.025 });
  state.tick(1080, { provider: 0 });
  await state.flush();
  const completions = () => state.posts.filter(item => item.id === 'provider-1' && item.state === 'completed');
  assert.equal(completions().length, 0);
  state.tick(360, { provider: 0.025, microphone: 0.04 });
  assert.equal(state.audio.srcObject.gated(), false);
  state.tick(320, { microphone: 0 });
  state.tick(1280, { microphone: 0.04 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(440, { provider: 0 });
  state.tick(160, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), true);
  assert.equal(state.microphone.getAudioTracks()[0].enabled, true);
  await state.flush();
  assert.deepEqual(state.posts.filter(item => item.reason === 'local_interruption').map(item => item.id), ['provider-1']);
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-1', freshProviderStart: 2000 });
  state.tick(160);
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(320, { microphone: 0 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(280, { provider: 0 });
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-1', freshProviderStart: 2500 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(40, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), false);
  state.tick(200);
  await state.flush();
  assert.ok(state.posts.some(item => item.id === 'provider-2' && item.state === 'started'));
});

test('provider output survives a post-drain onset one sample before matching fresh evidence', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(240, { provider: 0.025 });
  state.tick(1280, { microphone: 0.04 });
  state.tick(680, { microphone: 0, provider: 0 });
  const before = state.heard.length;
  state.tick(40, { provider: 0.018 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-1', freshProviderStart: 2500 });
  state.tick(40, { provider: 0.025 });
  state.tick(1800);
  await state.flush();
  assert.equal(state.audio.srcObject.gated(), false);
  assert.equal(state.heard.slice(before).find(level => level > 0), 0.018);
  assert.ok(state.posts.some(item => item.id === 'provider-2' && item.state === 'started'));
  assert.equal(state.posts.some(item => item.state === 'playback_blocked'), false);
});

test('provider output does not start during a natural pause within caller speech', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(640, { microphone: 0.04 });
  state.tick(600, { microphone: 0 });
  state.tick(160, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(640, { microphone: 0.04 });
  await state.flush();
  assert.equal(state.posts.some(item => item.id === 'provider-1' && item.state === 'started'), false);
  assert.ok(state.posts.some(item => item.id === 'provider-gate-1' && item.state === 'provider_yield'));
});

test('failed yield and a no-op playback report produce bounded visible recovery', async (t) => {
  const state = browser(t, {
    provider_yield: new Error('Connection failed'),
    playback_blocked: { ok: true, outcome: 'unavailable' },
  });
  await state.voice.start();
  state.tick(640, { microphone: 0.04 });
  state.tick(400, { provider: 0.025 });
  await state.flush();
  state.tick(3000);
  assert.deepEqual(state.errors.filter(Boolean), []);
  state.tick(3000, { microphone: 0 });
  await state.flush();
  assert.match(state.errors.at(-1), /AI audio did not come through/);
  assert.equal(state.statuses.at(-1), 'AI audio unavailable');
  assert.equal(state.audio.srcObject.gated(), true);
  assert.equal(state.microphone.getAudioTracks()[0].enabled, true);
  assert.equal(state.utterance, undefined);
  assert.equal(state.posts.some(item => item.kind === 'playback' && item.id === 'provider-1'), false);
});

test('unclear recovery keeps unsolicited provider audio out of the repeat and drains its tail', async t => {
  const state = browser(t);
  await state.voice.start();
  state.tick(640, { microphone: 0.04 });
  state.voice.update({ state: 'active', providerSpeechHeld: true, routineSpeechHeld: true });
  state.tick(1120, { microphone: 0 });
  state.voice.update({ state: 'active', providerSpeechHeld: true });
  state.tick(400, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), true);
  const speech = {
    id: 'recovery-repeat-request', text: 'I could not make that out. Could you say it once more?',
    deferDuringCallerTurn: true, requiresHealthyInput: true, preemptProvider: true,
  };
  state.voice.update({ state: 'active', providerSpeechHeld: true, speech });
  state.tick(40);
  assert.equal(state.utterance?.text, speech.text);
  state.utterance.onend();

  state.voice.update({ state: 'active', providerSpeechHeld: false });
  state.tick(600);
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(400, { provider: 0 });
  state.tick(240, { provider: 0.02 });
  await state.flush();
  assert.equal(state.heard.find(level => level > 0), 0.02);
  assert.equal(state.heard.includes(0.025), false);
  assert.deepEqual(state.posts.filter(({ state }) => state === 'started' || state === 'completed')
    .map(({ id, state }) => [id, state]), [
    ['demo-disclosure', 'started'], ['demo-disclosure', 'completed'],
    [speech.id, 'started'], [speech.id, 'completed'], ['provider-1', 'started'],
  ]);
});

test('an approved repeat yields a provider segment already in playback while retaining its heard prefix', async t => {
  const state = browser(t);
  await state.voice.start();
  state.tick(400, { provider: 0.025 });
  const prefix = state.heard.filter(Boolean);
  assert.ok(prefix.length);
  const speech = { id: 'recovery-repeat-request', text: 'Could you say it once more?', preemptProvider: true };
  state.voice.update({ state: 'active', providerSpeechHeld: true, speech });
  state.tick(40);
  assert.equal(state.utterance?.text, speech.text);
  assert.deepEqual(state.heard.filter(Boolean), prefix);
  await state.flush();
  assert.deepEqual(state.posts.filter(({ id }) => id === speech.id || id === 'provider-1')
    .map(({ id, state }) => [id, state]), [
    ['provider-1', 'started'], ['provider-1', 'interrupted'], [speech.id, 'started'],
  ]);
});

test('native audio unavailability stays hidden while the caller excerpt is settling', async t => {
  const state = browser(t, { playback_blocked: { ok: true, outcome: 'unavailable' } });
  await state.voice.start();
  state.tick(640, { microphone: 0.04 });
  state.tick(200, { provider: 0.025 });
  state.voice.update({ state: 'active', routineSpeechHeld: true });
  state.tick(400, { microphone: 0, provider: 0 });
  state.tick(3000);
  await state.flush();
  assert.ok(state.posts.some(post => post.state === 'playback_blocked'));
  assert.deepEqual(state.errors.filter(Boolean), []);
  state.voice.update({ state: 'active', routineSpeechHeld: false });
  state.tick(40);
  assert.equal(state.statuses.at(-1), 'AI audio unavailable');
});

test('first raw caller activity suppresses pending native playback until the caller has the floor', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(200, { provider: 0.025 });
  state.tick(40, { microphone: 0.04 });
  assert.equal(state.audio.srcObject.gated(), true);
  assert.equal(state.heard.some(level => level > 0), false);
  state.tick(160);
  await state.flush();
  assert.equal(state.posts.some(item => item.id === 'provider-1' && item.state === 'started'), false);
  assert.ok(state.posts.some(item => item.id === 'provider-gate-1' && item.state === 'provider_yield'));
});

test('too-late proof leaves the burst muted, and fresh proof can recover a later reply', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(240, { provider: 0.025 });
  state.tick(1280, { microphone: 0.04 });
  state.tick(680, { microphone: 0, provider: 0 });
  state.tick(200, { provider: 0.025 });
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-1', freshProviderStart: 2500 });
  state.tick(3100);
  await state.flush();
  assert.equal(state.audio.srcObject.gated(), true);
  assert.equal(state.statuses.at(-1), 'AI audio unavailable');
  state.tick(400, { provider: 0 });
  state.tick(40, { provider: 0.018 });
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-1', freshProviderStart: 8000 });
  state.tick(240, { provider: 0.025 });
  await state.flush();
  assert.equal(state.audio.srcObject.gated(), false);
  assert.equal(state.statuses.at(-1), undefined);
  assert.ok(state.posts.some(item => item.id === 'provider-2' && item.state === 'started'));
});

test('missing output captions lead to a single local recovery while the microphone stays live', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(240, { provider: 0.025 });
  state.tick(1280, { microphone: 0.04 });
  state.tick(1200, { microphone: 0, provider: 0 });
  state.tick(1800, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), true);
  await state.flush();
  const blocked = () => state.posts.filter(item => item.state === 'playback_blocked');
  assert.deepEqual(blocked().map(item => item.id), ['provider-1']);
  state.voice.update({ state: 'active', speech: { id: 'recovery:provider-1', text: 'The AI audio did not come through.' } });
  state.tick(40);
  assert.equal(state.utterance?.text, 'The AI audio did not come through.');
  state.utterance.onend();
  state.tick(400, { provider: 0 });
  state.tick(2000, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), true);
  assert.equal(state.microphone.getAudioTracks()[0].enabled, true);
  await state.flush();
  assert.equal(blocked().length, 1);
  assert.deepEqual(state.posts.filter(item => item.id === 'provider-1' && item.kind === 'playback').map(item => item.state), ['started', 'interrupted']);
});

test('urgent local speech suppresses a stalled provider tail before and after the prompt', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(280, { provider: 0.025 });
  state.audio.dispatchEvent(new Event('waiting'));
  const speech = { id: 'urgent', text: 'Local prompt', priority: 'urgent' };
  state.voice.update({ state: 'active', speech });
  state.tick(40);
  state.audio.dispatchEvent(new Event('playing'));
  state.tick(800);
  state.voice.update({ state: 'active', speech, freshProviderSpeech: 'provider-1', freshProviderStart: 400 });
  state.tick(800);
  state.utterance.onend();
  state.tick(40);
  assert.equal(state.audio.srcObject.gated(), true);
  await state.flush();
  assert.deepEqual(state.posts.filter(item => item.id === 'provider-1').map(item => item.state), ['started', 'stalled', 'provider_yield']);
  assert.equal(state.posts.some(item => item.id === 'provider-2'), false);
  state.tick(280, { provider: 0 });
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-1', freshProviderStart: 2000 });
  state.tick(40, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), false);
});

test('provider output that begins while the caller already has the floor stays unheard', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(640, { microphone: 0.04 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(7800, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), true);
  await state.flush();
  assert.deepEqual(state.posts.filter(item => item.state === 'provider_yield').map(item => item.id), ['provider-gate-1']);
  assert.equal(state.posts.some(item => item.id === 'provider-1'), false);
  state.tick(400, { microphone: 0 });
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(280, { provider: 0 });
  state.voice.update({ state: 'active', freshProviderSpeech: 'provider-gate-1', freshProviderStart: 9000 });
  state.tick(40, { provider: 0.025 });
  assert.equal(state.audio.srcObject.gated(), false);
  assert.equal(state.microphone.getAudioTracks()[0].enabled, true);
  state.tick(200);
  await state.flush();
  assert.ok(state.posts.some(item => item.id === 'provider-1' && item.state === 'started'));
});

test('provider command failure does not begin recovery speech while the caller is still talking', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.tick(240, { provider: 0.025 });
  state.tick(1280, { microphone: 0.04 });
  state.voice.update({ state: 'active', failedProviderYield: 'provider-1' });
  state.tick(3000);
  await state.flush();
  assert.equal(state.posts.some(item => item.state === 'playback_blocked'), false);
  state.tick(320, { microphone: 0 });
  await state.flush();
  assert.ok(state.posts.some(item => item.id === 'provider-1' && item.state === 'playback_blocked'));
  assert.equal(state.audio.srcObject.gated(), true);
  assert.equal(state.microphone.getAudioTracks()[0].enabled, true);
});

test('a provider waiting event does not block the urgent local fallback', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.audio.dispatchEvent(new Event('waiting'));
  state.voice.update({ state: 'active', providerState: 'closed', speech: { id: 'fallback', text: 'Call emergency services.', priority: 'urgent' } });
  state.tick(40);
  assert.equal(state.utterance?.text, 'Call emergency services.');
  state.utterance.onend();
  await state.flush();
  assert.deepEqual(state.posts.filter(item => item.id === 'fallback').map(item => item.state), ['started', 'completed']);
});

test('closing the provider preserves the caller audio track and stops it at call end', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.voice.update({ state: 'active', providerState: 'closing', handoff: { status: 'connecting' } });
  await state.flush();
  assert.equal(state.peer.track, null);
  assert.ok(state.posts.some(item => item.state === 'provider_detached'));
  state.peer.channel.dispatchEvent(new Event('close'));
  assert.equal(state.voice.active(), true);
  assert.equal(state.microphone.getAudioTracks()[0].stopped, undefined);
  state.voice.update({ state: 'active', providerState: 'closed', handoff: { status: 'connected' } });
  assert.equal(state.peer.closed, true);
  assert.equal(state.voice.microphone(), state.microphone);
  state.voice.update({ state: 'review' });
  assert.equal(state.microphone.getAudioTracks()[0].stopped, true);
});

test('nonurgent application speech waits for caller activity, including before the speech-start report', async (t) => {
  const state = browser(t);
  await state.voice.start();
  state.voice.update({ state: 'active', speech: { id: 'question', text: 'Which line was it?' } });
  state.tick(80, { microphone: 0.04 });
  assert.equal(state.utterance, undefined);
  state.tick(1200);
  assert.equal(state.utterance, undefined);
  state.tick(320, { microphone: 0 });
  assert.equal(state.utterance?.text, 'Which line was it?');
});

test('a fully spoken application response suppresses the stale native warning for the same caller turn', async (t) => {
  for (const [id, title] of [
    ['scam-report-review-1', 'Please check this report draft.'],
    ['scam-report-ready-1', 'Your reviewed report draft is ready.'],
    ['lost-property:4:sbs-transit', 'You can use SBS Transit Lost & Found.'],
  ]) {
    await t.test(id, async (t) => {
      const state = browser(t, { playback_blocked: { ok: true, outcome: 'unavailable' } });
      await state.voice.start();
      state.tick(640, { microphone: 0.04 });
      state.tick(200, { provider: 0.025 });
      state.tick(400, { microphone: 0, provider: 0 });
      state.voice.update({ state: 'active', speech: { id, text: title, deferDuringCallerTurn: true } });
      state.tick(40);
      assert.equal(state.utterance.text, title);
      state.tick(2000);
      state.utterance.onend();
      state.voice.update({ state: 'active' });
      state.tick(3000);
      await state.flush();

      assert.ok(state.posts.some(post => post.id === id && post.state === 'completed'));
      assert.ok(state.posts.some(post => post.state === 'provider_yield'));
      assert.equal(state.posts.some(post => post.state === 'playback_blocked'), false);
      assert.deepEqual(state.errors.filter(Boolean), []);
      assert.equal(state.microphone.getAudioTracks()[0].enabled, true);
    });
  }
});

test('counts browser guidance as missing from replay only after audible start', async t => {
  for (const [name, speechAudio, capture, result, expected] of [
    ['unavailable recordable synthesis', async () => { throw new Error('No recordable voice'); }, true, 'started', true],
    ['invalid recordable audio', async () => new ArrayBuffer(0), true, 'started', true],
    ['error after browser speech starts', async () => new ArrayBuffer(0), true, 'error after start', true],
    ['error without browser speech start', async () => new ArrayBuffer(0), true, 'error', undefined],
    ['browser speech throws synchronously', async () => new ArrayBuffer(0), true, 'throw', undefined],
    ['held browser speech never starts after cancellation', async () => new ArrayBuffer(0), true, 'cancelled', undefined],
    ['browser speech held throughout', async () => new ArrayBuffer(0), true, 'held', undefined],
    ['delayed start after capture ends', async () => new ArrayBuffer(0), true, 'after cutoff', undefined],
    ['browser speech with no active recording', async () => new ArrayBuffer(0), false, 'started', undefined],
    ['recordable PCM', async () => new ArrayBuffer(16), true, 'buffer', undefined],
  ]) {
    await t.test(name, async t => {
      const state = browser(t, {}, { speechAudio, capture, deferBrowserStart: true, browserSpeakError: result === 'throw' });
      await state.voice.start();
      const speech = { id: 'review', text: 'Please check the draft.', deferDuringCallerTurn: true };
      state.voice.update({ state: 'active', speech, routineSpeechHeld: result === 'held' });
      await state.flush();
      state.tick(40);
      await state.flush();
      const events = () => state.posts.filter(item => item.id === speech.id);
      assert.equal(Boolean(state.utterance), !['buffer', 'held', 'throw'].includes(result));
      assert.equal(events().some(item => item.state === 'started'), result === 'buffer');
      if (result === 'after cutoff') state.voice.finishReplay();
      if (result === 'cancelled') {
        const cancelled = state.utterance;
        state.voice.update({ state: 'active', speech, routineSpeechHeld: true });
        cancelled.onstart();
        assert.equal(state.utterance, undefined);
      }
      if (['started', 'error after start', 'after cutoff'].includes(result)) state.utterance.onstart();
      if (result.startsWith('error')) state.utterance.onerror();
      await state.flush();
      assert.equal(events().find(item => item.state === 'started')?.unrecorded, expected);
      assert.equal(events().some(item => item.state === 'stalled'), result === 'throw' || result.startsWith('error'));
      if (result === 'cancelled') assert.deepEqual(events(), []);
      assert.equal(state.voice.active(), true);
      state.voice.finish();
    });
  }
});


test('the recording carries the missing audio signal even if its playback start report fails', async t => {
  const state = browser(t, {
    review: new Error('Network unavailable'),
  }, { speechAudio: async () => new ArrayBuffer(0) });
  await state.voice.start();
  state.voice.update({ state: 'active', speech: { id: 'review', text: 'Please check the draft.' } });
  await state.flush();
  state.tick(40);
  assert.equal(state.utterance.text, 'Please check the draft.');
  state.voice.hangup();
  state.voice.hangup();
  await state.flush();
  assert.equal(state.uploads.length, 1);
  const body = await state.uploads[0].arrayBuffer();
  const metadataLength = new DataView(body).getUint32(0, true);
  const metadata = JSON.parse(new TextDecoder().decode(body.slice(4, 4 + metadataLength)));
  assert.equal(metadata.missingApplicationAudio, true);
  assert.deepEqual(metadata.caller, [[0, 10]]);
  assert.deepEqual(metadata.provider, [[10, 20]]);
});

test('hangup immediately stops microphone and audio while ordered posts drain, then closes the peer', async t => {
  const timeouts = new Map();
  const timeout = AbortSignal.timeout;
  t.mock.method(AbortSignal, 'timeout', ms => {
    if (ms !== 750 && ms !== 2500) return timeout(ms);
    const controller = new AbortController();
    timeouts.set(ms, controller);
    return controller.signal;
  });
  const stalled = signal => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const state = browser(t, { muted: stalled, hangup: stalled }, { speechAudio: async () => new ArrayBuffer(0) });
  await state.voice.start();
  const [track] = state.microphone.getAudioTracks();
  state.tick(40);
  state.voice.setMuted(true);
  await state.flush();

  state.voice.hangup();
  state.voice.setMuted(false);
  assert.equal(state.voice.active(), false);
  assert.equal(track.stopped, true);
  assert.equal(track.enabled, false);
  assert.equal(state.audio.paused, true);
  assert.equal(state.posts.at(-1).state, 'muted');
  assert.equal(state.uploads.length, 0);
  timeouts.get(750).abort();
  await state.flush();
  assert.equal(state.posts.at(-1).route, 'hangup');
  assert.equal(state.uploads.length, 0);
  timeouts.get(2500).abort();
  await state.flush();
  assert.equal(state.peer.closed, true);
  assert.equal(track.enabled, false);
  assert.equal(state.posts.some(({ state }) => state === 'unmuted'), false);
});

test('hangup drains measured native playback for both scenario and manual calls', async t => {
  for (const synthetic of [true, false]) {
    await t.test(synthetic ? 'hangup from scenario completion' : 'manual hangup', async t => {
      const report = Promise.withResolvers();
      const state = browser(t, { 'demo-disclosure': { ok: true }, completed: () => report.promise }, {
        onScenarioOutput(item) {
          if (item.channel === 'native' && item.state === 'ended') state.voice.hangup();
        },
      });
      await state.voice.start({ synthetic });
      state.tick(440, { provider: 0.025 });
      state.tick(2320, { provider: 0 });
      if (!synthetic) state.voice.hangup();
      await state.flush();
      const sequence = () => state.posts.filter(({ id, route }) => id === 'provider-1' || route === 'hangup')
        .map(({ state, route }) => state ?? route);
      assert.deepEqual(sequence(), ['started', 'completed']);
      report.resolve();
      await state.flush();
      assert.deepEqual(sequence(), ['started', 'completed', 'hangup']);
    });
  }
});

test('a scheduled caller clip mutes ongoing provider speech at launch, before microphone sampling', async t => {
  const state = browser(t);
  const context = new AudioContext();
  context.destination = {};
  context.decodeAudioData = async () => ({ duration: 5 });
  let source;
  context.createBufferSource = () => source = { connect() {}, disconnect() {}, start() {} };
  t.mock.method(globalThis, 'fetch', async () => new Response('clip'));
  await state.voice.start({ synthetic: true, audioContext: context });
  state.tick(720, { provider: 0.025 });
  assert(state.heard.at(-1) > 0);
  const clip = state.voice.playScenarioClip('caller');
  await state.flush();
  assert.equal(state.audio.srcObject.gated(), true);
  state.tick(1280);
  await state.flush();
  assert.deepEqual(state.posts.filter(item => item.reason === 'local_interruption').map(item => item.id), ['provider-1']);
  source.onended();
  await clip;
  state.voice.finish();
});

test('pre-handoff caller clips record actual audio context boundaries for replay', async t => {
  const state = browser(t, {}, { speechAudio: async () => new ArrayBuffer(0) });
  const context = new AudioContext();
  let source;
  context.createBufferSource = () => source = { connect() {}, disconnect() {}, start() {} };
  context.decodeAudioData = async () => ({ duration: 5 });
  t.mock.method(globalThis, 'fetch', async () => new Response('clip'));
  await state.voice.start({ synthetic: true, audioContext: context });
  Object.defineProperty(context, 'currentTime', { value: 0.003, writable: true });
  const clip = state.voice.playScenarioClip('caller');
  await state.flush();
  context.currentTime = 0.009;
  source.onended();
  await clip;
  context.currentTime = 0.04;
  state.voice.hangup();
  await state.flush();
  const body = Buffer.from(await state.uploads[0].arrayBuffer());
  const metadata = JSON.parse(body.toString('utf8', 4, 4 + body.readUInt32LE(0)));
  assert.deepEqual(metadata.local, [['caller-clip:1', 3, 9]]);
});

test('hangup exposes the recorded WAV before confirmation and uploads the same samples afterwards', async t => {
  const confirmation = Promise.withResolvers();
  const upload = Promise.withResolvers();
  const recordings = [];
  const uploads = [];
  const state = browser(t, { hangup: () => confirmation.promise }, {
    speechAudio: async () => new ArrayBuffer(0),
    replayTransport: () => ({
      local: (wav, summary) => recordings.push({ wav, summary }),
      upload(body) {
        uploads.push(body);
        return upload.promise;
      },
    }),
  });
  await state.voice.start();
  state.tick(40);
  state.voice.hangup();
  await state.flush();
  assert.equal(recordings.length, 1);
  assert.equal(uploads.length, 0);
  const { wav, summary } = recordings[0];
  assert.equal(wav.type, 'audio/wav');
  const audio = Buffer.from(await wav.arrayBuffer());
  assert.equal(audio.toString('ascii', 0, 4), 'RIFF');
  assert.equal(audio.readInt16LE(44), 500);
  confirmation.resolve();
  await state.flush();
  assert.equal(uploads.length, 1);
  const body = Buffer.from(await uploads[0].arrayBuffer());
  const offset = 4 + body.readUInt32LE(0);
  const metadata = JSON.parse(body.toString('utf8', 4, offset));
  assert.deepEqual(body.subarray(offset), audio);
  assert.equal(summary.durationMs, 40);
  assert.deepEqual(summary.waveform, metadata.waveform);
  upload.resolve();
  await state.flush();
  assert.equal(recordings.length, 1);
});

test('handoff does not publish a recording until the caller cutoff is confirmed', async t => {
  for (const accepted of [false, true]) {
    await t.test(accepted ? 'accepted' : 'rejected', async t => {
      const cutoff = Promise.withResolvers();
      const local = t.mock.fn();
      const upload = t.mock.fn();
      const state = browser(t, {}, {
        capture: true, replayTransport: () => ({ local, upload }),
      });
      await state.voice.start();
      state.tick(40);
      state.voice.finishReplay(cutoff.promise);
      await state.flush();
      assert.equal(local.mock.callCount(), 0);
      assert.equal(upload.mock.callCount(), 0);
      if (accepted) cutoff.resolve();
      else cutoff.reject(new Error('Cutoff cancelled'));
      await state.flush();
      assert.equal(local.mock.callCount(), 1);
      assert.equal(Boolean(local.mock.calls[0].arguments[0]), accepted);
      assert.equal(upload.mock.callCount(), Number(accepted));
      state.voice.finish();
    });
  }
});

test('clearing the session during hangup drops the pending recording locally and remotely', async t => {
  const local = t.mock.fn();
  const upload = t.mock.fn();
  const state = browser(t, {}, {
    speechAudio: async () => new ArrayBuffer(0),
    replayTransport: () => ({ local, upload }),
  });
  await state.voice.start();
  state.tick(40);
  state.voice.hangup();
  state.voice.finish();
  await state.flush();
  assert.equal(local.mock.callCount(), 0);
  assert.equal(upload.mock.callCount(), 0);
});
