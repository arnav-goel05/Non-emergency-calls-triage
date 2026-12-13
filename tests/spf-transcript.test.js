import assert from 'node:assert/strict';
import test from 'node:test';
import { createSpfTranscript } from '../public/spf-transcript.js';

test('the Operator transcript updates evidence on existing turns and focuses the selected excerpt', t => {
  const document = { createElement: tag => new Element(tag) };
  const excerptBounds = { top: 420, bottom: 460 };
  class Element {
    children = [];
    attributes = new Map();
    listeners = new Map();
    classList = { add() {}, remove() {} };
    setAttribute(name, value) { this.attributes.set(name, value); }
    addEventListener(name, listener) { this.listeners.set(name, listener); }
    dataset = {};
    scrollTop = 0;
    constructor(tag) { this.tag = tag; }
    get parentElement() { return this.parent; }
    get firstElementChild() { return this.children.find(node => node instanceof Element); }
    getBoundingClientRect() { return this.bounds ?? (this.tag === 'mark' ? excerptBounds : { top: 0, bottom: 0 }); }
    scrollTo({ top, behavior }) { this.scrollTop = top; this.scrollBehavior = behavior; }
    append(...children) {
      for (const child of children) {
        if (child instanceof Element) child.parent = this;
        this.children.push(child);
      }
    }
    replaceChildren(...children) {
      this.children = [];
      this.append(...children);
    }
    closest(tag) { return this.tag === tag ? this : this.parent?.closest(tag); }
    focus() { document.activeElement = this; }
  }
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const motionPreference = { matches: false };
  Object.defineProperty(globalThis, 'document', { value: document, configurable: true });
  Object.defineProperty(globalThis, 'window', { value: { matchMedia: () => motionPreference }, configurable: true });
  t.after(() => {
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument);
    else delete globalThis.document;
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
    else delete globalThis.window;
  });

  const container = new Element('ol');
  container.bounds = { top: 220, bottom: 500 };
  const panel = new Element('section');
  panel.bounds = { top: 100, bottom: 500 };
  panel.append(container);
  const player = { hidden: true };
  const empty = new Element('p');
  const seeks = [];
  const view = createSpfTranscript({ container, empty, player, seek: time => seeks.push(time) });
  const fragments = [
    { eventId: 'first', text: 'I think it was the North South Line.', speaker: 'caller', streamId: 'caller:provider', offsetMs: 2400 },
    { eventId: 'question', text: 'Which MRT line?', speaker: 'assistant', streamId: 'assistant:application', offsetMs: 4300 },
    { eventId: 'corrected', text: 'It was the Downtown Line.', speaker: 'caller', streamId: 'caller:provider', offsetMs: 7800 },
  ];
  const first = { value: 'North-South Line', uncertain: true, evidence: [{ eventId: 'first', start: 19, end: 35 }] };
  const current = { label: 'MRT line', value: 'Downtown Line', evidence: [{ eventId: 'corrected', start: 11, end: 24 }], superseded: [first] };
  view.render({ transcript: fragments, details: [{ label: 'MRT line', ...first }] });
  assert.equal(container.children[0].children[1].children[0].textContent, 'MRT line · North-South Line · Uncertain');
  view.highlight(first.evidence);

  view.render({ transcript: fragments, details: [{ label: 'Journey', rows: [current] }] });
  const [initial, atlas, corrected] = container.children;
  assert.deepEqual(container.children.map(row => row.dataset.speaker), ['caller', 'assistant', 'caller']);
  assert.equal(atlas.children[1].children[0], 'Atlas AI · ');
  assert.equal(atlas.children[1].children[1].textContent, '0:04');
  const originalFlag = initial.children[1].children[0];
  assert.equal(originalFlag.textContent, 'MRT line · North-South Line · Superseded · Uncertain');
  assert.equal(originalFlag.dataset.tone, 'amber');
  assert.equal(corrected.children[1].children[0].textContent, 'MRT line · Downtown Line');
  assert.equal(document.activeElement, initial);
  assert.equal(initial.children[0].children[0].firstElementChild.textContent, 'North South Line');

  container.scrollTop = 0;
  view.highlight(current.evidence);
  assert.equal(document.activeElement, corrected);
  assert.equal(corrected.children[0].children[0].firstElementChild.textContent, 'Downtown Line');
  assert.equal(container.scrollTop, 140);
  player.hidden = false;
  container.scrollTop = 0;
  view.highlight(current.evidence);
  assert.equal(container.scrollTop, 80);

  corrected.children[0].children[0].bounds = excerptBounds;
  container.scrollTop = 0;
  view.setPlayback('corrected', true);
  assert.equal(container.scrollTop, 80);
  assert.equal(container.scrollBehavior, 'smooth');
  view.setPlayback('corrected', true);
  assert.equal(container.scrollTop, 80);
  view.setPlayback('corrected', false);
  container.scrollTop = 0;
  view.setPlayback('corrected', false);
  assert.equal(container.scrollTop, 0);
  view.setPlayback('corrected', true);
  assert.equal(container.scrollTop, 80);
  container.scrollTop = 0;
  view.setPlayback('corrected', true, true);
  assert.equal(container.scrollTop, 80);
  motionPreference.matches = true;
  container.scrollTop = 0;
  view.setPlayback('corrected', true, true);
  assert.equal(container.scrollTop, 80);
  assert.equal(container.scrollBehavior, 'instant');

  view.render({
    transcript: fragments, details: [current],
    replay: { intervals: [{ eventId: 'first', startMs: 2000, endMs: 4000 }], unrecordedApplicationIds: ['question'] },
  });
  const [recorded, missing] = container.children;
  const [missingBubble, missingMeta] = missing.children;
  assert.equal(missingBubble.children[0].textContent, 'Which MRT line?');
  assert.equal(missingMeta.children.at(-1), ' · Audio not recorded');
  assert.equal(missingBubble.attributes.get('role'), undefined);
  assert.equal(missingBubble.listeners.has('click'), false);
  recorded.children[0].listeners.get('keydown')({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(seeks, [2000]);

  const provider = [
    { ...fragments[1], streamId: 'assistant:provider', eventId: 'heard' },
    { ...fragments[1], streamId: 'assistant:provider', eventId: 'suppressed', offsetMs: 4400 },
  ];
  view.render({ transcript: provider });
  assert.equal(container.children[0].children[1].children.at(-1), ' · Audio unverified');
  view.render({ transcript: provider, replay: { intervals: [{ eventId: 'heard', startMs: 4400, endMs: 4600 }] } });
  const [heard, suppressed] = container.children;
  assert.equal(heard.children[0].attributes.get('role'), 'button');
  assert.equal(suppressed.children[0].attributes.get('role'), undefined);
  assert.equal(suppressed.children[0].listeners.has('click'), false);
  assert.equal(suppressed.children[1].children.at(-1), ' · No matched audio');

  const interrupted = [' Could you', ' tell', ' me', " what's", ' happening'].map((text, index) => ({
    ...provider[0], text, eventId: 'q' + index, offsetMs: 21200 + index * 200,
    endMs: 21400 + index * 200, playbackState: 'interrupted',
  }));
  view.render({ transcript: interrupted, replay: { intervals: [
    { eventId: 'q0', startMs: 23360, endMs: 23560 },
    { eventId: 'q1', startMs: 23560, endMs: 23760 },
    { eventId: 'q2', startMs: 23760, endMs: 23920 },
  ] } });
  assert.equal(container.children.length, 1);
  const [cutBubble, cutMeta] = container.children[0].children;
  assert.equal(cutMeta.children.at(-1), ' · Playback cut short · Caption may include unspoken words');
  cutBubble.listeners.get('click')({ target: { closest: () => cutBubble.children[4] } });
  assert.deepEqual(seeks, [2000]);
  cutBubble.listeners.get('click')({ target: { closest: () => cutBubble.children[0] } });
  assert.equal(seeks.pop(), 23360);

  const smrtGuidance = [
    { ...provider[0], eventId: 'smrt', text: 'Report it through SMRT Lost and Found.', offsetMs: 47200, endMs: 49800 },
    { ...provider[0], eventId: 'when', text: ' When', offsetMs: 50100, endMs: 50300 },
    { ...provider[0], eventId: 'you-do', text: ' you do, include where you last had it.', offsetMs: 50500, endMs: 52800 },
  ];
  view.render({ transcript: smrtGuidance, replay: { intervals: [
    { eventId: 'smrt', startMs: 47200, endMs: 49800 },
    { eventId: 'you-do', startMs: 50500, endMs: 52800 },
  ] } });
  assert.equal(container.children.length, 1);
  const [guidanceBubble, guidanceMeta] = container.children[0].children;
  assert.equal(guidanceBubble.children.map(child => child.textContent).join(''),
    'Report it through SMRT Lost and Found. When you do, include where you last had it.');
  assert.notEqual(guidanceMeta.children.at(-1), ' · No matched audio');
  guidanceBubble.listeners.get('click')({ target: { closest: () => guidanceBubble.children[1] } });
  assert.deepEqual(seeks, [2000]);
  guidanceBubble.listeners.get('click')({ target: { closest: () => guidanceBubble.children[2] } });
  assert.equal(seeks.pop(), 50500);

  const questionParts = [' நீங்கள்', ' ஏதும்', ' பணத்தை', ' அனுப்ப', 'ிவிட்ட', 'ீர்கள', 'ா', '?'];
  const captions = questionParts.map((text, i) => ({ ...provider[0], text, eventId: 'ta' + i, offsetMs: 59000 + i * 200 }));
  const english = 'Have you sent any money?';
  view.render({ transcript: captions, translations: { ta0: { language: 'ta', english } },
    replay: { intervals: captions.slice(4).map(({ eventId, offsetMs }) => ({ eventId, startMs: offsetMs })) } });
  assert.equal(container.children.length, 1);
  const [questionBubble, , questionMeta] = container.children[0].children;
  assert.deepEqual(questionBubble.children.map(node => node.textContent), [...questionParts, english]);
  assert.notEqual(questionMeta.children.at(-1), ' · No matched audio');
  questionBubble.listeners.get('click')({ target: { closest: () => questionBubble.children[3] } });
  assert.deepEqual(seeks, [2000]);
  questionBubble.listeners.get('keydown')({ key: 'Enter', preventDefault() {} });
  assert.equal(seeks.pop(), 59800);

  view.render({
    transcript: [
      { ...fragments[0], sequence: 0 },
      { ...fragments[1], sequence: 1, eventId: 'handoff-notice', text: 'An operator will take over. Please stay on the line.' },
      { ...fragments[1], sequence: 2, eventId: 'handoff-emergency-fallback', text: 'Emergency guidance', unrecorded: true },
    ],
    handoff: {
      priority: 'urgent', requestedAfterSequence: 0, noticePlayback: 'played',
      failure: { label: 'Operator did not answer', afterSequence: 1 },
    },
  });
  const [, noticeRow, failureRow, fallbackRow] = container.children;
  assert.equal(noticeRow.children[0].children[1].children[0].textContent, 'Operator requested');
  assert.equal(noticeRow.children[1].children[0].textContent, 'An operator will take over. Please stay on the line.');
  assert.equal(failureRow.children[1].children[0].textContent, 'Operator did not answer');
  assert.equal(fallbackRow.children[0].children[0].textContent, 'Emergency guidance');
  assert.equal(fallbackRow.children[1].children.at(-1), ' · Audio not recorded');

  view.render({
    transcript: [
      { ...fragments[0], sequence: 0 },
      { ...fragments[1], sequence: 1, eventId: 'handoff-notice' },
      { eventId: 'operator-check', text: 'Can you hear me?', speaker: 'operator', streamId: 'operator:scenario', sequence: 2, offsetMs: 5100 },
      { eventId: 'caller-reply', text: 'Yes.', speaker: 'caller', streamId: 'caller:scenario', sequence: 3, offsetMs: 6100 },
    ],
    handoff: {
      priority: 'urgent', requestedAfterSequence: 0, simulated: true, connectedAfterSequence: 1, connectedOffsetMs: 4900,
    },
    replay: { handoffOffsetMs: 4800, intervals: [
      { eventId: 'operator-check', startMs: 5100, endMs: 5450 },
      { eventId: 'caller-reply', startMs: 6100, endMs: 6400 },
    ] },
  });
  const [, , transferRow, operatorRow, callerRow] = container.children;
  assert.equal(transferRow.children[1].children[0].textContent, 'Handed off to simulated operator');
  assert.equal(operatorRow.children[1].children[0], 'Simulated Operator · ');
  assert.equal(callerRow.children[1].children[0], 'Caller · ');
  operatorRow.children[0].listeners.get('keydown')({ key: 'Enter', preventDefault() {} });
  assert.deepEqual(seeks, [2000, 5100]);

  container.scrollHeight = container.clientHeight = 520;
  const tamil = {
    transcript: [
      { ...fragments[0], text: 'I… எனக்கு ' },
      { ...fragments[0], eventId: 'last', text: 'பயமா இருக்கு.' },
    ],
    replay: { intervals: [{ eventId: 'first', startMs: 800 }, { eventId: 'last', startMs: 975 }] },
  };
  view.render({ ...tamil, translations: { first: { language: 'ta', status: 'pending' } } });
  const pending = container.children[0].children[0];
  assert.equal(pending.children[2].textContent, 'Translating…');
  view.highlight([{ eventId: 'last', start: 0, end: 5 }]);
  pending.focus();
  view.render({ ...tamil, translations: { first: { language: 'ta', status: 'ready', english: 'I’m scared.' } } });
  const [bubble, tags] = container.children[0].children;
  assert.equal(document.activeElement, bubble);
  assert.equal(bubble.children.length, 3);
  assert.equal(bubble.children[1].firstElementChild.textContent, 'பயமா ');
  assert.equal(bubble.children[1].lang, 'ta');
  assert.equal(bubble.children[2].lang, 'en');
  assert.equal(bubble.children[2].textContent, 'I’m scared.');
  assert.equal(tags.children[0].textContent, 'Tamil');
  bubble.listeners.get('keydown')({ key: ' ', preventDefault() {} });
  bubble.listeners.get('click')({ target: { closest: () => bubble.children[1] } });
  assert.deepEqual(seeks.slice(-2), [800, 975]);

  view.render({ ...tamil, translations: { first: { language: 'ta', english: 'I’m scared.' } },
    observations: { first: 'Long pause' } });
  assert.deepEqual(container.children[0].children[1].children.map(tag => tag.textContent), ['Tamil', 'Long pause']);
  view.render({ transcript: fragments, details: [current], observations: { corrected: 'Long pause' } });
  assert.deepEqual(container.children[2].children[1].children.map(tag => tag.textContent), ['MRT line · Downtown Line', 'Long pause']);
  assert.equal(container.children[1].children.length, 2);

  view.render({ transcript: fragments, reason: 'no_response' });
  const ending = container.children.at(-1).children[0];
  assert.equal(ending.textContent, 'No response · unresolved');
  assert.equal(ending.dataset.tone, 'amber');

  view.reset();
  assert.equal(container.children.length, 0);
  assert.equal(container.hidden, true);
  assert.equal(empty.hidden, false);
});
