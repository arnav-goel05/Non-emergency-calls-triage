import assert from 'node:assert/strict';
import test from 'node:test';

test('built-in view controls preserve live handoff audio and allow switching before answer or after disconnect', async t => {
  class Element extends EventTarget {
    children = [];
    dataset = {};
    attributes = new Map();
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = nodes; }
    after() {}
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
  const id = 'a'.repeat(24);
  const transferId = 'demo-transfer';
  let snapshot = { id, state: 'active', handoff: { transferId, status: 'waiting' } };
  let answerRequested = false;
  let rejectAnswer;
  class Stream extends EventTarget {
    static current;
    constructor() {
      super();
      Stream.current = this;
    }
    close() {}
  }
  const browser = new EventTarget();
  const bindings = {
    document,
    window: browser,
    location: { pathname: '/spf' },
    sessionStorage: { getItem: () => JSON.stringify({ id, operatorToken: 'b'.repeat(64), callerToken: 'c'.repeat(64) }) },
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
  t.mock.method(globalThis, 'fetch', async url => {
    if (url.endsWith('/basemap')) return { ok: true, json: async () => ({ key: 'test-browser-basemap-key' }) };
    if (url.endsWith('/handoff/answer')) {
      answerRequested = true;
      return new Promise((resolve, reject) => { rejectAnswer = reject; });
    }
    return { ok: true, json: async () => snapshot };
  });

  const { getRole } = await import('../public/spf-client.js');
  const flush = () => new Promise(resolve => setImmediate(resolve));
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
