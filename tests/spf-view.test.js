import assert from 'node:assert/strict';
import test from 'node:test';
import { scenarioScripts } from '../public/spf-scenario-scripts.js';
import { SPF_SCENARIOS } from '../public/spf-scenarios.js';

const id = 'a'.repeat(24);
const credentials = { id, operatorToken: 'b'.repeat(64), callerToken: 'c'.repeat(64) };
const flush = () => new Promise(resolve => setImmediate(resolve));

function browserFixture(t, { saved = null, media } = {}) {
  class Element extends EventTarget {
    children = [];
    dataset = {};
    attributes = new Map();
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    closest() { return null; }
    getBoundingClientRect() { return { top: 0, bottom: 10, width: 10, height: 10 }; }
    focus(options) { document.activeElement = this; this.focusOptions = options; }
    querySelectorAll(selector) {
      assert.equal(selector, '[data-dashboard-focus]');
      return this.children.flatMap(child => child instanceof Element
        ? [...(child.dataset.dashboardFocus ? [child] : []), ...child.querySelectorAll(selector)] : []);
    }
    after() {}
    close() {}
    pause() {}
    setAttribute(name, value) { this.attributes.set(name, value); }
    click() { this.dispatchEvent(new Event('click')); }
  }
  const elements = new Map();
  const document = Object.assign(new EventTarget(), {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element());
      return elements.get(id);
    },
    createElement() { return new Element(); },
  });
  class Stream extends EventTarget {
    static opened = [];
    constructor(url) {
      super();
      this.role = url.endsWith(credentials.operatorToken) ? 'operator' : 'caller';
      Stream.opened.push(this);
    }
    static get current() { return Stream.opened.at(-1); }
    close() { this.closed = true; }
    emit(type, payload) {
      if (!this.closed) this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(payload) }));
    }
    static broadcast(role, type, payload) {
      for (const stream of Stream.opened) {
        if (stream.role === role) stream.emit(type, payload);
      }
    }
  }
  const browser = new EventTarget();
  const bindings = {
    document,
    window: browser,
    location: { pathname: '/spf' },
    sessionStorage: { getItem: () => JSON.stringify(saved), setItem() {}, removeItem() {} },
    AudioContext: class {
      async resume() {}
      async close() {}
    },
    addEventListener: browser.addEventListener.bind(browser),
    EventSource: Stream,
    ResizeObserver: class { observe() {} },
    ...media,
  };
  for (const [name, value] of Object.entries(bindings)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { configurable: true, value });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  t.mock.method(globalThis, 'setInterval', () => {});
  return { document, Stream };
}

test('home offers each scenario and waits for a selection before starting a session', async t => {
  const { document } = browserFixture(t);
  const get = id => document.getElementById(id);
  const starts = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/spf/sessions') {
      starts.push(options);
      return { ok: true, json: async () => ({ ...credentials, snapshot: { id, state: 'ready' } }) };
    }
    assert.ok(url.endsWith('/basemap'));
    return { ok: true, json: async () => ({}) };
  });

  await import('../public/spf-client.js?scenario-home');
  assert.deepEqual(get('home-scenario-options').children.map(button => button.textContent),
    SPF_SCENARIOS.map(scenario => scenario.title));
  assert.equal(get('setup').hidden, false);
  assert.equal(get('scenario-launcher').hidden, true);
  assert.equal(starts.length, 0);
});

test('microphone calls bring a resolved alighting station into the operator map', async t => {
  let draw;
  const { document, Stream } = browserFixture(t, {
    saved: credentials, media: { requestAnimationFrame(callback) { draw = callback; return 1; } },
  });
  const tiles = document.getElementById('spf-map-tiles');
  Object.assign(tiles, { clientWidth: 672, clientHeight: 255 });
  const snapshot = { id, state: 'active' };
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/basemap')) return new Promise(() => {});
    return { ok: true, json: async () => snapshot };
  });
  await import('../public/spf-client.js?microphone-map');
  await flush();
  const location = { id: 'mrtAlightingStation', label: 'Bugis MRT', precision: 'point',
    latitude: 1.29991437, longitude: 103.8565619 };
  Stream.current.emit('snapshot', { ...snapshot, details: [{ label: 'MRT', value: 'Downtown Line',
    rows: [{ label: 'Alighting station', value: 'Bugis station', location }] }] });
  const pin = tiles.children[0].children[0];
  Object.assign(pin, { style: {}, classList: { toggle() {} } });
  draw();
  assert.equal(pin.textContent, 'Bugis MRT · Alighting station');
  assert.equal(pin.hidden, false);
});

test('late dashboard translations retain keyboard focus on evidence and source links', async t => {
  const { document, Stream } = browserFixture(t, { saved: credentials });
  const get = id => document.getElementById(id);
  const detail = { label: 'Contact', value: 'Translating…', evidence: [{ eventId: 'caller' }] };
  const step = { title: 'Report', text: 'Translating…', officialSource: { label: 'Guide', url: 'https://example.org/' } };
  const snapshot = { id, state: 'active', details: [detail], nextSteps: [step],
    transcript: [{ eventId: 'caller', speaker: 'caller', text: 'பணம்', offsetMs: 100 }] };
  t.mock.method(globalThis, 'fetch', async url => ({ ok: true, json: async () => url.endsWith('/basemap') ? {} : snapshot }));
  await import('../public/spf-client.js?late-dashboard');
  await flush();
  const evidence = () => get('details').querySelectorAll('[data-dashboard-focus]')[0];
  evidence().focus();
  detail.value = 'Money';
  Stream.current.emit('snapshot', snapshot);
  assert.equal(document.activeElement, evidence());
  assert.equal(document.activeElement.textContent, 'Money');
  assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
  const source = () => get('next-steps').querySelectorAll('[data-dashboard-focus]')[1];
  source().focus();
  step.text = 'File a report.';
  Stream.current.emit('snapshot', snapshot);
  assert.equal(document.activeElement, source());
  assert.equal(document.activeElement.href, step.officialSource.url);
});

test('built-in view controls preserve live handoff audio and allow switching before answer or after disconnect', async t => {
  const { document, Stream } = browserFixture(t, { saved: credentials });
  const transferId = 'demo-transfer';
  let snapshot = { id, state: 'active', handoff: { transferId, status: 'waiting' } };
  let answerRequested = false;
  let rejectAnswer;
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/basemap')) return { ok: true, json: async () => ({ key: 'test-browser-basemap-key' }) };
    if (url.endsWith('/handoff/answer')) {
      answerRequested = true;
      return new Promise((resolve, reject) => { rejectAnswer = reject; });
    }
    return { ok: true, json: async () => snapshot };
  });

  const { getRole } = await import('../public/spf-client.js');
  const callerView = document.getElementById('caller-view');
  const operatorView = document.getElementById('operator-view');
  await flush();
  assert.equal(callerView.disabled, false);
  callerView.click();
  await flush();
  assert.equal(getRole(), 'caller');
  assert.equal(operatorView.disabled, false);
  operatorView.click();
  await flush();
  assert.equal(getRole(), 'operator');

  const cards = document.getElementById('overview').children;
  assert.deepEqual(cards.map(card => card.children.map(child => child.textContent)), [
    ['Human handoff', 'Operator requested'],
    ['Urgency', 'Assessing'],
    ['Intent', 'Triaging…'],
    ['Call status', 'Connected'],
  ]);
  const primary = { label: 'Official report', url: 'https://invalid.example/report' };
  const secondary = { label: 'Reporting guide', url: 'https://invalid.example/guide' };
  snapshot = { ...snapshot, nextSteps: [{
    title: 'File a report', text: 'Visit the reporting site.', officialSource: primary, sources: [primary, secondary],
  }] };
  Stream.current.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify(snapshot) }));
  const [step] = document.getElementById('next-steps').children;
  const [label, value] = step.children;
  assert.equal(label.textContent, 'File a report');
  const [instruction, references] = value.children;
  assert.equal(instruction.textContent, 'Visit the reporting site.');
  assert.deepEqual(references.children.map(link => [link.textContent, link.attributes.get('aria-label'), link.href]), [
    ['1', `Reference 1, ${primary.label}`, primary.url], ['2', `Reference 2, ${secondary.label}`, secondary.url],
  ]);
  const tooltip = document.getElementById('reference-tooltip');
  tooltip.style = {};
  tooltip.getBoundingClientRect = () => ({ width: 100, height: 24 });
  window.innerWidth = 1440;
  const [firstReference, secondReference] = references.children;
  firstReference.getBoundingClientRect = secondReference.getBoundingClientRect = () => ({ left: 300, top: 200, bottom: 222, width: 22 });
  firstReference.dispatchEvent(new Event('pointerenter'));
  assert.equal(tooltip.textContent, primary.label);
  assert.equal(tooltip.hidden, false);
  firstReference.dispatchEvent(new Event('pointerleave'));
  assert.equal(tooltip.hidden, true);
  secondReference.dispatchEvent(new Event('focus'));
  assert.equal(tooltip.textContent, secondary.label);
  assert.equal(tooltip.hidden, false);
  document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' }));
  assert.equal(tooltip.hidden, true);

  const answer = document.getElementById('handoff-actions').children.find(node => node.textContent === 'Answer call');
  answer.click();
  assert.equal(answerRequested, true);
  assert.equal(callerView.disabled, true);
  callerView.click();
  assert.equal(getRole(), 'operator');
  rejectAnswer(new Error('Answer unavailable'));
  await flush();
  assert.equal(callerView.disabled, false);

  for (const state of ['connecting', 'connected', 'disconnected']) {
    const isLive = state !== 'disconnected';
    snapshot = { ...snapshot, handoff: { ...snapshot.handoff, status: state } };
    Stream.current.dispatchEvent(new MessageEvent('snapshot', { data: JSON.stringify(snapshot) }));
    assert.equal(document.getElementById('overview').children[0].children[1].textContent, {
      connecting: 'Connecting operator', connected: 'Operator connected', disconnected: 'Disconnected',
    }[state]);
    assert.equal(callerView.disabled, isLive, state);
    callerView.click();
    assert.equal(getRole(), isLive ? 'operator' : 'caller', state);
  }
  await flush();
  operatorView.click();
  await flush();
  Stream.current.emit('snapshot', { ...snapshot, state: 'review', reason: 'hangup',
    handoff: { transferId, status: 'completed', connectedOffsetMs: 45283, simulated: true } });
  assert.equal(document.getElementById('overview').children[0].children[1].textContent, 'Handoff completed');
});

for (const view of ['caller', 'operator']) {
  test(`switching to the ${view} view keeps both automatic handoff peers subscribed`, async t => {
    const scenario = { id: 'neighbour-turns-urgent', status: 'playing' };
    const transferId = 'demo-scripted-transfer';
    let handoff = { transferId, priority: 'urgent', status: 'waiting' };
    const snapshot = role => ({
      id, state: 'active', scenario, handoff,
      ...(role === 'operator' ? { intent: 'Operator-only details' } : { muted: true }),
    });
    const receivedDescriptions = [];
    const notice = Promise.withResolvers();
    const script = scenarioScripts[scenario.id];
    const originalSteps = script.steps;
    script.steps = [{
      until: ({ snapshot }) => snapshot?.handoff.status === 'waiting',
      run: async ({ answer }) => {
        await notice.promise;
        await answer();
      },
    }, {
      expect: 'connected audio',
      until: ({ snapshot }) => snapshot?.handoff.status === 'connected',
    }];
    t.after(() => { script.steps = originalSteps; notice.resolve(); });

    class Track extends EventTarget {
      readyState = 'live';
      clone() { return new Track(); }
      stop() {}
    }
    class MediaStream {
      tracks = [new Track()];
      addTrack(track) { this.tracks.push(track); }
      getAudioTracks() { return this.tracks; }
      getTracks() { return this.tracks; }
    }
    class Peer extends EventTarget {
      iceGatheringState = 'complete';
      addTrack() {}
      async createOffer() { return { type: 'offer', sdp: 'v=0 offer' }; }
      async createAnswer() { return { type: 'answer', sdp: 'v=0 answer' }; }
      async setLocalDescription(description) { this.localDescription = description; }
      async setRemoteDescription(description) {
        this.remoteDescription = description;
        receivedDescriptions.push(description.type);
      }
      close() {}
    }
    const { document, Stream } = browserFixture(t, { media: { RTCPeerConnection: Peer, MediaStream } });
    const response = body => ({ ok: true, json: async () => body });
    const signals = [];
    const callerGet = Promise.withResolvers();
    let holdCallerGet = false;
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      if (url === '/api/spf/sessions') return response({ ...credentials, snapshot: snapshot('operator') });
      const role = options?.headers.Authorization.endsWith(credentials.operatorToken) ? 'operator' : 'caller';
      if (url.endsWith('/basemap')) return response({});
      if (url.endsWith('/handoff/answer')) {
        assert.equal(role, 'operator');
        assert.deepEqual(JSON.parse(options.body), { transferId, simulated: true });
        handoff = { ...handoff, status: 'connecting' };
        for (const role of ['operator', 'caller']) Stream.broadcast(role, 'snapshot', snapshot(role));
        return response({});
      }
      if (url.endsWith('/handoff/signal')) {
        const signal = JSON.parse(options.body);
        signals.push([role, signal.description.type]);
        Stream.broadcast(role === 'operator' ? 'caller' : 'operator', 'spf-handoff-signal', signal);
        return response({});
      }
      if (url.endsWith('/reset')) {
        assert.equal(role, 'operator');
        Stream.broadcast('caller', 'reset');
        Stream.broadcast('operator', 'reset');
        return response({});
      }
      assert.equal(role, 'caller');
      if (holdCallerGet) return callerGet.promise;
      return response(snapshot(role));
    });
    const { getRole, callerVoice } = await import(`../public/spf-client.js?scripted-handoff-${view}`);
    const optionList = view === 'caller' ? 'home-scenario-options' : 'scenario-options';
    const option = document.getElementById(optionList).children.find(button => button.dataset.scenarioId === scenario.id);
    t.mock.method(callerVoice, 'start', async () => true);
    t.mock.method(callerVoice, 'active', () => true);
    t.mock.method(callerVoice, 'microphone', () => new MediaStream());
    t.mock.method(callerVoice, 'scenarioOperatorMicrophone', () => new MediaStream());
    let presented;
    document.addEventListener('spf-snapshot', ({ detail }) => { presented = detail; });
    try {
      option.click();
      await flush();
      const roles = ['operator', 'caller'];
      const initialStreams = [...Stream.opened];
      for (const role of roles) Stream.broadcast(role, 'snapshot', snapshot(role));
      assert.equal(document.getElementById('handoff-actions').children.length, 0);

      if (view === 'operator') {
        document.getElementById('caller-view').click();
        await flush();
        assert.equal(getRole(), 'caller');
      }
      holdCallerGet = true;
      document.getElementById(view + '-view').click();
      notice.resolve();
      await flush();

      assert.deepEqual(signals, [['operator', 'offer'], ['caller', 'answer']]);
      assert.deepEqual(receivedDescriptions, ['offer', 'answer']);
      assert.equal(getRole(), view);
      assert.equal(Stream.opened.length, initialStreams.length);
      assert.deepEqual(initialStreams.map(stream => stream.role), roles);
      assert.ok(initialStreams.every(stream => !stream.closed));
      assert.equal(document.getElementById('operator').hidden, view !== 'operator');
      assert.equal(document.getElementById('caller').hidden, view !== 'caller');
      assert.deepEqual(presented, snapshot(view));
      document.getElementById(view === 'operator' ? 'caller-view' : 'operator-view').click();
      assert.equal(getRole(), view, 'the connecting handoff still locks the view');
    } finally {
      document.getElementById('scenario-reset').click();
      callerGet.resolve(response(snapshot('caller')));
      await flush();
    }
    assert.ok(Stream.opened.every(stream => stream.closed));
    assert.equal(document.getElementById('views').hidden, true);
    if (view === 'caller') {
      assert.equal(document.getElementById('error').textContent, 'The dashboard reset this demo session.');
    }
  });
}

test('the unclear scenario offers Answer only after the notice and requests an operator mic only on click', async t => {
  const scenario = { id: 'unclear-call', status: 'playing' };
  const handoff = { transferId: 'ordinary-transfer', priority: 'ordinary', status: 'waiting' };
  const snapshot = { id, state: 'active', scenario, handoff };
  const requests = [];
  const getUserMedia = t.mock.fn(async () => { throw new Error('Permission denied'); });
  const { document, Stream } = browserFixture(t, { media: { navigator: { mediaDevices: { getUserMedia } } } });
  const response = body => ({ ok: true, json: async () => body });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url === '/api/spf/sessions') return response({ ...credentials, snapshot });
    if (url.includes('/handoff/')) requests.push([url.split('/').at(-1), JSON.parse(options.body)]);
    return response({});
  });
  const { callerVoice } = await import('../public/spf-client.js?ordinary-answer');
  t.mock.method(callerVoice, 'start', async () => true);
  t.mock.method(callerVoice, 'active', () => true);
  t.mock.method(callerVoice, 'playScenarioClip', async () => 1000);
  document.getElementById('home-scenario-options').children.find(button => button.dataset.scenarioId === scenario.id).click();
  await flush();
  const actions = document.getElementById('handoff-actions');
  assert.equal(actions.hidden, true);
  scenario.status = 'completed';
  Stream.broadcast('operator', 'snapshot', snapshot);
  assert.equal(actions.hidden, false);
  assert.equal(actions.children[0].textContent, 'Answer call');
  assert.equal(getUserMedia.mock.callCount(), 0);
  assert.deepEqual(requests, []);
  actions.children[0].click();
  await flush();
  assert.equal(getUserMedia.mock.callCount(), 1);
  assert.deepEqual(requests, [
    ['answer', { transferId: handoff.transferId }],
    ['diagnostic', { transferId: handoff.transferId, step: 'operator_audio_requested' }],
    ['diagnostic', { transferId: handoff.transferId, step: 'operator_setup_failed', errorName: 'Error' }],
    ['media', { transferId: handoff.transferId, state: 'failed' }],
  ]);
  document.getElementById('scenario-reset').click();
  await flush();
});

test('operator can answer once with factual details while late handoff context changes independently', async t => {
  const { document, Stream } = browserFixture(t, { saved: credentials });
  const get = id => document.getElementById(id);
  const snapshot = {
    id, state: 'active', urgency: 'urgent',
    handoff: { transferId: 'urgent-transfer', priority: 'urgent', status: 'waiting', requestedAfterSequence: 1 },
    details: [{ label: 'Location', value: 'Toa Payoh', evidence: [{ eventId: 'first' }] }],
    transcript: [
      { speaker: 'caller', sequence: 1, eventId: 'first', text: 'I am in Toa Payoh.', offsetMs: 100 },
      { speaker: 'caller', sequence: 2, eventId: 'second', text: 'Saya di dalam.', offsetMs: 3400 },
    ],
    translations: { second: { language: 'ms', status: 'pending' } },
  };
  let answers = 0;
  const pending = Promise.withResolvers();
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/handoff/answer')) {
      answers++;
      return pending.promise;
    }
    return { ok: true, json: async () => url.endsWith('/basemap') ? {} : snapshot };
  });
  await import('../public/spf-client.js?handoff-context');
  await flush();
  const send = () => Stream.current.emit('snapshot', snapshot);
  const context = () => get('context').querySelectorAll('[data-dashboard-focus]');
  const answer = get('handoff-actions').children[0];
  const location = get('details').children[0];
  answer.focus();
  snapshot.translations.second = { language: 'ms', status: 'ready', english: 'I am inside.' };
  snapshot.observations = { second: 'Long pause' };
  send();
  assert.equal(document.activeElement, answer);
  assert.equal(get('handoff-actions').children[0], answer);
  assert.deepEqual(context().map(node => node.textContent), ['Malay · switched from English', 'Caller took a long pause mid-turn.']);
  context()[0].focus();
  snapshot.translations.second = { language: 'ms', status: 'unavailable' };
  delete snapshot.observations;
  send();
  assert.deepEqual(context().map(node => node.textContent), ['English · observed']);
  assert.equal(document.activeElement, context()[0]);
  assert.deepEqual(document.activeElement.focusOptions, { preventScroll: true });
  assert.equal(get('details').children[0], location);
  assert.equal(get('overview').children[1].children[1].textContent, 'urgent');
  answer.click();
  send();
  assert.equal(answers, 1);
  pending.reject(new Error('Transfer unavailable'));
  await flush();
  Stream.current.emit('reset', {});
  assert.equal(get('context').hidden, true);
  assert.deepEqual(context(), []);
});
