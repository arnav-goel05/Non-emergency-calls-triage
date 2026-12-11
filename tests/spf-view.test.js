import assert from 'node:assert/strict';
import test from 'node:test';

const id = 'a'.repeat(24);
const credentials = { id, operatorToken: 'b'.repeat(64), callerToken: 'c'.repeat(64) };
const flush = () => new Promise(resolve => setImmediate(resolve));

function browserFixture(t, { saved = null } = {}) {
  class Element extends EventTarget {
    children = [];
    dataset = {};
    attributes = new Map();
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    after() {}
    close() {}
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
    listeners = [];
    constructor() {
      super();
      Stream.opened.push(this);
    }
    static get current() { return Stream.opened.at(-1); }
    addEventListener(type, callback) {
      this.listeners.push(type);
      super.addEventListener(type, callback);
    }
    close() {}
  }
  const browser = new EventTarget();
  const bindings = {
    document,
    window: browser,
    location: { pathname: '/spf' },
    sessionStorage: { getItem: () => JSON.stringify(saved), setItem() {} },
    AudioContext: class { resume() { return new Promise(() => {}); } },
    addEventListener: browser.addEventListener.bind(browser),
    EventSource: Stream,
    ResizeObserver: class { observe() {} },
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
  assert.deepEqual(value.children.slice(1).map(link => [link.textContent, link.href]), [
    [primary.label, primary.url], [secondary.label, secondary.url],
  ]);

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
    assert.equal(callerView.disabled, isLive, state);
    callerView.click();
    assert.equal(getRole(), isLive ? 'operator' : 'caller', state);
  }
  await flush();
});

test('scripted handoff listens for SDP on both dashboard views with the manual answer control disabled', async t => {
  const { document, Stream } = browserFixture(t);
  const scenario = { id: 'neighbour-turns-urgent', status: 'playing' };
  const snapshot = { id, state: 'active', scenario, handoff: { transferId: 'demo-scripted-transfer', status: 'waiting' } };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options?.method === 'POST') {
      assert.equal(url, '/api/spf/sessions');
      return { ok: true, json: async () => ({ ...credentials, snapshot }) };
    }
    return { ok: true, json: async () => snapshot };
  });

  await import('../public/spf-client.js?scripted-handoff');
  const option = document.getElementById('scenario-options').children.find(button => button.dataset.scenarioId === scenario.id);
  option.click();
  await flush();
  assert.equal(document.getElementById('handoff-actions').children.length, 0);

  const signalListeners = stream => stream.listeners.filter(name => name === 'spf-handoff-signal').length;
  assert.equal(signalListeners(Stream.current), 1, 'operator dashboard receives the SDP answer');

  document.getElementById('caller-view').click();
  await flush();
  assert.equal(Stream.opened.length, 3);
  assert.equal(signalListeners(Stream.opened[1]), 1, 'secondary operator stream receives the SDP answer');
  assert.equal(signalListeners(Stream.opened[2]), 1, 'caller view receives the SDP offer');
});
