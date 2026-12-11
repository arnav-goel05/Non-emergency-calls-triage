import { createCallClock } from './call-clock.js';
import { createSpfCallerVoice } from './spf-voice.js';
import { installSpfHandoffView } from './spf-handoff-view.js';
import { createSpfScenarios } from './spf-scenarios.js';
import { createSpfMap } from './spf-map.js';

const element = (id) => document.getElementById(id);
const sharedCaller = /^\/spf\/caller\/?$/.test(location.pathname);
const sessionKey = 'atlas-spf-session';
const clock = createCallClock();
const listeners = new Map();
const fragmentNodes = new Map();
const credentialPattern = /^([a-f0-9]{24})\.([a-f0-9]{64})$/;
let credentials;
let currentView = sharedCaller ? 'caller' : 'operator';
let eventStream;
let localCallerStream;
let snapshot;
let roleRevision = 0;
let evidenceAnchors = [];
let transcriptVersion;
let retainedDashboard;
let localStatus = '';
let sessionChanging = false;
let operatorAnswering = false;
const map = sharedCaller ? null : createSpfMap(() => json(sessionUrl('basemap'), {
  headers: { Authorization: 'Bearer ' + credentials.operatorToken },
}));
const scenarios = sharedCaller ? null : createSpfScenarios({
  launch: (scenario) => changeSession(async () => {
    if (credentials) await resetSession();
    await startSession();
    scenarios.show(scenario);
  }),
  onError: (error) => errorText(error.message),
});

export function getRole() {
  return currentView;
}

async function json(url, options = {}) {
  const response = await fetch(url, options);
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(body.error ?? 'Atlas could not complete this request.'), { status: response.status });
  return body;
}

function sessionUrl(route) {
  return '/api/spf/sessions/' + credentials.id + (route ? '/' + route : '');
}

export function request(route, body = {}, options) {
  return requestAs(currentView, route, body, options);
}

function requestAs(role, route, body, { keepalive = false } = {}) {
  if (!credentials) return Promise.reject(new Error('The demo session has expired.'));
  const secret = role === 'operator' ? credentials.operatorToken : credentials.callerToken;
  return json(sessionUrl(route), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    keepalive,
  });
}

export function subscribe(eventName, callback) {
  if (!listeners.has(eventName)) {
    listeners.set(eventName, new Set());
    if (eventStream) attachListener(eventStream, eventName);
  }
  listeners.get(eventName).add(callback);
  return () => listeners.get(eventName)?.delete(callback);
}

function attachListener(source, eventName) {
  source.addEventListener(eventName, ({ data }) => {
    if (source !== eventStream) return;
    const payload = JSON.parse(data);
    for (const callback of listeners.get(eventName) ?? []) callback(payload);
  });
}

function errorText(text) {
  element('error').textContent = text;
  element('error').hidden = !text;
}

export const callerVoice = createSpfCallerVoice({
  request: (route, body, options) => requestAs('caller', route, body, options),
  remoteAudio: element('voice-audio'),
  disclosureAudio: element('disclosure-audio'),
  onStatus(value = '') {
    localStatus = value;
    renderStatus();
  },
  onError(value) {
    element('voice-error').textContent = value;
    element('voice-error').hidden = !value;
  },
});

function label(value, fallback = 'Awaiting caller evidence') {
  if (!value) return fallback;
  if (typeof value === 'string') return value;
  return value.label ?? value.title ?? value.value ?? fallback;
}

function stateLabel(state, reason) {
  if (state === 'review') {
    if (reason === 'provider_failed') return 'GPT-Live connection failed';
    if (reason === 'startup_timeout') return 'Call connection timed out';
    if (['sideband_lost', 'provider_closed', 'track_ended', 'media_stall', 'audio_unavailable'].includes(reason)) return 'Call disconnected';
    return 'Call ended';
  }
  return { ready: 'Ready to call', joining: 'Connecting…', active: 'Connected', reset: 'Session reset' }[state] ?? 'Waiting for session…';
}

function renderStatus() {
  const active = callerVoice.active() || snapshot?.state === 'joining' || snapshot?.state === 'active';
  element('start-voice').hidden = snapshot?.state !== 'ready' || active;
  element('end-voice').hidden = !active || !callerVoice.active();
  element('phone-actions').hidden = snapshot?.state !== 'active' || !callerVoice.active();
  element('mute').setAttribute('aria-pressed', String(Boolean(snapshot?.muted)));
  const status = localStatus || snapshot?.handoff?.status || stateLabel(snapshot?.state, snapshot?.reason);
  element('call-status').textContent = status;
  element('status').textContent = currentView === 'caller' ? status : stateLabel(snapshot?.state, snapshot?.reason);
}

function formatTime(offset) {
  const seconds = Math.max(0, Math.floor(offset / 1000));
  return String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
}

function renderTimer() {
  const offset = snapshot?.startedAt === null || !snapshot?.startedAt
    ? 0
    : Math.max(0, (snapshot.endedAt ?? clock.now() ?? snapshot.startedAt) - snapshot.startedAt);
  const display = formatTime(offset);
  for (const id of ['header-timer', 'caller-timer']) {
    const timer = element(id);
    timer.textContent = display;
    timer.dateTime = `PT${Math.floor(offset / 1000)}S`;
  }
}

function textNode(tag, text, className) {
  const node = document.createElement(tag);
  node.textContent = text;
  if (className) node.className = className;
  return node;
}

function renderOverview(data) {
  const fields = [
    ['Call status', stateLabel(data.state, data.reason)],
    ['Intent', label(data.intent)],
    ['Urgency', label(data.urgency, 'Assessing')],
    ['Outcome', label(data.outcome, 'Pending')],
  ];
  element('overview').replaceChildren(...fields.map(([name, value]) => {
    const row = document.createElement('div');
    row.append(textNode('dt', name), textNode('dd', value));
    return row;
  }));
}

function renderResults(id, emptyId, records) {
  const container = element(id);
  const list = Array.isArray(records) ? records : [];
  container.hidden = list.length === 0;
  element(emptyId).hidden = list.length > 0;
  container.replaceChildren(...list.map((record) => {
    const row = document.createElement('li');
    if (record.title ?? record.label) row.append(textNode('strong', record.title ?? record.label));
    const text = record.text ?? record.value;
    if (text) row.append(textNode('p', String(text)));
    if (record.uncertain) row.append(textNode('p', 'Uncertain'));
    if (record.evidence?.length || record.anchors?.length) {
      const button = textNode('button', 'Show caller excerpt', 'secondary');
      button.type = 'button';
      button.addEventListener('click', () => highlightFragments(record.evidence ?? record.anchors));
      row.append(button);
    }
    for (const prior of record.superseded ?? []) {
      const button = textNode('button', `Superseded · ${prior.value}`, 'secondary');
      button.type = 'button';
      button.addEventListener('click', () => highlightFragments(prior.evidence));
      row.append(button);
    }
    for (const source of record.sources ?? []) {
      let url;
      try { url = new URL(source.url); } catch { continue; }
      if (url.protocol !== 'https:') continue;
      const sourceLabel = source.label ?? source.title ?? 'Official source';
      const link = textNode('a', sourceLabel, 'spf-source');
      link.href = url.href;
      link.rel = 'noopener noreferrer';
      link.target = '_blank';
      row.append(link);
      if (source.verifiedAt ?? source.verifiedOn) row.append(textNode('p', `Verified ${source.verifiedAt ?? source.verifiedOn}`));
    }
    return row;
  }));
}

function applyHighlights() {
  const byEvent = new Map();
  for (const anchor of evidenceAnchors) {
    if (!byEvent.has(anchor.eventId)) byEvent.set(anchor.eventId, []);
    byEvent.get(anchor.eventId).push(anchor);
  }
  for (const [id, node] of fragmentNodes) {
    const ranges = byEvent.get(id);
    const original = node.dataset.text;
    if (!ranges) {
      if (node.firstElementChild) node.textContent = original;
      continue;
    }
    const contents = [];
    let end = 0;
    for (const range of ranges.sort((a, b) => (a.start ?? 0) - (b.start ?? 0))) {
      const start = Math.max(end, Math.min(original.length, range.start ?? 0));
      const nextEnd = Math.max(start, Math.min(original.length, range.end ?? original.length));
      contents.push(original.slice(end, start), textNode('mark', original.slice(start, nextEnd)));
      end = nextEnd;
    }
    contents.push(original.slice(end));
    node.replaceChildren(...contents);
  }
}

export function highlightFragments(anchors) {
  evidenceAnchors = Array.isArray(anchors) ? anchors.map((anchor) => typeof anchor === 'string' ? { eventId: anchor } : anchor) : [];
  applyHighlights();
  const first = evidenceAnchors.map((anchor) => fragmentNodes.get(anchor.eventId)).find(Boolean);
  first?.closest('li')?.focus({ preventScroll: true });
  first?.scrollIntoView({ block: 'nearest' });
}

function renderTranscript(fragments) {
  if (transcriptVersion === fragments.length) return;
  transcriptVersion = fragments.length;
  const container = element('messages');
  const stickToBottom = container.scrollHeight - container.scrollTop - container.clientHeight < 60;
  const groups = [];
  const previousBySpeaker = new Map();
  for (const fragment of fragments) {
    if (fragment.streamId === 'assistant:application') previousBySpeaker.clear();
    const start = fragment.displayOffsetMs ?? fragment.offsetMs;
    const end = fragment.displayEndMs ?? fragment.endMs ?? start;
    const previous = previousBySpeaker.get(fragment.speaker);
    if (previous && previous.streamId === fragment.streamId && start - previous.end <= 1550) {
      previous.fragments.push(fragment);
      previous.end = Math.max(previous.end, end);
    } else {
      const group = {
        speaker: fragment.speaker, streamId: fragment.streamId, start, end, fragments: [fragment],
      };
      previousBySpeaker.set(fragment.speaker, group);
      groups.push(group);
    }
  }
  fragmentNodes.clear();
  container.replaceChildren(...groups.map((group) => {
    const row = document.createElement('li');
    row.className = 'turn';
    row.tabIndex = -1;
    const timestamp = textNode('time', formatTime(group.start));
    timestamp.dateTime = `PT${Math.floor(group.start / 1000)}S`;
    const text = document.createElement('p');
    text.append(textNode('strong', group.speaker === 'caller' ? 'Caller' : 'Atlas AI'), ' ');
    for (const fragment of group.fragments) {
      const part = textNode('span', fragment.text, 'spf-fragment');
      part.dataset.eventId = fragment.eventId;
      part.dataset.text = fragment.text;
      fragmentNodes.set(fragment.eventId, part);
      text.append(part);
    }
    row.append(timestamp, text);
    return row;
  }));
  element('empty').hidden = fragments.length > 0;
  element('transcript-note').hidden = fragments.length === 0;
  container.hidden = fragments.length === 0;
  applyHighlights();
  if (stickToBottom && evidenceAnchors.length === 0) container.scrollTop = container.scrollHeight;
}

function handoffLocksView() {
  return operatorAnswering || snapshot?.state === 'active' && ['connecting', 'connected'].includes(snapshot?.handoff?.status);
}

function render() {
  const operatorView = currentView === 'operator';
  const hasSession = Boolean(credentials);
  element('setup').hidden = !operatorView || hasSession;
  element('operator').hidden = !operatorView || !hasSession;
  element('caller').hidden = operatorView;
  element('views').hidden = sharedCaller || !hasSession;
  element('header-timer').hidden = !operatorView;
  for (const id of ['start', 'copy']) {
    element(id).disabled = sessionChanging;
  }
  element('operator-view').disabled = sessionChanging || !operatorView && handoffLocksView();
  element('caller-view').disabled = sessionChanging || operatorView && handoffLocksView();
  scenarios?.render({ visible: operatorView, disabled: sessionChanging });
  element('copy').hidden = sharedCaller || !hasSession;
  element('operator-view').setAttribute('aria-pressed', String(operatorView));
  element('caller-view').setAttribute('aria-pressed', String(!operatorView));
  if (operatorView && hasSession) map?.show();
  renderStatus();
  renderTimer();
}

function applySnapshot(data) {
  snapshot = data;
  clock.observe(data.serverTime);
  if (currentView === 'operator') {
    retainedDashboard = data;
    renderOverview(data);
    renderResults('details', 'details-empty', data.details);
    renderResults('next-steps', 'steps-empty', data.nextSteps);
    renderTranscript(data.transcript ?? []);
  } else {
    callerVoice.update(data);
    if (data.state === 'review') localStatus = '';
  }
  render();
  document.dispatchEvent(new CustomEvent('spf-snapshot', { detail: data }));
}

function clearSession() {
  roleRevision += 1;
  eventStream?.close();
  eventStream = undefined;
  localCallerStream?.close();
  localCallerStream = undefined;
  snapshot = undefined;
  retainedDashboard = undefined;
  transcriptVersion = undefined;
  evidenceAnchors = [];
  fragmentNodes.clear();
  for (const id of ['messages', 'overview', 'details', 'next-steps']) element(id).replaceChildren();
  element('caller-link').value = '';
  localStatus = '';
  credentials = undefined;
  callerVoice.finish();
  scenarios?.show(null);
  if (!sharedCaller) {
    try { sessionStorage.removeItem(sessionKey); } catch { /* Storage can be disabled. */ }
  }
  clock.reset();
  document.dispatchEvent(new Event('spf-reset'));
  render();
}

async function openSession(initial = null) {
  const revision = ++roleRevision;
  eventStream?.close();
  const secret = currentView === 'operator' ? credentials.operatorToken : credentials.callerToken;
  const url = sessionUrl();
  const headers = { Authorization: 'Bearer ' + secret };
  const state = initial ?? await json(url, { headers });
  if (roleRevision !== revision) return;
  applySnapshot(state);
  const events = new EventSource(url + '/events?token=' + encodeURIComponent(secret));
  eventStream = events;
  for (const eventName of listeners.keys()) attachListener(events, eventName);
  events.addEventListener('snapshot', ({ data }) => {
    if (eventStream !== events) return;
    applySnapshot(JSON.parse(data));
  });
  events.addEventListener('reset', () => {
    if (eventStream !== events) return;
    const inCaller = currentView === 'caller';
    clearSession();
    if (inCaller) errorText('The dashboard reset this demo session.');
  });
  events.addEventListener('error', () => {
    if (eventStream !== events || events.readyState !== EventSource.CLOSED) return;
    clearSession();
    errorText('This demo session has expired.');
  });
}

function watchLocalCaller() {
  const events = new EventSource(sessionUrl('events') + '?token=' + encodeURIComponent(credentials.callerToken));
  localCallerStream = events;
  events.addEventListener('snapshot', ({ data }) => {
    if (localCallerStream !== events) return;
    callerVoice.update(JSON.parse(data));
    if (!callerVoice.active()) {
      events.close();
      localCallerStream = undefined;
    }
  });
  events.addEventListener('reset', () => {
    if (localCallerStream === events) clearSession();
  });
}

async function setView(view) {
  if (!credentials || currentView === view || handoffLocksView()) return;
  const previous = currentView;
  currentView = view;
  localCallerStream?.close();
  localCallerStream = undefined;
  if (view === 'operator' && callerVoice.active()) watchLocalCaller();
  snapshot = undefined;
  localStatus = '';
  errorText('');
  document.dispatchEvent(new CustomEvent('spf-view', { detail: view }));
  try {
    await openSession(view === 'operator' ? retainedDashboard : null);
  } catch (error) {
    if (previous === 'caller') callerVoice.finish();
    clearSession();
    errorText(error.message);
  }
}

element('operator-view').addEventListener('click', () => void setView('operator'));
element('caller-view').addEventListener('click', () => void setView('caller'));
async function changeSession(action) {
  if (sessionChanging) return;
  sessionChanging = true;
  errorText('');
  render();
  try {
    await action();
  } finally {
    sessionChanging = false;
    render();
  }
}

async function startSession() {
  const created = await json('/api/spf/sessions', { method: 'POST' });
  credentials = { id: created.id, callerToken: created.callerToken, operatorToken: created.operatorToken };
  try { sessionStorage.setItem(sessionKey, JSON.stringify(credentials)); } catch { /* Storage can be disabled. */ }
  await openSession(created.snapshot);
}

async function resetSession() {
  try {
    await requestAs('operator', 'reset');
  } catch (error) {
    if (error.status !== 404) throw error;
  }
  clearSession();
}

element('start').addEventListener('click', () => {
  void changeSession(startSession).catch((error) => errorText(error.message));
});
element('copy').addEventListener('click', async () => {
  if (!credentials) return;
  const url = new URL('/spf/caller', location.origin);
  url.hash = credentials.id + '.' + credentials.callerToken;
  try {
    await navigator.clipboard.writeText(url.href);
    element('status').textContent = 'Caller link copied.';
  } catch {
    element('caller-link').value = url.href;
    element('link-dialog').showModal();
    element('caller-link').select();
  }
});
element('close-dialog').addEventListener('click', () => element('link-dialog').close());
element('mute').addEventListener('click', () => callerVoice.setMuted(!snapshot?.muted));
element('start-voice').addEventListener('click', () => void callerVoice.start());
element('end-voice').addEventListener('click', () => callerVoice.hangup());
addEventListener('pagehide', () => callerVoice.hangup(true));
setInterval(renderTimer, 250);

for (const role of ['operator', 'caller']) {
  installSpfHandoffView({
    role, getRole, request, subscribe, callerVoice, highlightFragments,
    onAnswering(value) {
      operatorAnswering = value;
      render();
    },
  });
}

async function openCallerLink() {
  const match = location.hash.slice(1).match(credentialPattern);
  if (match && credentials?.id === match[1] && credentials.callerToken === match[2]) return;
  callerVoice.hangup(true);
  clearSession();
  if (!match) {
    errorText('Open the caller link from the dashboard.');
    return;
  }
  errorText('');
  const next = { id: match[1], callerToken: match[2] };
  credentials = next;
  try {
    await openSession();
  } catch (error) {
    if (credentials !== next) return;
    clearSession();
    errorText(error.message);
  }
}

if (sharedCaller) {
  addEventListener('hashchange', () => void openCallerLink());
  void openCallerLink();
} else {
  try {
    const saved = JSON.parse(sessionStorage.getItem(sessionKey));
    if (saved && credentialPattern.test(saved.id + '.' + saved.operatorToken) &&
        credentialPattern.test(saved.id + '.' + saved.callerToken)) credentials = saved;
  } catch { /* Storage can be disabled. */ }
  render();
  if (credentials) {
    void openSession().catch((error) => {
      clearSession();
      errorText(error.message);
    });
  }
}
