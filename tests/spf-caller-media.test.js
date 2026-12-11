import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpfCallerVoice } from '../public/spf-voice.js';

function browser(t, outcomes = {}) {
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
    async resume() {}
    async close() {}
    createMediaStreamSource(stream) { return node(() => levels[stream.tracks[0].source]); }
    createAnalyser() {
      return { getFloatTimeDomainData(values) { values.fill(this.input.level()); } };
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
  install('SpeechSynthesisUtterance', class { constructor(text) { this.text = text; } });
  install('speechSynthesis', {
    getVoices: () => [{ localService: true, lang: 'en-SG' }],
    speak(item) { utterance = item; item.onstart(); },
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
    async request(route, body) {
      posts.push({ route, ...body });
      if (outcomes[body.state] instanceof Error) throw outcomes[body.state];
      return outcomes[body.state] ?? { sdp: 'fixture SDP', outcome: body.state === 'provider_yield' ? 'requested' : 'scheduled' };
    },
    remoteAudio: audio, disclosureAudio: new Audio(),
    onStatus: value => statuses.push(value), onError: value => errors.push(value),
  });
  return {
    voice, audio, errors, statuses, posts, levels, microphone, heard,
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
  // The delayed stream starts from the original early sample, not the later burst.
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
